// ═══════════════════════════════════════════════════════════════════════
//  Skin colorimetry — pure colour science for the multi-angle skin scan.
//
//  sRGB → linear RGB → XYZ (D65) → CIELAB (L*, a*, b*) and back, the
//  Individual Typology Angle (ITA°), skin-tone depth, undertone / type
//  classification and colour recommendations. No DOM, no dependencies, so
//  every helper is unit-testable.
// ═══════════════════════════════════════════════════════════════════════
import { rgbToHex } from './foundationMath.js';

// ── sRGB transfer function ───────────────────────────────────────────────

/** sRGB channel (0–255) → linear-light value (0–1). */
export function srgbToLinear(channel) {
  const c = Math.max(0, Math.min(255, Number(channel) || 0)) / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** Linear-light value (0–1) → sRGB channel (0–255, clamped). */
export function linearToSrgb(value) {
  const v = Math.max(0, Math.min(1, Number(value) || 0));
  const c = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, c * 255));
}

// ── D65 reference white + sRGB↔XYZ matrices (IEC 61966-2-1) ──────────────
export const D65_WHITE = { X: 95.047, Y: 100.0, Z: 108.883 };

/** `{ r, g, b }` (0–255) → XYZ on the 0–100 scale (D65). */
export function rgbToXyz(rgb) {
  const r = srgbToLinear(rgb?.r);
  const g = srgbToLinear(rgb?.g);
  const b = srgbToLinear(rgb?.b);
  return {
    x: (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) * 100,
    y: (0.2126729 * r + 0.7151522 * g + 0.072175 * b) * 100,
    z: (0.0193339 * r + 0.119192 * g + 0.9503041 * b) * 100,
  };
}

/** `{ x, y, z }` (0–100, D65) → CIELAB `{ L, a, b }`. */
export function xyzToLab(xyz) {
  const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116);
  const fx = f(xyz.x / D65_WHITE.X);
  const fy = f(xyz.y / D65_WHITE.Y);
  const fz = f(xyz.z / D65_WHITE.Z);
  return {
    L: 116 * fy - 16,
    a: 500 * (fx - fy),
    b: 200 * (fy - fz),
  };
}

/** `{ r, g, b }` (0–255) → CIELAB `{ L, a, b }`. */
export function rgbToLab(rgb) {
  return xyzToLab(rgbToXyz(rgb));
}

/** CIELAB `{ L, a, b }` → XYZ `{ x, y, z }` (0–100, D65). */
export function labToXyz(lab) {
  const fy = (lab.L + 16) / 116;
  const fx = fy + lab.a / 500;
  const fz = fy - lab.b / 200;
  const finv = (t) => {
    const t3 = t * t * t;
    return t3 > 216 / 24389 ? t3 : (116 * t - 16) / (24389 / 27);
  };
  return {
    x: D65_WHITE.X * finv(fx),
    y: D65_WHITE.Y * finv(fy),
    z: D65_WHITE.Z * finv(fz),
  };
}

/** XYZ `{ x, y, z }` (0–100, D65) → sRGB `{ r, g, b }` (0–255, clamped). */
export function xyzToRgb(xyz) {
  const X = xyz.x / 100;
  const Y = xyz.y / 100;
  const Z = xyz.z / 100;
  const r = 3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z;
  const g = -0.969266 * X + 1.8760108 * Y + 0.041556 * Z;
  const b = 0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z;
  return {
    r: Math.round(linearToSrgb(r)),
    g: Math.round(linearToSrgb(g)),
    b: Math.round(linearToSrgb(b)),
  };
}

/** CIELAB `{ L, a, b }` → sRGB `{ r, g, b }` (0–255). */
export function labToRgb(lab) {
  return xyzToRgb(labToXyz(lab));
}

/** CIELAB `{ L, a, b }` → `#rrggbb` swatch (used for recommendation chips). */
export function labToHex(lab) {
  return rgbToHex(labToRgb(lab));
}

