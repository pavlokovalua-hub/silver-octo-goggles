// Pure colour helpers for the widget's own dataset + host colour API.
// Product matching (which shade belongs to a detected skin tone) lives in
// aura-atelier — the widget only parses / normalizes colours.

// ─────── RGB-парсинг ───────
export function rgbStrToHex(rgbStr) {
  const match = rgbStr.match(/rgb\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/);
  if (!match) return '#000000';
  const r = parseInt(match[1]);
  const g = parseInt(match[2]);
  const b = parseInt(match[3]);
  return '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
}

export function getLastDigits(sku) {
  return sku.slice(-3);
}

// ─────── hex → RGB з кешем ───────
const _hexRgbCache = new Map();

export function hexToRgb(hex) {
  if (typeof hex !== 'string') return null;
  const cached = _hexRgbCache.get(hex);
  if (cached) return cached;
  const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex.trim());
  if (!result) return null;
  const rgb = {
    r: parseInt(result[1], 16),
    g: parseInt(result[2], 16),
    b: parseInt(result[3], 16),
  };
  if (_hexRgbCache.size > 100) _hexRgbCache.clear();
  _hexRgbCache.set(hex, rgb);
  return rgb;
}

/** { r, g, b } → `#rrggbb` (components are clamped to 0–255). */
export function rgbToHex(rgb) {
  if (!rgb || typeof rgb !== 'object') return null;
  const clamp = (v) => Math.max(0, Math.min(255, Math.round(Number(v) || 0)));
  return '#' + [clamp(rgb.r), clamp(rgb.g), clamp(rgb.b)].map((v) => v.toString(16).padStart(2, '0')).join('');
}

// ─────── Host colour API: target names → widget layers ───────
// Accepted targets (case-insensitive; `lip_gloss`, `LipGloss`, `lip-gloss` all work):
//   skin / foundation / face → foundation
//   lips / lip / lipstick    → lipstick
//   blush / cheeks           → blush
//   liner / lipliner         → lipliner
//   gloss / lipgloss         → lipGloss
export const COLOR_TARGET_LAYERS = {
  skin: 'foundation',
  foundation: 'foundation',
  face: 'foundation',
  lips: 'lipstick',
  lip: 'lipstick',
  lipstick: 'lipstick',
  blush: 'blush',
  cheeks: 'blush',
  cheek: 'blush',
  liner: 'lipliner',
  lipliner: 'lipliner',
  'lip-liner': 'lipliner',
  gloss: 'lipGloss',
  lipgloss: 'lipGloss',
  'lip-gloss': 'lipGloss',
};

/** Normalize a target name (`"Lips"`, `"lip_gloss"`, `"LipGloss"`) → widget layer key. */
export function resolveColorTarget(target) {
  if (typeof target !== 'string') return null;
  const normalized = target
    .trim()
    .replace(/([a-z])([A-Z])/g, '$1-$2')
    .toLowerCase()
    .replace(/[\s_]+/g, '-');
  return COLOR_TARGET_LAYERS[normalized] || COLOR_TARGET_LAYERS[normalized.replace(/-/g, '')] || null;
}

/** Accept `#rgb`, `#rrggbb` (with or without `#`) and `rgb(r, g, b)` → lowercase `#rrggbb` or null. */
export function normalizeColor(value) {
  if (typeof value !== 'string') return null;
  const input = value.trim();
  if (!input) return null;

  const rgbMatch = input.match(
    /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*[\d.]+\s*)?\)$/i,
  );
  if (rgbMatch) {
    const rgb = { r: Number(rgbMatch[1]), g: Number(rgbMatch[2]), b: Number(rgbMatch[3]) };
    if (rgb.r > 255 || rgb.g > 255 || rgb.b > 255) return null;
    return rgbToHex(rgb);
  }

  const raw = input.replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(raw)) {
    return '#' + raw.split('').map((ch) => ch + ch).join('').toLowerCase();
  }
  if (/^[0-9a-f]{6}$/i.test(raw)) return '#' + raw.toLowerCase();
  return null;
}
