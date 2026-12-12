import { calculateDistanceKm, latLonToPixel, pixelToLatLon, type GeoPoint } from '../geography';
import type { TrackedCell } from '../tracking/CellTracker';
import { projectCellPosition } from './TrajectoryProjector';

export type PrecipitationStatus = 'OVER_AREA' | 'APPROACHING' | 'NEARBY' | 'NONE' | 'UNKNOWN';

export interface PrecipitationAssessment {
  status: PrecipitationStatus;
  cell: TrackedCell | null;
  distanceKm: number | null;
  etaMinutes: number | null;
  persistent: boolean;
}

/** Evalúa el eco >=20 dBZ como área y lo mantiene separado del seguimiento de núcleos >=45 dBZ. */
export function assessPrecipitationFootprint(
  cells: readonly TrackedCell[],
  dimensions: { width: number; height: number },
  point: GeoPoint | null,
  radarFresh = true,
): PrecipitationAssessment {
  if (!radarFresh || !point) return { status: 'UNKNOWN', cell: null, distanceKm: null, etaMinutes: null, persistent: false };

  const pixel = latLonToPixel(point.lat, point.lon, undefined, dimensions);
  const pointIndex = pixel.inBounds ? pixel.row * dimensions.width + pixel.col : -1;
  const covering = cells.find((cell) => cell.lifecycleState !== 'COASTED' && pointIndex >= 0 && cell.currentCore.pixelIndices.includes(pointIndex));
  if (covering) {
    return { status: 'OVER_AREA', cell: covering, distanceKm: 0, etaMinutes: 0, persistent: covering.history.length >= 2 };
  }

  const eligible = cells.filter((cell) => cell.lifecycleState !== 'COASTED' && cell.history.length >= 2 && cell.trackingConfidence !== 'LOW');
  let approaching: { cell: TrackedCell; eta: number; distance: number } | null = null;
  for (const cell of eligible) {
    const distance = calculateDistanceKm(cell.positionGeo, point);
    if (cell.speedKmH === null || cell.bearingDeg === null || cell.isStationary || cell.speedKmH < 8) continue;
    const origin = latLonToPixel(cell.positionGeo.lat, cell.positionGeo.lon, undefined, dimensions);
    const footprintPixels = new Set(cell.currentCore.pixelIndices);
    for (let minutes = 1; minutes <= 45; minutes += 1) {
      const projected = projectCellPosition(cell, minutes);
      const destination = latLonToPixel(projected.lat, projected.lon, undefined, dimensions);
      const sourceX = pixel.col + 0.5 - (destination.x - origin.x);
      const sourceY = pixel.row + 0.5 - (destination.y - origin.y);
      const sourceCol = Math.floor(sourceX);
      const sourceRow = Math.floor(sourceY);
      const projectedCollision = sourceCol >= 0 && sourceCol < dimensions.width
        && sourceRow >= 0 && sourceRow < dimensions.height
        && footprintPixels.has(sourceRow * dimensions.width + sourceCol);
      if (projectedCollision) {
        if (!approaching || minutes < approaching.eta) approaching = { cell, eta: minutes, distance };
        break;
      }
    }
  }
  if (approaching) return { status: 'APPROACHING', cell: approaching.cell, distanceKm: approaching.distance, etaMinutes: approaching.eta, persistent: true };

  const nearest = [...cells].filter((cell) => cell.lifecycleState !== 'COASTED')
    .map((cell) => ({ cell, distance: calculateDistanceKm(cell.positionGeo, point) }))
    .sort((a, b) => a.distance - b.distance)[0];
  if (nearest && nearest.distance <= 60) return { status: 'NEARBY', cell: nearest.cell, distanceKm: nearest.distance, etaMinutes: null, persistent: nearest.cell.history.length >= 2 };
  return { status: 'NONE', cell: null, distanceKm: null, etaMinutes: null, persistent: false };
}

export interface PixelRectangle { minX: number; minY: number; maxX: number; maxY: number; }

/** Convierte la máscara de píxeles en rectángulos contiguos por fila, sin inventar un tamaño hexagonal. */
export function precipitationPixelRectangles(indices: readonly number[], width: number): PixelRectangle[] {
  if (width <= 0 || indices.length === 0) return [];
  const rows = new Map<number, number[]>();
  for (const index of indices) {
    const y = Math.floor(index / width);
    const row = rows.get(y) ?? [];
    row.push(index - y * width);
    rows.set(y, row);
  }
  const active = new Map<string, PixelRectangle>();
  const completed: PixelRectangle[] = [];
  const sortedRows = [...rows.keys()].sort((a, b) => a - b);
  let previousY = -2;
  for (const y of sortedRows) {
    if (y !== previousY + 1) {
      completed.push(...active.values());
      active.clear();
    }
    const xs = [...new Set(rows.get(y)!)].sort((a, b) => a - b);
    const spans: Array<[number, number]> = [];
    for (const x of xs) {
      const last = spans.at(-1);
      if (last && x <= last[1] + 1) last[1] = x;
      else spans.push([x, x]);
    }
    const next = new Map<string, PixelRectangle>();
    for (const [minX, maxX] of spans) {
      const key = `${minX}:${maxX}`;
      const existing = active.get(key);
      next.set(key, existing ? { ...existing, maxY: y + 1 } : { minX, maxX: maxX + 1, minY: y, maxY: y + 1 });
    }
    for (const [key, rect] of active) if (!next.has(key)) completed.push(rect);
    active.clear();
    for (const [key, rect] of next) active.set(key, rect);
    previousY = y;
  }
  completed.push(...active.values());
  return completed;
}

export function precipitationRectangleGeoRing(rect: PixelRectangle, dimensions: { width: number; height: number }): GeoPoint[] {
  return [
    pixelToLatLon(rect.minX, rect.minY, undefined, dimensions),
    pixelToLatLon(rect.maxX, rect.minY, undefined, dimensions),
    pixelToLatLon(rect.maxX, rect.maxY, undefined, dimensions),
    pixelToLatLon(rect.minX, rect.maxY, undefined, dimensions),
  ];
}
