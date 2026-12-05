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

// === RELIEF OF THE VIEW (glue-fog.js) ===
// The elevation of the view in one texture, as the temperature's
// (TempLayerGL._buildAtlas), for the layers drawn against the relief: the
// fog and the low cloud. Each layer has its own (new Relief()); the tiles
// are the temperature's (_tempDem), read once for all.
var WidgetRelief = (function () {
  'use strict';
  var MERC_MAX = 85.0511287798;
  function mercY(lat) { var s = Math.sin(lat * Math.PI / 180); return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI); }

  function Relief() { this.atlas = null; this.token = 0; }
  /** Made again for map's view (at most 36 tiles), then onReady(). */
  Relief.prototype.build = function (map, onReady) {
    var self = this, dem = typeof _tempDem !== 'undefined' ? _tempDem : null;
    if (!map || !dem) return;
    var token = ++this.token;
    var z = Math.max(0, Math.min(12, Math.round(map.getZoom())));
    var b = map.getBounds(), w = b.getWest(), e = b.getEast();
    var n = Math.min(MERC_MAX, b.getNorth()), s = Math.max(-MERC_MAX, b.getSouth());
    var x0, x1, y0, y1, N;
    for (;;) {
      N = Math.pow(2, z);
      if (e - w >= 360) { x0 = 0; x1 = N - 1; } else { x0 = Math.floor((w + 180) / 360 * N); x1 = Math.floor((e + 180) / 360 * N); }
      y0 = Math.max(0, Math.floor(mercY(n) * N)); y1 = Math.min(N - 1, Math.floor(mercY(s) * N));
      if ((x1 - x0 + 1) * (y1 - y0 + 1) <= 36 || z === 0) break;
      z--;
    }
    var wrap = function (x) { return ((x % N) + N) % N; }, jobs = [];
    for (var ty = y0; ty <= y1; ty++) for (var tx = x0; tx <= x1; tx++) jobs.push(dem.ensureTile(z, wrap(tx), ty));
    Promise.all(jobs).then(function () {
      if (token !== self.token) return;
      var cols = x1 - x0 + 1, rows = y1 - y0 + 1, W = cols * 256, data = new Float32Array(W * rows * 256);
      for (var ty = y0; ty <= y1; ty++) {
        for (var tx = x0; tx <= x1; tx++) {
          var t = dem.tileData(z, wrap(tx), ty), ox = (tx - x0) * 256, oy = (ty - y0) * 256;
          for (var r = 0; r < 256; r++) {
            var dst = (oy + r) * W + ox;
            if (t) data.set(t.subarray(r * 256, r * 256 + 256), dst);
            else data.fill(-9999, dst, dst + 256);
          }
        }
      }
      self.atlas = { data: data, w: W, h: rows * 256, rect: [x0 / N, y0 / N, (x1 + 1) / N, (y1 + 1) / N] };
      onReady();
    });
  };
  Relief.prototype.clear = function () { this.token++; this.atlas = null; };
  /** Height of the relief at lat/lon; NaN when unknown. */
  Relief.prototype.at = function (lat, lon) {
    var a = this.atlas;
    if (!a) return NaN;
    var x = (lon + 180) / 360, y = mercY(lat), r = a.rect;
    if (x < r[0]) x += 1; else if (x >= r[2]) x -= 1;
    var u = (x - r[0]) / (r[2] - r[0]), v = (y - r[1]) / (r[3] - r[1]);
    if (!(u >= 0 && u < 1 && v >= 0 && v < 1)) return NaN;
    var h = a.data[Math.floor(v * a.h) * a.w + Math.floor(u * a.w)];
    return h > -1000 ? Math.max(0, h) : NaN;
  };
  /** Its texture on unit `unit` (u_dem, u_rect, u_hasDem of GLSL). */
  Relief.prototype.bind = function (gl, u, layer, unit) {
    var a = this.atlas;
    gl.uniform1f(u.u_hasDem, a ? 1 : 0);
    if (!a) return;
    layer.texture(gl, unit, a.data, a.w, a.h); gl.uniform1i(u.u_dem, unit);
    gl.uniform4fv(u.u_rect, a.rect);
  };
  /** The height of the fragment, 0 where unknown (after FS_HEAD). */
  var GLSL = [
    'uniform sampler2D u_dem;',
    'uniform float u_hasDem;',
    'uniform vec4 u_rect;',
    'float reliefHeight() {',
    '  if (u_hasDem < 0.5) return 0.0;',
    '  float ax = v_merc.x;',
    '  if (ax < u_rect.x) ax += 1.0; else if (ax >= u_rect.z) ax -= 1.0;',
    '  vec2 duv = vec2((ax - u_rect.x) / (u_rect.z - u_rect.x), (v_merc.y - u_rect.y) / (u_rect.w - u_rect.y));',
    '  if (duv.x < 0.0 || duv.x > 1.0 || duv.y < 0.0 || duv.y > 1.0) return 0.0;',
    '  float h = texture(u_dem, duv).r;',
    '  return h > -1000.0 ? max(0.0, h) : 0.0;',
    '}'
  ].join('\n') + '\n';
  return { Relief: Relief, GLSL: GLSL };
})();

