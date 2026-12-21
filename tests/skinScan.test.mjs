import assert from 'node:assert/strict';
import { hexToRgb, rgbToHex } from '../src/foundationMath.js';
import {
  D65_WHITE,
  UNDERTONE_PALETTES,
  analyzeSkinLab,
  buildColorRecommendations,
  classifyIta,
  classifyUndertone,
  individualTypologyAngle,
  labToRgb,
  linearToSrgb,
  rgbToLab,
  rgbToXyz,
  srgbToLinear,
} from '../src/skinColorimetry.js';
import {
  CENTER_YAW_THRESHOLD,
  ILLUMINATION,
  POSE_STABILITY_FRAMES,
  SCAN_SAMPLE_INTERVAL_MS,
  SCAN_SAMPLES_PER_PHASE,
  SKIN_CHEEK_LEFT,
  SKIN_CHEEK_RIGHT,
  SKIN_FOREHEAD,
  TURN_YAW_MIN,
  YAW_JUMP_THRESHOLD,
  createSkinScanSession,
  estimateFaceBox,
  estimateHeadPose,
  estimateHeadYaw,
  evaluateIllumination,
  finalizeScanBuffers,
  getRoiRects,
  isYawInPhase,
  sampleFrameSkin,
  sampleRegionColor,
} from '../src/skinScan.js';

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
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);

/* ── CIELAB ─────────────────────────────────────────────────────────────── */

check('CIELAB: sRGB white → L*≈100, a*/b*≈0', () => {
  const lab = rgbToLab({ r: 255, g: 255, b: 255 });
  near(lab.L, 100, 0.05);
  near(lab.a, 0, 0.05);
  near(lab.b, 0, 0.05);
});
check('CIELAB: sRGB red matches the standard D65 values (53.24, 80.09, 67.20)', () => {
  const lab = rgbToLab({ r: 255, g: 0, b: 0 });
  near(lab.L, 53.24, 0.15);
  near(lab.a, 80.09, 0.3);
  near(lab.b, 67.2, 0.3);
});
check('CIELAB: forward → inverse round-trips sRGB within rounding', () => {
  for (const rgb of [
    { r: 216, g: 169, b: 136 },
    { r: 140, g: 89, b: 66 },
    { r: 243, g: 207, b: 179 },
    { r: 28, g: 28, b: 40 },
  ]) {
    const back = labToRgb(rgbToLab(rgb));
    assert.ok(Math.abs(back.r - rgb.r) <= 1, `r ${back.r} vs ${rgb.r}`);
    assert.ok(Math.abs(back.g - rgb.g) <= 1, `g ${back.g} vs ${rgb.g}`);
    assert.ok(Math.abs(back.b - rgb.b) <= 1, `b ${back.b} vs ${rgb.b}`);
  }
});

/* ── ITA° ───────────────────────────────────────────────────────────────── */

check('ITA°: atan2(L*−50, b*) in degrees', () => {
  near(individualTypologyAngle({ L: 74, a: 10, b: 24 }), 45, 1e-9);
  near(individualTypologyAngle({ L: 42, a: 12, b: 24 }), (Math.atan2(-8, 24) * 180) / Math.PI, 1e-9);
});
check('ITA° depth scale thresholds', () => {
  assert.equal(classifyIta(70).label, 'Very light');
  assert.equal(classifyIta(50).label, 'Light');
  assert.equal(classifyIta(30).label, 'Intermediate');
  assert.equal(classifyIta(20).label, 'Tan');
  assert.equal(classifyIta(0).label, 'Brown');
  assert.equal(classifyIta(-40).label, 'Deep');
});

/* ── Undertone + type ───────────────────────────────────────────────────── */

