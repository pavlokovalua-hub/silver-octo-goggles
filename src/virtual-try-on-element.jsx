// src/virtual-try-on-element.jsx
// Web Component wrapper for the Virtual Try-On app.
// This self-contained custom element:
//   1. Injects the required CSS (built alongside the JS)
//   2. Loads MediaPipe FaceMesh & Camera scripts from CDN
//   3. Mounts the React app inside the element
//
// Usage in any HTML page:
//   <script src="dist/virtual-try-on.js"></script>
//   <virtual-try-on foundation-product-sku="212-66160"></virtual-try-on>

import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
// Use scoped styles (no global body/html/#root leakage)
import './virtual-try-on.css';

/**
 * ── Deduplicate MediaPipe internal asset script tags ──
 *
 * MediaPipe's face_mesh.js auto-loads solution assets
 * (face_mesh_solution_packed_assets_loader.js, face_mesh_solution_simd_wasm_bin.js)
 * at evaluation time. Then new FaceMesh({locateFile}) ALSO loads them.
 *
 * This MutationObserver catches and removes any duplicate <script> tags
 * with the same MediaPipe asset src, ensuring each asset loads exactly once.
 */
(function() {
  if (window.__mediapipeDeduplicatorInstalled) return;
  window.__mediapipeDeduplicatorInstalled = true;

  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (
          node.nodeType === 1 &&
          node.tagName === 'SCRIPT' &&
          node.src &&
          node.src.includes('/@mediapipe/')
        ) {
          const scripts = Array.from(document.querySelectorAll('script'));
          const duplicate = scripts.find(s => s !== node && s.src === node.src);
          if (duplicate) {
            node.remove();
          }
        }
      }
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
})();

// ── CDN URLs for MediaPipe (must be loaded before the app starts) ──
const MEDIAPIPE_SCRIPTS = [
  'https://cdn.jsdelivr.net/npm/@mediapipe/face_mesh/face_mesh.js',
  'https://cdn.jsdelivr.net/npm/@mediapipe/camera_utils/camera_utils.js',
];

// ── Load a script dynamically and return a promise ──
function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) {
      resolve();
      return;
    }
    const script = document.createElement('script');
    script.src = src;
    script.crossOrigin = 'anonymous';
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`Failed to load script: ${src}`));
    document.head.appendChild(script);
  });
}

// ── Inject CSS (the built style.css must be served alongside the JS) ──
function injectCSS(url) {
  if (document.querySelector(`link[href="${url}"]`)) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = url;
  document.head.appendChild(link);
}

// ── Resolve the CSS path relative to the current script ──
// We look for the <script> tag that has 'virtual-try-on' in its src.
// This works even when connectedCallback fires asynchronously and
// document.currentScript is no longer available.
// ── Boolean init flags (HTML attribute or URL parameter) ──
// Truthy values: present with no value, "true", "1", "yes". Absent = false.
function flagValue(value) {
  if (value === null || value === undefined) return false;
  const normalized = String(value).trim().toLowerCase();
  return normalized === '' || normalized === 'true' || normalized === '1' || normalized === 'yes';
}

function readUrlFlag(name) {
  if (typeof window === 'undefined') return false;
  return flagValue(new URLSearchParams(window.location.search).get(name));
}

function getScriptDir() {
  // 1. Try document.currentScript first (works during synchronous execution)
  if (document.currentScript) {
    const src = document.currentScript.src;
    if (src) {
      return src.substring(0, src.lastIndexOf('/'));
    }
  }
  // 2. Find the script that registered the custom element (by src pattern)
  const scripts = document.querySelectorAll('script[src*="virtual-try-on"]');
  if (scripts.length > 0) {
    const src = scripts[scripts.length - 1].src;
    return src.substring(0, src.lastIndexOf('/'));
  }
  // 3. Fallback to the last script with a non-empty src
  const allScripts = document.getElementsByTagName('script');
  for (let i = allScripts.length - 1; i >= 0; i--) {
    const src = allScripts[i].src;
    if (src) {
      return src.substring(0, src.lastIndexOf('/'));
    }
  }
  return '.';
}

// Forward the widget script's cache-busting query (e.g. `virtual-try-on.js?v=3`)
// to the injected stylesheet so a redeploy invalidates both files together.
function getScriptQuery() {
  let src = '';
  if (document.currentScript && document.currentScript.src) {
    src = document.currentScript.src;
  } else {
    const scripts = document.querySelectorAll('script[src*="virtual-try-on"]');
    if (scripts.length > 0) src = scripts[scripts.length - 1].src;
  }
  const q = src.indexOf('?');
  return q >= 0 ? src.slice(q) : '';
}

