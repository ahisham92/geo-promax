// The calculation engine, in Node: node --test tests/engine.test.mjs
import test from "node:test";
import assert from "node:assert/strict";

import { runChecks } from "../geopromax_app/static/engine/verify.js";
import { complete, checks, resultChecks, TEMPLATES, PRESET_KEYS, LOAD_TYPES, STRUCTURES, layerFrom, loadFrom, padGrid, describeLoad } from "../geopromax_app/static/engine/project.js";
import { computePoint, solvePoint, settlementAt, settlementGrid, stressSection, timeCurve, stagesOf, timeFactor, foundationSummary, betweenFoundations, timeTo, voidRatioChange } from "../geopromax_app/static/engine/settlement.js";
import { profileAt, weights } from "../geopromax_app/static/engine/ground.js";
import { readCpt, layersFromCpt } from "../geopromax_app/static/engine/cpt.js";
import { liquefactionAt, CONE, BLOWS } from "../geopromax_app/static/engine/liquefaction.js";
import { readDxf, placeShapes } from "../geopromax_app/static/engine/dxf.js";
import { extents, outline, loadToRects, checkPoints, loadForce, buildRects, deltaSigma } from "../geopromax_app/static/engine/stress.js";

for (const c of runChecks()) {
  test(`${c.group}: ${c.name}`, () => {
    assert.ok(c.pass, `expected ${c.expected}, got ${c.got} (tolerance ${c.tol})`);
  });
}

test("every template completes and settles", () => {
  for (const key of Object.keys(TEMPLATES)) {
    const p = complete({ template: key });
    const r = solvePoint(p, p.loads[0].x, p.loads[0].y);
    const s = settlementAt(r, p.life);
    assert.ok(s.total > 0 && Number.isFinite(s.total), key);
    assert.notEqual(r.converged, false, `${key} converges`);
    for (const f of foundationSummary(p, p.life)) assert.ok(Number.isFinite(f.governing) && Number.isFinite(f.tilt), `${key}: ${f.name}`);
    assert.equal(checks(p).filter((c) => c.level === "critical").length, 0, key);
  }
});

test("every starting example is a design that meets its own limits", () => {
  for (const key of Object.keys(TEMPLATES)) {
    const p = complete({ template: key });
    const f = foundationSummary(p, p.life);
    const worst = Math.max(...f.filter((x) => !x.gone).map((x) => x.governing)), tilt = Math.max(betweenFoundations(p, f).tilt, ...f.filter((x) => !x.gone).map((x) => x.tilt));
    assert.ok(worst * 1000 <= p.limits.total, `${key}: ${(worst * 1000).toFixed(0)} mm against ${p.limits.total}`);
    if (p.limits.tilt > 0) assert.ok(tilt <= 1 / p.limits.tilt, `${key}: tilt 1/${(1 / tilt).toFixed(0)} against 1/${p.limits.tilt}`);
  }
});

test("settlement grows with time and never goes back", () => {
  const p = complete({ template: "embankment" });
  const curve = timeCurve(computePoint(p, 0, 0), 100);
  for (let i = 1; i < curve.length; i++) assert.ok(curve[i].total >= curve[i - 1].total - 1e-12);
});

test("the grid is symmetric for a load centred on the origin", () => {
  const p = complete({ template: "tank" });
  const g = settlementGrid(p, { x1: -30, x2: 30, y1: -30, y2: 30, nx: 9, ny: 9 }, 10);
  for (let j = 0; j < 9; j++) for (let i = 0; i < 9; i++) {
    assert.ok(Math.abs(g.values[j * 9 + i] - g.values[j * 9 + (8 - i)]) < 1e-9);
    assert.ok(Math.abs(g.values[j * 9 + i] - g.values[(8 - j) * 9 + i]) < 1e-9);
  }
  assert.equal(g.max, g.values[4 * 9 + 4]);
});

test("stress bulbs are largest under the load", () => {
  const p = complete({ template: "foundation" });
  const s = stressSection(p, "x", 0, -30, 30, 20, 31, 11);
  const mid = s.values[1 * 31 + 15], edge = s.values[1 * 31 + 0];
  assert.ok(mid > edge);
});

test("stages are sorted, and a later load waits for its time", () => {
  const p = complete({ template: "blank" });
  p.loads = [{ type: "rect", x: 0, y: 0, B: 10, L: 10, q: 50, t0: 3 }, { type: "rect", x: 0, y: 0, B: 10, L: 10, q: 50, t0: 0 }];
  assert.deepEqual(stagesOf(p.loads).map((s) => s.t), [0, 3]);
  const r = computePoint(p, 0, 0);
  assert.ok(settlementAt(r, 2.9).immediate < settlementAt(r, 3.1).immediate);
});

test("switched off loads do nothing", () => {
  const p = complete({ template: "foundation" });
  p.loads.forEach((l) => { l.on = false; });
  assert.equal(computePoint(p, 0, 0).primary, 0);
  assert.ok(checks(p).some((c) => /no loads/.test(c.text)));
});

test("helpers", () => {
  assert.ok(Math.abs(timeFactor(0.9) - 0.848) < 2e-3);
  for (const k of PRESET_KEYS) assert.ok(layerFrom(k).gamma > 0, k);
  const e = extents([{ type: "rect", x: 0, y: 0, B: 10, L: 10, q: 1 }], 5);
  assert.deepEqual(e, { x1: -10, x2: 10, y1: -10, y2: 10 });
  assert.equal(outline({ type: "embankment", crest: 10, slope: 5, L: 20 }).length, 2);
  // circle strips keep the area of the circle
  const area = loadToRects({ type: "circle", R: 5, q: 1 }).reduce((a, r) => a + (r.x2 - r.x1) * (r.y2 - r.y1), 0);
  assert.ok(Math.abs(area - Math.PI * 25) < 1e-9);
});

test("every kind of load makes stress, has an outline and check points", () => {
  for (const [type] of LOAD_TYPES) {
    const l = loadFrom(type);
    const p = complete({ template: "blank", layers: [layerFrom("firmClay", 40)], loads: [l] });
    assert.equal(checks(p).filter((c) => c.level === "critical").length, 0, type);
    const [cx, cy] = checkPoints(l).centre;
    const r = computePoint(p, cx, cy);
    assert.ok(r.immediate + r.primary > 0, `${type} settles`);
    assert.ok(outline(l).length >= 1 && loadForce(l) > 0 && describeLoad(l).length > 3, type);
  }
});

