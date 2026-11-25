#!/usr/bin/env node
'use strict';
/* Build the compact, pre-classified snapshots the page loads first (data/<city>.min.json).
   Usage: node tools/snapshot.js [city...]                (queries Overpass, one city at a time)
          node tools/snapshot.js --from raw.json <city>   (converts a saved Overpass response) */
const fs = require('fs');
const path = require('path');
const E = require('../engine.js');

const DATA = path.join(__dirname, '..', 'data');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchRaw(id) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await fetch(process.env.OVERPASS_URL || 'https://overpass-api.de/api/interpreter', {
      method: 'POST', headers: { 'User-Agent': 'city-aco-snapshot/1.0' },
      body: new URLSearchParams({ data: E.overpassQuery(E.CITIES[id].bbox) }),
      signal: AbortSignal.timeout(200000),
    });
    if (r.ok) return r.json();
    if (attempt || ![429, 502, 503, 504].includes(r.status)) throw new Error(`HTTP ${r.status}`);
    await sleep((Number(r.headers.get('retry-after')) || 60) * 1000);
  }
}

function write(id, raw) {
  const c = E.compact(E.classify(raw.elements), raw.osm3s?.timestamp_osm_base || '');
  const text = JSON.stringify(c);
  fs.writeFileSync(path.join(DATA, `${id}.min.json`), text);
  const n = Object.fromEntries(Object.entries(c).filter(([, v]) => Array.isArray(v)).map(([k, v]) => [k, v.length]));
  console.log(`${id}: ${(text.length / 1e6).toFixed(2)} MB, OSM ${c.osm_base}`, JSON.stringify(n));
}

(async () => {
  fs.mkdirSync(DATA, { recursive: true });
  const args = process.argv.slice(2);
  if (args[0] === '--from') {
    if (!E.CITIES[args[2]]) throw new Error('usage: --from <raw.json> <city>');
    return write(args[2], JSON.parse(fs.readFileSync(args[1], 'utf8')));
  }
  for (const id of args.length ? args : Object.keys(E.CITIES)) {
    if (!E.CITIES[id]) { console.error(`unknown city: ${id}`); process.exitCode = 1; continue; }
    try { write(id, await fetchRaw(id)); } catch (e) { console.error(`${id}: ${e.message}`); process.exitCode = 1; }
  }
})();
