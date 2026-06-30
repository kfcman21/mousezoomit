'use strict';

const {
  app, BrowserWindow, globalShortcut, ipcMain,
  desktopCapturer, screen, Tray, Menu, nativeImage, Notification
} = require('electron');
const path = require('path');
const fs = require('fs');

// ---------------------------------------------------------------------------
// 전역 상태
// ---------------------------------------------------------------------------
let overlay = null;       // 화면 전체를 덮는 투명 오버레이 윈도우
let control = null;       // 작은 컨트롤 패널(메인 UI)
let tray = null;
let currentMode = null;   // 현재 활성 오버레이 모드
let cursorTimer = null;   // 라이브 줌용 커서 좌표 폴링 타이머

// 단축키 정의 (모드 토글 방식)
const SHORTCUTS = {
  'Alt+1': 'highlight',
  'Alt+2': 'zoom',
  'Alt+4': 'region',
  'Alt+5': 'full',
  'Alt+6': 'video',
};

// 마우스 클릭을 통과시키는(클릭-스루) 모드
const CLICK_THROUGH = new Set(['video']);

// ---------------------------------------------------------------------------
// 유틸
// ---------------------------------------------------------------------------
function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);
}

function notify(title, body) {
  if (Notification.isSupported()) new Notification({ title, body }).show();
}