class VirtualTryOnElement extends HTMLElement {
  constructor() {
    super();
    this._root = null;
    this._isInitializing = false;
    this._resizeObserver = null;

    // ── Breakpoint for mobile vs desktop layout ──
    // Замість @media (max-width: 1023px) ми використовуємо клас .vto-mobile,
    // який додається на цей елемент на основі ширини самого блоку (не екрану).
    this._mobileBreakpoint = 1024;

    // ── Host feedback state ──
    // Latest selection snapshot from the React app (SKUs, colours, layers, mode).
    this._state = null;
    this._api = null;
    this._readyEmitted = false;
    this._lastSkinHex = null;
    this._handleStateChange = this._handleStateChange.bind(this);
    this._handleApi = this._handleApi.bind(this);
  }

  /**
   * ── Host feedback / control API ────────────────────────────────────────
   * The element dispatches three DOM events:
   *   `tryon:ready`    — once, with the initial state snapshot (detail = state)
   *   `tryon:change`   — every time the user (or a host call) changes the selection
   *   `tryon:skintone` — when auto-match detects a new skin colour:
   *                      detail = { hex, r, g, b, ts, lab, ita, tone, undertone,
   *                      undertoneType, undertoneLabel } (the widget returns the
   *                      COLOUR + colourimetry only; product matching is done by the host)
   * The snapshot contains the dataset SKU + colour + visibility of every layer,
   * the tuning values, the mode and the last auto-match result (`autoMatch`).
   * ______________________________
   * `element.state` / `element.getState()` return the latest snapshot.
   * `element.setState(patch)` (and the `set*Sku()` helpers) update the selection
   * from the host — the change is reflected in `tryon:change` as well.
   * `element.applyColor(target, color)` applies a colour from outside to a named
   * area: `skin` (foundation), `lips` (lipstick), `blush`, `liner` (lipliner),
   * `gloss` (lipGloss). Aliases: foundation/face, lip/lipstick, cheeks,
   * lipliner/lip-liner, lipgloss/lip-gloss. Returns true when applied.
   */

  /** Latest state snapshot (foundation/blush/lipstick/lipliner SKUs, layers, mode…). */
  getState() {
    return this._state ? JSON.parse(JSON.stringify(this._state)) : null;
  }

  /** Alias for `getState()`: read `element.state`. */
  get state() {
    return this.getState();
  }

  /**
   * Change the selection from the host, e.g.
   *   el.setState({ foundation: { sku: '212-66160' } })
   *   el.setState({ blush: { visible: false } })
   * Returns true when the widget is mounted and accepted the patch.
   */
  setState(patch) {
    if (!this._api) return false;
    this._api.setState(patch);
    return true;
  }

  /**
   * Apply a colour from the host to a named widget area.
   *   el.applyColor('skin', '#d9ae8a')   // foundation
   *   el.applyColor('lips', '#bd2846')   // lipstick
   *   el.applyColor('blush', '#f5a29a')  // blush
   *   el.applyColor('liner', '#a55a50')  // lip liner
   *   el.applyColor('gloss', '#ffd6e8')  // lip gloss
   * Accepts #rgb / #rrggbb / rgb(r,g,b). Returns true when applied.
   */
  applyColor(target, color) {
    if (!this._api || typeof this._api.applyColor !== 'function') return false;
    return this._api.applyColor(target, color);
  }

  /** Alias for `applyColor(target, color)`. */
  setColor(target, color) {
    return this.applyColor(target, color);
  }

  /**
   * Start the widget's multi-angle skin-tone scan (center → left → right).
   * Shows the overlay guide inside the widget and reports the detected colour
   * through `autoMatch` / `tryon:skintone`. Returns true when the scan started
   * (false before the widget API is ready or on an older bundle).
   * Also available as `el.setState({ skinScan: 'start' })`.
   */
  startSkinScan() {
    if (!this._api || typeof this._api.startSkinScan !== 'function') return false;
    try {
      return Boolean(this._api.startSkinScan());
    } catch (err) {
      console.warn('VirtualTryOnElement: startSkinScan failed', err);
      return false;
    }
  }

  /** Reset / cancel the multi-angle skin scan. Also via `el.setState({ skinScan: 'reset' })`. */
  resetSkinScan() {
    if (!this._api || typeof this._api.resetSkinScan !== 'function') return false;
    try {
      return Boolean(this._api.resetSkinScan());
    } catch (err) {
      console.warn('VirtualTryOnElement: resetSkinScan failed', err);
      return false;
    }
  }

  /** Convenience helpers: pick a dataset SKU for a layer from the host. */
  setFoundationSku(sku) {
    return this.setState({ foundation: { sku } });
  }

