import { calculateDistanceKm, type GeoPoint } from '../geography';
import type { TrackedCell } from '../tracking/CellTracker';
import { projectCellTrajectory, type CellProjection } from './TrajectoryProjector';

export type AlertRiskLevel = 'NONE' | 'LOW' | 'MODERATE' | 'HIGH' | 'CRITICAL';
export type MovementTrend = 'APPROACHING' | 'RECEDING' | 'STATIONARY' | 'UNKNOWN';
export interface CellAlert { cellId: string; risk: AlertRiskLevel; movement: MovementTrend; confidence: TrackedCell['trackingConfidence']; projection: CellProjection; reasons: string[]; evaluatedAtUtc: string; }
export interface AlertEngineConfig { referencePoint: GeoPoint; cooldownMinutes: number; minConfidence: TrackedCell['trackingConfidence']; minDbz: number; highDbz: number; criticalDbz: number; nearRadiusKm: number; }
export const DEFAULT_ALERT_CONFIG: AlertEngineConfig = { referencePoint: { lat: -34, lon: -68 }, cooldownMinutes: 15, minConfidence: 'LOW', minDbz: 35, highDbz: 45, criticalDbz: 60, nearRadiusKm: 100 };
const CONFIDENCE_RANK = { LOW: 0, MEDIUM: 1, HIGH: 2 } as const;
const RISK_RANK: Record<AlertRiskLevel, number> = { NONE: 0, LOW: 1, MODERATE: 2, HIGH: 3, CRITICAL: 4 };

export class AlertEngine {
  private readonly config: AlertEngineConfig;
  private readonly lastNotified = new Map<string, number>();
  constructor(config: Partial<AlertEngineConfig> = {}) { this.config = { ...DEFAULT_ALERT_CONFIG, ...config }; }
  resetCooldowns(): void { this.lastNotified.clear(); }
  evaluate(cells: readonly TrackedCell[], options: { now?: Date; radarFresh?: boolean } = {}): CellAlert[] {
    const now = options.now ?? new Date();
    return cells.map((cell) => this.evaluateCell(cell, now, options.radarFresh ?? true));
  }
  evaluateCell(cell: TrackedCell, now = new Date(), radarFresh = true): CellAlert {
    const projection = projectCellTrajectory(cell);
    const distNow = calculateDistanceKm(cell.positionGeo, this.config.referencePoint);
    const distFuture = calculateDistanceKm(projection.positions[2]!.center, this.config.referencePoint);
    const movement: MovementTrend = cell.speedKmH === null ? 'UNKNOWN' : cell.isStationary || Math.abs(distNow - distFuture) < 1 ? 'STATIONARY' : distFuture < distNow ? 'APPROACHING' : 'RECEDING';
    const eligible = radarFresh && cell.lifecycleState !== 'COASTED' && CONFIDENCE_RANK[cell.trackingConfidence] >= CONFIDENCE_RANK[this.config.minConfidence];
    const dbz = cell.currentCore.maxDbz;
    let risk: AlertRiskLevel = 'NONE';
    if (eligible && dbz >= this.config.minDbz) {
      risk = dbz >= this.config.criticalDbz ? 'CRITICAL' : dbz >= this.config.highDbz ? 'HIGH' : 'MODERATE';
      if (movement === 'RECEDING' && risk !== 'CRITICAL') risk = risk === 'HIGH' ? 'MODERATE' : 'LOW';
      if (distNow > this.config.nearRadiusKm && risk !== 'CRITICAL') risk = risk === 'HIGH' ? 'MODERATE' : 'LOW';
    }
    const reasons: string[] = [];
    if (!radarFresh) reasons.push('Datos de radar vencidos: alerta meteorológica inhibida.');
    if (cell.lifecycleState === 'COASTED') reasons.push('Celda sin detección directa en el último cuadro.');
    if (!eligible && radarFresh) reasons.push(`Confianza de tracking insuficiente (${cell.trackingConfidence}).`);
    if (dbz >= this.config.minDbz) reasons.push(`Núcleo de ${dbz} dBZ.`);
    if (movement !== 'UNKNOWN') reasons.push(movement === 'APPROACHING' ? 'Trayectoria hacia el punto de referencia.' : movement === 'RECEDING' ? 'Trayectoria alejándose del punto de referencia.' : 'Sin acercamiento o alejamiento significativo.');
    return { cellId: cell.cellId, risk, movement, confidence: cell.trackingConfidence, projection, reasons, evaluatedAtUtc: now.toISOString() };
  }
  shouldNotify(alert: CellAlert, now = new Date()): boolean {
    if (alert.risk === 'NONE') return false;
    const nowMs = now.getTime();
    const last = this.lastNotified.get(alert.cellId);
    if (last !== undefined && nowMs - last < this.config.cooldownMinutes * 60_000) return false;
    this.lastNotified.set(alert.cellId, nowMs);
    return true;
  }
  getRiskRank(risk: AlertRiskLevel): number { return RISK_RANK[risk]; }
}
