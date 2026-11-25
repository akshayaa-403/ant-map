'use strict';
/* Tests for engine.js (the exact file index.html loads). No dependencies. */
const E = require('../engine.js');

let pass = 0, fail = 0;
const ok = (n, c, x = '') => c
  ? (pass++, console.log('  PASS  ' + n))
  : (fail++, console.log('  FAIL  ' + n + ' ' + x));
const near = (a, b, tol) => Math.abs(a - b) <= tol;

console.log('\n=== geometry ===');
ok('haversine Mumbai–Delhi ≈ 1150 km', near(E.hav([19.076, 72.8777], [28.6139, 77.209]), 1150, 15));
ok('polyArea of ~1 km square ≈ 1 km²', near(E.polyArea([[0, 0], [0, 0.008983], [0.009044, 0.008983], [0.009044, 0], [0, 0]], 0), 1, 0.02));
const lat0 = 19;
const wall = new E.SegGrid([[[19.0, 72.90], [19.1, 72.90]]], lat0);
ok('edge crossing a line counts 1', wall.crossings([19.05, 72.85], [19.05, 72.95]) === 1);
ok('edge parallel to a line counts 0', wall.crossings([19.0, 72.85], [19.1, 72.85]) === 0);
ok('edge along a line is fully served', E.servedFraction([19.0, 72.9], [19.1, 72.9], wall) === 1);
ok('edge 5 km away is not served', E.servedFraction([19.0, 72.95], [19.1, 72.95], wall) === 0);

console.log('\n=== classify ===');
const way = (tags, g) => ({ type: 'way', tags, geometry: g.map(([lat, lon]) => ({ lat, lon })) });
const L2 = [[19, 72.8], [19.01, 72.81]];
const SQ = [[19, 72.8], [19, 72.81], [19.01, 72.81], [19, 72.8]];
const c = E.classify([
  way({ railway: 'subway', name: 'Line 1' }, L2),
  way({ railway: 'rail', service: 'yard' }, L2),
  way({ railway: 'construction', construction: 'subway', name: 'Line 4' }, L2),
  way({ railway: 'proposed', proposed: 'tram' }, L2),
  way({ highway: 'trunk' }, L2),
  way({ highway: 'construction', construction: 'residential' }, L2),
  way({ highway: 'proposed', proposed: 'motorway' }, L2),
  way({ landuse: 'residential' }, SQ),
  way({ natural: 'coastline' }, L2),
  way({ railway: 'rail', bridge: 'yes' }, L2),
  way({ landuse: 'commercial' }, SQ),
  way({ landuse: 'commercial' }, L2),
  { type: 'node', lat: 19, lon: 72.8, tags: { place: 'suburb', name: 'Bandra' } },
  { type: 'node', lat: 19, lon: 72.8, tags: { railway: 'station' } },
  { type: 'node', lat: 19, lon: 72.8, tags: { railway: 'construction', construction: 'station' } },
]);
ok('in-service rail kept, yard dropped', c.rail.length === 2 && c.rail[0].name === 'Line 1');
ok('rail under construction kept with status', c.railFuture.length === 1 && c.railFuture[0].status === 'construction');
ok('minor road construction dropped, proposed motorway kept', c.roadsFuture.length === 1 && c.roadsFuture[0].status === 'proposed');
ok('roads, housing, barriers, places', c.roads.length === 1 && c.housing.length === 1 && c.barriers.length === 1 && c.places[0].name === 'Bandra');
ok('housing is [lat, lon, km²]', c.housing[0].length === 3 && near(c.housing[0][2], E.polyArea(SQ, c.housing[0][0]), 1e-9));
ok('coastline barrier kind', c.barriers[0].kind === 'coast');
ok('bridge flag on rail', c.rail.some((f) => f.bridge === 1));
ok('closed commercial is a job area, open one ignored', c.jobs.length === 1);
ok('stations: current and future', c.stations.length === 2 && c.stations[0][2] === 0 && c.stations[1][2] === 1);
const q = E.overpassQuery(E.CITIES.delhi.bbox);
ok('query embeds bbox and server-side filters', q.includes('28.4046,76.8388,28.8834,77.3453') && q.includes('[!"service"]') && q.includes('is_closed()'));

