import {
  calculateDistanceKm,
  pixelCenterToLatLon,
  type GeoPoint,
  type ImageDimensions,
  type RadarBounds,
} from '../geography';

export type ClutterRegion =
  | {
      type: 'bbox';
      name: string;
      south: number;
      west: number;
      north: number;
      east: number;
    }
  | {
      type: 'circle';
      name: string;
      center: GeoPoint;
      radiusKm: number;
    }
  | {
      type: 'pixelSet';
      name: string;
      pixels: ReadonlyArray<readonly [number, number]>;
    };

/**
 * Por defecto la máscara permanente comienza vacía hasta completar una calibración
 * multi-día en tiempo despejado (regla 3.1: no inventar ni asumir ecos fijos sin validar).
 * Puede poblarse dinámicamente por configuración sin editar código fuente.
 */
export const DEFAULT_CLUTTER_REGIONS: readonly ClutterRegion[] = [];

/**
 * Compila regiones geográficas o conjuntos de píxeles en un bitmap rápido (width * height)
 * donde 1 indica píxel excluido por eco fijo de terreno.
 */
export function buildClutterBitmap(
  regions: readonly ClutterRegion[],
  dimensions: ImageDimensions,
  bounds: RadarBounds
): Uint8Array {
  const { width, height } = dimensions;
  const bitmap = new Uint8Array(width * height);
  if (regions.length === 0) return bitmap;

  for (const region of regions) {
    if (region.type === 'pixelSet') {
      for (const [x, y] of region.pixels) {
        if (x >= 0 && x < width && y >= 0 && y < height) {
          bitmap[y * width + x] = 1;
        }
      }
      continue;
    }

    for (let row = 0; row < height; row++) {
      for (let col = 0; col < width; col++) {
        const idx = row * width + col;
        if (bitmap[idx] === 1) continue;
        const pt = pixelCenterToLatLon(col, row, bounds, dimensions);

        if (region.type === 'bbox') {
          if (
            pt.lat >= region.south &&
            pt.lat <= region.north &&
            pt.lon >= region.west &&
            pt.lon <= region.east
          ) {
            bitmap[idx] = 1;
          }
        } else if (region.type === 'circle') {
          if (calculateDistanceKm(pt, region.center) <= region.radiusKm) {
            bitmap[idx] = 1;
          }
        }
      }
    }
  }

  return bitmap;
}

/**
 * Detecta candidatos de eco fijo de terreno a partir de múltiples máscaras binarias
 * de cuadros en días despejados (píxeles presentes en >= minPresenceRatio de los cuadros).
 */
export function detectPersistentClutterPixels(
  occupancyMasks: readonly Uint8Array[],
  width: number,
  height: number,
  minPresenceRatio = 0.85
): Array<[number, number]> {
  if (occupancyMasks.length === 0) return [];
  const totalPixels = width * height;
  const counts = new Uint16Array(totalPixels);

  for (const mask of occupancyMasks) {
    if (mask.length !== totalPixels) continue;
    for (let i = 0; i < totalPixels; i++) {
      if (mask[i]! > 0) {
        counts[i] = (counts[i] ?? 0) + 1;
      }
    }
  }

  const threshold = Math.ceil(occupancyMasks.length * minPresenceRatio);
  const result: Array<[number, number]> = [];
  for (let i = 0; i < totalPixels; i++) {
    if ((counts[i] ?? 0) >= threshold) {
      const y = Math.floor(i / width);
      const x = i - y * width;
      result.push([x, y]);
    }
  }
  return result;
}
