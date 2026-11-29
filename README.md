# Ant Colony City Networks

> Mumbai, Bengaluru and Delhi on one map: the rail network today, the projected future network, and a network designed by Ant Colony Optimization. All three are scored with the metrics from Tero et al. (2010), the slime-mould study of the Tokyo rail network.

[![Live Demo](https://img.shields.io/badge/Live_Demo-Visit-brightgreen)](https://akshayaa-403.github.io/ant-map/)
![License](https://img.shields.io/badge/License-MIT-blue)

**[▶ Try it live](https://akshayaa-403.github.io/ant-map/)**

---

## The three maps

All three layers can be shown at once. The layer control on the map turns each one on or off.

| Layer | What it shows | Source |
|---|---|---|
| **Current map** | Rail, metro and monorail in service, plus motorway, trunk and primary roads | OpenStreetMap snapshot (`data/<city>.min.json`); live refresh from Overpass on demand |
| **Projected future** | Rail and major roads tagged `construction` (solid) or `proposed` (dashed) | OpenStreetMap snapshot; live refresh on demand |
| **ACO-optimised** | A network between localities designed by a MAX-MIN Ant System | Computed in your browser |
| Housing | Residential land, drawn as equal-area circles; built only when you turn the layer on | OpenStreetMap |
| Live traffic | Real-time traffic flow, only if you paste a TomTom key | TomTom traffic tiles; the key stays in your browser |
| India-view base map | With a TomTom key, the base map shows India's boundaries as the Government of India depicts them, including PoK and Aksai Chin. Without a key it falls back to OpenStreetMap, which marks them as disputed | TomTom raster tiles with `view=IN` |

## The paper, and what is borrowed from it

[Tero et al. 2010, *Rules for biologically inspired adaptive network design*, Science 327:439](https://doi.org/10.1126/science.1177894) placed oat flakes like the 36 cities around Tokyo. They let the slime mould *Physarum polycephalum* connect them, using light to keep it off mountains, sea and lakes. The resulting network matched the real rail system on cost, efficiency and fault tolerance.

The paper used a slime mould, not ants. This project borrows three things from it:

- **Metrics.** Every network is scored the same way, on the same set of localities:
  - **TL/MST**: total length divided by the length of the minimum spanning tree (cost).
  - **MD/MST**: mean network distance between localities, divided by the MST's (lower is more efficient).
  - **FT**: the share of single-link failures that leave the network connected (fault tolerance).
  - **α = FT ÷ TL/MST**: benefit per unit of cost.
  - **RF**: route factor, network distance ÷ straight-line distance, weighted by trip demand (not in Tero; Tokyo shows –).
  - **FTn**: the share of single-locality outages that leave the rest connected (not in Tero; Tokyo shows –).
  - Tokyo's published values are shown alongside for comparison (rail: TL/MST ≈ 1.8, MD/MST ≈ 0.85).
- **Terrain.** A link costs its length plus λ km for every km over lakes or sea, plus λ·0.3 km per river crossing. Crossings within 0.5 km of an existing road or rail bridge are free. Like Tero's light, this charges the area crossed, not the whole link. Sea is found from OSM coastlines, which keep land on their left.
- **Flow reinforcement.** The pheromone deposit is scaled by a sigmoid of how much each link is used, like the paper's `f(Q) = Q^γ/(1+Q^γ)`.

## How the colony designs a network

1. **Localities.** OSM suburb and neighbourhood points are clustered into 20–60 localities with k-means. Each locality is weighted by the residential land nearest to it, and by the job land (commercial, retail, industrial) nearest to it.
2. **Candidate links.** Each locality is linked to its 5 nearest neighbours. The minimum spanning tree is added so the graph is always connected.
3. **Ant walks.** Each iteration, ants travel between origin–destination pairs drawn from a gravity model, `((1−μ)·h_o·h_d + μ·(h_o·j_d + h_d·j_o)/2) / d^1.5`, which mixes homes↔homes trips with homes→jobs trips (commute share μ, default 0). They choose links by pheromone and by distance to the destination.
4. **Network and score.** The union of the ant paths, repaired to span every locality, is the candidate network. It is scored as `J = TL/MST + κ·MDw/MST − φ·FT`, where MDw weights each pair's network distance by its trip demand. The table's MD/MST stays unweighted so the Tokyo comparison is like for like.
5. **Pheromone update.** MAX-MIN Ant System rules (Stützle & Hoos 2000):
   - the pheromone bounds follow the best score found so far;
   - every 10th iteration, the best-so-far network deposits;
   - pheromone resets when the search stalls.

κ plays the role of Tero's flow strength `I₀`. With κ = φ = 0 the colony converges to the MST. Raising κ buys loops and shorter trips at extra cost. Each run uses several random seeds, and the scores are reported as mean ± sd.

**Current** and **Future** are scored on the same localities. A link counts as served when existing rail (or existing plus planned rail) runs within 0.75 km along at least 80% of its length, and both localities have a station within 2 km. Where OSM has no station data for a row, the row falls back to the line-only test and says so.

## Limitations

- **"Real time"** means an OpenStreetMap snapshot, with its date shown on the page, which you can refresh live from Overpass. TomTom traffic is added if you paste a key. There is no keyless road-speed source.
- **"Future"** is only as current as OSM mappers keep the `construction` and `proposed` tags. No official machine-readable feed of Indian infrastructure plans exists, and RERA housing registries have no API.
- **Population and jobs.** OSM localities carry no population or employment figures, so demand is weighted by residential and job land area. Both are proxies. With these proxies, μ = 0.6 did not shorten trips (RF) in any of the three cities, so the default is μ = 0.
- **Stations and coastlines.** Station tagging for planned lines varies by city. The sea test trusts OSM coastline direction.
- **Water bodies** mapped only as multipolygon relations are not fetched, so some large lakes cost nothing to cross.
- **MD for current and future rail** only covers the locality pairs that rail actually connects. The Reach column shows how many pairs that is.
- **Prior work.** No Physarum or ACO network-design study of these three cities exists. Adamatzky's 14-region motorway series does not include India.

## Running locally

No build step. Leaflet loads from a CDN.

```bash
git clone https://github.com/akshayaa-403/ant-map.git
cd ant-map
python -m http.server 8000   # then open http://localhost:8000
```

The page loads a compact, pre-classified snapshot (`data/<city>.min.json`, under 1 MB) and only calls Overpass when you click **Refresh from OpenStreetMap**, or when a city has no snapshot. Overpass is a shared free service and is often overloaded, so typical visits send it no requests at all. To rebuild snapshots (Node 18+):

```bash
npm run snapshot                                     # all three cities
node tools/snapshot.js delhi                         # one city
node tools/snapshot.js --from raw.json bengaluru     # convert a saved Overpass response
OVERPASS_URL=https://overpass.kumi.systems/api/interpreter npm run snapshot   # use a mirror
```

The page uses the newer of:
1. a live refresh stored in your browser;
2. the committed snapshot.

Only if neither exists does it query Overpass: 60 s per request, one retry, then a mirror.

## Tests

```bash
npm test             # or: node test/run.js — no dependencies needed
```

`test/engine.test.js` loads `engine.js`, the exact file the page runs. It covers:
- geometry: haversine, water crossings, rail coverage, lake/sea/river water cost and bridge credit;
- the compact snapshot format and line simplification;
- OSM tag classification;
- the Tero metrics on graphs with known answers, plus demand-weighted MD, route factor and locality-outage tolerance (FTn);
- station-aware served links, with the line-only fallback;
- the ACO: it connects every pair, beats the MST on its objective, is deterministic for a seed, samples homes→jobs trips as μ rises, converges to the MST at κ = φ = 0, and gains fault tolerance as κ rises.

CI (`.github/workflows/test.yml`) runs these on pushes and pull requests to `main`, and on manual runs, plus a step that fails the build if merge-conflict markers reach a tracked `.md`, `.html`, `.js`, `.json` or `.yml` file.

## References

- Tero A, et al. (2010). Rules for biologically inspired adaptive network design. *Science* 327:439–442. [doi:10.1126/science.1177894](https://doi.org/10.1126/science.1177894)
- Stützle T, Hoos HH (2000). MAX–MIN Ant System. *Future Generation Computer Systems* 16:889–914. [doi:10.1016/S0167-739X(00)00043-1](https://doi.org/10.1016/S0167-739X(00)00043-1)
- Adamatzky A, Jones J (2010). Road planning with slime mould. *IJBC* 20:3065–3084. [doi:10.1142/S0218127410027568](https://doi.org/10.1142/S0218127410027568)
- Adamatzky A, et al. (2013). Are motorways rational from slime mould's point of view? *IJPEDS* 28:230–248. [doi:10.1080/17445760.2012.685884](https://doi.org/10.1080/17445760.2012.685884)
- Zhang X, et al. (2015). A biologically inspired network design model. *Scientific Reports* 5:10794. [doi:10.1038/srep10794](https://doi.org/10.1038/srep10794)

Map data © OpenStreetMap contributors (ODbL).

## License

[MIT](LICENSE)
