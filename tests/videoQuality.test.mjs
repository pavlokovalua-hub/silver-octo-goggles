import assert from 'node:assert/strict';
import {
  GOOD_CHECKS_TO_CLEAR,
  QUALITY_CHECK_INTERVAL_FRAMES,
  VIDEO_QUALITY,
  analyzeVideoQuality,
  createLightingGuard,
} from '../src/videoQuality.js';

let passed = 0;
const check = (name, fn) => {
  try {
    fn();
    passed += 1;
    console.log('PASS —', name);
  } catch (error) {
    console.log('FAIL —', name, '\n   ', error.message);
    process.exitCode = 1;
  }
};

const W = 40;
const H = 40;

/** RGBA frame + mask where every pixel (alpha 255) is the face. */
function makeFrame(base, jitter = 0, maskAll = true) {
  const frameData = new Uint8ClampedArray(W * H * 4);
  const maskData = new Uint8ClampedArray(W * H * 4);
  let seed = 12345;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff - 0.5;
  };
  for (let i = 0; i < W * H; i += 1) {
    const noise = jitter ? Math.round(rand() * jitter * 2) : 0;
    const v = Math.max(0, Math.min(255, base + noise));
    frameData[i * 4] = v;
    frameData[i * 4 + 1] = v;
    frameData[i * 4 + 2] = v;
    frameData[i * 4 + 3] = 255;
    maskData[i * 4 + 3] = maskAll ? 255 : 0;
  }
  return { frameData, maskData, width: W, height: H };
}

check('quality: a bright, even face feed is clean', () => {
  const m = analyzeVideoQuality(makeFrame(180));
  assert.equal(m.totalPixels, W * H);
  assert.equal(m.meanLuminance, 180);
  assert.equal(m.hasDarkness, false);
  assert.equal(m.hasNoise, false);
  assert.equal(m.poorLighting, false);
});

check('quality: a dark face feed is rejected by mean luminance / dark ratio', () => {
  const m = analyzeVideoQuality(makeFrame(80));
  assert.ok(m.meanLuminance < VIDEO_QUALITY.meanLuminanceMin);
  assert.equal(m.hasDarkness, true);
  assert.equal(m.poorLighting, true);
});

check('quality: a dim but not black face feed still trips the exposure floor', () => {
  // Just below the mean-luminance floor → still underexposed.
  const dim = analyzeVideoQuality(makeFrame(VIDEO_QUALITY.meanLuminanceMin - 10));
  assert.equal(dim.hasDarkness, true, 'mean just below meanLuminanceMin must warn');
  // Comfortably above the floor (and above darkPixelLuminance) → clean exposure.
  const bright = analyzeVideoQuality(makeFrame(VIDEO_QUALITY.darkPixelLuminance + 30));
  assert.equal(bright.hasDarkness, false);
});

check('quality: grainy (high-ISO) feed is detected by the face-grid gradient', () => {
  const clean = analyzeVideoQuality(makeFrame(180, 1));
  // Jitter large enough that the mean gradient clears `noiseGradientMax`
  // while the base luminance stays above the exposure floor.
  const grainy = analyzeVideoQuality(makeFrame(180, 30));
  assert.ok(grainy.sampleCount >= VIDEO_QUALITY.minNoiseSamples, `samples ${grainy.sampleCount}`);
  assert.ok(grainy.meanGradient > clean.meanGradient);
  assert.ok(grainy.meanGradient > VIDEO_QUALITY.noiseGradientMax);
  assert.equal(grainy.hasNoise, true);
  assert.equal(grainy.poorLighting, true);
  assert.equal(clean.hasNoise, false);
  assert.equal(clean.poorLighting, false);
});

check('quality: no face mask pixels → no verdict (never warns without a face)', () => {
  const m = analyzeVideoQuality(makeFrame(50, 0, false));
  assert.equal(m.totalPixels, 0);
  assert.equal(m.poorLighting, false);
  assert.equal(analyzeVideoQuality().poorLighting, false);
});

check('guard: warning raises immediately and needs consecutive clean checks to clear', () => {
  assert.equal(GOOD_CHECKS_TO_CLEAR, 3);
  const guard = createLightingGuard();
  assert.equal(guard.isWarning(), false);
  assert.equal(guard.update(true), true);

  // A single clean check must not flip the overlay back on (no flicker).
  assert.equal(guard.update(false), true);
  assert.equal(guard.isWarning(), true);
  // Interleaved bad check resets the clean streak.
  assert.equal(guard.update(true), true);
  assert.equal(guard.update(false), true);
  assert.equal(guard.update(false), true);
  assert.equal(guard.isWarning(), true);
  assert.equal(guard.update(false), false);
  assert.equal(guard.isWarning(), false);

  // Warning off + clean stays off; a later bad check re-raises it.
  assert.equal(guard.update(false), false);
  assert.equal(guard.update(true), true);
  assert.equal(guard.reset(), false);
  assert.equal(guard.isWarning(), false);
});

check('quality check runs several times per second, not once per burst of frames', () => {
  assert.ok(QUALITY_CHECK_INTERVAL_FRAMES <= 10);
});

console.log(`\n${passed} checks passed`);
