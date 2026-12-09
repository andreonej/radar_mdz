import { calculateDistanceKm } from './GeoUtils';
import {
  DEFAULT_RADAR_BOUNDS,
  DEFAULT_RADAR_DIMENSIONS,
  type GeoPoint,
  type ImageDimensions,
  type RadarBounds,
} from './RadarBounds';

export const EARTH_RADIUS_MERCATOR_M = 6_378_137;
export const MAX_MERCATOR_LATITUDE = 85.0511287798;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export interface MercatorPoint {
  x: number;
  y: number;
}

export interface PixelCoordinate {
  /** Coordenada continua de columna [0 .. width] */
  x: number;
  /** Coordenada continua de fila [0 .. height] */
  y: number;
  /** Índice discreto de píxel (Math.floor(x)) */
  col: number;
  /** Índice discreto de fila (Math.floor(y)) */
  row: number;
  /** Verdadero si (col, row) cae dentro de [0, width) x [0, height) */
  inBounds: boolean;
}

export function clampLatitudeForMercator(lat: number): number {
  return Math.max(-MAX_MERCATOR_LATITUDE, Math.min(MAX_MERCATOR_LATITUDE, lat));
}

/**
 * Proyección esférica Web Mercator (EPSG:3857) idéntica a L.CRS.EPSG3857 de Leaflet.
 */
export function projectEpsg3857(lat: number, lon: number): MercatorPoint {
  const clampedLat = clampLatitudeForMercator(lat);
  const sin = Math.sin(clampedLat * DEG_TO_RAD);
  return {
    x: EARTH_RADIUS_MERCATOR_M * lon * DEG_TO_RAD,
    y: (EARTH_RADIUS_MERCATOR_M / 2) * Math.log((1 + sin) / (1 - sin)),
  };
}

export function unprojectEpsg3857(mx: number, my: number): GeoPoint {
  return {
    lat: (2 * Math.atan(Math.exp(my / EARTH_RADIUS_MERCATOR_M)) - Math.PI / 2) * RAD_TO_DEG,
    lon: (mx / EARTH_RADIUS_MERCATOR_M) * RAD_TO_DEG,
  };
}

/**
 * Convierte coordenadas geográficas (lat, lon) a coordenadas de píxel sobre la imagen
 * superpuesta en Leaflet mediante EPSG:3857.
 */
export function latLonToPixel(
  lat: number,
  lon: number,
  bounds: RadarBounds = DEFAULT_RADAR_BOUNDS,
  dimensions: ImageDimensions = DEFAULT_RADAR_DIMENSIONS
): PixelCoordinate {
  const nw = projectEpsg3857(bounds.north, bounds.west);
  const se = projectEpsg3857(bounds.south, bounds.east);
  const cur = projectEpsg3857(lat, lon);

  const x = ((cur.x - nw.x) / (se.x - nw.x)) * dimensions.width;
  const y = ((nw.y - cur.y) / (nw.y - se.y)) * dimensions.height;
  const col = Math.floor(x);
  const row = Math.floor(y);

  const inBounds = col >= 0 && col < dimensions.width && row >= 0 && row < dimensions.height;

  return { x, y, col, row, inBounds };
}

/**
 * Convierte coordenadas de píxel (x, y) a coordenadas geográficas (lat, lon)
 * consistentes con L.imageOverlay en EPSG:3857.
 */
export function pixelToLatLon(
  x: number,
  y: number,
  bounds: RadarBounds = DEFAULT_RADAR_BOUNDS,
  dimensions: ImageDimensions = DEFAULT_RADAR_DIMENSIONS
): GeoPoint {
  const nw = projectEpsg3857(bounds.north, bounds.west);
  const se = projectEpsg3857(bounds.south, bounds.east);

  const mx = nw.x + (x / dimensions.width) * (se.x - nw.x);
  const my = nw.y - (y / dimensions.height) * (nw.y - se.y);

  return unprojectEpsg3857(mx, my);
}

/**
 * Convierte el índice entero de un píxel (col, row) al centro geográfico de ese píxel.
 */
export function pixelCenterToLatLon(
  col: number,
  row: number,
  bounds: RadarBounds = DEFAULT_RADAR_BOUNDS,
  dimensions: ImageDimensions = DEFAULT_RADAR_DIMENSIONS
): GeoPoint {
  return pixelToLatLon(col + 0.5, row + 0.5, bounds, dimensions);
}

/**
 * Estima la escala real en km/px en el centro de la imagen para cálculos de área.
 */
export function estimateKmPerPixel(
  bounds: RadarBounds = DEFAULT_RADAR_BOUNDS,
  dimensions: ImageDimensions = DEFAULT_RADAR_DIMENSIONS
): { kmPerPixelX: number; kmPerPixelY: number; km2PerPixel: number } {
  const centerX = dimensions.width / 2;
  const centerY = dimensions.height / 2;

  const left = pixelToLatLon(centerX - 0.5, centerY, bounds, dimensions);
  const right = pixelToLatLon(centerX + 0.5, centerY, bounds, dimensions);
  const top = pixelToLatLon(centerX, centerY - 0.5, bounds, dimensions);
  const bottom = pixelToLatLon(centerX, centerY + 0.5, bounds, dimensions);

  const kmPerPixelX = calculateDistanceKm(left, right);
  const kmPerPixelY = calculateDistanceKm(top, bottom);

  return {
    kmPerPixelX,
    kmPerPixelY,
    km2PerPixel: kmPerPixelX * kmPerPixelY,
  };
}
