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