// ── Chroma / hue / Individual Typology Angle ─────────────────────────────

/** Chroma C* = √(a*² + b*²) — colour saturation in CIELAB. */
export function chromaC(lab) {
  return Math.hypot(lab.a, lab.b);
}

/** CIELAB hue angle h° = atan2(b*, a*) in degrees (≈ 45–75° for skin). */
export function hueAngleDeg(lab) {
  return (Math.atan2(lab.b, lab.a) * 180) / Math.PI;
}

/**
 * Individual Typology Angle:
 *   ITA° = atan2(L* − 50, b*) × 180 / π
 * Higher = lighter skin; it is the standard colorimetric depth index.
 *
 * Skin b* is physiologically positive (yellow–blue axis); if noise pushes b*
 * to ≤ 0 or a caller passes non-finite values, atan2 would swing outside
 * ±90° and misclassify the frame as extremely light/deep. Clamp b* to a tiny
 * positive value so ITA° stays finite and inside the physical [-90°, 90°] range.
 */
export function individualTypologyAngle(lab) {
  const L = Number(lab?.L);
  if (!Number.isFinite(L)) return 0;
  const bRaw = Number(lab?.b);
  const b = Number.isFinite(bRaw) && bRaw > 0.01 ? bRaw : 0.01;
  return (Math.atan2(L - 50, b) * 180) / Math.PI;
}

// ── ITA° depth scale (Chardon et al.) ────────────────────────────────────
export const ITA_SCALE = [
  { id: 'very-light', label: 'Very light', min: 55 },
  { id: 'light', label: 'Light', min: 41 },
  { id: 'intermediate', label: 'Intermediate', min: 28 },
  { id: 'tan', label: 'Tan', min: 10 },
  { id: 'brown', label: 'Brown', min: -30 },
  { id: 'deep', label: 'Deep', min: -Infinity },
];

/** Map an ITA° angle to its depth level (`Very light` … `Deep`). */
export function classifyIta(ita) {
  const value = Number(ita);
  for (const step of ITA_SCALE) {
    if (value > step.min) return { id: step.id, label: step.label };
  }
  const last = ITA_SCALE[ITA_SCALE.length - 1];
  return { id: last.id, label: last.label };
}

// ── Undertone + undertone type ───────────────────────────────────────────

export const UNDERTONE_TYPE_LABELS = {
  'golden-warm': 'Golden Warm',
  'peachy-warm': 'Peachy Warm',
  'rosy-cool': 'Rosy Cool',
  'balanced-neutral': 'Balanced Neutral',
  'neutral-olive': 'Neutral Olive',
  'warm-olive': 'Warm Olive',
};

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const round = (v, digits = 1) => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};

/**
 * Classify the primary undertone (`Warm` | `Cool` | `Neutral` | `Olive`) and
 * the finer undertone type from CIELAB:
 *
 *   yellowDominance = b* − a*   (+ golden/yellow, − pink/red)
 *   redMutedRatio   = b* / a*   (high when red is muted → olive)
 *   chroma C*       = √(a*² + b*²)
 *
 *   cool   → red/pink is at least as strong as yellow (b*−a* ≤ 2.5)
 *   olive  → yellow dominates (b*−a* ≥ 9) AND red is muted (b* ÷ a* ≥ 1.8)
 *   warm   → yellow clearly dominates (b*−a* ≥ 5.5)
 *   neutral→ balanced red/yellow (or very low chroma)
 *
 * Types: warm → golden-warm / peachy-warm (lifted a*, lower hue is peachy);
 * cool → rosy-cool; olive → warm-olive (strong yellow) / neutral-olive;
 * neutral → balanced-neutral.
 */