console.log('\n=== compact ===');
ok('simplify drops a 1 m kink', E.simplify([[19, 72.8], [19.00001, 72.805], [19, 72.81]], 0.01).length === 2);
ok('simplify keeps a 1 km kink', E.simplify([[19, 72.8], [19.01, 72.805], [19, 72.81]], 0.01).length === 3);
const cc = E.compact(c, '2026-01-01T00:00:00Z');
ok('compact keeps shapes and version', cc.v === 1 && cc.housing.length === 1 && cc.stations.length === 2 && cc.rail[0].name === 'Line 1');

console.log('\n=== water cost ===');
const K = 1 / (111.32 * Math.cos(19 * Math.PI / 180)); // deg lon per km at 19°N
const D = 1 / 110.57; // deg lat per km
const W0 = (bars, bridges = []) => {
  const g = (f) => new E.SegGrid(bars.filter(f).map((b) => b.g), 19);
  return { lake: g((b) => b.kind === 'water'), sea: g((b) => b.kind === 'coast'), river: g((b) => b.kind === 'river'), bridges };
};
const lake = [[19, 72.9], [19 + D, 72.9], [19 + D, 72.9 + K], [19, 72.9 + K], [19, 72.9]];
const wl = E.waterOnEdge([19 + D / 2, 72.9 - 5 * K], [19 + D / 2, 72.9 + 5 * K], W0([{ g: lake, kind: 'water' }]));
ok('10 km edge through a 1 km lake: ~1 km wet', near(wl.lakeKm, 1, 0.05), `lake=${wl.lakeKm}`);
const north = [[18.9, 72.9], [19.1, 72.9]];
const ws = E.waterOnEdge([19, 72.9 - K], [19, 72.9 + K], W0([{ g: north, kind: 'coast' }]));
ok('coast running north (sea east): ~1 km at sea', near(ws.seaKm, 1, 0.05), `sea=${ws.seaKm}`);
const wr = E.waterOnEdge([19, 72.9 - K], [19, 72.9 + K], W0([{ g: north.slice().reverse(), kind: 'coast' }]));
ok('reversed coast (sea west): the other ~1 km', near(wr.seaKm, 1, 0.05), `sea=${wr.seaKm}`);
const riv = W0([{ g: north, kind: 'river' }]);
ok('one river crossing counted', E.waterOnEdge([19, 72.9 - K], [19, 72.9 + K], riv).rivers === 1);
riv.bridges = [[72.9 / K, (19 + 0.2 * D) / D]];
ok('crossing near a bridge is free', E.waterOnEdge([19, 72.9 - K], [19, 72.9 + K], riv).rivers === 0);

console.log('\n=== graphs & Tero metrics ===');
const lineEdges = [0, 1, 2].map((i) => ({ a: i, b: i + 1, len: 1, cost: 1 }));
ok('path graph: every link is a bridge (FT 0)', E.evaluate(4, lineEdges, [0, 1, 2]).FT === 0);
const ring = lineEdges.concat([{ a: 3, b: 0, len: 1, cost: 1 }]);
const mr = E.evaluate(4, ring, [0, 1, 2, 3]);
ok('ring: no bridges (FT 1)', mr.FT === 1 && E.countBridges(4, ring, [0, 1, 2, 3]) === 0);
ok('ring MD = mean of 1,1,1,1,2,2 = 4/3', near(mr.MD, 4 / 3, 1e-9));
ok('disconnected: reach < 1', E.evaluate(4, ring, [0, 2]).reach < 1);
const n1 = E.normalize(mr, E.evaluate(4, ring, [0, 1, 2]));
ok('FTn: path 0.5, ring 1, star 0.75', near(E.articulationShare(4, lineEdges, [0, 1, 2]), 0.5, 1e-9)
  && E.articulationShare(4, ring, [0, 1, 2, 3]) === 1
  && near(E.articulationShare(4, [0, 1, 2].map((i) => ({ a: 0, b: i + 1, len: 1, cost: 1 })), [0, 1, 2]), 0.75, 1e-9)
  && E.articulationShare(4, ring, []) === 0);