function saveDataURL(dataURL, dir, prefix, ext) {
  const base64 = dataURL.replace(/^data:[^;]+;base64,/, '');
  const buf = Buffer.from(base64, 'base64');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${prefix}_${timestamp()}.${ext}`);
  fs.writeFileSync(file, buf);
  return file;
}

function getDisplay() {
  return screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
}

// 현재 디스플레이의 단일 프레임 스크린샷(데이터 URL)
async function captureScreenImage(display) {
  const scale = display.scaleFactor;
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: {
      width: Math.round(display.size.width * scale),
      height: Math.round(display.size.height * scale),
    },
  });
  const src = sources.find(s => String(s.display_id) === String(display.id)) || sources[0];
  return src.thumbnail.toDataURL();
}

// 라이브 스트림(라이브 줌 / 동영상 녹화)용 소스 id
async function getScreenSourceId(display) {
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: 1, height: 1 },
  });
  const src = sources.find(s => String(s.display_id) === String(display.id)) || sources[0];
  return src.id;
}

// ---------------------------------------------------------------------------
// 트레이 아이콘 (zlib 없이 직접 PNG 버퍼 생성)
// ---------------------------------------------------------------------------
function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1));
  }
  return (~c) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}
// zlib 없이 store(비압축) deflate 블록 생성
function rawDeflate(data) {
  const out = [];
  out.push(0x78, 0x01); // zlib header
  let i = 0;
  while (i < data.length) {
    const block = data.slice(i, i + 65535);
    const last = i + block.length >= data.length ? 1 : 0;
    out.push(last);
    out.push(block.length & 0xff, (block.length >>> 8) & 0xff);
    out.push((~block.length) & 0xff, ((~block.length) >>> 8) & 0xff);
    for (const b of block) out.push(b);
    i += block.length;
  }
  // adler32
  let a = 1, b = 0;
  for (const x of data) { a = (a + x) % 65521; b = (b + a) % 65521; }
  out.push((b >>> 8) & 0xff, b & 0xff, (a >>> 8) & 0xff, a & 0xff);
  return Buffer.from(out);
}
// 마우스 모양 아이콘(흰 바디 + 잉크 외곽선 + 잉크 스크롤휠)을 RGBA 스캔라인으로 그린다.
// 흑/백 두 색만 써서 밝은/어두운 배경 어디서나 보이고 Nike 팔레트를 따른다.
function drawMouseRaw(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const cx = size / 2, cy = size / 2;
  const hw = size * 0.30, hh = size * 0.40, r = hw; // 캡슐형 마우스 바디
  const stroke = Math.max(1.4, size * 0.075);
  const wcx = cx, wcy = cy - hh * 0.46;            // 스크롤휠 위치
  const whw = Math.max(0.8, size * 0.035), whh = size * 0.11, wr = whw;
  const clamp = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
  const rr = (px, py, ccx, ccy, ihw, ihh, ir) => {
    const dx = Math.max(Math.abs(px - ccx) - (ihw - ir), 0);
    const dy = Math.max(Math.abs(py - ccy) - (ihh - ir), 0);
    return Math.hypot(dx, dy) - ir;
  };
  let p = 0;
  for (let y = 0; y < size; y++) {
    raw[p++] = 0; // filter
    for (let x = 0; x < size; x++) {
      const px = x + 0.5, py = y + 0.5;
      const d = rr(px, py, cx, cy, hw, hh, r);
      const shapeA = clamp(0.5 - d);            // 바디 전체 커버리지
      const fillA = clamp(0.5 - (d + stroke));  // 1=흰 내부, 0=외곽선
      const dw = rr(px, py, wcx, wcy, whw, whh, wr);
      const wheelA = clamp(0.5 - dw) * fillA;   // 내부에만 잉크 휠
      let g = 17 + 238 * fillA;                 // 잉크(17) ↔ 화이트(255)
      g = g * (1 - wheelA) + 17 * wheelA;
      raw[p++] = g; raw[p++] = g; raw[p++] = g;
      raw[p++] = Math.round(255 * shapeA);
    }
  }
  return raw;
}

function mousePng(size) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8bit RGBA
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig, pngChunk('IHDR', ihdr),
    pngChunk('IDAT', rawDeflate(drawMouseRaw(size))),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function makeTrayIcon(size = 18) {
  return nativeImage.createFromBuffer(mousePng(size));
}

// ---------------------------------------------------------------------------
// 윈도우 생성
// ---------------------------------------------------------------------------
function createOverlay() {
  const d = getDisplay();
  const { x, y, width, height } = d.bounds;
  overlay = new BrowserWindow({
    x, y, width, height,
    frame: false, transparent: true, resizable: false, movable: false,
    minimizable: false, maximizable: false, skipTaskbar: true,
    alwaysOnTop: true, fullscreenable: false, hasShadow: false, show: false,
    focusable: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  overlay.setAlwaysOnTop(true, 'screen-saver');
  overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  overlay.setContentProtection(true); // 오버레이 자신은 캡쳐/녹화에 안 잡히도록
  overlay.loadFile(path.join(__dirname, 'overlay.html'));
  overlay.on('closed', () => { overlay = null; });
}

function createControl() {
  control = new BrowserWindow({
    width: 360, height: 540, resizable: false, fullscreenable: false,
    title: 'MouseZoomIt', icon: makeTrayIcon(64),
    show: !startHidden, // 자동 실행(--hidden)일 땐 트레이로 조용히 시작
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false,
    },
  });
  control.setMenuBarVisibility(false);
  control.loadFile(path.join(__dirname, 'control.html'));
  control.on('close', (e) => {
    // 닫으면 트레이로 숨김
    if (!app.isQuiting) { e.preventDefault(); control.hide(); }
  });
}

// ---------------------------------------------------------------------------
// 모드 활성/비활성
// ---------------------------------------------------------------------------
function startCursorPolling(origin) {
  stopCursorPolling();
  cursorTimer = setInterval(() => {
    if (!overlay) return;
    const p = screen.getCursorScreenPoint();
    overlay.webContents.send('cursor', { x: p.x - origin.x, y: p.y - origin.y });
  }, 16);
}
function stopCursorPolling() {
  if (cursorTimer) { clearInterval(cursorTimer); cursorTimer = null; }
}

async function activate(mode) {
  if (!overlay) createOverlay();

  // 같은 모드를 다시 누르면 토글 종료
  if (currentMode === mode) { deactivate(); return; }
  // 다른 모드가 켜져 있으면 먼저 정리
  if (currentMode) deactivate();

  const d = getDisplay();
  overlay.setBounds(d.bounds);

  // 전체 캡쳐는 오버레이 없이 즉시 처리 후 플래시만
  if (mode === 'full') {
    const image = await captureScreenImage(d);
    try {
      const file = saveDataURL(image, app.getPath('pictures'), 'fullscreen', 'png');
      notify('전체 화면 캡쳐 저장됨', file);
    } catch (e) { notify('캡쳐 실패', String(e)); }
    flash();
    return;
  }

  currentMode = mode;
  const payload = {
    mode,
    origin: { x: d.bounds.x, y: d.bounds.y },
    size: { width: d.bounds.width, height: d.bounds.height },
    scale: d.scaleFactor,
  };

  if (mode === 'zoom' || mode === 'region') {
    payload.image = await captureScreenImage(d);
  }
  if (mode === 'video') {
    payload.sourceId = await getScreenSourceId(d);
    payload.maxWidth = Math.round(d.size.width * d.scaleFactor);
    payload.maxHeight = Math.round(d.size.height * d.scaleFactor);
  }

  const clickThrough = CLICK_THROUGH.has(mode);
  overlay.setIgnoreMouseEvents(clickThrough, { forward: true });

  if (clickThrough) overlay.showInactive();
  else { overlay.show(); overlay.focus(); }

  overlay.webContents.send('activate', payload);
  updateTrayMenu();
}

function deactivate() {
  stopCursorPolling();
  const wasMode = currentMode;
  currentMode = null;
  if (overlay) {
    overlay.webContents.send('deactivate', { mode: wasMode });
    // 동영상 저장은 비동기로 처리되므로 약간 지연 후 숨김
    if (wasMode === 'video') {
      setTimeout(() => { if (overlay && currentMode === null) overlay.hide(); }, 400);
    } else {
      overlay.hide();
    }
    overlay.setIgnoreMouseEvents(false);
  }
  updateTrayMenu();
}

function flash() {
  if (!overlay) createOverlay();
  overlay.setIgnoreMouseEvents(true, { forward: true });
  overlay.showInactive();
  overlay.webContents.send('activate', { mode: 'flash' });
  setTimeout(() => { if (currentMode === null && overlay) overlay.hide(); }, 350);
}

// ---------------------------------------------------------------------------
// Windows 자동 실행 (로그인 시작)
// ---------------------------------------------------------------------------
// 자동 실행으로 켜질 때는 이 인자가 붙어, 컨트롤 패널을 띄우지 않고 트레이로 시작한다.
const AUTOLAUNCH_ARGS = ['--hidden'];
const startHidden = process.argv.includes('--hidden');

function getAutoLaunch() {
  return app.getLoginItemSettings({ args: AUTOLAUNCH_ARGS }).openAtLogin;
}
function setAutoLaunch(enable) {
  app.setLoginItemSettings({
    openAtLogin: enable,
    openAsHidden: enable, // macOS 힌트(Windows에선 무시)
    args: AUTOLAUNCH_ARGS,
  });
}

// ---------------------------------------------------------------------------
// 트레이
// ---------------------------------------------------------------------------
function updateTrayMenu() {
  if (!tray) return;
  const menu = Menu.buildFromTemplate([
    { label: 'MouseZoomIt', enabled: false },
    { type: 'separator' },
    { label: `① 하이라이트  (Alt+1)${currentMode === 'highlight' ? '  ●' : ''}`, click: () => activate('highlight') },
    { label: `② 줌잇(고정 줌)  (Alt+2)${currentMode === 'zoom' ? '  ●' : ''}`, click: () => activate('zoom') },
    { label: `③ 부분 캡쳐  (Alt+4)`, click: () => activate('region') },
    { label: `④ 전체 캡쳐  (Alt+5)`, click: () => activate('full') },
    { label: `⑤ 동영상 녹화  (Alt+6)${currentMode === 'video' ? '  ●' : ''}`, click: () => activate('video') },
    { type: 'separator' },
    {
      label: 'Windows 시작 시 자동 실행',
      type: 'checkbox',
      checked: getAutoLaunch(),
      click: (item) => { setAutoLaunch(item.checked); updateTrayMenu(); },
    },
    { label: '컨트롤 패널 열기', click: () => { if (control) { control.show(); control.focus(); } } },
    { label: '종료', click: () => { app.isQuiting = true; app.quit(); } },
  ]);
  tray.setContextMenu(menu);
}

function createTray() {
  tray = new Tray(makeTrayIcon(18));
  tray.setToolTip('MouseZoomIt');
  tray.on('double-click', () => { if (control) { control.show(); control.focus(); } });
  updateTrayMenu();
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------
ipcMain.on('activate-mode', (e, mode) => activate(mode));
ipcMain.on('close-overlay', () => deactivate());

ipcMain.on('save-image', (e, dataURL) => {
  try {
    const file = saveDataURL(dataURL, app.getPath('pictures'), 'capture', 'png');
    notify('캡쳐 저장됨', file);
  } catch (err) { notify('저장 실패', String(err)); }
});

ipcMain.on('save-video', (e, arrayBuffer, ext) => {
  try {
    const buf = Buffer.from(arrayBuffer);
    const dir = app.getPath('videos');
    fs.mkdirSync(dir, { recursive: true });
    const safeExt = ext === 'mp4' ? 'mp4' : 'webm';
    const file = path.join(dir, `recording_${timestamp()}.${safeExt}`);
    fs.writeFileSync(file, buf);
    notify('동영상 저장됨', file);
  } catch (err) { notify('동영상 저장 실패', String(err)); }
});

// ---------------------------------------------------------------------------
// 앱 라이프사이클
// ---------------------------------------------------------------------------
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => { if (control) { control.show(); control.focus(); } });

  app.whenReady().then(() => {
    createOverlay();
    createControl();
    createTray();

    for (const [accel, mode] of Object.entries(SHORTCUTS)) {
      const ok = globalShortcut.register(accel, () => activate(mode));
      if (!ok) console.warn('단축키 등록 실패:', accel);
    }
  });

  app.on('window-all-closed', (e) => {
    // 트레이 상주: 종료하지 않음
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    stopCursorPolling();
  });
}
