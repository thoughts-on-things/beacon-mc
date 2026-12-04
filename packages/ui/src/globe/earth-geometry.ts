import { feature, mesh } from "topojson-client";
import worldTopologyJson from "world-atlas/countries-110m.json";

/**
 * Earth geometry for the LiveEarth globe: pure, React-free.
 *
 * Continents are rasterized by point-in-polygon from hand-traced lat/lon
 * coastlines at 120×60 (3° per cell). Inland seas (Med, Black, Caspian, Red,
 * Gulf) subtract from land so they read as seas.
 *
 * Country borders and coastlines come from Natural Earth via world-atlas
 * TopoJSON. Everything here is computed once at module load and consumed by
 * both the canvas globe and the flat SVG map, so the two variants share one
 * source of truth.
 */

export const EARTH_W = 120;
export const EARTH_H = 60;

/** A land cell on the rasterized earth grid. `cls` is its edge weight (1–3). */
export interface LandCell {
  lat: number;
  lon: number;
  cls: number;
}

export interface CountryLandCell extends LandCell {
  countryId: string;
}

export interface GeoLinePoint {
  lat: number;
  lon: number;
}

/* Continent polygons: clockwise coastline traces, flat [lat, lon, …] pairs. */
const CONTINENTS: number[][] = [
  // North America (Alaska around to Florida + Central America)
  [71,-156, 70,-141, 60,-141, 55,-131, 49,-124, 40,-124, 32,-117, 26,-114, 21,-106, 16,-99, 13,-91, 11,-85, 9,-79, 9,-77, 11,-74, 12,-72, 18,-65, 25,-80, 30,-81, 38,-75, 43,-69, 50,-58, 55,-60, 60,-65, 63,-77, 56,-78, 56,-82, 51,-80, 53,-77, 60,-79, 60,-94, 62,-94, 66,-83, 69,-90, 73,-83, 74,-94, 73,-110, 70,-130, 70,-150, 71,-156],
  // Greenland
  [83,-32, 80,-12, 73,-22, 65,-37, 60,-44, 64,-52, 75,-55, 81,-48, 83,-32],
  // Iceland
  [66,-22, 66,-14, 64,-13, 63,-19, 65,-24, 66,-22],
  // South America
  [12,-71, 11,-62, 5,-52, -1,-49, -8,-35, -22,-40, -28,-49, -34,-54, -41,-63, -47,-67, -52,-69, -55,-69, -52,-74, -42,-74, -32,-71, -22,-70, -18,-71, -12,-77, -5,-81, 2,-79, 8,-78, 12,-71],
  // Africa
  [36,-6, 36,10, 33,11, 32,15, 31,25, 31,32, 27,33, 23,36, 17,39, 12,43, 12,51, 5,47, -1,42, -8,40, -17,40, -25,34, -34,26, -34,21, -29,16, -23,14, -10,13, -1,9, 6,2, 5,-5, 8,-13, 13,-17, 19,-17, 27,-13, 32,-9, 36,-6],
  // Madagascar
  [-12,49, -16,50, -22,47, -25,45, -25,43, -20,44, -15,46, -12,49],
  // Eurasia (huge, from Iberia clockwise around the Arctic to Indochina)
  [36,-9, 43,-9, 48,-2, 51,2, 53,4, 55,8, 58,8, 58,11, 64,11, 68,15, 70,23, 73,50, 75,75, 76,100, 75,114, 74,135, 72,156, 68,170, 66,179, 60,179, 56,164, 54,158, 51,142, 45,140, 41,130, 37,127, 32,121, 24,117, 21,110, 13,109, 9,105, 4,103, 1,103, 8,99, 12,98, 16,94, 22,92, 22,89, 18,84, 14,80, 8,77, 14,73, 21,69, 25,61, 25,57, 19,57, 15,53, 13,49, 13,44, 17,41, 22,39, 25,37, 29,33, 31,33, 35,36, 37,28, 38,26, 40,18, 38,15, 40,8, 42,3, 39,-1, 37,-1, 36,-5, 37,-7, 36,-9],
  // British Isles
  [59,-3, 58,1, 53,2, 50,-1, 50,-5, 53,-5, 55,-7, 58,-7, 59,-3],
  // Japan
  [45,141, 42,145, 38,141, 33,131, 34,130, 36,134, 41,140, 45,141],
  // Sumatra / Java / Borneo / Sulawesi / New Guinea / Philippines (chains)
  [5,95, 5,98, -2,103, -5,105, -3,101, 1,99, 5,95],
  [-6,106, -7,114, -8,114, -7,109, -6,106],
  [7,109, 5,117, 1,118, -3,114, -1,110, 4,108, 7,109],
  [1,120, 2,123, -3,124, -5,121, -2,119, 1,120],
  [-1,131, -2,141, -7,148, -10,144, -8,138, -3,132, -1,131],
  [18,121, 13,124, 9,126, 6,124, 8,121, 13,120, 18,121],
  // Australia + Tasmania
  [-11,142, -10,138, -14,127, -22,114, -32,116, -34,123, -35,138, -38,141, -38,148, -33,153, -25,153, -19,148, -14,144, -11,142],
  [-41,144, -41,148, -43,148, -43,145, -41,144],
  // New Zealand (north + south islands)
  [-34,173, -38,178, -41,176, -38,173, -34,173],
  [-41,172, -42,174, -46,170, -47,167, -42,170, -41,172],
  // Caribbean
  [23,-83, 21,-77, 22,-75, 23,-83],
  [20,-74, 18,-72, 18,-68, 20,-73, 20,-74],
];

