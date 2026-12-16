// The pet's presence on screen: stage, pose loading, drag and throw, petting, bubble, menu, chat
// and the bridge to the sidecar. It all lives in a closed shadow root so the app's UI is untouched.
// It runs in four homes: over the app window (CDP), in the side pane, in the floating desktop
// window, and on the rehearsal stage.
HAGEMI.boot = async function boot(send, options = {}) {
  const { clamp, lerp, rand } = HAGEMI.util;
  const { STAGE, MARGIN } = HAGEMI;
  const SIZES = { xs: 130, s: 175, m: 225, l: 295, xl: 380 };
  const HOST_ID = 'hagemi-pet-host';
  const FADE_MS = 120;
  const POSE_CACHE = 10;
  const home = options.desktop ? 'desktop' : options.embedded ? 'pane' : options.standalone ? 'preview' : 'window';
  // The desktop window's own doors (desktop/preload.cjs): cursor, mouse, focus and screenshots.
  const desk = home === 'desktop' ? window.hagemiDesktop || null : null;
  // Only the side pane cannot see the screen: it is a frame inside the app.
  const canLook = home !== 'pane';

  document.getElementById(HOST_ID)?.remove();
  const host = document.createElement('div');
  host.id = HOST_ID;
  host.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;z-index:2147483000;';
  const root = host.attachShadow({ mode: 'closed' });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(HAGEMI.css);
  root.adoptedStyleSheets = [sheet];

  const make = (tag, className, parent = root) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    parent.appendChild(element);
    return element;
  };
  const button = (className, parent, label, onClick) => {
    const element = make('button', className, parent);
    element.type = 'button';
    if (label != null) element.textContent = label;
    if (onClick) element.addEventListener('click', onClick);
    return element;
  };
  const stage = make('div', 'stage');
  const backCanvas = make('canvas', 'layer', stage);
  const glCanvas = make('canvas', 'layer', stage);
  const frontCanvas = make('canvas', 'layer', stage);
  const hit = make('div', 'hit', stage);
  // Nothing to catch until her first pose brings its outline.
  hit.style.clipPath = 'polygon(0 0, 0 0, 0 0)';
  const bubble = make('div', 'bubble');
  const bubbleMark = make('span', 'mark', bubble);
  const bubbleText = make('span', 'text', bubble);
  const bubbleReply = button('bubble-reply', bubble, '💬', event => {
    event.stopPropagation();
    const id = speech?.remarkId;
    closeBubble();
    if (id) followUpRemark(id);
    else openChat('remarks');
  });
  const hud = make('div', 'hud');
  const chat = make('div', 'chat');
  chat.setAttribute('role', 'dialog');
  const menu = make('div', 'menu');
  menu.setAttribute('role', 'menu');
  const panel = make('div', 'panel');
  panel.setAttribute('role', 'dialog');
  const balancePanel = make('div', 'balance-panel');
  balancePanel.setAttribute('role', 'dialog');

  let leaving = 0, running = true;
  const rig = HAGEMI.createRig(glCanvas, () => { if (running) { dispose(); send({ type: 'remount' }); } });
  if (!rig) { send({ type: 'error', message: 'webgl2-unavailable' }); return null; }
  const fx = HAGEMI.createFx(backCanvas, frontCanvas);
  const animator = HAGEMI.createAnimator(fx);

  let settings = { language: 'en', size: 'm', customSizePx: 0, bubbleScale: 100, hidden: false, muted: false, animation: 'balanced', followCursor: true, outfit: 'auto', quotaHoverDelayMs: 650, position: null };
  let ui = {};
  let updateState = { phase: 'idle' }, updateCard = null;
  let desktopState = { supported: false }, deskCard = null;
  let balanceState = { loading: false, rows: [], updatedAt: 0 };
  let sizeSlider = null, sizePxText = null, bubbleSlider = null, bubbleValText = null;
  let menuSizeSlider = null, menuSizeVal = null, menuBubbleSlider = null, menuBubbleVal = null;
  let sizeWheelTimer = 0;
  let hudRows = [];
  let scale = 0, pixelRatio = 0, screenRatio = 0, spriteW = 0, spriteH = 0;
  let x = 0, y = 0, vx = 0, vy = 0;
  let dragging = null;
  const abort = new AbortController();
  const listen = (target, type, handler, extra = {}) => target.addEventListener(type, handler, { signal: abort.signal, ...extra });
  const t = (key, fallback = '') => ui[key] || fallback;

  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  animator.setReducedMotion(reducedMotion.matches);
  listen(reducedMotion, 'change', () => animator.setReducedMotion(reducedMotion.matches));

  // ---- Art: requested over the sidecar bridge, one pose at a time --------------------------
  const blobs = new Map(), pendingArt = new Map(), poses = new Map(), building = new Map();
  let current = null, previous = null, fade = 1, fadeStart = 0, wantedPose = null, outfit = 'default';

  function resolvePose(name) {
    const winter = outfit === 'winter' && HAGEMI.outfits?.winter;
    // A festival with no winter art of its own keeps its costume rather than a stand-in pose.
    if (winter && winter[name] && !(winter[name].alias && name.startsWith('fest_'))) {
      const target = winter[name].alias || name;
      return { cacheKey: `winter:${name}`, artPrefix: 'winter/', artName: target, info: winter[target] || winter[name] };
    }
    return { cacheKey: name, artPrefix: '', artName: name, info: HAGEMI.rigData[name] };
  }

  function requestArt(name) {
    if (blobs.has(name)) return Promise.resolve(blobs.get(name));
    if (pendingArt.has(name)) return pendingArt.get(name).promise;
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    pendingArt.set(name, { promise, resolve });
    send({ type: 'art', name });
    return promise;
  }
  function receiveArt(name, data) {
    const entry = pendingArt.get(name);
    let blob = null;
    if (data) {
      const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
      blob = new Blob([bytes], { type: 'image/webp' });
      blobs.set(name, blob);
    }
    pendingArt.delete(name);
    entry?.resolve(blob);
  }
  const decode = blob => createImageBitmap(blob, { premultiplyAlpha: 'premultiply' });

  async function ensurePose(name) {
    const { cacheKey, artPrefix, artName, info } = resolvePose(name);
    if (poses.has(cacheKey)) return poses.get(cacheKey);
    if (building.has(cacheKey)) return building.get(cacheKey);
    const job = (async () => {
      if (!info) return null;
      const files = await Promise.all([
        requestArt(`${artPrefix}${artName}`),
        info.blink ? requestArt(`${artPrefix}blink/${artName}`) : null,
        ...['tail', 'under', 'cut'].map(layer => (info.tailRect ? requestArt(`${artPrefix}${layer}/${artName}`) : null)),
      ]);
      if (!files[0] || !running) return null;
      const layers = await Promise.all(files.map(blob => (blob ? decode(blob) : null)));
      const pose = rig.buildPose(name, ...layers, info);
      for (const layer of layers) layer?.close();
      poses.set(cacheKey, pose);
      // Keep only the poses in recent use on the GPU; the compressed art stays in memory.
      if (poses.size > POSE_CACHE) for (const [other, value] of poses) {
        if (value !== current && value !== previous && other !== resolvePose(wantedPose).cacheKey) { rig.freePose(value); poses.delete(other); break; }
      }
      return pose;
    })().finally(() => building.delete(cacheKey));
    building.set(cacheKey, job);
    return job;
  }
  async function preloadClones() {
    const { artPrefix, artName } = resolvePose('idle');
    const art = await requestArt(`${artPrefix}${artName}`);
    if (!art || !running) return;
    fx.setCloneImage(await createImageBitmap(art, { resizeWidth: 222, resizeHeight: 256, resizeQuality: 'high' }));
  }
  // The sidecar decides what she wears, since "automatic" follows the calendar.
  function wear(next) {
    if (!next || next === outfit) return;
    outfit = next;
    const target = wantedPose || 'idle';
    wantedPose = null;
    usePose(target);
    preloadClones();
    if (chatBuilt?.face) portrait(chatBuilt.face, 'idle', true);
  }
  function usePose(name) {
    if (wantedPose === name || !name) return;
    wantedPose = name;
    ensurePose(name).then(pose => {
      // Art for the outfit she just took off may still arrive late.
      if (!pose || wantedPose !== name || current === pose || poses.get(resolvePose(name).cacheKey) !== pose) return;
      previous = current;
      current = pose;
      // Her clickable outline follows the pose. The browser does the hit-testing, so it works
      // even where a plugin's iframe would swallow the page's own pointer events.
      hit.style.clipPath = pose.clipPath;
      fade = previous ? 0 : 1;
      fadeStart = performance.now();
      if (previous) animator.play('pop');
    });
  }
  // A small cut-out of a pose on a canvas: her face for the chat header, or all of her.
  async function portrait(canvas, name, face) {
    const { artPrefix, artName, info } = resolvePose(name);
    const blob = await requestArt(`${artPrefix}${artName}`);
    if (!blob || !info || !running) return;
    const bitmap = await createImageBitmap(blob);
    const ratio = Math.min(2, window.devicePixelRatio || 1), width = canvas.clientWidth || 40, height = canvas.clientHeight || 40;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    if (face && info.eyes) {
      const [[ax, ay], [bx, by]] = info.eyes, gap = Math.max(50, Math.hypot(bx - ax, by - ay)), size = gap * 3.3;
      ctx.drawImage(bitmap, (ax + bx) / 2 - size / 2, (ay + by) / 2 - size * 0.75, size, size, 0, 0, canvas.width, canvas.height);
    } else {
      const fit = Math.min(canvas.width / bitmap.width, canvas.height / bitmap.height);
      ctx.drawImage(bitmap, (canvas.width - bitmap.width * fit) / 2, canvas.height - bitmap.height * fit, bitmap.width * fit, bitmap.height * fit);
    }
    bitmap.close();
  }

  function currentHeightPx() {
    const custom = Number(settings.customSizePx);
    if (Number.isFinite(custom) && custom >= 80 && custom <= 500) return Math.round(custom);
    return SIZES[settings.size] || SIZES.m;
  }

  function pctFromHeight(px = currentHeightPx()) {
    return clamp(Math.round((px / SIZES.m) * 100), 40, 220);
  }

  function setRangeFill(input) {
    if (!input) return;
    const min = Number(input.min) || 0, max = Number(input.max) || 100, val = Number(input.value) || min;
    const pct = clamp(((val - min) / Math.max(1, max - min)) * 100, 0, 100);
    input.style.setProperty('--pct', `${pct}%`);
  }

  function applyBubbleScale() {
    const pct = clamp(Math.round(Number(settings.bubbleScale) || 100), 60, 180);
    bubble.style.setProperty('--bubble-scale', String(pct / 100));
    for (const [el, label] of [[bubbleSlider, bubbleValText], [menuBubbleSlider, menuBubbleVal]]) {
      if (el) { el.value = String(pct); setRangeFill(el); }
      if (label) label.textContent = `${pct}%`;
    }
    if (speech) placeBubble();
  }

  function applySize() {
    const height = currentHeightPx();
    scale = height / STAGE.h;
    screenRatio = window.devicePixelRatio || 1;
    pixelRatio = Math.min(2, screenRatio);
    spriteW = 500 * scale;
    spriteH = height;
    // The canvases are sized in whole screen pixels and shown at exactly that size: a canvas
    // stretched even a fraction of a pixel is resampled by the browser and goes soft.
    const pixelW = Math.ceil((STAGE.w + MARGIN * 2) * scale * pixelRatio), pixelH = Math.ceil((STAGE.h + MARGIN * 2) * scale * pixelRatio);
    stage.style.width = `${pixelW / pixelRatio}px`;
    stage.style.height = `${pixelH / pixelRatio}px`;
    hit.style.left = `${MARGIN * scale}px`;
    hit.style.top = `${MARGIN * scale}px`;
    hit.style.width = `${STAGE.w * scale}px`;
    hit.style.height = `${spriteH}px`;
    rig.resize(pixelW, pixelH);
    fx.resize(pixelW, pixelH);
    keepInBounds();
    const pct = pctFromHeight(height);
    for (const [el, label] of [[sizeSlider, sizePxText], [menuSizeSlider, menuSizeVal]]) {
      if (el) { el.value = String(pct); setRangeFill(el); }
      if (label) label.textContent = `${pct}%`;
    }
  }

  function createSliderBlock(parent, { label, min, max, step, value, onInput, onCommit, onReset }) {
    const block = make('div', 'slider-block', parent);
    const rowHead = make('div', 'slider-head', block);
    make('span', 'slider-label', rowHead).textContent = label;
    const valEl = make('span', 'slider-val', rowHead);
    valEl.textContent = `${value}%`;
    const resetBtn = make('button', 'slider-default', rowHead);
    resetBtn.type = 'button';
    resetBtn.textContent = ui.size_default || 'Default';
    const range = document.createElement('input');
    range.type = 'range';
    range.className = 'slider-track';
    range.setAttribute('aria-label', label);
    range.min = String(min);
    range.max = String(max);
    range.step = String(step);
    range.value = String(value);
    setRangeFill(range);
    range.addEventListener('input', () => {
      const nextVal = Number(range.value);
      valEl.textContent = `${nextVal}%`;
      setRangeFill(range);
      onInput(nextVal);
    });
    range.addEventListener('change', () => onCommit(Number(range.value)));
    resetBtn.addEventListener('click', onReset);
    block.appendChild(range);
    return { range, valEl };
  }



  const viewW = () => window.innerWidth, viewH = () => window.innerHeight;
  function keepInBounds() {
    if (docked) { x = docked === 'left' ? 0 : viewW(); y = clamp(y, spriteH * 0.3, Math.max(spriteH * 0.3, viewH() - spriteH * 0.3)); return; }
    const marginX = spriteW * 0.22, marginY = spriteH * 0.2;
    x = clamp(x, marginX, Math.max(marginX, viewW() - marginX));
    y = clamp(y, marginY, Math.max(marginY, viewH() - marginY));
  }

  // Her spot is kept as a fraction of the window: a hidden window measures zero when she
  // arrives, and a resize should carry her along rather than strand her.
  let anchor = null, docked = null;
  // The side pane, the app window and the desktop are different shapes, so each remembers its own spot.
  const positionKey = { desktop: 'desktopPosition', pane: 'panelPosition' }[home] || 'position';
  function placeInitial() {
    const p = settings[positionKey];
    anchor = p && Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: p.x, y: p.y } : null;
    docked = p && (p.dock === 'left' || p.dock === 'right') ? p.dock : null;
    settle();
  }
  function settle() {
    if (viewW() < 8 || viewH() < 8) return;
    if (!anchor) anchor = { x: home === 'pane' ? 0.5 : 1 - (spriteW * 0.7) / viewW(), y: 1 - (spriteH * 0.62) / viewH() };
    x = anchor.x * viewW();
    y = anchor.y * viewH();
    keepInBounds();
  }

  // ---- Bubble ---------------------------------------------------------------------------
  let lastKeyAt = -1e9, lastPointerAt = performance.now(), systemIdleMs = null;
  let speech = null, speechQueue = [];
  function placeBubble() {
    const width = bubble.offsetWidth, height = bubble.offsetHeight;
    const headX = docked === 'left' ? x + spriteW * 0.26 : docked === 'right' ? x - spriteW * 0.26 : x, top = y - spriteH * 0.52;
    let left = clamp(headX - width / 2, 8, Math.max(8, viewW() - width - 8)), topPx = top - height - 4, side = 'above';
    if (topPx < 6) {
      const roomRight = viewW() - (x + spriteW * 0.5);
      if (roomRight > width + 12) { left = x + spriteW * 0.46; side = 'right'; } else { left = Math.max(8, x - spriteW * 0.46 - width); side = 'left'; }
      topPx = clamp(y - spriteH * 0.38, 6, viewH() - height - 6);
    }
    bubble.style.transform = `translate3d(${left}px, ${topPx}px, 0)`;
    bubble.dataset.side = side;
    bubble.style.setProperty('--tail-x', `${clamp(headX - left, 18, width - 18)}px`);
  }
  function startSpeech(item) {
    const cjk = /[㐀-鿿぀-ヿ]/.test(item.text);
    speech = { ...item, chars: Array.from(item.text), shown: 0, clock: 0, step: cjk ? 0.042 : 0.019, finished: 0, hold: item.ms || clamp(1900 + item.text.length * (cjk ? 110 : 48), 2900, 9500) };
    bubbleText.textContent = '';
    bubbleMark.textContent = item.ai ? '✦' : '';
    bubble.dataset.ai = String(!!(item.ai && item.remarkId));
    bubbleReply.title = t('remarks_bubble_reply', 'Reply in chat');
    bubbleReply.setAttribute('aria-label', bubbleReply.title);
    bubble.classList.add('show');
    placeBubble();
    const mood = HAGEMI.MOODS[item.mood];
    if (mood && !sulking && !dragging && !docked && !HAGEMI.STATES[animator.state]?.keepPose) animator.override(mood, speech.hold + 600);
    animator.setTalking(true);
  }
  function stepSpeech(dt, now) {
    if (!speech) {
      // Keep quiet while someone is typing, then speak.
      if (speechQueue.length && (now - lastKeyAt > 1400 || now - speechQueue[0].queuedAt > 12000)) startSpeech(speechQueue.shift());
      return;
    }
    if (speech.shown < speech.chars.length) {
      speech.clock += dt;
      while (speech.clock >= speech.step && speech.shown < speech.chars.length) {
        speech.clock -= speech.step;
        speech.shown++;
      }
      bubbleText.textContent = speech.chars.slice(0, speech.shown).join('');
      placeBubble();
      if (speech.shown >= speech.chars.length) { speech.finished = now; animator.setTalking(false); }
    } else if (!bubble.matches(':hover') && now - speech.finished > speech.hold) {
      closeBubble();
    }
  }
  function closeBubble() {
    speech = null;
    animator.setTalking(false);
    bubble.classList.remove('show');
  }
  listen(bubble, 'click', closeBubble);

  // ---- HUD ------------------------------------------------------------------------------
  function renderHud() {
    hud.replaceChildren();
    for (const row of hudRows) {
      if (row.kind === 'head') {
        make('div', 'head', hud).textContent = row.label;
        continue;
      }
      if (row.kind === 'tiles') {
        const tiles = make('div', 'tiles', hud);
        for (const tile of row.tiles || []) {
          const cell = make('div', 'tile', tiles);
          make('b', 'tile-value', cell).textContent = tile.value;
          make('span', 'tile-label', cell).textContent = tile.label;
        }
        continue;
      }
      // A head-less group, like the agents, sits under a hairline instead.
      if (row.kind === 'rule') { make('div', 'rule', hud); continue; }
      const line = make('div', 'row', hud);
      make('span', 'label', line).textContent = row.label;
      if (row.level != null) {
        const meter = make('span', 'meter', line);
        const fill = make('span', 'fill', meter);
        fill.style.width = `${Math.round(row.level * 100)}%`;
        fill.dataset.tone = row.tone || (row.level < 0.1 ? 'bad' : row.level < 0.25 ? 'warn' : 'ok');
      }
      make('span', 'value', line).textContent = row.value;
    }
  }
  function placeHud() {
    const width = hud.offsetWidth, height = hud.offsetHeight;
    const left = clamp(x - width / 2, 8, viewW() - width - 8);
    const below = y + spriteH * 0.52 + 6;
    const top = below + height < viewH() ? below : clamp(y - spriteH * 0.52 - height - 6, 6, viewH() - height - 6);
    hud.style.transform = `translate3d(${left}px, ${top}px, 0)`;
  }
  let hoverTimer = 0;
  const menuOpen = () => menu.classList.contains('show'), panelOpen = () => panel.classList.contains('show'), chatOpen = () => chat.classList.contains('show');
  function showHud() { if (hudRows.length && !dragging && !menuOpen() && !panelOpen() && !balancePanel.classList.contains('show')) { renderHud(); hud.classList.add('show'); placeHud(); animator.setMood({ showStash: true }); } }
  function hideHud() { hud.classList.remove('show'); animator.setMood({ showStash: false }); }

  // ---- Menu -----------------------------------------------------------------------------
  // The desktop window, as the menu and settings offer it: float, come back, or set it up.
  function floatAction() {
    if (home === 'desktop') return { icon: '🏠', label: t('menu_back', 'Back to the side pane'), run: () => send({ type: 'desktop', action: 'pause' }) };
    if (!desktopState.supported) return null;
    if (desktopState.installed && desktopState.enabled && desktopState.running) return null;
    if (desktopState.installed) return { icon: '🪟', label: t('menu_float', 'Float on the desktop'), run: () => send({ type: 'desktop', action: 'resume' }) };
    return { icon: '🪟', label: `${t('menu_float', 'Float on the desktop')}…`, run: () => openPanel('desktop') };
  }
  let menuAt = null;
  function openMenu(px, py) {
    menuAt = { x: px, y: py };
    // The status panel would open behind the menu once the hover delay ran out.
    clearTimeout(hoverTimer);
    hideHud();
    menu.replaceChildren();
    const item = (icon, label, action, { checked, lead } = {}) => {
      const entry = button(`item${lead ? ' lead' : ''}`, menu, null, () => { closeMenu(); action(); });
      entry.setAttribute('role', checked === undefined ? 'menuitem' : 'menuitemcheckbox');
      if (checked !== undefined) entry.setAttribute('aria-checked', String(!!checked));
      make('span', 'icon', entry).textContent = icon;
      entry.appendChild(document.createTextNode(label));
      if (checked) make('span', 'check', entry).textContent = '✓';
    };
    const divider = () => make('div', 'divider', menu);
    item('💬', t('chat_menu', 'Chat with Hagemi…'), () => openChat('chat'), { lead: true });
    item('🗨️', t('talk', 'Say something'), () => send({ type: 'talk' }));
    item('🤚', t('pat', 'Pat her head'), () => petted());
    item('💰', t('check_balance', 'Check quota & balance…'), () => openBalancePanel(true));
    divider();
    const menuSliders = make('div', 'menu-sliders', menu);
    const mPet = createSliderBlock(menuSliders, {
      label: ui.pet_size || 'Pet size',
      min: 40,
      max: 220,
      step: 5,
      value: pctFromHeight(),
      onInput: pct => {
        settings.size = 'm';
        settings.customSizePx = pct === 100 ? 0 : Math.round((pct / 100) * SIZES.m);
        applySize();
      },
      onCommit: pct => patch({ size: 'm', customSizePx: pct === 100 ? 0 : Math.round((pct / 100) * SIZES.m) }),
      onReset: () => patch({ size: 'm', customSizePx: 0 }),
    });
    menuSizeSlider = mPet.range;
    menuSizeVal = mPet.valEl;
    const mBubble = createSliderBlock(menuSliders, {
      label: ui.bubble_size || 'Bubble size',
      min: 60,
      max: 180,
      step: 5,
      value: clamp(Math.round(Number(settings.bubbleScale) || 100), 60, 180),
      onInput: pct => {
        settings.bubbleScale = pct;
        applyBubbleScale();
      },
      onCommit: pct => patch({ bubbleScale: pct }),
      onReset: () => patch({ bubbleScale: 100 }),
    });
    menuBubbleSlider = mBubble.range;
    menuBubbleVal = mBubble.valEl;
    divider();
    const float = floatAction();
    if (float) item(float.icon, float.label, float.run);
    item('🔇', t('mute', 'Mute comments'), () => patch({ muted: !settings.muted }), { checked: !!settings.muted });
    item('✨', t('ai', 'AI comments'), () => patch({ ai: { enabled: !settings.ai?.enabled } }), { checked: !!settings.ai?.enabled });
    item('💤', t('hide', 'Hide for 1 hour'), () => patch({ hiddenUntil: Date.now() + 3600000 }));
    divider();
    item('⚙️', t('settings', 'Settings…'), () => openPanel());
    // The labels carry their own emoji for older menus; here it moves into the icon column.
    const updateLabel = ((updateState.phase === 'available' ? ui.update_available_menu : ui.update_menu) || 'Check for updates…').replace(/^\p{Extended_Pictographic}️?\s*/u, '');
    item(updateState.phase === 'available' ? '✨' : '🐾', updateLabel, () => {
      openPanel('about');
      // A check is cached for a minute, so a click after a recent one does not ask GitHub again.
      if (['idle', 'current', 'error'].includes(updateState.phase)) send({ type: 'update_check' });
    });
    menu.classList.add('show');
    const width = menu.offsetWidth, height = menu.offsetHeight;
    menu.style.transform = `translate3d(${clamp(px, 6, viewW() - width - 6)}px, ${clamp(py, 6, viewH() - height - 6)}px, 0)`;
    syncDesktop();
  }
  function closeMenu() { menuAt = null; menuSizeSlider = menuSizeVal = menuBubbleSlider = menuBubbleVal = null; if (menuOpen()) { menu.classList.remove('show'); syncDesktop(); } }
  function renderBalancePanel() {
    if (!balancePanel.classList.contains('show')) return;
    balancePanel.replaceChildren();
    const head = make('div', 'panel-head', balancePanel);
    make('b', '', head).textContent = ui.balance_title || 'Quota & Balance';
    const close = make('button', 'panel-close', head);
    close.type = 'button';
    close.setAttribute('aria-label', ui.close || 'Close');
    close.textContent = '×';
    close.addEventListener('click', closeBalancePanel);

    const list = make('div', 'balance-list', balancePanel);
    const rows = balanceState.rows;
    if (!rows.length) {
      make('div', 'panel-note', list).textContent = balanceState.loading ? (ui.balance_refreshing || 'Checking…') : (ui.balance_empty || 'No data yet.');
    } else {
      for (const row of rows) {
        if (row.kind === 'head') {
          make('div', 'balance-group', list).textContent = row.label;
          continue;
        }
        const line = make('div', 'balance-row', list);
        make('span', 'label', line).textContent = row.label;
        if (row.level != null) {
          const meter = make('span', 'meter', line);
          const fill = make('span', 'fill', meter);
          fill.style.width = `${Math.round(row.level * 100)}%`;
          fill.dataset.tone = row.level < 0.1 ? 'bad' : row.level < 0.25 ? 'warn' : 'ok';
        }
        make('span', 'value', line).textContent = row.value;
      }
    }

    const foot = make('div', 'balance-foot', balancePanel);
    const meta = make('span', 'balance-meta', foot);
    if (balanceState.loading) {
      meta.textContent = ui.balance_refreshing || 'Checking…';
    } else if (balanceState.updatedAt) {
      const time = new Date(balanceState.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      meta.textContent = (ui.balance_updated || 'Updated at {time}').replace('{time}', time);
    }
    const refreshBtn = make('button', 'size-reset', foot);
    refreshBtn.type = 'button';
    refreshBtn.textContent = ui.balance_refresh || 'Refresh';
    refreshBtn.disabled = balanceState.loading;
    refreshBtn.addEventListener('click', () => {
      balanceState.loading = true;
      renderBalancePanel();
      send({ type: 'query_balance', speak: true });
    });
  }

  function placeDialog(el) {
    const width = el.offsetWidth, height = el.offsetHeight;
    const left = x + spriteW * 0.5 + width + 10 < viewW() ? x + spriteW * 0.5 : Math.max(8, x - spriteW * 0.5 - width);
    el.style.transform = `translate3d(${clamp(left, 8, Math.max(8, viewW() - width - 8))}px, ${clamp(y - height / 2, 8, Math.max(8, viewH() - height - 8))}px, 0)`;
  }

  function openBalancePanel(speak = false, { test = false } = {}) {
    closeMenu();
    closePanel();
    closeChat();
    balanceState.loading = true;
    balancePanel.classList.add('show');
    renderBalancePanel();
    placeDialog(balancePanel);
    syncDesktop();
    send({ type: 'query_balance', speak, test });
  }
  function closeBalancePanel() { if (balancePanel.classList.contains('show')) { balancePanel.classList.remove('show'); syncDesktop(); } }
  for (const type of ['keydown', 'keyup', 'keypress']) listen(balancePanel, type, event => { event.stopPropagation(); if (event.key === 'Escape') closeBalancePanel(); });

  // A closed shadow root hides its insides from the window, so clicks are told apart in two places:
  // the window only sees clicks elsewhere in the app, and the root sees which of her parts was hit.
  // The chat stays open on purpose: you may want to read code while talking.
  listen(window, 'pointerdown', event => { if (!event.composedPath().includes(host)) { closeMenu(); closePanel(); closeBalancePanel(); } }, { capture: true });
  listen(root, 'pointerdown', event => {
    const path = event.composedPath();
    if (!path.includes(menu)) closeMenu();
    if (!path.includes(panel) && !path.includes(menu)) closePanel();
    if (!path.includes(balancePanel) && !path.includes(menu)) closeBalancePanel();
  }, { capture: true });

  // ---- Settings -------------------------------------------------------------------------
  // Settings live on the pet: the app offers plugins no way to open a pane on demand.
  let modelChoices = [], usage = null;
  let apiTestState = null, apiTestReqId = 0, apiTestButton = null, apiTestStatus = null;
  function isValidHttpUrl(value) {
    const trimmed = String(value || '').trim();
    if (!trimmed || /\s/.test(trimmed)) return false;
    try {
      const parsed = new URL(trimmed);
      return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname);
    } catch {
      return false;
    }
  }
  function renderApiTest() {
    if (!apiTestButton || !apiTestStatus) return;
    const testing = apiTestState?.phase === 'testing';
    apiTestButton.disabled = testing;
    apiTestButton.textContent = testing ? (ui.ai_testing || 'Testing…') : (ui.ai_test || 'Test API connection');
    if (!apiTestState || testing) {
      apiTestStatus.textContent = '';
      apiTestStatus.removeAttribute('data-state');
      apiTestStatus.style.display = 'none';
      return;
    }
    apiTestStatus.style.display = 'block';
    apiTestStatus.dataset.state = apiTestState.phase;
    const prefix = apiTestState.phase === 'ok' ? (ui.ai_test_ok || 'Connected: ') : (ui.ai_test_fail || 'Failed: ');
    apiTestStatus.textContent = `${prefix}${apiTestState.text || ''}`;
  }
  function renderUpdate() {
    if (!updateCard) return;
    updateCard.replaceChildren();
    const title = make('div', 'update-title', updateCard);
    make('span', 'update-paw', title).textContent = '🐾';
    make('b', '', title).textContent = ui.update_title;
    const version = [updateState.currentVersion && `v${updateState.currentVersion}`, updateState.currentSha?.slice(0, 7)].filter(Boolean).join(' · ');
    if (version) make('span', 'update-version', title).textContent = version;
    const status = make('div', 'panel-note update-status', updateCard);
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.textContent = ui[`update_status_${updateState.phase}`] || ui.update_status_idle;
    if (['available', 'manual'].includes(updateState.phase) && updateState.latestSha) status.textContent += ` (${updateState.latestVersion ? `v${updateState.latestVersion}` : updateState.latestSha.slice(0, 7)})`;
    if (updateState.reason) make('div', 'panel-note update-reason', updateCard).textContent = ui[`update_reason_${updateState.reason}`] || '';
    const action = button('update-button', updateCard);
    const install = updateState.phase === 'available' && updateState.canInstall;
    action.textContent = install ? ui.update_install : updateState.phase === 'checking' ? ui.update_checking : updateState.phase === 'installing' ? ui.update_installing : updateState.phase === 'installed' ? ui.update_installed : ui.update_check;
    action.disabled = ['checking', 'installing', 'installed'].includes(updateState.phase);
    action.addEventListener('click', () => send({ type: install ? 'update_install' : 'update_check' }));
  }
  // The floating desktop window: what it is doing, and the one button that moves it along.
  function renderDesktop() {
    if (!deskCard) return;
    deskCard.replaceChildren();
    deskCard.style.display = desktopState.supported ? '' : 'none';
    if (!desktopState.supported) return;
    const title = make('div', 'update-title', deskCard);
    make('span', 'update-paw', title).textContent = '🪟';
    make('b', '', title).textContent = t('section_desktop', 'Floating desktop pet');
    const status = make('div', 'panel-note update-status', deskCard);
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const action = (label, what, soft) => button(`update-button${soft ? ' soft' : ''}`, deskCard, label, () => send({ type: 'desktop', action: what }));
    const shortcut = () => {
      if (!shortcutKeys) return;
      const hint = make('div', 'desk-hint', deskCard);
      const [before, after = ''] = t('desktop_shortcut', 'Show or hide me: {key}').split('{key}');
      hint.append(before);
      make('kbd', '', hint).textContent = shortcutKeys;
      hint.append(after);
    };
    const { installed, enabled, running, connected, installing, progress, error } = desktopState;
    if (installing) {
      const phase = progress?.phase || 'download';
      const percent = progress?.total ? Math.round((progress.received / progress.total) * 100) : 0;
      status.textContent = phase === 'download' ? fillIn(t('desktop_downloading', 'Downloading… {percent}%'), { percent }) : t(`desktop_${phase === 'verify' ? 'verifying' : 'unpacking'}`, '…');
      const bar = make('div', 'desk-progress', deskCard);
      make('span', '', bar).style.width = `${phase === 'download' ? Math.max(4, percent) : 100}%`;
      return;
    }
    if (!installed) {
      status.textContent = error === 'setup_failed' ? t('desktop_error_setup') : t('desktop_intro', 'Let me float anywhere on your desktop, over every app.');
      action(error === 'setup_failed' ? t('desktop_retry', 'Try again') : t('desktop_setup', '✨ Set up floating pet'), 'setup');
      make('div', 'desk-hint', deskCard).textContent = t('desktop_setup_size', '');
      if (desktopState.setupCommand) {
        make('div', 'desk-hint', deskCard).textContent = t('desktop_or_run', 'Or run this in a terminal:');
        const row = make('div', 'desk-cmd', deskCard);
        const code = make('code', '', row);
        code.textContent = desktopState.setupCommand;
        const copy = button('', row, t('desktop_copy', 'Copy'), async () => {
          try { await navigator.clipboard.writeText(desktopState.setupCommand); } catch {
            const range = document.createRange();
            range.selectNodeContents(code);
            const selection = root.getSelection ? root.getSelection() : window.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
          }
          copy.textContent = t('desktop_copied', 'Copied!');
          setTimeout(() => { copy.textContent = t('desktop_copy', 'Copy'); }, 1600);
        });
      }
      return;
    }
    if (error === 'crashed') {
      status.textContent = t('desktop_error_crashed');
      action(t('desktop_retry', 'Try again'), 'resume');
      return;
    }
    if (enabled) {
      status.textContent = running && (connected || home === 'desktop') ? t('desktop_running') : t('desktop_starting');
      action(t('desktop_back', 'Back to the side pane'), 'pause', true);
      shortcut();
      return;
    }
    status.textContent = t('desktop_paused');
    action(t('desktop_float', 'Float on the desktop'), 'resume');
  }
  // The show/hide shortcut as the keyboard prints it. The desktop window says which one it got;
  // elsewhere the first choice is shown.
  const keyLabel = accelerator => (!accelerator ? '' : /Mac/i.test(navigator.platform)
    ? accelerator.replace('Control', '⌃').replace('Alt', '⌥').replace('Shift', '⇧').replace(/\+/g, '')
    : accelerator.replace('Control', 'Ctrl'));
  let shortcutKeys = keyLabel('Control+Alt+H');
  desk?.shortcut?.().then(accelerator => { shortcutKeys = keyLabel(accelerator); renderDesktop(); }).catch(() => {});
  const fillIn = (template, vars) => String(template).replace(/\{(\w+)\}/g, (whole, key) => (vars[key] === undefined ? whole : String(vars[key])));

  // The settings, in tabs of a size that fits a narrow pane. It remembers the tab it was left on.
  let panelTab = 'pet', panelBody = null, tabButtons = {};
  const TABS = [['pet', '🐾', 'tab_pet', 'Pet'], ['ai', '✨', 'tab_ai', 'AI'], ['desktop', '🪟', 'tab_desktop', 'Desktop'], ['about', '💜', 'tab_about', 'About']];
  function showTab(name, focusTab) {
    if (name === 'desktop' && !desktopState.supported) name = 'pet';
    panelTab = name;
    for (const [key, entry] of Object.entries(tabButtons)) {
      const on = key === name;
      entry.tab.setAttribute('aria-selected', String(on));
      entry.tab.tabIndex = on ? 0 : -1;
      entry.pane.hidden = !on;
      if (on && focusTab) entry.tab.focus();
    }
    if (panelBody) panelBody.scrollTop = 0;
  }
  // The little dot on a tab that has news: an update is ready.
  function markTabs() {
    if (tabButtons.about) tabButtons.about.tab.dataset.news = String(updateState.phase === 'available');
    if (tabButtons.desktop) tabButtons.desktop.tab.hidden = !desktopState.supported;
  }
  function openPanel(focus) {
    closeBalancePanel();
    panel.replaceChildren();
    const s = settings, ai = settings.ai || {}, bal = settings.balance || {};
    if (TABS.some(([key]) => key === focus)) panelTab = focus;
    const head = make('div', 'panel-head', panel);
    make('b', '', head).textContent = ui.settings_title || 'Hagemi settings';
    const close = button('panel-close', head, '×', closePanel);
    close.setAttribute('aria-label', ui.close || 'Close');
    const strip = make('div', 'tabs', panel);
    strip.setAttribute('role', 'tablist');
    panelBody = make('div', 'panel-body', panel);
    tabButtons = {};
    for (const [key, icon, label, fallback] of TABS) {
      const tab = button('tab', strip);
      tab.setAttribute('role', 'tab');
      make('span', 'tab-icon', tab).textContent = icon;
      make('span', 'tab-label', tab).textContent = t(label, fallback);
      const pane = make('div', 'pane', panelBody);
      pane.setAttribute('role', 'tabpanel');
      tab.addEventListener('click', () => showTab(key));
      tabButtons[key] = { tab, pane };
    }
    // Arrow keys move between tabs, as in any tab bar.
    listen(strip, 'keydown', event => {
      const order = TABS.map(([key]) => key).filter(key => !tabButtons[key].tab.hidden);
      const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
      if (!step) return;
      event.preventDefault();
      showTab(order[(order.indexOf(panelTab) + step + order.length) % order.length], true);
    });
    // Each control goes into the tab being filled.
    let into = tabButtons.pet.pane;
    const textInput = (value, { placeholder = '', secret = false, maxLength = 300, onChange }) => {
      const control = document.createElement('input');
      control.type = secret ? 'password' : 'text';
      control.value = value || '';
      control.placeholder = placeholder;
      control.maxLength = maxLength;
      control.spellcheck = false;
      control.autocomplete = 'off';
      control.addEventListener('change', () => onChange(control.value));
      return control;
    };

    const section = title => { make('div', 'panel-section', into).textContent = title; };
    const field = (label, control) => {
      const row = make('label', 'field', into);
      make('span', '', row).textContent = label;
      row.appendChild(control);
    };
    const select = (value, options, onChange) => {
      const control = document.createElement('select');
      for (const [key, text] of options) {
        const option = document.createElement('option');
        option.value = key;
        option.textContent = text;
        control.appendChild(option);
      }
      control.value = value;
      control.addEventListener('change', () => onChange(control.value));
      return control;
    };
    const check = (value, onChange) => {
      const control = document.createElement('input');
      control.type = 'checkbox';
      control.checked = !!value;
      control.addEventListener('change', () => onChange(control.checked));
      return control;
    };
    const number = (value, min, max, onChange, step = null) => {
      const control = document.createElement('input');
      control.type = 'number';
      control.min = min;
      control.max = max;
      if (step != null) control.step = step;
      control.value = value;
      control.addEventListener('change', () => onChange(Number(control.value)));
      return control;
    };

    // Pet
    field(ui.language || 'Language', select(s.language, [['auto', ui.language_auto], ['en', ui.language_en], ['zhs', ui.language_zhs]], value => patch({ language: value })));
    const petCtrl = createSliderBlock(into, {
      label: ui.pet_size || 'Pet size',
      min: 40,
      max: 220,
      step: 5,
      value: pctFromHeight(),
      onInput: pct => {
        settings.size = 'm';
        settings.customSizePx = pct === 100 ? 0 : Math.round((pct / 100) * SIZES.m);
        applySize();
      },
      onCommit: pct => patch({ size: 'm', customSizePx: pct === 100 ? 0 : Math.round((pct / 100) * SIZES.m) }),
      onReset: () => patch({ size: 'm', customSizePx: 0 }),
    });
    sizeSlider = petCtrl.range;
    sizePxText = petCtrl.valEl;
    const bubbleCtrl = createSliderBlock(into, {
      label: ui.bubble_size || 'Bubble size',
      min: 60,
      max: 180,
      step: 5,
      value: clamp(Math.round(Number(s.bubbleScale) || 100), 60, 180),
      onInput: pct => {
        settings.bubbleScale = pct;
        applyBubbleScale();
      },
      onCommit: pct => patch({ bubbleScale: pct }),
      onReset: () => patch({ bubbleScale: 100 }),
    });
    bubbleSlider = bubbleCtrl.range;
    bubbleValText = bubbleCtrl.valEl;
    make('div', 'panel-note', into).textContent = ui.size_wheel_hint || '';
    field(ui.animation || 'Animation', select(s.animation, [['smooth', ui.animation_smooth], ['balanced', ui.animation_balanced], ['saver', ui.animation_saver]], value => patch({ animation: value })));
    field(ui.chattiness || 'Chattiness', select(s.chattiness, [['quiet', ui.chattiness_quiet], ['normal', ui.chattiness_normal], ['chatty', ui.chattiness_chatty]], value => patch({ chattiness: value })));
    field(ui.followCursor || 'Watch the cursor', check(s.followCursor, value => patch({ followCursor: value })));
    field(ui.outfit || 'Outfit', select(s.outfit || 'auto', [['auto', ui.outfit_auto], ['default', ui.outfit_default], ['winter', ui.outfit_winter]], value => patch({ outfit: value })));
    field(ui.quotaHoverDelayMs || 'Quota hover delay (ms, 0 = instant)', number(s.quotaHoverDelayMs, 0, 10000, value => patch({ quotaHoverDelayMs: value })));
    field(ui.mute || 'Mute comments', check(s.muted, value => patch({ muted: value })));

    // AI
    into = tabButtons.ai.pane;
    field(ui.ai_enabled || 'Use AI', check(ai.enabled, value => patch({ ai: { enabled: value } })));
    const provider = ai.provider || 'antigravity';
    field(ui.ai_provider || 'AI source', select(provider, [
      ['antigravity', ui.ai_provider_antigravity || 'Antigravity (built-in)'],
      ['openai', ui.ai_provider_openai || 'Custom OpenAI-compatible'],
      ['anthropic', ui.ai_provider_anthropic || 'Custom Anthropic'],
      ['gemini', ui.ai_provider_gemini || 'Custom Gemini'],
    ], value => {
      apiTestReqId++;
      apiTestState = null;
      patch({ ai: { provider: value } });
      rerenderPanel();
    }));
    apiTestButton = null;
    apiTestStatus = null;
    if (provider === 'antigravity') {
      // Her models, tried in order: the first answers, and each next one takes over when it fails.
      const list = Array.isArray(ai.models) && ai.models.length ? ai.models : [];
      const setList = next => { patch({ ai: { models: next } }); rerenderPanel(); };
      section(ui.ai_models || 'Models, tried in order');
      const rows = make('div', 'model-list', into);
      // Dragged into order. The row follows the pointer and the list commits on release; with the
      // keyboard, Alt+Up and Alt+Down move the focused row.
      const rank = () => [...rows.querySelectorAll('.model-row')].forEach((row, index) => { row.firstChild.textContent = String(index + 1); });
      const order = () => [...rows.querySelectorAll('.model-row')].map(row => row.dataset.model);
      list.forEach(label => {
        const row = make('div', 'model-row', rows);
        row.dataset.model = label;
        row.tabIndex = 0;
        row.title = ui.ai_model_drag || 'Drag to reorder';
        row.setAttribute('aria-label', label);
        make('span', 'model-rank', row);
        const name = make('span', 'model-name', row);
        name.textContent = label;
        if (modelChoices.length && !modelChoices.includes(label)) row.classList.add('unknown');
        make('span', 'model-grip', row).textContent = '⠿';
        const remove = button('model-btn', row, '×', () => setList(list.filter(other => other !== label)));
        remove.disabled = list.length < 2;
        remove.title = ui.ai_model_remove || 'Remove';
        remove.setAttribute('aria-label', `${remove.title}: ${label}`);
        let drag = null;
        listen(row, 'pointerdown', event => {
          if (event.button !== 0 || list.length < 2 || event.target.closest('button')) return;
          event.preventDefault();
          row.setPointerCapture(event.pointerId);
          drag = { id: event.pointerId, startY: event.clientY, top: row.offsetTop };
          row.classList.add('dragging');
        });
        listen(row, 'pointermove', event => {
          if (!drag || event.pointerId !== drag.id) return;
          // Swap with a neighbour once the row passes its middle, then keep following the pointer.
          const centre = drag.top + event.clientY - drag.startY + row.offsetHeight / 2;
          const middle = other => other.offsetTop + other.offsetHeight / 2;
          const after = () => (row.nextElementSibling?.classList.contains('model-row') ? row.nextElementSibling : null);
          // Neighbours move around the dragged row: moving the row itself would drop its pointer capture.
          while (row.previousElementSibling && centre < middle(row.previousElementSibling)) rows.insertBefore(row.previousElementSibling, row.nextElementSibling);
          while (after() && centre > middle(after())) rows.insertBefore(after(), row);
          row.style.transform = `translateY(${drag.top + event.clientY - drag.startY - row.offsetTop}px)`;
          rank();
        });
        const drop = event => {
          if (!drag || event.pointerId !== drag.id) return;
          drag = null;
          row.classList.remove('dragging');
          row.style.transform = '';
          const next = order();
          if (next.join('\n') !== list.join('\n')) setList(next);
        };
        listen(row, 'pointerup', drop);
        listen(row, 'pointercancel', drop);
        listen(row, 'keydown', event => {
          const step = event.altKey && { ArrowUp: -1, ArrowDown: 1 }[event.key];
          const index = list.indexOf(label);
          if (!step || !list[index + step]) return;
          event.preventDefault();
          const next = [...list];
          [next[index], next[index + step]] = [next[index + step], next[index]];
          setList(next);
          // The panel was rebuilt: keep the keyboard on the row that moved.
          [...panel.querySelectorAll('.model-row')].find(other => other.dataset.model === label)?.focus();
        });
      });
      rank();
      const addable = modelChoices.filter(label => !list.includes(label));
      if (addable.length && list.length < 8) {
        const add = select('', [['', ui.ai_model_add || '+ Add a model…'], ...addable.map(label => [label, label])], value => { if (value) setList([...list, value]); });
        add.className = 'model-add';
        rows.appendChild(add);
      }
      field(ui.ai_fallbackToOthers || 'If all of these fail, try other Gemini models', check(ai.fallbackToOthers !== false, value => patch({ ai: { fallbackToOthers: value } })));
    } else {
      const baseHints = {
        openai: 'https://api.openai.com/v1',
        anthropic: 'https://api.anthropic.com/v1',
        gemini: 'https://generativelanguage.googleapis.com/v1beta',
      };
      const modelHints = {
        openai: 'gpt-5.4-nano / deepseek-flash',
        anthropic: 'claude-haiku-5-5',
        gemini: 'gemini-3.5-flash-lite',
      };
      const cfg = ai.custom?.[provider] || {};
      const baseUrlInput = textInput(cfg.baseUrl, {
        placeholder: baseHints[provider] || '',
        maxLength: 300,
        onChange: value => {
          apiTestReqId++;
          apiTestState = null;
          renderApiTest();
          patch({ ai: { custom: { [provider]: { baseUrl: value } } } });
          syncBaseUrlError();
        },
      });
      const apiKeyInput = textInput('', {
        placeholder: cfg.hasApiKey ? (ui.balance_apiKey_saved || 'Saved (type to replace)') : (ui.ai_apiKey_placeholder || 'Blank = HAGEMI_API_KEY / local'),
        secret: true,
        maxLength: 300,
        onChange: value => {
          apiTestReqId++;
          apiTestState = null;
          renderApiTest();
          patch({ ai: { custom: { [provider]: { apiKey: value } } } });
        },
      });
      const apiModelInput = textInput(cfg.model, {
        placeholder: modelHints[provider] || '',
        maxLength: 120,
        onChange: value => {
          apiTestReqId++;
          apiTestState = null;
          renderApiTest();
          patch({ ai: { custom: { [provider]: { model: value } } } });
        },
      });
      field(ui.ai_apiBaseUrl || 'API Base URL', baseUrlInput);
      const baseUrlError = make('div', 'field-error', into);
      baseUrlError.setAttribute('role', 'alert');
      const syncBaseUrlError = () => {
        const raw = baseUrlInput.value.trim();
        const invalid = Boolean(raw) && !isValidHttpUrl(raw);
        baseUrlInput.setAttribute('aria-invalid', invalid ? 'true' : 'false');
        baseUrlError.textContent = invalid ? (ui.ai_apiBaseUrl_invalid || 'URL must start with http:// or https://') : '';
        baseUrlError.style.display = invalid ? 'block' : 'none';
        return !invalid;
      };
      baseUrlInput.addEventListener('input', syncBaseUrlError);
      syncBaseUrlError();
      field(ui.ai_apiKey || 'API Key', apiKeyInput);
      field(ui.ai_apiModel || 'Custom model', apiModelInput);
      apiTestButton = make('button', 'update-button api-test-btn', into);
      apiTestButton.type = 'button';
      apiTestButton.addEventListener('click', () => {
        const entry = { baseUrl: baseUrlInput.value, model: apiModelInput.value };
        if (apiKeyInput.value !== '') entry.apiKey = apiKeyInput.value;
        const draft = { provider, custom: { [provider]: entry } };
        const nextCustom = { ...(settings.ai?.custom || {}) };
        const mergedEntry = { ...(nextCustom[provider] || {}), ...entry };
        if (entry.apiKey !== undefined) {
          mergedEntry.hasApiKey = !!String(entry.apiKey).trim();
          mergedEntry.apiKey = '';
        }
        nextCustom[provider] = mergedEntry;
        settings = { ...settings, ai: { ...settings.ai, provider, custom: nextCustom } };
        syncBaseUrlError();
        const reqId = ++apiTestReqId;
        apiTestState = { phase: 'testing' };
        renderApiTest();
        send({ type: 'ai_test', id: reqId, ai: draft });
      });
      apiTestStatus = make('div', 'panel-note api-test-status', into);
      apiTestStatus.setAttribute('role', 'status');
      apiTestStatus.setAttribute('aria-live', 'polite');
      renderApiTest();
    }
    field(ui.ai_contextLevel || 'What she can see', select(ai.contextLevel, [['minimal', ui.context_minimal], ['titles', ui.context_titles], ['snippets', ui.context_snippets]], value => patch({ ai: { contextLevel: value } })));
    field(ui.ai_minIntervalMin || 'Seconds between', number(Math.round((ai.minIntervalMin ?? 2) * 60), 10, 86400, value => patch({ ai: { minIntervalMin: Math.round(value) / 60 } }), 5));
    field(ui.ai_maxPerHour || 'Max per hour', number(ai.maxPerHour, 0, 360, value => patch({ ai: { maxPerHour: value } })));
    field(ui.ai_maxPerDay || 'Max per day', number(ai.maxPerDay, 0, 3000, value => patch({ ai: { maxPerDay: value } })));
    field(ui.ai_dailyTokenBudget || 'Daily token budget', number(ai.dailyTokenBudget, 0, 2000000, value => patch({ ai: { dailyTokenBudget: value } })));
    if (provider === 'antigravity') {
      field(ui.ai_pauseBelowQuota || 'Stop below quota %', number(Math.round((ai.pauseBelowQuota ?? 0.1) * 100), 0, 100, value => patch({ ai: { pauseBelowQuota: value / 100 } })));
    }
    field(ui.ai_onlyWhenFocused || 'Only when focused', check(ai.onlyWhenFocused, value => patch({ ai: { onlyWhenFocused: value } })));
    const persona = document.createElement('textarea');
    persona.rows = 2;
    persona.maxLength = 600;
    persona.value = ai.personaExtra || '';
    persona.addEventListener('change', () => patch({ ai: { personaExtra: persona.value } }));
    field(ui.ai_personaExtra || 'Extra persona notes', persona);
    if (usage) {
      section(ui.section_usage || 'Usage today');
      make('div', 'panel-note', into).textContent = (ui.usage || '{calls} AI comments, about {tokens} tokens').replace('{calls}', usage.calls).replace('{tokens}', usage.tokens);
    }

    section(ui.section_balance || 'Third-party balance');
    field(ui.balance_enabled || 'Enable balance query', check(bal.enabled, value => { patch({ balance: { enabled: value } }); rerenderPanel(); }));
    if (bal.enabled) {
      field(ui.balance_provider || 'Provider', select(bal.provider || 'auto', [
        ['auto', ui.balance_provider_auto || 'Auto'],
        ['deepseek', ui.balance_provider_deepseek || 'DeepSeek'],
        ['openai_billing', ui.balance_provider_openai || 'OpenAI / OneAPI'],
        ['custom_json', ui.balance_provider_custom || 'Custom JSON'],
      ], value => patch({ balance: { provider: value } })));
      field(ui.balance_label || 'Display name', textInput(bal.label, { placeholder: 'API', maxLength: 24, onChange: value => patch({ balance: { label: value } }) }));
      field(ui.balance_baseUrl || 'Base URL', textInput(bal.baseUrl, { placeholder: 'https://api.deepseek.com', maxLength: 300, onChange: value => patch({ balance: { baseUrl: value } }) }));
      field(ui.balance_apiKey || 'API Key', textInput('', { placeholder: bal.hasApiKey ? (ui.balance_apiKey_saved || 'Saved (type to replace)') : 'sk-...', secret: true, maxLength: 300, onChange: value => patch({ balance: { apiKey: value } }) }));
      field(ui.balance_currency || 'Currency', textInput(bal.currency, { placeholder: '¥', maxLength: 6, onChange: value => patch({ balance: { currency: value } }) }));
      field(ui.balance_jsonPath || 'JSON path', textInput(bal.jsonPath, { placeholder: 'data.balance', maxLength: 120, onChange: value => patch({ balance: { jsonPath: value } }) }));
      field(ui.balance_pollIntervalMin || 'Refresh interval (min)', number(bal.pollIntervalMin ?? 15, 1, 1440, value => patch({ balance: { pollIntervalMin: value } })));
      const testBalBtn = make('button', 'update-button', into);
      testBalBtn.type = 'button';
      testBalBtn.textContent = ui.balance_test || 'Test & refresh now';
      testBalBtn.addEventListener('click', () => setTimeout(() => openBalancePanel(true, { test: true }), 20));
    }

    // Desktop
    deskCard = make('div', 'desk-card', tabButtons.desktop.pane);
    renderDesktop();

    // About: updates, then credits
    into = tabButtons.about.pane;
    updateCard = make('div', 'update-card', into);
    renderUpdate();
    field(ui.autoCheckUpdates, check(s.autoCheckUpdates, value => patch({ autoCheckUpdates: value })));
    field(ui.autoInstallUpdates, check(s.autoInstallUpdates, value => patch({ autoInstallUpdates: value })));
    section(ui.section_licenses || 'Credits and licenses');
    for (const key of ['license_code', 'license_art', 'license_inspired', 'license_fan']) make('div', 'panel-note', into).textContent = ui[key] || '';
    const links = make('div', 'panel-note', into);
    for (const [key, href] of [['license_link_crosspet', 'https://github.com/lokicorvus/crosspet'], ['license_link_art', 'https://creativecommons.org/licenses/by-nc-sa/4.0/']]) {
      const link = make('a', 'panel-link', links);
      link.href = href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = ui[key] || href;
    }
    markTabs();
    showTab(panelTab);
    const wasOpen = panelOpen();
    panel.classList.add('show');
    if (!wasOpen) {
      const width = panel.offsetWidth, height = panel.offsetHeight;
      const left = x + spriteW * 0.5 + width + 10 < viewW() ? x + spriteW * 0.5 : Math.max(8, x - spriteW * 0.5 - width);
      panel.style.transform = `translate3d(${clamp(left, 8, viewW() - width - 8)}px, ${clamp(y - height / 2, 8, Math.max(8, viewH() - height - 8))}px, 0)`;
    }
    send({ type: 'panelOpened' });
    syncDesktop();
  }
  // Rebuilt in place, keeping the tab and how far it was scrolled.
  function rerenderPanel() {
    if (!panelOpen()) return;
    const scroll = panelBody?.scrollTop || 0;
    openPanel();
    if (panelBody) panelBody.scrollTop = scroll;
  }
  function closePanel() { sizeSlider = sizePxText = bubbleSlider = bubbleValText = null; if (panelOpen()) { panel.classList.remove('show'); syncDesktop(); } }
  // Typing in the form must not reach the app's keyboard shortcuts or composer.
  for (const type of ['keydown', 'keyup', 'keypress']) listen(panel, type, event => { event.stopPropagation(); if (event.key === 'Escape') closePanel(); });

  // ---- Chat -----------------------------------------------------------------------------
  let chatState = { messages: [], busy: false, model: '' }, chatBuilt = null, lookArmed = false, capturing = false, chatSpot = null, shownModel = '';
  let chatTab = 'chat', remarksState = [], unreadRemarks = false, remarksInitialized = false, lastChatMsgId = '';
  const openRemarkDetails = new Set();
  function followUpRemark(id) {
    if (!id) return;
    send({ type: 'chat_followup', id });
    openChat('chat');
  }
  function formatRemarkTime(at) {
    if (!Number.isFinite(at)) return '';
    const d = new Date(at), now = new Date();
    const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    return sameDay
      ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }
  function buildRemarkContext(parent, info, className, detailKey) {
    const facts = Array.isArray(info?.facts) ? info.facts : [];
    const situation = info?.situation || '';
    if (!situation && !facts.length) return;
    const details = make('details', className, parent);
    if (detailKey && openRemarkDetails.has(detailKey)) details.open = true;
    if (detailKey) details.addEventListener('toggle', () => { if (details.open) openRemarkDetails.add(detailKey); else openRemarkDetails.delete(detailKey); });
    make('summary', '', details).textContent = t('remarks_context', 'What I saw');
    const body = make('div', 'remark-ctx-body', details);
    if (situation) make('div', 'remark-sit', body).textContent = situation;
    for (const fact of facts) make('div', 'remark-fact', body).textContent = fact;
  }
  function buildChat() {
    const head = make('div', 'chat-head', chat);
    const avatar = make('div', 'chat-avatar', head);
    const face = make('canvas', '', avatar);
    const dot = make('span', 'chat-dot', head);
    const who = make('div', 'chat-who', head);
    const name = make('div', 'chat-name', who);
    // The pill names who answers; it is also a picker, so another model can take over at once.
    const model = make('label', 'chat-model', who);
    const modelText = make('span', 'chat-model-text', model);
    make('span', 'chat-model-caret', model).textContent = '▾';
    const picker = make('select', 'chat-model-pick', model);
    listen(picker, 'change', () => { if (picker.value) send({ type: 'chat_model', model: picker.value }); });
    const clear = button('chat-btn', head, '🧹', () => send({ type: chatTab === 'remarks' ? 'remarks_clear' : 'chat_clear' }));
    const close = button('chat-btn close', head, '×', closeChat);
    const tabs = make('div', 'chat-tabs', chat);
    tabs.setAttribute('role', 'tablist');
    const tabChat = button('chat-tab', tabs, '', () => { chatTab = 'chat'; renderChat(); setTimeout(() => input.focus(), 0); });
    tabChat.setAttribute('role', 'tab');
    const tabRemarks = button('chat-tab', tabs, '', () => { chatTab = 'remarks'; unreadRemarks = false; renderChat(); });
    tabRemarks.setAttribute('role', 'tab');
    const log = make('div', 'chat-log', chat);
    log.setAttribute('aria-live', 'polite');
    const remarksLog = make('div', 'remarks-log', chat);
    const compose = make('div', 'chat-compose', chat);
    const tools = make('div', 'chat-tools', compose);
    const look = button('look', tools, '', () => { lookArmed = !lookArmed; renderChat(); input.focus(); });
    const hint = make('span', 'chat-hint', tools);
    const row = make('div', 'chat-row', compose);
    const input = make('textarea', '', row);
    input.rows = 1;
    input.maxLength = 2000;
    const go = button('send', row, null, submitChat);
    go.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><ellipse cx="12" cy="15.6" rx="5.2" ry="4.4"/><ellipse cx="5.6" cy="10.2" rx="2.1" ry="2.6"/><ellipse cx="9.3" cy="6.2" rx="2.1" ry="2.7"/><ellipse cx="14.7" cy="6.2" rx="2.1" ry="2.7"/><ellipse cx="18.4" cy="10.2" rx="2.1" ry="2.6"/></svg>';
    // Enter sends, Shift+Enter breaks the line, and nothing sends mid-composition in an IME.
    listen(input, 'keydown', event => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); submitChat(); }
    });
    listen(input, 'input', () => { input.style.height = 'auto'; input.style.height = `${Math.min(110, input.scrollHeight)}px`; renderChatControls(); });
    for (const type of ['keydown', 'keyup', 'keypress']) listen(chat, type, event => { event.stopPropagation(); if (event.key === 'Escape' && type === 'keydown') closeChat(); });
    // Dragged by its header, so it can sit wherever it is least in the way.
    let drag = null;
    listen(head, 'pointerdown', event => {
      if (event.button !== 0 || event.target.closest?.('button, select')) return;
      head.setPointerCapture(event.pointerId);
      drag = { id: event.pointerId, dx: event.clientX - (chatSpot?.left || 0), dy: event.clientY - (chatSpot?.top || 0) };
    });
    listen(head, 'pointermove', event => {
      if (!drag || event.pointerId !== drag.id) return;
      chatSpot = { left: event.clientX - drag.dx, top: event.clientY - drag.dy };
      placeChat();
    });
    const endDrag = () => { drag = null; };
    listen(head, 'pointerup', endDrag);
    listen(head, 'pointercancel', endDrag);
    portrait(face, 'idle', true);
    return { avatar, face, dot, name, model, modelText, picker, clear, close, tabChat, tabRemarks, log, remarksLog, compose, look, hint, input, go };
  }
  function placeChat() {
    const width = chat.offsetWidth, height = chat.offsetHeight;
    if (!chatSpot) {
      // Beside her when there is room, else above her, as in a narrow side pane.
      if (viewW() < width + spriteW * 0.9 + 24) chatSpot = { left: (viewW() - width) / 2, top: y - spriteH * 0.5 - height - 8 };
      else chatSpot = { left: x + spriteW * 0.42 + width + 8 < viewW() ? x + spriteW * 0.42 : x - spriteW * 0.42 - width, top: y - height * 0.62 };
    }
    chatSpot = { left: clamp(chatSpot.left, 8, Math.max(8, viewW() - width - 8)), top: clamp(chatSpot.top, 8, Math.max(8, viewH() - height - 8)) };
    chat.style.transform = `translate3d(${chatSpot.left}px, ${chatSpot.top}px, 0)`;
  }
  function openChat(tab = null) {
    closeBalancePanel();
    chatBuilt ||= buildChat();
    closeMenu();
    hideHud();
    if (tab === 'chat' || tab === 'remarks') chatTab = tab;
    if (chatTab === 'remarks') unreadRemarks = false;
    const wasOpen = chatOpen();
    chat.classList.add('show');
    renderChat();
    if (!wasOpen) placeChat();
    syncDesktop();
    // Focus once the desktop window may take it.
    if (chatTab === 'chat') setTimeout(() => chatBuilt.input.focus(), desk ? 60 : 0);
  }
  function closeChat() {
    if (!chatOpen()) return;
    chat.classList.remove('show');
    syncDesktop();
  }
  function renderChatControls() {
    const c = chatBuilt;
    const waiting = chatState.busy || capturing;
    c.look.disabled = !canLook || waiting;
    c.look.setAttribute('aria-pressed', String(lookArmed && canLook));
    c.look.textContent = t('chat_look', '📷 Look at screen');
    c.look.title = canLook ? t('chat_look_tip', '') : t('chat_look_unavailable', '');
    c.go.disabled = waiting || (!c.input.value.trim() && !lookArmed);
    c.go.title = t('chat_send', 'Send');
    c.go.setAttribute('aria-label', t('chat_send', 'Send'));
    c.input.placeholder = t('chat_placeholder', 'Say something to Hagemi…');
    if (chatTab === 'remarks') {
      c.clear.disabled = !remarksState.length;
      c.clear.title = t('remarks_clear', 'Clear comment history');
      c.clear.setAttribute('aria-label', c.clear.title);
    } else {
      c.clear.disabled = waiting || !chatState.messages.length;
      c.clear.title = t('chat_clear', 'Clear');
      c.clear.setAttribute('aria-label', c.clear.title);
    }
    c.dot.dataset.busy = String(waiting);
  }
  function renderRemarks() {
    const c = chatBuilt;
    const prevScroll = c.remarksLog.scrollTop;
    c.remarksLog.replaceChildren();
    if (!remarksState.length) {
      const empty = make('div', 'chat-empty', c.remarksLog);
      portrait(make('canvas', '', empty), 'thinking', false);
      make('div', '', empty).textContent = t('remarks_empty', 'No AI remarks yet!');
      return;
    }
    for (const item of remarksState) {
      const cardEl = make('div', 'remark-card', c.remarksLog);
      const meta = make('div', 'remark-meta', cardEl);
      make('span', 'remark-time', meta).textContent = formatRemarkTime(item.at);
      if (item.model) make('span', 'remark-model', meta).textContent = `✦ ${item.model}`;
      make('div', 'remark-text', cardEl).textContent = item.text;
      buildRemarkContext(cardEl, item, 'remark-ctx', item.id);
      const foot = make('div', 'remark-foot', cardEl);
      const replyBtn = button('remark-reply', foot, t('remarks_reply', '💬 Reply'), () => followUpRemark(item.id));
      replyBtn.disabled = !!chatState.busy;
    }
    c.remarksLog.scrollTop = prevScroll;
  }
  function renderChat() {
    if (!chatBuilt) return;
    const c = chatBuilt;
    c.name.textContent = t('chat_title', 'Hagemi');
    c.close.title = t('close', 'Close');
    c.close.setAttribute('aria-label', t('close', 'Close'));
    c.hint.textContent = t('chat_hint', '');
    const onRemarks = chatTab === 'remarks';
    c.tabChat.setAttribute('aria-selected', String(!onRemarks));
    c.tabChat.textContent = `💬 ${t('chat_tab_chat', 'Chat')}`;
    c.tabRemarks.setAttribute('aria-selected', String(onRemarks));
    c.tabRemarks.dataset.news = String(unreadRemarks && !onRemarks);
    c.tabRemarks.textContent = `📜 ${t('chat_tab_remarks', 'Remarks')}${remarksState.length ? ` (${remarksState.length})` : ''}`;
    c.log.hidden = onRemarks;
    c.compose.hidden = onRemarks;
    c.remarksLog.hidden = !onRemarks;
    // The model that will answer, which changes by itself when one runs out.
    const model = chatState.model || '';
    const customProvider = !!(settings.ai?.provider && settings.ai.provider !== 'antigravity');
    c.modelText.textContent = `✦ ${model}`;
    c.model.classList.toggle('static', customProvider);
    c.picker.disabled = customProvider;
    c.model.title = customProvider ? `${settings.ai.provider}: ${model}` : t('chat_pick_model', 'Switch model');
    c.model.style.display = model ? '' : 'none';
    if (!customProvider) renderModelPicker(model);
    if (shownModel && model !== shownModel) { c.model.classList.remove('changed'); void c.model.offsetWidth; c.model.classList.add('changed'); }
    shownModel = model;
    if (onRemarks) {
      renderRemarks();
      renderChatControls();
      return;
    }
    const nearBottom = c.log.scrollHeight - c.log.scrollTop - c.log.clientHeight < 40;
    const newestId = chatState.messages.at(-1)?.id || '';
    c.log.replaceChildren();
    if (!chatState.messages.length && !capturing) {
      const empty = make('div', 'chat-empty', c.log);
      portrait(make('canvas', '', empty), 'happy', false);
      make('div', '', empty).textContent = t('chat_empty', 'Ask me anything, big cat!');
      const chips = make('div', 'chips', empty);
      for (const [key, look] of [['chat_suggest_1', false], ['chat_suggest_2', false], ['chat_suggest_3', true]]) {
        if (look && !canLook) continue;
        button('chip', chips, t(key, ''), () => { c.input.value = t(key, ''); lookArmed = look; submitChat(); });
      }
    }
    for (const message of chatState.messages) {
      if (message.role === 'model' && message.switchedFrom) make('div', 'note', c.log).textContent = fillIn(t('chat_switched', '{from} is napping, so {to} answered'), { from: message.switchedFrom, to: message.model });
      if (message.role === 'error') { make('div', 'msg oops', c.log).textContent = `🙀 ${t(message.key, message.key)}`; continue; }
      const fromRemark = message.role === 'model' && !!message.remark;
      const bubbleEl = make('div', `msg ${message.role === 'user' ? 'you' : 'her'}${fromRemark ? ' from-remark' : ''}`, c.log);
      if (fromRemark) make('div', 'msg-tag', bubbleEl).textContent = `✦ ${t('chat_from_remark', 'From AI remark')}`;
      if (message.text) bubbleEl.append(message.text);
      if (fromRemark) buildRemarkContext(bubbleEl, message.remark, 'msg-ctx', `chat:${message.id}`);
      if (message.look) {
        if (message.text) bubbleEl.append(document.createElement('br'));
        make('span', 'badge', bubbleEl).textContent = t('chat_screen_badge', '📷 Screen attached');
      }
    }
    if (chatState.busy || capturing) {
      const typing = make('div', 'typing', c.log);
      for (let i = 0; i < 3; i++) make('span', '', typing);
      make('em', '', typing).textContent = capturing ? t('chat_peeking', 'Peeking at your screen…') : t('chat_thinking', 'Thinking…');
    }
    if (nearBottom || chatState.busy || (newestId && newestId !== lastChatMsgId)) c.log.scrollTop = c.log.scrollHeight;
    lastChatMsgId = newestId;
    renderChatControls();
  }
  // Her list first, in its order, then every other model the app offers. Rebuilt only when the
  // choices change, so a reply arriving does not close it while it is open.
  let pickerKey = '';
  function renderModelPicker(current) {
    const c = chatBuilt, listed = settings.ai?.models || [];
    const others = modelChoices.filter(label => !listed.includes(label));
    const key = JSON.stringify([current, listed, others, ui.chat_pick_model, ui.chat_pick_others]);
    if (key === pickerKey) return;
    pickerKey = key;
    c.picker.replaceChildren();
    c.picker.setAttribute('aria-label', t('chat_pick_model', 'Switch model'));
    const option = (parent, label) => {
      const element = make('option', '', parent);
      element.value = label;
      element.textContent = label;
    };
    const mine = make('optgroup', '', c.picker);
    mine.label = t('chat_pick_mine', 'My models');
    for (const label of listed) option(mine, label);
    if (current && !listed.includes(current) && !others.includes(current)) option(mine, current);
    if (others.length) {
      const rest = make('optgroup', '', c.picker);
      rest.label = t('chat_pick_others', 'Other models');
      for (const label of others) option(rest, label);
    }
    c.picker.value = current;
  }
  const nextFrame = () => new Promise(resolve => requestAnimationFrame(() => resolve()));
  async function submitChat() {
    const c = chatBuilt;
    const text = c.input.value.trim(), look = lookArmed && canLook;
    if (chatState.busy || capturing || (!text && !look)) return;
    c.input.value = '';
    c.input.style.height = 'auto';
    lookArmed = false;
    if (!look) { send({ type: 'chat_send', text }); return; }
    capturing = true;
    renderChat();
    try {
      if (desk) {
        // The desktop window fades itself out of the picture.
        const shot = await desk.capture().catch(() => null);
        send({ type: 'chat_send', text, image: shot?.data || null, look: true });
      } else if (home === 'window') {
        // Over the app window the sidecar takes the picture; she steps out of it first.
        host.style.visibility = 'hidden';
        await nextFrame();
        await nextFrame();
        await new Promise(resolve => setTimeout(resolve, 60));
        captureTimer = setTimeout(captured, 4000);
        send({ type: 'chat_send', text, look: true });
        return;
      } else {
        send({ type: 'chat_send', text, look: true });
      }
    } finally {
      if (home !== 'window') { capturing = false; renderChat(); }
    }
  }
  let captureTimer = 0;
  function captured() {
    clearTimeout(captureTimer);
    host.style.visibility = '';
    if (capturing) { capturing = false; renderChat(); }
  }
  function receiveChat(next) {
    const wasBusy = chatState.busy;
    chatState = { messages: [], busy: false, model: '', ...next };
    if (chatState.busy && !wasBusy && !sulking && !dragging && !docked) animator.override('thinking', 90000);
    if (!chatState.busy && wasBusy) {
      animator.clearOverride('thinking');
      const last = chatState.messages.at(-1);
      if (last?.role === 'model') {
        if (!sulking && !dragging && !docked) animator.override(HAGEMI.MOODS[last.mood] || 'happy', 2400);
        animator.play('hop');
        // Closed while she was thinking: she says it out loud instead.
        if (!chatOpen() && !settings.muted) speechQueue.push({ text: Array.from(last.text).slice(0, 160).join(''), mood: last.mood, ai: true, queuedAt: performance.now() - 2000 });
      } else if (last?.role === 'error') {
        if (!sulking && !dragging && !docked) animator.override('oops', 2000);
        animator.play('shiver');
      }
    }
    renderChat();
  }
  function receiveRemarks(list) {
    const prevTop = remarksState[0]?.id || '';
    remarksState = Array.isArray(list) ? list : [];
    const nextTop = remarksState[0]?.id || '';
    if (remarksInitialized && nextTop && nextTop !== prevTop && !(chatOpen() && chatTab === 'remarks')) unreadRemarks = true;
    remarksInitialized = true;
    if (chatOpen()) renderChat();
  }

  // ---- Desktop window: mouse, focus and its tray --------------------------------------------
  // Over the desktop the OS decides who gets the mouse. She catches it only over herself and her
  // panels; with the menu or settings open she catches every click, so one outside closes them.
  let interactive = false;
  // A hidden stage is never hit, but her chat or settings may still be open while she hides.
  function overHer(px, py) {
    const element = root.elementFromPoint(px, py);
    return !!element && element !== host && root.contains(element);
  }
  function syncDesktop() {
    if (!desk) return;
    const element = root.elementFromPoint(pointerX, pointerY);
    // A window that stops catching the mouse never hears it leave, so the status panel closes here.
    if (!dragging && (hoverTimer || hud.classList.contains('show')) && element !== hit && !(element && hud.contains(element))) { clearTimeout(hoverTimer); hoverTimer = 0; hideHud(); }
    const want = !!dragging || menuOpen() || panelOpen() || balancePanel.classList.contains('show') || overHer(pointerX, pointerY);
    if (want !== interactive) { interactive = want; desk.setInteractive(want); }
    const focus = chatOpen() || panelOpen();
    if (focus !== syncDesktop.focus) { syncDesktop.focus = focus; desk.setFocus(focus); }
  }
  function trayLabels() {
    desk?.setLabels({ show: t('tray_show'), hide: t('tray_hide'), chat: t('tray_chat'), settings: t('tray_settings'), display: t('tray_display'), pause: t('tray_pause') });
  }

  function patch(change) {
    const nextBalance = { ...settings.balance, ...change.balance };
    if (change.balance?.apiKey !== undefined) {
      nextBalance.hasApiKey = !!String(change.balance.apiKey).trim();
      nextBalance.apiKey = '';
    }
    const nextCustom = { ...(settings.ai?.custom || {}) };
    if (change.ai?.custom) {
      for (const [name, entry] of Object.entries(change.ai.custom)) {
        const merged = { ...(nextCustom[name] || {}), ...entry };
        if (entry?.apiKey !== undefined) {
          merged.hasApiKey = !!String(entry.apiKey).trim();
          merged.apiKey = '';
        }
        nextCustom[name] = merged;
      }
    }
    const nextAi = { ...settings.ai, ...change.ai, custom: nextCustom };
    settings = { ...settings, ...change, balance: nextBalance, ai: nextAi };
    applyVisibility();
    applySize();
    applyBubbleScale();
    send({ type: 'settings', patch: change });
  }
  // Her own hide ends on time, not at the next message: those can be far apart while agents work.
  let unhideTimer = 0;
  function applyVisibility() {
    const hidden = !!(settings.hidden || (settings.hiddenUntil && Date.now() < settings.hiddenUntil));
    stage.style.display = hidden ? 'none' : 'block';
    if (hidden) { closeBubble(); hideHud(); closeBalancePanel(); }
    clearTimeout(unhideTimer);
    if (!settings.hidden && settings.hiddenUntil > Date.now()) unhideTimer = setTimeout(applyVisibility, Math.min(2 ** 31 - 1, settings.hiddenUntil - Date.now() + 50));
    // The tray offers to show her while she hides, even though her window is still up.
    if (desk && hidden !== applyVisibility.told) { applyVisibility.told = hidden; desk.setHidden(hidden); }
    syncDesktop();
  }

  // ---- Touch: pokes, pats, shakes, a short temper -----------------------------------------
  let annoyance = 0, rub = 0, lastRub = { x: 0, y: 0, at: 0 }, pettedUntil = 0, sulking = false;
  const inHead = py => py < y - spriteH * 0.06;
  function petted() {
    const now = performance.now();
    if (sulking) {
      sulking = false;
      annoyance = 0;
      animator.clearOverride('sulk');
      animator.override('coaxed', 1700, () => animator.override('forgiven', 2200));
      send({ type: 'touch', kind: 'coax' });
      return;
    }
    if (now > pettedUntil) send({ type: 'touch', kind: 'pet' });
    pettedUntil = now + 2400;
    animator.override('petted', 2400);
    if (Math.random() < 0.5) fx.burst('hearts', STAGE.cx, 400, 3);
    annoyance = Math.max(0, annoyance - 1.5);
  }
  function poked(head) {
    if (head) { petted(); return; }
    if (sulking) { animator.play('recoil'); return; }
    annoyance += 1;
    if (annoyance >= 7) {
      sulking = true;
      animator.override('sulk', 14000, () => { sulking = false; annoyance = 0; });
      send({ type: 'touch', kind: 'sulk' });
    } else if (annoyance >= 5.5) {
      animator.override('redhot', 2400);
      fx.burst('steam', STAGE.cx, 400);
      send({ type: 'touch', kind: 'redhot' });
    } else if (annoyance >= 4) {
      animator.override('puffed', 2600);
      animator.play('squish');
      send({ type: 'touch', kind: 'puffed' });
    } else if (annoyance >= 2.5) {
      animator.override('annoyed', 2200);
      animator.play('shake');
      send({ type: 'touch', kind: 'annoyed' });
    } else {
      animator.override('surprised', 1100);
      animator.play('gasp');
      send({ type: 'touch', kind: 'poke' });
    }
  }

  let lastClickAt = 0, shakeFlips = 0, shakeSign = 0, shakeClock = 0;
  listen(hit, 'pointerdown', event => {
    if (event.button !== 0) return;
    event.preventDefault();
    hit.setPointerCapture(event.pointerId);
    clearTimeout(hoverTimer);
    dragging = { id: event.pointerId, startX: event.clientX, startY: event.clientY, offsetX: event.clientX - x, offsetY: event.clientY - y, moved: false, at: performance.now(), px: event.clientX, py: event.clientY };
    closeBubble();
    hideHud();
    syncDesktop();
  });
  listen(hit, 'pointermove', event => {
    if (!dragging || event.pointerId !== dragging.id) return;
    if (!dragging.moved && Math.hypot(event.clientX - dragging.startX, event.clientY - dragging.startY) > 4) {
      dragging.moved = true;
      if (docked) {
        // Pulled out of the wall: she pops back to full size under the cursor.
        dragging.offsetX = 0;
        dragging.offsetY = 0;
        docked = null;
      }
      animator.override('dragged', 1e9);
      send({ type: 'touch', kind: 'grab' });
    }
    dragging.px = event.clientX;
    dragging.py = event.clientY;
  });
  const endDrag = event => {
    if (!dragging || (event.pointerId !== undefined && event.pointerId !== dragging.id)) return;
    const now = performance.now(), wasDrag = dragging.moved, heldAt = dragging.at, startY = dragging.startY;
    dragging = null;
    if (wasDrag) {
      animator.clearOverride('dragged');
      if (shakeFlips >= 4) {
        animator.override('dizzy', 3200);
        send({ type: 'touch', kind: 'shaken' });
      } else if (x < spriteW * 0.2 || x > viewW() - spriteW * 0.2) {
        docked = x < spriteW * 0.2 ? 'left' : 'right';
        vx = vy = 0;
        keepInBounds();
        savePosition();
      } else if (Math.hypot(vx, vy) > 1100) {
        animator.override('surprised', 700);
      }
      shakeFlips = 0;
    } else if (now - heldAt < 400) {
      const isDouble = now - lastClickAt < 320;
      lastClickAt = now;
      if (isDouble) {
        animator.override('gift', 1200);
        send({ type: 'talk' });
      } else {
        poked(inHead(startY));
      }
    }
    syncDesktop();
  };
  listen(hit, 'pointerup', endDrag);
  listen(hit, 'pointercancel', endDrag);
  listen(hit, 'contextmenu', event => { event.preventDefault(); openMenu(event.clientX, event.clientY); });
  listen(hit, 'wheel', event => {
    if (!event.ctrlKey) return;
    event.preventDefault();
    event.stopPropagation();
    const nextPct = clamp(Math.round((pctFromHeight() + (event.deltaY < 0 ? 5 : -5)) / 5) * 5, 40, 220);
    const nextPx = nextPct === 100 ? 0 : Math.round((nextPct / 100) * SIZES.m);
    settings.size = 'm';
    settings.customSizePx = nextPx;
    applySize();
    clearTimeout(sizeWheelTimer);
    sizeWheelTimer = setTimeout(() => {
      send({ type: 'settings', patch: { size: 'm', customSizePx: nextPx } });
    }, 250);
  }, { passive: false });
  listen(hit, 'pointerenter', () => {
    clearTimeout(hoverTimer);
    if (settings.quotaHoverDelayMs === 0) showHud();
    else hoverTimer = setTimeout(showHud, settings.quotaHoverDelayMs);
  });
  listen(hit, 'pointerleave', () => { clearTimeout(hoverTimer); hideHud(); });
  listen(hit, 'pointermove', event => {
    // A slow back-and-forth over her head is a pat.
    if (dragging || !inHead(event.clientY)) return;
    const now = performance.now();
    if (now - lastRub.at > 420) { rub = 0; lastRub = { x: event.clientX, y: event.clientY, at: now }; }
    rub += Math.hypot(event.clientX - lastRub.x, event.clientY - lastRub.y);
    lastRub = { x: event.clientX, y: event.clientY, at: now };
    if (rub > 260) { rub = 120; petted(); }
  });

  let pointerX = -1e4, pointerY = -1e4;
  listen(window, 'pointermove', event => {
    pointerX = event.clientX;
    pointerY = event.clientY;
    lastPointerAt = performance.now();
    syncDesktop();
  }, { passive: true, capture: true });
  // Over the desktop she sees the cursor wherever it is, through the window's own polling.
  desk?.onCursor(point => {
    if (point.x !== pointerX || point.y !== pointerY) lastPointerAt = performance.now();
    pointerX = point.x;
    pointerY = point.y;
    systemIdleMs = Number.isFinite(point.idleMs) ? point.idleMs : systemIdleMs;
    syncDesktop();
  });
  desk?.onCommand(name => {
    if (name === 'chat') openChat();
    else if (name === 'settings') openPanel();
    else if (name === 'pause') send({ type: 'desktop', action: 'pause' });
    else if (name === 'unhide') patch({ hidden: false, hiddenUntil: 0 });
  });
  desk?.onDisplay(id => send({ type: 'settings', patch: { desktopDisplay: id } }));
  // Only the time of the keystroke is ever used; the key itself is never read.
  listen(window, 'keydown', () => { lastKeyAt = performance.now(); }, { passive: true, capture: true });
  listen(window, 'resize', () => { applySize(); settle(); if (chatOpen()) placeChat(); }, { passive: true });

  // Tell the sidecar when nobody is looking, so she does not spend tokens on an empty room.
  // In the side pane she is a frame of the app and cannot see focus or typing anywhere else, so
  // she reports being in view and leaves idleness to the agents' activity. On the desktop she is
  // always in view, and the system's own idle time says whether anyone is there.
  const presence = () => send({
    type: 'presence', host: home, visible: !document.hidden,
    focused: home === 'pane' ? !document.hidden : home === 'desktop' ? !document.hidden : document.hasFocus(),
    idleMs: home === 'pane' ? null : home === 'desktop' ? systemIdleMs : Math.round(performance.now() - Math.max(lastPointerAt, lastKeyAt)),
    language: navigator.language,
  });
  listen(document, 'visibilitychange', presence);
  listen(window, 'focus', presence);
  listen(window, 'blur', presence);
  const presenceTimer = setInterval(presence, 15000);

  // ---- Frame loop -----------------------------------------------------------------------
  let lastFrame = performance.now(), clock = rand(0, 100), raf = 0;
  let saveTimer = 0, savedAt = { x: -1, y: -1 }, lastMessageAt = performance.now();

  function savePosition() {
    savedAt = { x, y };
    anchor = { x: x / viewW(), y: y / viewH() };
    settings[positionKey] = docked ? { ...anchor, dock: docked } : anchor;
    send({ type: 'settings', patch: { [positionKey]: settings[positionKey] } });
  }

  function frame(now) {
    raf = requestAnimationFrame(frame);
    if (!host.isConnected) { dispose(); return; }
    if (document.hidden || stage.style.display === 'none') { lastFrame = now; return; }
    const lively = animator.busy || dragging || Math.hypot(vx, vy) > 3 || speech || fade < 1;
    const fpsCap = settings.animation === 'saver' ? 20 : settings.animation === 'smooth' || lively ? 60 : 30;
    if (now - lastFrame < 1000 / fpsCap - 2) return;
    const dt = Math.min(0.05, (now - lastFrame) / 1000);
    lastFrame = now;
    clock += dt;
    if (!anchor) settle();

    if (dragging && dragging.moved) {
      const goalX = dragging.px - dragging.offsetX, goalY = dragging.py - dragging.offsetY;
      const nextX = lerp(x, goalX, 1 - Math.exp(-dt * 24)), nextY = lerp(y, goalY, 1 - Math.exp(-dt * 24));
      vx = (nextX - x) / Math.max(dt, 0.001);
      vy = (nextY - y) / Math.max(dt, 0.001);
      x = nextX;
      y = nextY;
      shakeClock += dt;
      const sign = Math.sign(vx);
      if (Math.abs(vx) > 700 && sign && sign !== shakeSign) { shakeSign = sign; shakeFlips++; shakeClock = 0; }
      if (shakeClock > 0.6) shakeFlips = 0;
    } else if (!dragging && !docked) {
      // Thrown: no gravity here, just drag and soft walls.
      x += vx * dt;
      y += vy * dt;
      const friction = Math.exp(-dt * 2.6);
      vx *= friction;
      vy *= friction;
      const minX = spriteW * 0.22, maxX = viewW() - spriteW * 0.22, minY = spriteH * 0.2, maxY = viewH() - spriteH * 0.2;
      let bumped = 0;
      if (x < minX) { bumped = Math.abs(vx); x = minX; vx = Math.abs(vx) * 0.55; }
      if (x > maxX) { bumped = Math.abs(vx); x = maxX; vx = -Math.abs(vx) * 0.55; }
      if (y < minY) { bumped = Math.max(bumped, Math.abs(vy)); y = minY; vy = Math.abs(vy) * 0.55; }
      if (y > maxY) { bumped = Math.max(bumped, Math.abs(vy)); y = maxY; vy = -Math.abs(vy) * 0.55; }
      if (bumped > 420) {
        animator.play('squish');
        if (animator.state !== 'dizzy') animator.override('oops', 800);
        fx.burst('dust', STAGE.cx, 400, 6);
      }
      if (Math.abs(vx) < 2) vx = 0;
      if (Math.abs(vy) < 2) vy = 0;
    }
    // A window dragged to a screen with another scale need not resize, so the scale is checked here.
    const ratio = window.devicePixelRatio || 1, snap = value => Math.round(value * ratio) / ratio;
    if (ratio !== screenRatio) applySize();
    // Placed on whole screen pixels for the same reason as the canvas size; the steps are too small to see.
    stage.style.transform = `translate3d(${snap(x - (STAGE.w / 2 + MARGIN) * scale)}px, ${snap(y - (STAGE.h / 2 + MARGIN) * scale)}px, 0)`;

    // Persist where she was left, once she has settled.
    if (!dragging && !vx && !vy && (Math.abs(x - savedAt.x) > 1 || Math.abs(y - savedAt.y) > 1)) {
      saveTimer += dt;
      if (saveTimer > 0.6) { saveTimer = 0; savePosition(); }
    }

    // Docked at a window edge she watches from the wall, peeking out as the cursor nears.
    if (docked && !dragging) {
      // Only over the part of her that shows: about 290 art pixels out from the wall, 360 once she
      // leans out, so the cursor has to leave what it can see before she hides again.
      const peeking = animator.state === `dock${docked === 'left' ? 'Left' : 'Right'}Peek`;
      const reach = (peeking ? 380 : 310) * scale;
      const near = Math.abs(pointerX - x) < reach && Math.abs(pointerY - y) < spriteH * 0.5 && now - lastPointerAt < 2000;
      const dockState = `dock${docked === 'left' ? 'Left' : 'Right'}${near ? 'Peek' : ''}`;
      animator.override(dockState, 1200);
    }

    const frameData = animator.update(dt, clock, { vx, vy });
    const { P } = frameData;
    usePose(frameData.poseName);

    // She watches the cursor when it is active, the keyboard while you type.
    if (settings.followCursor) {
      const fresh = now - lastPointerAt < 3500;
      if (fresh && !['sleeping', 'sulk', 'exhausted'].includes(frameData.activeName)) {
        const dx = (pointerX - x) / 420, dy = (pointerY - (y - spriteH * 0.2)) / 340;
        const weight = frameData.activeName === 'idle' ? 1 : 0.35;
        P.lookX = lerp(P.lookX, clamp(dx, -1, 1), weight);
        P.lookY = lerp(P.lookY, clamp(dy, -1, 1), weight);
        P.head += clamp(dx, -1, 1) * 0.04 * weight;
      }
    }
    if (now - lastKeyAt < 1600 && frameData.activeName === 'idle') P.lookY = lerp(P.lookY, 0.85, 0.75);

    // Wall-clock, not frame count: a slow frame must not stretch the overlap into a ghost.
    if (fade < 1) {
      fade = Math.min(1, (now - fadeStart) / FADE_MS);
      if (fade >= 1) previous = null;
    }
    rig.draw(current, previous, fade, P, clock, frameData.blink, pixelRatio, scale);
    fx.draw(dt, clock, scale * pixelRatio, MARGIN * scale * pixelRatio, { shiftX: P.shiftX, shiftY: P.shiftY, bob: P.bob, sleeping: frameData.sleeping });

    stepSpeech(dt, now);
    if (speech) placeBubble();
    if (hud.classList.contains('show')) placeHud();
    // She moves under a still cursor too: the window must start or stop catching the mouse.
    if (desk && (lively || dragging)) syncDesktop();

    // Sidecar gone: say goodbye instead of haunting the window.
    if (!options.standalone && now - lastMessageAt > 90000 && !leaving) leave();
    if (leaving && now > leaving) dispose();
  }

  function leave() {
    if (leaving) return;
    leaving = performance.now() + 1250;
    closeBubble();
    hideHud();
    closeChat();
    closeMenu();
    closePanel();
    closeBalancePanel();
    animator.override('bye', 1400);
    animator.play('leave');
  }

  function dispose() {
    if (!running) return;
    running = false;
    cancelAnimationFrame(raf);
    clearInterval(presenceTimer);
    clearTimeout(hoverTimer);
    clearTimeout(sizeWheelTimer);
    clearTimeout(captureTimer);
    clearTimeout(unhideTimer);
    abort.abort();
    rig.destroy();
    fx.clear();
    host.remove();
    if (desk) { desk.setInteractive(false); desk.setFocus(false); }
  }

  function receive(message) {
    lastMessageAt = performance.now();
    switch (message.t) {
      case 'hello':
        settings = { ...settings, ...message.settings };
        ui = message.ui || ui;
        applySize();
        applyBubbleScale();
        wear(message.outfit);
        placeInitial();
        applyVisibility();
        trayLabels();
        break;
      case 'settings': {
        const uiChanged = !!(message.ui && message.ui.settings_title !== ui.settings_title);
        settings = { ...settings, ...message.settings };
        ui = message.ui || ui;
        if (uiChanged || !root.activeElement?.matches?.('input, textarea, select')) rerenderPanel();
        if (uiChanged && menuOpen() && menuAt) openMenu(menuAt.x, menuAt.y);
        if (uiChanged && balancePanel.classList.contains('show')) { renderBalancePanel(); placeDialog(balancePanel); }
        if (chatOpen()) renderChat();
        applySize();
        applyBubbleScale();
        applyVisibility();
        trayLabels();
        break;
      }
      case 'balance_report':
        balanceState = { loading: false, rows: message.rows || [], updatedAt: message.updatedAt || Date.now() };
        renderBalancePanel();
        if (balancePanel.classList.contains('show')) placeDialog(balancePanel);
        break;
      case 'art':
        receiveArt(message.name, message.data);
        break;
      case 'update':
        updateState = message.update || updateState;
        renderUpdate();
        markTabs();
        break;
      case 'desktop':
        desktopState = message.desktop || desktopState;
        renderDesktop();
        markTabs();
        if (panelOpen() && panelTab === 'desktop' && !desktopState.supported) showTab('pet');
        break;
      case 'chat':
        receiveChat(message.chat || {});
        break;
      case 'remarks':
        receiveRemarks(message.remarks);
        break;
      case 'captured':
        captured();
        break;
      case 'command':
        if (message.name === 'chat') openChat('chat');
        else if (message.name === 'remarks') openChat('remarks');
        else if (message.name === 'settings') openPanel();
        break;
      case 'facts':
        wear(message.outfit);
        if (!sulking) animator.setState(message.state);
        animator.setMood({ quota: message.quota || 'ok', late: !!message.late, stashLevel: message.stashLevel ?? null, stashLabel: message.stashLabel || '', subagents: message.subagents || 0 });
        hudRows = message.hud || [];
        if (hud.classList.contains('show')) { renderHud(); placeHud(); }
        break;
      case 'react':
        if (message.state && !sulking && !dragging && !docked) animator.override(message.state, message.ms || 2600);
        if (message.gesture) for (const name of [].concat(message.gesture)) animator.play(name);
        if (message.burst) for (const name of [].concat(message.burst)) fx.burst(name, STAGE.cx, 400);
        break;
      case 'say':
        if (settings.muted && !message.force) break;
        speechQueue.push({ text: message.text, mood: message.mood, ai: message.ai, remarkId: message.remarkId || null, ms: message.ms, queuedAt: performance.now() });
        if (speechQueue.length > 2) speechQueue.shift();
        break;
      case 'models':
        modelChoices = message.models || modelChoices;
        usage = message.usage || usage;
        if (chatOpen()) renderChat();
        break;
      case 'ai_test':
        if (message.id != null && message.id !== apiTestReqId) break;
        apiTestState = message.ok
          ? { phase: 'ok', text: message.preview || '' }
          : { phase: 'fail', text: message.error || '' };
        renderApiTest();
        break;
      case 'heartbeat':
        applyVisibility();
        break;
      case 'bye':
        leave();
        break;
      default:
        break;
    }
  }

  document.documentElement.appendChild(host);
  applySize();
  placeInitial();
  usePose('idle');
  preloadClones();
  raf = requestAnimationFrame(frame);
  send({ type: 'ready', host: home, language: navigator.language });
  presence();
  return { receive, dispose, animator, openChat, openPanel, get position() { return { x, y }; } };
};
