/*
 * Copyright 2026 rcspam
 *
 * This program is free software; you can redistribute it and/or
 * modify it under the terms of the GNU General Public License as
 * published by the Free Software Foundation; either version 2 of
 * the License, or (at your option) any later version.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

// === LOW CLOUD (glue-stratus.js; after glue-fog.js) ===
// The top of the low cloud layer (stratus, valley fog, a sea of clouds)
// from AROME France (0.025 degree, runs every 3 h, 51 h ahead), as a grey
// veil in the animation, layer 'stratus': grey on the relief under the
// top, nothing over it, a 300 m band between the two (the usual error).
// The top of each cell is worked out as a file is read, from the
// humidity of its pressure levels (1000 to 700 hPa; their heights from
// the 850 hPa one, see tops) over the model's
// ground: the first saturated level (RH >= 92 %) less than 1500 m over
// the ground, then up to where RH drops under 85 %, between two levels.
// A layer with no dry air (RH < 70 %) within 1500 m over it, or reaching
// higher than 3000 m over the ground, is thick: grey everywhere. Checked
// against 349 radiosondes (Oct. and Nov. 2026): 230 m off on average; the
// model itself misses about half of the stratus. Only AROME's levels are
// close enough (25 to 50 hPa) for that: the layer covers AROME's box.
// The relief of the view is WidgetRelief's (glue-fog.js).
var WidgetStratus = (function () {
  'use strict';
  var MODEL = 'meteofrance_arome_france0025';
  var LEVELS = [1000, 950, 925, 900, 850, 800, 750, 700];
  var SAT = 92, CROSS = 85, DRY = 70;
  var MAX_BASE = 1500, MAX_TOP = 3000, CAP = 1500;   // m over the model's ground
  var NONE = -1000, THICK = 10000;                    // m, kept as m + 1000 on 16 bits
  var opts = { opacity: 0.7, color: '#c9ced5', band: 150 };

  /** The top (m above sea level) of the low layer of one column: ground
      (m), rh2 (RH at 2 m), z and rh of the levels bottom first. NONE
      without a low saturated layer, THICK when it is not capped. */
  // The column kept between calls: no array made per cell (0.8 million a file).
  var pz = new Float64Array(16), pr = new Float64Array(16);
  function layerTop(ground, rh2, z, rh) {
    if (!isFinite(ground)) ground = 0;
    var n = 1;
    pz[0] = ground + 2; pr[0] = rh2;
    for (var k = 0; k < z.length; k++) {
      if (isFinite(z[k]) && isFinite(rh[k]) && z[k] > ground + 10) { pz[n] = z[k]; pr[n] = rh[k]; n++; }
    }
    var start = -1;
    for (k = 0; k < n; k++) {
      if (pz[k] - ground > MAX_BASE) break;
      if (isFinite(pr[k]) && pr[k] >= SAT) { start = k; break; }
    }
    if (start < 0) return NONE;
    for (k = start; k < n - 1; k++) {
      var r0 = pr[k], r1 = pr[k + 1];
      if (r1 < CROSS && CROSS <= r0) {
        var top = pz[k] + (pz[k + 1] - pz[k]) * (r0 - CROSS) / (r0 - r1);
        if (top - ground > MAX_TOP) return THICK;
        for (var j = 0; j < n; j++) {
          if (pr[j] < DRY && pz[j] > top && pz[j] <= top + CAP) return top;
        }
        return THICK;
      }
    }
    return THICK;
  }

  var PRESENT = 200;   // byte of a cell with a layer (255 is the packing's NaN)
  // The heights of the levels are not read (6 variables less a file): they
  // come from the 850 hPa height and temperature, by the hypsometric
  // equation; off by 30 m at most in 95 % of AROME's columns (checked
  // against its own heights, Oct. and Nov. 2026).
  var RD_G = 287.05 / 9.80665;
  var LOG850 = LEVELS.map(function (p) { return Math.log(850 / p); });
  /** Tops of a whole file: [top (m + 1000 on 16 bits), presence (0 or
      PRESENT)]. A thick layer has its top MAX_TOP over the ground, a cell
      without layer the ground itself, so that the top changes smoothly
      from cell to cell; the presence fades the edges. data: in the order
      of VARS, the RH at 2 m, the RH of each level, then the 850 hPa height
      and temperature; ground the model's ground heights (null: sea level). */
  function tops(data, ground) {
    var n = data[0].length, top = new Uint16Array(n), on = new Uint8Array(n), L = LEVELS.length;
    var z = new Float32Array(L), rh = new Float32Array(L), z850 = data[L + 1], t850 = data[L + 2];
    for (var i = 0; i < n; i++) {
      var g = ground && isFinite(ground[i]) ? ground[i] : 0, h = RD_G * (t850[i] + 273.15);
      for (var k = 0; k < L; k++) { rh[k] = data[1 + k][i]; z[k] = z850[i] + h * LOG850[k]; }
      var t = isFinite(data[0][i]) ? layerTop(g, data[0][i], z, rh) : NONE;
      on[i] = t === NONE ? 0 : PRESENT;
      t = t === NONE ? g : t === THICK ? g + MAX_TOP : t;
      top[i] = Math.max(0, Math.min(65535, Math.round(t + 1000)));
    }
    return [top, on];
  }

  var VARS = ['relative_humidity_2m'].concat(LEVELS.map(function (p) { return 'relative_humidity_' + p + 'hPa'; }),
    ['geopotential_height_850hPa', 'temperature_850hPa']);

  if (typeof module !== 'undefined' && typeof window === 'undefined') {
    module.exports = { layerTop: layerTop, tops: tops, NONE: NONE, THICK: THICK, VARS: VARS, PRESENT: PRESENT, MAX_TOP: MAX_TOP };
    return null;
  }

  var F = WidgetFields;
  // The model's ground heights, read once before the first picture.
  var surface = null, surfaceLoading = null;
  function loadSurface() {
    if (surface || !window.WidgetOpenData) return Promise.resolve(surface);
    if (!surfaceLoading) {
      var l = new WidgetOpenData.Loader({
        base: WIND_FILES_BASE || undefined, model: MODEL, step: 1,
        importReader: function () { return import('./vendor/index.browser.js'); }
      });
      surfaceLoading = l.loadSurface().then(function (g) { surface = g ? g.values : null; return surface; });
    }
    return surfaceLoading;
  }

  function readFile(e) {
    var d = WidgetGrids.of(MODEL);
    return { meta: { nx: d.nx, ny: d.ny, west: d.x0, south: d.y0, dLon: d.dx, dLat: d.dy }, parts: tops(e.data, surface) };
  }
  /** Top and presence side by side (an RG texture): m, 0..1. */
  function unpack(parts) {
    var t = parts[0], p = parts[1], out = new Float32Array(t.length * 2);
    for (var i = 0; i < t.length; i++) { out[2 * i] = t[i] - 1000; out[2 * i + 1] = Math.min(1, p[i] / PRESENT); }
    return out;
  }

  var Frames = WidgetAnim.Frames;
  var FIELD = {
    id: 'stratus', store: 'stratus-arome-3', vars: VARS,
    // 11 variables a file of 0.8 million points: one read at a time.
    parallel: 1,
    read: readFile,
    unpack: unpack,
    grid: function (m, a, b, mix, tA, tB, at) {
      var g = { box: m, times: [(b ? at : tA) / 1000], values: a };
      if (b) { g.valuesB = b; g.mix = mix; }
      return g;
    },
    // AROME's files and runs, once its ground heights are in.
    frames: function (loader, o) {
      var c = {};
      for (var k in o) c[k] = o[k];
      c.fileModel = MODEL;
      var f = new Frames(loader, c), load = f.load;
      f.load = function () { return loadSurface().then(function () { return load.call(f); }); };
      return f;
    }
  };
  WidgetAnim.FIELDS.stratus = FIELD;

  var relief = new WidgetRelief.Relief();
  function heightAt(lat, lon) { return relief.at(lat, lon); }

  // --- the GL layer: grey under the top, a band of 2 x opts.band m ---
  var FS = WidgetTemp.TempLayerGL.FS_HEAD + WidgetRelief.GLSL + [
    'uniform sampler2D u_a, u_b;',
    'uniform float u_mix, u_opacity, u_band;',
    'uniform vec4 u_box;',
    'uniform vec3 u_col;',
    'void main() {',
    '  float lat; gridUv(lat);',
    '  float lon = fract(v_merc.x) * 360.0 - 180.0;',
    '  vec2 cell = vec2((lon - u_box.x) / u_box.z, (lat - u_box.y) / u_box.w);',
    '  if (cell.x < 0.0 || cell.y < 0.0 || cell.x > u_size.x - 1.0 || cell.y > u_size.y - 1.0) discard;',
    '  vec2 uv = (cell + 0.5) / u_size;',
    '  vec2 tp = mix(texture(u_a, uv).rg, texture(u_b, uv).rg, u_mix);',
    '  float top = tp.x;',
    '  float zp = reliefHeight();',
    '  float a = (1.0 - smoothstep(top - u_band, top + u_band, zp)) * smoothstep(0.0, 1.0, tp.y) * u_opacity;',
    '  if (a <= 0.0) discard;',
    '  fragColor = vec4(u_col * a, a);',
    '}'
  ].join('\n');

  function draw(gl, u, layer) {
    var o = layer.owner, sh = o.shown, g = sh.grid;
    if (!g) return false;
    var m = g.box, c = F.hex(opts.color);
    layer.texture(gl, 0, sh.a, m.nx, m.ny, 'rg'); gl.uniform1i(u.u_a, 0);
    layer.texture(gl, 1, sh.b, m.nx, m.ny, 'rg'); gl.uniform1i(u.u_b, 1);
    relief.bind(gl, u, layer, 2);
    gl.uniform2f(u.u_size, m.nx, m.ny);
    gl.uniform4f(u.u_box, m.west, m.south, m.dLon, m.dLat);
    gl.uniform3f(u.u_col, c[0] / 255, c[1] / 255, c[2] / 255);
    gl.uniform1f(u.u_mix, sh.mix);
    gl.uniform1f(u.u_band, opts.band);
    gl.uniform1f(u.u_opacity, opts.opacity * layer.fade);
    layer.drawn = sh.version;
    return true;
  }

  ANIM_LAYERS.stratus = function (m) {
    var l = new F.FieldLayer({ id: 'stratus', glId: 'lv-stratus-gl', fs: FS, draw: draw,
      opacity: function () { return opts.opacity; } }).addTo(m);
    var onMove = function () { relief.build(m, function () { l.shown.version++; l.redraw(); }); };
    m.on('moveend', onMove);
    onMove();
    var remove = l.remove;
    l.remove = function () { m.off('moveend', onMove); relief.clear(); remove.call(l); };
    return l;
  };

  function track() { return F.track('stratus'); }
  window.stratusSetOpacity = function (percent) {
    opts.opacity = F.percent(percent, 70);
    var t = track();
    if (t) t.layer.setOpacity(opts.opacity);
    return opts.opacity;
  };
  window.stratusOptions = function (o) {
    for (var k in o) opts[k] = o[k];
    var t = track();
    if (t) t.layer.redraw();
    return opts;
  };
  window.stratusFrames = function () { var t = track(); return t && t.frames; };   // for the test scripts

  /** The top at lat/lon (m, mixed between the two pictures) and the
      presence (0..1): { top, on }; null outside AROME. */
  function topAt(g, lat, lon) {
    var m = g.box, x = (lon - m.west) / m.dLon, y = (lat - m.south) / m.dLat;
    if (!(x >= 0 && y >= 0 && x <= m.nx - 1 && y <= m.ny - 1)) return null;
    var j = Math.min(m.nx - 2, Math.floor(x)), i = Math.min(m.ny - 2, Math.floor(y)), fx = x - j, fy = y - i, k = i * m.nx + j;
    function at(v, c) {
      var lo = v[2 * k + c] * (1 - fx) + v[2 * (k + 1) + c] * fx, up = v[2 * (k + m.nx) + c] * (1 - fx) + v[2 * (k + m.nx + 1) + c] * fx;
      return lo * (1 - fy) + up * fy;
    }
    var out = { top: at(g.values, 0), on: at(g.values, 1) };
    if (g.valuesB && g.mix > 0) { out.top += (at(g.valuesB, 0) - out.top) * g.mix; out.on += (at(g.valuesB, 1) - out.on) * g.mix; }
    return out;
  }
  window.stratusAt = function (lat, lon) {
    var t = track(), g = t && t.layer.grid;
    var s = g && topAt(g, lat, lon);
    return s ? { top: s.top, on: s.on, ground: heightAt(lat, lon) } : null;
  };

  // --- the Ctrl readout: under or over the layer, and its top ---
  var ICON = '<svg viewBox="0 0 16 16" width="20" height="20"><path d="M1 9h14v4H1z" fill="currentColor" opacity="0.8"/><path d="M5 6l3-4 3 4" stroke="currentColor" stroke-width="1.4" fill="none"/></svg>';
  addReadout(track, function (t, ll) {
    var g = t.layer.grid;
    if (!g) return '';
    var s = topAt(g, ll.lat, ll.lng);
    if (!s || s.on < 0.5) return '';
    var top = s.top, h = heightAt(ll.lat, ll.lng);
    // A thick layer's top is MAX_TOP over the model's ground: far over the relief.
    if (isFinite(h) && top - h > MAX_TOP - 600) return readoutRow(ICON, opts.color, tr('stratusThick', 'Low cloud: thick, no top under 3000 m'));
    var r = localNumber(Math.round(top / 50) * 50, 0) + ' m';
    var key = !isFinite(h) ? ['stratusTop', 'Low cloud, top about %1'] : h < top ? ['stratusUnder', 'Under the low cloud (top about %1)'] : ['stratusOver', 'Above the low cloud (top about %1)'];
    return readoutRow(ICON, opts.color, tr(key[0], key[1]).replace('%1', r));
  });

  return { layerTop: layerTop, tops: tops, opts: opts, MODEL: MODEL };
})();
