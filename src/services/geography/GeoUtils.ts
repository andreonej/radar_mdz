import type { GeoPoint } from './RadarBounds';

/** Radio medio de la Tierra (IUGG) en kilómetros */
export const EARTH_MEAN_RADIUS_KM = 6371.0088;

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export function normalizeBearingDeg(bearingDeg: number): number {
  const mod = bearingDeg % 360;
  return mod < 0 ? mod + 360 : mod;
}

export function normalizeLongitudeDeg(lon: number): number {
  return ((((lon + 180) % 360) + 360) % 360) - 180;
}

/**
 * Calcula la distancia geodésica entre dos puntos usando la fórmula de Haversine (en km).
 */
export function calculateDistanceKm(pointA: GeoPoint, pointB: GeoPoint): number {
  const dLat = (pointB.lat - pointA.lat) * DEG_TO_RAD;
  const dLon = (pointB.lon - pointA.lon) * DEG_TO_RAD;
  const lat1 = pointA.lat * DEG_TO_RAD;
  const lat2 = pointB.lat * DEG_TO_RAD;

  const sinDLat = Math.sin(dLat / 2);
  const sinDLon = Math.sin(dLon / 2);

  const a = sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLon * sinDLon;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  return EARTH_MEAN_RADIUS_KM * c;
}

/**
 * Calcula el rumbo inicial (azimut hacia adelante) desde pointA hacia pointB en grados [0, 360).
 * 0° = Norte, 90° = Este, 180° = Sur, 270° = Oeste.
 */
export function calculateBearing(pointA: GeoPoint, pointB: GeoPoint): number {
  if (pointA.lat === pointB.lat && pointA.lon === pointB.lon) {
    return 0;
  }

  const lat1 = pointA.lat * DEG_TO_RAD;
  const lat2 = pointB.lat * DEG_TO_RAD;
  const dLon = (pointB.lon - pointA.lon) * DEG_TO_RAD;

  const y = Math.sin(dLon) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);

  return normalizeBearingDeg(Math.atan2(y, x) * RAD_TO_DEG);
}

/**
 * Calcula el punto destino tras desplazarse distanceKm con rumbo bearingDeg desde point.
 */
export function calculateDestination(
  point: GeoPoint,
  bearingDeg: number,
  distanceKm: number
): GeoPoint {
  if (distanceKm === 0) {
    return { lat: point.lat, lon: point.lon };
  }

  const angularDist = distanceKm / EARTH_MEAN_RADIUS_KM;
  const bearingRad = normalizeBearingDeg(bearingDeg) * DEG_TO_RAD;
  const lat1 = point.lat * DEG_TO_RAD;
  const lon1 = point.lon * DEG_TO_RAD;

  const sinLat1 = Math.sin(lat1);
  const cosLat1 = Math.cos(lat1);
  const sinDist = Math.sin(angularDist);
  const cosDist = Math.cos(angularDist);

  const lat2 = Math.asin(sinLat1 * cosDist + cosLat1 * sinDist * Math.cos(bearingRad));
  const lon2 =
    lon1 +
    Math.atan2(
      Math.sin(bearingRad) * sinDist * cosLat1,
      cosDist - sinLat1 * Math.sin(lat2)
    );

  return {
    lat: lat2 * RAD_TO_DEG,
    lon: normalizeLongitudeDeg(lon2 * RAD_TO_DEG),
  };
}

const CARDINALS_ES = [
  'N',
  'NNE',
  'NE',
  'ENE',
  'E',
  'ESE',
  'SE',
  'SSE',
  'S',
  'SSO',
  'SO',
  'OSO',
  'O',
  'ONO',
  'NO',
  'NNO',
] as const;

export function bearingToCardinalEs(bearingDeg: number): string {
  const norm = normalizeBearingDeg(bearingDeg);
  const idx = Math.round(norm / 22.5) % 16;
  return CARDINALS_ES[idx] ?? 'N';
}
