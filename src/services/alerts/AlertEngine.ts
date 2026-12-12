import { calculateDistanceKm, isPointInBounds, type GeoPoint } from '../geography';
import type { TrackedCell } from '../tracking/CellTracker';
import { IMPACT_HORIZON_MINUTES, projectCellPosition, projectCellTrajectory, uncertaintyRadiusKm, type CellProjection } from './TrajectoryProjector';

export type AlertRiskLevel = 'NONE' | 'LOW' | 'MODERATE' | 'HIGH' | 'CRITICAL';
export type MovementTrend = 'APPROACHING' | 'RECEDING' | 'STATIONARY' | 'UNKNOWN';
export type ProximityStatus = 'OVER_AREA' | 'APPROACHING' | 'RECEDING' | 'NEARBY' | 'OUTSIDE' | 'UNKNOWN';
export type HailSignal = 'POTENTIAL' | 'INSUFFICIENT' | 'NONE';
export interface CellAlert { cellId: string; risk: AlertRiskLevel; hailSignal: HailSignal; movement: MovementTrend; proximity: ProximityStatus; distanceToTargetKm: number | null; etaMinutes: number | null; confidence: TrackedCell['trackingConfidence']; projection: CellProjection; reasons: string[]; evaluatedAtUtc: string; }
export interface AlertEngineConfig { referencePoint: GeoPoint; cooldownMinutes: number; minConfidence: TrackedCell['trackingConfidence']; minDbz: number; highDbz: number; criticalDbz: number; hailPotentialDbz: number; hailMinObservations: number; nearRadiusKm: number; impactRadiusKm: number; }
export const DEFAULT_ALERT_CONFIG: AlertEngineConfig = { referencePoint: { lat: -34, lon: -68 }, cooldownMinutes: 15, minConfidence: 'LOW', minDbz: 35, highDbz: 45, criticalDbz: 60, hailPotentialDbz: 55, hailMinObservations: 3, nearRadiusKm: 60, impactRadiusKm: 10 };
const CONFIDENCE_RANK = { LOW: 0, MEDIUM: 1, HIGH: 2 } as const;
const RISK_RANK: Record<AlertRiskLevel, number> = { NONE: 0, LOW: 1, MODERATE: 2, HIGH: 3, CRITICAL: 4 };

/** Potencial de granizo relevante para el usuario: sobre su zona o con trayectoria que alcanza su ubicación. */
export function isHailActionable(alert: Pick<CellAlert, 'hailSignal' | 'proximity'>, signal: HailSignal = 'POTENTIAL'): boolean {
  return alert.hailSignal === signal && (alert.proximity === 'OVER_AREA' || alert.proximity === 'APPROACHING');
}

/** Por debajo de esta velocidad una celda se trata como casi estacionaria: no se estima llegada ni se dibuja trayectoria. */
export const MIN_APPROACH_SPEED_KMH = 8;

