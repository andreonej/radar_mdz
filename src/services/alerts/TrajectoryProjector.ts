import { calculateDestination, type GeoPoint } from '../geography';
import type { TrackedCell } from '../tracking/CellTracker';

export type ProjectionHorizonMinutes = 15 | 30 | 45;
export interface ProjectedPosition { minutes: ProjectionHorizonMinutes; center: GeoPoint; radiusKm: number; }
export interface CellProjection { cellId: string; positions: ProjectedPosition[]; }

export const IMPACT_HORIZON_MINUTES = 90;

/**
 * Radio de incertidumbre de la posición proyectada. Con `includeMissedFrames` suma una penalización por cuadros sin detección
 * (útil para dibujar el área incierta, pero no para decidir si una celda llegará a la ubicación del usuario).
 */
export function uncertaintyRadiusKm(cell: TrackedCell, minutes: number, uncertaintyGrowthKmPerHour = 8, includeMissedFrames = true): number {
  const confidenceFactor = cell.trackingConfidence === 'HIGH' ? 0.7 : cell.trackingConfidence === 'MEDIUM' ? 1 : 1.5;
  return Math.max(2, uncertaintyGrowthKmPerHour * (minutes / 60) * confidenceFactor + (includeMissedFrames ? cell.missedFrameCount * 3 : 0));
}

/** Posición cinemática (rumbo y velocidad constantes) de la celda dentro de `minutes`. */
export function projectCellPosition(cell: TrackedCell, minutes: number): GeoPoint {
  const speed = cell.speedKmH ?? 0;
  return cell.bearingDeg === null || speed === 0
    ? { ...cell.positionGeo }
    : calculateDestination(cell.positionGeo, cell.bearingDeg, speed * (minutes / 60));
}

export function projectCellTrajectory(cell: TrackedCell, horizons: readonly ProjectionHorizonMinutes[] = [15, 30, 45], uncertaintyGrowthKmPerHour = 8): CellProjection {
  const positions = horizons.map((minutes) => ({
    minutes,
    center: projectCellPosition(cell, minutes),
    radiusKm: uncertaintyRadiusKm(cell, minutes, uncertaintyGrowthKmPerHour),
  }));
  return { cellId: cell.cellId, positions };
}
