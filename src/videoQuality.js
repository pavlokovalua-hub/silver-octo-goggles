/**
 * Video exposure / grain analysis for the live try-on.
 *
 * The widget must not draw makeup layers on a dark or noisy (high-ISO) feed —
 * the result would misrepresent the product on the face. `analyzeVideoQuality`
 * measures, over the face-masked region (face oval + forehead):
 *   - mean luminance and the ratio of dark pixels below `darkPixelLuminance`
 *     (insufficient light),
 *   - mean local luminance gradient on a coarse grid over the face
 *     (sensor grain / high-ISO noise).
 *
 * `createLightingGuard` turns per-check verdicts into a stable warning flag:
 * bad light raises it immediately, and a few consecutive clean checks are
 * required before makeup is shown again, so the overlay cannot flicker back on
 * between noisy checks while the lighting is still poor.
 */

/** Exposure / grain thresholds shared by the widget and its tests. */
export const VIDEO_QUALITY = {
  /** Grid step (px) of the grain sampler. */
  blockSize: 4,
  /** Pixels darker than this count as underexposed. */
  darkPixelLuminance: 120,
  /** Share of underexposed face pixels that marks the feed as too dark. */
  darkPixelRatio: 0.28,
  /** Mean face luminance below this marks the feed as too dark. */
  meanLuminanceMin: 125,
  /** Mean local luminance gradient above this marks the feed as too grainy. */
  noiseGradientMax: 6.5,
  /** Minimum number of grid samples needed before the grain check participates. */
  minNoiseSamples: 20,
};

/** Consecutive clean checks required before the lighting warning clears. */
export const GOOD_CHECKS_TO_CLEAR = 3;

/** How often the video quality is re-checked (in processed frames). */
export const QUALITY_CHECK_INTERVAL_FRAMES = 10;

const EMPTY_METRICS = {
  totalPixels: 0,
  meanLuminance: 0,
  darkRatio: 0,
  meanGradient: 0,
  sampleCount: 0,
  hasDarkness: false,
  hasNoise: false,
  poorLighting: false,
};

/**
 * Measure the masked face region of one RGBA frame.
 *
 * @param {object} input
 * @param {Uint8ClampedArray} input.frameData RGBA pixels of the (downscaled) frame.
 * @param {Uint8ClampedArray} input.maskData  RGBA pixels of the face mask (alpha > 128 = face).
 * @param {number} input.width
 * @param {number} input.height
 */
export function analyzeVideoQuality({
  frameData,
  maskData,
  width,
  height,
  blockSize = VIDEO_QUALITY.blockSize,
  darkPixelLuminance = VIDEO_QUALITY.darkPixelLuminance,
  darkPixelRatio = VIDEO_QUALITY.darkPixelRatio,
  meanLuminanceMin = VIDEO_QUALITY.meanLuminanceMin,
  noiseGradientMax = VIDEO_QUALITY.noiseGradientMax,
  minNoiseSamples = VIDEO_QUALITY.minNoiseSamples,
} = {}) {
  if (!frameData || !maskData || !(width > 1) || !(height > 1)) return { ...EMPTY_METRICS };

  const count = width * height;
  const lums = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    const idx = i * 4;
    lums[i] = 0.299 * frameData[idx] + 0.587 * frameData[idx + 1] + 0.114 * frameData[idx + 2];
  }

  let totalPixels = 0;
  let darkPixels = 0;
  let lumSum = 0;
  let gradientSum = 0;
  let sampleCount = 0;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = y * width + x;
      if (maskData[i * 4 + 3] <= 128) continue;

      totalPixels += 1;
      const luminance = lums[i];
      lumSum += luminance;
      if (luminance < darkPixelLuminance) darkPixels += 1;

      // Coarse grid across the face: mean absolute luminance difference to the
      // 8 masked neighbours (grain / high-ISO noise).
      if (x % blockSize !== 0 || y % blockSize !== 0) continue;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) continue;

      let localDiff = 0;
      let localCount = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if (dy === 0 && dx === 0) continue;
          const ni = (y + dy) * width + (x + dx);
          if (maskData[ni * 4 + 3] <= 128) continue;
          localDiff += Math.abs(luminance - lums[ni]);
          localCount += 1;
        }
      }
      if (localCount > 0) {
        gradientSum += localDiff / localCount;
        sampleCount += 1;
      }
    }
  }

  if (totalPixels === 0) return { ...EMPTY_METRICS };

  const meanLuminance = lumSum / totalPixels;
  const darkRatio = darkPixels / totalPixels;
  const meanGradient = sampleCount > 0 ? gradientSum / sampleCount : 0;
  const hasDarkness = darkRatio > darkPixelRatio || meanLuminance < meanLuminanceMin;
  const hasNoise = sampleCount >= minNoiseSamples && meanGradient > noiseGradientMax;
  const poorLighting = hasDarkness || hasNoise;

  return {
    totalPixels,
    meanLuminance: Math.round(meanLuminance * 10) / 10,
    darkRatio: Math.round(darkRatio * 1000) / 1000,
    meanGradient: Math.round(meanGradient * 10) / 10,
    sampleCount,
    hasDarkness,
    hasNoise,
    poorLighting,
  };
}

/**
 * Hysteresis for the lighting warning:
 *   - a bad check raises the warning immediately (makeup overlays stop),
 *   - while the warning is on, `goodChecksToClear` consecutive clean checks are
 *     required before makeup is shown again.
 */
export function createLightingGuard({ goodChecksToClear = GOOD_CHECKS_TO_CLEAR } = {}) {
  let warning = false;
  let goodStreak = 0;
  const needed = Math.max(1, Math.round(goodChecksToClear));

  return {
    isWarning: () => warning,
    update(isBadQuality) {
      if (isBadQuality) {
        warning = true;
        goodStreak = 0;
      } else if (warning) {
        goodStreak += 1;
        if (goodStreak >= needed) {
          warning = false;
          goodStreak = 0;
        }
      }
      return warning;
    },
    reset() {
      warning = false;
      goodStreak = 0;
      return warning;
    },
  };
}