check('undertone classification on the four design swatches', () => {
  const cases = [
    ['#DFB6A5', 'Cool', 'rosy-cool'],
    ['#D8A988', 'Olive', 'warm-olive'],
    ['#C69274', 'Warm', 'peachy-warm'],
    ['#8C5942', 'Neutral', 'balanced-neutral'],
  ];
  for (const [hex, undertone, type] of cases) {
    const info = classifyUndertone(rgbToLab(hexToRgb(hex)));
    assert.equal(info.undertone, undertone, `${hex} undertone`);
    assert.equal(info.undertoneType, type, `${hex} type`);
    assert.ok(info.reason.length > 10);
  }
});

/* ── Recommendations ────────────────────────────────────────────────────── */

check('colour recommendations: foundation + 3 shades + avoid list with reasons', () => {
  const lab = rgbToLab(hexToRgb('#D8A988'));
  const analysis = analyzeSkinLab(lab);
  const rec = analysis.recommendations;
  assert.equal(analysis.undertoneType, 'warm-olive');
  assert.ok(rec.summary.length > 10);
  assert.equal(rec.recommended[0].role, 'Foundation');
  assert.equal(rec.recommended.length, 4);
  assert.ok(rec.avoid.length >= 2);
  for (const item of [...rec.recommended, ...rec.avoid]) {
    assert.match(item.hex, /^#[0-9a-f]{6}$/);
    assert.ok(item.why.length > 8);
  }
  assert.ok(rec.avoidSummary.length > 10);
  assert.ok(analysis.ita > 40 && analysis.toneLabel === 'Light');
  assert.match(analysis.hex, /^#[0-9a-f]{6}$/);
});
check('colour recommendations: every undertone type has a palette', () => {
  for (const type of ['golden-warm', 'peachy-warm', 'rosy-cool', 'balanced-neutral', 'neutral-olive', 'warm-olive']) {
    const rec = buildColorRecommendations({ lab: { L: 60, a: 12, b: 24 }, undertoneType: type, toneLabel: 'Tan' });
    assert.ok(rec.recommended.length >= 4, type);
    assert.ok(rec.avoid.length >= 2, type);
  }
});

/* ── Yaw (mirror-aware) ─────────────────────────────────────────────────── */

const LANDMARK_COUNT = 468;

function makeLandmarks({ yaw = 0, mirror = false } = {}) {
  const lm = Array.from({ length: LANDMARK_COUNT }, () => ({ x: 0.5, y: 0.5 }));
  lm[234] = { x: 0.2, y: 0.5 }; // face contour edge
  lm[454] = { x: 0.8, y: 0.5 };
  lm[1] = { x: 0.5 + yaw * 0.6, y: 0.5 }; // nose tip shifts with yaw (width 0.6)
  lm[152] = { x: 0.5, y: 0.86 }; // chin (face box bottom)

  SKIN_FOREHEAD.forEach((idx, i) => {
    lm[idx] = { x: 0.42 + (i / (SKIN_FOREHEAD.length - 1)) * 0.16, y: 0.3 + (i % 2) * 0.08 };
  });
  SKIN_CHEEK_LEFT.forEach((idx, i) => {
    lm[idx] = { x: 0.34 + (i / (SKIN_CHEEK_LEFT.length - 1)) * 0.08, y: 0.55 + (i % 2) * 0.1 };
  });
  SKIN_CHEEK_RIGHT.forEach((idx, i) => {
    lm[idx] = { x: 0.58 + (i / (SKIN_CHEEK_RIGHT.length - 1)) * 0.08, y: 0.55 + (i % 2) * 0.1 };
  });

  if (mirror) {
    for (const pt of lm) pt.x = 1 - pt.x;
  }
  return lm;
}

function makePixels(width, height, rgb) {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    pixels[i * 4] = rgb.r;
    pixels[i * 4 + 1] = rgb.g;
    pixels[i * 4 + 2] = rgb.b;
    pixels[i * 4 + 3] = 255;
  }
  return pixels;
}

check("yaw: + is the user's own left, and isMirrored flips a mirrored frame back", () => {
  near(estimateHeadYaw(makeLandmarks({ yaw: 0 }), false), 0, 1e-9);
  near(estimateHeadYaw(makeLandmarks({ yaw: 0.25 }), false), 0.25, 1e-9);
  near(estimateHeadYaw(makeLandmarks({ yaw: -0.25 }), false), -0.25, 1e-9);
  // A mirrored frame puts the nose on the other side: isMirrored restores the
  // physical "turn left = positive yaw" convention.
  near(estimateHeadYaw(makeLandmarks({ yaw: 0.25, mirror: true }), true), 0.25, 1e-9);
  near(estimateHeadYaw(makeLandmarks({ yaw: 0.25, mirror: true }), false), -0.25, 1e-9);
  const pose = estimateHeadPose(makeLandmarks({ yaw: 0.4 }), false);
  assert.ok(pose.faceWidth > 0.5 && pose.faceWidth < 0.7);
});

check('phase ranges: center threshold, turn min/max and direction', () => {
  assert.equal(isYawInPhase('center', 0), true);
  assert.equal(isYawInPhase('center', CENTER_YAW_THRESHOLD - 0.01), true);
  assert.equal(isYawInPhase('center', CENTER_YAW_THRESHOLD + 0.01), false);
  assert.equal(isYawInPhase('left', TURN_YAW_MIN), true);
  assert.equal(isYawInPhase('left', 0.35), true);
  assert.equal(isYawInPhase('left', -0.35), false);
  assert.equal(isYawInPhase('right', -TURN_YAW_MIN), true);
  assert.equal(isYawInPhase('right', -0.35), true);
  assert.equal(isYawInPhase('right', 0.35), false);
  assert.equal(isYawInPhase('left', 0.8), false);
  assert.equal(isYawInPhase('right', -0.8), false);
});

/* ── ROI + trimmed sampling ─────────────────────────────────────────────── */

check('ROI rects: forehead + cheeks are safe interior boxes and follow the turn', () => {
  const width = 320;
  const height = 240;
  const centered = getRoiRects(makeLandmarks({ yaw: 0 }), width, height);
  for (const name of ['forehead', 'leftCheek', 'rightCheek']) {
    const r = centered[name];
    assert.ok(r, `${name} exists`);
    assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= width && r.y + r.h <= height, `${name} in bounds`);
    assert.ok(r.w >= 4 && r.h >= 4, `${name} has size`);
  }

  // Turn to the user's left (nose toward +x): the +x cheek is the far side.
  const turned = getRoiRects(makeLandmarks({ yaw: 0.45 }), width, height);
  assert.ok(turned.rightCheek.w < centered.rightCheek.w, 'far cheek narrows on a turn');
  assert.ok(turned.forehead.w <= centered.forehead.w, 'forehead narrows on a turn');
});

