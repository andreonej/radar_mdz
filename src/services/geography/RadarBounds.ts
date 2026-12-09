export interface GeoPoint {
  lat: number;
  lon: number;
}

export interface RadarBounds {
  south: number;
  west: number;
  north: number;
  east: number;
}

export interface ImageDimensions {
  width: number;
  height: number;
}

export interface OfficialBoundsFormulaParams {
  originLat: number;
  originLon: number;
  distNorthKm: number;
  distSouthKm: number;
  distEastKm: number;
  distWestKm: number;
  degLatKm: number;
  degLonKm: number;
  latNudge: number;
}

/**
 * Parámetros extraídos directamente del visor oficial DCC Mendoza:
 * https://www2.contingencias.mendoza.gov.ar/radar/web/
 */
export const OFFICIAL_BOUNDS_PARAMS: OfficialBoundsFormulaParams = {
  originLat: -34.0,
  originLon: -68.0,
  distNorthKm: 450,
  distSouthKm: 250,
  distEastKm: 250,
  distWestKm: 250,
  degLatKm: 110.924,
  degLonKm: 92.425,
  latNudge: 0.046,
};

export const DEFAULT_RADAR_DIMENSIONS: ImageDimensions = {
  width: 500,
  height: 700,
};

export function computeOfficialRadarBounds(
  params: OfficialBoundsFormulaParams = OFFICIAL_BOUNDS_PARAMS
): RadarBounds {
  return {
    south: params.originLat - params.distSouthKm / params.degLatKm + params.latNudge,
    west: params.originLon - params.distWestKm / params.degLonKm,
    north: params.originLat + params.distNorthKm / params.degLatKm + params.latNudge,
    east: params.originLon + params.distEastKm / params.degLonKm,
  };
}

export const DEFAULT_RADAR_BOUNDS: RadarBounds = computeOfficialRadarBounds();

export const RADAR_BOUNDS_STORAGE_KEY = 'mra_radar_bounds_override';

export function isValidRadarBounds(bounds: Partial<RadarBounds>): bounds is RadarBounds {
  const { south, west, north, east } = bounds;
  if (
    typeof south !== 'number' ||
    typeof west !== 'number' ||
    typeof north !== 'number' ||
    typeof east !== 'number'
  ) {
    return false;
  }
  if (![south, west, north, east].every(Number.isFinite)) {
    return false;
  }
  if (south < -90 || north > 90 || south >= north) {
    return false;
  }
  if (west < -180 || east > 180 || west >= east) {
    return false;
  }
  return true;
}

export function parseRadarBoundsString(raw: string): RadarBounds | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as Partial<RadarBounds>;
      return isValidRadarBounds(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  const parts = trimmed.split(',').map((s) => Number(s.trim()));
  if (parts.length !== 4) return null;
  const [south, west, north, east] = parts;
  const candidate = { south, west, north, east };
  return isValidRadarBounds(candidate) ? candidate : null;
}

/**
 * Resuelve los límites geográficos sin modificar código fuente:
 * 1. Override explícito pasado por argumento
 * 2. localStorage (clave mra_radar_bounds_override)
 * 3. Variable de entorno VITE_RADAR_BOUNDS (JSON o "south,west,north,east")
 * 4. Límites oficiales DCC Mendoza por defecto
 */
export function resolveRadarBounds(overrides?: Partial<RadarBounds>): RadarBounds {
  if (overrides) {
    const merged = { ...DEFAULT_RADAR_BOUNDS, ...overrides };
    if (!isValidRadarBounds(merged)) {
      throw new Error('Los límites geográficos de radar configurados son inválidos.');
    }
    return merged;
  }

  if (typeof localStorage !== 'undefined') {
    try {
      const stored = localStorage.getItem(RADAR_BOUNDS_STORAGE_KEY);
      if (stored) {
        const parsed = parseRadarBoundsString(stored);
        if (parsed) return parsed;
      }
    } catch {
      // Ignorar fallos de acceso a localStorage en contextos restringidos
    }
  }

  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  const envRaw = env?.VITE_RADAR_BOUNDS;
  if (envRaw) {
    const parsed = parseRadarBoundsString(envRaw);
    if (parsed) return parsed;
  }

  return DEFAULT_RADAR_BOUNDS;
}

export function toLeafletBoundsTuple(
  bounds: RadarBounds
): [[number, number], [number, number]] {
  return [
    [bounds.south, bounds.west],
    [bounds.north, bounds.east],
  ];
}

export function isPointInBounds(point: GeoPoint, bounds: RadarBounds): boolean {
  return (
    point.lat >= bounds.south &&
    point.lat <= bounds.north &&
    point.lon >= bounds.west &&
    point.lon <= bounds.east
  );
}