export class AlertEngine {
  private readonly config: AlertEngineConfig;
  private readonly lastNotified = new Map<string, number>();
  constructor(config: Partial<AlertEngineConfig> = {}) { this.config = { ...DEFAULT_ALERT_CONFIG, ...config }; }
  resetCooldowns(): void { this.lastNotified.clear(); }
  evaluate(cells: readonly TrackedCell[], options: { now?: Date; radarFresh?: boolean; referencePoint?: GeoPoint | null; referenceAccuracyKm?: number } = {}): CellAlert[] {
    const now = options.now ?? new Date();
    const target = options.referencePoint === undefined ? this.config.referencePoint : options.referencePoint;
    return cells.map((cell) => this.evaluateCell(cell, now, options.radarFresh ?? true, target, options.referenceAccuracyKm ?? 0));
  }
  evaluateCell(cell: TrackedCell, now = new Date(), radarFresh = true, referencePoint: GeoPoint | null = this.config.referencePoint, referenceAccuracyKm = 0): CellAlert {
    const projection = projectCellTrajectory(cell);
    const distNow = referencePoint ? calculateDistanceKm(cell.positionGeo, referencePoint) : null;
    const furthestProjection = projection.positions.at(-1)!;
    const distFuture = referencePoint ? calculateDistanceKm(furthestProjection.center, referencePoint) : null;
    const movement: MovementTrend = distNow === null || distFuture === null || cell.speedKmH === null ? 'UNKNOWN' : cell.isStationary || cell.speedKmH < MIN_APPROACH_SPEED_KMH || Math.abs(distNow - distFuture) < 1 ? 'STATIONARY' : distFuture < distNow ? 'APPROACHING' : 'RECEDING';
    const effectiveCellRadiusKm = Math.max(2, Math.sqrt(Math.max(0, cell.currentCore.areaKm2) / Math.PI));
    const overlapsCurrentArea = referencePoint !== null && (isPointInBounds(referencePoint, cell.currentCore.bboxGeo) || (distNow !== null && distNow <= effectiveCellRadiusKm + Math.max(0, referenceAccuracyKm)));
    const accuracyKm = Math.max(0, referenceAccuracyKm);
    // ETA solo si la trayectoria realmente entra al radio de impacto dentro del horizonte; sin extrapolaciones lineales.
    // La tolerancia por incertidumbre está acotada (la mitad del radio de impacto) y no incluye la penalización por cuadros perdidos:
    // de lo contrario una celda casi quieta o mal seguida "llegaría" solo porque su incertidumbre crece.
    const toleranceCapKm = this.config.impactRadiusKm / 2;
    let etaMinutes: number | null = null;
    if (referencePoint !== null && movement === 'APPROACHING' && cell.lifecycleState !== 'COASTED') {
      for (let minutes = 1; minutes <= IMPACT_HORIZON_MINUTES; minutes += 1) {
        const toleranceKm = Math.min(toleranceCapKm, uncertaintyRadiusKm(cell, minutes, 8, false));
        if (calculateDistanceKm(projectCellPosition(cell, minutes), referencePoint) <= this.config.impactRadiusKm + toleranceKm + accuracyKm) { etaMinutes = minutes; break; }
      }
    }
    const entersProjectedArea = etaMinutes !== null;
    const proximity: ProximityStatus = !radarFresh || referencePoint === null ? 'UNKNOWN'
      : overlapsCurrentArea ? 'OVER_AREA'
      : entersProjectedArea ? 'APPROACHING'
      : movement === 'RECEDING' ? 'RECEDING'
      : distNow! <= this.config.nearRadiusKm ? 'NEARBY' : 'OUTSIDE';
    if (proximity !== 'APPROACHING') etaMinutes = null;
    const eligible = radarFresh && cell.lifecycleState !== 'COASTED' && CONFIDENCE_RANK[cell.trackingConfidence] >= CONFIDENCE_RANK[this.config.minConfidence];
    const dbz = cell.currentCore.maxDbz;
    const hailDataReady = radarFresh && cell.lifecycleState !== 'COASTED' && cell.history.length >= this.config.hailMinObservations && CONFIDENCE_RANK[cell.trackingConfidence] >= CONFIDENCE_RANK.MEDIUM;
    const hailSignal: HailSignal = dbz >= this.config.hailPotentialDbz
      ? hailDataReady ? 'POTENTIAL' : 'INSUFFICIENT'
      : 'NONE';
    let risk: AlertRiskLevel = 'NONE';
    if (eligible && dbz >= this.config.minDbz) {
      risk = dbz >= this.config.criticalDbz ? 'CRITICAL' : dbz >= this.config.highDbz ? 'HIGH' : 'MODERATE';
      if (referencePoint && proximity !== 'OVER_AREA' && movement === 'RECEDING' && risk !== 'CRITICAL') risk = risk === 'HIGH' ? 'MODERATE' : 'LOW';
      if (referencePoint && distNow !== null && distNow > this.config.nearRadiusKm && risk !== 'CRITICAL') risk = risk === 'HIGH' ? 'MODERATE' : 'LOW';
    }
    const reasons: string[] = [];
    if (!radarFresh) reasons.push('Datos de radar vencidos: alerta meteorológica inhibida.');
    if (cell.lifecycleState === 'COASTED') reasons.push('Celda sin detección directa en el último cuadro.');
    if (!eligible && radarFresh) reasons.push(`Confianza de tracking insuficiente (${cell.trackingConfidence}).`);
    if (dbz >= this.config.minDbz) reasons.push(`Núcleo de ${dbz} dBZ.`);
    if (hailSignal === 'POTENTIAL') reasons.push(`Reflectividad alta (${dbz} dBZ) persistente en ${cell.history.length} cuadros: señal compatible con potencial de granizo, no confirmación.`);
    else if (hailSignal === 'INSUFFICIENT') reasons.push(`Se observan ${dbz} dBZ, pero faltan cuadros o confianza suficientes para valorar potencial de granizo.`);
    if (proximity === 'OVER_AREA') reasons.push('El área detectada coincide con la ubicación seleccionada.');
    else if (proximity === 'APPROACHING') reasons.push(`La celda se dirige hacia la ubicación y está dentro del radio de aviso de ${this.config.nearRadiusKm} km o alcanza el radio de impacto proyectado.`);
    else if (proximity === 'RECEDING') reasons.push('La celda se desplaza alejándose de la ubicación seleccionada.');
    else if (referencePoint === null) reasons.push('Ubica tu punto para evaluar si la tormenta se acerca a tu zona.');
    return { cellId: cell.cellId, risk, hailSignal, movement, proximity, distanceToTargetKm: distNow, etaMinutes, confidence: cell.trackingConfidence, projection, reasons, evaluatedAtUtc: now.toISOString() };
  }
  shouldNotify(alert: CellAlert, category: 'APPROACH' | 'HAIL' = 'APPROACH', now = new Date()): boolean {
    if (category === 'APPROACH' && alert.proximity !== 'OVER_AREA' && alert.proximity !== 'APPROACHING') return false;
    if (category === 'HAIL' && !isHailActionable(alert)) return false;
    const nowMs = now.getTime();
    const key = `${alert.cellId}:${category}`;
    const last = this.lastNotified.get(key);
    if (last !== undefined && nowMs - last < this.config.cooldownMinutes * 60_000) return false;
    this.lastNotified.set(key, nowMs);
    return true;
  }
  getRiskRank(risk: AlertRiskLevel): number { return RISK_RANK[risk]; }
}
