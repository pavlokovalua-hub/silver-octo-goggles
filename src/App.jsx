import React, { useEffect, useRef, useState } from 'react';
import { applySkinSmoothing } from './skinSmoothing';
import {
  getLastDigits,
  hexToRgb,
  normalizeColor,
  resolveColorTarget,
  rgbStrToHex,
  rgbToHex,
} from './foundationMath.js';
import { analyzeSkinLab, rgbToLab } from './skinColorimetry.js';
import { IDLE_SCAN_STATE, SCAN_SAMPLES_PER_PHASE, createSkinScanSession } from './skinScan.js';
import foundationsData from './datasets/foundations.json';
import blushData from './datasets/blush.json';
import lipsticksData from './datasets/lipsticks.json';
import liplinerData from './datasets/lipliner.json';

// ─── Module-level caches to prevent duplicate initialization ───
// 1. FaceMesh instance caching — creating a new FaceMesh() each mount triggers
//    locateFile to re-load WASM/internal assets (face_mesh_solution_* etc.)
// 2. Camera started flag — prevents camera.start() (which calls getUserMedia)
//    from being invoked more than once, avoiding multiple browser permission prompts
let faceMeshInstance = null;
let cameraStarted = false;

function getFaceMesh() {
  if (!faceMeshInstance) {
    if (!window.FaceMesh) {
      console.error("MediaPipe FaceMesh не завантажився з CDN!");
      return null;
    }
    faceMeshInstance = new window.FaceMesh({
      locateFile: (file) => `https://cdn.jsdelivr.net/npm/@mediapipe/face_mesh/${file}`
    });
  }
  return faceMeshInstance;
}

const FOREHEAD_EXTEND_EYEBROW_OFFSET = 0.01;

// ─────── Temporal landmark smoothing (low-pass filter for jitter reduction) ───────
// Експоненційне ковзне середнє (EWMA) для усунення тремтіння лендмарків між кадрами.
// Lower alpha = smoother but more lag; higher alpha = more responsive but more jitter
const LANDMARK_SMOOTHING_ALPHA = 1;

// ─────── Константи чутливості детектора якості відео ───────
// LUMINANCE_THRESHOLD: якщо яскравість пікселя нижче — вважається темним
// DARK_RATIO_THRESHOLD: якщо відсоток темних пікселів на обличчі вище — недостатньо світла
// NOISE_GRADIENT_THRESHOLD: якщо середній градієнт між сусідніми пікселями вище — занадто зернисто (високе ISO)
const LUMINANCE_THRESHOLD = 110;
const DARK_RATIO_THRESHOLD = 0.35;
const NOISE_GRADIENT_THRESHOLD = 11;

// ─────── Модульні константи (лендмарки) ───────
const FACE_OVAL = [
  10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288,
  397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136,
  172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109,
];
const LIPS_UPPER_OUTER = [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291];
const LIPS_LOWER_OUTER = [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291];
const LIPS_UPPER = [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 308, 415, 310, 311, 312, 13, 82, 81, 80, 191, 78];
const LIPS_LOWER = [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 308, 324, 318, 402, 317, 14, 87, 178, 88, 95, 78];
const LIPS_UPPER_BORDER_OUTER = [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185, 61];
const LIPS_LOWER_BORDER_OUTER = [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 375, 321, 405, 314, 17, 84, 181, 91, 146, 61];
const LEFT_EYE = [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246];
const RIGHT_EYE = [263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466];
const LEFT_EYEBROW = [70, 63, 105, 66, 107, 55, 65, 52, 53, 46];
const RIGHT_EYEBROW = [300, 293, 334, 296, 336, 285, 295, 282, 283, 276];
const BLUSH_LEFT = [116, 117, 118, 119, 120, 121, 128, 50, 205, 49, 110, 203, 204];
const BLUSH_RIGHT = [345, 346, 347, 348, 349, 350, 357, 280, 425, 279, 339, 423, 424];
const LEFT_IRIS = [468, 469, 470, 471, 472];
const RIGHT_IRIS = [473, 474, 475, 476, 477];

// ─────── Multi-angle skin scan ───────
// Forehead / cheek sampling zones, mirror-aware yaw, trimmed ROI sampling,
// CIELAB colourimetry and the center → left → right phase machine all live
// in ./skinScan.js + ./skinColorimetry.js.
const AUTO_MATCH_NOTIFICATION_MS = 7000;

// Внутрішній контур рота (простір між губами — зуби, порожнина рота)
const MOUTH_INTERIOR = [78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308, 324, 318, 402, 317, 14, 87, 178, 88, 95, 78];

// Всі унікальні індекси лендмарків, що стосуються губ (губи + контур + внутрішній рот)
const LIP_INDICES = new Set([
  0, 13, 14, 17, 37, 39, 40, 61, 78, 80, 81, 82, 84, 87, 88, 91, 95,
  146, 178, 181, 185, 191, 267, 269, 270, 291, 308, 310, 311, 312, 314,
  317, 318, 321, 324, 375, 402, 405, 409, 415
]);
const ALL_BROWS = [...LEFT_EYEBROW, ...RIGHT_EYEBROW];
// Вирізається: очі (щоб не фарбувались), внутрішня частина рота (зуби/порожнина),
// верхня та нижня губа — тональник не має зафарбовувати губи.
const CUTOUT_GROUPS = [
  LEFT_EYE, RIGHT_EYE,
  MOUTH_INTERIOR,
  LIPS_UPPER_OUTER,
  LIPS_LOWER_OUTER,
];

// Підготовлені дані тонів (локальний датасет віджета для пікерів / SKU).
// Підбір продукту під визначений колір шкіри виконує хост (aura-atelier).
const foundationTones = foundationsData.map(item => {
  const hex = rgbStrToHex(item.background);
  const number = getLastDigits(item.sku);
  return { sku: item.sku, hex, number, default: item.default || false };
});

// Підготовлені дані для blush
const blushTones = blushData.map(item => {
  const hex = rgbStrToHex(item.background);
  return { sku: item.sku, hex, name: item.name, default: item.default || false };
});

// Підготовлені дані для помади
const lipstickTones = lipsticksData.map(item => {
  const hex = rgbStrToHex(item.background);
  return { sku: item.sku, hex, name: item.name, default: item.default || false };
});

// Підготовлені дані для олівця для губ
const liplinerTones = liplinerData.map(item => {
  const hex = rgbStrToHex(item.background);
  return { sku: item.sku, hex, name: item.name, default: item.default || false };
});

// ───── Розділення тонів на зони, якщо передано product-sku ─────
function computeToneZones(tones, targetSku) {
  if (!targetSku) return null;

  const index = tones.findIndex(t => t.sku === targetSku);
  if (index === -1) return null;

  // Safe zone — тільки знайдений тон
  const safeZone = [tones[index]];

  // Green zone — 2 тони до та 2 тони після
  const before = tones.slice(Math.max(0, index - 2), index);
  const after = tones.slice(index + 1, index + 3);
  const greenZone = [...before, ...after];

  // Unpredictable zone — всі тони, крім тих, що в safe та green
  const excludedIndices = new Set([
    index,
    ...Array.from({ length: before.length }, (_, i) => index - before.length + i),
    ...Array.from({ length: after.length }, (_, i) => index + 1 + i),
  ]);
  const unpredictableZone = tones.filter((_, i) => !excludedIndices.has(i));

  return { safeZone, greenZone, unpredictableZone, selectedIndex: index };
}

// ═══════════════════════════════════════════════════════════════════════
//  Host bridge — feedback about what the user picks inside the widget.
//  The same snapshot is sent to the embedding page via:
//    • <virtual-try-on> events  `tryon:ready` / `tryon:change`  (detail = snapshot)
//    • iframe postMessage       { type: 'tryon:stateChange', payload: snapshot }
//  The host can change the state too with a partial "patch" (setState / configure).
// ═══════════════════════════════════════════════════════════════════════

// Map a colour back to its dataset SKU — null when the user picked a custom colour.
function skuForColor(tones, color) {
  if (!color) return null;
  const needle = String(color).toLowerCase();
  const found = tones.find(t => t.hex.toLowerCase() === needle);
  return found ? found.sku : null;
}

function clamp01(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

// Build the public state snapshot from the component's current selection.
function buildTryOnState(s) {
  return {
    mode: s.mode, // 'full' | 'single' (single = recomended-foundation-sku preview)
    foundation: {
      sku: skuForColor(foundationTones, s.foundationColor),
      color: s.foundationColor || null,
      visible: s.showFoundation,
      opacity: s.opacity,
      matte: s.matte,
    },
    blush: {
      sku: skuForColor(blushTones, s.blushColor),
      color: s.blushColor || null,
      visible: s.showBlush,
    },
    lipstick: {
      sku: skuForColor(lipstickTones, s.lipColor),
      color: s.lipColor || null,
      visible: s.showLip,
    },
    lipliner: {
      sku: skuForColor(liplinerTones, s.lipLinerColor),
      color: s.lipLinerColor || null,
      visible: s.showLipLiner,
    },
    lipGloss: {
      color: s.lipGlossColor || null,
      visible: s.showGloss,
      opacity: s.lipGlossOpacity,
    },
    skinSmoothing: {
      enabled: s.skinSmooth,
      strength: s.skinSmoothStrength,
    },
    eyeBrightness: s.eyeBrightness,
    // Auto-match returns the DETECTED SKIN COLOUR only — the host picks the product
    // (shade matching / top-3 per brand lives in aura-atelier).
    autoMatch: s.autoMatchResult
      ? {
          hex: s.autoMatchResult.hex,
          r: s.autoMatchResult.r,
          g: s.autoMatchResult.g,
          b: s.autoMatchResult.b,
          ts: s.autoMatchResult.ts ?? null,
          // Additive colourimetry (hosts that only read hex/r/g/b keep working)
          lab: s.autoMatchResult.lab ?? null,
          ita: s.autoMatchResult.ita ?? null,
          tone: s.autoMatchResult.toneLabel ?? null,
          undertone: s.autoMatchResult.undertone ?? null,
          undertoneType: s.autoMatchResult.undertoneType ?? null,
          undertoneLabel: s.autoMatchResult.undertoneLabel ?? null,
        }
      : null,
  };
}

// postMessage `configure` payload (flat, README-style) → host patch
function patchFromConfigure(payload) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const patch = {};

  const layer = (colorKey, visibleKey, skuKey) => {
    const out = {};
    if (typeof p[skuKey] === 'string') out.sku = p[skuKey];
    if (typeof p[colorKey] === 'string') out.color = p[colorKey];
    if (typeof p[visibleKey] === 'boolean') out.visible = p[visibleKey];
    return out;
  };

  const foundation = layer('foundationColor', 'showFoundation', 'foundationSku');
  if (typeof p.opacity === 'number') foundation.opacity = clamp01(p.opacity);
  if (typeof p.matte === 'number') foundation.matte = clamp01(p.matte);
  if (Object.keys(foundation).length) patch.foundation = foundation;

  const blush = layer('blushColor', 'showBlush', 'blushSku');
  if (Object.keys(blush).length) patch.blush = blush;

  const lipstick = layer('lipColor', 'showLip', 'lipstickSku');
  if (Object.keys(lipstick).length) patch.lipstick = lipstick;

  const lipliner = layer('lipLinerColor', 'showLipLiner', 'liplinerSku');
  if (Object.keys(lipliner).length) patch.lipliner = lipliner;

  const lipGloss = layer('lipGlossColor', 'showGloss');
  if (typeof p.lipGlossOpacity === 'number') lipGloss.opacity = clamp01(p.lipGlossOpacity);
  if (Object.keys(lipGloss).length) patch.lipGloss = lipGloss;

  if (typeof p.skinSmooth === 'boolean' || typeof p.skinSmoothStrength === 'number') {
    patch.skinSmoothing = {};
    if (typeof p.skinSmooth === 'boolean') patch.skinSmoothing.enabled = p.skinSmooth;
    if (typeof p.skinSmoothStrength === 'number') patch.skinSmoothing.strength = Math.max(0, Math.min(0.7, p.skinSmoothStrength));
  }
  if (typeof p.eyeBrightness === 'number') patch.eyeBrightness = Math.max(0, Math.min(0.1, p.eyeBrightness));
  if (p.skipToneScan === true) patch.skipToneScan = true;

  // Host colour API via `configure`: { applyColor: { target: 'lips', color: '#bd2846' } }
  if (p.applyColor && typeof p.applyColor === 'object') {
    const target = p.applyColor.target ?? p.applyColor.type ?? p.applyColor.zone;
    const color = p.applyColor.color ?? p.applyColor.value ?? p.applyColor.hex;
    if (typeof target === 'string' && typeof color === 'string') {
      patch.applyColor = { target, color };
    }
  }

  return patch;
}

// ─────── Canvas-допоміжні функції ───────
function fillPath(ctx, landmarks, indices, fw, fh) {
  if (indices.length === 0) return;
  ctx.beginPath();
  ctx.moveTo(landmarks[indices[0]].x * fw, landmarks[indices[0]].y * fh);
  for (let i = 1; i < indices.length; i++) {
    const pt = landmarks[indices[i]];
    if (pt) ctx.lineTo(pt.x * fw, pt.y * fh);
  }
  ctx.closePath();
}

function fillPathDirect(ctx, landmarks, indices, sw, sh) {
  ctx.beginPath();
  ctx.moveTo(landmarks[indices[0]].x * sw, landmarks[indices[0]].y * sh);
  for (let i = 1; i < indices.length; i++) {
    ctx.lineTo(landmarks[indices[i]].x * sw, landmarks[indices[i]].y * sh);
  }
  ctx.closePath();
  ctx.fill();
}

function strokePath(ctx, landmarks, indices, fw, fh) {
  if (indices.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(landmarks[indices[0]].x * fw, landmarks[indices[0]].y * fh);
  for (let i = 1; i < indices.length; i++) {
    const pt = landmarks[indices[i]];
    if (pt) ctx.lineTo(pt.x * fw, pt.y * fh);
  }
  const first = landmarks[indices[0]];
  if (first) ctx.lineTo(first.x * fw, first.y * fh);
}

// ─────── Multi-angle skin scan: raw video pixel reader ───────
// The scan session calls this lazily (only when a frame is actually sampled)
// so the full-frame read never runs on every FaceMesh callback.
let _skinSampleCanvas = null;

function readVideoPixels(videoEl, w, h) {
  if (!videoEl || w <= 0 || h <= 0) return null;
  if (!_skinSampleCanvas) _skinSampleCanvas = document.createElement('canvas');
  if (_skinSampleCanvas.width !== w) _skinSampleCanvas.width = w;
  if (_skinSampleCanvas.height !== h) _skinSampleCanvas.height = h;
  const ctx = _skinSampleCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  try {
    ctx.drawImage(videoEl, 0, 0, w, h);
    return ctx.getImageData(0, 0, w, h).data;
  } catch (e) {
    return null; // frame not ready yet — the session simply skips this tick
  }
}

// ─────── Scan guide: face-fitted oval + 3-segment ring + direction badge ───────
// Ring stages: Center (top), Turn Left (left-bottom) and Turn Right (right-bottom).
// Each segment fills with valid samples. The direction badge is discrete (left /
// center / right, hysteresis in skinScan.js) and glides smoothly between slots.
const SCAN_RING_CX = 160;
const SCAN_RING_CY = 160;
const SCAN_RING_R = 134;
const SCAN_RING_SEGMENTS = [
  { key: 'center', start: -52, end: 52 },
  { key: 'right', start: 64, end: 176 },
  { key: 'left', start: 184, end: 296 },
];
const SCAN_DIR_POS = {
  left: { x: 53, y: 160 },
  center: { x: 160, y: 42 },
  right: { x: 267, y: 160 },
};

function scanPolar(angleDeg, radius = SCAN_RING_R) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return { x: SCAN_RING_CX + radius * Math.cos(rad), y: SCAN_RING_CY + radius * Math.sin(rad) };
}

