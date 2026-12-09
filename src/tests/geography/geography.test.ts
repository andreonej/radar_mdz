import { afterEach, describe, expect, it } from 'vitest';
import {
  bearingToCardinalEs,
  calculateBearing,
  calculateDestination,
  calculateDistanceKm,
  DEFAULT_RADAR_BOUNDS,
  DEFAULT_RADAR_DIMENSIONS,
  estimateKmPerPixel,
  isPointInBounds,
  isValidRadarBounds,
  latLonToPixel,
  parseRadarBoundsString,
  pixelCenterToLatLon,
  pixelToLatLon,
  RADAR_BOUNDS_STORAGE_KEY,
  resolveRadarBounds,
  toLeafletBoundsTuple,
} from '../../services/geography';

const MENDOZA_CAPITAL = { lat: -32.8908, lon: -68.8272 };
const SAN_RAFAEL = { lat: -34.6177, lon: -68.3301 };
const TUNUYAN = { lat: -33.5778, lon: -69.0189 };
const BUENOS_AIRES = { lat: -34.6037, lon: -58.3816 };

describe('Geography — RadarBounds, Projection (EPSG:3857) y GeoUtils', () => {
  afterEach(() => {
    localStorage.removeItem(RADAR_BOUNDS_STORAGE_KEY);
  });

  it('calcula exactamente los bounds oficiales del visor DCC Mendoza', () => {
    expect(DEFAULT_RADAR_BOUNDS.south).toBeCloseTo(-36.207795, 5);
    expect(DEFAULT_RADAR_BOUNDS.west).toBeCloseTo(-70.704896, 5);
    expect(DEFAULT_RADAR_BOUNDS.north).toBeCloseTo(-29.897168, 5);
    expect(DEFAULT_RADAR_BOUNDS.east).toBeCloseTo(-65.295104, 5);

    const tuple = toLeafletBoundsTuple(DEFAULT_RADAR_BOUNDS);
    expect(tuple[0][0]).toBe(DEFAULT_RADAR_BOUNDS.south);
    expect(tuple[0][1]).toBe(DEFAULT_RADAR_BOUNDS.west);
    expect(tuple[1][0]).toBe(DEFAULT_RADAR_BOUNDS.north);
    expect(tuple[1][1]).toBe(DEFAULT_RADAR_BOUNDS.east);
  });

  it('mapea esquinas de imagen exactamente a los límites geográficos y realiza conversión inversa sin pérdida', () => {
    const nw = pixelToLatLon(0, 0);
    expect(nw.lat).toBeCloseTo(DEFAULT_RADAR_BOUNDS.north, 9);
    expect(nw.lon).toBeCloseTo(DEFAULT_RADAR_BOUNDS.west, 9);

    const se = pixelToLatLon(DEFAULT_RADAR_DIMENSIONS.width, DEFAULT_RADAR_DIMENSIONS.height);
    expect(se.lat).toBeCloseTo(DEFAULT_RADAR_BOUNDS.south, 9);
    expect(se.lon).toBeCloseTo(DEFAULT_RADAR_BOUNDS.east, 9);

    for (const pt of [MENDOZA_CAPITAL, SAN_RAFAEL, TUNUYAN]) {
      expect(isPointInBounds(pt, DEFAULT_RADAR_BOUNDS)).toBe(true);
      const px = latLonToPixel(pt.lat, pt.lon);
      expect(px.inBounds).toBe(true);
      const back = pixelToLatLon(px.x, px.y);
      expect(back.lat).toBeCloseTo(pt.lat, 9);
      expect(back.lon).toBeCloseTo(pt.lon, 9);
    }

    const centerPx = pixelCenterToLatLon(249, 349);
    const backPx = latLonToPixel(centerPx.lat, centerPx.lon);
    expect(backPx.col).toBe(249);
    expect(backPx.row).toBe(349);
  });

  it('coincide con proyección Web Mercator EPSG:3857 y evita el sesgo de interpolación lineal', () => {
    const midMerc = pixelToLatLon(250, 350);
    const linearMidLat = (DEFAULT_RADAR_BOUNDS.north + DEFAULT_RADAR_BOUNDS.south) / 2;

    expect(midMerc.lat).toBeCloseTo(-33.109107, 5);
    expect(Math.abs(midMerc.lat - linearMidLat)).toBeGreaterThan(0.05);
  });

  it('detecta puntos y coordenadas fuera de los límites del radar', () => {
    expect(isPointInBounds(BUENOS_AIRES, DEFAULT_RADAR_BOUNDS)).toBe(false);
    const baPx = latLonToPixel(BUENOS_AIRES.lat, BUENOS_AIRES.lon);
    expect(baPx.inBounds).toBe(false);
    expect(baPx.col).toBeGreaterThanOrEqual(DEFAULT_RADAR_DIMENSIONS.width);
  });

  it('respeta jerarquía espacial entre ciudades reales de Mendoza y escala ~1 km/px', () => {
    const cap = latLonToPixel(MENDOZA_CAPITAL.lat, MENDOZA_CAPITAL.lon);
    const tun = latLonToPixel(TUNUYAN.lat, TUNUYAN.lon);
    const sr = latLonToPixel(SAN_RAFAEL.lat, SAN_RAFAEL.lon);

    // De norte a sur aumenta la fila y
    expect(cap.row).toBeLessThan(tun.row);
    expect(tun.row).toBeLessThan(sr.row);
    // Tunuyán está al oeste de San Rafael
    expect(tun.col).toBeLessThan(sr.col);

    const scale = estimateKmPerPixel();
    expect(scale.kmPerPixelX).toBeGreaterThan(0.9);
    expect(scale.kmPerPixelX).toBeLessThan(1.1);
    expect(scale.kmPerPixelY).toBeGreaterThan(0.9);
    expect(scale.kmPerPixelY).toBeLessThan(1.1);
  });

  it('permite configurar bounds externos sin modificar código y rechaza bounds inválidos', () => {
    expect(isValidRadarBounds({ south: -35, west: -70, north: -36, east: -66 })).toBe(false);
    expect(isValidRadarBounds({ south: -36, west: -65, north: -30, east: -66 })).toBe(false);

    const csvParsed = parseRadarBoundsString('-36.5,-71.0,-29.5,-65.0');
    expect(csvParsed).toEqual({ south: -36.5, west: -71.0, north: -29.5, east: -65.0 });

    const jsonBounds = { south: -36.1, west: -70.5, north: -30.1, east: -65.5 };
    localStorage.setItem(RADAR_BOUNDS_STORAGE_KEY, JSON.stringify(jsonBounds));
    expect(resolveRadarBounds()).toEqual(jsonBounds);

    expect(() => resolveRadarBounds({ south: -20, north: -30 })).toThrow();
  });

  it('calcula distancias Haversine, rumbos y destinos geodésicos con precisión', () => {
    expect(calculateDistanceKm(MENDOZA_CAPITAL, MENDOZA_CAPITAL)).toBe(0);

    const distCapToSr = calculateDistanceKm(MENDOZA_CAPITAL, SAN_RAFAEL);
    // Distancia geodésica real Mendoza Capital - San Rafael ≈ 197 km
    expect(distCapToSr).toBeGreaterThan(194);
    expect(distCapToSr).toBeLessThan(201);
    expect(calculateDistanceKm(SAN_RAFAEL, MENDOZA_CAPITAL)).toBeCloseTo(distCapToSr, 9);

    const bearingCapToSr = calculateBearing(MENDOZA_CAPITAL, SAN_RAFAEL);
    // San Rafael está al SSE (~166°) de Mendoza Capital
    expect(bearingCapToSr).toBeGreaterThan(160);
    expect(bearingCapToSr).toBeLessThan(172);
    expect(bearingToCardinalEs(bearingCapToSr)).toBe('SSE');

    const northTarget = calculateDestination(MENDOZA_CAPITAL, 0, 50);
    expect(northTarget.lat).toBeGreaterThan(MENDOZA_CAPITAL.lat);
    expect(northTarget.lon).toBeCloseTo(MENDOZA_CAPITAL.lon, 6);
    expect(calculateDistanceKm(MENDOZA_CAPITAL, northTarget)).toBeCloseTo(50, 4);
    expect(calculateBearing(MENDOZA_CAPITAL, northTarget)).toBeCloseTo(0, 3);

    const reconstructed = calculateDestination(MENDOZA_CAPITAL, bearingCapToSr, distCapToSr);
    expect(reconstructed.lat).toBeCloseTo(SAN_RAFAEL.lat, 2);
    expect(reconstructed.lon).toBeCloseTo(SAN_RAFAEL.lon, 2);
  });
});