/* Inland seas: subtract from land so they read as water. */
const SEAS: number[][] = [
  [36,-5, 38,0, 42,5, 43,10, 41,16, 40,19, 38,26, 36,32, 33,33, 31,30, 33,18, 35,7, 36,-3, 36,-5],
  [41,28, 45,32, 47,37, 43,41, 41,38, 41,28],
  [37,48, 47,49, 47,53, 37,53, 37,48],
  [28,33, 28,35, 13,42, 16,40, 22,37, 28,33],
  [30,48, 30,50, 25,56, 24,51, 30,48],
];

/** Even-odd ray cast against a flat [lat, lon, …] polygon. */
export function pointInPolygon(lat: number, lon: number, poly: number[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length / 2 - 1; i < poly.length / 2; j = i++) {
    const yi = poly[i * 2]!;
    const xi = poly[i * 2 + 1]!;
    const yj = poly[j * 2]!;
    const xj = poly[j * 2 + 1]!;
    if (
      yi > lat !== yj > lat &&
      lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi
    ) {
      inside = !inside;
    }
  }
  return inside;
}

function isCoarseLand(lat: number, lon: number): boolean {
  let isLand = false;
  for (const p of CONTINENTS) {
    if (pointInPolygon(lat, lon, p)) {
      isLand = true;
      break;
    }
  }
  if (!isLand) return false;
  for (const s of SEAS) {
    if (pointInPolygon(lat, lon, s)) return false;
  }
  return true;
}

const LAND_GRID: Uint8Array[] = (() => {
  const g = Array.from({ length: EARTH_H }, () => new Uint8Array(EARTH_W));
  for (let r = 0; r < EARTH_H; r++) {
    const row = g[r]!;
    const lat = 90 - ((r + 0.5) / EARTH_H) * 180;
    /* Trim the poles: every longitude cell converges to one screen point
       there and renders as a stacked brick. The polar caps still read via
       the ocean gradient. */
    if (lat > 80 || lat < -60) continue;
    for (let c = 0; c < EARTH_W; c++) {
      const lon = -180 + ((c + 0.5) / EARTH_W) * 360;
      row[c] = isCoarseLand(lat, lon) ? 1 : 0;
    }
  }
  return g;
})();

const CELL_CLASS: Uint8Array[] = (() => {
  const out = Array.from({ length: EARTH_H }, () => new Uint8Array(EARTH_W));
  for (let r = 0; r < EARTH_H; r++) {
    const row = LAND_GRID[r]!;
    const outRow = out[r]!;
    for (let c = 0; c < EARTH_W; c++) {
      if (!row[c]) continue;
      let w = 0;
      for (const [dr, dc] of [
        [-1, 0],
        [1, 0],
        [0, -1],
        [0, 1],
      ] as const) {
        const nr = r + dr;
        const nc = (c + dc + EARTH_W) % EARTH_W;
        if (nr < 0 || nr >= EARTH_H) {
          w++;
          continue;
        }
        if (!LAND_GRID[nr]![nc]) w++;
      }
      outRow[c] = w >= 3 ? 3 : w >= 1 ? 2 : 1;
    }
  }
  return out;
})();

