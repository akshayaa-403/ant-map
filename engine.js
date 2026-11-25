/* City network engine: data classification, candidate graph, Tero-2010 metrics,
   and a MAX-MIN Ant System for network design. Pure functions, no DOM.
   Loaded by index.html (window.CityACO) and by the Node tests (module.exports). */
(function (root) {
  'use strict';

  const CITIES = {
    mumbai: { name: 'Mumbai', bbox: [18.85, 72.75, 19.35, 73.15] },
    bengaluru: { name: 'Bengaluru', bbox: [12.833, 77.46, 13.143, 77.784] },
    delhi: { name: 'Delhi', bbox: [28.4046, 76.8388, 28.8834, 77.3453] },
  };

  // Calibration knobs for "does an existing line serve this straight edge?"
  const SERVED_KM = 0.75; // max distance from the edge to a rail line
  const SERVED_FRAC = 0.8; // share of samples along the edge that must be that close
  const STATION_KM = 2; // both localities need a station this close for the link to count as served
  // Water cost: lake/sea length is charged per km; a river crossing counts as RIVER_KM of water.
  const RIVER_KM = 0.3;
  const R_BRIDGE = 0.5; // a water crossing this close (km) to an existing road/rail bridge is free

  // Tokyo reference values from Tero et al. 2010 (Science 327:439), Fig. 3.
  const TOKYO = [
    { label: 'Tokyo rail (Tero 2010)', TLr: 1.8, MDr: 0.85, FT: 0.96 },
    { label: 'Physarum, illuminated (Tero 2010)', TLr: 1.75, MDr: 0.85, FT: 0.86 },
  ];

  /* One Overpass request per city. Filters mirror classify() so the server sends only
     what is used: no service track, no minor-road construction, and no closed water
     body too small to reach 0.1 km² (a ring under 1.1 km long cannot). */
  function overpassQuery(bbox) {
    return `[out:json][timeout:90][bbox:${bbox.join(',')}];
(
  way["railway"~"^(rail|subway|light_rail|monorail)$"][!"service"];
  way["railway"~"^(construction|proposed)$"];
  way["highway"~"^(motorway|trunk|primary)$"];
  way["highway"="construction"]["construction"~"^(motorway|trunk|primary|secondary)(_link)?$"];
  way["highway"="construction"][!"construction"];
  way["highway"="proposed"]["proposed"~"^(motorway|trunk|primary|secondary)(_link)?$"];
  way["highway"="proposed"][!"proposed"];
  way["landuse"~"^(residential|commercial|retail|industrial)$"];
  way["natural"="coastline"];
  way["natural"="water"](if:!is_closed() || length() > 1100);
  way["waterway"="river"];
  node["place"~"^(suburb|neighbourhood|quarter)$"];
  node["railway"~"^(station|halt)$"];
  node["railway"="construction"]["construction"~"^(station|halt)$"];
  node["railway"="proposed"]["proposed"~"^(station|halt)$"];
);
out tags geom qt;`;
  }

  const RAIL = /^(rail|subway|light_rail|monorail)$/;
  const ROAD = /^(motorway|trunk|primary)$/;
  const MAJOR = /^(motorway|trunk|primary|secondary)(_link)?$/;
  const STATION = /^(station|halt)$/;
  const JOBS = /^(commercial|retail|industrial)$/;
  const MIN_WATER_KM2 = 0.1; // ponds smaller than this are ignored

  /* Output shapes (also the compact snapshot format, see compact()):
     lines {g:[[lat,lon]…], name, status, bridge?}; housing/jobs [lat, lon, km²];
     stations [lat, lon, future 0|1]; barriers {g, closed, kind: coast|river|water}. */
  function classify(elements) {
    const out = { rail: [], railFuture: [], roads: [], roadsFuture: [], housing: [], jobs: [], barriers: [], places: [], stations: [] };
    for (const e of elements || []) {
      const t = e.tags || {};
      if (e.type === 'node') {
        if (t.place) out.places.push({ lat: e.lat, lon: e.lon, name: t.name || '' });
        else if (STATION.test(t.railway || '')) {
          out.stations.push([e.lat, e.lon, t.construction === 'yes' || t.proposed === 'yes' ? 1 : 0]);
        } else if ((t.railway === 'construction' || t.railway === 'proposed') && STATION.test(t[t.railway] || '')) {
          out.stations.push([e.lat, e.lon, 1]);
        }
        continue;
      }
      if (e.type !== 'way' || !e.geometry || e.geometry.length < 2) continue;
      const g = e.geometry.map((p) => [p.lat, p.lon]);
      const closed = g.length > 3 && g[0][0] === g[g.length - 1][0] && g[0][1] === g[g.length - 1][1];
      const f = { g, name: t.name || t.ref || '', status: '' };
      if (/^(yes|viaduct)$/.test(t.bridge || '')) f.bridge = 1;
      const r = t.railway, h = t.highway;
      if (r && RAIL.test(r) && !t.service) out.rail.push(f);
      else if (r === 'construction' || r === 'proposed') {
        if (!t[r] || RAIL.test(t[r])) out.railFuture.push({ ...f, status: r });
      } else if (h && ROAD.test(h)) out.roads.push(f);
      else if (h === 'construction' || h === 'proposed') {
        if (!t[h] || MAJOR.test(t[h])) out.roadsFuture.push({ ...f, status: h });
      } else if (t.landuse === 'residential' && closed) out.housing.push(areaPoint(g));
      else if (JOBS.test(t.landuse || '') && closed) out.jobs.push(areaPoint(g));
      else if (t.natural === 'coastline' || t.natural === 'water' || t.waterway === 'river') {
        if (closed && polyArea(g, g[0][0]) < MIN_WATER_KM2) continue;
        out.barriers.push({ g, closed, kind: t.natural === 'coastline' ? 'coast' : t.waterway === 'river' ? 'river' : 'water' });
      }
    }
    return out;
  }

  /* ---------------- geometry ---------------- */
  const RAD = Math.PI / 180;
  function hav(a, b) {
    const dLat = (b[0] - a[0]) * RAD, dLon = (b[1] - a[1]) * RAD;
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * RAD) * Math.cos(b[0] * RAD) * Math.sin(dLon / 2) ** 2;
    return 2 * 6371 * Math.asin(Math.sqrt(s));
  }
  // Local equirectangular projection to km; fine at city scale.
  const proj = (ll, k) => [ll[1] * 111.32 * k, ll[0] * 110.57];
  const meanLat = (pts) => pts.reduce((s, p) => s + p[0], 0) / pts.length;

  function polyArea(g, lat0) {
    const k = Math.cos(lat0 * RAD);
    let s = 0;
    for (let i = 0; i < g.length; i++) {
      const a = proj(g[i], k), b = proj(g[(i + 1) % g.length], k);
      s += a[0] * b[1] - b[0] * a[1];
    }
    return Math.abs(s) / 2;
  }
  // [centroid lat, centroid lon, area km²] of a closed way (vertex-mean centroid).
  function areaPoint(g) {
    const la = g.reduce((s, q) => s + q[0], 0) / g.length, lo = g.reduce((s, q) => s + q[1], 0) / g.length;
    return [la, lo, polyArea(g, la)];
  }

  function segDist(p, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy;
    let t = L ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
  }
  function segCross(p1, p2, p3, p4) {
    const d = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    return (d(p3, p4, p1) > 0) !== (d(p3, p4, p2) > 0) && (d(p1, p2, p3) > 0) !== (d(p1, p2, p4) > 0);
  }

  /* Uniform-grid index of directed line segments (km space). */
  class SegGrid {
    constructor(lines, lat0, cell = 1) {
      this.k = Math.cos(lat0 * RAD);
      this.cell = cell;
      this.m = new Map();
      this.maxX = -Infinity;
      for (const l of lines) {
        for (let i = 1; i < l.length; i++) this.add(proj(l[i - 1], this.k), proj(l[i], this.k));
      }
    }
    add(a, b) {
      const seg = [a, b];
      this.maxX = Math.max(this.maxX, a[0], b[0]);
      this.cells(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1]), (key) => {
        let arr = this.m.get(key);
        if (!arr) this.m.set(key, (arr = []));
        arr.push(seg);
      });
    }
    cells(x0, y0, x1, y1, fn) {
      const c = this.cell;
      for (let x = Math.floor(x0 / c); x <= Math.floor(x1 / c); x++) {
        for (let y = Math.floor(y0 / c); y <= Math.floor(y1 / c); y++) fn(x + ',' + y);
      }
    }
    each(a, b, fn) { // each distinct segment in the cells covering the box a–b
      const seen = new Set();
      this.cells(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1]), (key) => {
        for (const s of this.m.get(key) || []) if (!seen.has(s)) { seen.add(s); fn(s); }
      });
    }
    minDist(ll, r) {
      const p = proj(ll, this.k);
      let best = Infinity;
      this.cells(p[0] - r, p[1] - r, p[0] + r, p[1] + r, (key) => {
        for (const s of this.m.get(key) || []) best = Math.min(best, segDist(p, s[0], s[1]));
      });
      return best;
    }
    crossings(llA, llB) {
      const a = proj(llA, this.k), b = proj(llB, this.k);
      let n = 0;
      this.each(a, b, (s) => { if (segCross(a, b, s[0], s[1])) n++; });
      return n;
    }
    /* Where the edge A→B crosses segments: t ∈ [0,1] along the edge, the crossing point p
       (km), and side: +1 if the edge passes to the segment's left, −1 to its right. */
    crossPoints(llA, llB) {
      const a = proj(llA, this.k), b = proj(llB, this.k), rx = b[0] - a[0], ry = b[1] - a[1], out = [];
      this.each(a, b, ([q, q2]) => {
        const sx = q2[0] - q[0], sy = q2[1] - q[1], den = rx * sy - ry * sx;
        if (!den) return;
        const qx = q[0] - a[0], qy = q[1] - a[1];
        const t = (qx * sy - qy * sx) / den, u = (qx * ry - qy * rx) / den;
        if (t >= 0 && t <= 1 && u >= 0 && u < 1) {
          out.push({ t, p: [a[0] + t * rx, a[1] + t * ry], side: sx * ry - sy * rx > 0 ? 1 : -1 });
        }
      });
      return out.sort((x, y) => x.t - y.t);
    }
    // Ray-parity test: is the point inside the closed rings indexed here?
    inside(ll) {
      const p = proj(ll, this.k);
      if (!(p[0] <= this.maxX)) return false;
      let n = 0;
      this.each(p, [this.maxX, p[1]], ([a, b]) => {
        if ((a[1] > p[1]) !== (b[1] > p[1]) && a[0] + (p[1] - a[1]) * (b[0] - a[0]) / (b[1] - a[1]) > p[0]) n++;
      });
      return n % 2 === 1;
    }
  }

  function servedFraction(a, b, grid, thr = SERVED_KM, step = 0.25) {
    const n = Math.max(2, Math.ceil(hav(a, b) / step));
    let hit = 0;
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      if (grid.minDist([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], thr) <= thr) hit++;
    }
    return hit / (n + 1);
  }

  /* Water a straight edge must cross, in the spirit of Tero's illuminated areas:
     km over lakes (ray parity) and sea (OSM coastlines keep land on their left), plus
     the number of river crossings. A crossing within R_BRIDGE of an existing bridge is
     free; a lake or sea stretch is free when both its shore crossings are. */
  function waterOnEdge(A, B, W) {
    const bridged = (p) => W.bridges.some((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= R_BRIDGE);
    const stretch = (xs, startInside) => {
      let km = 0, from = startInside ? { t: 0, br: false } : null;
      for (const x of xs) {
        const br = bridged(x.p);
        if (from) { if (!(from.br && br)) km += x.t - from.t; from = null; } else from = { t: x.t, br };
      }
      if (from) km += 1 - from.t;
      return km;
    };
    const len = hav(A, B);
    const lake = stretch(W.lake.crossPoints(A, B), W.lake.inside(A));
    // Coast: crossing to the segment's right means entering the sea. A leading exit means A is at sea.
    // Keep alternating enter/exit crossings only (drop repeats from inconsistent tagging).
    const cx = W.sea.crossPoints(A, B).filter((x, i, arr) => i === 0 || x.side !== arr[i - 1].side);
    const sea = cx.length ? stretch(cx, cx[0].side > 0) : 0;
    const rivers = W.river.crossPoints(A, B).filter((x) => !bridged(x.p)).length;
    return { lakeKm: lake * len, seaKm: sea * len, rivers };
  }

  /* ---------------- RNG, clustering, nodes ---------------- */
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // k-means++ in lat/lon with longitude scaled by cos(lat). Returns k centres.
  function kmeans(pts, k, rng, iters = 25) {
    if (pts.length <= k) return pts.map((p) => [p[0], p[1]]);
    const kc = Math.cos(meanLat(pts) * RAD);
    const d2 = (a, b) => (a[0] - b[0]) ** 2 + ((a[1] - b[1]) * kc) ** 2;
    const C = [pts[Math.floor(rng() * pts.length)].slice()];
    const near = pts.map(() => Infinity);
    while (C.length < k) {
      let sum = 0;
      for (let i = 0; i < pts.length; i++) {
        near[i] = Math.min(near[i], d2(pts[i], C[C.length - 1]));
        sum += near[i];
      }
      let r = rng() * sum, j = 0;
      for (; j < pts.length - 1; j++) if ((r -= near[j]) <= 0) break;
      C.push(pts[j].slice());
    }
    for (let it = 0; it < iters; it++) {
      const acc = C.map(() => [0, 0, 0]);
      for (const p of pts) {
        let bi = 0, bd = Infinity;
        C.forEach((c, i) => { const d = d2(p, c); if (d < bd) { bd = d; bi = i; } });
        acc[bi][0] += p[0]; acc[bi][1] += p[1]; acc[bi][2]++;
      }
      acc.forEach((a, i) => { if (a[2]) C[i] = [a[0] / a[2], a[1] / a[2]]; });
    }
    return C;
  }

  /* Demand weights: w = residential land (km²) nearest to each node, j = job land
     (commercial, retail, industrial). Each gets a small floor; j stays 0 without job data. */
  function weighNodes(centers, housing, places, jobs = []) {
    const kc = Math.cos(meanLat(centers) * RAD);
    const nearest = (la, lo) => {
      let bi = 0, bd = Infinity;
      centers.forEach((c, i) => {
        const d = (c[0] - la) ** 2 + ((c[1] - lo) * kc) ** 2;
        if (d < bd) { bd = d; bi = i; }
      });
      return bi;
    };
    const nodes = centers.map((p) => ({ p, w: 0.05, j: jobs.length ? 0.05 : 0, name: '', bestName: Infinity }));
    for (const [la, lo, a] of housing) nodes[nearest(la, lo)].w += a;
    for (const [la, lo, a] of jobs) nodes[nearest(la, lo)].j += a;
    for (const pl of places) {
      const n = nodes[nearest(pl.lat, pl.lon)], d = hav([pl.lat, pl.lon], n.p);
      if (pl.name && d < n.bestName) { n.bestName = d; n.name = pl.name; }
    }
    return nodes.map(({ p, w, j, name }) => ({ p, w, j, name }));
  }

  /* ---------------- graphs ---------------- */
  function distMatrix(P) {
    const n = P.length, D = new Float64Array(n * n);
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) D[i * n + j] = D[j * n + i] = hav(P[i], P[j]);
    return D;
  }

  // Candidate edges = k-nearest-neighbours ∪ MST of the complete graph (guarantees connectivity).
  function candidateEdges(P, k = 5) {
    const n = P.length, D = distMatrix(P), map = new Map();
    const add = (a, b) => {
      if (a > b) [a, b] = [b, a];
      if (!map.has(a * n + b)) map.set(a * n + b, { a, b, len: D[a * n + b] });
    };
    for (let i = 0; i < n; i++) {
      const idx = [...Array(n).keys()].filter((j) => j !== i).sort((x, y) => D[i * n + x] - D[i * n + y]);
      idx.slice(0, k).forEach((j) => add(i, j));
    }
    const inT = new Uint8Array(n), best = new Float64Array(n).fill(Infinity), from = new Int32Array(n).fill(-1);
    best[0] = 0;
    for (let it = 0; it < n; it++) {
      let u = -1;
      for (let v = 0; v < n; v++) if (!inT[v] && (u < 0 || best[v] < best[u])) u = v;
      inT[u] = 1;
      if (from[u] >= 0) add(from[u], u);
      for (let v = 0; v < n; v++) if (!inT[v] && D[u * n + v] < best[v]) { best[v] = D[u * n + v]; from[v] = u; }
    }
    return [...map.values()];
  }

  function makeUF(n) {
    const p = [...Array(n).keys()];
    const find = (x) => { while (p[x] !== x) x = p[x] = p[p[x]]; return x; };
    return { find, union: (a, b) => { a = find(a); b = find(b); if (a === b) return false; p[a] = b; return true; } };
  }

  function kruskal(n, edges, key = 'cost') {
    const uf = makeUF(n);
    return edges.map((e, i) => i).sort((x, y) => edges[x][key] - edges[y][key])
      .filter((i) => uf.union(edges[i].a, edges[i].b));
  }

  // Tarjan low-link over edge subset S: bridge count and articulation-point count.
  function cutStats(n, edges, S) {
    const adj = Array.from({ length: n }, () => []);
    for (const i of S) { const e = edges[i]; adj[e.a].push([e.b, i]); adj[e.b].push([e.a, i]); }
    const tin = new Int32Array(n).fill(-1), low = new Int32Array(n), cut = new Uint8Array(n);
    let t = 0, bridges = 0;
    const dfs = (u, pe) => {
      tin[u] = low[u] = t++;
      let kids = 0;
      for (const [v, ei] of adj[u]) {
        if (ei === pe) continue;
        if (tin[v] >= 0) low[u] = Math.min(low[u], tin[v]);
        else {
          dfs(v, ei);
          kids++;
          low[u] = Math.min(low[u], low[v]);
          if (low[v] > tin[u]) bridges++;
          if (pe !== -1 && low[v] >= tin[u]) cut[u] = 1;
        }
      }
      if (pe === -1 && kids > 1) cut[u] = 1;
    };
    let active = 0;
    for (let u = 0; u < n; u++) {
      if (adj[u].length) active++;
      if (tin[u] < 0) dfs(u, -1);
    }
    return { bridges, cuts: cut.reduce((s, x) => s + x, 0), active };
  }
  const countBridges = (n, edges, S) => cutStats(n, edges, S).bridges;
  // FTn: share of single-locality outages (among served localities) that leave the rest connected.
  function articulationShare(n, edges, S) {
    const { cuts, active } = cutStats(n, edges, S);
    return active ? 1 - cuts / active : 0;
  }

  /* Tero metrics on edge subset S. TL uses cost (terrain-penalised length, matching
     the MST normaliser); MD is the mean shortest network distance in km over
     connected pairs; FT = share of single-link failures that do not disconnect.
     With a demand matrix W (and straight-line distances Eu) it also returns the
     demand-weighted MDw and route factor RF = Σ W·network/straight ÷ ΣW. */
  function evaluate(n, edges, S, W, Eu) {
    const D = new Float64Array(n * n).fill(Infinity);
    let TL = 0;
    for (let i = 0; i < n; i++) D[i * n + i] = 0;
    for (const i of S) {
      const e = edges[i];
      TL += e.cost;
      D[e.a * n + e.b] = D[e.b * n + e.a] = Math.min(D[e.a * n + e.b], e.len);
    }
    for (let k = 0; k < n; k++) {
      for (let i = 0; i < n; i++) {
        const dik = D[i * n + k];
        if (dik === Infinity) continue;
        for (let j = 0; j < n; j++) {
          const v = dik + D[k * n + j];
          if (v < D[i * n + j]) D[i * n + j] = v;
        }
      }
    }
    let sum = 0, cnt = 0, sw = 0, swd = 0, swr = 0;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const d = D[i * n + j];
        if (d === Infinity) continue;
        sum += d; cnt++;
        if (W) {
          const w = W[i * n + j];
          sw += w; swd += w * d;
          if (Eu && Eu[i * n + j] > 0) swr += w * d / Eu[i * n + j];
        }
      }
    }
    const cs = cutStats(n, edges, S);
    const m = {
      edges: S.length, TL, MD: cnt ? sum / cnt : NaN,
      FT: S.length ? 1 - cs.bridges / S.length : 0,
      FTn: cs.active ? 1 - cs.cuts / cs.active : 0,
      reach: cnt / (n * (n - 1) / 2),
    };
    if (W) { m.MDw = sw ? swd / sw : NaN; m.RF = sw && Eu ? swr / sw : NaN; }
    return m;
  }

  function normalize(m, mst) {
    const TLr = m.TL / mst.TL;
    return { edges: m.edges, TLr, MDr: m.MD / mst.MD, FT: m.FT, alpha: TLr ? m.FT / TLr : 0, reach: m.reach, RF: m.RF, FTn: m.FTn };
  }

  /* ---------------- model ---------------- */
  function buildModel(c, opt = {}) {
    const o = { k: 40, lambda: 4, seed: 7, ...opt };
    const pts = c.places.map((p) => [p.lat, p.lon]);
    if (pts.length < 6) throw new Error('Too few locality points in the data to build a network.');
    const nodes = weighNodes(kmeans(pts, Math.min(o.k, pts.length), mulberry32(o.seed)), c.housing || [], c.places, c.jobs || []);
    const P = nodes.map((nd) => nd.p), lat0 = meanLat(P), kx = Math.cos(lat0 * RAD);
    const edges = candidateEdges(P, 5);

    // Water ~ Tero's illumination. Ponds under MIN_WATER_KM2 are ignored.
    const bars = (c.barriers || []).filter((b) => !b.closed || polyArea(b.g, lat0) >= MIN_WATER_KM2);
    const kind = (b) => b.kind || (b.closed ? 'water' : 'river');
    const grid = (f) => new SegGrid(bars.filter(f).map((b) => b.g), lat0);
    const W = {
      lake: grid((b) => kind(b) === 'water' && b.closed),
      sea: grid((b) => kind(b) === 'coast'),
      river: grid((b) => kind(b) === 'river' || (kind(b) === 'water' && !b.closed)),
      bridges: [],
    };
    // Existing bridges that span water: where their segments cross a barrier.
    const all = new SegGrid(bars.map((b) => b.g), lat0);
    for (const f of (c.rail || []).concat(c.roads || [])) {
      if (!f.bridge) continue;
      for (let i = 1; i < f.g.length; i++) {
        if (all.crossings(f.g[i - 1], f.g[i])) {
          const a = proj(f.g[i - 1], kx), b = proj(f.g[i], kx);
          W.bridges.push([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
        }
      }
    }
    for (const e of edges) {
      const w = waterOnEdge(P[e.a], P[e.b], W);
      e.wetKm = w.lakeKm + w.seaKm;
      e.rivers = w.rivers;
      e.water = e.wetKm > 0 || e.rivers > 0;
      e.cost = e.len + o.lambda * (e.wetKm + RIVER_KM * e.rivers);
    }

    // A link is served when rail runs along it and both localities have a station nearby.
    // With no station data for a row, fall back to the line-only test.
    const stations = c.stations || [];
    const served = (lines, st) => {
      const g = new SegGrid(lines.map((f) => f.g), lat0);
      const near = st.length ? P.map((p) => st.some((s) => hav(p, s) <= STATION_KM)) : null;
      return edges.map((e, i) => i).filter((i) => (!near || (near[edges[i].a] && near[edges[i].b]))
        && servedFraction(P[edges[i].a], P[edges[i].b], g) >= SERVED_FRAC);
    };
    const nowSt = stations.filter((s) => !s[2]), hasFut = stations.some((s) => s[2]);
    return {
      nodes, edges, bridges: W.bridges.length,
      current: served(c.rail || [], nowSt),
      future: served((c.rail || []).concat(c.railFuture || []), hasFut ? stations : []),
      stationTest: { current: nowSt.length > 0, future: hasFut },
    };
  }

  /* ---------------- ACO: demand-sampled MAX-MIN Ant System for network design ----------------
     Each iteration, m ants walk between origin-destination pairs drawn from a gravity
     model; the union of their paths (repaired to span all nodes) is the candidate
     network, scored J = TL/TL_mst + kappa·MDw/MDw_mst − phi·FT, where MDw weights each
     pair's network distance by its demand. Demand mixes homes↔homes and homes→jobs trips
     (share mu). Pheromone deposit is scaled by a Tero-style sigmoid of edge usage. */
  class NetworkACO {
    constructor(nodes, edges, opt = {}) {
      const n = nodes.length;
      // alpha=2 and ~n/3 ants per iteration were tuned on a grid city: with n ants the
      // union of paths stays ~2x the MST even at kappa=0, so the trade-off never shows.
      this.o = { alpha: 2, beta: 2, rho: 0.1, ants: Math.max(8, Math.round(n / 3)), gamma: 1.8, kappa: 2, phi: 1, grav: 1.5, mu: 0, seed: 1, ...opt };
      this.n = n; this.edges = edges; this.rng = mulberry32(this.o.seed);
      this.D = distMatrix(nodes.map((x) => x.p));
      this.adj = Array.from({ length: n }, () => []);
      edges.forEach((e, i) => { this.adj[e.a].push([e.b, i]); this.adj[e.b].push([e.a, i]); });
      this.byCost = edges.map((e, i) => i).sort((x, y) => edges[x].cost - edges[y].cost);
      // Pair demand T_ab = ((1−mu)·h_a·h_b + mu·(h_a·q_b + h_b·q_a)/2) / max(d,1)^grav.
      const sw = nodes.reduce((s, x) => s + x.w, 0), sj = nodes.reduce((s, x) => s + (x.j || 0), 0);
      const h = nodes.map((x) => x.w / sw), q = sj ? nodes.map((x) => (x.j || 0) / sj) : h, mu = this.o.mu;
      this.W = new Float64Array(n * n);
      this.pairs = []; this.cum = [];
      let s = 0;
      for (let a = 0; a < n; a++) {
        for (let b = a + 1; b < n; b++) {
          const t = ((1 - mu) * h[a] * h[b] + mu * (h[a] * q[b] + h[b] * q[a]) / 2) / Math.max(this.D[a * n + b], 1) ** this.o.grav;
          this.W[a * n + b] = this.W[b * n + a] = t;
          s += t;
          this.pairs.push([a, b]); this.cum.push(s);
        }
      }
      this.mstIdx = kruskal(n, edges);
      this.mst = this.evaluate(this.mstIdx);
      this.tau = new Float64Array(edges.length).fill(1);
      this.iter = 0; this.stall = 0; this.bestJ = Infinity; this.best = null; this.history = [];
    }
    evaluate(S) { return evaluate(this.n, this.edges, S, this.W, this.D); }
    sampleOD() {
      const r = this.rng() * this.cum[this.cum.length - 1];
      let lo = 0, hi = this.cum.length - 1;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (this.cum[mid] < r) lo = mid + 1; else hi = mid; }
      const p = this.pairs[lo];
      return this.rng() < 0.5 ? p : [p[1], p[0]];
    }
    walk(s, d) {
      const { alpha, beta } = this.o, n = this.n, seen = new Uint8Array(n), path = [];
      let u = s;
      seen[u] = 1;
      for (let step = 0; step < 2 * n; step++) {
        if (u === d) return path;
        const opts = [], w = [];
        let tot = 0;
        for (const [v, ei] of this.adj[u]) {
          if (seen[v]) continue;
          const x = this.tau[ei] ** alpha * (1 / (this.edges[ei].cost + this.D[v * n + d])) ** beta;
          opts.push([v, ei]); w.push(x); tot += x;
        }
        if (!opts.length) return null;
        let r = this.rng() * tot, j = 0;
        for (; j < opts.length - 1; j++) if ((r -= w[j]) <= 0) break;
        u = opts[j][0]; seen[u] = 1; path.push(opts[j][1]);
      }
      return u === d ? path : null;
    }
    repair(S) {
      const uf = makeUF(this.n);
      let comps = this.n;
      for (const i of S) if (uf.union(this.edges[i].a, this.edges[i].b)) comps--;
      const out = S.slice();
      for (const i of this.byCost) {
        if (comps === 1) break;
        if (uf.union(this.edges[i].a, this.edges[i].b)) { out.push(i); comps--; }
      }
      return out;
    }
    score(S) {
      const m = this.evaluate(S);
      m.J = m.TL / this.mst.TL + this.o.kappa * (m.MDw / this.mst.MDw) - this.o.phi * m.FT;
      return m;
    }
    step() {
      const o = this.o, m = o.ants, used = new Map();
      for (let k = 0; k < m; k++) {
        const [s, d] = this.sampleOD();
        const path = this.walk(s, d);
        if (path) for (const e of path) used.set(e, (used.get(e) || 0) + 1);
      }
      const S = this.repair([...used.keys()]), sc = this.score(S);
      this.iter++;
      if (sc.J < this.bestJ) {
        this.bestJ = sc.J; this.best = S; this.bestUsed = used; this.bestM = sc; this.stall = 0;
      } else this.stall++;
      const jp = (J) => J + o.phi + 0.01; // keep the deposit denominator positive
      const tmax = 1 / (o.rho * jp(this.bestJ)), tmin = tmax / (2 * this.n);
      if (this.iter === 1) this.tau.fill(tmax);
      for (let i = 0; i < this.tau.length; i++) this.tau[i] *= 1 - o.rho;
      const useBest = this.iter % 10 === 0;
      const DS = useBest ? this.best : S, U = useBest ? this.bestUsed : used;
      const dep = 1 / jp(useBest ? this.bestJ : sc.J);
      for (const e of DS) {
        const u = ((U.get(e) || 0) / m) ** o.gamma;
        this.tau[e] += dep * (0.5 + 0.5 * u / (1 + u));
      }
      for (let i = 0; i < this.tau.length; i++) this.tau[i] = Math.min(tmax, Math.max(tmin, this.tau[i]));
      if (this.stall > 50) { this.tau.fill(tmax); this.stall = 0; }
      this.history.push(this.bestJ);
      return sc;
    }
    run(T) { while (this.iter < T) this.step(); return this; }
  }

  /* ---------------- compact snapshot ---------------- */
  // Douglas–Peucker in km space; keeps the endpoints (so closed rings stay closed).
  function simplify(g, tolKm) {
    if (g.length < 3) return g;
    const k = Math.cos(g[0][0] * RAD), p = g.map((x) => proj(x, k)), keep = new Uint8Array(g.length);
    keep[0] = keep[g.length - 1] = 1;
    const stack = [[0, g.length - 1]];
    while (stack.length) {
      const [i, j] = stack.pop();
      let bi = -1, bd = tolKm;
      for (let m = i + 1; m < j; m++) {
        const d = segDist(p[m], p[i], p[j]);
        if (d > bd) { bd = d; bi = m; }
      }
      if (bi >= 0) { keep[bi] = 1; stack.push([i, bi], [bi, j]); }
    }
    return g.filter((x, i) => keep[i]);
  }
  /* The classify() output, lines simplified to 10 m and coordinates rounded to ~1 m.
     This is the snapshot format the page loads (data/<city>.min.json). */
  function compact(c, osmBase = '') {
    const r = (x, d = 1e5) => Math.round(x * d) / d;
    const pt = (q) => [r(q[0]), r(q[1])];
    const line = (f, keepName = true) => {
      const o = { g: simplify(f.g, 0.01).map(pt) };
      if (keepName && f.name) o.name = f.name;
      if (f.status) o.status = f.status;
      if (f.bridge) o.bridge = 1;
      return o;
    };
    return {
      v: 1, osm_base: osmBase,
      rail: c.rail.map((f) => line(f)), railFuture: c.railFuture.map((f) => line(f)),
      roads: c.roads.map((f) => line(f, false)), roadsFuture: c.roadsFuture.map((f) => line(f)),
      housing: c.housing.map(([la, lo, a]) => [r(la), r(lo), r(a)]),
      jobs: (c.jobs || []).map(([la, lo, a]) => [r(la), r(lo), r(a)]),
      barriers: c.barriers.map((b) => ({ g: simplify(b.g, 0.01).map(pt), closed: b.closed, kind: b.kind })),
      places: c.places.map((p) => ({ lat: r(p.lat), lon: r(p.lon), name: p.name })),
      stations: (c.stations || []).map(([la, lo, f]) => [r(la), r(lo), f]),
    };
  }

  const API = {
    CITIES, TOKYO, SERVED_KM, SERVED_FRAC, STATION_KM, RIVER_KM, R_BRIDGE, overpassQuery, classify, hav, polyArea, SegGrid,
    servedFraction, waterOnEdge, mulberry32, kmeans, weighNodes, candidateEdges, kruskal, countBridges, articulationShare,
    evaluate, normalize, buildModel, NetworkACO, simplify, compact,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  else root.CityACO = API;
})(typeof self !== 'undefined' ? self : this);