check('sampleRegionColor: trimmed mean rejects dark shadows and bright glare', () => {
  const width = 64;
  const height = 64;
  const pixels = makePixels(width, height, { r: 200, g: 150, b: 120 });
  const paint = (x0, x1, rgb) => {
    for (let y = 0; y < height; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const pos = (y * width + x) * 4;
        pixels[pos] = rgb.r;
        pixels[pos + 1] = rgb.g;
        pixels[pos + 2] = rgb.b;
      }
    }
  };
  paint(0, 5, { r: 5, g: 5, b: 5 }); // dark shadow block
  paint(58, 63, { r: 255, g: 255, b: 255 }); // specular glare block
  const sample = sampleRegionColor(pixels, width, height, { x: 0, y: 0, w: width, h: height });
  assert.ok(sample);
  assert.deepEqual(sample.rgb, { r: 200, g: 150, b: 120 });
  assert.ok(sample.shadowRatio > 0.05);
  assert.ok(sample.overexposedRatio > 0.05);
  assert.ok(sample.coverage > 0.5);
  assert.ok(sample.count >= 24);
});

check('sampleRegionColor: all-dark or blown-out ROI returns null', () => {
  assert.equal(
    sampleRegionColor(makePixels(32, 32, { r: 10, g: 10, b: 10 }), 32, 32, { x: 0, y: 0, w: 32, h: 32 }),
    null,
  );
  assert.equal(
    sampleRegionColor(makePixels(32, 32, { r: 255, g: 255, b: 255 }), 32, 32, { x: 0, y: 0, w: 32, h: 32 }),
    null,
  );
});