/** Every land cell, as lat/lon centres with an edge-weight class. */
export const LAND_CELLS: LandCell[] = (() => {
  const arr: LandCell[] = [];
  for (let r = 0; r < EARTH_H; r++) {
    const row = LAND_GRID[r]!;
    const clsRow = CELL_CLASS[r]!;
    for (let c = 0; c < EARTH_W; c++) {
      if (!row[c]) continue;
      const lat = 90 - ((r + 0.5) / EARTH_H) * 180;
      const lon = -180 + ((c + 0.5) / EARTH_W) * 360;
      arr.push({ lat, lon, cls: clsRow[c]! });
    }
  }
  return arr;
})();

/** Equirectangular projection: lat/lon to pixel x/y inside a `w`×`h` box. */
export function lonLatToXY(
  lon: number,
  lat: number,
  w: number,
  h: number,
): [number, number] {
  return [((lon + 180) / 360) * w, ((90 - lat) / 180) * h];
}

/* ── Orthographic globe projection ──────────────────────────────────────────
 * Shared by the animated canvas globe (`live-earth`) and the static social
 * cards (`@thoughts-on-things/beacon-ui/og`), so both frame the earth identically. Higher
 * `GLOBE_PERSPECTIVE` = subtler foreshortening. */
export const GLOBE_PERSPECTIVE = 2.6;

export interface GlobeProjected {
  x: number;
  y: number;
  /** Depth along the view axis: >0 is the near (visible) hemisphere. */
  z: number;
  /** Perspective scale at this point, for sizing surface markers. */
  scale: number;
}

/**
 * Project a lat/lon onto the rendered sphere. `lonOff` yaws around the Y axis;
 * `pitch` tips the north pole toward the viewer when positive. A mild
 * perspective divide keeps the globe reading as a sphere, not a disc.
 */
export function projectGlobe(
  lat: number,
  lon: number,
  lonOff: number,
  pitch: number,
  cx: number,
  cy: number,
  r: number,
): GlobeProjected {
  const phi = (lat * Math.PI) / 180;
  const lambda = ((lon - lonOff) * Math.PI) / 180;
  const x = Math.cos(phi) * Math.sin(lambda);
  const y = -Math.sin(phi);
  const z = Math.cos(phi) * Math.cos(lambda);
  const p = (pitch * Math.PI) / 180;
  const cp = Math.cos(p);
  const sp = Math.sin(p);
  const y1 = y * cp + z * sp;
  const z1 = -y * sp + z * cp;
  const persp = GLOBE_PERSPECTIVE / (GLOBE_PERSPECTIVE + (1 - z1));
  return { x: cx + x * r * persp, y: cy + y1 * r * persp, z: z1, scale: persp };
}

/**
 * Project a set of geo polylines (coastlines, borders, graticule) into an SVG
 * path `d` string, culling segments on the far hemisphere (`z < minZ`) and
 * breaking the line where it would wrap across the disk. The mirror of
 * `live-earth`'s canvas `strokeGeoLines`, emitting `M…L…` instead of stroking.
 */
