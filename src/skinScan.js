// ═══════════════════════════════════════════════════════════════════════
//  Multi-angle skin scan — pose, ROI sampling, lighting quality and the
//  three-phase scan state machine (center → left → right → completed).
//  Pure helpers live at the top (unit-testable with synthetic pixel data).
// ═══════════════════════════════════════════════════════════════════════
import { rgbToHex } from './foundationMath.js';
import { analyzeSkinLab, chromaC, hueAngleDeg, labToRgb, rgbToLab } from './skinColorimetry.js';

// ── FaceMesh landmarks (same sampling groups the widget always used) ─────
export const SKIN_CHEEK_LEFT = [50, 205, 213, 216, 217, 49, 206, 207, 208, 209];
export const SKIN_CHEEK_RIGHT = [280, 425, 426, 436, 279, 422, 423, 424, 266];
export const SKIN_FOREHEAD = [109, 67, 108, 10, 337, 299, 338, 297];
export const SKIN_SAMPLE_GROUPS = [SKIN_CHEEK_LEFT, SKIN_CHEEK_RIGHT, SKIN_FOREHEAD];

// Yaw landmarks: nose tip + outer cheek contour (eye corners are the fallback).
export const NOSE_TIP = 1;
export const FACE_BOUNDARY_LEFT = 234;
export const FACE_BOUNDARY_RIGHT = 454;
export const EYE_OUTER_LEFT = 33;
export const EYE_OUTER_RIGHT = 263;

// ── Scan tuning constants ────────────────────────────────────────────────
/** |yaw| below this counts as facing the camera (center phase). */
export const CENTER_YAW_THRESHOLD = 0.12;
/** Physical yaw must reach this to count as a turn (left / right phase). */
export const TURN_YAW_MIN = 0.18;
/** Turns beyond this are too extreme (far cheek occluded) — keep waiting. */
export const TURN_YAW_MAX = 0.68;
/** Consecutive frames must stay within this yaw delta before sampling. */
export const YAW_STABILITY_DELTA = 0.05;
/** A single-frame jump above this is a jerk — rejected, never buffered. */
export const YAW_JUMP_THRESHOLD = 0.28;
/** Face-width change above this (fraction) = leaning in/out — rejected. */
export const FACE_SCALE_JUMP_THRESHOLD = 0.28;
/** Stable frames required before a sample is accepted. */
export const POSE_STABILITY_FRAMES = 2;
/** Minimum delay between buffered samples (≈ 14 samples/s at 60 Hz). */
export const SCAN_SAMPLE_INTERVAL_MS = 70;
/** Valid frames buffered per phase (15–25 recommended). */
export const SCAN_SAMPLES_PER_PHASE = 18;
export const SCAN_PHASES = ['center', 'left', 'right'];

export const PHASE_COPY = {
  idle: { title: 'Skin tone scan', prompt: 'Start the 3-angle scan: center, left, right.' },
  center: { title: 'Facing forward', prompt: 'Look straight ahead' },
  left: { title: 'Turn left', prompt: 'Turn slightly to your left' },
  right: { title: 'Turn right', prompt: 'Turn slightly to your right' },
  completed: { title: 'Scan complete', prompt: 'Your skin tone is ready.' },
};

/** |yaw| at which the direction indicator switches to left / right. */
export const HEAD_DIRECTION_ENTER = 0.15;
/** |yaw| below which it returns to center (hysteresis band prevents flicker). */
export const HEAD_DIRECTION_EXIT = 0.09;
/** Scan-frame deadbands: ignore small drifts, resize/recentre only on real changes. */
export const GUIDE_SIZE_DEADBAND = 0.06;
export const GUIDE_CENTER_DEADBAND = 0.015;
/** Per-frame EMA factor for the smooth follow (≈ 1 s settle at 30 fps). */
export const GUIDE_SMOOTH_ALPHA = 0.035;

export const IDLE_SCAN_STATE = {
  phase: 'idle',
  step: 0,
  target: SCAN_SAMPLES_PER_PHASE,
  progress: { center: 0, left: 0, right: 0 },
  yaw: 0,
  direction: 'center',
  poseInRange: false,
  guide: null,
  title: PHASE_COPY.idle.title,
  prompt: PHASE_COPY.idle.prompt,
  hint: null,
  error: null,
  faceLost: false,
  lighting: null,
  result: null,
};

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const round = (v, digits = 1) => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};

// ── Pose (mirror-aware yaw) ──────────────────────────────────────────────