check('sampleFrameSkin combines ROIs in Lab and reports illumination', () => {
  const pixels = makePixels(320, 240, { r: 214, g: 170, b: 140 });
  const frame = sampleFrameSkin({
    pixels,
    width: 320,
    height: 240,
    landmarks: makeLandmarks({ yaw: 0 }),
  });
  assert.ok(frame);
  const expected = rgbToLab({ r: 214, g: 170, b: 140 });
  near(frame.lab.L, expected.L, 0.5);
  near(frame.lab.a, expected.a, 0.5);
  near(frame.lab.b, expected.b, 0.5);
  assert.equal(frame.lighting.uniform, true);
  assert.equal(frame.lighting.warning, null);
  assert.ok(frame.lighting.weights.forehead > 0);
});

/* ── Illumination weighting / warnings ───────────────────────────────────── */

const region = (rgb, extra = {}) => ({
  rgb,
  coverage: 0.9,
  overexposedRatio: 0,
  shadowRatio: 0,
  saturationRatio: 0,
  ...extra,
});

check('illumination: skewed side lighting lowers the dark region weight + warns', () => {
  const lighting = evaluateIllumination({
    forehead: region({ r: 214, g: 170, b: 140 }),
    leftCheek: region({ r: 214, g: 170, b: 140 }),
    rightCheek: region({ r: 80, g: 60, b: 50 }, { shadowRatio: 0.4 }),
  });
  assert.equal(lighting.skewed, true);
  assert.ok(lighting.warning && lighting.warning.toLowerCase().includes('uneven'));
  assert.ok(lighting.weights.rightCheek < lighting.weights.forehead);
  assert.ok(lighting.weights.leftCheek > lighting.weights.rightCheek);
  near(
    lighting.weights.forehead + lighting.weights.leftCheek + lighting.weights.rightCheek,
    1,
    1e-9,
  );
});

check('illumination: overexposure warns and clean lighting is uniform', () => {
  const over = evaluateIllumination({
    forehead: region({ r: 230, g: 200, b: 180 }, { overexposedRatio: ILLUMINATION.overexposedRatio + 0.1 }),
    leftCheek: region({ r: 230, g: 200, b: 180 }),
    rightCheek: region({ r: 230, g: 200, b: 180 }),
  });
  assert.equal(over.overexposed, true);
  assert.ok(over.warning.toLowerCase().includes('glare'));

  const clean = evaluateIllumination({
    forehead: region({ r: 214, g: 170, b: 140 }),
    leftCheek: region({ r: 214, g: 170, b: 140 }),
    rightCheek: region({ r: 214, g: 170, b: 140 }),
  });
  assert.equal(clean.uniform, true);
  assert.equal(clean.warning, null);
});

/* ── Scan session workflow ──────────────────────────────────────────────── */

function drivePhase(session, pixels, { yaw, startTime, untilPhase, mirror = false, maxFrames = 200 }) {
  let t = startTime;
  for (let i = 0; i < maxFrames; i += 1) {
    t += 16;
    session.tryFrame({
      landmarks: makeLandmarks({ yaw, mirror }),
      width: 320,
      height: 240,
      now: t,
      readPixels: () => pixels,
    });
    if (session.getState().phase === untilPhase) break;
  }
  return t;
}