test("every typical soil gives a finite answer, and softer soils settle more", () => {
  const settle = (key) => {
    const p = complete({ template: "blank", waterTable: 1, layers: [layerFrom(key, 10)], loads: [loadFrom("rect", { B: 10, L: 10, q: 100 })] });
    const r = solvePoint(p, 0, 0);
    const s = settlementAt(r, 50).total;
    assert.ok(Number.isFinite(s) && s > 0, key);
    return s;
  };
  const all = Object.fromEntries(PRESET_KEYS.map((k) => [k, settle(k)]));
  assert.ok(all.peat > all.softClay && all.softClay > all.firmClay && all.firmClay > all.stiffClay && all.stiffClay > all.hardClay);
  assert.ok(all.looseSand > all.sand && all.sand > all.denseSand && all.denseSand > all.rock && all.rock > all.soundRock);
});

test("a rotated footing settles the same at its centre, and a quarter turn swaps its sides", () => {
  const base = complete({ template: "blank", loads: [loadFrom("rect", { B: 4, L: 8, q: 100 })] });
  const turned = complete({ template: "blank", loads: [loadFrom("rect", { B: 4, L: 8, q: 100, angle: 37 })] });
  const a = computePoint(base, 0, 0).primary, b = computePoint(turned, 0, 0).primary;
  assert.ok(Math.abs(a - b) / a < 0.01);
  const quarter = complete({ template: "blank", loads: [loadFrom("rect", { B: 4, L: 8, q: 100, angle: 90 })] });
  assert.ok(Math.abs(computePoint(base, 0, 3).primary - computePoint(quarter, 3, 0).primary) < 1e-9);
});

test("wick drains speed consolidation up without changing where it ends", () => {
  const p = complete({ template: "drains" });
  const q = JSON.parse(JSON.stringify(p)); q.layers[1].drains.on = false;
  const a = solvePoint(p, 0, 0), b = solvePoint(q, 0, 0);
  assert.ok(Math.abs(a.primary - b.primary) < 1e-12);
  assert.ok(settlementAt(a, 1).primary > 1.5 * settlementAt(b, 1).primary);
  assert.ok(timeTo(p.layers[1], 0.9) < timeTo(q.layers[1], 0.9) / 5);
});

test("founding deeper and net pressure both reduce settlement", () => {
  const mk = (o) => complete({ template: "blank", layers: [layerFrom("firmClay", 20)], loads: [loadFrom("rect", { B: 10, L: 10, q: 100, ...o })] });
  const s = (o) => { const r = solvePoint(mk(o), 0, 0); return r.immediate + r.primary; };
  assert.ok(s({}) > s({ Df: 2 }) && s({ Df: 2 }) > s({ Df: 2, net: true }));
  // a load lighter than the soil dug out makes the ground heave, and the checks say so
  const light = mk({ q: 20, Df: 3, net: true });
  assert.ok(solvePoint(light, 0, 0).primary < 0);
  assert.ok(checks(light).some((c) => /heaves/.test(c.text)));
});

test("soil that stays overconsolidated creeps less, by Cr/Cc", () => {
  const mk = (OCR) => complete({ template: "blank", waterTable: 0, layers: [{ ...layerFrom("firmClay", 6), OCR, POP: 0 }], loads: [loadFrom("rect", { B: 30, L: 30, q: 20 })] });
  const creep = (OCR) => computePoint(mk(OCR), 0, 0).layers[0].creep;
  const l = mk(1).layers[0];
  assert.ok(Math.abs(creep(50) / creep(1) - l.Cr / l.Cc) < 0.02);
});

test("a pad grid has the columns asked for, and the building template is judged per footing", () => {
  assert.equal(padGrid({ nx: 5, ny: 4 }).length, 20);
  const p = complete({ template: "building" });
  const f = foundationSummary(p, p.life);
  assert.equal(f.length, 12);
  assert.ok(f.every((x) => x.rigid !== null && x.governing > 0));
});

test("the checks speak up", () => {
  const p = complete({ template: "blank", layers: [layerFrom("softClay", 3)], loads: [loadFrom("rect", { B: 30, L: 30, q: 100 })] });
  assert.ok(resultChecks(p, solvePoint(p, 0, 0)).some((c) => /bottom of the profile/.test(c.text)));
  const piles = complete({ template: "blank", loads: [loadFrom("pilegroup", { Lp: 40 })] });
  assert.ok(checks(piles).some((c) => c.level === "critical" && /equivalent raft/.test(c.text)));
  const bad = complete({ template: "blank", loads: [loadFrom("polygon", { pts: "0,0" }), loadFrom("ring", { R: 3, Ri: 5 })] });
  assert.equal(checks(bad).filter((c) => c.level === "critical").length, 2);
  assert.ok(STRUCTURES.every((s) => s[2] > 0 && s[3] >= 0));
});

test("bad numbers never become NaN", () => {
  const p = complete({ template: "blank" });
  p.layers[0].E = null; p.layers[0].nu = 0.5; p.layers[1].e0 = null; p.layers[1].cv = null; p.loads[0].B = null;
  p.loads.push(loadFrom("pad", { B: 0, P: 100 }), loadFrom("circle", { R: null }), loadFrom("pilegroup", { Lp: null, Q: null }));
  const r = solvePoint(p, 0, 0), s = settlementAt(r, 10);
  assert.ok(Number.isFinite(s.total));
  for (const f of foundationSummary(p, 10)) assert.ok(Number.isFinite(f.governing), f.name);
});

// ---------------------------------------------------------------- the SAFE link

import { parseDelimited, readSafe, toCells, springs, round, zonesOf, exportTables, springsFile, compare } from "../geopromax_app/static/engine/ssi.js";
import { schmertmann, burlandBurbidge, empiricalAll } from "../geopromax_app/static/engine/empirical.js";
import { sensitivity } from "../geopromax_app/static/engine/settlement.js";
import { readXlsx } from "../geopromax_app/static/engine/xlsx.js";
import { deflateRawSync } from "node:zlib";

// A raft's soil pressures the way SAFE lists them: a title, headings, a units row, one row per joint of every element.
function safeTable({ nx = 9, ny = 7, dx = 2, dy = 2, p = () => 100, units = ["m", "m", "kN/m²"], scaleL = 1, scaleP = 1, sign = -1 } = {}) {
  const rows = [["TABLE:  Soil Pressures"], ["Area", "Joint", "OutputCase", "CaseType", "GlobalX", "GlobalY", "Pressure"], ["", "", "", "", units[0], units[1], units[2]]];
  for (const kase of ["Dead", "Service"]) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const x = i * dx, y = j * dy, v = sign * p(x, y) * (kase === "Dead" ? 0.6 : 1);
    rows.push(["1", `${j * nx + i + 1}`, kase, "Combination", String(x / scaleL), String(y / scaleL), String(v / scaleP)]);
    if (i % 2 === 0) rows.push(["2", `${j * nx + i + 1}`, kase, "Combination", String(x / scaleL), String(y / scaleL), String(v / scaleP)]); // shared joints are listed twice
  }
  return rows;
}
const tsv = (rows) => rows.map((r) => r.join("\t")).join("\n");

