'use strict';

/* global window, document */

const canvas = document.getElementById('c');
const ctx = canvas.getContext('2d');
const hud = document.getElementById('hud');
const video = document.getElementById('vid');

let dpr = window.devicePixelRatio || 1;
let raf = 0;
let render = null;          // 현재 모드의 그리기 함수
let cleanupFns = [];        // 모드 정리 콜백
const state = {
  mode: null,
  origin: { x: 0, y: 0 },
  scale: 1,
  cursor: { x: window.innerWidth / 2, y: window.innerHeight / 2 },
  image: null,             // HTMLImageElement (zoom/region)
  stream: null,            // MediaStream (video 녹화)
};

function resize() {
  dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(window.innerWidth * dpr);
  canvas.height = Math.round(window.innerHeight * dpr);
  canvas.style.width = window.innerWidth + 'px';
  canvas.style.height = window.innerHeight + 'px';
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
window.addEventListener('resize', resize);
resize();

function setHud(html, rec = false) {
  hud.innerHTML = html;
  hud.style.display = html ? 'block' : 'none';
  hud.className = 'hud' + (rec ? ' rec' : '');
}

function loop() {
  if (render) render();
  raf = requestAnimationFrame(loop);
}
function startLoop() { if (!raf) loop(); }
function stopLoop() { cancelAnimationFrame(raf); raf = 0; }

function loadImage(src) {
  return new Promise((res) => {
    const img = new Image();
    img.onload = () => res(img);
    img.src = src;
  });
}

function on(target, ev, fn, opts) {
  target.addEventListener(ev, fn, opts);
  cleanupFns.push(() => target.removeEventListener(ev, fn, opts));
}

function cleanup() {
  stopLoop();
  render = null;
  cleanupFns.forEach((f) => f());
  cleanupFns = [];
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
  setHud('');
  if (state.stream) {
    state.stream.getTracks().forEach((t) => t.stop());
    state.stream = null;
  }
  video.srcObject = null;
  state.image = null;
}

function close() {
  cleanup();
  window.api.closeOverlay();
}

// ===========================================================================
// 모드별 초기화
// ===========================================================================
async function init(data) {
  cleanup();
  state.mode = data.mode;
  state.origin = data.origin || { x: 0, y: 0 };
  state.scale = data.scale || 1;
  resize();

  switch (data.mode) {
    case 'highlight': return initHighlight();
    case 'zoom': return initZoom(data);
    case 'region': return initRegion(data);
    case 'video': return initVideo(data);
    case 'flash': return initFlash();
  }
}

// ---------------------------------------------------------------------------
// ① 하이라이트 : 스포트라이트 + 클릭 잔물결
// ---------------------------------------------------------------------------
const HL = {
  ring: '#d30005',   // Nike sale-red : 클릭 강조 시그널
  fill: '#d30005',
  glow: '#d30005',
};

function initHighlight() {
  const ripples = [];
  let spotR = 110;

  on(window, 'mousemove', (e) => { state.cursor = { x: e.clientX, y: e.clientY }; });
  on(window, 'mousedown', (e) => {
    if (e.button === 2) { close(); return; }       // 우클릭 종료
    ripples.push({ x: e.clientX, y: e.clientY, t: performance.now() });
  });
  on(window, 'wheel', (e) => {
    spotR = Math.max(40, Math.min(400, spotR - Math.sign(e.deltaY) * 18));
  }, { passive: true });
  on(window, 'keydown', (e) => { if (e.key === 'Escape') close(); });

  setHud('<b>하이라이트</b> · 클릭=강조 · 휠=스포트라이트 크기 · 우클릭/ESC=종료');

  render = () => {
    const W = window.innerWidth, H = window.innerHeight;
    ctx.clearRect(0, 0, W, H);

    // 바깥은 진한 회색 + 커서 주변 원만 또렷하게
    ctx.save();
    ctx.fillStyle = 'rgba(30,30,32,0.9)';
    ctx.fillRect(0, 0, W, H);
    const g = ctx.createRadialGradient(
      state.cursor.x, state.cursor.y, spotR * 0.85,
      state.cursor.x, state.cursor.y, spotR);
    g.addColorStop(0, 'rgba(0,0,0,1)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(state.cursor.x, state.cursor.y, spotR, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // 커서 링 (네온 글로우)
    ctx.save();
    ctx.shadowColor = HL.glow;
    ctx.shadowBlur = 25;
    ctx.strokeStyle = HL.ring;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(state.cursor.x, state.cursor.y, spotR, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // 클릭 잔물결 (다중 링 + 글로우 펄스)
    const now = performance.now();
    for (let i = ripples.length - 1; i >= 0; i--) {
      const r = ripples[i];
      const age = (now - r.t) / 850;
      if (age >= 1) { ripples.splice(i, 1); continue; }
      const fade = 1 - age;
      const ease = 1 - Math.pow(1 - age, 3); // 빠르게 퍼지고 천천히 사라짐

      ctx.save();
      ctx.globalCompositeOperation = 'lighter'; // 색이 더 밝게 누적
      ctx.shadowColor = HL.glow;
      ctx.shadowBlur = 30;

      // 중심 펄스
      ctx.globalAlpha = 0.55 * fade;
      ctx.fillStyle = HL.fill;
      ctx.beginPath();
      ctx.arc(r.x, r.y, 22 * fade + 6, 0, Math.PI * 2);
      ctx.fill();

      // 확산 링 3겹
      for (let k = 0; k < 3; k++) {
        const rad = 10 + ease * (90 + k * 34);
        ctx.globalAlpha = fade * (0.9 - k * 0.25);
        ctx.strokeStyle = HL.ring;
        ctx.lineWidth = (7 - k * 2) * fade + 1;
        ctx.beginPath();
        ctx.arc(r.x, r.y, rad, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }
  };
  startLoop();
}

// ---------------------------------------------------------------------------
// ② 줌잇 : 화면을 고정 캡쳐 후 마우스 따라 확대
// ---------------------------------------------------------------------------
async function initZoom(data) {
  state.image = await loadImage(data.image);
  let z = 2;
  state.cursor = { x: window.innerWidth / 2, y: window.innerHeight / 2 };

  on(window, 'mousemove', (e) => { state.cursor = { x: e.clientX, y: e.clientY }; });
  on(window, 'wheel', (e) => {
    z = Math.max(1, Math.min(8, z - Math.sign(e.deltaY) * 0.25));
  }, { passive: true });
  on(window, 'mousedown', (e) => { if (e.button === 2) close(); });
  on(window, 'keydown', (e) => { if (e.key === 'Escape') close(); });

  setHud('<b>줌잇</b> · 마우스=이동 · 휠=배율 · 우클릭/ESC=종료');

  render = () => {
    const W = window.innerWidth, H = window.innerHeight;
    const cx = state.cursor.x, cy = state.cursor.y;
    ctx.clearRect(0, 0, W, H);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(z, z);
    ctx.translate(-cx, -cy);
    ctx.drawImage(state.image, 0, 0, W, H);
    ctx.restore();

    ctx.save();
    ctx.fillStyle = 'rgba(17,17,17,0.85)';
    ctx.fillRect(W - 92, H - 40, 80, 28);
    ctx.fillStyle = '#ffffff';
    ctx.font = '14px "Helvetica Neue", Arial, "Malgun Gothic", sans-serif';
    ctx.fillText('x' + z.toFixed(2), W - 80, H - 21);
    ctx.restore();
  };
  startLoop();
}

// ---------------------------------------------------------------------------
// ④ 부분 캡쳐 : 드래그 영역 선택 후 저장
// ---------------------------------------------------------------------------
const PEN_COLORS = [
  { name: '빨강', c: '#ff2e63' },
  { name: '노랑', c: '#ffd000' },
  { name: '연두', c: '#27e06a' },
  { name: '하늘', c: '#33b5ff' },
  { name: '하양', c: '#ffffff' },
];

async function initRegion(data) {
  state.image = await loadImage(data.image);   // 화면 고정(캡쳐 이미지)

  // 도구: select(영역 저장) · pen(필기) · arrow(화살표) · rect(사각형)
  let tool = 'pen';              // 고정 직후 바로 주석할 수 있게 필기로 시작
  let dragging = false;          // select 드래그 중
  let start = null, end = null;  // select 영역
  const shapes = [];             // 완료된 주석 [{type,color,width,...}]
  let cur = null;                // 그리는 중인 주석
  let colorIdx = 0;
  let penWidth = 4;

  const TOOL_NAME = { select: '영역 저장', pen: '필기', arrow: '화살표', rect: '사각형' };

  function regionHud() {
    const col = PEN_COLORS[colorIdx];
    const tools = 'S=영역 D=필기 A=화살표 R=사각형';
    if (tool === 'select') {
      setHud(`<b>영역 저장</b> · 드래그=영역 저장(주석 포함) · ${tools} · Enter=전체저장 · ESC=종료`);
    } else {
      setHud(`<b>${TOOL_NAME[tool]}</b> · 드래그=그리기 · <span style="color:${col.c}">●</span>${col.name}(1~5) · 굵기[ ]:${penWidth} · Z=취소 C=전체지움 · ${tools} · Enter=저장 · ESC=종료`);
    }
  }

  on(window, 'mousedown', (e) => {
    if (e.button === 2) { close(); return; }
    const p = { x: e.clientX, y: e.clientY };
    if (tool === 'select') { dragging = true; start = p; end = { ...p }; }
    else if (tool === 'pen') { cur = { type: 'pen', color: PEN_COLORS[colorIdx].c, width: penWidth, pts: [p] }; }
    else { cur = { type: tool, color: PEN_COLORS[colorIdx].c, width: penWidth, x0: p.x, y0: p.y, x1: p.x, y1: p.y }; }
  });
  on(window, 'mousemove', (e) => {
    const p = { x: e.clientX, y: e.clientY };
    if (cur) {
      if (cur.type === 'pen') cur.pts.push(p);
      else { cur.x1 = p.x; cur.y1 = p.y; }
    } else if (dragging) { end = p; }
  });
  on(window, 'mouseup', () => {
    if (cur) {
      const ok = cur.type === 'pen'
        ? cur.pts.length > 1
        : Math.hypot(cur.x1 - cur.x0, cur.y1 - cur.y0) > 3;
      if (ok) shapes.push(cur);
      cur = null;
      return;
    }
    if (!dragging) return;
    dragging = false;
    const x = Math.min(start.x, end.x), y = Math.min(start.y, end.y);
    const w = Math.abs(end.x - start.x), h = Math.abs(end.y - start.y);
    if (w < 5 || h < 5) return;
    cropAndSave(x, y, w, h, shapes);
  });
  on(window, 'keydown', (e) => {
    const k = e.key.toLowerCase();
    if (e.key === 'Escape') return close();
    if (k === 's') { tool = 'select'; start = end = null; cur = null; regionHud(); }
    else if (k === 'd') { tool = 'pen'; start = end = null; regionHud(); }
    else if (k === 'a') { tool = 'arrow'; start = end = null; regionHud(); }
    else if (k === 'r') { tool = 'rect'; start = end = null; regionHud(); }
    else if (k === 'z') { shapes.pop(); }
    else if (k === 'c') { shapes.length = 0; }
    else if (k === 'enter') { cropAndSave(0, 0, window.innerWidth, window.innerHeight, shapes); }
    else if (k === '[') { penWidth = Math.max(1, penWidth - 1); regionHud(); }
    else if (k === ']') { penWidth = Math.min(40, penWidth + 1); regionHud(); }
    else if (k >= '1' && k <= '5') { colorIdx = +k - 1; regionHud(); }
  });

  regionHud();

  render = () => {
    const W = window.innerWidth, H = window.innerHeight;
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(state.image, 0, 0, W, H);
    drawShapes(ctx, cur ? shapes.concat([cur]) : shapes, true);

    if (tool !== 'select') return; // 주석 모드에선 화면을 어둡게 하지 않음

    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fillRect(0, 0, W, H);

    if (start && end) {
      const x = Math.min(start.x, end.x), y = Math.min(start.y, end.y);
      const w = Math.abs(end.x - start.x), h = Math.abs(end.y - start.y);
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, y, w, h);
      ctx.clip();
      ctx.clearRect(x, y, w, h);
      ctx.drawImage(state.image, 0, 0, W, H);
      drawShapes(ctx, shapes, false);
      ctx.restore();

      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x + 0.5, y + 0.5, w, h);
      ctx.fillStyle = '#ffffff';
      ctx.font = '12px "Helvetica Neue", Arial, "Malgun Gothic", sans-serif';
      ctx.fillText(`${Math.round(w)} x ${Math.round(h)}`, x, Math.max(12, y - 6));
    }
  };
  startLoop();
}

// 주석(필기/화살표/사각형) 렌더. glow=true 면 살짝 외곽 글로우.
function drawShapes(c, list, glow) {
  c.save();
  c.lineCap = 'round';
  c.lineJoin = 'round';
  for (const s of list) {
    c.strokeStyle = s.color;
    c.fillStyle = s.color;
    c.lineWidth = s.width;
    c.shadowColor = glow ? s.color : 'transparent';
    c.shadowBlur = glow ? 4 : 0;
    if (s.type === 'pen') {
      if (!s.pts.length) continue;
      c.beginPath();
      c.moveTo(s.pts[0].x, s.pts[0].y);
      for (let i = 1; i < s.pts.length; i++) c.lineTo(s.pts[i].x, s.pts[i].y);
      if (s.pts.length === 1) c.lineTo(s.pts[0].x + 0.1, s.pts[0].y + 0.1);
      c.stroke();
    } else if (s.type === 'rect') {
      const x = Math.min(s.x0, s.x1), y = Math.min(s.y0, s.y1);
      c.strokeRect(x, y, Math.abs(s.x1 - s.x0), Math.abs(s.y1 - s.y0));
    } else if (s.type === 'arrow') {
      const ang = Math.atan2(s.y1 - s.y0, s.x1 - s.x0);
      const head = Math.max(12, s.width * 3.5);
      c.beginPath();
      c.moveTo(s.x0, s.y0);
      c.lineTo(s.x1, s.y1);
      c.stroke();
      c.shadowBlur = 0;
      c.beginPath();
      c.moveTo(s.x1, s.y1);
      c.lineTo(s.x1 - head * Math.cos(ang - Math.PI / 6), s.y1 - head * Math.sin(ang - Math.PI / 6));
      c.lineTo(s.x1 - head * Math.cos(ang + Math.PI / 6), s.y1 - head * Math.sin(ang + Math.PI / 6));
      c.closePath();
      c.fill();
    }
  }
  c.restore();
}

function cropAndSave(x, y, w, h, shapes) {
  const W = window.innerWidth, H = window.innerHeight;
  const tmp = document.createElement('canvas');
  tmp.width = Math.round(w * dpr);
  tmp.height = Math.round(h * dpr);
  const t = tmp.getContext('2d');
  // CSS 좌표계로 그리되 crop 영역만큼 평행이동
  t.setTransform(dpr, 0, 0, dpr, -x * dpr, -y * dpr);
  t.drawImage(state.image, 0, 0, W, H);
  if (shapes && shapes.length) drawShapes(t, shapes, false);
  window.api.saveImage(tmp.toDataURL('image/png'));
  close();
}

// ---------------------------------------------------------------------------
// 공통: 라이브 스트림 얻기
// ---------------------------------------------------------------------------
async function getStream(data) {
  return navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      mandatory: {
        chromeMediaSource: 'desktop',
        chromeMediaSourceId: data.sourceId,
        maxWidth: data.maxWidth,
        maxHeight: data.maxHeight,
        maxFrameRate: 30,
      },
    },
  });
}