const Wd = new Float64Array(16); Wd[0 * 4 + 2] = Wd[2 * 4 + 0] = 1;
const Eu = new Float64Array(16).fill(Math.SQRT2);
const mw = E.evaluate(4, ring, [0, 1, 2, 3], Wd, Eu);
ok('weighted MD and route factor', mw.MDw === 2 && near(mw.RF, Math.SQRT2, 1e-9));
ok('normalize: TL ratio and alpha', near(n1.TLr, 4 / 3, 1e-9) && near(n1.alpha, 0.75, 1e-9));

// 6×6 synthetic grid city, 1.1 km spacing, uniform housing
const rng = E.mulberry32(3);
const places = [];
for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) places.push({ lat: 19 + i * 0.01 + rng() * 1e-4, lon: 72.8 + j * 0.01, name: `P${i}${j}` });
const city = { places, housing: [], barriers: [[[18.9, 72.825], [19.2, 72.825]]].map((g) => ({ g, closed: false })),
  rail: [{ g: [[19, 72.8], [19.05, 72.8]] }], railFuture: [{ g: [[19, 72.81], [19.05, 72.81]] }],
  stations: [0, 1, 2, 3, 4, 5].flatMap((i) => [[19 + i * 0.01, 72.8, 0], [19 + i * 0.01, 72.81, 1]]) };
const model = E.buildModel(city, { k: 36, lambda: 4 });
ok('candidate graph spans all nodes', E.kruskal(36, model.edges).length === 35);
ok('river-crossing edges cost len + λ·0.3', model.edges.some((e) => e.water && near(e.cost, e.len + 4 * E.RIVER_KM, 1e-9)) && model.edges.some((e) => !e.water && e.cost === e.len));
ok('current rail serves edges; future adds more', model.current.length > 0 && model.future.length > model.current.length && model.stationTest.current);
const farSt = E.buildModel({ ...city, stations: [[19.3, 73.1, 0]] }, { k: 36, lambda: 4 });
ok('rail without stations at the ends does not serve', farSt.current.length === 0);
const noSt = E.buildModel({ ...city, stations: [] }, { k: 36, lambda: 4 });
ok('no station data falls back to line-only', noSt.current.length === model.current.length && !noSt.stationTest.current);
// jobs on column 5, homes on column 0
const jc = { ...city, housing: [0, 1, 2, 3, 4, 5].map((i) => [19 + i * 0.01, 72.8, 1]), jobs: [0, 1, 2, 3, 4, 5].map((i) => [19 + i * 0.01, 72.85, 1]) };
const jm = E.buildModel(jc, { k: 36, lambda: 4 });
const share = (mu) => {
  const x = new E.NetworkACO(jm.nodes, jm.edges, { mu, seed: 2 });
  let hit = 0;
  for (let i = 0; i < 1000; i++) {
    const [s, d] = x.sampleOD(), cols = [jm.nodes[s].p[1], jm.nodes[d].p[1]].map((l) => Math.round((l - 72.8) / 0.01));
    if (cols.includes(0) && cols.includes(5)) hit++;
  }
  return hit / 1000;
};
ok('mu=1 draws homes→jobs trips, mu=0 does not', share(1) > 0.25 && share(1) > 5 * share(0), `${share(1)} ${share(0)}`);

console.log('\n=== ACO ===');
const run = (o) => new E.NetworkACO(model.nodes, model.edges, { seed: 5, ...o }).run(80);
const a = run({});
ok('ACO network connects every pair', a.bestM.reach === 1);
ok('ACO beats or matches MST on its objective', a.bestJ <= 1 + 2 * 1 - 0 + 1e-9, `J=${a.bestJ}`);
ok('ACO MD shorter than MST MD', a.bestM.MD < a.mst.MD);
ok('deterministic for a seed', run({}).bestJ === a.bestJ);
const lean = run({ kappa: 0, phi: 0 });
ok('kappa=phi=0 converges near the MST cost', lean.bestM.TL / lean.mst.TL < 1.15, `TLr=${(lean.bestM.TL / lean.mst.TL).toFixed(3)}`);
ok('higher kappa buys more loops (FT up)', run({ kappa: 5 }).bestM.FT >= lean.bestM.FT);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
