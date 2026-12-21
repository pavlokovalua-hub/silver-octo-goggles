// ═══════════════════════════════════════════════════════════════════════
//  Skin scan tuning — SINGLE SOURCE OF TRUTH for every threshold the
//  three-phase scan uses (pose gating, ROI sampling, lighting quality,
//  warning copy). Edit values here; `skinScan.js` only reads them.
//  Every threshold is re-exported from `skinScan.js` under its historical
//  name, so existing imports / tests keep working.
// ═══════════════════════════════════════════════════════════════════════

// ── Head-pose gating (normalized yaw: nose offset ÷ face width) ──────────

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
  left: { title: 'Turn left', prompt: 'Turn slightly to the left' },
  right: { title: 'Turn right', prompt: 'Turn slightly to the right' },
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

// ── ROI sampling (luminance of 0–255 sRGB, relative band multipliers) ────

/** Defaults for `sampleRegionColor()`; override per call via `options`. */
export const ROI_SAMPLE = {
  /** Luminance below this is dropped (very deep skin tones still clear it). */
  minLuminance: 30,
  /** Luminance above this is dropped (blown whites). */
  maxLuminance: 235,
  /** Percentile of the ROI luminance histogram used as the skin-cluster anchor. */
  anchorPercentile: 0.6,
  /** Pixels below `anchor × bandLow` (shadows, brows, hair) are dropped. */
  bandLow: 0.82,
  /** Pixels above `anchor × bandHigh` (specular glare) are dropped. */
  bandHigh: 1.24,
  /** Minimum surviving pixels for the ROI to be usable. */
  minPixels: 24,
  /** Any channel at or above this counts as clipped / saturated. */
  saturatedChannel: 250,
  /** Pixels with alpha below this are ignored (transparent). */
  minAlpha: 128,
};

// ── Lighting quality (illumination warnings) ─────────────────────────────
//
// These thresholds decide when the scan HUD shows
//   "Bright glare — soften the light"          (overexposed)
//   "Uneven light — face an even light source" (skewed)
// Raise values to make the warnings *less* sensitive (show them only in
// worse conditions); lower them to be stricter.
// All L* values are CIELAB lightness (0 black … 100 white); all ratios are
// shares of pixels inside one ROI.
export const ILLUMINATION = Object.freeze({
  /** Overexposed: share of clipped-highlight pixels rejected in any ROI. */
  overexposedRatio: 0.60,
  /** Overexposed: share of pixels with a clipped channel (saturationRatio). */
  saturationRatio: 0.40,
  /** Overexposed: brightest region lighter than this L* (near-white). */
  maxBrightnessL: 98,
  /** Overexposed: brightest clean ROI above this L* is excluded from the weight reference. */
  cleanLightnessCap: 94,
  /** Skewed (uneven): max L* − min L* across the usable ROIs above this. */
  maxSpreadL: 28,
  /** Skewed: at least this many usable ROIs are required before it can fire. */
  minRegionsForSkew: 2,
  /** Weight model: glare ratio is scaled by this into [0, 1]. */
  glareWeight: 2.5,
  /** Weight model: shadow ratio is scaled by this into [0, 1]. */
  shadowWeight: 1.5,
  /** Weight model: how much a region's weight shrinks per unit of glare (0–1). */
  glarePenalty: 0.8,
  /** Weight model: how much a region's weight shrinks per unit of shadow (0–1). */
  shadowPenalty: 0.7,
  /** Weight model: lower bound of a region's weight. */
  minRegionWeight: 0.05,
  /** Weight model: L* margin (above the brightest clean region) used for the balance falloff. */
  balanceMarginL: 12,
  /** Quality score: spread divisor — a spread of this many L* collapses the score to 0. */
  scoreSpreadScale: 32,
  /** Quality score: multiplier applied when the frame is overexposed. */
  overexposedScoreFactor: 0.55,
  /** Quality score: coverage contribution floor (0.55 + 0.45 × coverage). */
  coverageFloor: 0.55,
  /** Quality score: coverage contribution weight (1 − floor). */
  coverageGain: 0.45,
  /** `uniform` flag requires a frame score of at least this. */
  uniformScoreThreshold: 0.5,
});

/** User-facing warning copy for the lighting states. */
export const ILLUMINATION_WARNINGS = Object.freeze({
  overexposed: 'Bright glare — soften the light',
  skewed: 'Uneven light — face an even light source',
  noUsableSkin: 'No usable skin — look straight in even light',
});

// ── Live-feed quality guard (exposure / high-ISO grain) ──────────────────
//
// Thresholds for the video-quality check that gates makeup overlays on a dark
// or noisy feed (see `videoQuality.js`). Pixel luminance is 0–255 sRGB.
export const VIDEO_QUALITY = Object.freeze({
  /** Grid step (px) of the grain sampler. */
  blockSize: 4,
  /** Pixels darker than this count as underexposed. */
  darkPixelLuminance: 125,
  /** A dark face is only reported when both the mean and a substantial share
   * of the pixels indicate low exposure. */
  darkPixelRatio: 0.55,
  /** Mean face luminance below this participates in darkness detection. */
  meanLuminanceMin: 120,
  /** Mean local luminance gradient above this marks the feed as too grainy.
   * Mobile cameras commonly have more local texture than desktop feeds. */
  noiseGradientMax: 32,
  /** Minimum number of grid samples needed before the grain check participates. */
  minNoiseSamples: 25,
});

/** Consecutive clean checks required before the lighting warning clears. */
export const GOOD_CHECKS_TO_CLEAR = 3;

/** How often the video quality is re-checked (in processed frames). */
export const QUALITY_CHECK_INTERVAL_FRAMES = 10;