test("a SAFE soil pressure table is read, whatever its units and sign", () => {
  const a = readSafe(tsv(safeTable()), { kase: "Service" });
  assert.equal(a.kind, "pressure");
  assert.deepEqual(a.cases, ["Dead", "Service"]);
  assert.equal(a.points.length, 63);
  assert.ok(a.points.every((q) => Math.abs(q.p - 100) < 1e-9));
  assert.equal(readSafe(tsv(safeTable())).points[0].p, 60); // the first case when none is asked for
  // N and mm: coordinates in mm, pressures in N/mm²
  const b = readSafe(tsv(safeTable({ units: ["mm", "mm", "N/mm²"], scaleL: 0.001, scaleP: 1000 })), { kase: "Service" });
  assert.ok(Math.abs(b.points.at(-1).x - 16) < 1e-9 && Math.abs(b.points.at(-1).p - 100) < 1e-9);
  // no units row: the system chosen on the page is used
  const plain = safeTable({ scaleL: 0.3048, scaleP: 47.88026 }).filter((_, i) => i !== 2);
  const c = readSafe(tsv(plain), { kase: "Service", units: "kip-ft" });
  assert.ok(Math.abs(c.points.at(-1).x - 16) < 1e-6 && Math.abs(c.points.at(-1).p - 100) < 1e-6);
  assert.throws(() => readSafe("a,b,c\n1,2,3"), /no column of soil pressures/);
});

test("pressures without coordinates are placed from the joints table", () => {
  const press = [["Joint", "OutputCase", "Soil Pressure"], ["", "", "kN/m²"], ["1", "S", "-80"], ["2", "S", "-120"]];
  const joints = [["Joint", "Global X", "Global Y", "Global Z"], ["", "m", "m", "m"], ["1", "0", "0", "0"], ["2", "4", "0", "0"]];
  const r = readSafe([{ name: "Soil Pressures", rows: press }, { name: "Joint Coordinates", rows: joints }]);
  assert.deepEqual(r.points, [{ x: 0, y: 0, p: 80 }, { x: 4, y: 0, p: 120 }]);
});

test("the cells keep the raft's total load, and coarsen for a fine mesh", () => {
  const pts = readSafe(tsv(safeTable({ nx: 61, ny: 41, dx: 0.5, dy: 0.5 })), { kase: "Service" }).points;
  const c = toCells(pts, "pressure", 300);
  assert.ok(c.cells.length <= 300 && c.cells.length > 150);
  // 100 kPa on a 30 m by 20 m raft: the load is kept to within 2%, and the edge cells carry less
  assert.ok(Math.abs(c.force - 60000) / 60000 < 0.02, `${c.force}`);
  assert.ok(Math.abs(c.area - 600) / 600 < 0.02);
  assert.ok(c.cells.every((x) => Math.abs(x[3] - 100) < 1e-9) && Math.min(...c.cells.map((x) => x[2])) < 80);
  const coarse = toCells(pts, "pressure", 60);
  assert.ok(coarse.cells.length <= 60 && Math.abs(coarse.force - 60000) / 60000 < 0.03, `${coarse.force}`);
});

// A stand-in for SAFE: a perfectly rigid raft on the springs it is given.
function rigidRaftOnSprings(cells, size, k, Q) {
  const sum = k.reduce((a, b) => a + b, 0) * size * size, d = Q / sum;
  return cells.map(([x, y], i) => [x, y, k[i] * d]);
}

test("soil and structure agree after a few rounds: a rigid raft ends up settling evenly", () => {
  const p = complete({ template: "blank", waterTable: 2, layers: [layerFrom("fill", 1), layerFrom("firmClay", 10), layerFrom("denseSand", 8)], loads: [] });
  const load = loadFrom("field", { Df: 1 });
  const first = toCells(readSafe(tsv(safeTable({ nx: 9, ny: 7 })), { kase: "Service" }).points);
  load.cells = first.cells; load.size = first.size;
  p.loads = [load];
  const Q = first.force;
  let before = null, history = [];
  for (let i = 0; i < 12; i++) {
    const r = round(p, load, p.life, before, { tol: 0.02 });
    history.push(r.summary);
    if (r.summary.converged) break;
    before = r.list.map((s) => [s.x, s.y, s.k]);
    load.cells = rigidRaftOnSprings(load.cells, load.size, r.list.map((s) => s.k), Q).map((c) => [c[0], c[1], c[2], c[2]]);
  }
  const last = history.at(-1);
  assert.ok(last.converged, `converged in ${history.length} rounds`);
  assert.ok(history.length <= 10);
  // uniform pressure dishes; the rigid raft's pressures settle it nearly evenly, with more pressure at the edges
  assert.ok(history[0].sMax / history[0].sMin > 1.5);
  assert.ok(last.sMax / last.sMin < 1.1, `${last.sMax / last.sMin}`);
  const near = (x, y) => load.cells.reduce((a, c) => (Math.hypot(c[0] - x, c[1] - y) < Math.hypot(a[0] - x, a[1] - y) ? c : a));
  const centre = near(8, 6), corner = near(0, 0);
  assert.ok(corner[2] > 1.2 * centre[2]);
  // the load on the raft never changes
  assert.ok(Math.abs(last.force - Q) / Q < 1e-9);
});

test("springs are banded into soil properties and written in SAFE's units", () => {
  const list = [50, 80, 120, 200, 400, null].map((k, i) => ({ x: i, y: 0, p: 100, q: 100, s: k ? 100 / k : 0, k: k && k * 100 }));
  const z = zonesOf(list, 3);
  assert.equal(z.zones.length, 3);
  assert.ok(z.zones.every((b, i) => i === 0 || b.k > z.zones[i - 1].k));
  assert.equal(z.of[5], 0); // no spring worked out: the softest band, never a hard spot
  const t = exportTables(list, 2, z, "N-mm");
  assert.match(t.props, /GPM-K1,0\.00\d+/);   // 5000 to 40000 kN/m³ is 0.005 to 0.04 N/mm³
  assert.match(t.cells.split("\r\n")[2], /^0,0,2000,0\.1,/);
  assert.equal(compare(list, list.map((s) => [s.x, s.y, s.k])).max, 0);
  const file = springsFile(list, 2, z, { project: "P", round: 2, converged: true, time: 50 });
  assert.equal(file.format, "geopromax-springs");
  assert.equal(file.units.modulus, "kN/m3");
  assert.equal(file.cells.length, 6);
  assert.equal(file.cells[0].zone, "GPM-K1");
  assert.equal(file.cells[5].modulus, null);
  assert.ok(file.zones.every((b) => b.modulus > 0));
});

