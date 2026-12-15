#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod capture;
mod win32;

use global_hotkey::hotkey::{Code, HotKey, Modifiers};
use global_hotkey::{GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState};
use serde::Deserialize;
use std::collections::HashMap;
use std::env;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tao::dpi::{PhysicalPosition, PhysicalSize};
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy};
use tao::platform::windows::{WindowBuilderExtWindows, WindowExtWindows};
use tao::window::WindowBuilder;
use tray_icon::menu::{CheckMenuItem, Menu, MenuEvent, MenuId, MenuItem, PredefinedMenuItem, Submenu};
use tray_icon::{Icon, MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use wry::{PageLoadEvent, WebContext, WebView, WebViewBuilder, WebViewBuilderExtWindows};

const INIT_SCRIPT: &str = r#"
(() => {
  if (window.hagemiDesktop) return;
  const listeners = { cursor: [], command: [], display: [] };
  const pending = new Map();
  let seq = 1;
  const post = msg => {
    try { window.ipc.postMessage(JSON.stringify(msg)); } catch {}
  };
  const invoke = (cmd, extra = {}) => new Promise(resolve => {
    const id = seq++;
    pending.set(id, resolve);
    post({ cmd, id, ...extra });
  });
  window.__hagemiHost = {
    emit(kind, payload) {
      for (const fn of listeners[kind] || []) { try { fn(payload); } catch {} }
    },
    resolve(id, value) {
      const fn = pending.get(id);
      if (fn) { pending.delete(id); fn(value); }
    },
  };
  window.hagemiDesktop = {
    setInteractive: value => post({ cmd: 'interactive', value: !!value }),
    setFocus: value => post({ cmd: 'focus', value: !!value }),
    setHidden: value => post({ cmd: 'hidden', value: !!value }),
    setLabels: labels => post({ cmd: 'labels', labels: labels && typeof labels === 'object' ? labels : {} }),
    capture: () => invoke('capture'),
    shortcut: () => invoke('shortcut'),
    onCursor: cb => { if (typeof cb === 'function') listeners.cursor.push(cb); },
    onCommand: cb => { if (typeof cb === 'function') listeners.command.push(cb); },
    onDisplay: cb => { if (typeof cb === 'function') listeners.display.push(cb); },
  };
})();
"#;

#[derive(Debug)]
enum UserEvent {
    Ipc(String),
    CursorTick,
    PageLoaded,
    PageRetry,
    CaptureReady { id: u64, result: Option<capture::CapturedScreen> },
    Tray(TrayIconEvent),
    Menu(MenuEvent),
    HotKey(GlobalHotKeyEvent),
    DisplaysChanged,
    Quit,
}

#[derive(Debug, Deserialize)]
struct IpcMessage {
    cmd: String,
    #[serde(default)]
    id: u64,
    #[serde(default)]
    value: bool,
    #[serde(default)]
    labels: HashMap<String, String>,
}

struct Labels {
    show: String,
    hide: String,
    chat: String,
    settings: String,
    display: String,
    pause: String,
}

impl Default for Labels {
    fn default() -> Self {
        Self {
            show: "Show Hagemi".into(),
            hide: "Hide Hagemi".into(),
            chat: "Chat with Hagemi…".into(),
            settings: "Settings…".into(),
            display: "Move to display".into(),
            pause: "Back to the side pane".into(),
        }
    }
}

struct MenuActions {
    toggle: MenuId,
    chat: MenuId,
    settings: MenuId,
    pause: MenuId,
    displays: HashMap<MenuId, i64>,
}

fn encode_uri_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{:02X}", byte));
        }
    }
    out
}

fn load_tray_icon() -> Option<Icon> {
    let exe_dir = env::current_exe().ok()?.parent()?.to_path_buf();
    let candidates = [
        exe_dir.join("..").join("assets").join("logo.png"),
        exe_dir.join("assets").join("logo.png"),
        exe_dir.join("..").join("..").join("assets").join("logo.png"),
    ];
    let path = candidates.into_iter().find(|p| p.is_file())?;
    let img = image::open(path).ok()?.resize_exact(32, 32, image::imageops::FilterType::Lanczos3).to_rgba8();
    Icon::from_rgba(img.into_raw(), 32, 32).ok()
}