// ---------------------------------------------------------------------------
// 동영상 녹화
// ---------------------------------------------------------------------------
let recorder = null;
let chunks = [];

async function initVideo(data) {
  state.stream = await getStream(data);
  video.srcObject = state.stream;
  await video.play().catch(() => {});

  chunks = [];
  // mp4(H.264) 우선, 미지원 환경에선 webm 으로 폴백
  const candidates = [
    'video/mp4;codecs=avc1.42E01E',
    'video/mp4;codecs=avc1',
    'video/mp4',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ];
  const mime = candidates.find((t) => MediaRecorder.isTypeSupported(t)) || '';
  const ext = mime.startsWith('video/mp4') ? 'mp4' : 'webm';

  recorder = new MediaRecorder(state.stream,
    mime ? { mimeType: mime, videoBitsPerSecond: 8_000_000 }
         : { videoBitsPerSecond: 8_000_000 });
  recorder.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  recorder.onstop = async () => {
    const blob = new Blob(chunks, { type: mime || 'video/webm' });
    const buf = await blob.arrayBuffer();
    window.api.saveVideo(buf, ext);
    chunks = [];
  };
  recorder.start(1000);

  const startedAt = performance.now();
  render = () => {
    const W = window.innerWidth, H = window.innerHeight;
    ctx.clearRect(0, 0, W, H);
    const sec = Math.floor((performance.now() - startedAt) / 1000);
    const mm = String(Math.floor(sec / 60)).padStart(2, '0');
    const ss = String(sec % 60).padStart(2, '0');
    setHud(`<span class="dot"></span><b>녹화 중</b> ${mm}:${ss} · Alt+6=중지 및 저장`, true);
  };
  startLoop();
}

// ---------------------------------------------------------------------------
// 전체 캡쳐 플래시 효과
// ---------------------------------------------------------------------------
function initFlash() {
  const t0 = performance.now();
  render = () => {
    const W = window.innerWidth, H = window.innerHeight;
    const a = Math.max(0, 1 - (performance.now() - t0) / 300);
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = `rgba(255,255,255,${a})`;
    ctx.fillRect(0, 0, W, H);
    if (a <= 0) { stopLoop(); render = null; }
  };
  startLoop();
}

// ===========================================================================
// IPC 연결
// ===========================================================================
window.api.onActivate((data) => { init(data); });

window.api.onDeactivate((data) => {
  if (data && data.mode === 'video' && recorder && recorder.state !== 'inactive') {
    recorder.stop();           // onstop에서 저장 후 스트림 정리
    stopLoop();
    render = null;
    setHud('');
    setTimeout(() => {
      if (state.stream) { state.stream.getTracks().forEach((t) => t.stop()); state.stream = null; }
      video.srcObject = null;
    }, 300);
    return;
  }
  cleanup();
});

window.api.onCursor((p) => { state.cursor = p; });