test("an Excel workbook is read without any library", async () => {
  // a minimal .xlsx: stored and deflated parts, shared and inline strings
  const files = {
    "xl/workbook.xml": `<workbook xmlns:r="r"><sheets><sheet name="Soil Pressures" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/sharedStrings.xml": `<sst><si><t>GlobalX</t></si><si><t>GlobalY</t></si><si><r><t>Pres</t></r><r><t>sure &amp; more</t></r></si></sst>`,
    "xl/worksheets/sheet1.xml": `<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row><row r="2"><c r="A2"><v>1.5</v></c><c r="C2"><v>-90</v></c><c r="D2" t="inlineStr"><is><t>x</t></is></c></row></sheetData></worksheet>`,
  };
  const enc = new TextEncoder(), parts = [], central = [];
  let off = 0;
  Object.entries(files).forEach(([name, body], i) => {
    const raw = enc.encode(body), data = i % 2 ? deflateRawSync(raw) : raw, n = enc.encode(name);
    const local = new Uint8Array(30 + n.length), lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(8, i % 2 ? 8 : 0, true); lv.setUint32(18, data.length, true); lv.setUint32(22, raw.length, true); lv.setUint16(26, n.length, true);
    local.set(n, 30);
    const cd = new Uint8Array(46 + n.length), cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(10, i % 2 ? 8 : 0, true); cv.setUint32(20, data.length, true); cv.setUint32(24, raw.length, true); cv.setUint16(28, n.length, true); cv.setUint32(42, off, true);
    cd.set(n, 46);
    parts.push(local, data); central.push(cd);
    off += local.length + data.length;
  });
  const cdSize = central.reduce((a, c) => a + c.length, 0), end = new Uint8Array(22), ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, central.length, true); ev.setUint16(10, central.length, true); ev.setUint32(12, cdSize, true); ev.setUint32(16, off, true);
  const zip = Buffer.concat([...parts, ...central, end]);
  const sheets = await readXlsx(zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.length));
  assert.equal(sheets[0].name, "Soil Pressures");
  assert.deepEqual(sheets[0].rows, [["GlobalX", "GlobalY", "Pressure & more"], ["1.5", "", "-90", "x"]]);
  await assert.rejects(readXlsx(new Uint8Array(100).buffer), /not an Excel workbook/);
});

test("a raft from SAFE is a load like any other", () => {
  const cells = toCells(readSafe(tsv(safeTable())).points);
  const p = complete({ template: "blank", loads: [{ ...loadFrom("field", { Df: 1 }), cells: cells.cells, size: cells.size }] });
  assert.equal(checks(p).filter((c) => c.level === "critical").length, 0);
  const f = foundationSummary(p, p.life)[0];
  assert.ok(f.governing > 0 && f.diff > 0 && Number.isFinite(f.tilt));
  assert.ok(checks(complete({ template: "blank", loads: [loadFrom("field")] })).some((c) => /SAFE/.test(c.text)));
  assert.equal(springs(p, p.loads[0], p.life).length, cells.cells.length);
});

// ---------------------------------------------------------------- bearing capacity

import { factorNeeded, bearingCheck, bearingAll, netUltimate } from "../geopromax_app/static/engine/bearing.js";

test("bearing: water, depth and a soft layer below all count, and clays take the lower of drained and undrained", () => {
  const sand = (o = {}) => ({ ...layerFrom("sand", 20), ...o });
  const pad = (o = {}) => loadFrom("pad", { B: 2, L: 2, P: 1200, Df: 1, ...o });
  const fos = (layers, load, waterTable = 50) => bearingCheck(complete({ template: "blank", waterTable, layers, loads: [load] }), load).fos;
  const dry = fos([sand()], pad());
  assert.ok(fos([sand()], pad(), 0) < 0.7 * dry, "water at the surface roughly halves the capacity of sand");
  assert.ok(fos([sand()], pad({ Df: 2 })) > dry, "deeper is safer");
  assert.ok(fos([sand()], pad({ B: 3, L: 3 })) > dry, "wider is safer");
  const soft = bearingCheck(complete({ template: "blank", waterTable: 50, layers: [layerFrom("sand", 2), layerFrom("softClay", 6)], loads: [pad()] }), pad());
  assert.equal(soft.layer, "Soft clay");
  assert.equal(soft.mode, "undrained");
  assert.ok(soft.fos < 0.3 * dry && Math.abs(soft.level - 2) < 1e-9);
  // a clay with su and φ': whichever is lower
  assert.equal(netUltimate({ su: 20, phi: 25, c: 0 }, 2, 2, 1, 18, 8).mode, "undrained");
  assert.equal(netUltimate({ su: 500, phi: 25, c: 0 }, 2, 2, 1, 18, 8).mode, "drained");
  assert.equal(netUltimate({}, 2, 2, 1, 18, 8), null);
});

test("bearing: every kind of foundation gets an answer or a reason, and old projects get strengths", () => {
  for (const [type] of LOAD_TYPES) {
    const l = loadFrom(type);
    const b = bearingCheck(complete({ template: "blank", layers: [layerFrom("firmClay", 40)], loads: [l] }), l);
    if (type === "pilegroup") assert.ok(b.checked && b.pile.one.total > 0, type);
    else assert.ok(b.checked && b.fos > 0 && Number.isFinite(b.qult), type);
  }
  // a compensated raft has no net load
  const raft = loadFrom("building", { storeys: 2, Df: 4, extra: 0 });
  assert.equal(bearingCheck(complete({ template: "blank", loads: [raft] }), raft).fos, Infinity);
  // a project saved before strengths existed
  const old = complete({ layers: [{ name: "Clay", preset: "softClay", thickness: 5, gamma: 16, gammaSat: 17, E: 3000, nu: 0.35, consolidating: true }], loads: [loadFrom("rect")], limits: { preset: "embankment", total: 300, tilt: 0 } });
  assert.equal(old.layers[0].su, 20);
  assert.equal(old.limits.fos, 1.5);
  // every starting example is safe in bearing
  for (const key of Object.keys(TEMPLATES)) {
    const p = complete({ template: key });
    for (const b of bearingAll(p)) if (b && b.checked) assert.ok(b.fos >= factorNeeded(b, p.limits), `${key}: ${b.fos}`);
  }
});

test("bearing: a second stage of fill is checked on top of the first, with the strength the clay has gained", () => {
  const mk = (t0, drains) => {
    const clay = { ...layerFrom("softClay", 8), drains: { ...layerFrom("softClay").drains, on: drains, spacing: 1.5 } };
    const p = complete({ template: "blank", waterTable: 0.5, layers: [clay, layerFrom("denseSand", 5)],
      loads: [loadFrom("embankment", { name: "Stage 1", H: 2 }), loadFrom("embankment", { name: "Stage 2", H: 1.5, crest: 8, t0 })] });
    return bearingAll(p);
  };
  const [one, two] = mk(1, true);
  assert.equal(one.stacked, 0);
  assert.equal(two.stacked, 1);
  assert.ok(Math.abs(two.qnet - (2 + 1.5) * 20) < 1e-9 || two.qnet < 70, "both stages are on the ground");
  assert.ok(two.gain > 0.22 * 0.8 * 40 && two.gain <= 0.22 * 40 + 1e-9);
  // sooner, or without drains, the clay has gained less and the stage is less safe
  assert.ok(mk(0.05, true)[1].fos < two.fos);
  assert.ok(mk(1, false)[1].fos < two.fos);
  assert.ok(two.fos < one.fos * 1.2);
});

// ---------------------------------------------------------------- piles

import { pileCapacity, pileCheck } from "../geopromax_app/static/engine/bearing.js";

test("piles: longer, wider and more piles carry more; driven beats bored in sand; a tight group in clay fails as a block", () => {
  const p = complete({ template: "blank", waterTable: 1, layers: [layerFrom("softClay", 8), layerFrom("stiffClay", 12), layerFrom("denseSand", 15)], loads: [] });
  const one = (L, d, how = "bored") => pileCapacity(p, 1, L, d, how).total;
  assert.ok(one(18, 0.6) > one(12, 0.6) && one(18, 0.9) > one(18, 0.6));
  assert.ok(one(22, 0.6, "driven") > one(22, 0.6, "bored"), "the toe is in sand");
  assert.equal(pileCapacity(p, 1, 22, 0.6).toeLayer, "Dense sand and gravel");
  assert.equal(pileCapacity(p, 1, 19, 0.6).toeLayer, "Dense sand and gravel", "a toe on a boundary bears on the layer below");
  assert.ok(pileCapacity(p, 1, 60, 0.6).beyond);
  const group = (o) => pileCheck(p, loadFrom("pilegroup", { Lp: 15, Df: 1, B: 6, L: 6, Q: 8000, nPiles: 9, pileD: 0.6, ...o }));
  const g = group({});
  assert.equal(g.mode, "the piles one by one");
  assert.ok(Math.abs(g.fos - (9 * g.pile.one.total) / 8000) < 1e-9);
  assert.ok(group({ nPiles: 16 }).fos > g.fos);
  // 100 piles crammed into a 2 m square: the block governs
  const tight = group({ nPiles: 100, B: 2, L: 2 });
  assert.equal(tight.mode, "the group as one block");
  assert.ok(tight.fos < (100 * tight.pile.one.total) / 8000);
  assert.match(group({ pileD: 0 }).why, /diameter/);
  assert.match(group({ Lp: 80 }).why, /below the bottom/);
  // the pile template is safe against its own limit
  const t = complete({ template: "piles" }), b = bearingAll(t)[0];
  assert.ok(b.pile && b.fos >= t.limits.fosPile, `${b.fos}`);
});

test("the verdict is accurate and the same whatever is asked at the query point", () => {
  // a small pad inside a thick soft layer: the founding level cuts the layer
  const p = complete({ template: "blank", waterTable: 1, layers: [layerFrom("softClay", 20), layerFrom("denseSand", 5)], loads: [loadFrom("pad", { B: 2, L: 2, P: 300, Df: 1 })] });
  const exact = foundationSummary(p, 50, { subLayers: 1600 })[0].governing;
  for (const query of [{ x: 0, y: 0 }, { x: 30, y: 0 }]) {
    const got = foundationSummary({ ...p, query }, 50)[0].governing;
    assert.ok(Math.abs(got / exact - 1) < 0.02, `${got} against ${exact}`);
  }
});

test("heave governs when it is the larger movement", () => {
  const p = complete({ template: "foundation", loads: [loadFrom("rect", { B: 20, L: 20, q: 20, Df: 5, net: true })] });
  const [f] = foundationSummary(p, 50);
  assert.ok(f.governing < 0 && f.governing === f.min);
});

test("a rigid strip's ends follow its own lean, not the lean across its width", () => {
  const p = complete({ template: "foundation", loads: [loadFrom("rect", { x: 14, B: 20, L: 30, q: 150 }), loadFrom("strip", { L: 20 })] });
  const f = foundationSummary(p, 50)[1];
  // it leans across its 1.2 m width only, so the edges differ by about tilt × width
  assert.ok(Math.abs(f.diff - f.tilt * 1.2) < 1e-3, `${f.diff} against ${f.tilt * 1.2}`);
});

test("a foundation built later is judged on what it settles from then on", () => {
  const loads = [loadFrom("rect", { q: 100 }), loadFrom("pad", { x: 12, P: 300 })];
  const both = foundationSummary(complete({ template: "foundation", loads }), 50)[1];
  const later = foundationSummary(complete({ template: "foundation", loads: [loads[0], { ...loads[1], t0: 20 }] }), 50)[1];
  assert.ok(later.governing > 0 && later.governing < both.governing);
  assert.equal(foundationSummary(complete({ template: "foundation", loads: [loads[0], { ...loads[1], t0: 20 }] }), 10)[1].late, true);
});

test("stages of a fill stacked on each other are not a slope between foundations", () => {
  const p = complete({ template: "drains" });
  p.loads[1].x = 0.5;
  assert.equal(betweenFoundations(p, foundationSummary(p, p.life)).a, null);
});

test("a turned rectangle is exact, and a tiny load far away does nothing to soft ground at the surface", () => {
  const a = buildRects([loadFrom("rect", { B: 4, L: 6, q: 100, angle: 90 })]), b = buildRects([loadFrom("rect", { B: 6, L: 4, q: 100 })]);
  assert.ok(Math.abs(deltaSigma(a, 1.3, 2.1, 2) - deltaSigma(b, 1.3, 2.1, 2)) < 1e-9);
  assert.ok(voidRatioChange({ Cc: 0.8, Cr: 0.1 }, 0.3, 0.301, 0.3) < 0.002);
});

test("inputs that cannot be judged are critical, and clashes are said", () => {
  const says = (loads, level, re) => assert.ok(checks(complete({ template: "blank", loads })).some((c) => c.level === level && re.test(c.text)), String(re));
  says([loadFrom("rect", { t0: 60 })], "critical", /design life/);
  says([loadFrom("pad"), loadFrom("pad", { x: 1 })], "warning", /overlap/);
  says([loadFrom("pilegroup", { nPiles: 60, Lp: 5 })], "warning", /2\.5 pile diameters/);
  const deep = complete({ template: "blank", loads: [loadFrom("rect", { Df: 30 })] });
  assert.equal(bearingAll(deep)[0].checked, false);
});

test("a project file cannot carry anything but numbers in its number fields", () => {
  const p = complete({ layers: [{ name: "x", thickness: "3", E: '"><img src=x>' }, null], loads: [{ type: "rect", q: "<b>", B: "4" }] });
  assert.equal(p.layers.length, 1);
  assert.equal(p.layers[0].thickness, 3);
  assert.equal(p.layers[0].E, undefined);
  assert.equal(p.loads[0].B, 4);
  assert.equal(p.loads[0].q, 80);
});

test("decimal commas are read as decimals, and thousands as thousands", () => {
  const read = (t) => readSafe([{ name: "t", rows: parseDelimited(t) }]).points;
  assert.deepEqual(read("X;Y;Soil Pressure\nm;m;kN/m2\n0,5;0;-101,5\n1,5;0;-99,25"), [{ x: 0.5, y: 0, p: 101.5 }, { x: 1.5, y: 0, p: 99.25 }]);
  assert.deepEqual(read("X\tY\tSoil Pressure\nm\tm\tkN/m2\n0.5\t0\t1,015\n1.5\t0\t1,250"), [{ x: 0.5, y: 0, p: 1015 }, { x: 1.5, y: 0, p: 1250 }]);
});

test("a preload leaves less settlement for the building, and nothing jumps but the elastic part", () => {
  const p = complete({ template: "preload" }), bare = complete({ template: "preload" });
  bare.loads[0].on = false;
  const f = foundationSummary(p, p.life);
  assert.ok(f[0].gone && f[1].governing < 0.3 * foundationSummary(bare, bare.life)[1].governing);
  const r = solvePoint(p, 0, 0);
  for (const t of [1, 1.25]) assert.ok(Math.abs(settlementAt(r, t).primary - settlementAt(r, t * (1 - 1e-9)).primary) < 1e-3, `${t}`);
});

test("water that is lowered and let back up settles the ground and lifts it part of the way", () => {
  const p = complete({ template: "blank", waterTable: 1, life: 100, layers: [layerFrom("softClay", 8)], loads: [], water: [{ t: 1, depth: 4 }, { t: 40, depth: 1 }] });
  const r = solvePoint(p, 0, 0), low = settlementAt(r, 39.9).primary, back = settlementAt(r, 80).primary;
  assert.ok(low > 0.05 && back > 0.5 * low && back < low);
});

test("soil that collapses does so when it is wetted, and never comes back", () => {
  const l = { ...layerFrom("loess", 5), collapse: { on: true, strain: 6, at: 200, t: 2 } };
  const r = solvePoint(complete({ template: "blank", waterTable: 20, layers: [l], loads: [loadFrom("rect", { B: 200, L: 200, q: 300 })] }), 0, 0);
  const jump = settlementAt(r, 2).total - settlementAt(r, 1.99).total;
  assert.ok(Math.abs(jump - 0.06 * 5) < 1e-3, `${jump}`);
});

test("sand tests: denser sand settles less, and clay or missing tests give a reason", () => {
  const p = complete({ template: "sandtests" }), l = p.loads[4];
  const a = empiricalAll(p, 50)[4];
  assert.ok(a.cone.s > 0.005 && a.cone.s < 0.05 && a.spt.s > 0.005 && a.spt.s < 0.05);
  const dense = { ...p, layers: p.layers.map((x) => ({ ...x, N: x.N * 2, qc: x.qc * 2 })) };
  assert.ok(schmertmann(dense, l, 50).s < a.cone.s && burlandBurbidge(dense, l, 50).s < a.spt.s);
  const clay = complete({ template: "building" });
  assert.match(schmertmann(clay, clay.loads[0], 50).why, /clay/);
  assert.match(burlandBurbidge(complete({ template: "blank", layers: [layerFrom("sand", 20)] }), loadFrom("pad"), 50).why, /N/);
});

test("sensitivity: widest first, stiffer soil settles less, more load settles more", () => {
  const p = complete({ template: "foundation" }), { base, rows } = sensitivity(p, 0, 50);
  assert.ok(rows.length > 4);
  for (let i = 1; i < rows.length; i++) assert.ok(Math.abs(rows[i].high - rows[i].low) <= Math.abs(rows[i - 1].high - rows[i - 1].low) + 1e-12);
  const load = rows.find((x) => /^Load/.test(x.name)), E = rows.find((x) => /^Stiffness/.test(x.name));
  assert.ok(load.low < base && load.high > base && E.low > base && E.high < base);
});

// ---- boreholes, cone tests, earthquakes and drawings (0.8)

const flat = (extra = {}) => complete({ template: "blank", ...extra });

test("layers slope linearly between boreholes and stay flat past them", () => {
  const holes = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
  const plane = (x, y) => 2 + 0.3 * x + 0.1 * y;
  const p = flat({ boreholes: holes });
  p.layers[0].bh = holes.map((h) => plane(h.x, h.y));
  for (const [x, y] of [[0, 0], [5, 5], [2, 7], [9, 1], [10, 4]]) assert.ok(Math.abs(profileAt(p, x, y)[0].thickness - plane(x, y)) < 1e-9, `${x}, ${y}`);
  assert.ok(Math.abs(profileAt(p, -50, 5)[0].thickness - plane(0, 5)) < 1e-9);
  assert.equal(profileAt(p, 3, 3)[1].thickness, p.layers[1].thickness); // blank: the layer's own
  // a grid of boreholes on a plane, in a line, and one alone
  const grid = Array.from({ length: 12 }, (_, i) => ({ x: (i % 4) * 7, y: Math.floor(i / 4) * 5 }));
  for (let i = 0; i < 40; i++) { const x = (i * 7.3) % 21, y = (i * 3.1) % 10, w = weights(grid, x, y); assert.ok(Math.abs(w.reduce((a, [k, v]) => a + v * plane(grid[k].x, grid[k].y), 0) - plane(x, y)) < 1e-9); }
  const line = weights([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 4, y: 0 }], 7, 30);
  assert.ok(Math.abs(line.reduce((a, [k, v]) => a + v * [0, 10, 4][k], 0) - 7) < 1e-9);
  assert.deepEqual(weights([{ x: 3, y: 3 }], 50, 50), [[0, 1]]);
});

test("boreholes that all say the same give the answer without boreholes", () => {
  for (const key of ["foundation", "piles", "preload"]) {
    const a = complete({ template: key }), b = complete({ template: key, boreholes: [{ x: -9, y: 0 }, { x: 8, y: 3 }, { x: 1, y: 12 }] });
    const A = foundationSummary(a, a.life), B = foundationSummary(b, b.life);
    A.forEach((f, i) => { assert.ok(Math.abs(f.governing - B[i].governing) < 1e-9, key); assert.ok(Math.abs(f.tilt - B[i].tilt) < 1e-9, key); });
    bearingAll(a).forEach((f, i) => assert.ok(Math.abs(f.fos - bearingAll(b)[i].fos) < 1e-9, key));
  }
});

test("a raft leans towards the thicker clay, and a layer can end", () => {
  const p = complete({ template: "boreholes" });
  const at = (x) => settlementAt(solvePoint(p, x, 0), p.life).total;
  assert.ok(at(10) > at(-10) * 1.1);
  p.layers[1].bh = [0, 8, 9, 0];
  assert.ok(Number.isFinite(at(-20)) && at(-20) >= 0);
  assert.ok(bearingAll(p)[0].checked);
  assert.equal(checks(p).filter((c) => c.level === "critical").length, 0);
});

// a made-up sounding: sand to 5 m, clay to 10 m, sand to 15 m
const cone = () => { const out = []; for (let z = 0.02; z <= 15; z += 0.02) out.push(z < 5 || z > 10 ? [z, 10, 0.05, 0.02] : [z, 0.6, 0.02, 0.25]); return out; };
const csvOf = (rows, sep = ",") => ["Depth (m),qc (MPa),fs (kPa),u2 (kPa)", ...rows.map(([z, q, f, u]) => [z.toFixed(2), q, f * 1000, u * 1000].join(","))].join("\n").replaceAll(",", sep);

test("a sounding reads the same from CSV, GEF, AGS and a sheet", () => {
  const rows = cone(), same = (c, name) => {
    assert.ok(Math.abs(c.rows.at(-1)[0] - 15) < 0.1, name);
    const mid = c.rows.find((r) => r[0] > 7), top = c.rows.find((r) => r[0] > 2);
    for (const [got, want] of [[mid, [0.6, 20, 250]], [top, [10, 50, 20]]]) want.forEach((v, i) => assert.ok(Math.abs(got[i + 1] - v) < 1e-6 * v + 1e-6, `${name}: ${got}`));
  };
  same(readCpt("a.csv", csvOf(rows))[0], "csv");
  same(readCpt("a.txt", csvOf(rows, "\t"))[0], "tabs");
  same(readCpt("a.csv", csvOf(rows).replaceAll(",", ";").replaceAll(".", ","))[0], "decimal commas");
  same(readCpt("a.xlsx", [{ name: "S", rows: [["Site", "X"], ["Depth", "qc", "fs", "u2"], ["m", "MPa", "MPa", "MPa"], ...rows.map((r) => r.map(String))] }])[0], "sheet");
  const gef = `#GEFID= 1, 1, 0\n#COLUMN= 5\n#COLUMNINFO= 1, m, sondeerlengte, 1\n#COLUMNINFO= 2, MPa, conusweerstand, 2\n#COLUMNINFO= 3, MPa, wrijving, 3\n#COLUMNINFO= 4, MPa, waterspanning, 6\n#COLUMNINFO= 5, m, diepte, 11\n#COLUMNVOID= 2, -1\n#COLUMNSEPARATOR= ;\n#RECORDSEPARATOR= !\n#TESTID= DKM-1\n#XYID= 31000, 120000.5, 480000.5\n#EOH=\n`
    + rows.map(([z, q, f, u]) => `${(z + 1).toFixed(2)};${q};${f};${u};${z.toFixed(2)};!`).join("\n") + "\n16.0;-1;0.1;0;15.5;!";
  const g = readCpt("b.gef", gef)[0];
  same(g, "gef"); assert.equal(g.name, "DKM-1"); assert.equal(g.x, 0); assert.ok(g.notes.some((n) => n.includes("map coordinates")));
  const q = (a) => a.map((v) => `"${v}"`).join(",");
  const ags = [q(["GROUP", "LOCA"]), q(["HEADING", "LOCA_ID", "LOCA_LOCX", "LOCA_LOCY"]), q(["UNIT", "", "m", "m"]), q(["DATA", "C1", 12, 5]), "", q(["GROUP", "SCPT"]), q(["HEADING", "LOCA_ID", "SCPG_TESN", "SCPT_DPTH", "SCPT_RES", "SCPT_FRES", "SCPT_PWP2"]), q(["UNIT", "", "", "m", "MPa", "MPa", "MPa"]), ...rows.map((r) => q(["DATA", "C1", "1", ...r])), ...rows.map((r) => q(["DATA", "C2", "1", ...r]))].join("\r\n");
  const a = readCpt("c.ags", ags);
  assert.equal(a.length, 2); same(a[0], "ags"); assert.deepEqual([a[0].x, a[0].y], [12, 5]);
  assert.throws(() => readCpt("x.csv", "Depth,qc\n1,2\n2,3\n3,3\n4,3\n5,3\n6,3"), /sleeve friction/);
  assert.throws(() => readCpt("x.csv", "hello"), /no table/);
});

test("a sounding becomes the layers it went through", () => {
  const c = readCpt("a.csv", csvOf(cone()))[0], l = layersFromCpt(c, 2);
  // the same cone resistance deeper down is a looser sand, so sand may come as more than one layer
  const clay = l.findIndex((x) => x.consolidating), above = l.slice(0, clay).reduce((a, x) => a + x.thickness, 0);
  assert.equal(l.filter((x) => x.consolidating).length, 1);
  assert.ok(Math.abs(above - 5) < 0.15 && Math.abs(l[clay].thickness - 5) < 0.15);
  assert.ok(l[clay].su > 30 && l[clay].su < 45, `su ${l[clay].su}`);
  assert.ok(l[0].phi >= 36 && l[0].phi <= 44 && l[0].E > 20000 && l[0].E < 80000, `${l[0].phi} ${l[0].E}`);
  const p = complete({ template: "blank", layers: l, cpts: [c] });
  assert.equal(p.cpts[0].rows.length, c.rows.length);
  assert.ok(settlementAt(solvePoint(p, 0, 0), 50).total > 0);
});

test("loose sand under water liquefies, dense sand, clay and dry sand do not", () => {
  const mk = (N, extra = {}, water = 1) => complete({ template: "blank", waterTable: water, layers: [{ ...layerFrom("sand", 10), N, ...extra }], quake: { on: true, M: 7.5, amax: 0.3 } });
  const a = liquefactionAt(mk(8), 0, 0), b = liquefactionAt(mk(45), 0, 0);
  assert.ok(a.worst.FS < 0.6 && a.s > 0.15 && a.s < 0.5 && a.lpi > 15, JSON.stringify([a.worst, a.s, a.lpi]));
  assert.ok(b.worst.FS > 1.5 && b.s < 0.005);
  assert.equal(liquefactionAt(mk(8, { consolidating: true }), 0, 0).s, 0);
  assert.equal(liquefactionAt(mk(8, {}, 20), 0, 0).s, 0);
  assert.deepEqual(liquefactionAt(mk(null), 0, 0).missing, ["Medium dense sand"]);
  assert.ok(liquefactionAt(mk(15, { FC: 35 }), 0, 0).s < liquefactionAt(mk(15), 0, 0).s);
  // the example settles in its earthquake and stays within its limit
  const p = complete({ template: "quake" }), L = liquefactionAt(p, 0, 0), f = Math.max(...foundationSummary(p, p.life).map((x) => x.governing));
  assert.ok(L.s > 0.01 && (L.s + f) * 1000 < p.limits.total, `${L.s} + ${f}`);
});

test("cone and blow-count strains tell the same story for the same density", () => {
  for (const n of [8, 12, 16, 20, 25]) {
    const q = ((Math.sqrt(n / 46) + 1.063) / 0.478) ** (1 / 0.264);
    assert.ok(Math.abs(CONE.limit(q) - BLOWS.limit(n)) < 0.002);
    assert.ok(Math.abs(CONE.fa(q) - BLOWS.fa(n)) < 0.01);
    assert.ok(Math.abs(CONE.crr(q) / BLOWS.crr(n) - 1) < 0.16);
  }
});

const dxf = (ents, blocks = "", unit = 4) => ["0", "SECTION", "2", "HEADER", "9", "$INSUNITS", "70", unit, "0", "ENDSEC", "0", "SECTION", "2", "BLOCKS", ...[].concat(blocks || []), "0", "ENDSEC", "0", "SECTION", "2", "ENTITIES", ...ents.flat(), "0", "ENDSEC", "0", "EOF"].join("\r\n");
const lw = (layer, pts, extra = []) => [0, "LWPOLYLINE", 8, layer, 90, pts.length, 70, 1, ...extra, ...pts.flatMap(([x, y, b]) => [10, x, 20, y, ...(b ? [42, b] : [])])];

test("a drawing's outlines come in with their size, turn and place", () => {
  const c = Math.cos(Math.PI / 6), s = Math.sin(Math.PI / 6), turn = ([x, y]) => [20000 + x * c - y * s, 5000 + x * s + y * c];
  const line = (a, b) => [0, "LINE", 8, "WALLS", 10, a[0], 20, a[1], 11, b[0], 21, b[1]];
  const d = readDxf(dxf([
    lw("FOOT", [[0, 0], [2000, 0], [2000, 3000], [0, 3000]]), lw("FOOT", [[0, 0], [2000, 0], [2000, 3000], [0, 3000]]),
    lw("FOOT", [[-1500, -500], [1500, -500], [1500, 500], [-1500, 500]].map(turn)),
    [0, "CIRCLE", 8, "TANK", 10, 9000, 20, 9000, 40, 4000],
    line([0, 0], [6000, 0]), line([6000, 4000], [6000, 0]), line([6000, 4000], [3000, 7000]), line([3000, 7000], [0, 4000]), line([0, 0], [0, 4000]), line([90000, 0], [91000, 0]),
    [0, "INSERT", 8, "PADS", 2, "PAD", 10, 30000, 20, 1000, 50, 90], [0, "TEXT", 8, "0", 10, 0, 20, 0, 1, "note"],
    lw("ROUND", [[0, 0, 1], [2000, 0, 1]]),
  ], [0, "BLOCK", 8, "0", 2, "PAD", 10, 0, 20, 0, ...lw("0", [[0, 0], [1000, 0], [1000, 2500], [0, 2500]]), 0, "ENDBLK"]));
  assert.equal(d.unit, "mm");
  assert.equal(d.left, 2);
  const m = placeShapes(d.shapes, d.layers.map((l) => l.name), 0.001, false), on = (n) => m.filter((x) => x.layer === n);
  assert.equal(on("FOOT").length, 2); // the one drawn twice counts once
  assert.deepEqual([on("FOOT")[0].B, on("FOOT")[0].L, on("FOOT")[0].x, on("FOOT")[0].y, on("FOOT")[0].angle], [2, 3, 1, 1.5, 0]);
  assert.deepEqual([on("FOOT")[1].B, on("FOOT")[1].L, on("FOOT")[1].x, on("FOOT")[1].y, on("FOOT")[1].angle], [3, 1, 20, 5, 30]);
  assert.equal(on("TANK")[0].R, 4);
  assert.equal(on("WALLS")[0].kind, "polygon"); assert.equal(on("WALLS")[0].pts.length, 5);
  assert.deepEqual([on("PADS")[0].B, on("PADS")[0].L, on("PADS")[0].x, on("PADS")[0].y], [2.5, 1, 28.75, 1.5]);
  const r = on("ROUND")[0].pts; assert.ok(Math.abs(Math.max(...r.map((q) => q[1])) - 1) < 1e-6 && Math.abs(Math.min(...r.map((q) => q[1])) + 1) < 1e-6);
  const mid = placeShapes(d.shapes, ["FOOT"], 0.001, true); assert.ok(Math.abs(mid[0].x + mid[1].x) < 1e-6);
  assert.throws(() => readDxf("AC1027xxxx"), /DWG/);
  assert.throws(() => readDxf(dxf([[0, "TEXT", 8, "0", 1, "x"]])), /no closed outlines/);
});