check('scan session: center → left → right → completed, then reset/restart', () => {
  const pixels = makePixels(320, 240, { r: 214, g: 170, b: 140 });
  let completed = 0;
  let lastResult = null;
  const session = createSkinScanSession({
    samplesPerPhase: 4,
    onComplete: (result) => {
      completed += 1;
      lastResult = result;
    },
  });
  const started = session.start();
  assert.equal(started.phase, 'center');

  let t = 0;
  t = drivePhase(session, pixels, { yaw: 0, startTime: t, untilPhase: 'left' });
  assert.equal(session.getState().phase, 'left');
  assert.equal(session.getState().progress.center, 4);

  t = drivePhase(session, pixels, { yaw: 0.3, startTime: t, untilPhase: 'right' });
  assert.equal(session.getState().phase, 'right');
  assert.equal(session.getState().progress.left, 4);

  t = drivePhase(session, pixels, { yaw: -0.3, startTime: t, untilPhase: 'completed' });
  const done = session.getState();
  assert.equal(done.phase, 'completed');
  assert.equal(done.progress.right, 4);
  assert.equal(completed, 1);
  assert.ok(lastResult);
  assert.equal(lastResult.progress.center, 4);
  assert.equal(lastResult.progress.left, 4);
  assert.equal(lastResult.progress.right, 4);
  assert.equal(lastResult.undertone, 'Olive');
  assert.equal(lastResult.undertoneType, 'neutral-olive');
  assert.ok(Array.isArray(lastResult.recommendations.recommended));
  assert.ok(lastResult.lighting.score > 0);

  // Reset support: back to idle with empty buffers, then a fresh start works.
  session.reset();
  const idle = session.getState();
  assert.equal(idle.phase, 'idle');
  assert.deepEqual(idle.progress, { center: 0, left: 0, right: 0 });
  assert.equal(idle.result, null);
  assert.equal(session.isActive(), false);
  const restarted = session.start();
  assert.equal(restarted.phase, 'center');
  assert.equal(session.getState().progress.center, 0);
});

check('scan session: rejects jerks + noise, buffers only stable in-range frames', () => {
  const pixels = makePixels(320, 240, { r: 214, g: 170, b: 140 });
  let reads = 0;
  const session = createSkinScanSession({ samplesPerPhase: 3 });
  session.start();
  const readPixels = () => {
    reads += 1;
    return pixels;
  };
  const feed = (yaw, now) => {
    const lm = makeLandmarks({ yaw });
    return session.tryFrame({ landmarks: lm, width: 320, height: 240, now, readPixels });
  };

  feed(0, 16); // stability frame 1 → no sample
  assert.equal(reads, 0);
  feed(0, 32); // stable + interval OK → sample 1
  assert.equal(session.getState().progress.center, 1);
  assert.equal(reads, 1);

  // Sudden jerk (|Δyaw| = 0.6 > YAW_JUMP_THRESHOLD): never sampled, no pixel read.
  feed(0.6, 48);
  assert.equal(session.getState().progress.center, 1);
  assert.equal(reads, 1);

  // Jerk back to center, then two quiet frames + enough time → next sample.
  feed(0, 200);
  assert.equal(session.getState().progress.center, 1);
  feed(0, 216);
  assert.equal(session.getState().progress.center, 1);
  feed(0, 232);
  assert.equal(session.getState().progress.center, 2);
  assert.equal(reads, 2);

  // Out-of-range yaw (turned while still in the center phase) is not buffered.
  feed(0.3, 400); // jump from 0 → jerk guard
  feed(0.3, 416);
  feed(0.3, 432);
  assert.equal(session.getState().progress.center, 2);
  assert.ok(reads <= 3); // the stable out-of-range frame never reads pixels

  assert.ok(SCAN_SAMPLES_PER_PHASE >= 15 && SCAN_SAMPLES_PER_PHASE <= 25);
  assert.ok(POSE_STABILITY_FRAMES >= 2);
  assert.ok(SCAN_SAMPLE_INTERVAL_MS >= 50);
  assert.ok(YAW_JUMP_THRESHOLD > 0.2);
});

