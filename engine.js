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

  // Tokyo reference values from Tero et al. 2010 (Science 327:439), Fig. 3.
  const TOKYO = [
    { label: 'Tokyo rail (Tero 2010)', TLr: 1.8, MDr: 0.85, FT: 0.96 },
    { label: 'Physarum, illuminated (Tero 2010)', TLr: 1.75, MDr: 0.85, FT: 0.86 },
  ];

  /* One Overpass request per city; elements are classified client-side by tags. */
  function overpassQuery(bbox) {
    return `[out:json][timeout:180][bbox:${bbox.join(',')}];
(
  way["railway"~"^(rail|subway|light_rail|monorail|construction|proposed)$"];
  way["highway"~"^(motorway|trunk|primary|construction|proposed)$"];
  way["landuse"="residential"];
  way["natural"~"^(coastline|water)$"];
  way["waterway"="river"];
  node["place"~"^(suburb|neighbourhood|quarter)$"];
);
out tags geom;`;
  }

  const RAIL = /^(rail|subway|light_rail|monorail)$/;
  const ROAD = /^(motorway|trunk|primary)$/;
  const MAJOR = /^(motorway|trunk|primary|secondary)(_link)?$/;

  function classify(elements) {
    const out = { rail: [], railFuture: [], roads: [], roadsFuture: [], housing: [], barriers: [], places: [] };
    for (const e of elements || []) {
      const t = e.tags || {};
      if (e.type === 'node') {
        if (t.place) out.places.push({ lat: e.lat, lon: e.lon, name: t.name || '' });
        continue;
      }
      if (e.type !== 'way' || !e.geometry || e.geometry.length < 2) continue;
      const g = e.geometry.map((p) => [p.lat, p.lon]);
      const closed = g.length > 3 && g[0][0] === g[g.length - 1][0] && g[0][1] === g[g.length - 1][1];
      const f = { g, name: t.name || t.ref || '', status: '' };
      const r = t.railway, h = t.highway;
      if (r && RAIL.test(r) && !t.service) out.rail.push(f);
      else if (r === 'construction' || r === 'proposed') {
        if (!t[r] || RAIL.test(t[r])) out.railFuture.push({ ...f, status: r });
      } else if (h && ROAD.test(h)) out.roads.push(f);
      else if (h === 'construction' || h === 'proposed') {
        if (!t[h] || MAJOR.test(t[h])) out.roadsFuture.push({ ...f, status: h });
      } else if (t.landuse === 'residential' && closed) out.housing.push(f);
      else if (t.natural === 'coastline' || t.natural === 'water' || t.waterway === 'river') {
        out.barriers.push({ g, closed });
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

  /* Uniform-grid index of line segments (km space). */
  class SegGrid {
    constructor(lines, lat0, cell = 1) {
      this.k = Math.cos(lat0 * RAD);
      this.cell = cell;
      this.m = new Map();
      for (const l of lines) {
        for (let i = 1; i < l.length; i++) this.add(proj(l[i - 1], this.k), proj(l[i], this.k));
      }
    }
    add(a, b) {
      const seg = [a, b];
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
    minDist(ll, r) {
      const p = proj(ll, this.k);
      let best = Infinity;
      this.cells(p[0] - r, p[1] - r, p[0] + r, p[1] + r, (key) => {
        for (const s of this.m.get(key) || []) best = Math.min(best, segDist(p, s[0], s[1]));
      });
      return best;
    }
    crossings(llA, llB) {
      const a = proj(llA, this.k), b = proj(llB, this.k), seen = new Set();
      let n = 0;
      this.cells(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1]), (key) => {
        for (const s of this.m.get(key) || []) {
          if (seen.has(s)) continue;
          seen.add(s);
          if (segCross(a, b, s[0], s[1])) n++;
        }
      });
      return n;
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

  // Demand weight = residential land (km²) nearest to each node, plus a small floor.
  function weighNodes(centers, housing, places) {
    const lat0 = meanLat(centers), kc = Math.cos(lat0 * RAD);
    const nearest = (ll) => {
      let bi = 0, bd = Infinity;
      centers.forEach((c, i) => {
        const d = (c[0] - ll[0]) ** 2 + ((c[1] - ll[1]) * kc) ** 2;
        if (d < bd) { bd = d; bi = i; }
      });
      return bi;
    };
    const nodes = centers.map((p) => ({ p, w: 0.05, name: '', bestName: Infinity }));
    for (const h of housing) {
      const c = [h.g.reduce((s, q) => s + q[0], 0) / h.g.length, h.g.reduce((s, q) => s + q[1], 0) / h.g.length];
      nodes[nearest(c)].w += polyArea(h.g, lat0);
    }
    for (const pl of places) {
      const ll = [pl.lat, pl.lon], n = nodes[nearest(ll)], d = hav(ll, n.p);
      if (pl.name && d < n.bestName) { n.bestName = d; n.name = pl.name; }
    }
    return nodes.map(({ p, w, name }) => ({ p, w, name }));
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

  function countBridges(n, edges, S) {
    const adj = Array.from({ length: n }, () => []);
    for (const i of S) { const e = edges[i]; adj[e.a].push([e.b, i]); adj[e.b].push([e.a, i]); }
    const tin = new Int32Array(n).fill(-1), low = new Int32Array(n);
    let t = 0, br = 0;
    const dfs = (u, pe) => {
      tin[u] = low[u] = t++;
      for (const [v, ei] of adj[u]) {
        if (ei === pe) continue;
        if (tin[v] >= 0) low[u] = Math.min(low[u], tin[v]);
        else {
          dfs(v, ei);
          low[u] = Math.min(low[u], low[v]);
          if (low[v] > tin[u]) br++;
        }
      }
    };
    for (let u = 0; u < n; u++) if (tin[u] < 0) dfs(u, -1);
    return br;
  }

  /* Tero metrics on edge subset S. TL uses cost (terrain-penalised length, matching
     the MST normaliser); MD is the mean shortest network distance in km over
     connected pairs; FT = share of single-link failures that do not disconnect. */
  function evaluate(n, edges, S) {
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
    let sum = 0, cnt = 0;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (D[i * n + j] < Infinity) { sum += D[i * n + j]; cnt++; }
    return {
      edges: S.length, TL, MD: cnt ? sum / cnt : NaN,
      FT: S.length ? 1 - countBridges(n, edges, S) / S.length : 0,
      reach: cnt / (n * (n - 1) / 2),
    };
  }

  function normalize(m, mst) {
    const TLr = m.TL / mst.TL;
    return { edges: m.edges, TLr, MDr: m.MD / mst.MD, FT: m.FT, alpha: TLr ? m.FT / TLr : 0, reach: m.reach };
  }

  /* ---------------- model ---------------- */
  function buildModel(c, opt = {}) {
    const o = { k: 40, lambda: 4, seed: 7, ...opt };
    const pts = c.places.map((p) => [p.lat, p.lon]);
    if (pts.length < 6) throw new Error('Too few locality points in the data to build a network.');
    const nodes = weighNodes(kmeans(pts, Math.min(o.k, pts.length), mulberry32(o.seed)), c.housing, c.places);
    const P = nodes.map((nd) => nd.p), lat0 = meanLat(P);
    const edges = candidateEdges(P, 5);
    // Water ~ Tero's illumination. Ponds under 0.1 km² are ignored.
    // ponytail: existing bridges are not exempted; add a bridge layer if penalties look wrong.
    const water = new SegGrid(c.barriers.filter((b) => !b.closed || polyArea(b.g, lat0) >= 0.1).map((b) => b.g), lat0);
    for (const e of edges) {
      e.water = water.crossings(P[e.a], P[e.b]) > 0;
      e.cost = e.len * (1 + o.lambda * (e.water ? 1 : 0));
    }
    const served = (lines) => {
      const g = new SegGrid(lines.map((f) => f.g), lat0);
      return edges.map((e, i) => i).filter((i) => servedFraction(P[edges[i].a], P[edges[i].b], g) >= SERVED_FRAC);
    };
    return { nodes, edges, current: served(c.rail), future: served(c.rail.concat(c.railFuture)) };
  }

  /* ---------------- ACO: demand-sampled MAX-MIN Ant System for network design ----------------
     Each iteration, m ants walk between origin-destination pairs drawn from a gravity
     model; the union of their paths (repaired to span all nodes) is the candidate
     network, scored J = TL/TL_mst + kappa·MD/MD_mst − phi·FT. Pheromone deposit is
     scaled by a Tero-style sigmoid of edge usage. */
  class NetworkACO {
    constructor(nodes, edges, opt = {}) {
      const n = nodes.length;
      // alpha=2 and ~n/3 ants per iteration were tuned on a grid city: with n ants the
      // union of paths stays ~2x the MST even at kappa=0, so the trade-off never shows.
      this.o = { alpha: 2, beta: 2, rho: 0.1, ants: Math.max(8, Math.round(n / 3)), gamma: 1.8, kappa: 2, phi: 1, grav: 1.5, seed: 1, ...opt };
      this.n = n; this.edges = edges; this.rng = mulberry32(this.o.seed);
      this.D = distMatrix(nodes.map((x) => x.p));
      this.adj = Array.from({ length: n }, () => []);
      edges.forEach((e, i) => { this.adj[e.a].push([e.b, i]); this.adj[e.b].push([e.a, i]); });
      this.byCost = edges.map((e, i) => i).sort((x, y) => edges[x].cost - edges[y].cost);
      this.mstIdx = kruskal(n, edges);
      this.mst = evaluate(n, edges, this.mstIdx);
      this.pairs = []; this.cum = [];
      let s = 0;
      for (let a = 0; a < n; a++) {
        for (let b = a + 1; b < n; b++) {
          s += nodes[a].w * nodes[b].w / Math.max(this.D[a * n + b], 1) ** this.o.grav;
          this.pairs.push([a, b]); this.cum.push(s);
        }
      }
      this.tau = new Float64Array(edges.length).fill(1);
      this.iter = 0; this.stall = 0; this.bestJ = Infinity; this.best = null; this.history = [];
    }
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
      const m = evaluate(this.n, this.edges, S);
      m.J = m.TL / this.mst.TL + this.o.kappa * (m.MD / this.mst.MD) - this.o.phi * m.FT;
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

  const API = {
    CITIES, TOKYO, SERVED_KM, SERVED_FRAC, overpassQuery, classify, hav, polyArea, SegGrid, servedFraction,
    mulberry32, kmeans, weighNodes, candidateEdges, kruskal, countBridges, evaluate, normalize, buildModel, NetworkACO,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  else root.CityACO = API;
})(typeof self !== 'undefined' ? self : this);
