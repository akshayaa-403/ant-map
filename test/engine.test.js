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
  { type: 'node', lat: 19, lon: 72.8, tags: { place: 'suburb', name: 'Bandra' } },
]);
ok('in-service rail kept, yard dropped', c.rail.length === 1 && c.rail[0].name === 'Line 1');
ok('rail under construction kept with status', c.railFuture.length === 1 && c.railFuture[0].status === 'construction');
ok('minor road construction dropped, proposed motorway kept', c.roadsFuture.length === 1 && c.roadsFuture[0].status === 'proposed');
ok('roads, housing, barriers, places', c.roads.length === 1 && c.housing.length === 1 && c.barriers.length === 1 && c.places[0].name === 'Bandra');
ok('query embeds bbox', E.overpassQuery(E.CITIES.delhi.bbox).includes('28.4046,76.8388,28.8834,77.3453'));

console.log('\n=== graphs & Tero metrics ===');
const lineEdges = [0, 1, 2].map((i) => ({ a: i, b: i + 1, len: 1, cost: 1 }));
ok('path graph: every link is a bridge (FT 0)', E.evaluate(4, lineEdges, [0, 1, 2]).FT === 0);
const ring = lineEdges.concat([{ a: 3, b: 0, len: 1, cost: 1 }]);
const mr = E.evaluate(4, ring, [0, 1, 2, 3]);
ok('ring: no bridges (FT 1)', mr.FT === 1 && E.countBridges(4, ring, [0, 1, 2, 3]) === 0);
ok('ring MD = mean of 1,1,1,1,2,2 = 4/3', near(mr.MD, 4 / 3, 1e-9));
ok('disconnected: reach < 1', E.evaluate(4, ring, [0, 2]).reach < 1);
const n1 = E.normalize(mr, E.evaluate(4, ring, [0, 1, 2]));
ok('normalize: TL ratio and alpha', near(n1.TLr, 4 / 3, 1e-9) && near(n1.alpha, 0.75, 1e-9));

// 6×6 synthetic grid city, 1.1 km spacing, uniform housing
const rng = E.mulberry32(3);
const places = [];
for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) places.push({ lat: 19 + i * 0.01 + rng() * 1e-4, lon: 72.8 + j * 0.01, name: `P${i}${j}` });
const city = { places, housing: [], barriers: [[[18.9, 72.825], [19.2, 72.825]]].map((g) => ({ g, closed: false })),
  rail: [{ g: [[19, 72.8], [19.05, 72.8]] }], railFuture: [{ g: [[19, 72.81], [19.05, 72.81]] }] };
const model = E.buildModel(city, { k: 36, lambda: 4 });
ok('candidate graph spans all nodes', E.kruskal(36, model.edges).length === 35);
ok('water-crossing edges are penalised', model.edges.some((e) => e.water && e.cost === e.len * 5) && model.edges.some((e) => !e.water && e.cost === e.len));
ok('current rail serves edges; future adds more', model.current.length > 0 && model.future.length > model.current.length);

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