// === FOG (glue-fog.js; after glue-humidity.js) ===
// Whether the ground is in the cloud, point by point of the relief, from
// ICON-D2 (DWD, 2 km, runs every 3 h, 48 h ahead), as a white veil in the
// animation, layer 'fog'. The model's own fog is at the mean height of its
// 2 km cells; a crest or a valley of the relief is not. So the humidity is
// taken at the height of each point (the relief of the view, WidgetRelief):
//  - the saturation of the air: its RH over water above 0 C, over ice
//    below (a freezing fog is saturated over ice: 92 % over water at -8 C);
//  - in height, from 2 m over the model's ground up to 850, 700 and 600 hPa
//    (those over the ground only), linear between them; ICON-EU through
//    950 and 925 hPa as well (LOW_P);
//  - a point higher than the model's ground gets the air of that ground
//    pushed up the slope (half the height, 250 m at most), cooled by
//    9.8 K/km, when the air is not stable (lapse rate from 2 m to 850 hPa
//    over 2 K/km, in full from 6.5): a summit over a sea of clouds stays
//    clear, a summit in a moist wind goes into the cloud.
// The chance of fog is 0.9 x smoothstep(92.5, 103) of that saturation (%).
// Checked against the visibility of 27 stations, 19 to 26 Nov. 2026
// (Feldberg, Brocken, Aigoual, Zugspitze, Sonnblick...): Heidke 0.73, the
// model's visibility alone 0.59; and against 12 webcams of the Vosges on
// 26 Nov. (fog in the morning, sun at noon from 1 100 m up, fog again
// afterwards): 90 % right. ICON-D2 does better than AROME there (0.62
// against 0.53 without the lifting). Around ICON-D2's area, ICON-EU (7 km,
// runs every 3 h, 30 h ahead in the files) the same way: 0.70 against 0.75
// at the same stations and hours. Finer models elsewhere fell short (HRRR
// 0.32, HRDPS 0.25, UKMO 2 km 0.36, 27 Nov. 2026): the layer covers
// Europe only. Where ICON-D2 has its four cells, ICON-D2; else ICON-EU.
// Past their files (48 h, 30 h), ECMWF IFS 0.25 degree takes over in
// ICON-EU's box, up to 6 days: 0.56 at the same stations (its ground is
// lower than the summits, 822 m at the Feldberg for 1 490 m: the profile
// from its 2 m up to 850 hPa covers them, the lifting stays at 250 m).
// The switch is sharp, at the hour after a model's last file: the legend
// names the models drawn (inUse). opts.limits draws the edge of each
// model's area.
// Kept a picture: per cell three bytes (saturation at 2 m, temperature at
// 2 m, saturation at 850 hPa), per tile of 4 x 4 cells (one for ECMWF)
// the heights of the three levels, the 850 hPa temperature and the
// saturation at 700 and 600 hPa (smooth enough at 8 km; 850 hPa is not,
// near the relief); for ICON-EU two bytes more a cell, the saturation at
// 950 and 925 hPa, their heights worked out from 850 hPa.
// A FieldLayer of glue-fields.js. window.fogSetOpacity, fogOptions.
var WidgetFog = (function () {
  'use strict';
  var MODEL = 'dwd_icon_d2', EU_MODEL = 'dwd_icon_eu', EC_MODEL = 'ecmwf_ifs025';
  var T = 4;                      // cells a tile, each way (ECMWF: 1, its cells are 25 km)
  var LO = 92.5, HI = 103, TOP = 0.9;
  var STABLE = 2, MIXED = 6.5;    // K/km: no lifting, lifting in full
  var LIFT_CAP = 250, DRY = 0.0098;
  var NAN = 255;
  // limits: the edge of each model's area, in its color.
  var opts = { opacity: 0.85, color: '#eef1f4', limits: false, d2Line: '#ff8c42', euLine: '#5aa9ff', ecLine: '#c77dff' };

  // ICON-EU's runs, as the bucket held them on 2026-11-27 (and its native
  // folder on 2026-12-02): one every 3 h,
  // its files every hour up to 30 h (not one of WidgetModels: the wind and
  // the temperature do not take it).
  var HOUR = 3600e3, EU_EVERY = 3, EU_RANGE = 30, EU_SCAN = 96;
  // Its grid (bounding box of its latest.json, 2026-11-27), as the boxes kept with the pictures.
  var EU_BOX = { nx: 1377, ny: 657, west: -23.5, south: 29.5, dLon: 0.0625, dLat: 0.0625, t: T };
  // ECMWF's world grid (south row first, from 180 W) and the part of it
  // kept: ICON-EU's box, where it was measured.
  var WORLD = { nx: 1440, ny: 721, west: -180, south: -90, d: 0.25 };
  var EC_BOX = { nx: 345, ny: 165, west: -23.5, south: 29.5, dLon: 0.25, dLat: 0.25, t: 1 };
  /** The points of a field of ECMWF's world grid inside box b (rows south first). */
  function cropWorld(v, b) {
    var out = new Float32Array(b.nx * b.ny);
    var c0 = Math.round((b.west - WORLD.west) / WORLD.d), r0 = Math.round((b.south - WORLD.south) / WORLD.d);
    for (var r = 0; r < b.ny; r++) {
      var src = (r0 + r) * WORLD.nx;
      for (var c = 0; c < b.nx; c++) out[r * b.nx + c] = v[src + ((c0 + c) % WORLD.nx + WORLD.nx) % WORLD.nx];
    }
    return out;
  }
  function utcHour(ms) { return new Date(ms).getUTCHours(); }
  var EU = {
    /** The newest run, no newer than latestRefMs, that reaches validMs. */
    runFor: function (validMs, latestRefMs) {
      if (validMs == null) return null;
      var r = Math.floor(Math.min(validMs, latestRefMs) / HOUR) * HOUR;
      for (var k = 0; k <= EU_SCAN; k++, r -= HOUR) {
        if (utcHour(r) % EU_EVERY === 0 && validMs - r <= EU_RANGE * HOUR) return r;
      }
      return null;
    },
    hasFile: function (validMs, runMs) {
      if (validMs == null || runMs == null) return false;
      var lead = validMs - runMs;
      return lead >= 0 && lead % HOUR === 0 && lead <= EU_RANGE * HOUR && utcHour(runMs) % EU_EVERY === 0;
    }
  };
  var VARS = ['relative_humidity_2m', 'temperature_2m', 'relative_humidity_850hPa', 'relative_humidity_700hPa',
    'relative_humidity_600hPa', 'geopotential_height_850hPa', 'temperature_850hPa', 'temperature_700hPa'];
  // ICON-EU's low levels, between 2 m and 850 hPa, where the stratus of an
  // inversion lies (700 to 1 200 m): read besides by ICON-EU only. Against
  // 173 webcams of Europe (30 Nov. to 4 Dec. 2026) Heidke 0.06 to 0.30, and
  // 0.28 to 0.44 on 165 others (27 to 29 Nov.), no fog seen before lost;
  // 925 hPa does most of it. ICON-D2 has no 925 hPa and its 950 brought
  // nothing on the second episode: left as it was.
  var LOW_P = [950, 925];
  var EU_VARS = VARS.concat(['relative_humidity_950hPa', 'temperature_950hPa', 'relative_humidity_925hPa', 'temperature_925hPa']);
  /** The variables read from a model's files. */
  function varsOf(model) { return model === EU_MODEL ? EU_VARS : VARS; }

  function esw(t) { return 6.112 * Math.exp(17.62 * t / (243.12 + t)); }
  function esi(t) { return 6.112 * Math.exp(22.46 * t / (272.62 + t)); }
  function es(t) { return t < 0 ? esi(t) : esw(t); }
  /** Saturation (%) of air at rh % (over water) and t C: over ice below 0. */
  function sat(rh, t) { return t < 0 ? rh * esw(t) / esi(t) : rh; }

  var RD_G = 287.05 / 9.80665, L87 = Math.log(850 / 700), L76 = Math.log(700 / 600);
  /** Heights of 850, 700 and 600 hPa (m): 700 by the hypsometric equation
      at the mean of the two temperatures, 600 at T700 - 3.5 (7 K colder at
      600 hPa); 15 m off at most against ICON-D2's own heights. */
  function heights(z850, t850, t700) {
    var z700 = z850 + RD_G * (t850 + t700 + 2 * 273.15) / 2 * L87;
    return [z850, z700, z700 + RD_G * (t700 + 273.15 - 3.5) * L76];
  }

  /** Height (m) of the pressure level p under 850 hPa: down from z850 by
      the hypsometric equation, the layer 3 K warmer than t850 (10 m off
      as a median against ICON-EU's own heights, 19 m for 95 %). */
  function lowHeight(z850, t850, p) { return z850 - RD_G * (t850 + 273.15 + 3) * Math.log(p / 850); }

  function smoothstep(a, b, x) { var t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); }
  /** Chance of fog (0..TOP) at a saturation s %. */
  function chance(s) { return TOP * smoothstep(LO, HI, s); }

  /** Saturation (%) at height h of a column { z0 (model ground), s2, t2
      (2 m), s850, z850, z700, z600, t850, s700, s600, and for ICON-EU
      s950, s925 }. The shader's own. */
  function value(c, h) {
    var za = c.z0 + 2, sa = c.s2, s = sa, zl = [c.z850, c.z700, c.z600], sl = [c.s850, c.s700, c.s600];
    if ('s950' in c) {
      zl = [lowHeight(c.z850, c.t850, 950), lowHeight(c.z850, c.t850, 925)].concat(zl);
      sl = [c.s950, c.s925].concat(sl);
    }
    if (h > za) {
      for (var k = 0; k < zl.length; k++) {
        if (!(zl[k] > c.z0 + 10) || !isFinite(sl[k])) continue;
        if (h <= zl[k]) { s = sa + (sl[k] - sa) * (h - za) / Math.max(1, zl[k] - za); break; }
        za = zl[k]; sa = sl[k]; s = sa;
      }
    }
    var d = h - c.z0;
    if (d > 0) {
      var lapse = c.z850 > c.z0 + 50 ? (c.t2 - c.t850) / (c.z850 - c.z0) * 1000 : MIXED;
      var f = Math.max(0, Math.min(1, (lapse - STABLE) / (MIXED - STABLE)));
      var dl = Math.min(d / 2, LIFT_CAP);
      var lifted = c.s2 * es(c.t2) / es(c.t2 - DRY * dl) * Math.exp(-dl / 8000);
      s += f * Math.max(0, lifted - s);
    }
    return s;
  }

  var TILE = T;
  function byte2(v, off) { return isFinite(v) ? Math.max(0, Math.min(254, Math.round((v + off) * 2))) : NAN; }
  /** A file kept: [cells (3 bytes a cell: saturation at 2 m, temperature
      at 2 m, saturation at 850 hPa; halves, the temperature from -60 C),
      tiles (6 x 16 bits a tile of T x T cells: the heights of 850, 700,
      600 hPa + 1000, T850 + 100 in hundredths, saturation at 700 and 600
      hPa in hundredths)], and for ICON-EU (data of EU_VARS) low (2 bytes
      a cell: saturation at 950 and 925 hPa, halves). data in the order of VARS; ground the model's
      ground heights (null: sea level). The saturation of a level is the
      mean of the cells it is over the ground of (any, when none). */
  function pack(data, ground, nx, ny, t) {
    var T = t || TILE, n = nx * ny, tx = Math.ceil(nx / T), ty = Math.ceil(ny / T), nt = tx * ty;
    var cells = new Uint8Array(3 * n), acc = new Float64Array(nt * 10);
    var rh2 = data[0], t2 = data[1], rh850 = data[2], rh700 = data[3], rh600 = data[4], z850 = data[5], t850 = data[6], t700 = data[7];
    for (var i = 0; i < ny; i++) {
      var row = Math.floor(i / T) * tx;
      for (var j = 0; j < nx; j++) {
        var c = i * nx + j, g = ground && isFinite(ground[c]) ? ground[c] : 0;
        cells[3 * c] = byte2(sat(rh2[c], t2[c]), 0);
        cells[3 * c + 1] = byte2(t2[c], 60);
        cells[3 * c + 2] = byte2(sat(rh850[c], t850[c]), 0);
        if (!isFinite(z850[c]) || !isFinite(t850[c]) || !isFinite(t700[c])) continue;
        var z = heights(z850[c], t850[c], t700[c]), q = (row + Math.floor(j / T)) * 10;
        var s7 = sat(rh700[c], t700[c]), s6 = sat(rh600[c], t700[c] - 7);
        acc[q] += z[0]; acc[q + 1] += z[1]; acc[q + 2] += z[2]; acc[q + 3] += t850[c]; acc[q + 4]++;
        if (isFinite(s7)) { if (z[1] > g + 10) { acc[q + 5] += s7; acc[q + 6]++; } acc[q + 8] += s7; acc[q + 9]++; }
        if (isFinite(s6)) { acc[q + 7] += s6; }
      }
    }
    var tiles = new Uint16Array(6 * nt);
    for (var k = 0; k < nt; k++) {
      var a = k * 10, m = acc[a + 4], o = 6 * k;
      if (!m) { tiles[o] = tiles[o + 1] = tiles[o + 2] = 1000; tiles[o + 3] = 10000; continue; }
      var w16 = function (v) { return Math.max(0, Math.min(65535, Math.round(v))); };
      tiles[o] = w16(acc[a] / m + 1000); tiles[o + 1] = w16(acc[a + 1] / m + 1000); tiles[o + 2] = w16(acc[a + 2] / m + 1000);
      tiles[o + 3] = w16((acc[a + 3] / m + 100) * 100);
      tiles[o + 4] = w16((acc[a + 6] ? acc[a + 5] / acc[a + 6] : acc[a + 9] ? acc[a + 8] / acc[a + 9] : 0) * 100);
      tiles[o + 5] = w16(acc[a + 7] / m * 100);
    }
    if (data.length <= VARS.length) return [cells, tiles];
    var low = new Uint8Array(2 * n), r950 = data[8], t950 = data[9], r925 = data[10], t925 = data[11];
    for (var c2 = 0; c2 < n; c2++) {
      low[2 * c2] = byte2(sat(r950[c2], t950[c2]), 0);
      low[2 * c2 + 1] = byte2(sat(r925[c2], t925[c2]), 0);
    }
    return [cells, tiles, low];
  }
  /** The tiles in full: ta (z850, z700, z600, t850) and tb (s700, s600). */
  function unpack(parts) {
    var t = parts[1], nt = t.length / 6, ta = new Float32Array(4 * nt), tb = new Float32Array(2 * nt);
    for (var k = 0; k < nt; k++) {
      var o = 6 * k;
      ta[4 * k] = t[o] - 1000; ta[4 * k + 1] = t[o + 1] - 1000; ta[4 * k + 2] = t[o + 2] - 1000; ta[4 * k + 3] = t[o + 3] / 100 - 100;
      tb[2 * k] = t[o + 4] / 100; tb[2 * k + 1] = t[o + 5] / 100;
    }
    var u = { cells: parts[0], ta: ta, tb: tb };
    if (parts[2]) u.low = parts[2];
    return u;
  }

  /** The column at lat/lon of a grid g ({ box, values, valuesB, mix }),
      ground the model's ground heights: cells bilinear, tiles bilinear
      between their centres; null outside the box or without a value. */
  function columnAt(g, ground, lat, lon) {
    var m = g.box, T = m.t || TILE, x = (lon - m.west) / m.dLon, y = (lat - m.south) / m.dLat;
    if (!(x >= 0 && y >= 0 && x <= m.nx - 1 && y <= m.ny - 1)) return null;
    function one(u) {
      var j = Math.min(m.nx - 2, Math.floor(x)), i = Math.min(m.ny - 2, Math.floor(y)), fx = x - j, fy = y - i;
      var ks = [i * m.nx + j, i * m.nx + j + 1, (i + 1) * m.nx + j, (i + 1) * m.nx + j + 1], ws = [(1 - fx) * (1 - fy), fx * (1 - fy), (1 - fx) * fy, fx * fy];
      var c = { z0: 0, s2: 0, t2: 0, s850: 0 };
      for (var q = 0; q < 4; q++) {
        var b = u.cells, k = ks[q];
        if (b[3 * k] === NAN || b[3 * k + 1] === NAN || b[3 * k + 2] === NAN) return null;
        c.z0 += ws[q] * (ground && isFinite(ground[k]) ? ground[k] : 0);
        c.s2 += ws[q] * b[3 * k] / 2; c.t2 += ws[q] * (b[3 * k + 1] / 2 - 60); c.s850 += ws[q] * b[3 * k + 2] / 2;
      }
      var tx = Math.ceil(m.nx / T), ty = Math.ceil(m.ny / T), X = (x + 0.5) / T - 0.5, Y = (y + 0.5) / T - 0.5;
      var tj = Math.floor(X), ti = Math.floor(Y), gx = X - tj, gy = Y - ti;
      var tk = function (a, b2) { return Math.min(ty - 1, Math.max(0, a)) * tx + Math.min(tx - 1, Math.max(0, b2)); };
      var ts = [tk(ti, tj), tk(ti, tj + 1), tk(ti + 1, tj), tk(ti + 1, tj + 1)], tw = [(1 - gx) * (1 - gy), gx * (1 - gy), (1 - gx) * gy, gx * gy];
      c.z850 = c.z700 = c.z600 = c.t850 = c.s700 = c.s600 = 0;
      for (q = 0; q < 4; q++) {
        var t = ts[q], w = tw[q];
        c.z850 += w * u.ta[4 * t]; c.z700 += w * u.ta[4 * t + 1]; c.z600 += w * u.ta[4 * t + 2]; c.t850 += w * u.ta[4 * t + 3];
        c.s700 += w * u.tb[2 * t]; c.s600 += w * u.tb[2 * t + 1];
      }
      // ICON-EU's low levels: NaN where a cell has none.
      if (u.low) {
        c.s950 = c.s925 = 0;
        for (q = 0; q < 4; q++) {
          var l = u.low, kq = ks[q];
          c.s950 += ws[q] * (l[2 * kq] === NAN ? NaN : l[2 * kq] / 2);
          c.s925 += ws[q] * (l[2 * kq + 1] === NAN ? NaN : l[2 * kq + 1] / 2);
        }
      }
      return c;
    }
    var a = one(g.values);
    if (!a || !g.valuesB || !(g.mix > 0)) return a;
    var b = one(g.valuesB);
    if (!b) return a;
    for (var key in a) a[key] += (b[key] - a[key]) * g.mix;
    return a;
  }

  /** A model's ground heights in the order of its files (south first, m.nx
      a row): as read for a grid of WidgetGrids; the loader gives the others
      north first, with a column more at +180. */
  function fileOrder(v, m) {
    var n = m.nx * m.ny;
    if (!v || v.length === n) return v;
    var cols = m.nx + 1, out = new Float32Array(n);
    for (var r = 0; r < m.ny; r++) out.set(v.subarray(r * cols, r * cols + m.nx), (m.ny - 1 - r) * m.nx);
    return out;
  }

  /** A ground with its sea as NaN: ICON-D2 gives NaN there, ICON-EU -999. */
  function cleanGround(v) {
    for (var i = 0; i < v.length; i++) if (v[i] < -500) v[i] = NaN;
    return v;
  }

  /** { c (the column), model ('d2', or outer: 'eu' by default, 'ec') } at
      lat/lon: ICON-D2's grid gD where its four cells have a value, else
      the outer model's gE; zD, zE their ground heights; null outside both. */
  function pickColumn(gD, zD, gE, zE, lat, lon, outer) {
    var c = gD && columnAt(gD, zD, lat, lon);
    if (c) return { c: c, model: 'd2' };
    c = gE && columnAt(gE, zE, lat, lon);
    return c ? { c: c, model: outer || 'eu' } : null;
  }

  /** The models the legend names for grid g (ECMWF's, g.d2 and g.eu
      those of ICON-D2 and ICON-EU at the same time, null when out of
      their files): { inner: 'd2' or null, outer: 'eu' or 'ec' }. Over the
      step after a model's last file it fades into the next one (blend):
      named while it weighs half or more. */
  function inUse(g) {
    var full = function (x) { return !!(x && x.fade >= 0.5); };
    return { inner: full(g.d2) ? 'd2' : null, outer: full(g.eu) ? 'eu' : 'ec' };
  }

  /** The chance drawn from each model's: aD ICON-D2's (null outside it)
      with its weight wD (its fade, 0 to 1), aE ICON-EU's with wE, aC
      ECMWF's (null when not read: ICON-EU has the hour). ICON-EU fades
      into ECMWF, ICON-D2 into those around it; a model fading with none
      behind it fades out. The shader's own. */
  function blend(aD, wD, aE, wE, aC) {
    var o = aE != null && wE > 0 ? (aC != null ? aC + (aE - aC) * wE : aE * wE) : aC;
    if (aD != null && wD > 0) return o != null ? o + (aD - o) * wD : aD * wD;
    return o != null ? o : 0;
  }

  /** Whether ECMWF's picture at t is left unread: ICON-EU, which covers
      the same box, has t and the aheadH hours after (covers(t)), so it
      weighs in full and ECMWF never shows there. Over the hours where
      ICON-EU gives way (rampWeight) ECMWF is read. */
  function ecSkipped(t, covers, aheadH) {
    return !!(covers(t) && covers(t + aheadH * 3600e3));
  }

  // Over the last RAMP_H hours before a model's first missing picture, its
  // weight goes down to nothing, the next model up: the play shows one
  // picture a step (3 h), and a switch within one step showed a jump from
  // 2 km to 25 km.
  var RAMP_H = 15;
  /** The weight of a model at time t (ms): 1, down to 0 over rampMs before
      the first of its times after t that will never come (gone(j)). */
  function rampWeight(times, gone, t, rampMs) {
    for (var j = 0; j < times.length; j++) {
      if (times[j] > t && gone(j)) return Math.max(0, Math.min(1, (times[j] - t) / rampMs));
    }
    return 1;
  }

  /** How often the layer was right when it showed fog (%), by how far
      ahead the hour shown is: the cameras of the Vosges, 27 Nov. to
      2 Dec. 2026, chance over 45 %. ICON-D2 up to 12 h: 27 right out of
      56; 24 to 47 h: 23 of 78, 24 of 76; ECMWF past 48 h: 11 of 82.
      Past hours: as the nearest ones. */
  function accuracy(validMs, nowMs) {
    var h = (validMs - nowMs) / 3600e3;
    return h <= 12 ? 50 : h <= 48 ? 30 : 15;
  }

  if (typeof module !== 'undefined' && typeof window === 'undefined') {
    module.exports = { varsOf: varsOf, lowHeight: lowHeight, LOW_P: LOW_P, sat: sat, esw: esw, esi: esi, heights: heights, value: value, chance: chance, pack: pack, unpack: unpack,
      columnAt: columnAt, pickColumn: pickColumn, inUse: inUse, blend: blend, ecSkipped: ecSkipped, rampWeight: rampWeight, accuracy: accuracy, fileOrder: fileOrder, cleanGround: cleanGround, cropWorld: cropWorld,
      EU: EU, EU_BOX: EU_BOX, EC_BOX: EC_BOX, VARS: VARS, T: T, opts: opts };
    return null;
  }

  var F = WidgetFields;
  // Each model's ground heights, read once before the first picture; with
  // no NaN for the texture (the sea: 0).
  var surfaces = {}, surfacesLoading = null;
  function loadSurface(model) {
    var l = new WidgetOpenData.Loader({
      base: WIND_FILES_BASE || undefined, model: model, step: 1,
      importReader: function () { return import('./vendor/index.browser.js'); }
    });
    return l.loadSurface().then(function (g) {
      if (!g) return;
      var v = model === EC_MODEL ? cropWorld(fileOrder(g.values, WORLD), EC_BOX) : Float32Array.from(fileOrder(g.values, boxOf(model)));
      v = cleanGround(v);
      var tex = new Float32Array(v.length);
      for (var i = 0; i < v.length; i++) tex[i] = isFinite(v[i]) ? v[i] : 0;
      surfaces[model] = { values: v, tex: tex };
    }, function (err) { console.warn('[anim] fog: ground of ' + model + ': ' + err); });
  }
  function loadSurfaces() {
    if (!window.WidgetOpenData) return Promise.resolve();
    return surfacesLoading || (surfacesLoading = Promise.all([loadSurface(MODEL), loadSurface(EU_MODEL), loadSurface(EC_MODEL)]));
  }
  function ground(model) { return surfaces[model] ? surfaces[model].values : null; }

  function boxOf(model) {
    if (model === EU_MODEL) return EU_BOX;
    if (model === EC_MODEL) return EC_BOX;
    var d = WidgetGrids.of(model);
    return { nx: d.nx, ny: d.ny, west: d.x0, south: d.y0, dLon: d.dx, dLat: d.dy, t: T };
  }
  function readFile(e, t, model) {
    var m = boxOf(model), data = model === EC_MODEL ? e.data.map(function (v) { return cropWorld(v, EC_BOX); }) : e.data;
    return { meta: m, parts: pack(data, ground(model), m.nx, m.ny, m.t) };
  }

  var Frames = WidgetAnim.Frames;
  function copy(o) { var c = {}; for (var k in o) c[k] = o[k]; return c; }
  var FIELD = {
    // Pictures read from ICON's native grid (glue-native.js) since 2026-12-02,
    // ICON-EU's with its low levels since 2026-12-05: a new name each time,
    // so none of the pictures kept before is mixed in.
    id: 'fog', store: 'fog-icon-native-2', vars: varsOf,
    // 8 variables a file of 0.9 million points: one read at a time (the
    // reader's heap cannot grow: see Gate).
    parallel: 1,
    read: readFile,
    unpack: unpack,
    grid: function (m, a, b, mix, tA, tB, at) {
      var g = { box: m, times: [(b ? at : tA) / 1000], values: a };
      if (b) { g.valuesB = b; g.mix = mix; }
      return g;
    },
    // ECMWF's files and runs (6 days), once the ground heights are in;
    // ICON-D2's and ICON-EU's pictures read along (f.d2, f.eu), each grid
    // of ECMWF bringing theirs at the same position (g.d2, g.eu, null or
    // with a fade under 1 past their files: see blend). ECMWF is not read
    // where ICON-EU has the hour (ecSkipped): its grid there has no values.
    frames: function (loader, o) {
      var c = copy(o);
      c.fileModel = EC_MODEL;
      var f = new Frames(loader, c);
      function along(model, key) {
        var e = copy(o);
        e.fileModel = model;
        e.reuse = o.reuse && o.reuse[key] || null;
        e.onFrame = function (i) { f.onFrame(i); };
        return new Frames(loader, e);
      }
      var d2 = f.d2 = along(MODEL, 'd2'), eu = f.eu = along(EU_MODEL, 'eu');
      eu.schedule = EU;
      var both = [d2, eu], names = { d2: 'ICON-D2', eu: 'ICON-EU' };
      var load = f.load, dress = f._dress, stop = f.stop, pause = f.pause, newRun = f.newRun, plan = f._plan, gridAt = f.gridAt, grid = f.grid;
      var euRef = null, skipped = {}, ecPlan = null;
      function covers(t) {
        if (euRef == null) return false;
        var r = EU.runFor(t, euRef);
        return r != null && EU.hasFile(t, r);
      }
      f._plan = function (latest) {
        var p = ecPlan = plan.call(f, latest);
        return {
          runOf: function (t) { return skipped[t] ? null : p.runOf(t); },
          between: p.between
        };
      };
      // ICON-EU's pictures that did not come: ECMWF read there after all.
      function fillGaps() {
        if (!ecPlan || f.stopped) return;
        for (var i = 0; i < f.times.length; i++) {
          var t = f.times[i];
          var whole = true;
          for (var j = i; j < f.times.length && f.times[j] <= t + RAMP_H * 3600e3; j++) if (!eu.packed[j]) whole = false;
          if (skipped[t] && !whole) {
            delete skipped[t];
            f.failed[i] = false;
            f._read(i, ecPlan.runOf(t));
          }
        }
      }
      f.load = function () {
        return loadSurfaces().then(function () {
          return eu._latest().then(function (l) { return Date.parse(l.reference_time); }, function () { return null; });
        }).then(function (ref) {
          euRef = ref;
          f.times.forEach(function (t) { if (ecSkipped(t, covers, RAMP_H)) skipped[t] = true; });
          var ends = [d2, eu].map(function (x, k) {
            return x.load().catch(function (err) { console.warn('[anim] fog, ' + names[k ? 'eu' : 'd2'] + ': ' + err); });
          });
          ends[1].then(fillGaps);
          return load.call(f);
        });
      };
      // A picture of ECMWF left unread: a grid without values, with the
      // others' pictures.
      function bare(pos) {
        var i = Math.floor(pos);
        if (!skipped[f.times[i]]) return null;
        return f._dress({ box: EC_BOX, times: [f.timeAt(pos) / 1000], values: null }, pos);
      }
      f.gridAt = function (pos) { return gridAt.call(f, pos) || bare(pos); };
      var ready = f.ready, progress = f.progress;
      f.ready = function (i) { return ready.call(f, i) || !!skipped[f.times[i]] && (eu.ready(i) || eu.gone(i)); };
      // The three models' reading together, for the loading bar.
      f.progress = function () {
        var p = [progress.call(f), d2.progress(), eu.progress()];
        return { done: p[0].done + p[1].done + p[2].done, total: p[0].total + p[1].total + p[2].total };
      };
      f.grid = function (i) { return grid.call(f, i) || bare(i); };
      f._dress = function (g, pos) {
        g = dress.call(f, g, pos);
        var t = f.timeAt(pos);
        [['d2', d2], ['eu', eu]].forEach(function (p) {
          var x = p[1].fineAt(pos);
          if (x) x.fade *= rampWeight(p[1].times, function (j) { return p[1].gone(j); }, t, RAMP_H * 3600e3);
          g[p[0]] = x;
        });
        return g;
      };
      f.stop = function () { both.forEach(function (x) { x.stop(); }); stop.call(f); };
      f.pause = function () { both.forEach(function (x) { x.pause(); }); pause.call(f); };
      f.newRun = function () {
        return Promise.all([newRun.call(f), d2.newRun(), eu.newRun()]).then(function (r) { return r[0] || r[1] || r[2]; });
      };
      return f;
    }
  };
  WidgetAnim.FIELDS.fog = FIELD;

  // --- the GL layer: value() of each point of the relief ---
  var MODEL_GLSL = [
    // A cell's value read at its centre: none outside the grid or where it has none.
    'bool okAt(sampler2D ca, vec2 size, vec2 k) {',
    '  if (k.x < 0.0 || k.y < 0.0 || k.x > size.x - 1.0 || k.y > size.y - 1.0) return false;',
    '  vec3 c = texture(ca, (k + 0.5) / size).rgb * 255.0;',
    '  return max(c.r, max(c.g, c.b)) < 254.5;',
    '}',
    // The four cells read at cell all have a value.
    'bool usable(sampler2D ca, vec2 size, vec2 cell) {',
    '  vec2 k = floor(cell);',
    '  return okAt(ca, size, k) && okAt(ca, size, k + vec2(1.0, 0.0)) && okAt(ca, size, k + vec2(0.0, 1.0)) && okAt(ca, size, k + vec2(1.0));',
    '}',
    'float esat(float t) { return t < 0.0 ? 6.112 * exp(22.46 * t / (272.62 + t)) : 6.112 * exp(17.62 * t / (243.12 + t)); }',
    // value() of JavaScript at height h, cell of a model of size cells,
    // its tiles spanning tiles cells, its two pictures mixed by mx.
    // xa, xb: ICON-EU's low levels (low 1), 950 and 925 hPa; none for the others (low 0).
    'float satAt(sampler2D ca, sampler2D cb, sampler2D zt, sampler2D ta0, sampler2D ta1, sampler2D sb0, sampler2D sb1,',
    '            sampler2D xa, sampler2D xb, float low, vec2 size, vec2 tiles, float mx, vec2 cell, float h) {',
    '  vec2 uv = (cell + 0.5) / size, tv = (cell + 0.5) / tiles;',
    '  vec3 c = mix(texture(ca, uv).rgb, texture(cb, uv).rgb, mx) * 255.0;',
    '  float s2 = c.r * 0.5, t2 = c.g * 0.5 - 60.0, z0 = texture(zt, uv).r;',
    '  vec4 ta = mix(texture(ta0, tv), texture(ta1, tv), mx);',
    '  vec2 tb = mix(texture(sb0, tv).rg, texture(sb1, tv).rg, mx);',
    // lowHeight() of JavaScript; a level without a value (255) left out
    '  vec2 x = low > 0.5 ? mix(texture(xa, uv).rg, texture(xb, uv).rg, mx) * 255.0 : vec2(255.0);',
    '  float dz = ' + RD_G.toFixed(4) + ' * (ta.w + 276.15);',
    '  float zl[5] = float[5](x.x < 254.5 ? ta.x - dz * ' + Math.log(950 / 850).toFixed(6) + ' : -1e9, x.y < 254.5 ? ta.x - dz * ' + Math.log(925 / 850).toFixed(6) + ' : -1e9, ta.x, ta.y, ta.z);',
    '  float sl[5] = float[5](x.x * 0.5, x.y * 0.5, c.b * 0.5, tb.x, tb.y);',
    '  float za = z0 + 2.0, sa = s2, s = sa;',
    '  if (h > za) {',
    '    for (int k = 0; k < 5; k++) {',
    '      if (zl[k] <= z0 + 10.0) continue;',
    '      if (h <= zl[k]) { s = sa + (sl[k] - sa) * (h - za) / max(1.0, zl[k] - za); break; }',
    '      za = zl[k]; sa = sl[k]; s = sa;',
    '    }',
    '  }',
    '  float d = h - z0;',
    '  if (d > 0.0) {',
    '    float lapse = ta.x > z0 + 50.0 ? (t2 - ta.w) / (ta.x - z0) * 1000.0 : ' + MIXED.toFixed(1) + ';',
    '    float f = clamp((lapse - ' + STABLE.toFixed(1) + ') / ' + (MIXED - STABLE).toFixed(1) + ', 0.0, 1.0);',
    '    float dl = min(d * 0.5, ' + LIFT_CAP.toFixed(1) + ');',
    '    float lifted = s2 * esat(t2) / esat(t2 - ' + DRY + ' * dl) * exp(-dl / 8000.0);',
    '    s += f * max(0.0, lifted - s);',
    '  }',
    '  return s;',
    '}',
    'bool inBox(vec2 size, vec2 k) { return k.x >= -0.5 && k.y >= -0.5 && k.x <= size.x - 0.5 && k.y <= size.y - 0.5; }'
  ].join('\n') + '\n';

  // Three models at once (ICON-D2, ICON-EU fading into ECMWF) take 22
  // texture units; with 16 (the least WebGL 2 gives), two: ICON-EU then
  // gives way to ECMWF at once. ICON-EU's low levels take 2 more, right
  // after its 7 (units 15 and 16, ECMWF then on 17 to 23): left out
  // without them (24 units with three models, 17 with two).
  var UNITS = (function () {
    try {
      var c = document.createElement('canvas').getContext('webgl2'), n = c ? c.getParameter(c.MAX_TEXTURE_IMAGE_UNITS) : 16;
      var lose = c && c.getExtension('WEBGL_lose_context');
      if (lose) lose.loseContext();
      return n;
    } catch (e) { return 16; }
  })();
  var THREE = UNITS >= 23, LOW = THREE ? UNITS >= 25 : UNITS >= 18;
  var LOW_UNIT = 15, EC_UNIT = THREE && LOW ? 17 : 15;
  /** low: the low levels' two samplers and their switch, as satAt takes them. */
  function chanceGlsl(names, low, size, tiles, mix, cell) {
    return 'smoothstep(' + LO.toFixed(1) + ', ' + HI.toFixed(1) + ', satAt(' + names.join(', ') + ', ' + low + ', ' + size + ', ' + tiles + ', ' + mix + ', ' + cell + ', h))';
  }
  var D2_NAMES = ['u_ca', 'u_cb', 'u_z0', 'u_ta', 'u_tb', 'u_sa', 'u_sb'];
  var EU_NAMES = ['u_ea', 'u_eb', 'u_ez0', 'u_eta', 'u_etb', 'u_esa', 'u_esb'];
  var EC_NAMES = ['u_fa', 'u_fb', 'u_fz0', 'u_fta', 'u_ftb', 'u_fsa', 'u_fsb'];
  var FS = WidgetTemp.TempLayerGL.FS_HEAD + WidgetRelief.GLSL + MODEL_GLSL + [
    'uniform sampler2D ' + D2_NAMES.join(', ') + ';',          // ICON-D2
    'uniform sampler2D ' + EU_NAMES.join(', ') + ';',          // around it: ICON-EU (or ECMWF with two models)
    THREE ? 'uniform sampler2D ' + EC_NAMES.join(', ') + ';' : '',   // ECMWF
    LOW ? 'uniform sampler2D u_exa, u_exb;' : '',                    // ICON-EU's low levels
    'uniform float u_elow;',
    // u_d2, u_eu: their weight (fade), 0 not drawn; u_ec: ECMWF drawn (1) or not
    'uniform float u_mix, u_emix, u_fmix, u_d2, u_eu, u_ec, u_opacity, u_lines;',
    'uniform vec4 u_box, u_ebox, u_fbox;',   // west, south, dLon, dLat
    'uniform vec2 u_tiles, u_esize, u_etiles, u_fsize, u_ftiles;',
    'uniform vec3 u_col, u_lineD2, u_lineEU;',
    'void main() {',
    '  float lat; gridUv(lat);',
    '  vec2 ll = vec2(fract(v_merc.x) * 360.0 - 180.0, lat);',
    '  vec2 cd = (ll - u_box.xy) / u_box.zw, ce = (ll - u_ebox.xy) / u_ebox.zw;',
    // a pixel across, in cells of each grid (out of the branches: derivatives)
    '  vec2 dxd = dFdx(cd), dyd = dFdy(cd), dxe = dFdx(ce), dye = dFdy(ce);',
    '  float h = reliefHeight(), a = 0.0;',
    // blend() of JavaScript: -1 for a model without a value here
    '  float aE = u_eu > 0.0 && usable(u_ea, u_esize, ce) ? ' + chanceGlsl(EU_NAMES, LOW ? 'u_exa, u_exb, u_elow' : 'u_ea, u_eb, 0.0', 'u_esize', 'u_etiles', 'u_emix', 'ce') + ' : -1.0;',
    THREE ? '  vec2 cf = (ll - u_fbox.xy) / u_fbox.zw;' : '',
    THREE ? '  float aC = u_ec > 0.5 && usable(u_fa, u_fsize, cf) ? ' + chanceGlsl(EC_NAMES, 'u_fa, u_fb, 0.0', 'u_fsize', 'u_ftiles', 'u_fmix', 'cf') + ' : -1.0;' : '  float aC = -1.0;',
    '  float o = aE >= 0.0 ? (aC >= 0.0 ? mix(aC, aE, u_eu) : aE * u_eu) : aC;',
    '  float aD = u_d2 > 0.0 && usable(u_ca, u_size, cd) ? ' + chanceGlsl(D2_NAMES, 'u_ca, u_cb, 0.0', 'u_size', 'u_tiles', 'u_mix', 'cd') + ' : -1.0;',
    '  if (aD >= 0.0) a = o >= 0.0 ? mix(o, aD, u_d2) : aD * u_d2;',
    '  else a = max(o, 0.0);',
    '  a *= u_opacity;',
    '  vec4 col = vec4(u_col * a, a);',
    '  if (u_lines > 0.5) {',
    // the edge: a point a pixel away on the other side of it
    '    bool in0 = okAt(u_ca, u_size, floor(cd + 0.5));',
    '    bool ld = u_d2 >= 0.5 && (in0 != okAt(u_ca, u_size, floor(cd + dxd + 0.5)) || in0 != okAt(u_ca, u_size, floor(cd - dxd + 0.5))',
    '           || in0 != okAt(u_ca, u_size, floor(cd + dyd + 0.5)) || in0 != okAt(u_ca, u_size, floor(cd - dyd + 0.5)));',
    '    bool e0 = inBox(u_esize, ce);',
    '    bool le = e0 != inBox(u_esize, ce + dxe) || e0 != inBox(u_esize, ce - dxe) || e0 != inBox(u_esize, ce + dye) || e0 != inBox(u_esize, ce - dye);',
    '    if (ld || le) {',
    '      float la = 0.95;',
    '      col = vec4((ld ? u_lineD2 : u_lineEU) * la, la) + col * (1.0 - la);',
    '    }',
    '  }',
    '  if (col.a <= 0.0) discard;',
    '  fragColor = col;',
    '}'
  ].join('\n');

  // The color table is the legend's only: the veil from no fog to the most.
  function lut() {
    var c = F.hex(opts.color);
    return F.byteLut(function (b) { return b / 254; }, function () { return c; }, function (v) { return v; });
  }
  var relief = new WidgetRelief.Relief();
  /** The textures of a model's two pictures on units at u0 to u0 + 6. */
  function bindModel(gl, u, layer, names, u0, a, b, z, m) {
    var t = m.t || T, tx = Math.ceil(m.nx / t), ty = Math.ceil(m.ny / t);
    layer.texture(gl, u0, a.cells, m.nx, m.ny, 'rgb8'); gl.uniform1i(u[names[0]], u0);
    layer.texture(gl, u0 + 1, b.cells, m.nx, m.ny, 'rgb8'); gl.uniform1i(u[names[1]], u0 + 1);
    layer.texture(gl, u0 + 2, z, m.nx, m.ny); gl.uniform1i(u[names[2]], u0 + 2);
    layer.texture(gl, u0 + 3, a.ta, tx, ty, 'rgba16f'); gl.uniform1i(u[names[3]], u0 + 3);
    layer.texture(gl, u0 + 4, b.ta, tx, ty, 'rgba16f'); gl.uniform1i(u[names[4]], u0 + 4);
    layer.texture(gl, u0 + 5, a.tb, tx, ty, 'rg'); gl.uniform1i(u[names[5]], u0 + 5);
    layer.texture(gl, u0 + 6, b.tb, tx, ty, 'rg'); gl.uniform1i(u[names[6]], u0 + 6);
    return [tx * t, ty * t];
  }
  /** A model's grid gr bound on units u0..u0 + 6 (names), its uniforms
      of size, tiles, box and mix (p: '', 'e' or 'f'). */
  function bindGrid(gl, u, layer, names, u0, gr, z, p) {
    var m = gr.box, two = !!(gr.valuesB && gr.mix > 0);
    var tiles = bindModel(gl, u, layer, names, u0, gr.values, two ? gr.valuesB : gr.values, z.tex, m);
    gl.uniform2f(u['u_' + p + 'tiles'], tiles[0], tiles[1]);
    gl.uniform1f(u['u_' + p + 'mix'], two ? gr.mix : 0);
    // ICON-EU's low levels, in the outer place only.
    if (p === 'e') {
      var lowOn = LOW && !!gr.values.low;
      if (lowOn) {
        var b = two ? gr.valuesB : gr.values;
        layer.texture(gl, LOW_UNIT, gr.values.low, m.nx, m.ny, 'rg8'); gl.uniform1i(u.u_exa, LOW_UNIT);
        layer.texture(gl, LOW_UNIT + 1, (b.low || gr.values.low), m.nx, m.ny, 'rg8'); gl.uniform1i(u.u_exb, LOW_UNIT + 1);
      }
      gl.uniform1f(u.u_elow, lowOn ? 1 : 0);
    }
    if (p) {
      gl.uniform2f(u['u_' + p + 'size'], m.nx, m.ny);
      gl.uniform4f(u['u_' + p + 'box'], m.west, m.south, m.dLon, m.dLat);
    }
  }
  /** What grid g brings: each model's grid and weight (ICON-D2 and
      ICON-EU: their fade, 0 when out; ECMWF: its own picture, null where
      it was not read). */
  function parts(g, sh) {
    var z = surfaces;
    return {
      d2: g.d2 && z[MODEL] ? g.d2 : null, wD: g.d2 && z[MODEL] ? g.d2.fade : 0,
      eu: g.eu && z[EU_MODEL] ? g.eu : null, wE: g.eu && z[EU_MODEL] ? g.eu.fade : 0,
      ec: g.values && z[EC_MODEL] ? { box: g.box, values: sh ? sh.a : g.values, valuesB: sh ? sh.b : g.valuesB, mix: sh ? sh.mix : g.mix } : null
    };
  }
  function draw(gl, u, layer) {
    var o = layer.owner, sh = o.shown, g = sh.grid;
    if (!g) return false;
    var q = parts(g, sh), dm = boxOf(MODEL), c = F.hex(opts.color);
    if (!q.d2 && !q.eu && !q.ec) return false;
    if (q.d2) bindGrid(gl, u, layer, D2_NAMES, 0, q.d2, surfaces[MODEL], '');
    gl.uniform1f(u.u_d2, q.wD);
    gl.uniform2f(u.u_size, dm.nx, dm.ny);
    gl.uniform4f(u.u_box, dm.west, dm.south, dm.dLon, dm.dLat);
    relief.bind(gl, u, layer, 7);
    // Around ICON-D2: ICON-EU on units 8 to 14 (its low levels on 15 and
    // 16), ECMWF on EC_UNIT and the 6 after; with two models only, the one
    // of them in full on 8 to 14.
    var wE = 0, ecOn = 0, edge = EU_BOX;
    gl.uniform1f(u.u_elow, 0);
    if (THREE) {
      if (q.eu && q.wE > 0) { bindGrid(gl, u, layer, EU_NAMES, 8, q.eu, surfaces[EU_MODEL], 'e'); wE = q.wE; }
      if (q.ec) { bindGrid(gl, u, layer, EC_NAMES, EC_UNIT, q.ec, surfaces[EC_MODEL], 'f'); ecOn = 1; }
    } else if (q.eu && q.wE > 0 && (q.wE >= 1 || !q.ec)) {
      bindGrid(gl, u, layer, EU_NAMES, 8, q.eu, surfaces[EU_MODEL], 'e'); wE = q.wE;
    } else if (q.ec) {
      bindGrid(gl, u, layer, EU_NAMES, 8, q.ec, surfaces[EC_MODEL], 'e'); wE = 1; edge = EC_BOX;
    }
    gl.uniform1f(u.u_eu, wE);
    gl.uniform1f(u.u_ec, ecOn);
    if (!wE) {
      gl.uniform2f(u.u_esize, edge.nx, edge.ny);
      gl.uniform4f(u.u_ebox, edge.west, edge.south, edge.dLon, edge.dLat);
    }
    gl.uniform3f(u.u_col, c[0] / 255, c[1] / 255, c[2] / 255);
    gl.uniform1f(u.u_opacity, opts.opacity * layer.fade);
    gl.uniform1f(u.u_lines, opts.limits ? 1 : 0);
    var use = inUse(g);
    var l2 = F.hex(opts.d2Line), le = F.hex(use.outer === 'eu' ? opts.euLine : opts.ecLine);
    gl.uniform3f(u.u_lineD2, l2[0] / 255, l2[1] / 255, l2[2] / 255);
    gl.uniform3f(u.u_lineEU, le[0] / 255, le[1] / 255, le[2] / 255);
    showModels(o, use);
    layer.drawn = sh.version;
    return true;
  }

  // The models under the legend's bar, those of the hour drawn: a coarser
  // forecast is said as such (ECMWF past ICON's files).
  var MODEL_NAMES = { d2: ['ICON-D2 2 km', 'd2Line'], eu: ['ICON-EU 7 km', 'euLine'], ec: [null, 'ecLine'] };
  function modelsRow(row, use) {
    row.textContent = '';
    [use.inner, use.outer].forEach(function (k) {
      if (!k) return;
      var s = document.createElement('span'), n = MODEL_NAMES[k];
      s.style.cssText = 'display:inline-flex;align-items:center;gap:5px';
      if (opts.limits) s.innerHTML = '<span style="display:inline-block;width:16px;height:2px;background:' + opts[n[1]] + '"></span>';
      s.appendChild(document.createTextNode(n[0] || tr('fogCoarse', 'ECMWF 25 km, coarser')));
      row.appendChild(s);
    });
    row.dataset.use = (use.inner || '') + '|' + use.outer;
  }
  function showModels(layer, use) {
    layer.use = use;
    var row = layer.legend && layer.legend.querySelector('.lv-fog-models');
    if (row && row.dataset.use !== (use.inner || '') + '|' + use.outer) modelsRow(row, use);
  }

  /** The legend: the chance of fog, as thick as drawn; under it the models
      of the hour drawn, with the color of their edge with the limits. */
  function legend(layer) {
    var ticks = [10, 50, 90].map(function (p) { return [Math.round(p / 100 / TOP * 254), localNumber(p, 0) + ' %']; });
    var el = F.lutLegend('fog', layer.colors(), 0, 254, ticks, tr('fogChance', 'Fog chance'), true);
    el.querySelector('canvas').style.opacity = String(opts.opacity);
    var row = document.createElement('div');
    row.className = 'lv-fog-models';
    // Its own row under the bar, across the box: left to the grid's
    // auto-placement it lands in the free cell above the unit.
    row.style.cssText = 'grid-column:1/-1;grid-row:3;display:flex;flex-wrap:wrap;gap:4px 12px;align-items:center;margin-top:4px;font-size:11px';
    modelsRow(row, layer.use || { inner: 'd2', outer: 'eu' });
    el.appendChild(row);
    return el;
  }

  ANIM_LAYERS.fog = function (m) {
    var l = new F.FieldLayer({ id: 'fog', glId: 'lv-fog-gl', fs: FS, draw: draw, lut: lut, legend: legend,
      opacity: function () { return opts.opacity; } }).addTo(m);
    var onMove = function () { relief.build(m, function () { l.shown.version++; l.redraw(); }); };
    m.on('moveend', onMove);
    onMove();
    var remove = l.remove;
    l.remove = function () { m.off('moveend', onMove); relief.clear(); remove.call(l); };
    return l;
  };

  function track() { return F.track('fog'); }
  window.fogSetOpacity = function (percent) {
    opts.opacity = F.percent(percent, 85);
    var t = track();
    if (t) t.layer.setOpacity(opts.opacity);
    return opts.opacity;
  };
  /** Options of the layer: color, limits (the edge of each model's area). */
  window.fogOptions = function (o) {
    for (var k in o) opts[k] = o[k];
    var t = track();
    if (t) t.layer.recolor();
    return opts;
  };
  window.fogFrames = function () { var t = track(); return t && t.frames; };   // for the test scripts

  // --- the Ctrl readout: the chance of fog under the pointer ---
  /** { chance (0..TOP), sat (%), ground (m, the relief), z0 (m, the model's
      ground), model ('d2', 'eu' or 'ec') } at lat/lon; null outside the models. */
  function fogAt(lat, lon) {
    var t = track(), l = t && t.layer, g = l && l.grid;
    if (!g) return null;
    var q = parts(g, null), h = relief.at(lat, lon), cols = {}, any = null;
    function col(k, gr, model) {
      var c = gr && columnAt(gr, ground(model), lat, lon);
      if (!c) return null;
      var hh = isFinite(h) ? h : c.z0, s = value(c, hh);
      cols[k] = { s: s, z0: c.z0 };
      if (!any) any = cols[k];
      return chance(s);
    }
    var aD = q.wD > 0 ? col('d2', q.d2, MODEL) : null, aE = q.wE > 0 ? col('eu', q.eu, EU_MODEL) : null, aC = col('ec', q.ec, EC_MODEL);
    if (aD == null && aE == null && aC == null) return null;
    var main = aD != null && q.wD >= 0.5 ? 'd2' : aE != null && (q.wE >= 0.5 || aC == null) ? 'eu' : aC != null ? 'ec' : aD != null ? 'd2' : 'eu';
    return { chance: blend(aD, q.wD, aE, q.wE, aC), sat: cols[main].s, ground: h, z0: cols[main].z0, model: main };
  }
  window.fogAt = fogAt;
  var FOG = '<svg viewBox="0 0 16 16" width="20" height="20"><path d="M2 5h12M1 8h14M3 11h10" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" fill="none"/></svg>';
  addReadout(track, function (t, ll) {
    var r = fogAt(ll.lat, ll.lng);
    if (!r || r.chance < 0.1) return '';
    var g = t.layer.grid, at = g.times && g.times[0] != null ? g.times[0] * 1000 : null;
    var text = tr('fogReadout', 'Fog: %1 (accuracy %2)').replace('%1', localNumber(Math.round(r.chance * 10) * 10, 0) + ' %');
    return readoutRow(FOG, opts.color, text.replace('%2', at != null ? localNumber(accuracy(at, Date.now()), 0) + ' %' : '?'));
  });

  return { value: value, chance: chance, pack: pack, unpack: unpack, columnAt: columnAt, pickColumn: pickColumn, inUse: inUse, opts: opts, MODEL: MODEL, EU_MODEL: EU_MODEL, EC_MODEL: EC_MODEL };
})();
