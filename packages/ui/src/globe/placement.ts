/**
 * Beacon placement: the single source of truth for where a beacon's pin
 * lands on the globe.
 *
 * The wire protocol publishes a privacy-preserving community location. Exact
 * coordinates are optional; otherwise we use the most specific public field
 * available: state/province centroids for the US and Canada, then country
 * polygons from the earth geometry, then coarse region fallback. Every final
 * point gets deterministic slug jitter so multiple beacons in the same place
 * form a readable cluster instead of stacking.
 */

import countries from "i18n-iso-countries";
import type { CommunityLocation, Region } from "@thoughts-on-things/beacon-protocol";

import { countryRepresentativePoint, hashId } from "./earth-geometry";

interface Point {
  lat: number;
  lon: number;
}

/** Representative centre `[lat, lon]` for each coarse region. */
export const REGION_CENTRE: Record<Region, readonly [number, number]> = {
  na: [40, -100],
  sa: [-15, -60],
  eu: [50, 10],
  uk: [54, -2],
  africa: [2, 20],
  asia: [30, 100],
  oce: [-25, 134],
  other: [15, -30],
};

const US_SUBDIVISIONS: Record<string, Point> = {
  AL: { lat: 32.8, lon: -86.8 },
  AK: { lat: 64.2, lon: -149.5 },
  AZ: { lat: 34.2, lon: -111.7 },
  AR: { lat: 35.1, lon: -92.4 },
  CA: { lat: 36.8, lon: -119.4 },
  CO: { lat: 39.0, lon: -105.5 },
  CT: { lat: 41.6, lon: -72.7 },
  DE: { lat: 39.0, lon: -75.5 },
  FL: { lat: 27.8, lon: -81.7 },
  GA: { lat: 32.7, lon: -83.4 },
  HI: { lat: 20.8, lon: -156.3 },
  ID: { lat: 44.1, lon: -114.7 },
  IL: { lat: 40.0, lon: -89.2 },
  IN: { lat: 39.9, lon: -86.3 },
  IA: { lat: 42.1, lon: -93.5 },
  KS: { lat: 38.5, lon: -98.4 },
  KY: { lat: 37.5, lon: -85.3 },
  LA: { lat: 31.0, lon: -92.0 },
  ME: { lat: 45.3, lon: -69.0 },
  MD: { lat: 39.0, lon: -76.7 },
  MA: { lat: 42.3, lon: -71.8 },
  MI: { lat: 44.3, lon: -85.6 },
  MN: { lat: 46.3, lon: -94.2 },
  MS: { lat: 32.7, lon: -89.7 },
  MO: { lat: 38.4, lon: -92.5 },
  MT: { lat: 46.9, lon: -110.4 },
  NE: { lat: 41.5, lon: -99.8 },
  NV: { lat: 39.3, lon: -116.6 },
  NH: { lat: 43.7, lon: -71.6 },
  NJ: { lat: 40.1, lon: -74.7 },
  NM: { lat: 34.4, lon: -106.1 },
  NY: { lat: 42.9, lon: -75.0 },
  NC: { lat: 35.5, lon: -79.4 },
  ND: { lat: 47.5, lon: -100.5 },
  OH: { lat: 40.4, lon: -82.8 },
  OK: { lat: 35.6, lon: -97.5 },
  OR: { lat: 44.1, lon: -120.6 },
  PA: { lat: 41.0, lon: -77.6 },
  RI: { lat: 41.7, lon: -71.6 },
  SC: { lat: 33.9, lon: -80.9 },
  SD: { lat: 44.4, lon: -100.2 },
  TN: { lat: 35.8, lon: -86.4 },
  TX: { lat: 31.5, lon: -99.3 },
  UT: { lat: 39.3, lon: -111.7 },
  VT: { lat: 44.0, lon: -72.7 },
  VA: { lat: 37.5, lon: -78.7 },
  WA: { lat: 47.4, lon: -120.7 },
  WV: { lat: 38.6, lon: -80.6 },
  WI: { lat: 44.6, lon: -89.6 },
  WY: { lat: 43.0, lon: -107.6 },
  DC: { lat: 38.9, lon: -77.0 },
};

const CA_SUBDIVISIONS: Record<string, Point> = {
  AB: { lat: 53.9, lon: -116.6 },
  BC: { lat: 53.7, lon: -124.8 },
  MB: { lat: 53.8, lon: -98.8 },
  NB: { lat: 46.6, lon: -66.5 },
  NL: { lat: 53.1, lon: -57.7 },
  NS: { lat: 45.0, lon: -63.0 },
  NT: { lat: 64.8, lon: -124.8 },
  NU: { lat: 70.3, lon: -83.1 },
  ON: { lat: 50.0, lon: -85.0 },
  PE: { lat: 46.3, lon: -63.2 },
  QC: { lat: 52.9, lon: -73.5 },
  SK: { lat: 52.9, lon: -106.5 },
  YT: { lat: 64.0, lon: -135.0 },
};

const SUBDIVISION_CENTRES: Record<string, Record<string, Point>> = {
  US: US_SUBDIVISIONS,
  CA: CA_SUBDIVISIONS,
};

/** The bare region centre, as `{ lat, lon }`: the draft's home before a
 *  beacon key is known. */
export function regionCentre(region: Region): { lat: number; lon: number } {
  const [lat, lon] = REGION_CENTRE[region];
  return { lat, lon };
}

export function placeBeacon(
  key: string,
  location: CommunityLocation,
): { lat: number; lon: number } {
  const base = basePoint(location);
  const precision = locationPrecision(location);
  return jitterPoint(key, base, precision.lat, precision.lon);
}

function basePoint(location: CommunityLocation): Point {
  if (location.coordinates) {
    return {
      lat: location.coordinates.lat,
      lon: location.coordinates.lon,
    };
  }

  const countryCode = location.countryCode?.toUpperCase();
  const subdivisionCode = location.subdivisionCode?.toUpperCase();
  if (countryCode && subdivisionCode) {
    const point = SUBDIVISION_CENTRES[countryCode]?.[subdivisionCode];
    if (point) return point;
  }

  if (countryCode) {
    const numeric = countries.alpha2ToNumeric(countryCode);
    if (numeric) {
      const point = countryRepresentativePoint(numeric.padStart(3, "0"));
      if (point) return point;
    }
  }

  return regionCentre(location.region);
}

function locationPrecision(location: CommunityLocation): Point {
  if (location.coordinates) {
    const degrees = Math.min(
      2,
      Math.max(0.15, (location.coordinates.precisionKm ?? 25) / 111),
    );
    return { lat: degrees, lon: degrees };
  }
  if (location.locality) return { lat: 0.65, lon: 0.85 };
  if (location.subdivisionCode) return { lat: 1.9, lon: 2.7 };
  if (location.countryCode) return { lat: 4.8, lon: 7.2 };
  return { lat: 11, lon: 20 };
}

function jitterPoint(key: string, base: Point, latSpread: number, lonSpread: number): Point {
  const h = hashId(key);
  const latJitter = (((h % 1000) / 1000) * 2 - 1) * latSpread;
  const lonJitter = ((((h >> 10) % 1000) / 1000) * 2 - 1) * lonSpread;
  return {
    lat: clamp(base.lat + latJitter, -78, 78),
    lon: clamp(base.lon + lonJitter, -178, 178),
  };
}

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));
