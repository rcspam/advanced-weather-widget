// The fog of ICON-D2 at the height of each point of the relief.
const test = require('node:test');
const assert = require('node:assert');
const F = require('../glue-fog.js');

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b}`);

/** A column: ground 800 m, 850 hPa at 1450 m, 700 at 3000, 600 at 4200. */
function col(o) {
  return Object.assign({ z0: 800, s2: 90, t2: 5, s850: 80, z850: 1450, z700: 3000, z600: 4200, t850: 0, s700: 50, s600: 40 }, o);
}

test('saturation: over water above 0 C, over ice below', () => {
  near(F.sat(95, 5), 95, 1e-9);
  // In a freezing fog the air is saturated over ice: 92 % over water at -8 C.
  near(F.sat(92, -8), 92 * F.esw(-8) / F.esi(-8), 1e-9);
  assert.ok(F.sat(92, -8) > 99, String(F.sat(92, -8)));
});

test('heights of 700 and 600 hPa from 850 hPa and the temperatures', () => {
  const [z850, z700, z600] = F.heights(1450, 0, -8);
  assert.equal(z850, 1450);
  near(z700, 3000, 60);
  near(z600, 4180, 80);
});

test('the profile: the ground value at and under the ground, then linear up to the levels', () => {
  const c = col({ s2: 100, s850: 70, t2: 0, t850: 5 });   // an inversion: no lifting
  near(F.value(c, 500), 100, 1e-9);
  near(F.value(c, 802), 100, 1e-9);
  near(F.value(c, 802 + (1450 - 802) / 2), 85, 1e-9);
  near(F.value(c, 1450), 70, 1e-9);
  near(F.value(c, 2225), 60, 1e-9);
  near(F.value(c, 9000), 40, 1e-9);
});

test('levels under the ground are left out', () => {
  // A ground at 2000 m: 850 hPa (1450 m) is under it.
  const c = col({ z0: 2000, s2: 98, s850: 10, t2: -5, t850: -10, s700: 60 });
  assert.ok(F.value(c, 2400) > 60, String(F.value(c, 2400)));
});

test('a summit over a sea of clouds stays clear: no lifting in an inversion', () => {
  // Cloud at the ground of the cell (800 m), warm dry air over it.
  const c = col({ s2: 100, t2: -1, s850: 40, t850: 6 });
  assert.ok(F.chance(F.value(c, 1300)) < 0.1, String(F.value(c, 1300)));
});

test('a summit over the model ground in moist, well mixed air: lifted into the cloud', () => {
  // 95 % at the ground, 5 K/km down to 850 hPa: the air pushed up the
  // slope cools and saturates.
  const c = col({ s2: 95, t2: 5, s850: 93, t850: 1.75 });
  const flat = F.value(Object.assign({}, c, { t850: 6 }), 1100);   // same profile, stable: no lifting
  const lifted = F.value(c, 1100);
  assert.ok(lifted > flat + 5, `${lifted} vs ${flat}`);
  assert.ok(F.chance(lifted) > 0.5, String(lifted));
});

test('lifting stops at LIFT_CAP: half the height over the ground, 250 m at most', () => {
  const c = col({ s2: 80, t2: 10, t850: 3, s850: 20, s700: 20 });
  const high = F.value(c, 800 + 1500), higher = F.value(c, 800 + 2000);
  // The lifted air is the same (250 m), the free air drier: no more fog higher up.
  assert.ok(higher <= high + 1e-9, `${higher} vs ${high}`);
});

test('the chance of fog: none under 92.5, 0.9 from 103 up', () => {
  assert.equal(F.chance(90), 0);
  near(F.chance(97.75), 0.45, 1e-9);
  near(F.chance(110), 0.9, 1e-9);
});

test('a file packed: cells on bytes (ground saturation, 2 m temperature, 850 hPa), tiles of 4 x 4 cells on 16 bits', () => {
  const nx = 5, ny = 3, n = nx * ny, fill = (v) => new Float32Array(n).fill(v);
  // VARS order: RH 2 m, T 2 m, RH 850/700/600, z 850, T 850, T 700
  const data = [fill(95), fill(-8), fill(90), fill(60), fill(40), fill(1450), fill(-6), fill(-15)];
  data[0][7] = NaN;
  const ground = fill(600);
  const [cells, tiles] = F.pack(data, ground, nx, ny);
  assert.ok(cells instanceof Uint8Array && cells.length === 3 * n);
  assert.ok(tiles instanceof Uint16Array && tiles.length === 6 * 2 * 1);
  near(cells[0] / 2, F.sat(95, -8), 0.26, 'ground saturation');
  near(cells[1] / 2 - 60, -8, 0.26, 'temperature');
  near(cells[2] / 2, F.sat(90, -6), 0.26, '850 hPa');
  assert.equal(cells[3 * 7], 255);   // no value
  const u = F.unpack([cells, tiles]);
  const [z850, z700, z600] = F.heights(1450, -6, -15);
  near(u.ta[0], z850, 1); near(u.ta[1], z700, 1); near(u.ta[2], z600, 1); near(u.ta[3], -6, 0.01);
  near(u.tb[0], F.sat(60, -15), 0.01); near(u.tb[1], F.sat(40, -22), 0.01);
});

test('the variables read: 8, RH and temperature at 2 m first', () => {
  assert.deepEqual(F.VARS.slice(0, 2), ['relative_humidity_2m', 'temperature_2m']);
  assert.equal(F.VARS.length, 8);
});

test('ICON-EU runs: every 3 h, files every hour up to 30 h', () => {
  const H = 3600e3, t = (s) => Date.parse(s);
  const ref = t('2026-11-27T09:00Z');
  assert.equal(F.EU.runFor(t('2026-11-27T20:00Z'), ref), ref);
  assert.equal(F.EU.runFor(t('2026-11-28T15:00Z'), ref), ref);
  assert.equal(F.EU.runFor(t('2026-11-28T16:00Z'), ref), null);   // past the 30 h of every run
  assert.equal(F.EU.runFor(t('2026-11-27T07:00Z'), ref), t('2026-11-27T06:00Z'));
  assert.ok(F.EU.hasFile(t('2026-11-27T10:00Z'), ref));
  assert.ok(!F.EU.hasFile(t('2026-11-28T16:00Z'), ref));
  assert.ok(!F.EU.hasFile(t('2026-11-27T10:00Z'), ref + H));      // no run at 10 UTC
});

test('the column at a point: ICON-D2 where its four cells have a value, ICON-EU around', () => {
  const grid = (nx, ny, west, south, d, fill) => {
    const n = nx * ny, data = [95, 5, 90, 60, 40, 1450, 1, -6].map((v) => new Float32Array(n).fill(v));
    data[0].fill(fill);
    const parts = F.pack(data, new Float32Array(n).fill(500), nx, ny);
    return { box: { nx, ny, west, south, dLon: d, dLat: d }, values: F.unpack(parts) };
  };
  const d2 = grid(10, 10, 5, 45, 0.1, 97), eu = grid(10, 10, 4, 44, 0.5, 80);
  d2.values.cells[3 * (2 * 10 + 2)] = 255;               // no value in one D2 cell
  const zd = new Float32Array(100).fill(500), ze = new Float32Array(100).fill(300);
  let p = F.pickColumn(d2, zd, eu, ze, 45.55, 5.55);
  assert.equal(p.model, 'd2'); near(p.c.s2, 97, 0.5);
  p = F.pickColumn(d2, zd, eu, ze, 45.25, 5.25);          // next to the cell without value
  assert.equal(p.model, 'eu'); near(p.c.s2, 80, 0.5); near(p.c.z0, 300, 1e-9);
  p = F.pickColumn(d2, zd, eu, ze, 47, 7);                 // out of the D2 box
  assert.equal(p.model, 'eu');
  assert.equal(F.pickColumn(d2, zd, null, null, 47, 7), null);
  assert.equal(F.pickColumn(d2, zd, eu, ze, 60, 30), null);
});

test('a ground read north first with a column more goes back to the order of the files', () => {
  const m = { nx: 3, ny: 2 };
  // file: south row 1 2 3, north row 4 5 6; as read: 4 5 6 4, 1 2 3 1
  assert.deepEqual(Array.from(F.fileOrder(new Float32Array([4, 5, 6, 4, 1, 2, 3, 1]), m)), [1, 2, 3, 4, 5, 6]);
  const same = new Float32Array(6);
  assert.equal(F.fileOrder(same, m), same);
});

test('the sea of a ground: NaN as ICON-D2 gives it, -999 as ICON-EU does', () => {
  const g = F.cleanGround(new Float32Array([120, NaN, -999, -0.5, 3000]));
  assert.ok(Number.isNaN(g[1]) && Number.isNaN(g[2]));
  assert.deepEqual([g[0], g[3], g[4]], [120, -0.5, 3000]);
});

test('ECMWF cut to the box of ICON-EU, from its world grid (south row first, from 180 W)', () => {
  const B = F.EC_BOX;
  assert.equal(B.west + (B.nx - 1) * B.dLon, F.EU_BOX.west + (F.EU_BOX.nx - 1) * F.EU_BOX.dLon);
  assert.equal(B.south + (B.ny - 1) * B.dLat, F.EU_BOX.south + (F.EU_BOX.ny - 1) * F.EU_BOX.dLat);
  assert.equal(B.west, F.EU_BOX.west); assert.equal(B.south, F.EU_BOX.south);
  // A world grid where each point holds its latitude * 1000 + its longitude.
  const nx = 1440, ny = 721, w = new Float32Array(nx * ny);
  for (let r = 0; r < ny; r++) for (let c = 0; c < nx; c++) w[r * nx + c] = (-90 + r * 0.25) * 1000 + (-180 + c * 0.25);
  const v = F.cropWorld(w, B);
  assert.equal(v.length, B.nx * B.ny);
  near(v[0], 29.5 * 1000 - 23.5, 1e-3);
  near(v[B.nx - 1], 29.5 * 1000 + 62.5, 1e-3);
  near(v[(B.ny - 1) * B.nx + 3], 70.5 * 1000 - 23.5 + 0.75, 1e-2);
});

test('a file of ECMWF packed with tiles of one cell: its levels at its own 25 km', () => {
  const nx = 3, ny = 2, n = nx * ny, fill = (v) => new Float32Array(n).fill(v);
  const data = [fill(95), fill(-8), fill(90), fill(60), fill(40), fill(1450), fill(-6), fill(-15)];
  data[5][4] = 1600;
  const [cells, tiles] = F.pack(data, fill(600), nx, ny, 1);
  assert.equal(tiles.length, 6 * n);
  const u = F.unpack([cells, tiles]);
  near(u.ta[4 * 4], 1600, 1);
  near(u.ta[4 * 3], 1450, 1);
  // read back at that cell
  const g = { box: { nx, ny, west: 0, south: 0, dLon: 1, dLat: 1, t: 1 }, values: u };
  near(F.columnAt(g, fill(600), 1, 1).z850, 1600, 1);
  near(F.columnAt(g, fill(600), 1, 0).z850, 1450, 1);
});

test('the models drawn at an hour: ICON-D2 and ICON-EU while they have their files, ECMWF past them', () => {
  const full = { fade: 1 }, ending = { fade: 0.4 };
  assert.deepEqual(F.inUse({ d2: full, eu: full }), { inner: 'd2', outer: 'eu' });
  assert.deepEqual(F.inUse({ d2: full, eu: ending }), { inner: 'd2', outer: 'ec' });   // past ICON-EU's 30 h
  assert.deepEqual(F.inUse({ d2: full, eu: null }), { inner: 'd2', outer: 'ec' });
  assert.deepEqual(F.inUse({ d2: ending, eu: null }), { inner: null, outer: 'ec' });   // past ICON-D2's 48 h
  assert.deepEqual(F.inUse({}), { inner: null, outer: 'ec' });
});

test('the column around ICON-D2 named after the outer model', () => {
  const nx = 4, ny = 4, n = nx * ny, data = [95, 5, 90, 60, 40, 1450, 1, -6].map((v) => new Float32Array(n).fill(v));
  const g = { box: { nx, ny, west: 0, south: 0, dLon: 1, dLat: 1 }, values: F.unpack(F.pack(data, null, nx, ny)) };
  assert.equal(F.pickColumn(null, null, g, null, 1, 1, 'ec').model, 'ec');
  assert.equal(F.pickColumn(null, null, g, null, 1, 1).model, 'eu');
});

test('ECMWF left out where ICON-EU has the hour and the next', () => {
  const H = 3600e3, ref = Date.parse('2026-12-03T06:00Z');
  const covers = (t) => F.EU.hasFile(t, F.EU.runFor(t, ref));
  assert.ok(F.ecSkipped(ref + 3 * H, covers, 3));
  assert.ok(F.ecSkipped(ref + 27 * H, covers, 3));
  assert.ok(!F.ecSkipped(ref + 30 * H, covers, 3), 'its last file: ECMWF read for the fade after it');
  assert.ok(!F.ecSkipped(ref + 33 * H, covers, 3));
  assert.ok(F.ecSkipped(ref - 24 * H, covers, 3), 'the past: ICON-EU has it');
  assert.ok(!F.ecSkipped(ref, () => false, 3), 'no ICON-EU: ECMWF everywhere');
});

test('the chance blended across models: ICON-D2 fading into the one around, ICON-EU into ECMWF', () => {
  const B = F.blend;
  // ICON-D2 alone in full; inside it, the outer models never show
  assert.equal(B(0.8, 1, 0.1, 1, 0.2), 0.8);
  // halfway through ICON-D2's last step: half of each
  assert.ok(Math.abs(B(0.8, 0.5, 0.2, 1, null) - 0.5) < 1e-9);
  // ICON-EU fading into ECMWF
  assert.ok(Math.abs(B(null, 0, 0.6, 0.25, 0.2) - 0.3) < 1e-9);
  // ECMWF not read (ICON-EU there in full)
  assert.equal(B(null, 0, 0.6, 1, null), 0.6);
  // ICON-EU fading with no ECMWF behind it: fades out
  assert.ok(Math.abs(B(null, 0, 0.6, 0.5, null) - 0.3) < 1e-9);
  // nothing
  assert.equal(B(null, 0, null, 0, null), 0);
  // ICON-D2 fading with nothing around: fades out
  assert.ok(Math.abs(B(0.8, 0.25, null, 0, null) - 0.2) < 1e-9);
});

test('a model gives way over the 15 hours before its first missing picture', () => {
  const H = 3600e3, times = [0, 3, 6, 9, 12, 15, 18, 21, 24].map((h) => h * H);
  const gone = (j) => j >= 7;                     // last file at 18 h
  const w = (h) => F.rampWeight(times, gone, h * H, 15 * H);
  assert.equal(w(0), 1);
  assert.equal(w(6), 1);
  assert.ok(Math.abs(w(9) - 0.8) < 1e-9);
  assert.ok(Math.abs(w(18) - 0.2) < 1e-9);
  assert.ok(Math.abs(w(19.5) - 0.1) < 1e-9);
  assert.equal(F.rampWeight(times, () => false, 18 * H, 15 * H), 1);   // nothing missing
});

test('ECMWF read where ICON-EU gives way', () => {
  const H = 3600e3, ref = Date.parse('2026-12-03T06:00Z');
  const covers = (t) => F.EU.hasFile(t, F.EU.runFor(t, ref));
  assert.ok(F.ecSkipped(ref, covers, 15));
  assert.ok(F.ecSkipped(ref + 15 * H, covers, 15));
  assert.ok(!F.ecSkipped(ref + 18 * H, covers, 15), 'ICON-EU under full weight from 18 h: ECMWF needed');
});

test('accuracy: by how far ahead the hour shown is', () => {
  const now = Date.UTC(2026, 11, 3, 12), h = 3600e3;
  assert.equal(F.accuracy(now - 6 * h, now), 50);
  assert.equal(F.accuracy(now + 12 * h, now), 50);
  assert.equal(F.accuracy(now + 15 * h, now), 30);
  assert.equal(F.accuracy(now + 48 * h, now), 30);
  assert.equal(F.accuracy(now + 51 * h, now), 15);
});

// ICON-EU's low levels (webcams of Europe, 27 Nov. to 4 Dec. 2026: the
// stratus of the hills between 2 m and 850 hPa).
test('ICON-EU reads 950 and 925 hPa besides; ICON-D2 and ECMWF the 8 variables', () => {
  const eu = F.varsOf('dwd_icon_eu');
  assert.deepEqual(eu.slice(0, 8), F.VARS);
  assert.deepEqual(eu.slice(8), ['relative_humidity_950hPa', 'temperature_950hPa', 'relative_humidity_925hPa', 'temperature_925hPa']);
  assert.deepEqual(F.varsOf('dwd_icon_d2'), F.VARS);
  assert.deepEqual(F.varsOf('ecmwf_ifs025'), F.VARS);
});

test('the height of a low level: down from 850 hPa through a layer 3 K warmer', () => {
  const z = F.lowHeight(1450, 0, 950);
  near(z, 1450 - 287.05 / 9.80665 * 276.15 * Math.log(950 / 850), 1e-6);
  near(z, 551, 5);
  assert.ok(F.lowHeight(1450, 0, 925) > z && F.lowHeight(1450, 0, 925) < 1450);
});

test('a file of ICON-EU packed: the saturation at 950 and 925 hPa, a byte each a cell', () => {
  const nx = 5, ny = 3, n = nx * ny, fill = (v) => new Float32Array(n).fill(v);
  const data = [fill(95), fill(-8), fill(90), fill(60), fill(40), fill(1450), fill(-6), fill(-15), fill(97), fill(-3), fill(88), fill(-5)];
  data[8][4] = NaN;
  const parts = F.pack(data, fill(600), nx, ny);
  assert.equal(parts.length, 3);
  assert.ok(parts[2] instanceof Uint8Array && parts[2].length === 2 * n);
  near(parts[2][0] / 2, F.sat(97, -3), 0.26, '950 hPa');
  near(parts[2][1] / 2, F.sat(88, -5), 0.26, '925 hPa');
  assert.equal(parts[2][8], 255);
  const u = F.unpack(parts);
  assert.equal(u.low, parts[2]);
  assert.equal(F.pack(data.slice(0, 8), fill(600), nx, ny).length, 2, 'ICON-D2: two parts as before');
  assert.equal(F.unpack(F.pack(data.slice(0, 8), fill(600), nx, ny)).low, undefined);
});

test('the profile through the low levels: the stratus of a hill under 850 hPa seen', () => {
  // An inversion (no lifting): ground 300 m, 850 hPa at 1450 m.
  const base = { z0: 300, s2: 90, t2: 0, s850: 70, z850: 1450, t850: 5, z700: 3000, z600: 4200, s700: 50, s600: 40 };
  const z950 = F.lowHeight(1450, 5, 950), z925 = F.lowHeight(1450, 5, 925);
  const lin = 90 + (70 - 90) * (z925 - 302) / (1450 - 302);
  near(F.value(base, z925), lin, 1e-9, 'without them, linear to 850 hPa');
  const c = Object.assign({ s950: 100, s925: 104 }, base);
  near(F.value(c, z950), 100, 1e-6);
  near(F.value(c, z925), 104, 1e-6);
  near(F.value(c, (z950 + z925) / 2), 102, 1e-6);
  near(F.value(c, (z925 + 1450) / 2), (104 + 70) / 2, 1e-6);
  near(F.value(c, 302), 90, 1e-9);
  // A level under the model's ground is left out, one without a value too.
  const hh = (702 + z925) / 2;
  near(F.value(Object.assign({}, c, { z0: 700 }), hh), 90 + (104 - 90) * (hh - 702) / (z925 - 702), 1e-6);
  near(F.value(Object.assign({}, c, { s950: NaN }), z925), 104, 1e-6);
});

test('the column of ICON-EU brings its low levels, ICON-D2 none', () => {
  const nx = 10, ny = 10, n = nx * ny, f = (v) => new Float32Array(n).fill(v);
  const data = [95, 5, 90, 60, 40, 1450, 1, -6, 99, 2, 101, 1].map((v) => f(v));
  const eu = { box: { nx, ny, west: 4, south: 44, dLon: 0.5, dLat: 0.5 }, values: F.unpack(F.pack(data, f(300), nx, ny)) };
  const c = F.columnAt(eu, f(300), 46, 6);
  near(c.s950, F.sat(99, 2), 0.26); near(c.s925, F.sat(101, 1), 0.26);
  const d2 = { box: eu.box, values: F.unpack(F.pack(data.slice(0, 8), f(300), nx, ny)) };
  const cd = F.columnAt(d2, f(300), 46, 6);
  assert.ok(!('s950' in cd) && !('s925' in cd));
});