/**
 * Estimate the head pose from FaceMesh landmarks.
 *
 * Yaw convention (physical, user-centric):
 *   yaw > 0  → the user turned their head to THEIR OWN LEFT  ("Turn Left")
 *   yaw < 0  → the user turned their head to THEIR OWN RIGHT ("Turn Right")
 *   yaw ≈ 0  → facing the camera
 *
 * MediaPipe returns landmarks in the RAW (unmirrored) camera frame. The widget
 * mirrors the preview with `scaleX(-1)`, but the analysed frame is not mirrored:
 * in the raw frame the user's own left is on the +x (frame-right) side, so a
 * left turn shifts the nose to +x. `isMirrored` tells this function that the
 * supplied landmark x-coordinates came from a mirrored frame: the sign flips so
 * the physical convention above still holds.
 *
 * Normalisation: nose offset from the contour midpoint ÷ outer-face width
 * (landmarks 234 ↔ 454, eye corners as fallback) — independent of distance.
 */
export function estimateHeadPose(landmarks, isMirrored = false) {
  if (!landmarks) return null;
  const nose = landmarks[NOSE_TIP];
  let left = landmarks[FACE_BOUNDARY_LEFT];
  let right = landmarks[FACE_BOUNDARY_RIGHT];
  if (!nose || !left || !right) {
    left = landmarks[EYE_OUTER_LEFT];
    right = landmarks[EYE_OUTER_RIGHT];
    if (!nose || !left || !right) return null;
  }
  const xMin = Math.min(left.x, right.x);
  const xMax = Math.max(left.x, right.x);
  const faceWidth = xMax - xMin;
  if (!(faceWidth > 0.02)) return null;

  const midX = (xMin + xMax) / 2;
  // Image-space yaw: + when the nose shifted toward the frame's +x side.
  const rawYaw = clamp((nose.x - midX) / faceWidth, -1.2, 1.2);
  const yaw = isMirrored ? -rawYaw : rawYaw;
  return { yaw, rawYaw, faceWidth, faceCenterX: midX, noseX: nose.x };
}

/** Convenience wrapper — physical yaw (0 when landmarks are unusable). */
export function estimateHeadYaw(landmarks, isMirrored = false) {
  const pose = estimateHeadPose(landmarks, isMirrored);
  return pose ? pose.yaw : 0;
}

/** True when a physical yaw falls inside the target range of a scan phase. */
export function isYawInPhase(phase, yaw) {
  if (!Number.isFinite(yaw)) return false;
  if (phase === 'center') return Math.abs(yaw) < CENTER_YAW_THRESHOLD;
  if (phase === 'left') return yaw >= TURN_YAW_MIN && yaw <= TURN_YAW_MAX;
  if (phase === 'right') return yaw <= -TURN_YAW_MIN && yaw >= -TURN_YAW_MAX;
  return false;
}

function promptWhenOutOfRange(phase, yaw) {
  if (phase === 'center') return 'Look straight ahead';
  if (phase === 'left') {
    return yaw > TURN_YAW_MAX ? 'Ease back slightly to your left' : 'Turn slightly to your left';
  }
  if (phase === 'right') {
    return yaw < -TURN_YAW_MAX ? 'Ease back slightly to your right' : 'Turn slightly to your right';
  }
  return null;
}

// ── Face box for the on-screen scan frame (normalized frame coordinates) ──

const FACE_TOP = 10;
const FACE_CHIN = 152;

/**
 * Bounding box around the face: forehead-top (10) ↔ chin (152) for height,
 * outer cheek contour (234 ↔ 454) for width. Returns normalized frame
 * coordinates `{ cx, cy, width, height }` or `null` when landmarks are missing.
 */
export function estimateFaceBox(landmarks) {
  if (!landmarks) return null;
  const top = landmarks[FACE_TOP];
  const chin = landmarks[FACE_CHIN];
  const left = landmarks[FACE_BOUNDARY_LEFT];
  const right = landmarks[FACE_BOUNDARY_RIGHT];
  if (!top || !chin || !left || !right) return null;
  const minX = Math.min(left.x, right.x);
  const maxX = Math.max(left.x, right.x);
  const minY = Math.min(top.y, chin.y);
  const maxY = Math.max(top.y, chin.y);
  const width = maxX - minX;
  const height = maxY - minY;
  if (!(width > 0.03) || !(height > 0.05)) return null;
  return { cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, width, height };
}

// ── Smart ROI selection (forehead + both cheeks) ────────────────────────

function normBounds(landmarks, indices) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let count = 0;
  for (const idx of indices) {
    const pt = landmarks[idx];
    if (!pt) continue;
    count += 1;
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }
  if (!count) return null;
  return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
}