export function classifyUndertone(lab) {
  const a = Number(lab?.a) || 0;
  const b = Number(lab?.b) || 0;
  const chor = chromaC({ a, b });
  const hue = hueAngleDeg({ a, b });
  const yellowDominance = b - a;
  const redMutedRatio = b / Math.max(a, 0.5);

  let undertone;
  if (chor < 8) {
    // Near-achromatic skin: hue/ratios are noise-dominated → neutral.
    undertone = 'Neutral';
  } else if (yellowDominance <= 2.5) {
    undertone = 'Cool';
  } else if (yellowDominance >= 9 && redMutedRatio >= 1.8) {
    undertone = 'Olive';
  } else if (yellowDominance >= 5.5) {
    undertone = 'Warm';
  } else {
    undertone = 'Neutral';
  }

  let undertoneType;
  if (undertone === 'Olive') {
    undertoneType = yellowDominance >= 10 ? 'warm-olive' : 'neutral-olive';
  } else if (undertone === 'Warm') {
    undertoneType = a >= 13.5 && hue < 60 ? 'peachy-warm' : 'golden-warm';
  } else if (undertone === 'Cool') {
    undertoneType = 'rosy-cool';
  } else {
    undertoneType = 'balanced-neutral';
  }

  const undertoneLabel = UNDERTONE_TYPE_LABELS[undertoneType];
  const reason =
    undertone === 'Olive'
      ? `Golden-yellow dominates (b* − a* = ${round(yellowDominance)}) with muted red (b*/a* = ${round(redMutedRatio, 2)}), the classic olive balance.`
      : undertone === 'Warm'
        ? `Yellow clearly leads red (b* − a* = ${round(yellowDominance)}) at hue ${round(hue)}°, a warm golden cast.`
        : undertone === 'Cool'
          ? `Red and pink stay strong against yellow (b* − a* = ${round(yellowDominance)}), a cool rosy cast.`
          : `Red and yellow are balanced (b* − a* = ${round(yellowDominance)}), a neutral cast.`;

  return {
    undertone,
    undertoneType,
    undertoneLabel,
    chroma: round(chor),
    hue: round(hue),
    yellowDominance: round(yellowDominance),
    redMutedRatio: round(redMutedRatio, 2),
    reason,
  };
}

// ── Colour recommendations ───────────────────────────────────────────────

/**
 * Curated make-up palettes per undertone type. Every recommended shade has a
 * short practical reason; `avoidSummary` explains the avoid group in one line.
 * Foundation is generated from the measured Lab (see `foundationMatchShade`).
 */