check('scan session: mirrored frames (isMirrored) still recognise Turn Left', () => {
  const pixels = makePixels(320, 240, { r: 214, g: 170, b: 140 });
  const session = createSkinScanSession({ samplesPerPhase: 2, isMirrored: true });
  session.start();
  let t = 0;
  // Raw frame is mirrored: the user's left turn lands on the -x side.
  t = drivePhase(session, pixels, { yaw: 0, startTime: t, untilPhase: 'left', mirror: true });
  assert.equal(session.getState().phase, 'left');
  t = drivePhase(session, pixels, { yaw: 0.3, startTime: t, untilPhase: 'right', mirror: true });
  assert.equal(session.getState().phase, 'right');
  t = drivePhase(session, pixels, { yaw: -0.3, startTime: t, untilPhase: 'completed', mirror: true });
  assert.equal(session.getState().phase, 'completed');
  assert.equal(session.getState().progress.left, 2);
});

check('scan session: discrete head direction (hysteresis) + slow face-frame follow', () => {
  const pixels = makePixels(320, 240, { r: 214, g: 170, b: 140 });
  const session = createSkinScanSession({ samplesPerPhase: 50 });
  session.start();
  const feed = (landmarks, now) => {
    session.tryFrame({ landmarks, width: 320, height: 240, now, readPixels: () => pixels });
    return session.getState();
  };

  const box = estimateFaceBox(makeLandmarks({ yaw: 0 }));
  assert.ok(box);
  assert.ok(Math.abs(box.cx - 0.5) < 1e-9);
  assert.ok(Math.abs(box.width - 0.6) < 1e-9);
  assert.ok(Math.abs(box.height - 0.48) < 1e-9);

  let state = feed(makeLandmarks({ yaw: 0 }), 10);
  assert.equal(state.direction, 'center');
  assert.ok(state.guide && Math.abs(state.guide.cx - 0.5) < 0.02);

  state = feed(makeLandmarks({ yaw: 0.2 }), 20);
  assert.equal(state.direction, 'left');
  state = feed(makeLandmarks({ yaw: 0.12 }), 30); // inside hysteresis band → stays left
  assert.equal(state.direction, 'left');
  state = feed(makeLandmarks({ yaw: 0.05 }), 40); // below exit → center
  assert.equal(state.direction, 'center');
  state = feed(makeLandmarks({ yaw: -0.2 }), 50);
  assert.equal(state.direction, 'right');
  state = feed(makeLandmarks({ yaw: -0.1 }), 60); // hysteresis → stays right
  assert.equal(state.direction, 'right');
  state = feed(makeLandmarks({ yaw: -0.04 }), 70);
  assert.equal(state.direction, 'center');

  // A sudden move closer: the frame eases toward the new size instead of jumping.
  const initialHeight = session.getState().guide.height;
  const closer = makeLandmarks({ yaw: 0 });
  closer[10] = { x: 0.5, y: 0.05 };
  closer[152] = { x: 0.5, y: 0.97 };
  const after = feed(closer, 80).guide.height;
  assert.ok(after > initialHeight, 'frame starts growing toward a closer face');
  assert.ok(after < initialHeight * 1.25, 'but only eases (deadband + slow EMA)');
});

check('finalizeScanBuffers: weighted aggregation drops Lab outliers', () => {
  const good = { lab: { L: 72, a: 12, b: 23 }, lighting: { score: 0.9, uniform: true, warning: null } };
  const outlier = { lab: { L: 20, a: 40, b: 5 }, lighting: { score: 0.9, uniform: true, warning: null } };
  const buffers = {
    center: [good, good, good, outlier],
    left: [good],
    right: [good],
  };
  const result = finalizeScanBuffers(buffers);
  assert.ok(result);
  assert.equal(result.progress.center, 4);
  assert.ok(result.sampleCount <= 6);
  near(result.lab.L, 72, 1.5);
  assert.equal(rgbToHex(labToRgb(result.lab)).length, 7);
});

