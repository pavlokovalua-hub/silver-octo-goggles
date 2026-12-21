# Virtual Try‑On — Foundation, Blush, Lipstick & Lipliner

This is a browser‑based virtual makeup try‑on powered by [MediaPipe FaceMesh](https://github.com/google/mediapipe).  
The app detects a face from the camera and lets you apply foundation, blush, lipstick, lip liner, and gloss in real time.

**Live demo:**  
👉 [https://pavlokovalua-hub.github.io/silver-octo-goggles/](https://pavlokovalua-hub.github.io/silver-octo-goggles/)

---

## URL Parameters

You can pre‑select a specific product (sku) by adding a query parameter.  
When a product SKU is present, the tone picker shows three color zones:

| Zone | Meaning |
|------|---------|
| ✅ **Safe** | The exact selected tone |
| 🟢 **Green** | 2 tones before + 2 tones after – very likely to match |
| 🟡 **Unpredictable** | All other tones – may give unexpected results |

### `foundation-product-sku`

URL: `https://pavlokovalua-hub.github.io/silver-octo-goggles/?foundation-product-sku=212-660XX`

| SKU | Lightness |
|-----|-----------|
| 212-66005 | Lightest |
| 212-66010 | |
| 212-66015 | |
| 212-66020 | |
| 212-66025 | |
| 212-66030 | |
| … | … |
| 212-66250 | Deepest |

**Example:** [Open with foundation 212-66160](https://pavlokovalua-hub.github.io/silver-octo-goggles/?foundation-product-sku=212-66160)

### `blush-product-sku`

URL: `https://pavlokovalua-hub.github.io/silver-octo-goggles/?blush-product-sku=212-155XX`

| SKU | Name |
|-----|------|
| 212-15501 | Lady Marmalade |
| 212-15502 | Warmth |
| 212-15503 | Big Spender (default) |
| 212-15504 | … |
| 212-15505 | Isla Bonita |
| 212-15506 | Bootylish |

**Example:** [Open with blush Isla Bonita](https://pavlokovalua-hub.github.io/silver-octo-goggles/?blush-product-sku=212-15505)

### `lipstick-product-sku`

URL: `https://pavlokovalua-hub.github.io/silver-octo-goggles/?lipstick-product-sku=212-127XX`

| SKU | Name |
|-----|------|
| 212-12701 | William |
| 212-12702 | … |
| 212-12703 | Ariadna |
| 212-12704 | Bella |
| 212-12705 | … |
| 212-12716 | Betty |
| 212-12717 | Averie |

**Example:** [Open with lipstick Ariadna](https://pavlokovalua-hub.github.io/silver-octo-goggles/?lipstick-product-sku=212-12703)

### `recomended-foundation-sku`

This parameter creates a **single-product preview** — ideal when you have already selected a foundation shade for the user. When passed, all controls (blush, lipstick, lip liner pickers, auto-match button, settings) are **hidden** so the user can only see how the chosen foundation looks on their skin.

The parameter also disables drawing of blush, lipstick, and lip liner — only the foundation layer is rendered.

Usage:

```
https://pavlokovalua-hub.github.io/silver-octo-goggles/?recomended-foundation-sku=212-66160
```

| SKU | Lightness |
|-----|-----------|
| 212-66005 | Lightest |
| 212-66010 | |
| 212-66015 | |
| … | … |
| 212-66250 | Deepest |

**Example:** [Single-product view with foundation 212-66160](https://pavlokovalua-hub.github.io/silver-octo-goggles/?recomended-foundation-sku=212-66160)

This parameter can also be passed as an HTML attribute on the `<virtual-try-on>` custom element:

```html
<virtual-try-on recomended-foundation-sku="212-66160"></virtual-try-on>
```

---

### `lipliner-product-sku`

URL: `https://pavlokovalua-hub.github.io/silver-octo-goggles/?lipliner-product-sku=212-519XXX`

| SKU | Name |
|-----|------|
| 212-519050 | Aubergine (matte finish) |
| 212-519053 | Antique pink (matte finish) |
| 212-519072 | Bazooka (matte finish) |
| 212-519075 | Yummy (semi matte finish) |
| 212-519076 | Boo boo (matte finish) |

**Example:** [Open with lipliner Aubergine](https://pavlokovalua-hub.github.io/silver-octo-goggles/?lipliner-product-sku=212-519050)

---

### `skin-scan-first` — start with skin tone detection

URL: `https://pavlokovalua-hub.github.io/silver-octo-goggles/?skin-scan-first=1`

(The value `1`, `true`, `yes` or an empty value all enable it; omit the parameter to keep the default UI.)

When enabled (and not in single-product preview), the widget **does not show the bottom controls at first**:
no tone buttons / dock, no auto-match / share buttons. Instead a gate card offers a single
**“Start skin tone scan”** button. The button runs the 3-angle scan (facing forward → turn left → turn right),
detects the **skin colour + CIELAB colourimetry** and reports it (`autoMatch` in the state snapshot and a
`tryon:skintone` event); only **after** a successful detection do the regular controls appear. The widget also
previews that colour on the skin layer. If the scan fails (no face / too dark), an error is shown and the gate stays.

The same flag can be passed as an HTML attribute on the web component:

```html
<virtual-try-on skin-scan-first="true" foundation-product-sku="212-66160"></virtual-try-on>
```

Prefer launching with a known product + tone (no gate)? Omit `skin-scan-first` and pass the SKUs as usual.

### Multi-angle skin scan (centre → left → right)

The **Auto Match** button and the `skin-scan-first` gate share one scan engine (`src/skinScan.js` +
`src/skinColorimetry.js`):

- **Mirror-aware head yaw** — nose tip (landmark 1) offset from the outer-face midpoint (234 ↔ 454),
  divided by face width. Output convention is physical: `yaw > 0` = the user turned to **their own left**
  (`Turn Left` phase), `yaw < 0` = **their own right** (`Turn Right`). MediaPipe landmarks are in the raw
  (unmirrored) camera frame while the preview is mirrored with `scaleX(-1)`; passing `isMirrored` flips the
  sign for callers feeding mirrored coordinates. Center threshold `|yaw| < 0.12`; turns require
  `|yaw| ≥ 0.18` (≤ 0.68).
- **Pose stability** — frames with a sudden yaw jump (`> 0.28`) or face-width change (`> 28%`) are rejected;
  a sample is only buffered after 2 consecutive quiet frames, ≥ 70 ms apart, while yaw stays in the active
  phase's range. Target: **18 valid samples per phase** (15–25).
- **ROI sampling** — forehead middle band (avoids hair/eyebrows) and inner cheek boxes (clear of the contour).
  On a head turn the far cheek narrows and shifts toward the face centre; the forehead narrows toward the
  nose. Per ROI: transparent pixels (alpha < 128) and clipped highlights (any channel ≥ 250) are skipped,
  absolute luminance is bounded to `[30, 235]`, then the ROI is anchored on its **better-lit skin cluster**
  (60th luminance percentile) and pixels outside `anchor × [0.82, 1.24]` are dropped before averaging R/G/B.
  This rejects one-sided shadows / brows / hair / stubble instead of averaging them in.
- **Lighting quality & frame weighting** — forehead + both cheeks are compared in L*: a spread above the
  configurable threshold (default 28 L*) flags uneven/side light; clipped highlights (>60% highlight rejection,
  >40% saturated channels, or L* > 98) flag glare. Values are tuned in `src/skinScanConfig.js`.
  glare. Regions are weighted against the **brightest clean region**, so a shadowed side never outweighs the
  well-lit one. Across frames, samples are weighted by `lighting.score × exposure` where exposure decays
  cubically for frames darker than 95% of the scan's own well-lit L* reference (80th percentile of
  non-overexposed frames) — shadowed frames fade out, while deep skin tones (whose frames share the same
  reference) keep full weight. Samples far from the weighted mean are dropped and the mean is recomputed.
  Warnings surface in the scan HUD and the result block.
- **Colourimetry** — sRGB → linear → XYZ (D65) → CIELAB `L*, a*, b*` (and back for swatches),
  **ITA° = atan2(L* − 50, b*) × 180/π** → depth band (`Very light` … `Deep`), primary undertone
  (`Warm` / `Cool` / `Neutral` / `Olive`) and nuance (`golden-warm`, `peachy-warm`, `rosy-cool`,
  `balanced-neutral`, `neutral-olive`, `warm-olive`).
- **Cache-busting** — the element injects `style.css` next to the bundle and forwards the script URL's query
  string to it (`virtual-try-on.js?v=…` → `style.css?v=…`), so a host that versions the script URL invalidates
  the stylesheet too (GitHub Pages serves both with `cache-control: max-age=600`).
- **Scan overlay** — the face oval + 3-segment ring is fitted to the detected face (calibrated on the first
  frame, then re-centred/resized only past a deadband with a slow EMA, so turns and quick moves never shake
  it). Ring stages: Center (top), Turn Left (bottom-left), Turn Right (bottom-right) — pending segments stay
  muted, the active segment is highlighted and fills with valid samples, completed segments turn solid pink.
  While a side turn is still ahead (phase `left` / `right` and the head has not reached that phase's yaw range —
  snapshot field `poseInRange: false`) **the segment for that side pulses green** (smooth opacity blink + green
  glow, `is-awaiting-turn`; disabled under `prefers-reduced-motion`) so the direction reads at a glance.
  A discrete direction badge (hysteresis: `|yaw| ≥ 0.15` → left/right, `< 0.09` → center) points left / right
  / center and glides between slots on state changes instead of jittering with every yaw change. Mirror
  preview: the user's own left is screen-left. Crisp prompts (“Look straight ahead”, “Turn slightly to your
  left/right”) sit in floating pills at the bottom edge (no Cancel button — hosts stop a scan via
  `resetSkinScan()` / a fresh `startSkinScan()`). Lighting hints — the
  scan warning (`Uneven light…` / `Bright glare…`) and the low-light warning (`Poor lighting…`) — sit in the
  **top-right corner of the widget, on the same row and in the same style as a host status pill**: `top: 12px;
  right: 12px; max-width ~210px`, `rgba(13,13,13,0.8)` background, white 11px/14px label text, 2px radius,
  `4px 12px` padding (no orange/pink chip, no backdrop blur) — so they never cover the scan oval / ring or the
  embedding page's layout around the mirror window.
- **Reported result** — the detected colour + colourimetry (`lab`, `ita`, `tone`, `undertone`,
  `undertoneType`, `undertoneLabel`, plus the computed `recommendations` object) is returned in the scan
  result / state snapshot for hosts; the in-widget completion feedback stays the existing minimal
  “Skin Tone Detected!” swatch + hex chip.

---

## Skin tone detection → host product matching

The widget **does not choose products** — auto tone detection returns the detected **skin colour**, the embedding
page runs its own shade matcher (e.g. Aura Atelier's multi-brand top-3-per-brand matcher) and sends the chosen
product colour back via `applyColor(...)`.

- state snapshot `autoMatch`: `{ hex, r, g, b, ts }` — plus optional additive colourimetry
  `{ lab: { L, a, b }, ita, tone, undertone, undertoneType, undertoneLabel }` (`null` before any detection);
- DOM event **`tryon:skintone`** (`bubbles: true`, `composed: true`): `detail = { hex, r, g, b, ts, lab, ita, tone, undertone, undertoneType, undertoneLabel }`,
  fired when a new skin colour is detected (so the host can pick matching products immediately);
- the widget previews the detected colour on the skin layer until a product colour is applied from outside.

### `applyColor(target, color)` — host → widget colour API

```js
const el = document.querySelector('virtual-try-on');

el.applyColor('skin', '#d9ae8a');   // foundation
el.applyColor('lips', '#bd2846');   // lipstick
el.applyColor('blush', '#f5a29a');  // blush
el.applyColor('liner', '#a55a50');  // lip liner
el.applyColor('gloss', '#ffd6e8');  // lip gloss
```

- accepted targets (case-insensitive): `skin` / `foundation` / `face`, `lips` / `lip` / `lipstick`,
  `blush` / `cheeks`, `liner` / `lipliner` / `lip-liner`, `gloss` / `lipgloss` / `lip-gloss`
  (`LipGloss`, `lip_gloss` also resolve);
- colours: `#rgb`, `#rrggbb` (with or without `#`) and `rgb(r, g, b)` → normalized to lowercase `#rrggbb`;
- applying a colour also switches that layer on (`visible: true`) and emits `tryon:change`;
- returns `true` when applied, `false` for an unknown target / invalid colour / not-yet-mounted widget;
- aliases: `el.setColor(target, color)`;
- same via state patch: `el.setState({ applyColor: { target: 'lips', color: '#bd2846' } })` or
  `el.setState({ target: 'lips', color: '#bd2846' })`;
- iframe `postMessage`: `{ type: 'applyColor', payload: { target: 'lips', color: '#bd2846' } }`
  (also supported via `configure` with an `applyColor` object).

### `startSkinScan()` / `resetSkinScan()` — host-triggered multi-angle scan

```js
const el = document.querySelector('virtual-try-on');

el.startSkinScan();   // center → left → right head-turn scan
el.resetSkinScan();   // cancel an in-progress scan
```

- `startSkinScan()` shows the scan overlay (face-fitted oval, 3-segment ring, green pulsing turn-target segment
  while the head still has to turn, turn prompts) and samples the three angles; the detected colour +
  colourimetry arrive through the `autoMatch` snapshot field and the `tryon:skintone` event, exactly like the
  widget's own Auto Match. During the scan the snapshot exposes `phase`, `direction`, `progress`, `target` and
  `poseInRange` (head already inside the active phase's yaw range).
- returns `true` when the scan started, `false` before the widget API is ready or on older bundles.
- `resetSkinScan()` clears the scan session and hides the overlay; returns `true` on success.
- same via state patch: `el.setState({ skinScan: 'start' })` / `el.setState({ skinScan: 'reset' })`
  (or `{ startSkinScan: true }` / `{ resetSkinScan: true }`).

The widget keeps its local IL Makiage dataset for its own tone pickers / SKU mapping only.
Multi-brand tone data and matching live in `aura-atelier` (`src/data/foundation-brands/`,
`src/lib/scan/tones.ts`).

---

## Combining Parameters

You can combine multiple parameters:

```
?foundation-product-sku=212-66160&blush-product-sku=212-15505&lipstick-product-sku=212-12703&lipliner-product-sku=212-519050
```

**Example:** [Open with all products selected](https://pavlokovalua-hub.github.io/silver-octo-goggles/?foundation-product-sku=212-66160&blush-product-sku=212-15505&lipstick-product-sku=212-12703&lipliner-product-sku=212-519050)

---

## Running Locally

```bash
cd foundation-try-on
npm install
npx vite --host
```

The app starts at `https://localhost:5173/silver-octo-goggles/` (HTTPS is required for camera access).

---

## Tech Stack

- **React 18** – UI framework
- **MediaPipe FaceMesh** – 468 facial landmarks
- **Canvas 2D** – Real‑time makeup rendering with composite operations (multiply, screen, overlay, destination‑out)
- **WASM‑based skin smoothing** – Custom C++ module compiled to WebAssembly
- **Vite** – Dev server & bundler

---

## Integration into a Third‑Party Website

This project can be embedded into any existing website, similar to Angular Elements (custom elements / web components). Below are several integration strategies — from simplest (iframe) to most tightly integrated (custom element).

> ⚠️ **Important:** The app requires **HTTPS** to access the camera via `getUserMedia`. The host page **must** be served over HTTPS (or `localhost`).

---

### 1. `<iframe>` Embedding (Simplest)

The quickest way is to embed the standalone app via an `<iframe>`. You can control the initial state via URL parameters (see [URL Parameters](#url-parameters) section).

```html
<iframe
  src="https://pavlokovalua-hub.github.io/silver-octo-goggles/?foundation-product-sku=212-66160"
  width="100%"
  height="700"
  style="border: none; border-radius: 12px;"
  allow="camera; microphone"
  loading="lazy"
></iframe>
```

**Pros:**
- Trivial to set up — no build steps
- Fully isolated (CSS, JS don't leak)
- Works with any CMS or static site

**Cons:**
- Limited communication with the host page (postMessage API can be used — see below)
- The iframe has its own full UI (not just the makeup view)

#### Communication via `postMessage`

The standalone app answers the parent page when it is embedded in an iframe (see
[section 4](#4-iframe-communication-postmessage--built-in) for the full payload reference):

```javascript
const iframe = document.querySelector('iframe');

// Send configuration to the iframe (dataset SKUs and/or raw colours)
iframe.contentWindow.postMessage({
  type: 'configure',
  payload: {
    foundationSku: '212-66160',
    lipstickSku: '212-12703',
    blushSku: '212-15505',
    showFoundation: true,
    showLip: true,
    showBlush: true,
  }
}, '*');

// Listen for state changes coming from the iframe
window.addEventListener('message', (event) => {
  if (event.data?.type === 'tryon:stateChange') {
    console.log('Makeup state changed:', event.data.payload);
  }
});
```

---

### 2. Web Component (Custom Element) — Recommended for Tight Integration

Package the app as a standard HTML custom element (`<virtual-try-on>`) that can be dropped into any HTML page. This approach uses Vite's **library mode** combined with a lightweight web component wrapper.

#### Step 1: Install dependencies

```bash
cd foundation-try-on
npm install
```

#### Step 2: Create a web component wrapper — `src/virtual-try-on-element.jsx`

Create a file that exports a custom element wrapping the React app.  
It will automatically inject the CSS and load MediaPipe scripts from CDN.

The file already exists in the repository — you can use it directly:

```jsx
// src/virtual-try-on-element.jsx
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
// Use scoped styles (no global body/html/#root leakage)
import './virtual-try-on.css';

const MEDIAPIPE_SCRIPTS = [
  'https://cdn.jsdelivr.net/npm/@mediapipe/face_mesh/face_mesh.js',
  'https://cdn.jsdelivr.net/npm/@mediapipe/camera_utils/camera_utils.js',
];

function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) { resolve(); return; }
    const s = document.createElement('script');
    s.src = src; s.crossOrigin = 'anonymous';
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(`Failed to load: ${src}`));
    document.head.appendChild(s);
  });
}

function injectCSS(url) {
  if (document.querySelector(`link[href="${url}"]`)) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet'; link.href = url;
  document.head.appendChild(link);
}

function getScriptDir() {
  const scripts = document.getElementsByTagName('script');
  const src = scripts[scripts.length - 1]?.src || '';
  return src.includes('/') ? src.substring(0, src.lastIndexOf('/')) : '.';
}

class VirtualTryOnElement extends HTMLElement {
  constructor() { super(); this._root = null; this._initialized = false; }

  async connectedCallback() {
    if (this._initialized) return;
    this._initialized = true;

    // Read attributes
    const attrs = ['foundation-product-sku','blush-product-sku','lipstick-product-sku','lipliner-product-sku'];
    const url = new URL(window.location);
    let changed = false;
    for (const attr of attrs) {
      const val = this.getAttribute(attr);
      if (val) { url.searchParams.set(attr, val); changed = true; }
    }
    if (changed) window.history.replaceState({}, '', url);

    try {
      injectCSS(`${getScriptDir()}/style.css`);
      await Promise.all(MEDIAPIPE_SCRIPTS.map(loadScript));
      this._root = ReactDOM.createRoot(this);
      this._root.render(<App />);
    } catch (err) {
      this.innerHTML = `<div style="padding:2rem;text-align:center;color:#f87171;background:#1a1a2e;border-radius:12px;">
        <h3>⚠️ Failed to load</h3><p style="color:rgba(255,255,255,0.6)">${err.message}</p></div>`;
    }
  }

  disconnectedCallback() {
    if (this._root) { this._root.unmount(); this._root = null; }
  }
}

if (!customElements.get('virtual-try-on')) {
  customElements.define('virtual-try-on', VirtualTryOnElement);
}
export default VirtualTryOnElement;
```


#### Step 3: Build config (already in repo — `vite.lib.config.js`)

The repository includes a dedicated Vite config for the library build.  
It defines `process.env.NODE_ENV` to avoid the "process is not defined" error in the browser.

```js
// vite.lib.config.js
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  define: {
    'process.env.NODE_ENV': '"production"',
  },
  build: {
    lib: {
      entry: 'src/virtual-try-on-element.jsx',
      name: 'VirtualTryOn',
      formats: ['iife'],
      fileName: () => 'virtual-try-on.js',
    },
    rollupOptions: {
      external: [],
      output: {
        inlineDynamicImports: true,
      },
    },
  },
});
```

#### Step 4: Build the web component

```bash
npx vite build --config vite.lib.config.js
```


The output will be in `dist/virtual-try-on.js` — a single self-contained script.

#### Step 5: Use the custom element on any page

```html
<!DOCTYPE html>
<html>
<head>
  <!-- Load the web component script -->
  <script src="/path/to/virtual-try-on.js"></script>
</head>
<body>
  <!-- Use it as a standard HTML element -->
  <virtual-try-on
    foundation-product-sku="212-66160"
    blush-product-sku="212-15505"
    lipstick-product-sku="212-12703"
    lipliner-product-sku="212-519050"
    style="width: 100%; height: 700px; display: block;"
  ></virtual-try-on>
</body>
</html>
```

**Pros:**
- Fully encapsulated — no CSS or JS conflicts
- Works with any framework (React, Vue, Angular, vanilla HTML)
- Fine-grained control via HTML attributes

**Cons:**
- Requires a build step (but already part of your workflow)
- The script is self-contained (React is bundled inside) → larger file (~200–300 KB gzipped)

#### Host feedback: events + element API

Attributes set the **initial** selection from the outside. To know what the user changes **inside** the widget
(tone picker, layer toggles, auto-match, sliders) the element reports its state back to the host page.

Two DOM events are dispatched on the element (`bubbles: true`, `composed: true`, so `document.addEventListener`
works too):

| Event | When | `event.detail` |
|---|---|---|
| `tryon:ready` | once, right after the widget mounts | initial state snapshot |
| `tryon:change` | every time the selection changes — user picks a tone, toggles a layer, runs auto-match, drags a slider (or the host calls `setState`) | new state snapshot |

```html
<virtual-try-on
  id="tryon"
  foundation-product-sku="212-66160"
  blush-product-sku="212-15505"
  lipstick-product-sku="212-12703"
  lipliner-product-sku="212-519050"
></virtual-try-on>

<script>
  const el = document.getElementById('tryon');

  el.addEventListener('tryon:ready', (e) => console.log('initial state', e.detail));

  el.addEventListener('tryon:change', (e) => {
    // the user changed something inside the widget
    const s = e.detail;
    console.log('foundation:', s.foundation.sku, s.foundation.color, s.foundation.visible);
    console.log('blush:', s.blush.sku, 'lipstick:', s.lipstick.sku, 'liner:', s.lipliner.sku);
    console.log('mode:', s.mode, 'last auto-match:', s.autoMatch);
  });
</script>
```

**State snapshot (`event.detail`, also `el.getState()` / `el.state`)**

```jsonc
{
  "mode": "full",                 // "full" | "single" (single = recomended-foundation-sku preview)
  "foundation": { "sku": "212-66015", "color": "#d9ae8a", "visible": true, "opacity": 0.39, "matte": 0.46 },
  "blush":      { "sku": "212-15505", "color": "#f99ab4", "visible": true },
  "lipstick":   { "sku": "212-12703", "color": "#…", "visible": true },
  "lipliner":   { "sku": "212-519050", "color": "#…", "visible": true },
  "lipGloss":   { "color": "#310606", "visible": false, "opacity": 0.19 },  // gloss has no dataset SKUs
  "skinSmoothing": { "enabled": true, "strength": 0.32 },
  "eyeBrightness": 0.05,
  "autoMatch": {                                  // last detected skin colour, or null
    "hex": "#d8a988", "r": 216, "g": 169, "b": 136, "ts": 1734350000000
  }
}
```

- `autoMatch` is the raw **detected skin colour** — the widget does not map it to a product; the host picks the
  matching product(s) and sends their colour back with `el.applyColor(target, color)` (see above).

- `sku` is the **dataset SKU** of the currently selected colour — `null` when the user picked a custom colour
  from the colour input or disabled the layer.
- `color` is the current hex colour (`null` when the layer was cleared with the “disable” button).
- `visible` is the layer on/off state (layer checkboxes, dock indicators, disable button, `setState`).
- `autoMatch` keeps the **last** auto-match result (it does not clear when a tone is picked manually afterwards).

**Reading and changing the selection from the host**

```javascript
const el = document.querySelector('virtual-try-on');

el.getState();                        // latest snapshot (same object as the last event detail)
el.state;                             // alias for getState()

el.setFoundationSku('212-66160');     // pick a dataset tone (see the SKU tables above)
el.setBlushSku('212-15505');
el.setLipstickSku('212-12703');
el.setLiplinerSku('212-519050');

// partial patch — any subset of the snapshot fields
el.setState({
  foundation: { sku: '212-66015', opacity: 0.5, matte: 0.4 },
  blush: { visible: false },
  lipGloss: { visible: true, opacity: 0.4 },
});
```

- `setState(patch)` returns `true` when the widget is mounted and accepted the patch — the widget updates and
  emits `tryon:change` with the new snapshot. Before the widget is ready it returns `false`: wait for `tryon:ready`.
- Only listed fields change: `{ foundation: { sku } }` does not touch visibility or the other layers.
- Attributes are still read only once, on connect — re-mount the element to change the *initial* SKUs.
  `setState()` / `set*Sku()` change the selection of an already mounted widget without re-mounting.
- Every change made by `setState()` is echoed back through `tryon:change`, so the host stays in sync even
  when several host components drive the same widget.

> `example-integration.html` contains a **Host feedback** panel that listens to `tryon:ready` / `tryon:change`
> and shows the live SKUs, layer visibility and mode — with host-side buttons that call `el.setState(...)`.

#### Optional: Externalize React for a smaller bundle

If the host page already uses React, you can exclude it from the bundle:

```js
// vite.config.js — externalize React
build: {
  lib: {
    entry: 'src/virtual-try-on-element.jsx',
    name: 'VirtualTryOn',
    formats: ['iife'],
    fileName: () => 'virtual-try-on.js',
  },
  rollupOptions: {
    external: ['react', 'react-dom'],
    output: {
      globals: {
        react: 'React',
        'react-dom': 'ReactDOM',
      },
    },
  },
},
```

Then the host page must include React before the widget:

```html
<script crossorigin src="https://unpkg.com/react@19/umd/react.production.min.js"></script>
<script crossorigin src="https://unpkg.com/react-dom@19/umd/react-dom.production.min.js"></script>
<script src="/path/to/virtual-try-on.js"></script>
```

---

### 3. Direct Script Embedding (Global Function)

For even simpler adoption without custom element registration, expose a global function that mounts the app into a given container.

#### Create `src/embed.jsx`

```jsx
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

window.VirtualTryOn = {
  mount(container, options = {}) {
    // Set URL params from options
    const url = new URL(window.location);
    if (options.foundationProductSku) url.searchParams.set('foundation-product-sku', options.foundationProductSku);
    if (options.blushProductSku) url.searchParams.set('blush-product-sku', options.blushProductSku);
    if (options.lipstickProductSku) url.searchParams.set('lipstick-product-sku', options.lipstickProductSku);
    if (options.liplinerProductSku) url.searchParams.set('lipliner-product-sku', options.liplinerProductSku);
    window.history.replaceState({}, '', url);

    const root = ReactDOM.createRoot(container);
    root.render(
      <React.StrictMode>
        <App />
      </React.StrictMode>
    );
    return root;
  },
};
```

Build with Vite library mode pointing to `src/embed.jsx`, then use:

```html
<div id="tryon-container"></div>
<script src="/path/to/virtual-try-on.umd.js"></script>
<script>
  VirtualTryOn.mount(document.getElementById('tryon-container'), {
    foundationProductSku: '212-66160',
    blushProductSku: '212-15505',
  });
</script>
```

---

### 4. iframe communication (`postMessage`) — built in

When the app runs inside an `<iframe>`, `src/App.jsx` talks to the parent page out of the box — the same state
snapshot that the `<virtual-try-on>` element exposes is posted on every selection change.

**Parent → iframe** — change the selection:

```javascript
const iframe = document.querySelector('iframe');

// flat "configure" payload (dataset SKUs and/or raw colours)
iframe.contentWindow.postMessage({
  type: 'configure',
  payload: {
    foundationSku: '212-66160',      // dataset SKU — wins over foundationColor when both are sent
    foundationColor: '#f3cfb3',      // or a raw colour
    lipColor: '#BD2846',
    showFoundation: true,
    showLip: true,
    showBlush: false,
    opacity: 0.45,
    matte: 0.5,
  }
}, '*');

// or the same nested patch the custom element accepts
iframe.contentWindow.postMessage({
  type: 'setState',
  payload: { blush: { sku: '212-15505', visible: true }, foundation: { opacity: 0.5 } }
}, '*');
```

`configure` keys: `foundationSku | foundationColor | showFoundation | opacity | matte`,
`blushSku | blushColor | showBlush`, `lipstickSku | lipColor | showLip`,
`liplinerSku | lipLinerColor | showLipLiner`, `lipGlossColor | showGloss | lipGlossOpacity`,
`skinSmooth | skinSmoothStrength`, `eyeBrightness`.

**iframe → parent** — every change (and once on mount) is posted to the parent:

```javascript
window.addEventListener('message', (event) => {
  if (event.data?.type === 'tryon:stateChange') {
    // payload = same snapshot shape as the `tryon:change` element event detail
    console.log('Makeup state changed:', event.data.payload);
  }
});
```

Old flat fields (`foundationColor`, `lipColor`, `blushColor`, …) are still accepted by `configure`; the snapshot
payload replaces the earlier `{ foundationColor, lipColor, … }` shape with the richer
`{ mode, foundation, blush, lipstick, lipliner, lipGloss, skinSmoothing, eyeBrightness, autoMatch }` object.

---

### Summary: Which Approach to Choose

| Approach | Complexity | Bundle Size | Integration | Best For |
|----------|-----------|------------|-------------|----------|
| **iframe** | None | N/A (hosted separately) | Loose isolation | Quick embed, CMS/Shopify |
| **Web Component** | Medium | ~200-300 KB gzipped | Tight, encapsulated | SPA sites, product pages |
| **Script embed** | Low-Medium | ~200-300 KB gzipped | Simple global function | Vanilla HTML sites |
| **Externalized WC** | Medium | ~30 KB (React external) | Tight, smaller bundle | Host already uses React |

> 💡 **Recommendation:** Start with the **iframe** approach for speed, then migrate to a **Web Component** if you need tighter integration.