function toRect(normX, normY, normW, normH, width, height) {
  const x = Math.round(normX * width);
  const y = Math.round(normY * height);
  const w = Math.round(normW * width);
  const h = Math.round(normH * height);
  if (w < 4 || h < 4) return null;
  const x0 = Math.max(0, x);
  const y0 = Math.max(0, y);
  const x1 = Math.min(width, x + w);
  const y1 = Math.min(height, y + h);
  if (x1 - x0 < 4 || y1 - y0 < 4) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * Safe interior sampling rectangles (pixels) for the forehead and both cheeks.
 *
 *  - Forehead: middle band of the forehead landmark box (skips hair at the top
 *    and eyebrows at the bottom), narrowed and pulled toward the nose on turns.
 *  - Cheeks: the inner ~55% of each cheek landmark box, clear of the contour.
 *    On a head turn the far cheek recedes from the camera, so its rectangle is
 *    narrowed further and nudged toward the face centre; the near cheek stays
 *    comfortably wide.
 *
 * Returned keys match the landmark groups: `leftCheek` = SKIN_CHEEK_LEFT,
 * `rightCheek` = SKIN_CHEEK_RIGHT (frame-side names, used for weighting only).
 */
export function getRoiRects(landmarks, width, height) {
  const empty = { forehead: null, leftCheek: null, rightCheek: null };
  if (!landmarks || !(width > 0) || !(height > 0)) return empty;

  const pose = estimateHeadPose(landmarks, false);
  const faceCenterX = pose ? pose.faceCenterX : 0.5;
  const noseX = pose ? pose.noseX : faceCenterX;
  const imageYaw = pose ? pose.rawYaw : 0;
  const turnAbs = Math.min(1, Math.abs(imageYaw));
  const turnDir = Math.sign(imageYaw); // + → nose moved toward the frame's +x

  const fb = normBounds(landmarks, SKIN_FOREHEAD);
  let forehead = null;
  if (fb && fb.w > 0.01 && fb.h > 0.01) {
    const centerBase = (fb.minX + fb.maxX) / 2;
    const cx = centerBase + (noseX - centerBase) * 0.35 * turnAbs;
    const w = fb.w * 0.62 * (1 - 0.18 * turnAbs);
    const h = fb.h * 0.42;
    const y = fb.minY + fb.h * 0.3;
    forehead = toRect(cx - w / 2, y, w, h, width, height);
  }

  const cheekRect = (indices) => {
    const box = normBounds(landmarks, indices);
    if (!box || box.w <= 0.005 || box.h <= 0.005) return null;
    const centerBase = (box.minX + box.maxX) / 2;
    const farSide = turnDir !== 0 && Math.sign(centerBase - faceCenterX) === turnDir;
    const widthScale = farSide ? 1 - 0.38 * turnAbs : 1 - 0.06 * turnAbs;
    const shift = farSide ? 0.16 * turnAbs : 0.05 * turnAbs;
    const cx = centerBase + (faceCenterX - centerBase) * shift;
    const w = box.w * 0.55 * widthScale;
    const h = box.h * 0.52;
    const y = box.minY + box.h * 0.24;
    return toRect(cx - w / 2, y, w, h, width, height);
  };

  return {
    forehead,
    leftCheek: cheekRect(SKIN_CHEEK_LEFT),
    rightCheek: cheekRect(SKIN_CHEEK_RIGHT),
  };
}

// ── Robust ROI pixel sampling (shadow / highlight rejection) ─────────────

/** Linear-interpolated quantile of an ascending sorted array. */
export function quantile(sorted, p) {
  if (!sorted || sorted.length === 0) return 0;
  const idx = (sorted.length - 1) * clamp(p, 0, 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

/**
 * Sample one ROI rectangle.
 *
 *  1. Skip transparent pixels (alpha < 128) and clipped highlights (any channel
 *     ≥ 250) — clipped pixels are counted for the glare ratio, never sampled.
 *  2. Absolute luminance bounds [30, 235] drop near-black pixels / blown whites
 *     (30 leaves room for very deep skin tones; the relative band below does
 *     the real shadow/hair rejection).
 *  3. Anchor on the **better-lit skin cluster** — the 60th luminance percentile
 *     — and reject a band around it: pixels below `anchor · 0.82` (shadows,
 *     eyebrows, hair, stubble, hollows) and above `anchor · 1.24` (specular
 *     glare). A fixed low-percentile trim used to leave one-sided shadows in
 *     the mean whenever they covered more than 15% of the ROI, which pulled
 *     the sampled colour (and L*) noticeably darker.
 *  4. Average R, G, B over the surviving band (trimmed mean).
 *
 * Returns `null` when fewer than `minPixels` usable pixels remain. Coverage,
 * shadow, highlight and saturation ratios feed the illumination-quality score.
 */
export function sampleRegionColor(pixels, width, height, rect, options = {}) {
  if (!pixels || !rect) return null;
  const {
    minLuminance = 30,
    maxLuminance = 235,
    anchorPercentile = 0.6,
    bandLow = 0.82,
    bandHigh = 1.24,
    minPixels = 24,
    saturatedChannel = 250,
    minAlpha = 128,
  } = options;

  const x0 = Math.max(0, Math.round(rect.x));
  const y0 = Math.max(0, Math.round(rect.y));
  const x1 = Math.min(width - 1, Math.round(rect.x + rect.w) - 1);
  const y1 = Math.min(height - 1, Math.round(rect.y + rect.h) - 1);
  if (x1 < x0 || y1 < y0) return null;

  const total = (x1 - x0 + 1) * (y1 - y0 + 1);
  const rs = new Float32Array(total);
  const gs = new Float32Array(total);
  const bs = new Float32Array(total);
  const lums = new Float32Array(total);
  let n = 0;
  let sampled = 0;
  let darkRejected = 0;
  let brightRejected = 0;
  let saturated = 0;

  for (let y = y0; y <= y1; y++) {
    let pos = (y * width + x0) * 4;
    for (let x = x0; x <= x1; x++, pos += 4) {
      sampled += 1;
      const alpha = pixels[pos + 3];
      if (alpha !== undefined && alpha < minAlpha) {
        darkRejected += 1; // transparent / not usable
        continue;
      }
      const r = pixels[pos] ?? 0;
      const g = pixels[pos + 1] ?? 0;
      const b = pixels[pos + 2] ?? 0;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (lum < minLuminance) {
        darkRejected += 1;
        continue;
      }
      if (lum > maxLuminance) {
        brightRejected += 1;
        continue;
      }
      if (r >= saturatedChannel || g >= saturatedChannel || b >= saturatedChannel) {
        saturated += 1;
        brightRejected += 1;
        continue;
      }
      rs[n] = r;
      gs[n] = g;
      bs[n] = b;
      lums[n] = lum;
      n += 1;
    }
  }
  if (n < minPixels) return null;

  const sorted = Array.from(lums.subarray(0, n)).sort((a, b) => a - b);
  const anchor = quantile(sorted, anchorPercentile);
  if (!(anchor > 0)) return null;
  const lowCut = Math.max(minLuminance, anchor * bandLow);
  const highCut = Math.min(maxLuminance, anchor * bandHigh);

  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let sumLum = 0;
  let sumLumSq = 0;
  let kept = 0;
  for (let i = 0; i < n; i++) {
    const lum = lums[i];
    if (lum < lowCut) {
      darkRejected += 1;
      continue;
    }
    if (lum > highCut) {
      brightRejected += 1;
      continue;
    }
    sumR += rs[i];
    sumG += gs[i];
    sumB += bs[i];
    sumLum += lum;
    sumLumSq += lum * lum;
    kept += 1;
  }
  if (kept < minPixels) return null;

  const meanLum = sumLum / kept;
  const variance = Math.max(0, sumLumSq / kept - meanLum * meanLum);
  const rgb = {
    r: Math.round(sumR / kept),
    g: Math.round(sumG / kept),
    b: Math.round(sumB / kept),
  };
  return {
    rgb,
    count: kept,
    totalPixels: sampled,
    coverage: kept / sampled,
    meanLum: round(meanLum),
    lumStd: round(Math.sqrt(variance)),
    overexposedRatio: brightRejected / sampled,
    shadowRatio: darkRejected / sampled,
    saturationRatio: saturated / sampled,
  };
}

// ── Illumination uniformity / quality across the three ROIs ───────────────

/**
 * Score how evenly the forehead and both cheeks are lit and derive per-region
 * weights: clean, well-exposed, well-covered regions carry more weight than
 * shadowed, clipped or wildly off-level ones.
 *
 * `spread` = max L* − min L* across the usable regions. A spread above 12 L*
 * flags uneven / side lighting; clipped pixels (>30% highlight rejection or
 * >20% saturated channels, or a region brighter than L* 92) flag overexposure.
 */
export function evaluateIllumination(regions = {}) {
  const names = ['forehead', 'leftCheek', 'rightCheek'];
  const valid = [];
  const ls = [];
  for (const name of names) {
    const region = regions[name];
    if (!region || !region.rgb) continue;
    const lab = region.lab || rgbToLab(region.rgb);
    valid.push({ name, region, L: lab.L });
    ls.push(lab.L);
  }
  const zeroWeights = { forehead: 0, leftCheek: 0, rightCheek: 0 };
  if (valid.length === 0) {
    return {
      score: 0,
      uniform: false,
      skewed: false,
      overexposed: false,
      spread: 0,
      warning: 'No usable skin — look straight in even light',
      weights: zeroWeights,
    };
  }

  const maxL = Math.max(...ls);
  const minL = Math.min(...ls);
  const spread = maxL - minL;

  const regionOverexposed = (r) =>
    (r.overexposedRatio ?? 0) > 0.3 || (r.saturationRatio ?? 0) > 0.2;
  const overexposed = valid.some((v) => regionOverexposed(v.region)) || maxL > 92;
  const skewed = valid.length >= 2 && spread > 12;

  // Reference for region weights = the brightest **clean** region (exclude
  // clipped/glare regions and very bright outliers). Compared with the old
  // median reference this cannot down-weight the well-lit side when two of
  // three regions sit in shadow (which used to bias the mixed colour darker).
  const cleanLs = valid
    .filter((v) => !regionOverexposed(v.region) && v.L <= 92)
    .map((v) => v.L);
  const litRefL = cleanLs.length ? Math.max(...cleanLs) : maxL;

  const rawWeights = { forehead: 0, leftCheek: 0, rightCheek: 0 };
  let weightSum = 0;
  for (const item of valid) {
    const r = item.region;
    const glare = clamp((r.overexposedRatio ?? 0) * 2.5, 0, 1);
    const shadow = clamp((r.shadowRatio ?? 0) * 1.5, 0, 1);
    const coverage = clamp(r.coverage ?? 0, 0, 1);
    // Only lightness *below* the best-lit region is penalised (shadow side).
    const balance = 1 / (1 + Math.max(0, litRefL - item.L) / 12);
    const w = Math.max(
      0.05,
      (1 - glare * 0.8) * (1 - shadow * 0.7) * (0.4 + 0.6 * coverage) * balance,
    );
    rawWeights[item.name] = w;
    weightSum += w;
  }

  const weights = { forehead: 0, leftCheek: 0, rightCheek: 0 };
  for (const name of names) weights[name] = weightSum > 0 ? rawWeights[name] / weightSum : 0;

  const coverageAvg = valid.reduce((s, v) => s + (v.region.coverage ?? 0), 0) / valid.length;
  const score = clamp(
    (1 - clamp(spread / 32, 0, 1)) * (overexposed ? 0.55 : 1) * (0.55 + 0.45 * coverageAvg),
    0,
    1,
  );
  const warning = overexposed
    ? 'Bright glare — soften the light'
    : skewed
      ? 'Uneven light — face an even light source'
      : null;

  return {
    score: round(score, 2),
    uniform: !warning && score >= 0.5,
    skewed,
    overexposed,
    spread: round(spread),
    warning,
    weights,
  };
}

// ── One frame: ROIs → trimmed RGB → weighted Lab ─────────────────────────

/**
 * Sample all three ROIs from one frame, score the lighting and combine the
 * usable regions into a single CIELAB colour (each region weighted by how
 * cleanly it was read). Returns `null` when no ROI had enough usable pixels.
 */
export function sampleFrameSkin({ pixels, width, height, landmarks, isMirrored = false, options = {} }) {
  if (!pixels || !landmarks || !(width > 0) || !(height > 0)) return null;
  const rects = getRoiRects(landmarks, width, height);
  const regions = { forehead: null, leftCheek: null, rightCheek: null };
  for (const name of ['forehead', 'leftCheek', 'rightCheek']) {
    const rect = rects[name];
    const sample = rect ? sampleRegionColor(pixels, width, height, rect, options) : null;
    if (sample) sample.lab = rgbToLab(sample.rgb);
    regions[name] = sample;
  }

  const lighting = evaluateIllumination(regions);
  let wSum = 0;
  let L = 0;
  let a = 0;
  let b = 0;
  for (const name of ['forehead', 'leftCheek', 'rightCheek']) {
    const sample = regions[name];
    const w = lighting.weights[name] || 0;
    if (!sample || w <= 0) continue;
    L += sample.lab.L * w;
    a += sample.lab.a * w;
    b += sample.lab.b * w;
    wSum += w;
  }
  if (wSum <= 0) return null;

  const lab = { L: L / wSum, a: a / wSum, b: b / wSum };
  const rgb = labToRgb(lab);
  return { rgb, hex: rgbToHex(rgb), lab, regions, rects, lighting };
}

// ── Final aggregation across all buffered frames ──────────────────────────

/**
 * Combine the per-phase buffers into one robust reading:
 *  - frames are weighted by lighting quality × phase bonus (center 1.25×) and
 *    by an exposure factor relative to the scan's own well-lit reference, so
 *    shadowed frames fade out instead of dragging the colour darker;
 *  - the reference L* is the 80th percentile of non-overexposed frames (a
 *    median-based reference used to lock onto dark frames and reject lights);
 *  - samples far from the weighted mean are dropped after the first pass and
 *    the mean is recomputed;
 *  - CIELAB → ITA° → tone level → undertone / type → recommendations.
 */
export function finalizeScanBuffers(buffers, options = {}) {
  const phaseWeights = options.phaseWeights || { center: 1.25, left: 1, right: 1 };
  const samples = [];
  for (const phase of SCAN_PHASES) {
    for (const sample of buffers?.[phase] || []) samples.push({ ...sample, phase });
  }
  if (samples.length === 0) return null;

  const qualityOf = (s) => clamp(s.lighting?.score ?? 0.5, 0.05, 1);
  const baseWeight = (s) => qualityOf(s) * (phaseWeights[s.phase] ?? 1);

  // Well-lit reference: 80th percentile of L* among frames not flagged as
  // overexposed. Anchoring on the bright side keeps shadowed frames from
  // defining the reference; deep skin tones keep full weight because the
  // reference is computed from the scan itself, not an absolute value.
  const cleanLs = samples
    .filter((s) => !s.lighting?.overexposed)
    .map((s) => s.lab.L)
    .sort((x, y) => x - y);
  const refSource = cleanLs.length ? cleanLs : samples.map((s) => s.lab.L).sort((x, y) => x - y);
  const refL = Math.max(1, quantile(refSource, 0.8));

  // Only frames *darker* than the reference are penalised (cubic fade below
  // 95% of refL, floor 0.02 at 55%); brighter frames keep their quality weight
  // and over-exposed ones are already penalised by lighting.score.
  const exposureWeight = (s) => {
    const rel = s.lab.L / refL;
    if (rel >= 0.95) return 1;
    const t = clamp((rel - 0.55) / 0.4, 0, 1);
    return Math.max(0.02, t * t * t);
  };
  const weightOf = (s) => baseWeight(s) * exposureWeight(s);

  const weightedLab = (list) => {
    let wSum = 0;
    let L = 0;
    let a = 0;
    let b = 0;
    for (const s of list) {
      const w = weightOf(s);
      if (!(w > 0)) continue;
      L += s.lab.L * w;
      a += s.lab.a * w;
      b += s.lab.b * w;
      wSum += w;
    }
    return wSum > 0 ? { L: L / wSum, a: a / wSum, b: b / wSum } : null;
  };

  let kept = samples;
  let lab = weightedLab(kept);
  if (!lab) return null;

  // Second pass: reject samples far from the weighted mean (noisy frames,
  // shadow outliers, glare spikes) and recompute with the survivors.
  if (samples.length >= 5) {
    const distances = samples.map((s) =>
      Math.hypot(s.lab.L - lab.L, s.lab.a - lab.a, s.lab.b - lab.b),
    );
    const sortedDist = distances.slice().sort((x, y) => x - y);
    const cutoff = Math.max(15, quantile(sortedDist, 0.5) * 2.5);
    const filtered = samples.filter((_, i) => distances[i] <= cutoff);
    const filteredLab =
      filtered.length >= Math.ceil(samples.length * 0.5) ? weightedLab(filtered) : null;
    if (filteredLab) {
      kept = filtered;
      lab = filteredLab;
    }
  }

  // Aggregated lighting stats use the same weights so clean frames dominate.
  let totalW = 0;
  let qualityW = 0;
  let uniformW = 0;
  const warningWeights = {};
  for (const s of kept) {
    const w = weightOf(s);
    totalW += w;
    qualityW += w * qualityOf(s);
    if (s.lighting?.uniform) uniformW += w;
    if (s.lighting?.warning) {
      warningWeights[s.lighting.warning] = (warningWeights[s.lighting.warning] || 0) + w;
    }
  }
  const topWarning = Object.entries(warningWeights).sort((x, y) => y[1] - x[1])[0] || null;
  const lightingWarning =
    topWarning && totalW > 0 && topWarning[1] / totalW >= 0.3 ? topWarning[0] : null;

  const analysis = analyzeSkinLab(lab);
  const progress = { center: 0, left: 0, right: 0 };
  for (const phase of SCAN_PHASES) progress[phase] = buffers?.[phase]?.length ?? 0;

  return {
    ...analysis,
    chroma: round(chromaC(analysis.lab), 2),
    hue: round(hueAngleDeg(analysis.lab), 2),
    lighting: {
      score: round(totalW > 0 ? qualityW / totalW : 0, 2),
      uniform: totalW > 0 && uniformW / totalW >= 0.6 && !lightingWarning,
      warning: lightingWarning,
    },
    progress,
    sampleCount: kept.length,
    totalSamples: samples.length,
  };
}

// ── Three-phase scan session ──────────────────────────────────────────────

/**
 * State machine + frame consumer for the live scan:
 *   idle → center → left → right → completed   (reset() returns to idle)
 *
 * Each frame the widget calls `tryFrame({ landmarks, width, height, now,
 * readPixels })` from its FaceMesh callback. Samples are only buffered while:
 *   • the frame passed the jerk guard (|Δyaw| ≤ 0.28 and stable face size),
 *   • yaw held still for 2 consecutive frames (|Δyaw| ≤ 0.05),
 *   • yaw sits inside the active phase's range (center |yaw|<0.12,
 *     left yaw ≥ 0.18, right yaw ≤ −0.18),
 *   • ≥ 70 ms passed since the last sample, and ROI sampling succeeded.
 * `readPixels` is invoked lazily — only when a frame is actually sampled.
 */
export function createSkinScanSession(options = {}) {
  const {
    samplesPerPhase = SCAN_SAMPLES_PER_PHASE,
    isMirrored = false,
    onUpdate = () => {},
    onComplete = () => {},
    sampleOptions = {},
  } = options;

  let phase = 'idle';
  const buffers = { center: [], left: [], right: [] };
  let result = null;
  let error = null;
  let hint = null;
  let lighting = null;
  let faceLost = false;

  let prevPose = null;
  let lastYaw = 0;
  let stableFrames = 0;
  let lastSampleAt = -Infinity;
  let lastEmitKey = '';
  let lastEmitBaseKey = '';
  let lastEmitAt = -Infinity;
  let lastNow = 0;
  let guideBox = null; // smoothed frame around the face (normalized coordinates)
  let guideAspect = 0.78; // width / height locked at scan start (ignores yaw foreshortening)
  let headDirection = 'center'; // discrete left / center / right with hysteresis

  const progress = () => ({
    center: buffers.center.length,
    left: buffers.left.length,
    right: buffers.right.length,
  });
  const isActive = () => phase === 'center' || phase === 'left' || phase === 'right';
  const guideSnapshot = () =>
    guideBox
      ? {
          cx: round(guideBox.cx, 4),
          cy: round(guideBox.cy, 4),
          width: round(guideBox.width, 4),
          height: round(guideBox.height, 4),
        }
      : null;

  function snapshot() {
    const copy = PHASE_COPY[phase] || PHASE_COPY.idle;
    return {
      phase,
      step: phase === 'center' ? 1 : phase === 'left' ? 2 : phase === 'right' || phase === 'completed' ? 3 : 0,
      target: samplesPerPhase,
      progress: progress(),
      yaw: round(lastYaw, 3),
      direction: headDirection,
      /** True while the measured head pose sits inside the active phase's yaw range. */
      poseInRange: isYawInPhase(phase, lastYaw),
      guide: guideSnapshot(),
      title: copy.title,
      prompt: copy.prompt,
      hint: error || hint,
      error,
      faceLost,
      lighting,
      result,
    };
  }

  function emit(force = false) {
    const snap = snapshot();
    const coreKey = [
      snap.phase,
      snap.progress.center,
      snap.progress.left,
      snap.progress.right,
      snap.hint || '',
      snap.faceLost ? 1 : 0,
      snap.lighting?.warning || '',
      headDirection,
      snap.poseInRange ? 1 : 0,
    ].join('|');
    const guideKey = guideBox
      ? `${Math.round(guideBox.cx * 200)},${Math.round(guideBox.cy * 200)},${Math.round(guideBox.height * 200)}`
      : '';
    const key = `${coreKey}|${guideKey}`;
    if (!force) {
      if (key === lastEmitKey) return;
      // Throttle frame-follow updates (~12 Hz) so the overlay stays smooth
      // without re-rendering the widget at camera frame rate.
      if (coreKey === lastEmitBaseKey && lastNow - lastEmitAt < 70) return;
    }
    lastEmitBaseKey = coreKey;
    lastEmitKey = key;
    lastEmitAt = lastNow;
    onUpdate(snap);
  }

  /** Discrete direction state for the arrow badge; hysteresis stops flicker. */
  function updateHeadDirection(yaw) {
    const a = Math.abs(yaw);
    if (a < HEAD_DIRECTION_EXIT) headDirection = 'center';
    else if (a >= HEAD_DIRECTION_ENTER) headDirection = yaw > 0 ? 'left' : 'right';
    // Between EXIT and ENTER → keep the previous direction.
  }

  /**
   * Follow the face with the scan frame. Size & position are calibrated from the
   * first valid frame, then only change when the face is clearly closer/farther
   * or really moved (deadbands) and ease there slowly — turns and quick moves
   * never shake the frame.
   */
  function updateGuideBox(box) {
    if (!guideBox) {
      guideBox = { cx: box.cx, cy: box.cy, width: box.width, height: box.height };
      guideAspect = box.width / box.height;
      return;
    }
    const sizeDiff = Math.abs(box.height - guideBox.height) / guideBox.height;
    if (sizeDiff > GUIDE_SIZE_DEADBAND) {
      guideBox.height += (box.height - guideBox.height) * GUIDE_SMOOTH_ALPHA;
    }
    guideBox.width = guideBox.height * guideAspect;
    const dx = box.cx - guideBox.cx;
    const dy = box.cy - guideBox.cy;
    if (Math.abs(dx) > GUIDE_CENTER_DEADBAND) guideBox.cx += dx * GUIDE_SMOOTH_ALPHA;
    if (Math.abs(dy) > GUIDE_CENTER_DEADBAND) guideBox.cy += dy * GUIDE_SMOOTH_ALPHA;
  }

  function clearBuffers() {
    buffers.center.length = 0;
    buffers.left.length = 0;
    buffers.right.length = 0;
  }

  function reset() {
    phase = 'idle';
    clearBuffers();
    result = null;
    error = null;
    hint = null;
    lighting = null;
    faceLost = false;
    prevPose = null;
    lastYaw = 0;
    stableFrames = 0;
    lastSampleAt = -Infinity;
    guideBox = null;
    guideAspect = 0.78;
    headDirection = 'center';
    emit(true);
    return snapshot();
  }

  function start() {
    phase = 'center';
    clearBuffers();
    result = null;
    error = null;
    hint = null;
    lighting = null;
    faceLost = false;
    prevPose = null;
    lastYaw = 0;
    stableFrames = 0;
    lastSampleAt = -Infinity;
    guideBox = null;
    guideAspect = 0.78;
    headDirection = 'center';
    emit(true);
    return snapshot();
  }

  function noteNoFace() {
    if (!isActive()) return snapshot();
    stableFrames = 0;
    if (!faceLost) {
      faceLost = true;
      hint = 'Center your face in the guide';
    }
    emit();
    return snapshot();
  }

  function tryFrame({ landmarks, width, height, now = 0, readPixels, isMirrored: frameMirrored } = {}) {
    lastNow = now;
    if (!isActive()) return snapshot();
    const mirrored = frameMirrored === undefined ? isMirrored : frameMirrored;
    const pose = estimateHeadPose(landmarks, mirrored);
    if (!pose) return noteNoFace();

    if (faceLost) {
      faceLost = false;
      hint = null;
    }
    lastYaw = pose.yaw;
    updateHeadDirection(pose.yaw);
    const rawFaceBox = estimateFaceBox(landmarks);
    if (rawFaceBox) updateGuideBox(rawFaceBox);

    const prev = prevPose;
    const dyaw = prev ? Math.abs(pose.yaw - prev.yaw) : 0;
    const dscale =
      prev && prev.faceWidth > 0 ? Math.abs(pose.faceWidth - prev.faceWidth) / prev.faceWidth : 0;
    prevPose = pose;

    // 1) Jerk guard — a sudden jump never enters the sample buffer.
    if (prev && (dyaw > YAW_JUMP_THRESHOLD || dscale > FACE_SCALE_JUMP_THRESHOLD)) {
      stableFrames = 0;
      hint = 'Hold still — steadying…';
      emit();
      return snapshot();
    }

    // 2) Pose stability — require consecutive quiet frames.
    if (dyaw <= YAW_STABILITY_DELTA && dscale <= 0.12) stableFrames += 1;
    else stableFrames = 1;
    if (stableFrames < POSE_STABILITY_FRAMES) {
      hint = 'Hold still…';
      emit();
      return snapshot();
    }

    // 3) Only sample while yaw sits inside the active phase's target range.
    if (!isYawInPhase(phase, pose.yaw)) {
      hint = promptWhenOutOfRange(phase, pose.yaw);
      emit();
      return snapshot();
    }

    // 4) Sample pacing.
    if (now - lastSampleAt < SCAN_SAMPLE_INTERVAL_MS) {
      hint = null;
      emit();
      return snapshot();
    }

    const pixels = typeof readPixels === 'function' ? readPixels() : null;
    if (!pixels) {
      hint = 'Waiting for the camera frame…';
      emit();
      return snapshot();
    }

    const frame = sampleFrameSkin({
      pixels,
      width,
      height,
      landmarks,
      isMirrored: mirrored,
      options: sampleOptions,
    });
    if (!frame) {
      hint = 'Improve your lighting to continue';
      emit();
      return snapshot();
    }

    lastSampleAt = now;
    hint = null;
    lighting = {
      score: frame.lighting.score,
      uniform: frame.lighting.uniform,
      warning: frame.lighting.warning,
    };
    buffers[phase].push({
      yaw: pose.yaw,
      lab: frame.lab,
      rgb: frame.rgb,
      lighting: frame.lighting,
      regions: frame.regions,
    });

    if (buffers[phase].length >= samplesPerPhase) {
      if (phase === 'center') {
        phase = 'left';
        stableFrames = 0;
      } else if (phase === 'left') {
        phase = 'right';
        stableFrames = 0;
      } else if (phase === 'right') {
        phase = 'completed';
        result = finalizeScanBuffers(buffers);
        emit(true);
        onComplete(result);
        return snapshot();
      }
    }
    emit();
    return snapshot();
  }

  return {
    start,
    reset,
    tryFrame,
    noteNoFace,
    isActive,
    isCompleted: () => phase === 'completed',
    getState: snapshot,
    getResult: () => result,
  };
}