function scanArcPath(startDeg, endDeg, radius = SCAN_RING_R) {
  const start = scanPolar(startDeg, radius);
  const end = scanPolar(endDeg, radius);
  const largeArc = endDeg - startDeg > 180 ? 1 : 0;
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${radius} ${radius} 0 ${largeArc} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

function ScanHeadGuide({ phase, direction = 'center', progress, target, placement, awaitingTurn = false }) {
  const total = target || SCAN_SAMPLES_PER_PHASE;
  const dir = SCAN_DIR_POS[direction] || SCAN_DIR_POS.center;
  const style = placement
    ? {
        left: `${placement.left}%`,
        top: `${placement.top}%`,
        width: `${placement.width}%`,
        height: `${placement.height}%`,
      }
    : undefined;
  return (
    <div
      className={`skin-scan-guide${placement ? ' is-anchored' : ''}`}
      style={style}
      aria-hidden="true"
    >
      <svg viewBox="0 0 320 320" fill="none" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <linearGradient id="scanRingGradient" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#f9a8d4" />
            <stop offset="100%" stopColor="#a855f7" />
          </linearGradient>
        </defs>

        <ellipse className="skin-scan-oval" cx="160" cy="160" rx="82" ry="104" />

        {SCAN_RING_SEGMENTS.map((seg) => {
          const count = (progress && progress[seg.key]) || 0;
          const fraction = Math.max(0, Math.min(1, count / total));
          const isDone = count >= total;
          const isActive = phase === seg.key;
          const stateClass = isDone ? 'is-done' : isActive ? 'is-active' : 'is-pending';
          // The head still has to turn to this side: the segment for that side
          // pulses green so the direction reads at a glance.
          const isAwaitingTurn = awaitingTurn && isActive && (seg.key === 'left' || seg.key === 'right');
          return (
            <g key={seg.key} className={`skin-scan-seg ${stateClass}${isAwaitingTurn ? ' is-awaiting-turn' : ''}`}>
              <path className="skin-scan-seg-track" d={scanArcPath(seg.start, seg.end)} />
              {fraction > 0 && (
                <path
                  className="skin-scan-seg-fill"
                  d={scanArcPath(seg.start, seg.start + (seg.end - seg.start) * Math.max(0.02, fraction))}
                />
              )}
            </g>
          );
        })}

        <g
          className="skin-scan-dir"
          style={{ transform: `translate(${dir.x}px, ${dir.y}px)` }}
        >
          <circle className="skin-scan-arrow-bg" r="15" />
          {direction === 'left' && (
            <path className="skin-scan-arrow-icon" d="M-11 0L1-9V-3H12V3H1V9Z" />
          )}
          {direction === 'right' && (
            <path className="skin-scan-arrow-icon" d="M11 0L-1-9V-3H-12V3H-1V9Z" />
          )}
          {direction === 'center' && (
            <>
              <circle className="skin-scan-align-ring" r="4.5" />
              <circle className="skin-scan-align-dot" r="1.6" />
            </>
          )}
        </g>
      </svg>
    </div>
  );
}

// Map the normalized face box (raw camera frame) onto overlay percentages that
// match the mirrored, object-fit: cover canvas showing the preview.
function computeGuidePlacement(guide, videoEl, hostEl) {
  if (!guide || !videoEl || !hostEl) return null;
  const vw = videoEl.videoWidth || 0;
  const vh = videoEl.videoHeight || 0;
  const W = hostEl.clientWidth || 0;
  const H = hostEl.clientHeight || 0;
  if (!vw || !vh || !W || !H) return null;
  const videoAspect = vw / vh;
  const hostAspect = W / H;
  const contentW = hostAspect >= videoAspect ? 1 : videoAspect / hostAspect;
  const contentH = hostAspect >= videoAspect ? hostAspect / videoAspect : 1;
  const offX = (1 - contentW) / 2;
  const offY = (1 - contentH) / 2;
  const xFrac = 1 - (guide.cx * contentW + offX); // preview is mirrored (scaleX(-1))
  const yFrac = guide.cy * contentH + offY;
  const faceWpx = guide.width * contentW * W;
  const faceHpx = guide.height * contentH * H;
  // SVG oval is 164/320 wide and 208/320 tall inside the square guide.
  const rawSize = Math.max(faceWpx / (164 / 320), faceHpx / (208 / 320)) * 1.06;
  const size = Math.max(120, Math.min(rawSize, Math.min(W, H) * 1.15));
  return {
    left: xFrac * 100,
    top: yFrac * 100,
    width: (size / W) * 100,
    height: (size / H) * 100,
  };
}

function computeFaceBounds(landmarks) {

  let minX = 1, maxX = 0;
  let ovalMinY = 1, ovalMaxY = 0;
  let eyebrowTopY = 1;
  for (const idx of FACE_OVAL) {
    const pt = landmarks[idx];
    if (pt) {
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < ovalMinY) ovalMinY = pt.y;
      if (pt.y > ovalMaxY) ovalMaxY = pt.y;
    }
  }
  for (const idx of ALL_BROWS) {
    const pt = landmarks[idx];
    if (pt && pt.y < eyebrowTopY) eyebrowTopY = pt.y;
  }
  return { minX, maxX, ovalMinY, ovalMaxY, eyebrowTopY };
}

function ensureLayerCanvas(ref, w, h) {
  if (!ref.current || ref.current.width !== w || ref.current.height !== h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    ref.current = c;
  }
  return ref.current.getContext('2d');
}

