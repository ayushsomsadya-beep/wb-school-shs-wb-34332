/*! WBLoader "Helix" - The Learners Group. ES5, WebGL1 (z-buffered), static SVG fallback.
 *  WBLoader.show(msg)  WBLoader.hide()  WBLoader.hide(true)
 *  WBLoader.setTheme('dark'|'light'|'auto')  WBLoader.setOutro(false)
 *  show/hide are reference counted; hide(true) force-clears.
 *  Backdrop: soft blurred translucent overlay showing ONLY the 3D animation (zero text).
 */
(function (w, d) {
  'use strict';
  var L0 = -1.55, L1 = 1.5, OFF = 0.75, H = 0.5, FEXT = 2.55, PERIOD = 7, PI = Math.PI;
  var R = [-1 / Math.sqrt(6), -1 / Math.sqrt(6), 2 / Math.sqrt(6)];
  var U = [-1 / Math.sqrt(2), 1 / Math.sqrt(2), 0];
  var F = [1 / Math.sqrt(3), 1 / Math.sqrt(3), 1 / Math.sqrt(3)];
  var outro = true;

  function clamp(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }
  function span(p, a, b) { return clamp((p - a) / (b - a)); }
  function ease(x) { return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; }

  /* faces: axis (0=l,1=m,2=n), sign, colour slot (0 bright,1 dark,2 cap) */
  var FACES = [[0, 1, 2], [0, -1, 2], [1, 1, 0], [1, -1, 0], [2, 1, 1], [2, -1, 1]];
  var QUAD = [0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1];
  var STRIDE = 10;

  function toGlobal(k, l, m, n) {
    return k === 0 ? [l, m, n] : k === 1 ? [n, l, m] : [m, n, l];
  }

  /* ---------- HELIX: one twist wave around the impossible loop ----------
   * Each bar is 10 square slices. A slice turning 90deg swaps the bar's bright and dark faces.
   * Wave 1 turns the mark inside out, wave 2 turns it back; 90+90 = 180deg = the same colours.
   * No contact, ever: slices of a bar own separate l-ranges; across bars gap >= 1.5 - sqrt(2). */
  var SL = 10, HV = 3 * SL * 36, WIDE = 0.5;
  function helix(p, force, view, cols, buf) {
    var o = 0, k, j, f, q, i, lo = [], hi = [];
    var f1 = (1 + WIDE) * span(p, 0.06, 0.48), f2 = (1 + WIDE) * span(p, 0.54, 0.96);
    var yaw = view.yaw + 0.16 * Math.sin(2 * PI * p) * Math.sin(PI * p) * (1 - force), pit = view.pitch;
    var cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pit), sp = Math.sin(pit);
    var len = (L1 - L0) / SL, settle = ease(clamp(force));
    for (k = 0; k < 3; k++) {
      lo[k] = [9, 9, 9]; hi[k] = [-9, -9, -9];
      for (j = 0; j < SL; j++) {
        var c = (k + 1 - (j + 0.5) / SL) / 3;          /* place on the loop: A, then B, then C */
        var th = PI / 2 * (ease(clamp((f1 - c) / WIDE)) + ease(clamp((f2 - c) / WIDE)));
        th += ((th < PI / 2 ? 0 : PI) - th) * settle;  /* hide(): unwind to the true logo */
        var open = Math.abs(Math.sin(2 * th)), line = clamp(open * 2.5);
        var mid = L0 + (j + 0.5) * len, half = len / 2 * (1 - 0.3 * open);
        var min = [mid - half, -H, -H], max = [mid + half, H, H];
        var cr = Math.cos(th), sr = Math.sin(th);
        for (f = 0; f < 6; f++) {
          var face = FACES[f], ax = face[0], ua = ax === 0 ? 1 : 0, va = ax === 2 ? 1 : 2;
          var su = max[ua] - min[ua], sv = max[va] - min[va];
          var Su = ua === 0 ? su + (L1 - L0 - su) * (1 - line) : su;   /* whole face, or this slice */
          var col = cols[k][face[2]];
          for (q = 0; q < 6; q++) {
            var uu = QUAD[q * 2], vv = QUAD[q * 2 + 1], pt = [0, 0, 0];
            pt[ax] = face[1] > 0 ? max[ax] : min[ax];
            pt[ua] = min[ua] + uu * su;
            pt[va] = min[va] + vv * sv;
            var m = pt[1] * cr - pt[2] * sr + OFF, n = pt[1] * sr + pt[2] * cr - OFF;
            var g = toGlobal(k, pt[0], m, n);
            for (i = 0; i < 3; i++) {
              if (g[i] < lo[k][i]) lo[k][i] = g[i];
              if (g[i] > hi[k][i]) hi[k][i] = g[i];
            }
            var x = R[0] * g[0] + R[1] * g[1] + R[2] * g[2];
            var y = U[0] * g[0] + U[1] * g[1] + U[2] * g[2];
            var z = F[0] * g[0] + F[1] * g[1] + F[2] * g[2];
            var x2 = x * cy + z * sy, z1 = -x * sy + z * cy;
            var y2 = y * cp - z1 * sp, z2 = y * sp + z1 * cp;
            var faceU = ua === 0 ? pt[0] - L0 : uu * su;
            buf[o++] = x2 / FEXT; buf[o++] = y2 / FEXT; buf[o++] = -z2 / 8;
            buf[o++] = faceU + (uu * su - faceU) * line; buf[o++] = vv * sv;
            buf[o++] = Su; buf[o++] = sv;
            buf[o++] = col[0]; buf[o++] = col[1]; buf[o++] = col[2];
          }
        }
      }
    }
    return Math.min(lo[1][2] - hi[0][2], lo[2][0] - hi[1][0], lo[0][1] - hi[2][1]);
  }

  /* ---------- COLOUR / THEME ---------- */
  var forced = 'auto';
  function cssVar(name, fb) {
    var v = '';
    try { v = w.getComputedStyle(d.documentElement).getPropertyValue(name).replace(/\s/g, ''); } catch (e) {}
    return /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v) ? v : fb;
  }
  function rgb(h) {
    if (h.length === 4) h = '#' + h[1] + h[1] + h[2] + h[2] + h[3] + h[3];
    return [parseInt(h.substr(1, 2), 16) / 255, parseInt(h.substr(3, 2), 16) / 255, parseInt(h.substr(5, 2), 16) / 255];
  }
  function isDark() {
    if (forced !== 'auto') return forced === 'dark';
    var modeAttr = d.documentElement ? (d.documentElement.getAttribute('data-theme-mode') || '') : '';
    if (modeAttr === 'dark') return true;
    if (modeAttr === 'light') return false;
    var els = [d.documentElement, d.body], i, t, m;
    for (i = 0; i < 2; i++) {
      if (!els[i]) continue;
      t = (els[i].getAttribute('data-theme') || '') + ' ' + els[i].className;
      if (/(^|\s)dark(\s|$)/.test(t)) return true;
      if (/(^|\s)light(\s|$)/.test(t)) return false;
    }
    if (d.body) {
      m = w.getComputedStyle(d.body).backgroundColor.match(/[\d.]+/g);
      if (m && (m.length < 4 || +m[3] > 0.5)) return 0.299 * m[0] + 0.587 * m[1] + 0.114 * m[2] < 128;
    }
    return !!(w.matchMedia && w.matchMedia('(prefers-color-scheme: dark)').matches);
  }
  function theme() {
    var dark = isDark();
    var paper = cssVar('--paper', '#EEEBE4'), soil = cssVar('--soil', '#1E2A27');
    var bone = cssVar('--bone', '#E8E1D0'), chart = cssVar('--chartreuse', '#D4E07D');
    return {
      dark: dark,
      /* Soft translucent blur backdrop (only the 3D animation appears on top, zero text!) */
      backdrop: dark ? 'rgba(30, 42, 39, 0.36)' : 'rgba(248, 250, 252, 0.42)',
      seam: dark ? paper : soil,
      hex: [[chart, soil, chart], [paper, '#2C382F', bone], ['#DD7339', soil, '#764135']]
    };
  }

  function reduced() { return !!(w.matchMedia && w.matchMedia('(prefers-reduced-motion: reduce)').matches); }

  function svgFallback(T) {
    var c = T.hex;
    var P = [
      [c[0][0], '706,319 932,319 594,930 362,930'], [c[0][2], '362,930 594,930 701,1125 474,1125'],
      [c[0][1], '941,329 956,355 863,519 955,682 709,1125 594,930'],
      [c[1][2], '999,319 1221,319 1112,519 880,519'], [c[1][0], '1230,327 1568,929 1459,1120 1112,519'],
      [c[1][1], '880,519 1112,519 1442,1130 1404,1130 1312,970 1139,970'],
      [c[2][0], '506,1185 1192,1185 1290,1385 614,1385'], [c[2][2], '1307,990 1414,1187 1308,1375 1192,1185'],
      [c[2][1], '804,980 1307,990 1192,1185 506,1185 524,1145 716,1135']
    ], s = '<svg viewBox="346 259 1240 1240" width="100%" height="100%" aria-hidden="true">', i;
    for (i = 0; i < P.length; i++)
      s += '<polygon points="' + P[i][1] + '" fill="' + P[i][0] + '" stroke="' + T.seam + '" stroke-width="10" stroke-linejoin="round"/>';
    return s + '</svg>';
  }

  function createView(host) {
    var cv = d.createElement('canvas'), fb = d.createElement('div');
    cv.style.cssText = 'display:block;width:100%;height:100%;';
    fb.style.cssText = 'display:none;width:100%;height:100%;';
    host.appendChild(cv); host.appendChild(fb);
    var gl = null, deriv, seamLoc, hwLoc, raf = 0, last = 0, dirty = true, running = false;
    var buf = new Float32Array(HV * STRIDE), T, cols, seam;
    var api = { phase: 0, speed: 1, paused: false, force: 0, finishing: false, view: { yaw: 0, pitch: 0 }, gap: 0, onFrame: null };

    function shader(p, type, src) {
      var s = gl.createShader(type);
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    function initGL() {
      var opt = { alpha: true, antialias: true, depth: true };
      gl = cv.getContext('webgl', opt) || cv.getContext('experimental-webgl', opt);
      if (!gl) throw new Error('no webgl');
      deriv = !!gl.getExtension('OES_standard_derivatives');
      var prog = gl.createProgram();
      shader(prog, gl.VERTEX_SHADER,
        'attribute vec3 p,c;attribute vec2 uv,sz;varying vec2 V,S;varying vec3 C;' +
        'void main(){V=uv;S=sz;C=c;gl_Position=vec4(p,1.0);}');
      shader(prog, gl.FRAGMENT_SHADER,
        (deriv ? '#extension GL_OES_standard_derivatives : enable\n' : '') +
        'precision mediump float;varying vec2 V,S;varying vec3 C;uniform vec3 seam;uniform float hw;' +
        'void main(){vec2 e=min(V,S-V);' +
        (deriv
          ? 'vec2 g=vec2(length(vec2(dFdx(V.x),dFdy(V.x))),length(vec2(dFdx(V.y),dFdy(V.y))));e/=max(g,vec2(0.0001));' +
            'float k=1.0-smoothstep(hw-0.5,hw+0.5,min(e.x,e.y));'
          : 'float k=1.0-step(0.03,min(e.x,e.y));') +
        'gl_FragColor=vec4(mix(C,seam,k),1.0);}');
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('link');
      gl.useProgram(prog);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      var at = [['p', 3, 0], ['uv', 2, 3], ['sz', 2, 5], ['c', 3, 7]], i, a;
      for (i = 0; i < at.length; i++) {
        a = gl.getAttribLocation(prog, at[i][0]);
        gl.enableVertexAttribArray(a);
        gl.vertexAttribPointer(a, at[i][1], gl.FLOAT, false, STRIDE * 4, at[i][2] * 4);
      }
      seamLoc = gl.getUniformLocation(prog, 'seam');
      hwLoc = gl.getUniformLocation(prog, 'hw');
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.clearColor(0, 0, 0, 0);
    }
    function refresh() {
      T = theme();
      cols = T.hex.map(function (b) { return b.map(rgb); });
      seam = rgb(T.seam);
      if (fb.style.display !== 'none') fb.innerHTML = svgFallback(T);
      dirty = true;
      return T;
    }
    function draw() {
      if (!gl) return;
      var dpr = Math.min(w.devicePixelRatio || 1, 2);
      var cw = cv.clientWidth, ch = cv.clientHeight;
      var base = (cw > 0 && ch > 0) ? Math.min(cw, ch) : (cw || ch || 220);
      var px = Math.round(base * dpr);
      if (cv.width !== px || cv.height !== px) { cv.width = px; cv.height = px; }
      api.gap = helix(reduced() ? 0 : api.phase, api.force, api.view, cols, buf);
      gl.viewport(0, 0, px, px);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.uniform3f(seamLoc, seam[0], seam[1], seam[2]);
      gl.uniform1f(hwLoc, 0.8 * dpr);
      gl.bufferData(gl.ARRAY_BUFFER, buf, gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.TRIANGLES, 0, HV);
    }
    var destroyed = false;
    function tick(now) {
      if (!running || destroyed) return;
      var dt = last ? Math.min((now - last) / 1000, 0.05) : 0;
      last = now;
      var still = reduced();
      var f = clamp(api.force + (api.finishing ? dt / 0.25 : -dt / 0.25));
      if (f !== api.force) { api.force = f; dirty = true; }
      if (!still && !api.paused && !api.finishing) { api.phase = (api.phase + dt * api.speed / PERIOD) % 1; dirty = true; }
      host.style.opacity = still && !api.paused ? String(0.78 + 0.22 * Math.cos(now / 700)) : '1';
      if (dirty) { dirty = false; draw(); if (api.onFrame) api.onFrame(api); }
      raf = w.requestAnimationFrame(tick);
    }
    function showFallback() {
      cv.style.display = 'none';
      fb.style.display = 'block';
      fb.innerHTML = svgFallback(T || theme());
    }
    function onContextLost(e) {
      e.preventDefault();
      gl = null;
      if (!destroyed) showFallback();
    }
    function onContextRestored() {
      if (destroyed) return;
      try {
        initGL();
        cv.style.display = 'block';
        fb.style.display = 'none';
        fb.innerHTML = '';
        dirty = true;
      } catch (e) {
        gl = null;
        showFallback();
      }
    }
    api.start = function () { if (running || destroyed) return; running = true; last = 0; dirty = true; raf = w.requestAnimationFrame(tick); };
    api.stop = function () { running = false; if (raf) { w.cancelAnimationFrame(raf); raf = 0; } };
    api.redraw = function () { dirty = true; };
    api.refresh = refresh;
    api.hasGL = function () { return !!gl; };
    api.destroy = function () {
      if (destroyed) return;
      destroyed = true;
      api.stop();
      w.removeEventListener('resize', api.redraw, false);
      cv.removeEventListener('webglcontextlost', onContextLost, false);
      cv.removeEventListener('webglcontextrestored', onContextRestored, false);
      if (gl) {
        try {
          var loseExt = gl.getExtension('WEBGL_lose_context');
          if (loseExt && loseExt.loseContext) loseExt.loseContext();
        } catch (e) {}
        gl = null;
      }
      if (host) host.innerHTML = '';
    };
    cv.addEventListener('webglcontextlost', onContextLost, false);
    cv.addEventListener('webglcontextrestored', onContextRestored, false);
    w.addEventListener('resize', api.redraw, false);
    refresh();
    try { initGL(); } catch (e) { gl = null; showFallback(); }
    return api;
  }

  /* ---------- BLOCKING SOFT-BLUR OVERLAY (3D animation ONLY, zero text!) ---------- */
  var DELAY = 180, WATCHDOG_MS = 35000, root, box, view, count = 0, timer = 0, offTimer = 0, visible = false, prevFocus = null, endTimer = 0, watchdogTimer = 0;

  function swallow(e) {
    if (!visible || !count) return;
    if (e.type === 'keydown') {
      var k = e.key || '';
      var kl = k.toLowerCase();
      if (k === 'F5' || ((e.ctrlKey || e.metaKey) && kl === 'r') || (e.altKey && k === 'Tab')) {
        return;
      }
    }
    e.preventDefault(); e.stopPropagation();
  }
  function ensure() {
    if (root) return;
    root = d.createElement('div');
    root.id = 'wbloader';
    root.setAttribute('role', 'status');
    root.setAttribute('aria-live', 'polite');
    root.setAttribute('tabindex', '-1');
    root.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;z-index:2147483647;display:none;' +
      'align-items:center;justify-content:center;opacity:0;transition:opacity .16s ease;' +
      'backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);' +
      'touch-action:none;outline:0;-webkit-tap-highlight-color:transparent;';
    box = d.createElement('div');
    root.appendChild(box);
    d.body.appendChild(root);
    view = createView(box);
    var ev = ['click', 'mousedown', 'touchstart', 'touchmove', 'wheel'], i;
    for (i = 0; i < ev.length; i++) root.addEventListener(ev[i], swallow, { capture: true, passive: false });
    d.addEventListener('keydown', swallow, true);
    d.addEventListener('focus', function (e) { if (visible && count > 0 && e.target !== root && e.target !== w) root.focus(); }, true);
    w.addEventListener('resize', function () { if (visible && root) size(); }, false);
  }
  function size() {
    var s = Math.round(Math.min(w.innerWidth * 0.66, w.innerHeight * 0.66, 260));
    box.style.width = box.style.height = s + 'px';
  }
  function reveal() {
    timer = 0;
    if (!count) return;
    ensure(); size();
    clearTimeout(offTimer); offTimer = 0;
    var T = view.refresh();
    root.style.backgroundColor = T.backdrop;
    root.style.display = 'flex';
    root.style.pointerEvents = 'auto';
    view.phase = 0.04; view.force = 0; view.finishing = false;   /* weaving starts almost at once */
    visible = true;
    prevFocus = (d.activeElement && d.activeElement !== root) ? d.activeElement : null;
    root.focus();
    view.start();
    void root.offsetWidth;
    root.style.opacity = '1';
  }
  function conceal() {
    visible = false;
    clearTimeout(offTimer); offTimer = 0;
    if (root) {
      root.style.opacity = '0';
      root.style.pointerEvents = 'none';
    }
    var restore = (prevFocus && prevFocus !== root && d.contains(prevFocus) && prevFocus.focus)
      ? prevFocus
      : (d.getElementById('app-main') || d.getElementById('st-main'));
    prevFocus = null;
    if (restore && restore.focus) { try { restore.focus(); } catch (e) {} }
    offTimer = setTimeout(function () {
      offTimer = 0;
      if (!visible && root) { root.style.display = 'none'; if (view) view.stop(); }
    }, 160);
  }

  function clearWatchdog() {
    if (watchdogTimer) { clearTimeout(watchdogTimer); watchdogTimer = 0; }
  }

  w.WBLoader = {
    show: function (message) {
      count++;
      clearWatchdog();
      watchdogTimer = setTimeout(function () {
        watchdogTimer = 0;
        w.WBLoader.hide(true);
      }, WATCHDOG_MS);
      var apply = function () {
        if (!root) return;
        root.setAttribute('aria-label', message || 'Loading');
        root.style.pointerEvents = 'auto';
      };
      if (endTimer) { clearTimeout(endTimer); endTimer = 0; if (view) view.finishing = false; }
      if (visible) { apply(); return; }
      if (!timer) timer = setTimeout(function () { reveal(); apply(); }, DELAY);
    },
    hide: function (force) {
      count = force ? 0 : Math.max(0, count - 1);
      if (count) return;
      clearWatchdog();
      if (timer) { clearTimeout(timer); timer = 0; }
      if (!visible) return;
      if (root) root.style.pointerEvents = 'none';
      if (endTimer) { if (!force) return; clearTimeout(endTimer); endTimer = 0; }
      if (!force && outro && !reduced() && view && view.hasGL()) {
        view.finishing = true;                                   /* complete the logo, then leave */
        endTimer = setTimeout(function () { endTimer = 0; conceal(); }, 280);
      } else conceal();
    },
    setTheme: function (t) {
      forced = t || 'auto';
      if (view && root) { var T = view.refresh(); root.style.backgroundColor = T.backdrop; }
    },
    setOutro: function (on) { outro = !!on; },
    mount: function (el) { var v = createView(el); v.start(); return v; },
    _helix: helix
  };
})(window, document);