export const UNDERTONE_PALETTES = {
  'golden-warm': {
    summary: 'Golden, sun-lit shades echo your warm yellow undertone.',
    avoidSummary: 'Cool pinks and blue-based berries can look chalky or clash with golden skin.',
    recommended: [
      { role: 'Blush', name: 'Warm Peach', hex: '#e79a76', why: 'Peach keeps cheeks warm without turning ashy.' },
      { role: 'Lipstick', name: 'Terracotta Brick', hex: '#b4533a', why: 'Brick red brings out the gold in your skin.' },
      { role: 'Lip Liner', name: 'Cinnamon', hex: '#98573f', why: 'Spiced brown grounds a terracotta lip.' },
    ],
    avoid: [
      { name: 'Icy Pink', hex: '#f4c3d4', why: 'Cool, blue-based pink can read chalky on golden skin.' },
      { name: 'Blue-Red Berry', hex: '#8e3a6f', why: 'Blue-toned berries fight your yellow warmth.' },
      { name: 'Ashy Taupe', hex: '#8b8178', why: 'Greyed taupes can dull your natural glow.' },
    ],
  },
  'peachy-warm': {
    summary: 'Warm undertone with a soft pink-peach cast — coral and apricot flatter you.',
    avoidSummary: 'Blue-violet and greyed browns can look muddy against peachy warmth.',
    recommended: [
      { role: 'Blush', name: 'Warm Apricot', hex: '#f0a27e', why: 'Apricot mirrors your natural flush.' },
      { role: 'Lipstick', name: 'Coral Rose', hex: '#d4695f', why: 'Warm coral picks up your peachy cast.' },
      { role: 'Lip Liner', name: 'Rosy Terracotta', hex: '#a85f52', why: 'A soft terracotta-rose defines the lip.' },
    ],
    avoid: [
      { name: 'Cool Violet', hex: '#8a68c8', why: 'Blue-violet can turn cheeks grey on peachy skin.' },
      { name: 'Ash Brown', hex: '#7a6a63', why: 'Grey-brown neutrals can flatten your warmth.' },
    ],
  },
  'rosy-cool': {
    summary: 'Cool undertone that pops in rose, petal and berry tones.',
    avoidSummary: 'Orange and golden yellows can pull sallow on rosy skin.',
    recommended: [
      { role: 'Blush', name: 'Petal Rose', hex: '#e58a9c', why: 'A cool rose echoes your natural pinkness.' },
      { role: 'Lipstick', name: 'Berry Rose', hex: '#b9365c', why: 'Blue-based berry brightens cool skin.' },
      { role: 'Lip Liner', name: 'Plum Rose', hex: '#8e3a55', why: 'Plum-rose sharpens a berry lip.' },
    ],
    avoid: [
      { name: 'Warm Tangerine', hex: '#e98a3c', why: 'Orange can pull yellow and look heavy on rosy skin.' },
      { name: 'Golden Mustard', hex: '#d9b23c', why: 'Yellow-based shades can make cool skin look sallow.' },
    ],
  },
  'balanced-neutral': {
    summary: 'Balanced undertone — soft rose-nude and muted warm shades both work.',
    avoidSummary: 'Over-saturated neon brights can overwhelm balanced skin.',
    recommended: [
      { role: 'Blush', name: 'Soft Rosewood', hex: '#d99992', why: 'Rosewood sits right between pink and peach.' },
      { role: 'Lipstick', name: 'Rose Nude', hex: '#b96a65', why: 'A balanced rose-nude never fights your neutral base.' },
      { role: 'Lip Liner', name: 'Cocoa Rose', hex: '#8a5a55', why: 'Muted cocoa-rose works with every neutral look.' },
    ],
    avoid: [
      { name: 'Neon Orange', hex: '#ff7a21', why: 'Over-saturated orange can overwhelm balanced skin.' },
      { name: 'Electric Magenta', hex: '#e04f9a', why: 'Neon cool pink can look detached from your tone.' },
    ],
  },
  'neutral-olive': {
    summary: 'Muted olive undertone — soft, slightly desaturated shades keep your green-gold balance.',
    avoidSummary: 'Icy pastels and neon brights can turn grey or harsh on muted olive skin.',
    recommended: [
      { role: 'Blush', name: 'Dusty Mauve', hex: '#cf918f', why: 'A muted mauve-rose flatters olive without clashing.' },
      { role: 'Lipstick', name: 'Muted Fig', hex: '#9b5762', why: 'Soft fig reads elegant against olive skin.' },
      { role: 'Lip Liner', name: 'Smoked Rose', hex: '#7a4a52', why: 'Smoked rose defines lips without going orange.' },
    ],
    avoid: [
      { name: 'Icy Baby Pink', hex: '#f6c9d8', why: 'Cool pastels can turn grey on olive skin.' },
      { name: 'Neon Coral', hex: '#ff6f61', why: 'Neon brights can look harsh against muted olive.' },
      { name: 'Blue-Based Red', hex: '#a3174b', why: 'Blue reds can clash with your green-gold cast.' },
    ],
  },
  'warm-olive': {
    summary: 'Golden-olive undertone that comes alive in bronze, terracotta and warm earthy tones.',
    avoidSummary: 'Icy pinks, cool greys and blue-based berries can look chalky on golden-olive skin.',
    recommended: [
      { role: 'Blush', name: 'Terracotta Rose', hex: '#d08a72', why: 'Warm terracotta-rose echoes your golden-olive base.' },
      { role: 'Lipstick', name: 'Warm Brick', hex: '#a94d3b', why: 'Earthy brick complements olive warmth beautifully.' },
      { role: 'Lip Liner', name: 'Toasted Brown', hex: '#7d4a38', why: 'A toasted brown liner keeps the lip grounded.' },
    ],
    avoid: [
      { name: 'Icy Baby Pink', hex: '#f6c9d8', why: 'Cool pastels can look chalky and grey on olive skin.' },
      { name: 'Silver Grey', hex: '#b8bcc4', why: 'Cool greys can dull your golden cast.' },
      { name: 'Blue-Red Berry', hex: '#8e3a6f', why: 'Blue-based berries can clash with olive gold.' },
    ],
  },
};