fn build_tray_menu(
    labels: &Labels,
    in_sight: bool,
    shortcut: &str,
    displays: &[win32::DisplayInfo],
    current_display_id: i64,
) -> (Menu, MenuActions) {
    let menu = Menu::new();
    let toggle_label = if in_sight { &labels.hide } else { &labels.show };
    let toggle_text = if shortcut.is_empty() {
        toggle_label.clone()
    } else {
        format!("{}\t{}", toggle_label, shortcut.replace("Control", "Ctrl"))
    };
    let toggle_item = MenuItem::new(toggle_text, true, None);
    let chat_item = MenuItem::new(&labels.chat, true, None);
    let settings_item = MenuItem::new(&labels.settings, true, None);
    let pause_item = MenuItem::new(&labels.pause, true, None);

    let _ = menu.append(&toggle_item);
    let _ = menu.append(&PredefinedMenuItem::separator());
    let _ = menu.append(&chat_item);
    let _ = menu.append(&settings_item);

    let mut display_map = HashMap::new();
    if displays.len() > 1 {
        let sub = Submenu::new(&labels.display, true);
        for (idx, d) in displays.iter().enumerate() {
            let (lw, lh) = d.logical_size();
            let item = CheckMenuItem::new(
                format!("{}: {}×{}", idx + 1, lw, lh),
                true,
                d.id == current_display_id,
                None,
            );
            display_map.insert(item.id().clone(), d.id);
            let _ = sub.append(&item);
        }
        let _ = menu.append(&sub);
    }

    let _ = menu.append(&PredefinedMenuItem::separator());
    let _ = menu.append(&pause_item);

    let actions = MenuActions {
        toggle: toggle_item.id().clone(),
        chat: chat_item.id().clone(),
        settings: settings_item.id().clone(),
        pause: pause_item.id().clone(),
        displays: display_map,
    };
    (menu, actions)
}

fn select_display(displays: &[win32::DisplayInfo], wanted_id: Option<i64>) -> win32::DisplayInfo {
    if let Some(id) = wanted_id {
        if let Some(found) = displays.iter().find(|d| d.id == id) {
            return found.clone();
        }
    }
    displays
        .iter()
        .find(|d| d.is_primary)
        .or_else(|| displays.first())
        .cloned()
        .unwrap_or(win32::DisplayInfo {
            id: 0,
            work_left: 0,
            work_top: 0,
            work_width: 1920,
            work_height: 1040,
            full_left: 0,
            full_top: 0,
            full_width: 1920,
            full_height: 1080,
            scale_factor: 1.0,
            is_primary: true,
        })
}

fn js_emit(webview: &WebView, kind: &str, json_payload: &str) {
    let script = format!("window.__hagemiHost&&window.__hagemiHost.emit({:?},{})", kind, json_payload);
    let _ = webview.evaluate_script(&script);
}

fn js_resolve(webview: &WebView, id: u64, json_value: &str) {
    let script = format!("window.__hagemiHost&&window.__hagemiHost.resolve({},{})", id, json_value);
    let _ = webview.evaluate_script(&script);
}

