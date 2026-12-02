// The top of the low cloud layer worked out from a column of levels.
const test = require('node:test');
const assert = require('node:assert');
const S = require('../glue-stratus.js');

// Levels bottom first: 1000, 950, 925, 900, 850, 800, 750, 700 hPa.
const Z = [100, 520, 740, 960, 1410, 1900, 2420, 2950];

test('a capped stratus: the top where RH drops under 85 %, between two levels', () => {
  // Saturated up to 740 m, 80 % at 960 m, dry over it.
  const top = S.layerTop(385, 93, Z, [99, 99, 96, 80, 60, 40, 30, 30]);
  assert.ok(Math.abs(top - (740 + 220 * (96 - 85) / (96 - 80))) < 1, String(top));
});

test('levels under the ground are left out', () => {
  // The 1000 and 950 hPa levels are under a ground at 600 m: their dry air does not count.
  const top = S.layerTop(600, 95, Z, [20, 20, 97, 95, 70, 40, 30, 30]);
  assert.ok(top > 960 && top < 1410, String(top));
});

test('no saturated level within 1500 m of the ground: no low cloud', () => {
  assert.equal(S.layerTop(300, 80, Z, [80, 85, 88, 90, 91, 95, 99, 99]), S.NONE);
});

test('saturated up the whole column, or a top too high: thick', () => {
  assert.equal(S.layerTop(300, 98, Z, [99, 99, 99, 99, 99, 99, 99, 99]), S.THICK);
  // Drops under 85 % only above 3000 m over the ground is out of the levels: thick.
  assert.equal(S.layerTop(100, 98, Z, [99, 99, 99, 99, 99, 99, 99, 80]), S.THICK);
});

test('a top without dry air over it within 1500 m: thick', () => {
  assert.equal(S.layerTop(300, 98, Z, [99, 99, 80, 78, 76, 75, 74, 72]), S.THICK);
});

test('the fog of a valley at 2 m only is a layer as thin as its first level', () => {
  const top = S.layerTop(300, 97, Z, [60, 50, 40, 30, 30, 30, 30, 30]);
  assert.ok(top > 302 && top < 520, String(top));
});

test('tops of a file: m + 1000 on 16 bits and the presence; no layer at the ground, thick MAX_TOP over it', () => {
  const data = [new Float32Array([93, NaN, 98])];
  const rh = [[99, 99, 96, 80, 60, 40, 30, 30], [99, 99, 96, 80, 60, 40, 30, 30], [99, 99, 99, 99, 99, 99, 99, 99]];
  for (let k = 0; k < Z.length; k++) data.push(new Float32Array(rh.map(r => r[k])));
  // 850 hPa at 1410 m, 0 degree C: 925 hPa comes out at 740 m, 900 hPa at 956 m.
  data.push(new Float32Array([1410, 1410, 1410]), new Float32Array([0, 0, 0]));
  const [top, on] = S.tops(data, new Float32Array([385, 400, 300]));
  assert.ok(top instanceof Uint16Array && on instanceof Uint8Array && top.length === 3);
  assert.ok(Math.abs(top[0] - 1000 - 888) < 6, String(top[0]));
  assert.deepEqual([...on], [S.PRESENT, 0, S.PRESENT]);
  assert.equal(top[1] - 1000, 400);
  assert.equal(top[2] - 1000, 300 + S.MAX_TOP);
});

test('the variables read: RH at 2 m, the RH of the 8 levels, then the 850 hPa height and temperature', () => {
  assert.equal(S.VARS[0], 'relative_humidity_2m');
  assert.equal(S.VARS[1], 'relative_humidity_1000hPa');
  assert.deepEqual(S.VARS.slice(-2), ['geopotential_height_850hPa', 'temperature_850hPa']);
  assert.equal(S.VARS.length, 11);
});