/** How much to nudge the measured Lab toward each undertone for the foundation swatch. */
const FOUNDATION_NUDGE = {
  'golden-warm': { a: -0.6, b: 1.2 },
  'peachy-warm': { a: 0.6, b: 0.6 },
  'rosy-cool': { a: 0.8, b: -1.0 },
  'balanced-neutral': { a: 0, b: 0 },
  'neutral-olive': { a: -0.8, b: 0.6 },
  'warm-olive': { a: -1.0, b: 1.2 },
};

/** Foundation match swatch: the measured Lab nudged toward the undertone. */
export function foundationMatchShade(lab, undertoneType, toneLabel = '') {
  const nudge = FOUNDATION_NUDGE[undertoneType] || { a: 0, b: 0 };
  const target = {
    L: clamp(lab.L + 0.4, 8, 98),
    a: lab.a + nudge.a,
    b: lab.b + nudge.b,
  };
  const typeLabel = UNDERTONE_TYPE_LABELS[undertoneType] || 'Balanced Neutral';
  return {
    role: 'Foundation',
    name: `${toneLabel ? `${toneLabel} · ` : ''}${typeLabel}`,
    hex: labToHex(target),
    why: 'Sits on your measured L* and leans toward your undertone for a natural match.',
  };
}

/**
 * Build the recommendation block for a skin tone:
 *   { summary, recommended: [{ role, name, hex, why }], avoid: [{ name, hex, why }], avoidSummary }
 */
export function buildColorRecommendations({ lab, undertoneType, toneLabel }) {
  const palette = UNDERTONE_PALETTES[undertoneType] || UNDERTONE_PALETTES['balanced-neutral'];
  return {
    summary: palette.summary,
    recommended: [foundationMatchShade(lab, undertoneType, toneLabel), ...palette.recommended],
    avoid: palette.avoid,
    avoidSummary: palette.avoidSummary,
  };
}

/**
 * Full analysis for a CIELAB skin colour — the single entry point used by the
 * scan result and the host snapshot:
 *   lab, rgb, hex, chroma, hue, ita, toneLevel, toneLabel, undertone,
 *   undertoneType, undertoneLabel, undertoneReason, recommendations
 */
export function analyzeSkinLab(lab) {
  const cleanLab = {
    L: round(clamp(Number(lab?.L) || 0, 0, 100), 2),
    a: round(Number(lab?.a) || 0, 2),
    b: round(Number(lab?.b) || 0, 2),
  };
  const ita = individualTypologyAngle(cleanLab);
  const tone = classifyIta(ita);
  const undertoneInfo = classifyUndertone(cleanLab);
  const rgb = labToRgb(cleanLab);
  return {
    lab: cleanLab,
    rgb,
    hex: rgbToHex(rgb),
    chroma: round(chromaC(cleanLab), 2),
    hue: round(hueAngleDeg(cleanLab), 2),
    ita: round(ita, 2),
    toneLevel: tone.id,
    toneLabel: tone.label,
    undertone: undertoneInfo.undertone,
    undertoneType: undertoneInfo.undertoneType,
    undertoneLabel: undertoneInfo.undertoneLabel,
    undertoneReason: undertoneInfo.reason,
    recommendations: buildColorRecommendations({
      lab: cleanLab,
      undertoneType: undertoneInfo.undertoneType,
      toneLabel: tone.label,
    }),
  };
}