fn main() {
    let port: u16 = env::var("HAGEMI_PANEL_PORT")
        .ok()
        .and_then(|s| s.parse().ok())
        .filter(|&p| p >= 1)
        .unwrap_or_else(|| {
            eprintln!("HAGEMI_PANEL_PORT is missing: the sidecar starts this window, not you.");
            std::process::exit(2);
        });
    let token = env::var("HAGEMI_PANEL_TOKEN").unwrap_or_default();
    let host_pid: u32 = env::var("HAGEMI_HOST_PID").ok().and_then(|s| s.parse().ok()).unwrap_or(0);
    let data_dir = env::var("HAGEMI_DATA_DIR").ok().filter(|s| !s.is_empty());
    let initial_display_id: Option<i64> = env::var("HAGEMI_DESKTOP_DISPLAY").ok().and_then(|s| s.parse().ok()).filter(|&n| n != 0);
    let devtools = env::var("HAGEMI_DEVTOOLS").ok().map(|s| !s.is_empty() && s != "0").unwrap_or(false);

    let origin = format!("http://127.0.0.1:{}", port);
    let page = if token.is_empty() {
        format!("{}/?host=desktop", origin)
    } else {
        format!("{}/?host=desktop&token={}", origin, encode_uri_component(&token))
    };

    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let proxy: EventLoopProxy<UserEvent> = event_loop.create_proxy();

    let mut displays = win32::enumerate_displays();
    let mut current_display = select_display(&displays, initial_display_id);
    let mut wanted_display_id = initial_display_id;

    let window = WindowBuilder::new()
        .with_title("Hagemi")
        .with_decorations(false)
        .with_transparent(true)
        .with_always_on_top(true)
        .with_resizable(false)
        .with_minimizable(false)
        .with_maximizable(false)
        .with_focused(false)
        .with_visible(false)
        .with_skip_taskbar(true)
        .with_undecorated_shadow(false)
        .with_position(PhysicalPosition::new(current_display.work_left, current_display.work_top))
        .with_inner_size(PhysicalSize::new(current_display.work_width as u32, current_display.work_height as u32))
        .build(&event_loop)
        .expect("failed to build overlay window");

    let hwnd = window.hwnd();
    win32::apply_overlay_styles(hwnd, true, false);
    win32::fit_to_display(hwnd, &current_display);

    // Register global shortcut: Ctrl+Alt+H, fallback Ctrl+Alt+Shift+H.
    let hotkey_manager = GlobalHotKeyManager::new().ok();
    let mut shortcut_label = String::new();
    let mut active_hotkey_id: Option<u32> = None;
    if let Some(ref mgr) = hotkey_manager {
        let candidates = [
            (HotKey::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyH), "Control+Alt+H"),
            (HotKey::new(Some(Modifiers::CONTROL | Modifiers::ALT | Modifiers::SHIFT), Code::KeyH), "Control+Alt+Shift+H"),
        ];
        for (hk, label) in candidates {
            if mgr.register(hk).is_ok() {
                shortcut_label = label.to_string();
                active_hotkey_id = Some(hk.id());
                break;
            }
        }
    }

    let profile_dir = data_dir
        .map(|d| PathBuf::from(d).join("desktop-webview2"))
        .unwrap_or_else(|| env::temp_dir().join("hagemi-desktop-webview2"));
    let mut web_context = WebContext::new(Some(profile_dir));

    let ipc_proxy = proxy.clone();
    let nav_origin = format!("{}/", origin);
    let load_origin = nav_origin.clone();
    let load_proxy = proxy.clone();

    let browser_args = [
        "--disable-features=msSmartScreenProtection,msEdgeOnRamp,msEdgeCollections,msEdgeSidebarV2,msEdgeDiscover,CalculateNativeWinOcclusion",
        "--disable-extensions",
        "--disable-sync",
        "--disable-component-update",
        "--no-first-run",
        "--js-flags=--max-old-space-size=64",
    ].join(" ");

    let webview = WebViewBuilder::new_with_web_context(&mut web_context)
        .with_transparent(true)
        .with_devtools(devtools)
        .with_additional_browser_args(&browser_args)
        .with_initialization_script(INIT_SCRIPT)
        .with_ipc_handler(move |req| {
            let _ = ipc_proxy.send_event(UserEvent::Ipc(req.into_body()));
        })
        .with_navigation_handler(move |url| {
            if url.starts_with(&nav_origin) {
                true
            } else {
                win32::open_external_url(&url);
                false
            }
        })
        .with_new_window_req_handler(|url: String, _features| {
            win32::open_external_url(&url);
            wry::NewWindowResponse::Deny
        })
        .with_on_page_load_handler(move |event, url| {
            if matches!(event, PageLoadEvent::Finished) && url.starts_with(&load_origin) {
                let _ = load_proxy.send_event(UserEvent::PageLoaded);
            }
        })
        .with_url(&page)
        .build(&window)
        .expect("failed to build WebView2");

    if devtools {
        webview.open_devtools();
    }

    // Tray icon + menu
    let mut labels = Labels::default();
    let mut shown = true;
    let mut pet_hidden = false;
    let mut interactive = false;
    let mut focused = false;
    let mut first_show_done = false;
    let mut capturing = false;

    let (menu, mut menu_actions) = build_tray_menu(&labels, true, &shortcut_label, &displays, current_display.id);
    let tray: Option<TrayIcon> = {
        let mut builder = TrayIconBuilder::new()
            .with_tooltip("Hagemi")
            .with_menu(Box::new(menu))
            .with_menu_on_left_click(false);
        if let Some(icon) = load_tray_icon() {
            builder = builder.with_icon(icon);
        }
        builder.build().ok()
    };

    let tray_proxy = proxy.clone();
    TrayIconEvent::set_event_handler(Some(move |event| {
        let _ = tray_proxy.send_event(UserEvent::Tray(event));
    }));
    let menu_proxy = proxy.clone();
    MenuEvent::set_event_handler(Some(Arc::new(move |event| {
        let _ = menu_proxy.send_event(UserEvent::Menu(event));
    })));
    let hk_proxy = proxy.clone();
    GlobalHotKeyEvent::set_event_handler(Some(move |event| {
        let _ = hk_proxy.send_event(UserEvent::HotKey(event));
    }));

    // Single lightweight background timer thread: ~30Hz cursor polling + 2s host PID watchdog.
    let stop_flag = Arc::new(AtomicBool::new(false));
    let timer_stop = stop_flag.clone();
    let timer_proxy = proxy.clone();
    std::thread::spawn(move || {
        let mut last_pid_check = Instant::now();
        let mut last_display_check = Instant::now();
        let mut prev_display_sig = win32::enumerate_displays()
            .iter()
            .map(|d| (d.id, d.work_left, d.work_top, d.work_width, d.work_height, (d.scale_factor * 100.0) as i32))
            .collect::<Vec<_>>();
        while !timer_stop.load(Ordering::Relaxed) {
            std::thread::sleep(Duration::from_millis(33));
            let _ = timer_proxy.send_event(UserEvent::CursorTick);
            if host_pid > 1 && last_pid_check.elapsed() >= Duration::from_secs(2) {
                last_pid_check = Instant::now();
                if !win32::is_process_alive(host_pid) {
                    let _ = timer_proxy.send_event(UserEvent::Quit);
                    break;
                }
            }
            if last_display_check.elapsed() >= Duration::from_secs(3) {
                last_display_check = Instant::now();
                let next_sig = win32::enumerate_displays()
                    .iter()
                    .map(|d| (d.id, d.work_left, d.work_top, d.work_width, d.work_height, (d.scale_factor * 100.0) as i32))
                    .collect::<Vec<_>>();
                if next_sig != prev_display_sig {
                    prev_display_sig = next_sig;
                    let _ = timer_proxy.send_event(UserEvent::DisplaysChanged);
                }
            }
        }
    });

    // Fallback: if page load doesn't fire within 1.5s (e.g. sidecar still booting), retry load.
    let retry_proxy = proxy.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(1500));
        let _ = retry_proxy.send_event(UserEvent::PageRetry);
    });

    let mut last_cursor = (i32::MIN, i32::MIN);
    let mut last_cursor_sent = Instant::now() - Duration::from_secs(10);

    let rebuild_tray = |tray: &Option<TrayIcon>,
                        labels: &Labels,
                        shown: bool,
                        pet_hidden: bool,
                        shortcut: &str,
                        displays: &[win32::DisplayInfo],
                        current_id: i64|
     -> MenuActions {
        let (next_menu, actions) = build_tray_menu(labels, shown && !pet_hidden, shortcut, displays, current_id);
        if let Some(ref t) = tray {
            t.set_menu(Some(Box::new(next_menu)));
        }
        actions
    };

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        let _keep_hk = &hotkey_manager;

        match event {
            Event::UserEvent(user_event) => match user_event {
                UserEvent::PageLoaded => {
                    if !first_show_done {
                        first_show_done = true;
                        if shown && !capturing {
                            win32::show_inactive(hwnd);
                        }
                    }
                    if pet_hidden {
                        pet_hidden = false;
                        menu_actions = rebuild_tray(&tray, &labels, shown, pet_hidden, &shortcut_label, &displays, current_display.id);
                    }
                }
                UserEvent::PageRetry => {
                    if !first_show_done {
                        let _ = webview.load_url(&page);
                        let p = proxy.clone();
                        std::thread::spawn(move || {
                            std::thread::sleep(Duration::from_secs(2));
                            let _ = p.send_event(UserEvent::PageRetry);
                        });
                    }
                }
                UserEvent::CursorTick => {
                    if !shown || capturing || !first_show_done {
                        return;
                    }
                    if let Some((px, py)) = win32::get_cursor_pos() {
                        let same = px == last_cursor.0 && py == last_cursor.1;
                        if same && last_cursor_sent.elapsed() < Duration::from_secs(1) {
                            return;
                        }
                        last_cursor = (px, py);
                        last_cursor_sent = Instant::now();
                        let scale = current_display.scale_factor.max(0.5);
                        let lx = (px - current_display.work_left) as f64 / scale;
                        let ly = (py - current_display.work_top) as f64 / scale;
                        let idle_ms = win32::get_system_idle_ms();
                        js_emit(
                            &webview,
                            "cursor",
                            &format!("{{\"x\":{:.1},\"y\":{:.1},\"idleMs\":{}}}", lx, ly, idle_ms),
                        );
                    }
                }
                UserEvent::Ipc(body) => {
                    let Ok(msg) = serde_json::from_str::<IpcMessage>(&body) else { return; };
                    match msg.cmd.as_str() {
                        "interactive" => {
                            if msg.value != interactive {
                                interactive = msg.value;
                                win32::apply_overlay_styles(hwnd, !interactive, focused);
                            }
                        }
                        "focus" => {
                            if msg.value != focused {
                                focused = msg.value;
                                win32::apply_overlay_styles(hwnd, !interactive, focused);
                                if focused {
                                    let _ = webview.focus();
                                }
                            }
                        }
                        "hidden" => {
                            if msg.value != pet_hidden {
                                pet_hidden = msg.value;
                                menu_actions = rebuild_tray(&tray, &labels, shown, pet_hidden, &shortcut_label, &displays, current_display.id);
                            }
                        }
                        "labels" => {
                            for (k, v) in msg.labels {
                                if v.len() >= 80 { continue; }
                                match k.as_str() {
                                    "show" => labels.show = v,
                                    "hide" => labels.hide = v,
                                    "chat" => labels.chat = v,
                                    "settings" => labels.settings = v,
                                    "display" => labels.display = v,
                                    "pause" => labels.pause = v,
                                    _ => {}
                                }
                            }
                            menu_actions = rebuild_tray(&tray, &labels, shown, pet_hidden, &shortcut_label, &displays, current_display.id);
                        }
                        "shortcut" => {
                            let val = serde_json::to_string(&shortcut_label).unwrap_or_else(|_| "\"\"".into());
                            js_resolve(&webview, msg.id, &val);
                        }
                        "capture" => {
                            capturing = true;
                            win32::hide_window(hwnd);
                            let target = current_display.clone();
                            let cap_proxy = proxy.clone();
                            let req_id = msg.id;
                            std::thread::spawn(move || {
                                std::thread::sleep(Duration::from_millis(90));
                                let result = capture::capture_display(&target);
                                let _ = cap_proxy.send_event(UserEvent::CaptureReady { id: req_id, result });
                            });
                        }
                        _ => {}
                    }
                }
                UserEvent::CaptureReady { id, result } => {
                    capturing = false;
                    if shown {
                        win32::show_inactive(hwnd);
                    }
                    let payload = match result {
                        Some(shot) => format!(
                            "{{\"data\":{},\"width\":{},\"height\":{}}}",
                            serde_json::to_string(&shot.data_base64).unwrap_or_else(|_| "\"\"".into()),
                            shot.width,
                            shot.height
                        ),
                        None => "null".to_string(),
                    };
                    js_resolve(&webview, id, &payload);
                }
                UserEvent::Tray(TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }) => {
                    if shown && !pet_hidden {
                        shown = false;
                        win32::hide_window(hwnd);
                    } else {
                        shown = true;
                        win32::show_inactive(hwnd);
                        if pet_hidden {
                            js_emit(&webview, "command", "\"unhide\"");
                        }
                    }
                    menu_actions = rebuild_tray(&tray, &labels, shown, pet_hidden, &shortcut_label, &displays, current_display.id);
                }
                UserEvent::HotKey(ev) => {
                    if ev.state == HotKeyState::Pressed && active_hotkey_id == Some(ev.id) {
                        if shown && !pet_hidden {
                            shown = false;
                            win32::hide_window(hwnd);
                        } else {
                            shown = true;
                            win32::show_inactive(hwnd);
                            if pet_hidden {
                                js_emit(&webview, "command", "\"unhide\"");
                            }
                        }
                        menu_actions = rebuild_tray(&tray, &labels, shown, pet_hidden, &shortcut_label, &displays, current_display.id);
                    }
                }
                UserEvent::Menu(ev) => {
                    if ev.id == menu_actions.toggle {
                        if shown && !pet_hidden {
                            shown = false;
                            win32::hide_window(hwnd);
                        } else {
                            shown = true;
                            win32::show_inactive(hwnd);
                            if pet_hidden {
                                js_emit(&webview, "command", "\"unhide\"");
                            }
                        }
                        menu_actions = rebuild_tray(&tray, &labels, shown, pet_hidden, &shortcut_label, &displays, current_display.id);
                    } else if ev.id == menu_actions.chat {
                        shown = true;
                        win32::show_inactive(hwnd);
                        js_emit(&webview, "command", "\"chat\"");
                        menu_actions = rebuild_tray(&tray, &labels, shown, pet_hidden, &shortcut_label, &displays, current_display.id);
                    } else if ev.id == menu_actions.settings {
                        shown = true;
                        win32::show_inactive(hwnd);
                        js_emit(&webview, "command", "\"settings\"");
                        menu_actions = rebuild_tray(&tray, &labels, shown, pet_hidden, &shortcut_label, &displays, current_display.id);
                    } else if ev.id == menu_actions.pause {
                        js_emit(&webview, "command", "\"pause\"");
                    } else if let Some(&disp_id) = menu_actions.displays.get(&ev.id) {
                        wanted_display_id = Some(disp_id);
                        displays = win32::enumerate_displays();
                        current_display = select_display(&displays, wanted_display_id);
                        win32::fit_to_display(hwnd, &current_display);
                        js_emit(&webview, "display", &disp_id.to_string());
                        menu_actions = rebuild_tray(&tray, &labels, shown, pet_hidden, &shortcut_label, &displays, current_display.id);
                    }
                }
                UserEvent::DisplaysChanged => {
                    displays = win32::enumerate_displays();
                    current_display = select_display(&displays, wanted_display_id);
                    win32::fit_to_display(hwnd, &current_display);
                    menu_actions = rebuild_tray(&tray, &labels, shown, pet_hidden, &shortcut_label, &displays, current_display.id);
                }
                UserEvent::Quit => {
                    stop_flag.store(true, Ordering::Relaxed);
                    *control_flow = ControlFlow::Exit;
                }
                _ => {}
            },
            Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => {
                stop_flag.store(true, Ordering::Relaxed);
                *control_flow = ControlFlow::Exit;
            }
            _ => {}
        }
    });
}