// Вирізає очі, внутрішню частину рота (зуби/порожнину) та губи з шару тональника.
// Тональник не має зафарбовувати губи — вони вирізаються через destination-out,
// а помада наноситься зверху через multiply.
function punchOutEyesMouth(ctx, landmarks, fw, fh) {
  ctx.save();
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = 'rgba(0,0,0,1)';
  ctx.strokeStyle = 'rgba(0,0,0,1)';
  ctx.lineWidth = 2;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  for (const group of CUTOUT_GROUPS) {
    if (group.length < 2) continue;
    ctx.beginPath();
    ctx.moveTo(landmarks[group[0]].x * fw, landmarks[group[0]].y * fh);
    for (let i = 1; i < group.length; i++) {
      const pt = landmarks[group[i]];
      if (pt) ctx.lineTo(pt.x * fw, pt.y * fh);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

// ───── Читаємо SKU з URL (якщо передано) — лише читання, без запису ─────
function getProductSkuFromUrl(key) {
  const params = new URLSearchParams(window.location.search);
  return params.get(key);
}

// ───── Отримуємо дефолтний колір тону: props (HTML-атрибути) > URL > default:true ─────
function resolveSku(skuFromProps, paramName) {
  return skuFromProps || getProductSkuFromUrl(paramName) || undefined;
}

function getDefaultFoundationColor(foundationProductSku) {
  const sku = resolveSku(foundationProductSku, 'foundation-product-sku');
  if (sku) {
    const found = foundationTones.find(t => t.sku === sku);
    if (found) return found.hex;
  }
  const def = foundationTones.find(t => t.default);
  return def ? def.hex : foundationTones[0]?.hex || '#f3cfb3';
}

// ───── Resolve recommended-foundation-sku: props > URL param ─────
function resolveRecomendedSku(recomendedFromProps) {
  return recomendedFromProps || getProductSkuFromUrl('recomended-foundation-sku') || undefined;
}

function getDefaultBlushColor(blushProductSku) {
  const sku = resolveSku(blushProductSku, 'blush-product-sku');
  if (sku) {
    const found = blushTones.find(t => t.sku === sku);
    if (found) return found.hex;
  }
  const def = blushTones.find(t => t.default);
  return def ? def.hex : blushTones[0]?.hex || '#f3bebe';
}

function getDefaultLipstickColor(lipstickProductSku) {
  const sku = resolveSku(lipstickProductSku, 'lipstick-product-sku');
  if (sku) {
    const found = lipstickTones.find(t => t.sku === sku);
    if (found) return found.hex;
  }
  const def = lipstickTones.find(t => t.default);
  return def ? def.hex : lipstickTones[0]?.hex || '#BD2846';
}

function getDefaultLiplinerColor(liplinerProductSku) {
  const sku = resolveSku(liplinerProductSku, 'lipliner-product-sku');
  if (sku) {
    const found = liplinerTones.find(t => t.sku === sku);
    if (found) return found.hex;
  }
  const def = liplinerTones.find(t => t.default);
  return def ? def.hex : liplinerTones[0]?.hex || '#390404';
}

// ───── Чи вмикати режим "спочатку визначення тону" (skin-scan-first) ─────
// Значення з props (HTML-атрибут / custom element) має пріоритет; у standalone-режимі
// читаємо URL-параметр `?skin-scan-first=1`.
function isSkinScanFirstEnabled(prop) {
  if (typeof prop === 'boolean') return prop;
  if (typeof window === 'undefined') return false;
  const value = new URLSearchParams(window.location.search).get('skin-scan-first');
  if (value === null) return false;
  const normalized = String(value).trim().toLowerCase();
  return normalized === '' || normalized === 'true' || normalized === '1' || normalized === 'yes';
}

// ────────── Основний компонент ──────────
function App({
  foundationProductSku,
  blushProductSku,
  lipstickProductSku,
  liplinerProductSku,
  recomendedFoundationSku,
  skinScanFirst,
  onStateChange, // host feedback: called with the state snapshot whenever the selection changes
  onApi,         // host control: called once with { getState, setState }
}) {
  // ───── Resolve recommended-foundation-sku ─────
  const recomendedSku = resolveRecomendedSku(recomendedFoundationSku);
  const isSingleProductView = !!recomendedSku;
  const skinScanFirstEnabled = isSkinScanFirstEnabled(skinScanFirst);
  const initialToneGate = skinScanFirstEnabled && !isSingleProductView;

  // Якщо є рекомендований SKU — використовуємо його колір як безумовний дефолт
  let defaultFoundationColor = getDefaultFoundationColor(foundationProductSku);
  if (recomendedSku) {
    const found = foundationTones.find(t => t.sku === recomendedSku);
    if (found) {
      defaultFoundationColor = found.hex;
    }
  }
  const defaultBlushColor = getDefaultBlushColor(blushProductSku);
  const defaultLipstickColor = getDefaultLipstickColor(lipstickProductSku);
  const defaultLiplinerColor = getDefaultLiplinerColor(liplinerProductSku);
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  // У single-product view (recomended-foundation-sku) не малюємо blush, помаду, контур
  const initShowBlush = !isSingleProductView;
  const initShowLip = !isSingleProductView;
  const initShowLipLiner = !isSingleProductView;

  const latestMakeupState = useRef({
    foundationColor: defaultFoundationColor,
    opacity: 0.39,
    matte: 0.46,
    lipColor: defaultLipstickColor,
    blushColor: defaultBlushColor,
    lipGlossColor: '#310606',
    lipGlossOpacity: 0.19,
    lipLinerColor: defaultLiplinerColor,
    showFoundation: true,
    showBlush: initShowBlush,
    showLip: initShowLip,
    showGloss: false,
    showLipLiner: initShowLipLiner,
    skinSmooth: true,
    skinSmoothStrength: 0.32,
    eyeBrightness: 0.05,
  });

  const [foundationColor, setFoundationColor] = useState(defaultFoundationColor);

  const [opacity, setOpacity] = useState(latestMakeupState.current.opacity);
  const [matte, setMatte] = useState(latestMakeupState.current.matte);
  const [lipColor, setLipColor] = useState(latestMakeupState.current.lipColor);
  const [blushColor, setBlushColor] = useState(latestMakeupState.current.blushColor);
  const [lipGlossColor, setLipGlossColor] = useState(latestMakeupState.current.lipGlossColor);
  const [lipGlossOpacity, setLipGlossOpacity] = useState(latestMakeupState.current.lipGlossOpacity);
  const [lipLinerColor, setLipLinerColor] = useState(latestMakeupState.current.lipLinerColor);
  const [showFoundation, setShowFoundation] = useState(latestMakeupState.current.showFoundation);
  const [showBlush, setShowBlush] = useState(latestMakeupState.current.showBlush);
  const [showLip, setShowLip] = useState(latestMakeupState.current.showLip);
  const [showGloss, setShowGloss] = useState(latestMakeupState.current.showGloss);
  const [showLipLiner, setShowLipLiner] = useState(latestMakeupState.current.showLipLiner);
  const [skinSmooth, setSkinSmooth] = useState(latestMakeupState.current.skinSmooth);
  const [skinSmoothStrength, setSkinSmoothStrength] = useState(latestMakeupState.current.skinSmoothStrength);
  const [eyeBrightness, setEyeBrightness] = useState(latestMakeupState.current.eyeBrightness);
  const [showSideLighting, setShowSideLighting] = useState(false);
  const [autoMatching, setAutoMatching] = useState(false);
  const [showAutoMatch, setShowAutoMatch] = useState(false);
  const [showAutoMatchPopup, setShowAutoMatchPopup] = useState(false);
  const [autoMatchResult, setAutoMatchResult] = useState(null);
  const autoMatchTimerRef = useRef(null);
  // ── skin-scan-first: доки тон не визначено, замість нижніх кнопок показуємо кнопку сканування ──
  const [toneGatePending, setToneGatePending] = useState(initialToneGate);
  const [toneScanning, setToneScanning] = useState(false);
  const [toneScanError, setToneScanError] = useState(null);
  // ── Multi-angle skin scan state (center → left → right → completed) ──
  const [scanState, setScanState] = useState(IDLE_SCAN_STATE);
  const scanSessionRef = useRef(null);
  const scanCallbacksRef = useRef({});

  // ───── Auto-foundation match popup handler ─────
  // Спочатку показуємо попап з інструкцією
  const handleAutoMatchClick = () => {
    if (lowLightWarningRef.current) return;
    setShowAutoMatchPopup(true);
  };

  // Якщо користувач підтвердив — запускаємо автопідбір
  const confirmAutoMatch = () => {
    setShowAutoMatchPopup(false);
    // Даємо React час закрити попап перед запуском
    setTimeout(() => {
      handleAutoMatchInternal();
    }, 50);
  };

  // Якщо користувач скасував — просто закриваємо попап
  const cancelAutoMatch = () => {
    setShowAutoMatchPopup(false);
  };

  // ───── Auto-foundation match handler (3-angle scan) ─────
  const handleAutoMatchInternal = () => {
    if (lowLightWarningRef.current) return;
    startSkinScan();
  };

  const [cameraSupported, setCameraSupported] = useState(true);
  const [lowLightWarning, setLowLightWarning] = useState(false);
  const lowLightWarningRef = useRef(false); // синхронізується з lowLightWarning для використання в onResults (closure)
  const frameCounterRef = useRef(0);
  const latestLandmarksRef = useRef(null);
  const layerCanvasRef = useRef(null);
  const matteCanvasRef = useRef(null);
  const smoothedLandmarksRef = useRef(null);
  const isFirstFrameRef = useRef(true);
  // Реф для зберігання екземплярів FaceMesh та Camera (для коректного cleanup)
  const faceMeshRef = useRef(null);
  const cameraRef = useRef(null);
  // Кешовані канваси для аналізу якості відео (щоб не створювати щокадру)
  const _detectCanvasRef = useRef(null);
  const _detectMaskRef = useRef(null);
  // Кешовані канваси для foundation blur (не створюємо нові щокадру)
  const _fbBlurRef = useRef(null);
  const _fbMatteBlurRef = useRef(null);
  // Кешовані дані computeFaceBounds (одна обчислення на кадр)
  const _cachedBoundsRef = useRef(null);

  // ───── Multi-angle skin scan helpers ─────
  // The widget detects the skin colour + colourimetry and reports it (state
  // snapshot `autoMatch` + `tryon:skintone`). It also previews that colour on
  // the skin layer; the host (aura-atelier) matches the product and can
  // override it via `applyColor`.
  const applyDetectedSkinColor = (detected) => {
    if (!detected) return;
    const hex = typeof detected.hex === 'string' ? normalizeColor(detected.hex) : rgbToHex(detected);
    if (!hex) return;
    const rgb =
      detected.rgb && detected.rgb.r != null
        ? {
            r: Math.round(detected.rgb.r),
            g: Math.round(detected.rgb.g),
            b: Math.round(detected.rgb.b),
          }
        : hexToRgb(hex) ||
          (detected.r != null
            ? { r: Math.round(detected.r), g: Math.round(detected.g), b: Math.round(detected.b) }
            : null);
    if (!rgb) return;

    // Old callers pass only an RGB triple → derive the full colourimetry here.
    const analysis = detected.lab && detected.ita != null ? detected : analyzeSkinLab(rgbToLab(rgb));
    const result = {
      hex,
      r: rgb.r,
      g: rgb.g,
      b: rgb.b,
      ts: Date.now(),
      lab: analysis.lab ?? null,
      chroma: analysis.chroma ?? null,
      hue: analysis.hue ?? null,
      ita: analysis.ita ?? null,
      toneLevel: analysis.toneLevel ?? null,
      toneLabel: analysis.toneLabel ?? null,
      undertone: analysis.undertone ?? null,
      undertoneType: analysis.undertoneType ?? null,
      undertoneLabel: analysis.undertoneLabel ?? null,
      undertoneReason: analysis.undertoneReason ?? null,
      recommendations: analysis.recommendations ?? null,
      lighting: detected.lighting ?? null,
      progress: detected.progress ?? null,
    };

    setFoundationColor(hex);
    setShowFoundation(true);
    setAutoMatchResult(result);
    setShowAutoMatch(true);
    if (autoMatchTimerRef.current) clearTimeout(autoMatchTimerRef.current);
    autoMatchTimerRef.current = setTimeout(() => setShowAutoMatch(false), AUTO_MATCH_NOTIFICATION_MS);
  };

  const ensureScanSession = () => {
    if (!scanSessionRef.current) {
      scanSessionRef.current = createSkinScanSession({
        samplesPerPhase: SCAN_SAMPLES_PER_PHASE,
        // The preview <canvas> is mirrored for comfort with CSS `scaleX(-1)`,
        // but FaceMesh analyses the raw camera frames — the landmarks are NOT
        // mirrored. `isMirrored: true` would flip the yaw sign for mirrored
        // landmark coordinates (yaw > 0 = the user's own left).
        isMirrored: false,
        onUpdate: (snapshot) => scanCallbacksRef.current.onUpdate?.(snapshot),
        onComplete: (result) => scanCallbacksRef.current.onComplete?.(result),
      });
    }
    return scanSessionRef.current;
  };

  const handleScanUpdate = (snapshot) => {
    setScanState(snapshot);
    if (snapshot.error) setToneScanError(snapshot.error);
  };

  const handleScanComplete = (result) => {
    setToneScanning(false);
    setAutoMatching(false);
    if (!result) {
      setToneScanError('Could not read your skin tone. Face the camera in even light and try again.');
      return;
    }
    applyDetectedSkinColor(result);
    setToneGatePending(false);
  };

  // Keep the session callbacks fresh even though the session is created once.
  scanCallbacksRef.current = { onUpdate: handleScanUpdate, onComplete: handleScanComplete };

  const startSkinScan = () => {
    setToneScanError(null);
    setShowAutoMatch(false);
    if (autoMatchTimerRef.current) clearTimeout(autoMatchTimerRef.current);
    setToneScanning(true);
    setAutoMatching(true);
    ensureScanSession().start();
    return true;
  };

  const resetSkinScan = () => {
    if (scanSessionRef.current) scanSessionRef.current.reset();
    else setScanState(IDLE_SCAN_STATE);
    setToneScanning(false);
    setAutoMatching(false);
    setToneScanError(null);
    setShowAutoMatch(false);
  };

  // ── skin-scan-first: кнопка "Start skin tone scan" у гейті ──
  const handleToneScan = () => {
    if (toneScanning) return;
    startSkinScan();
  };


  // ───── Temporal smoothing for landmarks (low-pass filter / EWMA) ─────
  // Застосовує експоненційне ковзне середнє ТІЛЬКИ до лендмарків губ і контуру губ,
  // щоб усунути тремтіння від кадру до кадру: smoothed = prev + alpha * (raw - prev)
  // Інші лендмарки (обличчя, очі, брови, рум'яна тощо) залишаються raw (без згладжування).
  function smoothLandmarks(rawLandmarks) {
    if (isFirstFrameRef.current || !smoothedLandmarksRef.current) {
      // Перший кадр — копіюємо як є
      smoothedLandmarksRef.current = rawLandmarks.map(lm => ({ x: lm.x, y: lm.y, z: lm.z }));
      isFirstFrameRef.current = false;
      return smoothedLandmarksRef.current;
    }

    const prev = smoothedLandmarksRef.current;
    const alpha = LANDMARK_SMOOTHING_ALPHA;
    const oneMinusAlpha = 1 - alpha;

    // Згладжуємо тільки лендмарки губ і контуру губ (LIP_INDICES)
    for (const i of LIP_INDICES) {
      if (i < rawLandmarks.length) {
        prev[i].x = prev[i].x * oneMinusAlpha + rawLandmarks[i].x * alpha;
        prev[i].y = prev[i].y * oneMinusAlpha + rawLandmarks[i].y * alpha;
        if (rawLandmarks[i].z !== undefined) {
          prev[i].z = prev[i].z * oneMinusAlpha + rawLandmarks[i].z * alpha;
        }
      }
    }
    // Для всіх інших лендмарків — копіюємо raw значення (без згладжування)
    for (let i = 0; i < rawLandmarks.length; i++) {
      if (!LIP_INDICES.has(i)) {
        prev[i].x = rawLandmarks[i].x;
        prev[i].y = rawLandmarks[i].y;
        if (rawLandmarks[i].z !== undefined) {
          prev[i].z = rawLandmarks[i].z;
        }
      }
    }
    return prev;
  }

  // ───── Скидання згладжування при виявленні різкого стрибка голови ─────
  function detectAndResetOnJump(rawLandmarks) {
    if (!smoothedLandmarksRef.current || rawLandmarks.length < 2) return false;
    const prev = smoothedLandmarksRef.current;
    // Використовуємо центр носа (landmark 1) як стабільний орієнтир
    const dx = rawLandmarks[1].x - prev[1].x;
    const dy = rawLandmarks[1].y - prev[1].y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    // Якщо стрибок > 12% — це реальний рух, а не шум → скидаємо фільтр
    if (dist > 0.12) {
      isFirstFrameRef.current = true;
      return true;
    }
    return false;
  }

  useEffect(() => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraSupported(false);
      return;
    }
    const faceMesh = getFaceMesh();

    if (!faceMesh) {
      console.error("MediaPipe FaceMesh не завантажився з CDN!");
    }
    faceMeshRef.current = faceMesh;
    faceMesh.setOptions({
      maxNumFaces: 1,
      refineLandmarks: true,
      minDetectionConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });
    faceMesh.onResults(onResults);

    if (videoRef.current) {


      const MediaPipeCamera = window.Camera;

      if (!MediaPipeCamera) {
        console.error("MediaPipe Camera інструменти не завантажилися з CDN!");
      }

      const camera = new MediaPipeCamera(videoRef.current, {
        onFrame: async () => { await faceMesh.send({ image: videoRef.current }); },
        width: 640,
        height: 480,
      });
      cameraRef.current = camera;

      camera.start().catch(() => setCameraSupported(false));

      videoRef.current.addEventListener('loadedmetadata', () => {
        if (canvasRef.current) {
          canvasRef.current.width = videoRef.current.videoWidth;
          canvasRef.current.height = videoRef.current.videoHeight;
        }
      });
    }
    return () => {
      // Зупиняємо камеру та очищаємо ресурси при демонтуванні компонента
      if (cameraRef.current) {
        try {
          cameraRef.current.stop();
        } catch (e) {
          // ігноруємо помилки при зупинці
        }
        cameraRef.current = null;
      }
      faceMeshRef.current = null;
      if (scanSessionRef.current) scanSessionRef.current.reset();
      if (autoMatchTimerRef.current) clearTimeout(autoMatchTimerRef.current);
    };

  }, []);

  useEffect(() => {
    latestMakeupState.current = {
      foundationColor, opacity, matte,
      lipColor, blushColor, lipGlossColor, lipGlossOpacity, lipLinerColor,
      showFoundation, showBlush, showLip, showGloss, showLipLiner,
      skinSmooth, skinSmoothStrength, eyeBrightness,
    };
  }, [
    foundationColor, opacity, matte,
    lipColor, blushColor, lipGlossColor, lipGlossOpacity, lipLinerColor,
    showFoundation, showBlush, showLip, showGloss, showLipLiner,
    skinSmooth, skinSmoothStrength, eyeBrightness,
  ]);

  // ───── Host bridge · feedback ───────────────────────────────────────────
  // Publishes the current selection to the embedding page whenever it changes
  // (user picks a tone, toggles a layer, runs auto-match, moves a slider…):
  //   React prop onStateChange(snapshot) → <virtual-try-on> `tryon:ready` / `tryon:change`
  //   iframe embed                       → parent.postMessage({ type: 'tryon:stateChange', payload })
  const hostState = {
    mode: isSingleProductView ? 'single' : 'full',
    foundationColor, opacity, matte,
    lipColor, blushColor, lipGlossColor, lipGlossOpacity, lipLinerColor,
    showFoundation, showBlush, showLip, showGloss, showLipLiner,
    skinSmooth, skinSmoothStrength, eyeBrightness,
    autoMatchResult,
  };
  const hostStateKey = JSON.stringify(hostState);
  const onStateChangeRef = useRef(onStateChange);
  onStateChangeRef.current = onStateChange;
  const lastPublishedRef = useRef(null);

  // ───── Host bridge · colour API ─────────────────────────────────────────
  // Apply a colour sent from outside to a named widget area:
  //   applyColor('skin', '#d9ae8a')     → foundation
  //   applyColor('lips', '#bd2846')     → lipstick
  //   applyColor('blush', '#f5a29a')    → blush
  //   applyColor('liner', '#a55a50')    → lip liner
  //   applyColor('gloss', '#ffd6e8')    → lip gloss
  // Aliases: foundation/face, lip/lipstick, cheeks, lipliner/lip-liner, lipgloss/lip-gloss.
  // Accepts #rgb, #rrggbb and rgb(r, g, b); returns true when applied.
  const applyHostColor = (target, color) => {
    const layer = resolveColorTarget(target);
    const hex = normalizeColor(color);
    if (!layer || !hex) return false;
    switch (layer) {
      case 'foundation':
        setFoundationColor(hex);
        setShowFoundation(true);
        break;
      case 'lipstick':
        setLipColor(hex);
        setShowLip(true);
        break;
      case 'blush':
        setBlushColor(hex);
        setShowBlush(true);
        break;
      case 'lipliner':
        setLipLinerColor(hex);
        setShowLipLiner(true);
        break;
      case 'lipGloss':
        setLipGlossColor(hex);
        setShowGloss(true);
        break;
      default:
        return false;
    }
    return true;
  };

  // ───── Host bridge · control ────────────────────────────────────────────
  // The host can change the selection with a partial patch, e.g.
  //   el.setState({ foundation: { sku: '212-66160' } })
  //   el.setState({ blush: { visible: false } })
  //   el.setState({ applyColor: { target: 'lips', color: '#bd2846' } })
  const applyHostState = (patch) => {
    if (!patch || typeof patch !== 'object') return;

    if (patch.foundation && typeof patch.foundation === 'object') {
      const f = patch.foundation;
      if (f.sku) {
        const tone = foundationTones.find(t => t.sku === f.sku);
        if (tone) setFoundationColor(tone.hex);
      } else if (typeof f.color === 'string') {
        setFoundationColor(f.color);
      }
      if (typeof f.opacity === 'number') setOpacity(clamp01(f.opacity));
      if (typeof f.matte === 'number') setMatte(clamp01(f.matte));
      if (typeof f.visible === 'boolean') setShowFoundation(f.visible);
    }

    if (patch.blush && typeof patch.blush === 'object') {
      const b = patch.blush;
      if (b.sku) {
        const tone = blushTones.find(t => t.sku === b.sku);
        if (tone) setBlushColor(tone.hex);
      } else if (typeof b.color === 'string') {
        setBlushColor(b.color);
      }
      if (typeof b.visible === 'boolean') setShowBlush(b.visible);
    }

    if (patch.lipstick && typeof patch.lipstick === 'object') {
      const l = patch.lipstick;
      if (l.sku) {
        const tone = lipstickTones.find(t => t.sku === l.sku);
        if (tone) setLipColor(tone.hex);
      } else if (typeof l.color === 'string') {
        setLipColor(l.color);
      }
      if (typeof l.visible === 'boolean') setShowLip(l.visible);
    }

    if (patch.lipliner && typeof patch.lipliner === 'object') {
      const l = patch.lipliner;
      if (l.sku) {
        const tone = liplinerTones.find(t => t.sku === l.sku);
        if (tone) setLipLinerColor(tone.hex);
      } else if (typeof l.color === 'string') {
        setLipLinerColor(l.color);
      }
      if (typeof l.visible === 'boolean') setShowLipLiner(l.visible);
    }

    if (patch.lipGloss && typeof patch.lipGloss === 'object') {
      const g = patch.lipGloss;
      if (typeof g.color === 'string') setLipGlossColor(g.color);
      if (typeof g.opacity === 'number') setLipGlossOpacity(clamp01(g.opacity));
      if (typeof g.visible === 'boolean') setShowGloss(g.visible);
    }

    if (patch.skinSmoothing && typeof patch.skinSmoothing === 'object') {
      const s = patch.skinSmoothing;
      if (typeof s.enabled === 'boolean') setSkinSmooth(s.enabled);
      if (typeof s.strength === 'number') setSkinSmoothStrength(Math.max(0, Math.min(0.7, s.strength)));
    }
    if (typeof patch.eyeBrightness === 'number') setEyeBrightness(Math.max(0, Math.min(0.1, patch.eyeBrightness)));

    // Colour API via setState: { applyColor: { target: 'skin', color: '#d9ae8a' } }
    // or flat { target: 'lips', color: '#bd2846' }.
    const colorPatch =
      patch.applyColor && typeof patch.applyColor === 'object'
        ? patch.applyColor
        : patch.color && typeof patch.color === 'object'
          ? patch.color
          : null;
    if (colorPatch) {
      applyHostColor(
        colorPatch.target ?? colorPatch.type ?? colorPatch.zone,
        colorPatch.color ?? colorPatch.value ?? colorPatch.hex,
      );
    } else if (typeof patch.target === 'string' && typeof patch.color === 'string') {
      applyHostColor(patch.target, patch.color);
    }

    // Host can dismiss the `skin-scan-first` gate (e.g. a product "Try Live on Camera"
    // click passes its product + tone and wants the controls right away).
    if (patch.skipToneScan === true) setToneGatePending(false);

    // Host-triggered multi-angle skin scan (center → left → right):
    //   el.setState({ skinScan: 'start' })  or  { startSkinScan: true }
    //   el.setState({ skinScan: 'reset' })  or  { resetSkinScan: true }
    if (patch.skinScan === 'start' || patch.startSkinScan === true) startSkinScan();
    else if (patch.skinScan === 'reset' || patch.resetSkinScan === true) resetSkinScan();
  };

  // Hand the control API to the <virtual-try-on> wrapper (or the standalone page).
  const hostApiRef = useRef(null);
  hostApiRef.current = {
    getState: () => buildTryOnState(hostState),
    setState: (patch) => applyHostState(patch),
    applyColor: (target, color) => applyHostColor(target, color),
    startSkinScan: () => startSkinScan(),
    resetSkinScan: () => {
      resetSkinScan();
      return true;
    },
  };
  useEffect(() => {
    if (!onApi) return;
    onApi({
      getState: () => hostApiRef.current.getState(),
      setState: (patch) => hostApiRef.current.setState(patch),
      applyColor: (target, color) => hostApiRef.current.applyColor(target, color),
      startSkinScan: () => hostApiRef.current.startSkinScan(),
      resetSkinScan: () => hostApiRef.current.resetSkinScan(),
    });
  }, [onApi]);

  // ───── Host bridge · feedback ───────────────────────────────────────────
  // Declared AFTER the control API effect so `onApi` already handed the
  // `{ getState, setState }` API to the element before the first snapshot fires
  // (`tryon:ready`) — the host can then sync state inside the ready handler.
  // Publishes the current selection to the embedding page whenever it changes
  // (user picks a tone, toggles a layer, runs auto-match, moves a slider…):
  //   React prop onStateChange(snapshot) → <virtual-try-on> `tryon:ready` / `tryon:change`
  //   iframe embed                       → parent.postMessage({ type: 'tryon:stateChange', payload })
  useEffect(() => {
    const snapshot = buildTryOnState(hostState);
    const key = JSON.stringify(snapshot);
    if (key === lastPublishedRef.current) return;
    lastPublishedRef.current = key;
    if (onStateChangeRef.current) {
      try {
        onStateChangeRef.current(snapshot);
      } catch (e) {
        console.error('onStateChange error:', e);
      }
    }
    // iframe embed: mirror the selection to the parent page
    if (typeof window !== 'undefined' && window.parent && window.parent !== window) {
      try {
        window.parent.postMessage({ type: 'tryon:stateChange', payload: snapshot }, '*');
      } catch (e) {
        /* ignore */
      }
    }
  }, [hostStateKey]);

  // iframe embeds: accept { type: 'configure' | 'setState' | 'applyColor', payload } from the parent page.
  useEffect(() => {
    if (typeof window === 'undefined' || window.parent === window) return;
    const handleMessage = (event) => {
      if (event.source !== window.parent) return;
      const data = event.data;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'configure') applyHostState(patchFromConfigure(data.payload));
      else if (data.type === 'setState') applyHostState(data.payload);
      else if (data.type === 'applyColor') {
        const p = data.payload && typeof data.payload === 'object' ? data.payload : {};
        applyHostColor(
          p.target ?? p.type ?? p.zone,
          p.color ?? p.value ?? p.hex,
        );
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Єдина функція аналізу якості відео — об'єднує перевірку тіней та шуму
   * в один прохід по пікселях, з використанням кешованих канвасів.
   * Повертає true якщо затемно або занадто зернисто (високе ISO).
   */
  function detectVideoQuality(videoEl, landmarks, w, h) {
    const sw = Math.round(w / 4);
    const sh = Math.round(h / 4);

    // ── Frame canvas (кешований) ──
    if (!_detectCanvasRef.current || _detectCanvasRef.current.width !== sw || _detectCanvasRef.current.height !== sh) {
      const c = document.createElement('canvas');
      c.width = sw; c.height = sh;
      _detectCanvasRef.current = c;
    }
    const frameCtx = _detectCanvasRef.current.getContext('2d');
    frameCtx.drawImage(videoEl, 0, 0, sw, sh);

    // ── Mask canvas (кешований) ──
    if (!_detectMaskRef.current || _detectMaskRef.current.width !== sw || _detectMaskRef.current.height !== sh) {
      const c = document.createElement('canvas');
      c.width = sw; c.height = sh;
      _detectMaskRef.current = c;
    }
    const maskCtx = _detectMaskRef.current.getContext('2d');
    maskCtx.fillStyle = '#000000';
    maskCtx.fillRect(0, 0, sw, sh);
    maskCtx.fillStyle = '#ffffff';
    fillPathDirect(maskCtx, landmarks, FACE_OVAL, sw, sh);

    // Додаємо лоб до маски
    const { eyebrowTopY, minX, maxX } = computeFaceBounds(landmarks);
    const topCenter = landmarks[10];
    if (topCenter && minX < 1 && maxX > 0 && eyebrowTopY < 1) {
      const faceWidth = maxX - minX;
      const extendRatio = 0.18;
      const leftX = Math.max(0, (minX - faceWidth * extendRatio)) * sh;
      const rightX = Math.min(1, (maxX + faceWidth * extendRatio)) * sh;
      const bottomY = Math.max(0, eyebrowTopY * sh - FOREHEAD_EXTEND_EYEBROW_OFFSET * sh);
      const topY = Math.max(0, topCenter.y * sh - sh * 0.06);
      maskCtx.fillStyle = '#ffffff';
      maskCtx.beginPath();
      maskCtx.moveTo(leftX, bottomY);
      maskCtx.lineTo(leftX, topY);
      maskCtx.lineTo(rightX, topY);
      maskCtx.lineTo(rightX, bottomY);
      maskCtx.closePath();
      maskCtx.fill();
    }

    const frameData = frameCtx.getImageData(0, 0, sw, sh).data;
    const maskData = maskCtx.getImageData(0, 0, sw, sh).data;
    const n = sw * sh;

    // ════════════════════════════════════════════
    // ЄДИНИЙ ПРОХІД — одночасно шум + тіні
    // ════════════════════════════════════════════
    let darkPixels = 0, totalPixels = 0;
    let totalGradient = 0, sampleCount = 0;
    const blockSize = 4;
    const SW = sw; // локальна копія для швидкості

    for (let i = 0; i < n; i++) {
      const idx = i * 4;
      if (maskData[idx + 3] <= 128) continue;
      totalPixels++;

      // Luminance для тіней
      const r = frameData[idx];
      const g = frameData[idx + 1];
      const b = frameData[idx + 2];
      const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
      if (luminance < LUMINANCE_THRESHOLD) darkPixels++;

      // Gradient для шуму (кожен blockSize-ий піксель)
      if (sampleCount === 0 || (i % (blockSize * SW)) < blockSize) {
        // Вважаємо один піксель з кожного блоку для градієнта
        const y = Math.floor(i / SW);
        const x = i % SW;
        if (y > 0 && y < sh - 1 && x > 0 && x < sw - 1) {
          let localDiff = 0;
          let localCount = 0;
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              if (dy === 0 && dx === 0) continue;
              const ni = ((y + dy) * SW + (x + dx)) * 4;
              if (maskData[ni + 3] <= 128) continue;
              const nr = frameData[ni];
              const ng = frameData[ni + 1];
              const nb = frameData[ni + 2];
              const lumN = 0.299 * nr + 0.587 * ng + 0.114 * nb;
              localDiff += Math.abs(luminance - lumN);
              localCount++;
            }
          }
          if (localCount > 0) {
            totalGradient += localDiff / localCount;
            sampleCount++;
          }
        }
      }
    }

    // Тіні
    const hasDarkness = totalPixels > 0 && (darkPixels / totalPixels) > DARK_RATIO_THRESHOLD;
    // Шум
    const hasNoise = sampleCount >= 10 && (totalGradient / sampleCount) > NOISE_GRADIENT_THRESHOLD;

    return hasDarkness || hasNoise;
  }

  function onResults(results) {
    const state = latestMakeupState.current;
    const canvasCtx = canvasRef.current.getContext('2d');
    const width = canvasRef.current.width;
    const height = canvasRef.current.height;
    canvasCtx.save();
    canvasCtx.clearRect(0, 0, width, height);
    canvasCtx.drawImage(videoRef.current, 0, 0, width, height);

    if (results.multiFaceLandmarks && results.multiFaceLandmarks.length > 0) {
      const rawLandmarks = results.multiFaceLandmarks[0];
      // ── Завжди оновлюємо лендмарки (для detectVideoQuality) ──
      detectAndResetOnJump(rawLandmarks);
      const smoothed = smoothLandmarks(rawLandmarks);
      latestLandmarksRef.current = smoothed;

      // ── Multi-angle skin scan: feed raw landmarks; pixels are read lazily
      //    inside the session only on frames that pass pose checks ──
      const scanSession = scanSessionRef.current;
      if (scanSession && scanSession.isActive()) {
        try {
          scanSession.tryFrame({
            landmarks: rawLandmarks,
            width,
            height,
            now: performance.now(),
            readPixels: () => readVideoPixels(videoRef.current, width, height),
          });
        } catch (error) {
          console.warn('Skin scan frame error:', error);
        }
      }

      // ── Малюємо макіяж тільки якщо достатньо світла ──
      if (!lowLightWarningRef.current) {
        drawMakeup(canvasCtx, smoothed, state, width, height);
      }
    } else {
      // ── Обличчя пропало з кадру — скидаємо лендмарки та згладжування,
      // щоб не малювати старий макіяж на чистому відео ──
      latestLandmarksRef.current = null;
      smoothedLandmarksRef.current = null;
      isFirstFrameRef.current = true;
      const scanSession = scanSessionRef.current;
      if (scanSession && scanSession.isActive()) scanSession.noteNoFace();
    }

    // ── Перевіряємо якість кожні 15 кадрів ──
    frameCounterRef.current++;
    if (frameCounterRef.current % 15 === 0 && latestLandmarksRef.current && videoRef.current) {
      const isBadQuality = detectVideoQuality(videoRef.current, latestLandmarksRef.current, width, height);
      lowLightWarningRef.current = isBadQuality;
      setLowLightWarning(isBadQuality);
    } else if (frameCounterRef.current % 15 === 0 && videoRef.current && !latestLandmarksRef.current) {
      // Обличчя немає — скидаємо попередження (не може бути поганого світла без обличчя)
      lowLightWarningRef.current = false;
      setLowLightWarning(false);
    }

    // ── Skin smoothing тільки при хорошому освітленні та якщо є обличчя ──
    const lm = latestLandmarksRef.current;
    if (state.skinSmooth && lm && state.skinSmoothStrength > 0 && !lowLightWarningRef.current) {
      applySkinSmoothing(canvasCtx, lm, width, height, state.skinSmoothStrength);
    }
    canvasCtx.restore();
  }

  function drawMakeup(ctx, landmarks, state, fw, fh) {
    const {
      foundationColor, opacity, matte, showFoundation,
      lipColor, showLip,
      blushColor, showBlush,
      lipGlossColor, lipGlossOpacity, showGloss,
      lipLinerColor, showLipLiner,
      eyeBrightness,
    } = state;
    const rgbFoundation = hexToRgb(foundationColor);
    if (!rgbFoundation && showFoundation) return;
    const rgbLip = showLip ? hexToRgb(lipColor) : null;
    const rgbBlush = showBlush ? hexToRgb(blushColor) : null;
    const rgbGloss = showGloss ? hexToRgb(lipGlossColor) : null;
    const rgbLipLiner = showLipLiner ? hexToRgb(lipLinerColor) : null;
    const alphaFoundation = Math.max(0, Math.min(1, opacity));
    const alphaMatte = Math.max(0, Math.min(1, matte));

    // ============================================================
    // FOUNDATION LAYER
    // ============================================================
    if (showFoundation && rgbFoundation) {
      const { ovalMinY, ovalMaxY, eyebrowTopY, minX, maxX } = computeFaceBounds(landmarks);
      const topCenter = landmarks[10];

      // 1. Draw foundation on layerCanvas
      const layerCtx = ensureLayerCanvas(layerCanvasRef, fw, fh);
      layerCtx.clearRect(0, 0, fw, fh);
      layerCtx.filter = 'none';

      const solidAlpha = Math.min(1, alphaFoundation * 0.65);
      if (ovalMinY < 1 && ovalMaxY > 0) {
        const grad = layerCtx.createLinearGradient(0, ovalMinY * fh, 0, ovalMaxY * fh);
        grad.addColorStop(0, `rgba(${rgbFoundation.r},${rgbFoundation.g},${rgbFoundation.b},${solidAlpha * 0.1})`);
        grad.addColorStop(0.1, `rgba(${rgbFoundation.r},${rgbFoundation.g},${rgbFoundation.b},${solidAlpha * 0.8})`);
        grad.addColorStop(1, `rgba(${rgbFoundation.r},${rgbFoundation.g},${rgbFoundation.b},${solidAlpha})`);
        layerCtx.fillStyle = grad;
      } else {
        layerCtx.fillStyle = `rgba(${rgbFoundation.r},${rgbFoundation.g},${rgbFoundation.b},${solidAlpha})`;
      }
      fillPath(layerCtx, landmarks, FACE_OVAL, fw, fh);
      layerCtx.fill();

      // Розширення маски на чоло: прямокутник, повернутий разом з головою.
      // Ширина — по краях брів (landmarks 46, 276).
      // Нижня межа — нижній край брів + 2% відступ.
      // Верхня межа — на 35% висоти обличчя вище нижньої межі.
      // Кут нахилу — заперечений для дзеркального відео (selfie).
      if (eyebrowTopY < 1) {
        const leftBrowEdge = landmarks[46];
        const rightBrowEdge = landmarks[276];
        const leftEyeCorner = landmarks[33];
        const rightEyeCorner = landmarks[263];

        if (leftBrowEdge && rightBrowEdge && leftEyeCorner && rightEyeCorner) {
          const faceHeight = ovalMaxY - ovalMinY;
          const leftX = leftBrowEdge.x * fw - 10;
          const rightX = rightBrowEdge.x * fw + 10;
          // Нижня межа прив'язана до рівня очей (не брів!) — стабільно
          const eyeMidY = (leftEyeCorner.y + rightEyeCorner.y) / 2;
          const startY = Math.min(fh, (eyeMidY - 0.04) * fh);
          const hairlineY = Math.max(0, startY - faceHeight * fh * 0.35);

          // Кут нахилу голови за зовнішніми куточками очей
          let headAngle = 0;
          if (leftEyeCorner && rightEyeCorner) {
            headAngle = Math.atan2(
              rightEyeCorner.y - leftEyeCorner.y,
              rightEyeCorner.x - leftEyeCorner.x
            );
          }

          const centerX = (leftX + rightX) / 2;
          const centerY = (startY + hairlineY) / 2;
          const rectWidth = rightX - leftX;
          const rectHeight = startY - hairlineY;

          // Градієнт у локальній системі (від низу до верху)
          const grad = layerCtx.createLinearGradient(0, rectHeight / 2, 0, -rectHeight / 2);
          grad.addColorStop(0, `rgba(${rgbFoundation.r},${rgbFoundation.g},${rgbFoundation.b},${solidAlpha * 0.3})`);
          grad.addColorStop(0.1, `rgba(${rgbFoundation.r},${rgbFoundation.g},${rgbFoundation.b},${solidAlpha * 0.8})`);
          grad.addColorStop(0.2, `rgba(${rgbFoundation.r},${rgbFoundation.g},${rgbFoundation.b},${solidAlpha})`);
          grad.addColorStop(1, `rgba(${rgbFoundation.r},${rgbFoundation.g},${rgbFoundation.b},${solidAlpha})`);

          layerCtx.save();
          layerCtx.translate(centerX, centerY);
          layerCtx.rotate(headAngle);
          layerCtx.fillStyle = grad;
          const borderRadius = rectWidth * 0.35;
          layerCtx.roundRect(
            -rectWidth / 2,
            -rectHeight / 2,
            rectWidth,
            rectHeight,
            [borderRadius, borderRadius, 0, 0]
          );
          layerCtx.fill();
          layerCtx.restore();
        }
      }

      // 2. Вирізаємо очі та рот — до блюру
      punchOutEyesMouth(layerCtx, landmarks, fw, fh);

      // 3. Blur via cached temp canvas (clear first — blur filter creates semi-transparent edges)
      if (!_fbBlurRef.current || _fbBlurRef.current.width !== fw || _fbBlurRef.current.height !== fh) {
        const c = document.createElement('canvas');
        c.width = fw; c.height = fh;
        _fbBlurRef.current = c;
      }
      const blurCtx = _fbBlurRef.current.getContext('2d');
      blurCtx.clearRect(0, 0, fw, fh);
      blurCtx.filter = 'blur(6px)';
      blurCtx.drawImage(layerCanvasRef.current, 0, 0);
      blurCtx.filter = 'none';
      layerCtx.clearRect(0, 0, fw, fh);
      layerCtx.drawImage(_fbBlurRef.current, 0, 0);

      // 4. Вирізаємо повторно — після блюру
      punchOutEyesMouth(layerCtx, landmarks, fw, fh);

      // 5. Composite to main canvas — single source-over pass
      ctx.save();
      ctx.globalCompositeOperation = 'source-over';
      ctx.drawImage(layerCanvasRef.current, 0, 0);
      ctx.restore();

      // ── Matte
      if (alphaMatte > 0) {
        const matteCtx = ensureLayerCanvas(matteCanvasRef, fw, fh);
        matteCtx.clearRect(0, 0, fw, fh);
        matteCtx.fillStyle = `rgba(${rgbFoundation.r},${rgbFoundation.g},${rgbFoundation.b},${alphaMatte * alphaFoundation * 0.5})`;
        fillPath(matteCtx, landmarks, FACE_OVAL, fw, fh);
        matteCtx.fill();
        punchOutEyesMouth(matteCtx, landmarks, fw, fh);

        if (!_fbMatteBlurRef.current || _fbMatteBlurRef.current.width !== fw || _fbMatteBlurRef.current.height !== fh) {
          const c = document.createElement('canvas');
          c.width = fw; c.height = fh;
          _fbMatteBlurRef.current = c;
        }
        const mBlurCtx = _fbMatteBlurRef.current.getContext('2d');
        mBlurCtx.clearRect(0, 0, fw, fh);
        mBlurCtx.filter = 'blur(4px)';
        mBlurCtx.drawImage(matteCanvasRef.current, 0, 0);
        mBlurCtx.filter = 'none';
        matteCtx.clearRect(0, 0, fw, fh);
        matteCtx.drawImage(_fbMatteBlurRef.current, 0, 0);
        punchOutEyesMouth(matteCtx, landmarks, fw, fh);

        ctx.save();
        ctx.globalCompositeOperation = 'multiply';
        ctx.drawImage(matteCanvasRef.current, 0, 0);
        ctx.restore();
      }
    }


    // ============================================================
    // LIP COLOR
    // ============================================================
    if (showLip && rgbLip) {
      ctx.save();
      fillPath(ctx, landmarks, LIPS_LOWER, fw, fh);
      ctx.clip('evenodd');
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = `rgba(${rgbLip.r},${rgbLip.g},${rgbLip.b},0.7)`;
      ctx.fillRect(0, 0, fw, fh);
      ctx.restore();
      ctx.save();
      fillPath(ctx, landmarks, LIPS_UPPER, fw, fh);
      ctx.clip('evenodd');
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = `rgba(${rgbLip.r},${rgbLip.g},${rgbLip.b},0.7)`;
      ctx.fillRect(0, 0, fw, fh);
      ctx.restore();
    }


    // ============================================================
    // LIP LINER — градієнтна смуга назовні від контуру губ
    // ============================================================
    if (showLipLiner && rgbLipLiner) {
      ctx.save();

      const linerBandWidth = Math.max(5, fw * 0.013);
      const softAlpha = 0.55;

      // ⬇️ ДОДАЄМО multiply — тепер олівець буде наноситися пігментно
      ctx.globalCompositeOperation = 'multiply';

      // ── Upper lip ──
      const upperPts = LIPS_UPPER_BORDER_OUTER;
      let upperBottomY = 0;
      let upperTopY = 1;
      for (const idx of upperPts) {
        const pt = landmarks[idx];
        if (pt) {
          if (pt.y > upperBottomY) upperBottomY = pt.y;
          if (pt.y < upperTopY) upperTopY = pt.y;
        }
      }

      ctx.beginPath();
      for (let i = 0; i < upperPts.length; i++) {
        const pt = landmarks[upperPts[i]];
        if (!pt) continue;
        if (i === 0) ctx.moveTo(pt.x * fw, pt.y * fh);
        else ctx.lineTo(pt.x * fw, pt.y * fh);
      }
      for (let i = upperPts.length - 1; i >= 0; i--) {
        const pt = landmarks[upperPts[i]];
        if (!pt) continue;
        ctx.lineTo(pt.x * fw, (pt.y * fh) - linerBandWidth);
      }
      ctx.closePath();

      const upperGrad = ctx.createLinearGradient(0, upperBottomY * fh, 0, (upperTopY * fh) - linerBandWidth);
      upperGrad.addColorStop(0, `rgba(${rgbLipLiner.r},${rgbLipLiner.g},${rgbLipLiner.b},0)`);
      upperGrad.addColorStop(0.25, `rgba(${rgbLipLiner.r},${rgbLipLiner.g},${rgbLipLiner.b},${softAlpha * 0.15})`);
      upperGrad.addColorStop(0.6, `rgba(${rgbLipLiner.r},${rgbLipLiner.g},${rgbLipLiner.b},${softAlpha * 0.5})`);
      upperGrad.addColorStop(1, `rgba(${rgbLipLiner.r},${rgbLipLiner.g},${rgbLipLiner.b},${softAlpha})`);
      ctx.fillStyle = upperGrad;
      ctx.fill();

      // ── Lower lip ──
      const lowerPts = LIPS_LOWER_BORDER_OUTER;
      let lowerTopY = 1;
      let lowerBottomY = 0;
      for (const idx of lowerPts) {
        const pt = landmarks[idx];
        if (pt) {
          if (pt.y < lowerTopY) lowerTopY = pt.y;
          if (pt.y > lowerBottomY) lowerBottomY = pt.y;
        }
      }

      ctx.beginPath();
      for (let i = 0; i < lowerPts.length; i++) {
        const pt = landmarks[lowerPts[i]];
        if (!pt) continue;
        if (i === 0) ctx.moveTo(pt.x * fw, pt.y * fh);
        else ctx.lineTo(pt.x * fw, pt.y * fh);
      }
      for (let i = lowerPts.length - 1; i >= 0; i--) {
        const pt = landmarks[lowerPts[i]];
        if (!pt) continue;
        ctx.lineTo(pt.x * fw, (pt.y * fh) + linerBandWidth);
      }
      ctx.closePath();

      const lowerGrad = ctx.createLinearGradient(0, lowerTopY * fh, 0, (lowerBottomY * fh) + linerBandWidth);
      lowerGrad.addColorStop(0, `rgba(${rgbLipLiner.r},${rgbLipLiner.g},${rgbLipLiner.b},0)`);
      lowerGrad.addColorStop(0.25, `rgba(${rgbLipLiner.r},${rgbLipLiner.g},${rgbLipLiner.b},${softAlpha * 0.15})`);
      lowerGrad.addColorStop(0.6, `rgba(${rgbLipLiner.r},${rgbLipLiner.g},${rgbLipLiner.b},${softAlpha * 0.5})`);
      lowerGrad.addColorStop(1, `rgba(${rgbLipLiner.r},${rgbLipLiner.g},${rgbLipLiner.b},${softAlpha})`);
      ctx.fillStyle = lowerGrad;
      ctx.fill();

      // ── Контурний штрих ──
      ctx.strokeStyle = `rgba(${rgbLipLiner.r},${rgbLipLiner.g},${rgbLipLiner.b},0.35)`;
      ctx.lineWidth = Math.max(1.5, fw * 0.003);
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      strokePath(ctx, landmarks, LIPS_UPPER_BORDER_OUTER, fw, fh);
      ctx.stroke();
      strokePath(ctx, landmarks, LIPS_LOWER_BORDER_OUTER, fw, fh);
      ctx.stroke();

      ctx.restore(); // multiply зніметься разом із save/restore
    }

    // ============================================================
    // BLUSH
    // ============================================================
    if (showBlush && rgbBlush) {
      ctx.save();
      ctx.globalCompositeOperation = 'overlay';
      ctx.fillStyle = `rgba(${rgbBlush.r},${rgbBlush.g},${rgbBlush.b},0.4)`;
      fillPath(ctx, landmarks, BLUSH_LEFT, fw, fh);
      ctx.filter = 'blur(10px)';
      ctx.fill();
      fillPath(ctx, landmarks, BLUSH_RIGHT, fw, fh);
      ctx.filter = 'blur(10px)';
      ctx.fill();
      ctx.filter = 'none';
      ctx.restore();
    }

    // ============================================================
    // LIP GLOSS
    // ============================================================
    if (showGloss && rgbGloss) {
      const alphaGloss = Math.max(0, Math.min(1, lipGlossOpacity));
      if (alphaGloss > 0) {
        const lipLeft = landmarks[61];
        const lipRight = landmarks[291];
        let motionPhase = 0;
        if (lipLeft && lipRight) {
          const dx = lipRight.x - lipLeft.x;
          const dy = lipRight.y - lipLeft.y;
          motionPhase = (Math.atan2(dy, dx) + Math.PI) / (Math.PI * 2);
        }
        const specStrength = alphaGloss * 0.7;
        const drawSpecular = (cx, cy, radius, strength) => {
          const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
          grad.addColorStop(0, `rgba(255,255,255,${strength})`);
          grad.addColorStop(0.1, `rgba(255,255,255,${strength * 0.7})`);
          grad.addColorStop(0.3, `rgba(255,255,255,${strength * 0.3})`);
          grad.addColorStop(0.6, `rgba(255,255,255,${strength * 0.08})`);
          grad.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.globalCompositeOperation = 'screen';
          ctx.fillStyle = grad;
          ctx.fillRect(0, 0, fw, fh);
        };
        ctx.save();
        fillPath(ctx, landmarks, LIPS_LOWER, fw, fh);
        ctx.clip('evenodd');
        const lipCenter = landmarks[14];
        if (lipCenter) {
          drawSpecular(lipCenter.x * fw + (0.5 - motionPhase) * fw * 0.08,
            Math.max(0, lipCenter.y * fh + (-fw * 0.025 + Math.abs(0.5 - motionPhase) * fw * 0.015)),
            fw * 0.06, specStrength);
        }
        const lipSide = landmarks[17], lipSide2 = landmarks[16];
        if (lipSide) drawSpecular(lipSide.x * fw + (0.5 - motionPhase) * fw * 0.04,
          Math.max(0, lipSide.y * fh - fw * 0.015), fw * 0.04, specStrength * 0.5);
        if (lipSide2) drawSpecular(lipSide2.x * fw - (0.5 - motionPhase) * fw * 0.04,
          Math.max(0, lipSide2.y * fh - fw * 0.01), fw * 0.035, specStrength * 0.35);
        ctx.restore();
        ctx.save();
        fillPath(ctx, landmarks, LIPS_UPPER, fw, fh);
        ctx.clip('evenodd');
        const upperLipCenter = landmarks[0];
        if (upperLipCenter) drawSpecular(upperLipCenter.x * fw + (0.5 - motionPhase) * fw * 0.03,
          Math.max(0, upperLipCenter.y * fh - fw * 0.02), fw * 0.03, specStrength * 0.35);
        ctx.restore();
      }
    }

    // ============================================================
    // EYE BRIGHTNESS (білок очей — легке сяйво)
    // ============================================================
    if (eyeBrightness > 0) {
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      ctx.fillStyle = `rgba(255,255,255,${Math.min(1, eyeBrightness)})`;
      ctx.filter = 'blur(3px)';
      fillPath(ctx, landmarks, LEFT_EYE, fw, fh);
      ctx.fill();
      fillPath(ctx, landmarks, RIGHT_EYE, fw, fh);
      ctx.fill();
      ctx.filter = 'none';
      ctx.restore();
    }
  }

  /**
   * ── Take screenshot with Polaroid frame and share natively ──
   * 1. Captures the current canvas (with makeup applied)
   * 2. Draws it on a new canvas with a Polaroid-style white frame + shadow
   * 3. Uses the Web Share API (navigator.share) to share the image natively
   * 4. Falls back to downloading if share is not available
   */
  const takeScreenshotAndShare = async () => {
    const srcCanvas = canvasRef.current;
    if (!srcCanvas) return;

    const w = srcCanvas.width;
    const h = srcCanvas.height;

    // Padding: 24px on each side, extra 40px at bottom for Polaroid look
    const padX = 24;
    const padY = 24;
    const bottomPad = 40;

    const frameW = w + padX * 2;
    const frameH = h + padY * 2 + bottomPad;

    const frameCanvas = document.createElement('canvas');
    frameCanvas.width = frameW;
    frameCanvas.height = frameH;
    const ctx = frameCanvas.getContext('2d');

    // 1. White Polaroid background with rounded corners
    const radius = 6;
    ctx.beginPath();
    ctx.moveTo(radius, 0);
    ctx.lineTo(frameW - radius, 0);
    ctx.quadraticCurveTo(frameW, 0, frameW, radius);
    ctx.lineTo(frameW, frameH - radius);
    ctx.quadraticCurveTo(frameW, frameH, frameW - radius, frameH);
    ctx.lineTo(radius, frameH);
    ctx.quadraticCurveTo(0, frameH, 0, frameH - radius);
    ctx.lineTo(0, radius);
    ctx.quadraticCurveTo(0, 0, radius, 0);
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.fill();

    // 2. Draw the original canvas content in the center
    ctx.drawImage(srcCanvas, padX, padY, w, h);

    // 3. Subtle shadow at the bottom of the image area (Polaroid-style)
    ctx.fillStyle = 'rgba(0, 0, 0, 0.03)';
    ctx.fillRect(padX, padY + h - 4, w, 4);

    // 4. Drop shadow on the whole card
    ctx.shadowColor = 'rgba(0, 0, 0, 0.25)';
    ctx.shadowBlur = 16;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 4;
    ctx.strokeStyle = 'transparent';
    ctx.lineWidth = 0;
    ctx.beginPath();
    ctx.moveTo(radius, 0);
    ctx.lineTo(frameW - radius, 0);
    ctx.quadraticCurveTo(frameW, 0, frameW, radius);
    ctx.lineTo(frameW, frameH - radius);
    ctx.quadraticCurveTo(frameW, frameH, frameW - radius, frameH);
    ctx.lineTo(radius, frameH);
    ctx.quadraticCurveTo(0, frameH, 0, frameH - radius);
    ctx.lineTo(0, radius);
    ctx.quadraticCurveTo(0, 0, radius, 0);
    ctx.closePath();
    ctx.stroke();

    // Convert to blob and share
    try {
      const blob = await new Promise(resolve => frameCanvas.toBlob(resolve, 'image/png'));
      if (!blob) {
        // Fallback: download directly
        const link = document.createElement('a');
        link.download = 'virtual-try-on.png';
        link.href = frameCanvas.toDataURL('image/png');
        link.click();
        return;
      }

      const file = new File([blob], 'virtual-try-on.png', { type: 'image/png' });

      // Try native Web Share API (works on mobile — opens system share sheet)
      if (navigator.share && navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({
          title: 'My Virtual Makeup Try-On',
          text: 'Check out my virtual makeup look! ✨',
          files: [file],
        });
      } else if (navigator.share) {
        // Fallback for browsers that support share but not files
        await navigator.share({
          title: 'My Virtual Makeup Try-On',
          text: 'Check out my virtual makeup look! ✨',
        });
      } else {
        // Final fallback: download the image
        const link = document.createElement('a');
        link.download = 'virtual-try-on.png';
        link.href = frameCanvas.toDataURL('image/png');
        link.click();
      }
    } catch (err) {
      // If user cancels the share dialog, do nothing
      if (err.name !== 'AbortError') {
        console.error('Share failed:', err);
        // Fallback to download
        const link = document.createElement('a');
        link.download = 'virtual-try-on.png';
        link.href = frameCanvas.toDataURL('image/png');
        link.click();
      }
    }
  };

  const takeScreenshot = () => {
    const link = document.createElement('a');
    link.download = 'virtual-try-on.png';
    link.href = canvasRef.current.toDataURL('image/png');
    link.click();
  };

  // ── Initialize isMobile from the host element's class ──
  // The .vto-mobile class is already applied by the Web Component's
  // connectedCallback() before React mounts, so we read it synchronously.
  // In standalone dev mode (no <virtual-try-on> element), fall back to
  // window.innerWidth for backward compatibility.
  const getInitialMobile = () => {
    try {
      const host = document.querySelector('virtual-try-on');
      if (host) return host.classList.contains('vto-mobile');
      // Dev mode fallback
      return window.innerWidth < 1024;
    } catch {
      return window.innerWidth < 1024;
    }
  };

  const [isMobile, setIsMobile] = useState(getInitialMobile);
  const [activeColorPicker, setActiveColorPicker] = useState(null);
  const [showDesktopSettings, setShowDesktopSettings] = useState(false);

  // ── Observe .vto-mobile class changes on the host <virtual-try-on> element ──
  // This replaces window.innerWidth-based detection with container-based
  // responsive layout (the class is managed by ResizeObserver in the Web Component).
  // In standalone dev mode, falls back to window resize detection.
  useEffect(() => {
    const host = document.querySelector('virtual-try-on');

    if (host) {
      // Plugin mode: observe class changes on the custom element
      const update = () => setIsMobile(host.classList.contains('vto-mobile'));
      update();

      const observer = new MutationObserver(update);
      observer.observe(host, { attributes: true, attributeFilter: ['class'] });
      return () => observer.disconnect();
    } else {
      // Dev mode fallback: use window resize
      const handleResize = () => setIsMobile(window.innerWidth < 1024);
      handleResize();
      window.addEventListener('resize', handleResize);
      return () => window.removeEventListener('resize', handleResize);
    }
  }, []);

  // ───── Блок "немає камери" ─────
  if (!cameraSupported) {
    return (
      <div className="app-wrapper flex flex-col items-center justify-center min-h-screen bg-gray-900 text-white p-4">
        <div className="max-w-xl w-full bg-red-700/90 border border-red-500 p-6 rounded-lg shadow-xl">
          <h2 className="text-2xl font-bold text-white mb-3">Camera unavailable</h2>
          <p className="text-gray-200 mb-2">Your browser does not currently expose <code className="font-mono text-sm text-white">navigator.mediaDevices.getUserMedia</code>, or camera access is blocked.</p>
          <p className="text-gray-200 mb-2">For phone access, open the app using HTTPS on your local network and use a modern browser that supports camera permissions.</p>
          <p className="text-gray-200">Try connecting with <strong>https://{'<your-local-ip>'}:5173</strong> and accept the certificate prompt if required.</p>
        </div>
      </div>
    );
  }

  const controlsContent = (
    <>
      <h3 className="text-2xl font-bold text-center text-pink-300">Virtual Makeover</h3>
      <div className="control-group grid grid-cols-2 gap-2">
        <label className="flex items-center text-sm font-medium text-gray-300 gap-2">
          <input type="checkbox" checked={showFoundation} onChange={(e) => setShowFoundation(e.target.checked)} className="accent-pink-500" /> Foundation
        </label>
        <label className="flex items-center text-sm font-medium text-gray-300 gap-2">
          <input type="checkbox" checked={showBlush} onChange={(e) => setShowBlush(e.target.checked)} className="accent-pink-500" /> Blush
        </label>
        <label className="flex items-center text-sm font-medium text-gray-300 gap-2">
          <input type="checkbox" checked={showLip} onChange={(e) => setShowLip(e.target.checked)} className="accent-pink-500" /> Lipstick
        </label>
        <label className="flex items-center text-sm font-medium text-gray-300 gap-2">
          <input type="checkbox" checked={showLipLiner} onChange={(e) => setShowLipLiner(e.target.checked)} className="accent-pink-500" /> Lip Liner
        </label>
        <label className="flex items-center text-sm font-medium text-gray-300 gap-2">
          <input type="checkbox" checked={showGloss} onChange={(e) => setShowGloss(e.target.checked)} className="accent-pink-500" /> Gloss
        </label>
      </div>
      <div className="control-group">
        <label className="block text-sm font-medium text-gray-300 mb-2">Foundation Shade</label>
        <div className="grid grid-cols-3 gap-2 mb-3">
          {['#f3cfb3', '#e4b38d', '#d3a17e', '#c68e65', '#8d5524', '#5c381a'].map(color => (
            <button key={color} className={`shade-btn w-full h-10 rounded-md border-2 ${foundationColor === color ? 'border-pink-400' : 'border-gray-600'} hover:border-pink-400 transition-all duration-200`} style={{ backgroundColor: color }} onClick={() => setFoundationColor(color)} />
          ))}
        </div>
        <input type="color" value={foundationColor} onChange={(e) => setFoundationColor(e.target.value)} className="w-full h-10 p-1 rounded-md cursor-pointer border border-gray-600 bg-gray-800" title="Custom Foundation Color" />
      </div>
      <div className="control-group">
        <label className="block text-sm font-medium text-gray-300 mb-2">Coverage: {Math.round(opacity * 100)}%</label>
        <input type="range" min="0" max="1" step="0.01" value={opacity} onChange={(e) => setOpacity(parseFloat(e.target.value))} className="w-full h-2 bg-gray-600 rounded-lg appearance-none cursor-pointer range-lg" />
      </div>
      <div className="control-group">
        <label className="block text-sm font-medium text-gray-300 mb-2">Matte Finish: {Math.round(matte * 100)}%</label>
        <input type="range" min="0" max="1" step="0.01" value={matte} onChange={(e) => setMatte(parseFloat(e.target.value))} className="w-full h-2 bg-gray-600 rounded-lg appearance-none cursor-pointer range-lg" />
      </div>
      <div className="control-group">
        <label className="flex items-center text-sm font-medium text-gray-300 mb-2"><input type="checkbox" checked={skinSmooth} onChange={(e) => setSkinSmooth(e.target.checked)} className="mr-2" /> Skin Smoothing</label>
      </div>
      <div className="control-group">
        <label className="block text-sm font-medium text-gray-300 mb-2">Smoothing Strength: {Math.round(skinSmoothStrength * 100)}%</label>
        <input type="range" min="0" max="1" step="0.01" value={skinSmoothStrength} onChange={(e) => setSkinSmoothStrength(parseFloat(e.target.value))} className="w-full h-2 bg-gray-600 rounded-lg appearance-none cursor-pointer range-lg" />
        <p className="text-xs text-gray-400 mt-1">0% = off | 100% = maximum airbrush effect</p>
      </div>
      <div className="control-group">
        <label className="block text-sm font-medium text-gray-300 mb-2">Eye Brightness: {Math.round(eyeBrightness * 100)}%</label>
        <input type="range" min="0" max="1" step="0.01" value={eyeBrightness} onChange={(e) => setEyeBrightness(parseFloat(e.target.value))} className="w-full h-2 bg-gray-600 rounded-lg appearance-none cursor-pointer range-lg" />
        <p className="text-xs text-gray-400 mt-1">Whitens the eye area for a more radiant look</p>
      </div>
      <div className="control-group">
        <label className="block text-sm font-medium text-gray-300 mb-2">Lip Liner Color</label>
        <div className="grid grid-cols-3 gap-2 mb-3">
          {['#8B0000', '#A0522D', '#CD5C5C', '#800020', '#483C32', '#660000'].map(color => (
            <button key={color} className={`shade-btn w-full h-10 rounded-md border-2 ${lipLinerColor === color ? 'border-pink-400' : 'border-gray-600'} hover:border-pink-400 transition-all duration-200`} style={{ backgroundColor: color }} onClick={() => setLipLinerColor(color)} />
          ))}
        </div>
        <input type="color" value={lipLinerColor} onChange={(e) => setLipLinerColor(e.target.value)} className="w-full h-10 p-1 rounded-md cursor-pointer border border-gray-600 bg-gray-800" title="Custom Lip Liner Color" />
      </div>
      <div className="control-group">
        <label className="block text-sm font-medium text-gray-300 mb-2">Lip Color</label>
        <div className="grid grid-cols-3 gap-2 mb-3">
          {['#BC4E35', '#BD2846', '#EE82EE', '#EE606E', '#CF5B66', '#F2F8FD'].map(color => (
            <button key={color} className={`shade-btn w-full h-10 rounded-md border-2 ${lipColor === color ? 'border-pink-400' : 'border-gray-600'} hover:border-pink-400 transition-all duration-200`} style={{ backgroundColor: color }} onClick={() => setLipColor(color)} />
          ))}
        </div>
        <input type="color" value={lipColor} onChange={(e) => setLipColor(e.target.value)} className="w-full h-10 p-1 rounded-md cursor-pointer border border-gray-600 bg-gray-800" title="Custom Lip Color" />
      </div>
      <div className="control-group">
        <label className="block text-sm font-medium text-gray-300 mb-2">Blush Color</label>
        <div className="grid grid-cols-3 gap-2 mb-3">
          {['#FF9999', '#FFCCCC', '#F08080', '#CD5C5C', '#E9967A', '#FFA07A'].map(color => (
            <button key={color} className={`shade-btn w-full h-10 rounded-md border-2 ${blushColor === color ? 'border-pink-400' : 'border-gray-600'} hover:border-pink-400 transition-all duration-200`} style={{ backgroundColor: color }} onClick={() => setBlushColor(color)} />
          ))}
        </div>
        <input type="color" value={blushColor} onChange={(e) => setBlushColor(e.target.value)} className="w-full h-10 p-1 rounded-md cursor-pointer border border-gray-600 bg-gray-800" title="Custom Blush Color" />
      </div>
      <div className="flex flex-col gap-4 mt-auto">
        <button onClick={takeScreenshot} className="w-full py-2 px-4 bg-green-500 hover:bg-green-600 rounded-md font-semibold transition-all duration-200">Take Screenshot</button>
      </div>
    </>
  );

  // ───── Foundation / Blush / Lipstick / Lipliner tones picker ─────
  const [showFoundationTones, setShowFoundationTones] = useState(false);
  const [showBlushTones, setShowBlushTones] = useState(false);
  const [showLipstickTones, setShowLipstickTones] = useState(false);
  const [showLiplinerTones, setShowLiplinerTones] = useState(false);

  // Використовуємо SKU з props (передані через атрибути <virtual-try-on>)
  const toneZones = foundationProductSku ? computeToneZones(foundationTones, foundationProductSku) : null;
  const blushZones = blushProductSku ? computeToneZones(blushTones, blushProductSku) : null;
  const lipstickZones = lipstickProductSku ? computeToneZones(lipstickTones, lipstickProductSku) : null;
  const liplinerZones = liplinerProductSku ? computeToneZones(liplinerTones, liplinerProductSku) : null;

  const renderToneZoneGrid = (tones, zoneClass) => (
    <div className={`foundation-tones-grid ${zoneClass}`}>
      {tones.map(tone => (
        <button
          key={tone.sku}
          className={`foundation-tone-btn ${foundationColor === tone.hex ? 'selected' : ''}`}
          onClick={() => {
            setFoundationColor(tone.hex);
            setShowFoundation(true);
            setShowFoundationTones(false);
          }}
        >
          <span className="foundation-tone-circle" style={{ backgroundColor: tone.hex }} />
          <span className="foundation-tone-number">{tone.number}</span>
        </button>
      ))}
    </div>
  );

  const foundationTonesPanel = (
    <div className="foundation-tones-overlay" onClick={() => setShowFoundationTones(false)}>
      <div className="foundation-tones-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="foundation-tones-header">
          <h3>Foundation Tones</h3>
          <div className="foundation-tones-actions">
            <button className={`foundation-tones-disable ${showFoundation ? '' : 'active'}`} title="Disable layer" onClick={() => { setFoundationColor(''); setShowFoundation(false); setShowFoundationTones(false); }}>
              <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5">
                <circle cx="10" cy="10" r="8" />
                <line x1="5" y1="5" x2="15" y2="15" />
              </svg>
            </button>
            <button className="foundation-tones-close" onClick={() => setShowFoundationTones(false)}>✕</button>
          </div>
        </div>
        {toneZones ? (
          <div className="foundation-tones-zones">
            {/* Safe zone */}
            <div className="zone-group zone-safe">
              <div className="zone-label zone-label-safe">✅ Safe zone</div>
              <div className="zone-desc zone-desc-safe">The perfect match</div>
              {renderToneZoneGrid(toneZones.safeZone, 'zone-grid-safe')}
            </div>
            {/* Green zone */}
            <div className="zone-group zone-green">
              <div className="zone-label zone-label-green">🟢 Green zone</div>
              <div className="zone-desc zone-desc-green">High probability of a good match</div>
              {renderToneZoneGrid(toneZones.greenZone, 'zone-grid-green')}
            </div>
            {/* Unpredictable zone */}
            <div className="zone-group zone-unpredictable">
              <div className="zone-label zone-label-unpredictable">🟡 Unpredictable zone</div>
              <div className="zone-desc zone-desc-unpredictable">Tones with unpredictable results</div>
              {renderToneZoneGrid(toneZones.unpredictableZone, 'zone-grid-unpredictable')}
            </div>
          </div>
        ) : (
          <div className="foundation-tones-grid">
            {foundationTones.map(tone => (
              <button
                key={tone.sku}
                className={`foundation-tone-btn ${foundationColor === tone.hex ? 'selected' : ''}`}
                onClick={() => {
                  setFoundationColor(tone.hex);
                  setShowFoundation(true);
                  setShowFoundationTones(false);
                }}
              >
                <span className="foundation-tone-circle" style={{ backgroundColor: tone.hex }} />
                <span className="foundation-tone-number">{tone.number}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );

  const renderBlushZoneGrid = (tones, zoneClass) => (
    <div className={`foundation-tones-grid ${zoneClass}`}>
      {tones.map(tone => (
        <button
          key={tone.sku}
          className={`foundation-tone-btn ${blushColor === tone.hex ? 'selected' : ''}`}
          onClick={() => {
            setBlushColor(tone.hex);
            setShowBlush(true);
            setShowBlushTones(false);
          }}
        >
          <span className="foundation-tone-circle" style={{ backgroundColor: tone.hex }} />
          <span className="foundation-tone-number">{tone.name}</span>
        </button>
      ))}
    </div>
  );

  // ───── Blush tones picker ─────
  const blushTonesPanel = (
    <div className="foundation-tones-overlay" onClick={() => setShowBlushTones(false)}>
      <div className="foundation-tones-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="foundation-tones-header">
          <h3>Blush Tones</h3>
          <div className="foundation-tones-actions">
            <button className={`foundation-tones-disable ${showBlush ? '' : 'active'}`} title="Disable layer" onClick={() => { setBlushColor(''); setShowBlush(false); setShowBlushTones(false); }}>
              <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5">
                <circle cx="10" cy="10" r="8" />
                <line x1="5" y1="5" x2="15" y2="15" />
              </svg>
            </button>
            <button className="foundation-tones-close" onClick={() => setShowBlushTones(false)}>✕</button>
          </div>
        </div>
        {blushZones ? (
          <div className="foundation-tones-zones">
            {/* Safe zone */}
            <div className="zone-group zone-safe">
              <div className="zone-label zone-label-safe">✅ Safe zone</div>
              <div className="zone-desc zone-desc-safe">The perfect match</div>
              {renderBlushZoneGrid(blushZones.safeZone, 'zone-grid-safe')}
            </div>
            {/* Green zone */}
            <div className="zone-group zone-green">
              <div className="zone-label zone-label-green">🟢 Green zone</div>
              <div className="zone-desc zone-desc-green">High probability of a good match</div>
              {renderBlushZoneGrid(blushZones.greenZone, 'zone-grid-green')}
            </div>
            {/* Unpredictable zone */}
            <div className="zone-group zone-unpredictable">
              <div className="zone-label zone-label-unpredictable">🟡 Unpredictable zone</div>
              <div className="zone-desc zone-desc-unpredictable">Tones with unpredictable results</div>
              {renderBlushZoneGrid(blushZones.unpredictableZone, 'zone-grid-unpredictable')}
            </div>
          </div>
        ) : (
          <div className="foundation-tones-grid">
            {blushTones.map(tone => (
              <button
                key={tone.sku}
                className={`foundation-tone-btn ${blushColor === tone.hex ? 'selected' : ''}`}
                onClick={() => {
                  setBlushColor(tone.hex);
                  setShowBlush(true);
                  setShowBlushTones(false);
                }}
              >
                <span className="foundation-tone-circle" style={{ backgroundColor: tone.hex }} />
                <span className="foundation-tone-number">{tone.name}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );

  const renderLipstickZoneGrid = (tones, zoneClass) => (
    <div className={`foundation-tones-grid ${zoneClass}`}>
      {tones.map(tone => (
        <button
          key={tone.sku}
          className={`foundation-tone-btn ${lipColor === tone.hex ? 'selected' : ''}`}
          onClick={() => {
            setLipColor(tone.hex);
            setShowLip(true);
            setShowLipstickTones(false);
          }}
        >
          <span className="foundation-tone-circle" style={{ backgroundColor: tone.hex }} />
          <span className="foundation-tone-number">{tone.name}</span>
        </button>
      ))}
    </div>
  );

  // ───── Lipstick tones picker ─────
  const lipstickTonesPanel = (
    <div className="foundation-tones-overlay" onClick={() => setShowLipstickTones(false)}>
      <div className="foundation-tones-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="foundation-tones-header">
          <h3>Lipstick Tones</h3>
          <div className="foundation-tones-actions">
            <button className={`foundation-tones-disable ${showLip ? '' : 'active'}`} title="Disable layer" onClick={() => { setLipColor(''); setShowLip(false); setShowLipstickTones(false); }}>
              <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5">
                <circle cx="10" cy="10" r="8" />
                <line x1="5" y1="5" x2="15" y2="15" />
              </svg>
            </button>
            <button className="foundation-tones-close" onClick={() => setShowLipstickTones(false)}>✕</button>
          </div>
        </div>
        {lipstickZones ? (
          <div className="foundation-tones-zones">
            {/* Safe zone */}
            <div className="zone-group zone-safe">
              <div className="zone-label zone-label-safe">✅ Safe zone</div>
              <div className="zone-desc zone-desc-safe">The perfect match</div>
              {renderLipstickZoneGrid(lipstickZones.safeZone, 'zone-grid-safe')}
            </div>
            {/* Green zone */}
            <div className="zone-group zone-green">
              <div className="zone-label zone-label-green">🟢 Green zone</div>
              <div className="zone-desc zone-desc-green">High probability of a good match</div>
              {renderLipstickZoneGrid(lipstickZones.greenZone, 'zone-grid-green')}
            </div>
            {/* Unpredictable zone */}
            <div className="zone-group zone-unpredictable">
              <div className="zone-label zone-label-unpredictable">🟡 Unpredictable zone</div>
              <div className="zone-desc zone-desc-unpredictable">Tones with unpredictable results</div>
              {renderLipstickZoneGrid(lipstickZones.unpredictableZone, 'zone-grid-unpredictable')}
            </div>
          </div>
        ) : (
          <div className="foundation-tones-grid">
            {lipstickTones.map(tone => (
              <button
                key={tone.sku}
                className={`foundation-tone-btn ${lipColor === tone.hex ? 'selected' : ''}`}
                onClick={() => {
                  setLipColor(tone.hex);
                  setShowLip(true);
                  setShowLipstickTones(false);
                }}
              >
                <span className="foundation-tone-circle" style={{ backgroundColor: tone.hex }} />
                <span className="foundation-tone-number">{tone.name}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );

  const renderLiplinerZoneGrid = (tones, zoneClass) => (
    <div className={`foundation-tones-grid ${zoneClass}`}>
      {tones.map(tone => (
        <button
          key={tone.sku}
          className={`foundation-tone-btn ${lipLinerColor === tone.hex ? 'selected' : ''}`}
          onClick={() => {
            setLipLinerColor(tone.hex);
            setShowLipLiner(true);
            setShowLiplinerTones(false);
          }}
        >
          <span className="foundation-tone-circle" style={{ backgroundColor: tone.hex }} />
          <span className="foundation-tone-number">{tone.name}</span>
        </button>
      ))}
    </div>
  );

  // ───── Lipliner tones picker ─────
  const liplinerTonesPanel = (
    <div className="foundation-tones-overlay" onClick={() => setShowLiplinerTones(false)}>
      <div className="foundation-tones-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="foundation-tones-header">
          <h3>Lipliner Tones</h3>
          <div className="foundation-tones-actions">
            <button className={`foundation-tones-disable ${showLipLiner ? '' : 'active'}`} title="Disable layer" onClick={() => { setLipLinerColor(''); setShowLipLiner(false); setShowLiplinerTones(false); }}>
              <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5">
                <circle cx="10" cy="10" r="8" />
                <line x1="5" y1="5" x2="15" y2="15" />
              </svg>
            </button>
            <button className="foundation-tones-close" onClick={() => setShowLiplinerTones(false)}>✕</button>
          </div>
        </div>
        {liplinerZones ? (
          <div className="foundation-tones-zones">
            {/* Safe zone */}
            <div className="zone-group zone-safe">
              <div className="zone-label zone-label-safe">✅ Safe zone</div>
              <div className="zone-desc zone-desc-safe">The perfect match</div>
              {renderLiplinerZoneGrid(liplinerZones.safeZone, 'zone-grid-safe')}
            </div>
            {/* Green zone */}
            <div className="zone-group zone-green">
              <div className="zone-label zone-label-green">🟢 Green zone</div>
              <div className="zone-desc zone-desc-green">High probability of a good match</div>
              {renderLiplinerZoneGrid(liplinerZones.greenZone, 'zone-grid-green')}
            </div>
            {/* Unpredictable zone */}
            <div className="zone-group zone-unpredictable">
              <div className="zone-label zone-label-unpredictable">🟡 Unpredictable zone</div>
              <div className="zone-desc zone-desc-unpredictable">Tones with unpredictable results</div>
              {renderLiplinerZoneGrid(liplinerZones.unpredictableZone, 'zone-grid-unpredictable')}
            </div>
          </div>
        ) : (
          <div className="foundation-tones-grid">
            {liplinerTones.map(tone => (
              <button
                key={tone.sku}
                className={`foundation-tone-btn ${lipLinerColor === tone.hex ? 'selected' : ''}`}
                onClick={() => {
                  setLipLinerColor(tone.hex);
                  setShowLipLiner(true);
                  setShowLiplinerTones(false);
                }}
              >
                <span className="foundation-tone-circle" style={{ backgroundColor: tone.hex }} />
                <span className="foundation-tone-number">{tone.name}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );

  const pickerMeta = {
    foundation: { title: 'Foundation', currentColor: foundationColor, setColor: setFoundationColor, swatches: ['#f3cfb3', '#e4b38d', '#d3a17e', '#c68e65', '#8d5524', '#5c381a', '#3e2211', '#f5e0cc'], show: showFoundation, toggle: () => setShowFoundation(v => !v), setShow: setShowFoundation },
    blush: { title: 'Blush', currentColor: blushColor, setColor: setBlushColor, swatches: ['#FF9999', '#FFCCCC', '#F08080', '#CD5C5C', '#E9967A', '#FFA07A', '#FFB6C1', '#FF69B4'], show: showBlush, toggle: () => setShowBlush(v => !v), setShow: setShowBlush },
    lip: { title: 'Lipstick', currentColor: lipColor, setColor: setLipColor, swatches: ['#CC3333', '#FF6699', '#EE82EE', '#A0522D', '#8B0000', '#FFD700', '#DC143C', '#C71585'], show: showLip, toggle: () => setShowLip(v => !v), setShow: setShowLip },
    gloss: { title: 'Lip Gloss', currentColor: lipGlossColor, setColor: setLipGlossColor, swatches: ['#FFD6E8', '#FFD700', '#FFE4B5', '#F5DEB3', '#E0F0FF', '#FFC0CB', '#DDA0DD', '#FFF0F5'], show: showGloss, toggle: () => setShowGloss(v => !v), setShow: setShowGloss },
    lipLiner: { title: 'Lip Liner', currentColor: lipLinerColor, setColor: setLipLinerColor, swatches: ['#8B0000', '#A0522D', '#CD5C5C', '#800020', '#483C32', '#660000', '#4A0404', '#2C1608'], show: showLipLiner, toggle: () => setShowLipLiner(v => !v), setShow: setShowLipLiner },
  };

  const activePicker = activeColorPicker ? pickerMeta[activeColorPicker] : null;

  const colorPickerOverlay = activePicker && (
    <div className="color-picker-overlay" onClick={() => setActiveColorPicker(null)}>
      <div className="color-picker-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="color-picker-header">
          <h3>{activePicker.title}</h3>
          <div className="foundation-tones-actions">
            <button className={`foundation-tones-disable ${activePicker.show ? '' : 'active'}`} title="Disable layer" onClick={() => { activePicker.setColor(''); activePicker.setShow(false); setActiveColorPicker(null); }}>
              <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5">
                <circle cx="10" cy="10" r="8" />
                <line x1="5" y1="5" x2="15" y2="15" />
              </svg>
            </button>
            <button className="color-picker-close" onClick={() => setActiveColorPicker(null)}>✕</button>
          </div>
        </div>
        <div className="color-grid">
          {activePicker.swatches.map(color => (
            <button key={color} className={`color-swatch ${activePicker.currentColor === color ? 'selected' : ''}`} style={{ backgroundColor: color }} onClick={() => { activePicker.setColor(color); activePicker.setShow(true); setActiveColorPicker(null); }} />
          ))}
        </div>
        <div className="custom-color-row">
          <label>Custom color</label>
          <input type="color" value={activePicker.currentColor} onChange={(e) => { activePicker.setColor(e.target.value); activePicker.setShow(true); setActiveColorPicker(null); }} />
        </div>
        <div className="bottom-actions">
          <button className="btn-compare" onClick={() => { activePicker.toggle(); setActiveColorPicker(null); }}>{activePicker.show ? 'Hide layer' : 'Show layer'}</button>
          <button className="btn-screenshot" onClick={() => { takeScreenshot(); setActiveColorPicker(null); }}>Screenshot</button>
        </div>
      </div>
    </div>
  );

  // ════════════════════════════════════════════════════════════════
  // СТАБІЛЬНИЙ КОНТЕЙНЕР для <video> та <canvas>
  // Рендериться завжди, ніколи не демонтується при зміні layout,
  // тому MediaPipe Camera не втрачає посилання на video елемент.
  // ════════════════════════════════════════════════════════════════
  const persistentVideoContainer = (
    <div className={`app-video-persistent${showSideLighting && !isMobile ? ' has-lighting' : ''}`}>
      <video ref={videoRef} style={{ display: 'none' }} autoPlay muted playsInline />
      <canvas ref={canvasRef} width="640" height="480" />
    </div>
  );

  // ───── Desktop color picker popup ─────
  const desktopColorPicker = activePicker && (
    <div className="desktop-color-picker-overlay" onClick={() => setActiveColorPicker(null)}>
      <div className="desktop-color-picker-panel" onClick={(e) => e.stopPropagation()}>
        <div className="desktop-color-picker-header">
          <h3>{activePicker.title}</h3>
          <div className="picker-actions">
            <button className={`foundation-tones-disable ${activePicker.show ? '' : 'active'}`} title="Disable layer" onClick={() => { activePicker.setColor(''); activePicker.setShow(false); setActiveColorPicker(null); }}>
              <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5">
                <circle cx="10" cy="10" r="8" />
                <line x1="5" y1="5" x2="15" y2="15" />
              </svg>
            </button>
            <button className="color-picker-close" onClick={() => setActiveColorPicker(null)}>✕</button>
          </div>
        </div>
        <div className="desktop-color-swatches">
          {activePicker.swatches.map(color => (
            <button key={color} className={`desktop-color-swatch ${activePicker.currentColor === color ? 'selected' : ''}`} style={{ backgroundColor: color }} onClick={() => { activePicker.setColor(color); activePicker.setShow(true); setActiveColorPicker(null); }} />
          ))}
        </div>
        <div className="desktop-custom-color-row">
          <label>Custom color</label>
          <input type="color" value={activePicker.currentColor} onChange={(e) => { activePicker.setColor(e.target.value); activePicker.setShow(true); setActiveColorPicker(null); }} />
        </div>
        <div className="desktop-picker-actions">
          <button className={`toggle-layer-btn ${activePicker.show ? '' : 'hidden'}`} onClick={() => { activePicker.toggle(); setActiveColorPicker(null); }}>{activePicker.show ? 'Hide layer' : 'Show layer'}</button>
          <button className="picker-screenshot-btn" onClick={() => { takeScreenshot(); setActiveColorPicker(null); }}>Screenshot</button>
        </div>
      </div>
    </div>
  );

  // ───── Desktop settings panel (5th dock item) ─────
  const desktopSettingsPanel = showDesktopSettings && (
    <div className="desktop-settings-overlay" onClick={() => setShowDesktopSettings(false)}>
      <div className="desktop-settings-panel" onClick={(e) => e.stopPropagation()}>
        <div className="desktop-settings-header">
          <h3>⚙️ Settings</h3>
          <button className="desktop-settings-close" onClick={() => setShowDesktopSettings(false)}>✕</button>
        </div>

        <div className="desktop-settings-group">
          <label>
            <input type="checkbox" checked={showGloss} onChange={(e) => setShowGloss(e.target.checked)} />
            Lip Gloss
          </label>
          {showGloss && (
            <div className="slider-row">
              <span style={{fontSize:'12px', color:'rgba(255,255,255,0.5)', flexShrink:0}}>Intensity</span>
              <input type="range" min="0" max="1" step="0.01" value={lipGlossOpacity} onChange={(e) => setLipGlossOpacity(parseFloat(e.target.value))} />
              <span className="slider-value">{Math.round(lipGlossOpacity * 100)}%</span>
            </div>
          )}
        </div>

        <div className="desktop-settings-group">
          <label>
            <input type="checkbox" checked={skinSmooth} onChange={(e) => setSkinSmooth(e.target.checked)} />
            Skin Smoothing
          </label>
          {skinSmooth && (
            <div className="slider-row">
              <span style={{fontSize:'12px', color:'rgba(255,255,255,0.5)', flexShrink:0}}>Strength</span>
              <input type="range" min="0" max="0.7" step="0.01" value={skinSmoothStrength} onChange={(e) => setSkinSmoothStrength(parseFloat(e.target.value))} />
              <span className="slider-value">{Math.round(skinSmoothStrength * 100)}%</span>
            </div>
          )}
        </div>

        <div className="desktop-settings-group">
          <label>Foundation Coverage: {Math.round(opacity * 100)}%</label>
          <div className="slider-row">
            <input type="range" min="0" max="0.5" step="0.01" value={opacity} onChange={(e) => setOpacity(parseFloat(e.target.value))} />
            <span className="slider-value">{Math.round(opacity * 100)}%</span>
          </div>
        </div>

        <div className="desktop-settings-group">
          <label>Matte Finish: {Math.round(matte * 100)}%</label>
          <div className="slider-row">
            <input type="range" min="0" max="1" step="0.01" value={matte} onChange={(e) => setMatte(parseFloat(e.target.value))} />
            <span className="slider-value">{Math.round(matte * 100)}%</span>
          </div>
        </div>

        <div className="desktop-settings-group">
          <label>Eye Brightness: {Math.round(eyeBrightness * 100)}%</label>
          <div className="slider-row">
            <input type="range" min="0" max="0.1" step="0.01" value={eyeBrightness} onChange={(e) => setEyeBrightness(parseFloat(e.target.value))} />
            <span className="slider-value">{Math.round(eyeBrightness * 100)}%</span>
          </div>
        </div>

        <div className="desktop-settings-actions">
          <button className="desktop-btn-screenshot" onClick={() => { takeScreenshot(); setShowDesktopSettings(false); }}>
            📸 Screenshot
          </button>
        </div>
      </div>
    </div>
  );

  // ───── Shared auto-match notification (minimal toast — colourimetry stays in the data) ─────
  const autoMatchNotification = showAutoMatch && autoMatchResult && (
    <div className="auto-match-notification" onClick={() => setShowAutoMatch(false)}>
      <div className="auto-match-content">
        <div className="auto-match-head">
          <div className="auto-match-icon">✨</div>
          <div className="auto-match-heading">
            <div className="auto-match-title">Skin Tone Detected!</div>
            <div className="auto-match-detail">
              <span className="auto-match-swatch" style={{ backgroundColor: autoMatchResult.hex }} />
              <span>{autoMatchResult.hex}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );

  // ───── Scan overlay: face oval + 3-segment ring + arrows + floating prompts ─────
  const scanActive =
    scanState.phase === 'center' || scanState.phase === 'left' || scanState.phase === 'right';
  const scanGuidePhase =
    scanState.phase === 'left' ? 'left' : scanState.phase === 'right' ? 'right' : 'center';
  const scanWarning = scanState.lighting?.warning || null;
  // Ignore the one-frame "Hold still…" settling hint so the prompt doesn't flicker.
  const scanTransientHint =
    scanState.hint && scanState.hint !== 'Hold still…' ? scanState.hint : null;
  const scanPromptText = scanTransientHint || scanState.prompt || '';
  const guideHost = videoRef.current ? videoRef.current.parentElement : null;
  const guidePlacement = scanActive
    ? computeGuidePlacement(scanState.guide, videoRef.current, guideHost)
    : null;

  // A side turn is still ahead of the visitor (phase left / right, head not yet
  // turned into that phase's yaw range) → the matching ring segment pulses green.
  const scanAwaitingTurn =
    (scanGuidePhase === 'left' || scanGuidePhase === 'right') && !scanState.poseInRange;

  const scanHud = scanActive && (
    <div className="tone-scan-gate tone-scan-gate--guide" role="dialog" aria-label="Skin tone scan">
      <ScanHeadGuide
        phase={scanGuidePhase}
        direction={scanState.direction || 'center'}
        progress={scanState.progress}
        target={scanState.target}
        placement={guidePlacement}
        awaitingTurn={scanAwaitingTurn}
      />
      {scanWarning && (
        <p key={`w-${scanWarning}`} className="skin-scan-float-hint skin-scan-light-hint skin-scan-light-hint--corner">
          ⚠ {scanWarning}
        </p>
      )}
      <div className="skin-scan-bottom">
        <p key={scanPromptText} className="skin-scan-float-hint skin-scan-prompt">
          {scanPromptText}
        </p>
      </div>
    </div>
  );

  // ───── skin-scan-first gate: single "Start skin tone scan" button instead of controls ─────
  const toneScanGate = toneGatePending && !isSingleProductView && !scanActive && (
    <div className="tone-scan-gate" role="dialog" aria-label="Skin tone detection">
      <div className="tone-scan-gate-card">
        <div className="tone-scan-gate-icon" aria-hidden="true">✨</div>
        <h3 className="tone-scan-gate-title">Detect your skin tone</h3>
        <p className="tone-scan-gate-text">
          We'll scan your face from three angles — facing forward, then turned left and right — to read your tone, undertone and best shades.
        </p>
        <button
          type="button"
          className="tone-scan-gate-btn"
          onClick={handleToneScan}
          disabled={toneScanning}
        >
          {toneScanning ? 'Scanning your skin tone…' : 'Start skin tone scan'}
        </button>
        {toneScanError && <p className="tone-scan-gate-error">{toneScanError}</p>}
      </div>
    </div>
  );

  return (
    <>
      {/* ═══ СТАБІЛЬНЕ ВІДЕО/КАНВАС — завжди змонтовано ═══ */}
      {persistentVideoContainer}

      {isMobile ? (
        /* ═══ МОБІЛЬНИЙ LAYOUT ═══ */
        <div className={`mobile-layout${isSingleProductView ? ' mobile-layout-single-product' : ''}`}>
          <div className="video-area" />

          {/* Low-light warning — hidden while the scan overlay shows its own hint */}
          {lowLightWarning && !scanActive && (
            <div className="shadow-warning shadow-warning-overlay"><span>⚠</span> Poor lighting — add more light for accurate shade matching</div>
          )}

          {!isSingleProductView && !toneGatePending && !scanActive && (
            <>
              {/* ✨ Auto Match Foundation (mobile circular button) */}
              <button
                className={`mobile-auto-match-btn${lowLightWarning ? ' disabled' : ''}`}
                onClick={handleAutoMatchClick}
                disabled={autoMatching || lowLightWarning}
                aria-label="Auto match foundation"
              >
                {autoMatching ? (
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ width: 22, height: 22, color: '#c084fc' }}>
                    <circle cx="12" cy="12" r="10" strokeDasharray="31.4 31.4" strokeDashoffset="10">
                      <animateTransform attributeName="transform" type="rotate" from="0 12 12" to="360 12 12" dur="1s" repeatCount="indefinite" />
                    </circle>
                  </svg>
                ) : (
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ width: 22, height: 22, color: 'rgba(255,255,255,0.85)' }}>
                    <path d="M14 4L12 2M18 8L20 6M16 12L18 14M6 18L4 20M9 5L5 9M5 5L9 9" />
                    <path d="M13 3L21 11" />
                    <circle cx="6" cy="18" r="1.5" fill="currentColor" />
                    <circle cx="18" cy="6" r="1.5" fill="currentColor" />
                    <circle cx="12" cy="12" r="1" fill="currentColor" />
                  </svg>
                )}
              </button>

              {/* 📤 Share screenshot button (mobile circular button below auto-match) */}
              <button
                className="mobile-share-btn"
                onClick={takeScreenshotAndShare}
                aria-label="Take screenshot and share"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ width: 22, height: 22, color: 'rgba(255,255,255,0.85)' }}>
                  <circle cx="18" cy="5" r="3" />
                  <circle cx="6" cy="12" r="3" />
                  <circle cx="18" cy="19" r="3" />
                  <line x1="8.59" y1="13.51" x2="15.42" y2="17.49" />
                  <line x1="15.41" y1="6.51" x2="8.59" y2="10.49" />
                </svg>
              </button>

              <div className="controls-panel">

                <div className="color-buttons">
                  <div className="color-btn-wrapper">
                    <button className={`color-btn color-btn-foundation ${activeColorPicker === 'foundation' || showFoundationTones ? 'active' : ''}`} style={{ border: `5px solid ${foundationColor}` }} onClick={() => setShowFoundationTones(true)} />
                    <span className="color-btn-label">Foundation</span>
                  </div>
                  <div className="color-btn-wrapper">
                    <button className={`color-btn color-btn-blush ${showBlushTones ? 'active' : ''}`} style={{ border: `5px solid ${blushColor}` }} onClick={() => setShowBlushTones(true)} />
                    <span className="color-btn-label">Blush</span>
                  </div>
                  <div className="color-btn-wrapper">
                    <button className={`color-btn color-btn-lip ${showLipstickTones ? 'active' : ''}`} style={{ border: `5px solid ${lipColor}` }} onClick={() => setShowLipstickTones(true)} />
                    <span className="color-btn-label">Lipstick</span>
                  </div>
                  <div className="color-btn-wrapper">
                    <button className={`color-btn color-btn-liner ${showLiplinerTones ? 'active' : ''}`} style={{ border: `5px solid ${lipLinerColor}` }} onClick={() => setShowLiplinerTones(true)} />
                    <span className="color-btn-label">Liner</span>
                  </div>
                </div>
              </div>
            </>
          )}
          {activeColorPicker && activeColorPicker !== 'foundation' && colorPickerOverlay}
          {showFoundationTones && foundationTonesPanel}
          {showBlushTones && blushTonesPanel}
          {showLipstickTones && lipstickTonesPanel}
          {showLiplinerTones && liplinerTonesPanel}

          {/* ✨ Auto-match notification (mobile) */}
          {autoMatchNotification}
        </div>

      ) : (
        /* ═══ ДЕСКТОПНИЙ LAYOUT ═══ */
        <div className={`desktop-layout${isSingleProductView ? ' desktop-layout-single-product' : ''}`}>
          <div className="desktop-layout-inner">
            {showSideLighting && <div className="desktop-lighting-frame" />}
            <div className={`desktop-video-area ${showSideLighting ? 'has-lighting' : ''}`} />
          </div>

          {/* Low-light warning — hidden while the scan overlay shows its own hint */}
          {lowLightWarning && !scanActive && (
            <div className="desktop-shadow-warning">
              <span>⚠️</span> Poor lighting — add more light for accurate shade matching
            </div>
          )}

          {!isSingleProductView && !toneGatePending && !scanActive && (
            <>

              {/* ===== macOS-style Dock ===== */}
              <div className="desktop-dock">
                {/* 1. Foundation */}
                <div className="dock-item" onClick={() => setShowFoundationTones(true)}>
                  <div className="dock-icon dock-icon-foundation" style={{ border: `3px solid ${foundationColor}` }} />
                  <div className={`dock-icon-indicator ${showFoundation ? 'active-indicator' : ''}`} style={{ backgroundColor: showFoundation ? foundationColor : 'rgba(255,255,255,0.2)' }} />
                  <span className="dock-label">Foundation</span>
                </div>

                {/* 2. Blush */}
                <div className="dock-item" onClick={() => setShowBlushTones(true)}>
                  <div className="dock-icon dock-icon-blush" style={{ border: `3px solid ${blushColor}` }} />
                  <div className={`dock-icon-indicator ${showBlush ? 'active-indicator' : ''}`} style={{ backgroundColor: showBlush ? blushColor : 'rgba(255,255,255,0.2)' }} />
                  <span className="dock-label">Blush</span>
                </div>

                {/* 3. Lipstick */}
                <div className="dock-item" onClick={() => setShowLipstickTones(true)}>
                  <div className="dock-icon dock-icon-lip" style={{ border: `3px solid ${lipColor}` }} />
                  <div className={`dock-icon-indicator ${showLip ? 'active-indicator' : ''}`} style={{ backgroundColor: showLip ? lipColor : 'rgba(255,255,255,0.2)' }} />
                  <span className="dock-label">Lipstick</span>
                </div>

                {/* 4. Lip Liner */}
                <div className="dock-item" onClick={() => setShowLiplinerTones(true)}>
                  <div className="dock-icon dock-icon-liner" style={{ border: `3px solid ${lipLinerColor}` }} />
                  <div className={`dock-icon-indicator ${showLipLiner ? 'active-indicator' : ''}`} style={{ backgroundColor: showLipLiner ? lipLinerColor : 'rgba(255,255,255,0.2)' }} />
                  <span className="dock-label">Liner</span>
                </div>

                {/* Separator */}
                <div className="dock-separator" />

                {/* 5. ✨ Auto Match Foundation */}
                <div className={`dock-item${lowLightWarning ? ' dock-item-disabled' : ''}`} onClick={lowLightWarning ? undefined : handleAutoMatchClick} style={{ cursor: lowLightWarning ? 'not-allowed' : 'pointer' }}>
                  <div className="dock-icon" style={{ background: autoMatching ? 'rgba(168,85,247,0.3)' : lowLightWarning ? 'rgba(168,85,247,0.06)' : 'rgba(168,85,247,0.12)', border: autoMatching ? '2px solid rgba(168,85,247,0.6)' : lowLightWarning ? '1px solid rgba(168,85,247,0.1)' : '1px solid rgba(168,85,247,0.25)' }}>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ width: 26, height: 26, color: autoMatching ? '#c084fc' : lowLightWarning ? 'rgba(255,255,255,0.3)' : 'rgba(255,255,255,0.7)' }}>
                      <path d="M14 4L12 2M18 8L20 6M16 12L18 14M6 18L4 20M9 5L5 9M5 5L9 9" />
                      <path d="M13 3L21 11" />
                      <circle cx="6" cy="18" r="1.5" fill="currentColor" />
                      <circle cx="18" cy="6" r="1.5" fill="currentColor" />
                      <circle cx="12" cy="12" r="1" fill="currentColor" />
                    </svg>

                  </div>
                  <div className={`dock-icon-indicator ${showFoundation ? 'active-indicator' : ''}`} style={{ backgroundColor: showFoundation ? foundationColor : 'rgba(255,255,255,0.2)' }} />
                  <span className="dock-label">Auto Match</span>
                </div>

                {/* 6. Side Lighting */}
                <div className="dock-item" onClick={() => setShowSideLighting(v => !v)}>

                  <div className="dock-icon" style={{ background: showSideLighting ? 'rgba(255,255,255,0.25)' : 'rgba(255,255,255,0.1)', border: '1px solid rgba(255,255,255,0.2)' }}>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ width: 26, height: 26, color: showSideLighting ? '#fff' : 'rgba(255,255,255,0.7)' }}>
                      <circle cx="12" cy="12" r="5" />
                      <path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42" />
                    </svg>
                  </div>
                  <div className={`dock-icon-indicator ${showSideLighting ? 'active-indicator' : ''}`} style={{ backgroundColor: showSideLighting ? 'rgba(255,255,255,0.9)' : 'rgba(255,255,255,0.2)' }} />
                  <span className="dock-label">Lighting</span>
                </div>

                {/* 7. Settings (gear) — all extra controls */}

                <div className="dock-item" onClick={() => setShowDesktopSettings(true)}>
                  <div className="dock-icon dock-icon-settings">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="12" cy="12" r="3" />
                      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
                    </svg>
                  </div>
                  <div className={`dock-icon-indicator ${showDesktopSettings ? 'active-indicator' : ''}`} style={{ backgroundColor: showDesktopSettings ? 'rgba(255,255,255,0.7)' : 'rgba(255,255,255,0.2)' }} />
                  <span className="dock-label">Settings</span>
                </div>

                {/* 8. 📤 Share screenshot */}
                <div className="dock-item" onClick={takeScreenshotAndShare}>
                  <div className="dock-icon dock-icon-share">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ width: 26, height: 26, color: 'rgba(255,255,255,0.7)' }}>
                      <circle cx="18" cy="5" r="3" />
                      <circle cx="6" cy="12" r="3" />
                      <circle cx="18" cy="19" r="3" />
                      <line x1="8.59" y1="13.51" x2="15.42" y2="17.49" />
                      <line x1="15.41" y1="6.51" x2="8.59" y2="10.49" />
                    </svg>
                  </div>
                  <div className="dock-icon-indicator" style={{ backgroundColor: 'rgba(0,191,255,0.4)' }} />
                  <span className="dock-label">Share</span>
                </div>
              </div>

              {/* Foundation tones picker overlay */}
              {showFoundationTones && foundationTonesPanel}
              {showBlushTones && blushTonesPanel}
              {showLipstickTones && lipstickTonesPanel}
              {showLiplinerTones && liplinerTonesPanel}

              {/* Desktop color picker popup */}
              {activeColorPicker && activeColorPicker !== 'foundation' && desktopColorPicker}

              {/* Desktop settings panel */}
              {desktopSettingsPanel}

              {/* ✨ Auto-match notification */}
              {autoMatchNotification}
            </>
          )}
        </div>
      )}

      {/* ═══ skin-scan-first gate (start skin tone detection) ═══ */}
      {toneScanGate}

      {/* ═══ Multi-angle skin scan HUD (center → left → right) ═══ */}
      {scanHud}

      {/* ═══ Auto-match instruction popup ═══ */}
      {showAutoMatchPopup && (
        <div className="auto-match-popup-overlay" onClick={cancelAutoMatch}>
          <div className="auto-match-popup-panel" onClick={(e) => e.stopPropagation()}>
            <div className="auto-match-popup-header">
              <h3>💡 Before Auto-Match</h3>
              <button className="auto-match-popup-close" onClick={cancelAutoMatch}>✕</button>
            </div>
            <div className="auto-match-popup-body">
              <p>For the best foundation shade match, please follow these tips:</p>
              <ul>
                <li>Make sure you are in a <strong>well-lit room</strong> with natural or bright light.</li>
                <li>Avoid <strong>harsh shadows</strong> on your face — neither side should be in shadow.</li>
                <li>Start <strong>facing the camera</strong>, then slowly turn your head to <strong>your left</strong> and <strong>your right</strong> when prompted.</li>
                <li>Hold each pose still for a moment — sudden moves are skipped automatically.</li>
                <li>Ensure both the <strong>left and right sides of your face</strong> are evenly lit.</li>
              </ul>
              <div className="auto-match-popup-disclaimer">
                <strong>Please note:</strong> Due to differences in camera sensors, lighting conditions, and individual skin tones, the matched shade is a <strong>recommendation only</strong>. We encourage you to review the result and decide whether you like the suggested tone before confirming it.
              </div>
            </div>
            <div className="auto-match-popup-actions">
              <button className="auto-match-popup-cancel" onClick={cancelAutoMatch}>Cancel</button>
              <button className="auto-match-popup-confirm" onClick={confirmAutoMatch}>Let's Match ✨</button>
            </div>
          </div>
        </div>
      )}
    </>

  );
}

export default App;