/* ── Colour-science verification cases ─────────────────────────────────── */

check('colorimetry: sRGB transfer curve, D65 XYZ and gamma round-trip', () => {
  for (const v of [0, 5, 10, 11, 20, 64, 128, 200, 240, 255]) {
    near(linearToSrgb(srgbToLinear(v)), v, 1e-6);
  }
  // Linear segment ≤ 0.04045 vs power curve above it.
  near(srgbToLinear(10), 10 / 255 / 12.92, 1e-12);
  near(srgbToLinear(11), Math.pow((11 / 255 + 0.055) / 1.055, 2.4), 1e-12);
  // White = D65 reference white (0.95047, 1.00000, 1.08883 on 0–100).
  const white = rgbToXyz({ r: 255, g: 255, b: 255 });
  near(white.x, D65_WHITE.X, 0.02);
  near(white.y, D65_WHITE.Y, 0.02);
  near(white.z, D65_WHITE.Z, 0.02);
});

/* ── ROIs & illumination (darkening audit) ──────────────────────────────── */

check('sampleRegionColor: >15% shadow contamination is rejected, not averaged in', () => {
  const width = 100;
  const height = 40;
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const pos = (y * width + x) * 4;
      const c = x < 40 ? { r: 140, g: 110, b: 90 } : { r: 214, g: 170, b: 140 }; // 40% shadowed skin
      pixels[pos] = c.r;
      pixels[pos + 1] = c.g;
      pixels[pos + 2] = c.b;
      pixels[pos + 3] = 255;
    }
  }
  const sample = sampleRegionColor(pixels, width, height, { x: 0, y: 0, w: width, h: height });
  assert.ok(sample);
  assert.deepEqual(sample.rgb, { r: 214, g: 170, b: 140 });
  assert.ok(sample.shadowRatio > 0.35, 'shadow pixels must be counted as rejected');
  assert.ok(rgbToLab(sample.rgb).L > 72, 'L* must not be pulled down');
});

check('sampleRegionColor: transparent pixels (alpha < 128) are skipped', () => {
  const width = 32;
  const height = 32;
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    const transparent = i % 2 === 0;
    pixels[i * 4] = transparent ? 0 : 214;
    pixels[i * 4 + 1] = transparent ? 0 : 170;
    pixels[i * 4 + 2] = transparent ? 0 : 140;
    pixels[i * 4 + 3] = transparent ? 0 : 255;
  }
  const sample = sampleRegionColor(pixels, width, height, { x: 0, y: 0, w: width, h: height });
  assert.ok(sample);
  assert.deepEqual(sample.rgb, { r: 214, g: 170, b: 140 });
  assert.ok(sample.shadowRatio >= 0.45);

  const clear = new Uint8ClampedArray(width * height * 4); // all alpha 0
  assert.equal(sampleRegionColor(clear, width, height, { x: 0, y: 0, w: width, h: height }), null);
});

check('illumination: the well-lit region keeps its weight when two regions are shadowed', () => {
  const regionWith = (rgb, extra = {}) => ({
    rgb,
    coverage: 0.9,
    overexposedRatio: 0,
    shadowRatio: 0,
    saturationRatio: 0,
    ...extra,
  });
  const lighting = evaluateIllumination({
    forehead: regionWith({ r: 80, g: 60, b: 50 }, { shadowRatio: 0.3 }),
    leftCheek: regionWith({ r: 80, g: 60, b: 50 }, { shadowRatio: 0.3 }),
    rightCheek: regionWith({ r: 214, g: 170, b: 140 }),
  });
  assert.equal(lighting.skewed, true);
  assert.ok(lighting.weights.rightCheek > lighting.weights.forehead);
  assert.ok(lighting.weights.rightCheek > lighting.weights.leftCheek);
});