  setBlushSku(sku) {
    return this.setState({ blush: { sku } });
  }

  setLipstickSku(sku) {
    return this.setState({ lipstick: { sku } });
  }

  setLiplinerSku(sku) {
    return this.setState({ lipliner: { sku } });
  }

  /** Receives the imperative API from the React app once it is mounted. */
  _handleApi(api) {
    this._api = api;
  }

  /** Receives every state snapshot from the React app and notifies the host page. */
  _handleStateChange(state) {
    this._state = state;
    const detail = this.getState();
    const eventName = this._readyEmitted ? 'tryon:change' : 'tryon:ready';
    this._readyEmitted = true;
    this.dispatchEvent(
      new CustomEvent(eventName, {
        detail,
        bubbles: true,
        composed: true,
      })
    );

    // Auto-match detected a (new) skin colour → let the host pick the products.
    const detected = state?.autoMatch || null;
    if (detected?.hex && detected.hex !== this._lastSkinHex) {
      this._lastSkinHex = detected.hex;
      this.dispatchEvent(
        new CustomEvent('tryon:skintone', {
          detail: { ...detected },
          bubbles: true,
          composed: true,
        })
      );
    }
  }

  /**
   * ── ResizeObserver: стежить за шириною цього елементу ──
   * Якщо ширина < _mobileBreakpoint — додаємо клас .vto-mobile,
   * інакше — прибираємо. CSS використовує цей клас замість @media.
   */
  _updateLayoutClass() {
    const width = this.offsetWidth;
    const isNarrow = width < this._mobileBreakpoint;
    this.classList.toggle('vto-mobile', isNarrow);
  }

  async connectedCallback() {
    // Prevent double initialization
    if (this._root || this._isInitializing) return;
    this._isInitializing = true;

    // ── Run ResizeObserver on this element ──
    this._updateLayoutClass();
    if (window.ResizeObserver) {
      this._resizeObserver = new ResizeObserver(() => {
        this._updateLayoutClass();
      });
      this._resizeObserver.observe(this);
    }

    try {
      // 1. Inject CSS (style.css lives next to virtual-try-on.js; the script's
      //    cache-busting query is carried over so both files refresh together)
      const scriptDir = getScriptDir();
      injectCSS(`${scriptDir}/style.css${getScriptQuery()}`);

      // 2. Load MediaPipe scripts from CDN
      await Promise.all(MEDIAPIPE_SCRIPTS.map(loadScript));

      // 3. Verify element is still in the DOM
      if (!this.isConnected) {
        this._isInitializing = false;
        return;
      }

      // 4. Mount React app (only once), passing product SKUs as props (not via URL)
      if (!this._root) {
        const scanFirstAttr = this.hasAttribute('skin-scan-first')
          ? this.getAttribute('skin-scan-first')
          : null;
        const skinScanFirst = scanFirstAttr !== null ? flagValue(scanFirstAttr) : readUrlFlag('skin-scan-first');

        this._root = ReactDOM.createRoot(this);
        this._root.render(
          <App
            foundationProductSku={this.getAttribute('foundation-product-sku') || undefined}
            blushProductSku={this.getAttribute('blush-product-sku') || undefined}
            lipstickProductSku={this.getAttribute('lipstick-product-sku') || undefined}
            liplinerProductSku={this.getAttribute('lipliner-product-sku') || undefined}
            recomendedFoundationSku={this.getAttribute('recomended-foundation-sku') || undefined}
            skinScanFirst={skinScanFirst}
            onStateChange={this._handleStateChange}
            onApi={this._handleApi}
          />
        );
      }
    } catch (err) {
      console.error('VirtualTryOnElement: failed to initialize', err);
      this.innerHTML = `
        <div style="padding: 2rem; text-align: center; color: #f87171; background: #1a1a2e; border-radius: 12px;">
          <h3>⚠️ Failed to load Virtual Try-On</h3>
          <p style="color: rgba(255,255,255,0.6); font-size: 0.9rem; margin-top: 0.5rem;">
            ${err.message}
          </p>
        </div>
      `;
    } finally {
      this._isInitializing = false;
    }
  }

  disconnectedCallback() {
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }
    if (this._root) {
      this._root.unmount();
      this._root = null;
    }
    this._api = null;
    this._state = null;
    this._readyEmitted = false;
    this._lastSkinHex = null;
    this._isInitializing = false;
  }
}

// Define the custom element (only once)
if (!customElements.get('virtual-try-on')) {
  customElements.define('virtual-try-on', VirtualTryOnElement);
}

export default VirtualTryOnElement;
