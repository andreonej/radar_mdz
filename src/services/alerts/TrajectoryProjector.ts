import { calculateDestination, type GeoPoint } from '../geography';
import type { TrackedCell } from '../tracking/CellTracker';

export type ProjectionHorizonMinutes = 15 | 30 | 45;
export interface ProjectedPosition { minutes: ProjectionHorizonMinutes; center: GeoPoint; radiusKm: number; }
export interface CellProjection { cellId: string; positions: ProjectedPosition[]; }

/** Radio conservador configurable; no representa una probabilidad estadística. */
export function projectCellTrajectory(cell: TrackedCell, horizons: readonly ProjectionHorizonMinutes[] = [15, 30, 45], uncertaintyGrowthKmPerHour = 8): CellProjection {
  const speed = cell.speedKmH ?? 0;
  const confidenceFactor = cell.trackingConfidence === 'HIGH' ? 0.7 : cell.trackingConfidence === 'MEDIUM' ? 1 : 1.5;
  const positions = horizons.map((minutes) => {
    const hours = minutes / 60;
    const center = cell.bearingDeg === null || speed === 0
      ? { ...cell.positionGeo }
      : calculateDestination(cell.positionGeo, cell.bearingDeg, speed * hours);
    return { minutes, center, radiusKm: Math.max(2, uncertaintyGrowthKmPerHour * hours * confidenceFactor + (cell.missedFrameCount * 3)) };
  });
  return { cellId: cell.cellId, positions };
}