check('finalizeScanBuffers: shadowed majority frames do not drag the result darker', () => {
  const lit = { lab: rgbToLab({ r: 214, g: 170, b: 140 }), lighting: { score: 0.95, uniform: true, warning: null } };
  const dark = { lab: rgbToLab({ r: 150, g: 120, b: 100 }), lighting: { score: 0.95, uniform: true, warning: null } };
  const fin = finalizeScanBuffers({
    center: [lit, lit, dark, dark, dark, dark, dark],
    left: [lit],
    right: [lit],
  });
  assert.ok(fin);
  assert.ok(fin.lab.L > lit.lab.L - 4, `expected L* near the lit frames (${lit.lab.L.toFixed(1)}), got ${fin.lab.L}`);
  assert.ok(fin.lab.L > dark.lab.L + 8);
});

/* ── ITA / undertone edge cases & recommendation consistency ────────────── */

check('ITA°: non-positive b* stays inside the physical ±90° range', () => {
  const ita = individualTypologyAngle({ L: 70, a: 10, b: -3 });
  assert.ok(Number.isFinite(ita));
  assert.ok(ita >= -90 && ita <= 90);
  near(individualTypologyAngle({ L: 70, a: 10, b: 20 }), 45, 1e-9);
});

check('undertone: near-achromatic skin (low chroma) is neutral', () => {
  const info = classifyUndertone({ L: 60, a: 1, b: 7 });
  assert.equal(info.undertone, 'Neutral');
  assert.equal(info.undertoneType, 'balanced-neutral');
});

check('recommendations are derived from the final classified tone', () => {
  const analysis = analyzeSkinLab(rgbToLab(hexToRgb('#D8A988')));
  const rec = analysis.recommendations;
  const palette = UNDERTONE_PALETTES[analysis.undertoneType];
  assert.equal(rec.recommended[0].name, `${analysis.toneLabel} · ${analysis.undertoneLabel}`);
  assert.deepEqual(rec.avoid, palette.avoid);
  assert.equal(rec.recommended[1].name, palette.recommended[0].name);
  const foundationLab = rgbToLab(hexToRgb(rec.recommended[0].hex));
  assert.ok(Math.abs(foundationLab.L - analysis.lab.L) < 2.5, 'foundation swatch must track the measured L*');
  assert.ok(foundationLab.L >= analysis.lab.L - 1, 'no darkening step in the recommendation swatch');
});

check('scan session: poseInRange tells the UI when a head turn is still awaited', () => {
  const pixels = makePixels(320, 240, { r: 214, g: 170, b: 140 });
  const session = createSkinScanSession({ samplesPerPhase: 2 });
  session.start();
  const feed = (yaw, now) =>
    session.tryFrame({ landmarks: makeLandmarks({ yaw }), width: 320, height: 240, now, readPixels: () => pixels });

  // Center phase: facing the camera is in range, a turned head is not.
  let snap = feed(0, 16);
  assert.equal(snap.poseInRange, true);
  snap = feed(0.4, 32);
  assert.equal(snap.poseInRange, false);

  // Complete the center phase, then the head is still straight → left turn awaited.
  let time = 500;
  for (let i = 0; i < 40 && session.getState().phase !== 'left'; i += 1) {
    time += 100;
    feed(0, time);
  }
  assert.equal(session.getState().phase, 'left');
  snap = feed(0, time + 100);
  assert.equal(snap.poseInRange, false, 'phase left while facing the camera → pulse the left segment');
  // Turned far enough to the left → in range (the highlight stops).
  feed(0.3, time + 200);
  snap = feed(0.3, time + 300);
  assert.equal(snap.poseInRange, true);
  // Turned back to the center → the turn is awaited again.
  snap = feed(0, time + 400);
  assert.equal(snap.poseInRange, false);
  // Idle snapshot keeps the field for the UI.
  session.reset();
  assert.equal(session.getState().poseInRange, false);
});

console.log(`\n${passed} checks passed`);