export function geoLinesToPath(
  lines: GeoLinePoint[][],
  lonOff: number,
  pitch: number,
  cx: number,
  cy: number,
  r: number,
  minZ: number,
): string {
  let d = "";
  for (const line of lines) {
    let started = false;
    let prevX = 0;
    let prevY = 0;
    for (const point of line) {
      const p = projectGlobe(point.lat, point.lon, lonOff, pitch, cx, cy, r);
      const jump = started && Math.hypot(p.x - prevX, p.y - prevY) > r * 0.34;
      if (p.z < minZ || jump) {
        started = false;
        prevX = p.x;
        prevY = p.y;
        continue;
      }
      d += `${started ? "L" : "M"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
      started = true;
      prevX = p.x;
      prevY = p.y;
    }
  }
  return d;
}

/**
 * The lat/long graticule as geo polylines: parallels every 30° (−60…60) and
 * meridians every 30° (−150…180), sampled at 4°. Pass through
 * {@link geoLinesToPath} to draw. Matches the canvas globe's grid.
 */
export const GRATICULE_LINES: GeoLinePoint[][] = (() => {
  const lines: GeoLinePoint[][] = [];
  for (let lat = -60; lat <= 60; lat += 30) {
    const line: GeoLinePoint[] = [];
    for (let lon = -180; lon <= 180; lon += 4) line.push({ lat, lon });
    lines.push(line);
  }
  for (let lon = -150; lon < 180; lon += 30) {
    const line: GeoLinePoint[] = [];
    for (let lat = -85; lat <= 85; lat += 4) line.push({ lat, lon });
    lines.push(line);
  }
  return lines;
})();

/** Stable string hash: used to give each beacon its own pulse phase. */
export function hashId(s: string): number {
  let h = 5381;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

type TopologyArg = Parameters<typeof mesh>[0];
type MeshObjectArg = NonNullable<Parameters<typeof mesh>[1]>;

type Position = [number, number];
type Ring = Position[];
type Polygon = Ring[];
type MultiPolygon = Polygon[];

interface CountryFeature {
  id?: string | number;
  properties: { name?: string } | null;
  geometry:
    | { type: "Polygon"; coordinates: Polygon }
    | { type: "MultiPolygon"; coordinates: MultiPolygon };
}

interface CountryFeatureCollection {
  type: "FeatureCollection";
  features: CountryFeature[];
}

interface PreparedCountry {
  id: string;
  name: string;
  polygons: MultiPolygon;
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
}

const topology = worldTopologyJson as unknown as TopologyArg & {
  objects: { countries: MeshObjectArg };
};
const countriesObject = topology.objects.countries;

const countryFeatures = feature(
  topology,
  countriesObject,
) as unknown as CountryFeatureCollection;

const countryBorderMesh = mesh(
  topology,
  countriesObject,
  (a, b) => a !== b,
);

const coastlineMesh = mesh(
  topology,
  countriesObject,
  (a, b) => a === b,
);

function positionToPoint(position: Position): GeoLinePoint {
  return { lon: position[0], lat: position[1] };
}

function multiLineToGeoLines(meshValue: {
  coordinates: Position[][];
}): GeoLinePoint[][] {
  return meshValue.coordinates.map((line) => line.map(positionToPoint));
}

function featurePolygons(featureValue: CountryFeature): MultiPolygon {
  return featureValue.geometry.type === "Polygon"
    ? [featureValue.geometry.coordinates]
    : featureValue.geometry.coordinates;
}

function prepareCountry(featureValue: CountryFeature): PreparedCountry {
  const polygons = featurePolygons(featureValue);
  let minLon = 180;
  let maxLon = -180;
  let minLat = 90;
  let maxLat = -90;
  for (const polygon of polygons) {
    for (const ring of polygon) {
      for (const [lon, lat] of ring) {
        minLon = Math.min(minLon, lon);
        maxLon = Math.max(maxLon, lon);
        minLat = Math.min(minLat, lat);
        maxLat = Math.max(maxLat, lat);
      }
    }
  }
  return {
    id: String(
      featureValue.id ?? featureValue.properties?.name ?? `${minLat}:${minLon}`,
    ),
    name: featureValue.properties?.name ?? "",
    polygons,
    minLon,
    maxLon,
    minLat,
    maxLat,
  };
}

function ringContains(lon: number, lat: number, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    if (
      yi > lat !== yj > lat &&
      lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi
    ) {
      inside = !inside;
    }
  }
  return inside;
}

function ringLonSpan(ring: Ring): number {
  let min = 180;
  let max = -180;
  for (const [lon] of ring) {
    min = Math.min(min, lon);
    max = Math.max(max, lon);
  }
  return max - min;
}

function polygonContains(lon: number, lat: number, polygon: Polygon): boolean {
  const shell = polygon[0];
  if (!shell || !ringContains(lon, lat, shell)) return false;
  if (ringLonSpan(shell) > 180) return false;
  for (let i = 1; i < polygon.length; i++) {
    if (ringContains(lon, lat, polygon[i]!)) return false;
  }
  return true;
}

function countryContains(country: PreparedCountry, lon: number, lat: number) {
  if (
    lon < country.minLon ||
    lon > country.maxLon ||
    lat < country.minLat ||
    lat > country.maxLat
  ) {
    return false;
  }
  return country.polygons.some((polygon) =>
    polygonContains(lon, lat, polygon),
  );
}

const PREPARED_COUNTRIES = countryFeatures.features
  .map(prepareCountry)
  .filter((country) => country.name !== "Antarctica");

function countryForPoint(lon: number, lat: number): PreparedCountry | null {
  for (const country of PREPARED_COUNTRIES) {
    if (countryContains(country, lon, lat)) return country;
  }
  return null;
}

export function countryRepresentativePoint(
  countryId: string,
): { lat: number; lon: number } | null {
  const country = PREPARED_COUNTRIES.find((c) => c.id === countryId);
  if (!country) return null;
  const [lon, lat] = representativePoint(country);
  return { lat, lon };
}

function ringArea(ring: Ring): number {
  let area = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [x1, y1] = ring[j]!;
    const [x2, y2] = ring[i]!;
    area += x1 * y2 - x2 * y1;
  }
  return Math.abs(area / 2);
}

function ringCentroid(ring: Ring): Position {
  const crossesAntimeridian = ringLonSpan(ring) > 180;
  const normalizeLon = (lon: number) =>
    crossesAntimeridian && lon < 0 ? lon + 360 : lon;
  const restoreLon = (lon: number) => (lon > 180 ? lon - 360 : lon);
  let x = 0;
  let y = 0;
  let signedArea = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [rawX1, y1] = ring[j]!;
    const [rawX2, y2] = ring[i]!;
    const x1 = normalizeLon(rawX1);
    const x2 = normalizeLon(rawX2);
    const a = x1 * y2 - x2 * y1;
    signedArea += a;
    x += (x1 + x2) * a;
    y += (y1 + y2) * a;
  }
  if (Math.abs(signedArea) < 0.0001) {
    const sum = ring.reduce(
      (acc, [lon, lat]) => [acc[0] + normalizeLon(lon), acc[1] + lat] as Position,
      [0, 0] as Position,
    );
    return [restoreLon(sum[0] / ring.length), sum[1] / ring.length];
  }
  return [restoreLon(x / (3 * signedArea)), y / (3 * signedArea)];
}

function representativePoint(country: PreparedCountry): Position {
  const bboxCenter: Position = [
    (country.minLon + country.maxLon) / 2,
    (country.minLat + country.maxLat) / 2,
  ];
  if (
    country.maxLon - country.minLon <= 180 &&
    countryContains(country, bboxCenter[0], bboxCenter[1])
  ) {
    return bboxCenter;
  }

  let bestRing: Ring | null = null;
  let bestArea = -1;
  for (const polygon of country.polygons) {
    const shell = polygon[0];
    if (!shell) continue;
    const area = ringArea(shell);
    if (area > bestArea) {
      bestArea = area;
      bestRing = shell;
    }
  }
  if (!bestRing) return bboxCenter;

  const centroid = ringCentroid(bestRing);
  if (countryContains(country, centroid[0], centroid[1])) return centroid;

  for (const point of bestRing) {
    const candidate: Position = [
      point[0] * 0.92 + centroid[0] * 0.08,
      point[1] * 0.92 + centroid[1] * 0.08,
    ];
    if (countryContains(country, candidate[0], candidate[1])) return candidate;
  }

  return centroid;
}

export const COUNTRY_LAND_CELLS: CountryLandCell[] = (() => {
  const countryGrid = Array.from({ length: EARTH_H }, () =>
    new Array<string | null>(EARTH_W).fill(null),
  );

  for (let r = 0; r < EARTH_H; r++) {
    const lat = 90 - ((r + 0.5) / EARTH_H) * 180;
    if (lat > 82 || lat < -60) continue;
    for (let c = 0; c < EARTH_W; c++) {
      const lon = -180 + ((c + 0.5) / EARTH_W) * 360;
      if (!isCoarseLand(lat, lon)) continue;
      countryGrid[r]![c] = countryForPoint(lon, lat)?.id ?? null;
    }
  }

  const cells: CountryLandCell[] = [];
  const represented = new Set<string>();
  for (let r = 0; r < EARTH_H; r++) {
    for (let c = 0; c < EARTH_W; c++) {
      const countryId = countryGrid[r]![c];
      if (!countryId) continue;
      let edgeWeight = 0;
      for (const [dr, dc] of [
        [-1, 0],
        [1, 0],
        [0, -1],
        [0, 1],
      ] as const) {
        const nr = r + dr;
        const nc = (c + dc + EARTH_W) % EARTH_W;
        if (nr < 0 || nr >= EARTH_H || !countryGrid[nr]![nc]) edgeWeight++;
      }
      cells.push({
        lat: 90 - ((r + 0.5) / EARTH_H) * 180,
        lon: -180 + ((c + 0.5) / EARTH_W) * 360,
        cls: edgeWeight >= 3 ? 3 : edgeWeight >= 1 ? 2 : 1,
        countryId,
      });
      represented.add(countryId);
    }
  }

  for (const country of PREPARED_COUNTRIES) {
    if (represented.has(country.id)) continue;
    const [lon, lat] = representativePoint(country);
    if (lat > 82 || lat < -60) continue;
    cells.push({
      lat,
      lon,
      cls: 3,
      countryId: country.id,
    });
  }

  return cells;
})();

export const COUNTRY_BORDER_LINES = multiLineToGeoLines(
  countryBorderMesh as unknown as { coordinates: Position[][] },
);

export const COASTLINE_LINES = multiLineToGeoLines(
  coastlineMesh as unknown as { coordinates: Position[][] },
);
