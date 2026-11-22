#!/usr/bin/env node
'use strict';
/* Save the same Overpass response the page fetches to data/<city>.json, so the
   map still works when Overpass is down. Usage: node tools/snapshot.js [city...] */
const fs = require('fs');
const path = require('path');
const E = require('../engine.js');

(async () => {
  const ids = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(E.CITIES);
  fs.mkdirSync(path.join(__dirname, '..', 'data'), { recursive: true });
  for (const id of ids) {
    if (!E.CITIES[id]) { console.error(`unknown city: ${id}`); process.exitCode = 1; continue; }
    const r = await fetch('https://overpass-api.de/api/interpreter', {
      method: 'POST', headers: { 'User-Agent': 'city-aco-snapshot/1.0' },
      body: new URLSearchParams({ data: E.overpassQuery(E.CITIES[id].bbox) }),
    });
    if (!r.ok) { console.error(`${id}: HTTP ${r.status}`); process.exitCode = 1; continue; }
    const text = await r.text();
    fs.writeFileSync(path.join(__dirname, '..', 'data', `${id}.json`), text);
    console.log(`${id}: ${(text.length / 1e6).toFixed(1)} MB, ${JSON.parse(text).elements.length} elements`);
  }
})();
