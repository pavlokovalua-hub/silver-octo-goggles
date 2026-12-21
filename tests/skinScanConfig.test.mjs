import assert from 'node:assert/strict';
import {
  ILLUMINATION,
  ILLUMINATION_WARNINGS,
  ROI_SAMPLE,
  VIDEO_QUALITY,
} from '../src/skinScanConfig.js';
import {
  ILLUMINATION as ILLUMINATION_REEXXPORT,
  ILLUMINATION_WARNINGS as WARNINGS_REEXPORT,
  evaluateIllumination,
  ROI_SAMPLE as ROI_SAMPLE_REEXPORT,
} from '../src/skinScan.js';
import { VIDEO_QUALITY as VIDEO_QUALITY_REEXPORT } from '../src/videoQuality.js';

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

check('config: skinScan / videoQuality modules re-export the same tuning objects', () => {
  assert.equal(ILLUMINATION_REEXXPORT, ILLUMINATION);
  assert.equal(WARNINGS_REEXPORT, ILLUMINATION_WARNINGS);
  assert.equal(ROI_SAMPLE_REEXPORT, ROI_SAMPLE);
  assert.equal(VIDEO_QUALITY_REEXPORT, VIDEO_QUALITY);
});

check('config: the two lighting warnings are driven by ILLUMINATION thresholds', () => {
  // Below maxSpreadL → no "uneven light" warning (clean daylight case).
  const even = evaluateIllumination({
    forehead: { rgb: { r: 214, g: 170, b: 140 }, coverage: 0.9, overexposedRatio: 0, shadowRatio: 0, saturationRatio: 0 },
    leftCheek: { rgb: { r: 214, g: 170, b: 140 }, coverage: 0.9, overexposedRatio: 0, shadowRatio: 0, saturationRatio: 0 },
    rightCheek: { rgb: { r: 214, g: 170, b: 140 }, coverage: 0.9, overexposedRatio: 0, shadowRatio: 0, saturationRatio: 0 },
  });
  assert.equal(even.skewed, false);
  assert.equal(even.warning, null);

  // Well past maxSpreadL → skewed warning is exactly the configured copy.
  const skewed = evaluateIllumination({
    forehead: { rgb: { r: 230, g: 200, b: 180 }, coverage: 0.9, overexposedRatio: 0, shadowRatio: 0, saturationRatio: 0 },
    leftCheek: { rgb: { r: 230, g: 200, b: 180 }, coverage: 0.9, overexposedRatio: 0, shadowRatio: 0, saturationRatio: 0 },
    rightCheek: { rgb: { r: 60, g: 45, b: 35 }, coverage: 0.9, overexposedRatio: 0, shadowRatio: 0.4, saturationRatio: 0 },
  });
  assert.equal(skewed.skewed, true);
  assert.equal(skewed.warning, ILLUMINATION_WARNINGS.skewed);

  // Glare above the configured ratios → exact overexposed copy.
  const glare = evaluateIllumination({
    forehead: { rgb: { r: 225, g: 190, b: 165 }, coverage: 0.9, overexposedRatio: ILLUMINATION.overexposedRatio + 0.1, shadowRatio: 0, saturationRatio: 0 },
    leftCheek: { rgb: { r: 225, g: 190, b: 165 }, coverage: 0.9, overexposedRatio: 0, shadowRatio: 0, saturationRatio: 0 },
    rightCheek: { rgb: { r: 225, g: 190, b: 165 }, coverage: 0.9, overexposedRatio: 0, shadowRatio: 0, saturationRatio: 0 },
  });
  assert.equal(glare.overexposed, true);
  assert.equal(glare.warning, ILLUMINATION_WARNINGS.overexposed);
});

check('config: glare / uneven thresholds are tolerant of ordinary daylight', () => {
  // A mild side-lit daylight face: small spread and a little clipped light
  // falloff must not raise either warning.
  const mild = evaluateIllumination({
    forehead: { rgb: { r: 222, g: 186, b: 160 }, coverage: 0.9, overexposedRatio: 0.12, shadowRatio: 0.05, saturationRatio: 0.05 },
    leftCheek: { rgb: { r: 214, g: 170, b: 140 }, coverage: 0.9, overexposedRatio: 0.05, shadowRatio: 0.05, saturationRatio: 0 },
    rightCheek: { rgb: { r: 196, g: 156, b: 128 }, coverage: 0.9, overexposedRatio: 0.05, shadowRatio: 0.1, saturationRatio: 0 },
  });
  assert.equal(mild.overexposed, false);
  assert.equal(mild.skewed, false);
  assert.equal(mild.warning, null);
  assert.equal(mild.uniform, true);
});

check('config: tolerance thresholds are frozen and explicit', () => {
  assert.equal(Object.isFrozen(ILLUMINATION), true);
  assert.equal(Object.isFrozen(ILLUMINATION_WARNINGS), true);
  assert.equal(Object.isFrozen(VIDEO_QUALITY), true);
  assert.ok(ILLUMINATION.overexposedRatio >= 0.60);
  assert.ok(ILLUMINATION.saturationRatio >= 0.40);
  assert.ok(ILLUMINATION.maxBrightnessL >= 98);
  assert.ok(ILLUMINATION.maxSpreadL >= 28);
});

check('config: ROI sampling defaults come from ROI_SAMPLE', () => {
  assert.equal(typeof ROI_SAMPLE.minLuminance, 'number');
  assert.equal(typeof ROI_SAMPLE.maxLuminance, 'number');
  assert.ok(ROI_SAMPLE.bandLow < 1 && ROI_SAMPLE.bandHigh > 1);
});

console.log(`\n${passed} checks passed`);
