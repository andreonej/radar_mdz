import {
  bearingToCardinalEs,
  calculateBearing,
  calculateDestination,
  calculateDistanceKm,
  type GeoPoint,
} from '../geography';
import type { DetectedStormCore, ProcessedRadarFrame } from '../processor/ImageProcessor';

export type CellLifecycleState =
  | 'NEW'
  | 'TRACKED'
  | 'SPLIT_CHILD'
  | 'MERGED'
  | 'COASTED'
  | 'DISSIPATED';

export type IntensityTrend = 'INTENSIFYING' | 'STABLE' | 'WEAKENING';
export type AreaTrend = 'GROWING' | 'STABLE' | 'SHRINKING';
export type TrackingConfidenceLevel = 'HIGH' | 'MEDIUM' | 'LOW';

export interface CellObservation {
  frameId: string;
  timestampUtc: string;
  centroidPx: { x: number; y: number };
  centroidGeo: GeoPoint;
  areaKm2: number;
  pixelCount: number;
  maxDbz: number;
  meanDbz: number;
}

export interface TrackedCell {
  cellId: string;
  lifecycleState: CellLifecycleState;
  lifecycleReason: string;
  firstSeenUtc: string;
  lastSeenUtc: string;
  observationCount: number;
  missedFrameCount: number;
  parentCellId: string | null;
  mergedFromCellIds: string[];
  /** Estado actual del núcleo detectado (última observación real) */
  currentCore: DetectedStormCore;
  /** Posición estimada actual (igual a currentCore.centroidGeo salvo si está en coasting) */
  positionGeo: GeoPoint;
  speedKmH: number | null;
  bearingDeg: number | null;
  directionLabel: string;
  isStationary: boolean;
  intensityTrend: IntensityTrend;
  maxDbzDelta: number;
  areaTrend: AreaTrend;
  areaChangePct: number;
  confidenceScore: number;
  trackingConfidence: TrackingConfidenceLevel;
  ambiguityReasons: string[];
  history: CellObservation[];
}

export interface CellTerminationEvent {
  cellId: string;
  timestampUtc: string;
  cause: 'MERGED' | 'DISSIPATED';
  targetCellId?: string;
  reason: string;
}

export interface TrackingFrameSnapshot {
  frameId: string;
  timestampUtc: string;
  elapsedMinutesFromPrev: number | null;
  activeCells: TrackedCell[];
  terminatedCells: CellTerminationEvent[];
}

export interface CellTrackerConfig {
  /** Velocidad máxima plausible de desplazamiento en km/h para acotar búsqueda */
  maxStormSpeedKmH: number;
  /** Radio base de tolerancia en km aún cuando dt es pequeño */
  baseSearchRadiusKm: number;
  /** Tiempo máximo en minutos para mantener una celda perdida (coasting) antes de marcar DISSIPATED */
  maxCoastMinutes: number;
  /** Umbral debajo del cual se considera celda estacionaria (km/h) */
  stationarySpeedKmH: number;
  /** Velocidad máxima (km/h) para confiar en el vector de movimiento; por encima se descarta como reconfiguración de núcleo */
  maxReliableSpeedKmH: number;
  /** Score mínimo [0..1] para aceptar una asociación 1-a-1 */
  minMatchScore: number;
  /** Margen de ambigüedad entre mejor y segundo mejor candidato */
  ambiguityScoreMargin: number;
  /** Cantidad máxima de observaciones retenidas en historial por celda */
  maxHistoryLength: number;
}

export const DEFAULT_TRACKER_CONFIG: CellTrackerConfig = {
  maxStormSpeedKmH: 130,
  baseSearchRadiusKm: 5,
  maxCoastMinutes: 8,
  stationarySpeedKmH: 3,
  maxReliableSpeedKmH: 90,
  minMatchScore: 0.36,
  ambiguityScoreMargin: 0.08,
  maxHistoryLength: 15,
};

interface InternalTrackState {
  cell: TrackedCell;
  pixelSet: Set<number>;
  lastMatchScore: number;
  terminated: boolean;
}

interface CandidateMatch {
  trackIdx: number;
  detIdx: number;
  score: number;
  overlapRatio: number;
  distanceKm: number;
  predictedDistanceKm: number;
}

function toEpochMs(isoUtc: string): number {
  const ms = Date.parse(isoUtc);
  if (!Number.isFinite(ms)) {
    throw new Error(`Timestamp UTC inválido en tracking: "${isoUtc}"`);
  }
  return ms;
}

function computeAspectRatio(core: DetectedStormCore): number {
  const w = Math.max(1, core.bboxPx.maxX - core.bboxPx.minX + 1);
  const h = Math.max(1, core.bboxPx.maxY - core.bboxPx.minY + 1);
  return w / h;
}

function computeCompactness(core: DetectedStormCore): number {
  const w = Math.max(1, core.bboxPx.maxX - core.bboxPx.minX + 1);
  const h = Math.max(1, core.bboxPx.maxY - core.bboxPx.minY + 1);
  return Math.min(1, core.pixelCount / (w * h));
}

function computePixelOverlap(setA: Set<number>, indicesB: number[]): {
  iou: number;
  containmentA: number;
  containmentB: number;
} {
  if (setA.size === 0 || indicesB.length === 0) {
    return { iou: 0, containmentA: 0, containmentB: 0 };
  }
  let intersection = 0;
  for (let i = 0; i < indicesB.length; i++) {
    if (setA.has(indicesB[i]!)) {
      intersection++;
    }
  }
  if (intersection === 0) {
    return { iou: 0, containmentA: 0, containmentB: 0 };
  }
  const union = setA.size + indicesB.length - intersection;
  return {
    iou: union > 0 ? intersection / union : 0,
    containmentA: intersection / setA.size,
    containmentB: intersection / indicesB.length,
  };
}

function predictTrackPosition(track: TrackedCell, dtHours: number): GeoPoint {
  if (
    track.speedKmH === null ||
    track.bearingDeg === null ||
    track.speedKmH < 1 ||
    dtHours <= 0
  ) {
    return track.currentCore.centroidGeo;
  }
  return calculateDestination(track.currentCore.centroidGeo, track.bearingDeg, track.speedKmH * dtHours);
}

function scorePair(
  trackState: InternalTrackState,
  det: DetectedStormCore,
  dtHours: number,
  cfg: CellTrackerConfig
): CandidateMatch | null {
  const prev = trackState.cell;
  const maxRadiusKm = cfg.baseSearchRadiusKm + cfg.maxStormSpeedKmH * Math.max(0, dtHours);

  const rawDistKm = calculateDistanceKm(prev.currentCore.centroidGeo, det.centroidGeo);
  const predictedPos = predictTrackPosition(prev, dtHours);
  const predDistKm = calculateDistanceKm(predictedPos, det.centroidGeo);

  const effectiveDistKm = prev.speedKmH !== null ? Math.min(rawDistKm, predDistKm) : rawDistKm;
  const overlap = computePixelOverlap(trackState.pixelSet, det.pixelIndices);

  if (effectiveDistKm > maxRadiusKm && overlap.iou === 0) {
    return null;
  }

  // 1. Distancia (prioriza posición predicha si existe vector previo)
  const distNorm = Math.max(0, 1 - effectiveDistKm / maxRadiusKm);

  // 2. Superposición espacial (IoU o contención ante splits/merges)
  const overlapScore = Math.max(overlap.iou, 0.7 * Math.max(overlap.containmentA, overlap.containmentB));

  // 3. Similitud de tamaño
  const minArea = Math.min(prev.currentCore.areaKm2, det.areaKm2);
  const maxArea = Math.max(prev.currentCore.areaKm2, det.areaKm2);
  const sizeScore = maxArea > 0 ? minArea / maxArea : 0;

  // 4. Similitud de forma (relación de aspecto y compacidad)
  const arA = computeAspectRatio(prev.currentCore);
  const arB = computeAspectRatio(det);
  const aspectScore = Math.min(arA, arB) / Math.max(arA, arB);
  const compScore = 1 - Math.abs(computeCompactness(prev.currentCore) - computeCompactness(det));
  const shapeScore = 0.6 * aspectScore + 0.4 * compScore;

  // 5. Similitud de intensidad dBZ
  const dbzDiff = Math.abs(prev.currentCore.maxDbz - det.maxDbz);
  const intensityScore = Math.max(0, 1 - dbzDiff / 20);

  // 6. Coherencia con movimiento anterior
  let motionScore = 0.5;
  if (prev.speedKmH !== null && prev.bearingDeg !== null && dtHours > 0) {
    const stepSpeed = rawDistKm / dtHours;
    if (prev.speedKmH < cfg.stationarySpeedKmH && stepSpeed < cfg.stationarySpeedKmH * 2) {
      motionScore = 0.9;
    } else if (rawDistKm >= 0.5) {
      const stepBearing = calculateBearing(prev.currentCore.centroidGeo, det.centroidGeo);
      let angleDiff = Math.abs(stepBearing - prev.bearingDeg);
      if (angleDiff > 180) angleDiff = 360 - angleDiff;
      const dirConsistency = Math.max(0, 1 - angleDiff / 120);
      const predProximity = Math.max(0, 1 - predDistKm / maxRadiusKm);
      motionScore = 0.6 * dirConsistency + 0.4 * predProximity;
    } else {
      motionScore = 0.4;
    }
  }

  const totalScore =
    0.30 * distNorm +
    0.22 * overlapScore +
    0.16 * sizeScore +
    0.10 * shapeScore +
    0.12 * intensityScore +
    0.10 * motionScore;

  return {
    trackIdx: -1,
    detIdx: -1,
    score: totalScore,
    overlapRatio: Math.max(overlap.iou, overlap.containmentA, overlap.containmentB),
    distanceKm: rawDistKm,
    predictedDistanceKm: predDistKm,
  };
}

export interface SmoothedKinematics {
  speedKmH: number | null;
  bearingDeg: number | null;
  directionLabel: string;
  isStationary: boolean;
  /** Motivo por el que el vector se descartó (velocidad/rumbo no fiables); null si es fiable o no aplica. */
  unreliableReason: string | null;
}

/** Ventana de observaciones recientes usadas para estimar el movimiento. */
const KINEMATICS_WINDOW = 6;
/** Eficiencia mínima de trayectoria (|desplazamiento neto| / recorrido total) para aceptar el rumbo. */
const MIN_PATH_EFFICIENCY = 0.3;

function median(values: number[]): number {
  const sorted = [...values].sort((x, y) => x - y);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * Velocidad y rumbo robustos: mediana de las velocidades paso a paso en una ventana reciente.
 * Un salto aislado del centroide (por reconfiguración del núcleo) no domina el resultado, y los vectores
 * implausibles o erráticos se descartan en vez de proyectarse.
 */
export function computeSmoothedKinematics(
  history: CellObservation[],
  stationarySpeedKmH: number,
  maxReliableSpeedKmH: number = DEFAULT_TRACKER_CONFIG.maxReliableSpeedKmH
): SmoothedKinematics {
  if (history.length < 2) {
    return { speedKmH: null, bearingDeg: null, directionLabel: 'Sin vector (1 frame)', isStationary: false, unreliableReason: null };
  }

  const window = history.slice(-KINEMATICS_WINDOW);
  const eastKmH: number[] = [];
  const northKmH: number[] = [];
  let pathKm = 0;
  let netEastKm = 0;
  let netNorthKm = 0;
  for (let i = 1; i < window.length; i += 1) {
    const from = window[i - 1]!;
    const to = window[i]!;
    const dtHours = (toEpochMs(to.timestampUtc) - toEpochMs(from.timestampUtc)) / 3_600_000;
    if (dtHours <= 0) continue;
    const distKm = calculateDistanceKm(from.centroidGeo, to.centroidGeo);
    const bearingRad = (calculateBearing(from.centroidGeo, to.centroidGeo) * Math.PI) / 180;
    const eastKm = distKm * Math.sin(bearingRad);
    const northKm = distKm * Math.cos(bearingRad);
    eastKmH.push(eastKm / dtHours);
    northKmH.push(northKm / dtHours);
    pathKm += distKm;
    netEastKm += eastKm;
    netNorthKm += northKm;
  }

  if (eastKmH.length === 0) {
    return { speedKmH: null, bearingDeg: null, directionLabel: 'Intervalo temporal inválido', isStationary: false, unreliableReason: null };
  }

  const medEast = median(eastKmH);
  const medNorth = median(northKmH);
  const speedKmH = Math.hypot(medEast, medNorth);
  const netDistKm = Math.hypot(netEastKm, netNorthKm);

  if (speedKmH < stationarySpeedKmH || netDistKm < 0.25) {
    return { speedKmH, bearingDeg: null, directionLabel: 'Estacionaria', isStationary: true, unreliableReason: null };
  }

  const unreliable = (reason: string): SmoothedKinematics => ({
    speedKmH: null, bearingDeg: null, directionLabel: 'Sin vector fiable', isStationary: false, unreliableReason: reason,
  });
  if (speedKmH > maxReliableSpeedKmH) {
    return unreliable(`Velocidad aparente de ${Math.round(speedKmH)} km/h descartada (posible reconfiguración de núcleo)`);
  }
  if (eastKmH.length >= 3 && pathKm > 0 && netDistKm / pathKm < MIN_PATH_EFFICIENCY) {
    return unreliable('Rumbo inconsistente entre cuadros consecutivos');
  }

  const bearingDeg = (Math.atan2(medEast, medNorth) * 180 / Math.PI + 360) % 360;
  return { speedKmH, bearingDeg, directionLabel: bearingToCardinalEs(bearingDeg), isStationary: false, unreliableReason: null };
}

function evaluateConfidence(params: {
  observationCount: number;
  missedFrameCount: number;
  matchScore: number;
  ambiguityReasons: string[];
  history: CellObservation[];
}): { score: number; level: TrackingConfidenceLevel } {
  const { observationCount, missedFrameCount, matchScore, ambiguityReasons, history } = params;

  let score = 0.25;
  // Más observaciones aumentan la confianza
  score += Math.min(0.4, (observationCount - 1) * 0.12);
  // Calidad de asociación multi-criterio
  score += Math.min(0.25, matchScore * 0.25);

  // Consistencia direccional si hay >= 3 puntos
  if (history.length >= 3) {
    const p0 = history[history.length - 3]!;
    const p1 = history[history.length - 2]!;
    const p2 = history[history.length - 1]!;
    const d1 = calculateDistanceKm(p0.centroidGeo, p1.centroidGeo);
    const d2 = calculateDistanceKm(p1.centroidGeo, p2.centroidGeo);
    if (d1 >= 0.5 && d2 >= 0.5) {
      let diff = Math.abs(
        calculateBearing(p0.centroidGeo, p1.centroidGeo) -
          calculateBearing(p1.centroidGeo, p2.centroidGeo)
      );
      if (diff > 180) diff = 360 - diff;
      if (diff <= 35) score += 0.1;
      else if (diff > 75) score -= 0.12;
    } else if (d1 < 0.5 && d2 < 0.5) {
      score += 0.08; // consistentemente estacionaria
    }
  }

  // Penalizaciones por gaps o ambigüedad
  score -= missedFrameCount * 0.12;
  score -= ambiguityReasons.length * 0.15;

  const clamped = Math.max(0.05, Math.min(1, score));
  let level: TrackingConfidenceLevel = 'LOW';
  if (observationCount >= 3 && clamped >= 0.7 && ambiguityReasons.length === 0) {
    level = 'HIGH';
  } else if (observationCount >= 2 && clamped >= 0.45) {
    level = 'MEDIUM';
  }

  return { score: clamped, level };
}

export class CellTracker {
  private readonly config: CellTrackerConfig;
  private tracks: InternalTrackState[] = [];
  private nextCellSeq = 1;
  private lastFrameTimeMs: number | null = null;

  constructor(config: Partial<CellTrackerConfig> = {}) {
    this.config = { ...DEFAULT_TRACKER_CONFIG, ...config };
  }

  private allocateCellId(): string {
    const id = `cell_${String(this.nextCellSeq).padStart(3, '0')}`;
    this.nextCellSeq++;
    return id;
  }

  reset(): void {
    this.tracks = [];
    this.nextCellSeq = 1;
    this.lastFrameTimeMs = null;
  }

  getActiveCells(): TrackedCell[] {
    return this.tracks.filter((t) => !t.terminated).map((t) => t.cell);
  }

  update(frame: ProcessedRadarFrame): TrackingFrameSnapshot {
    const frameTimeMs = toEpochMs(frame.timestampUtc);
    const elapsedMinutesFromPrev =
      this.lastFrameTimeMs !== null ? (frameTimeMs - this.lastFrameTimeMs) / 60_000 : null;

    if (this.lastFrameTimeMs !== null && frameTimeMs < this.lastFrameTimeMs) {
      throw new Error(
        `Frame fuera de orden cronológico: ${frame.timestampUtc} es anterior al último procesado.`
      );
    }

    const activeTracks = this.tracks.filter((t) => !t.terminated);
    const detections = frame.cells;
    const terminatedEvents: CellTerminationEvent[] = [];

    // Matriz de scores válidos entre cada track activo y cada detección actual
    const allMatches: CandidateMatch[] = [];
    for (let ti = 0; ti < activeTracks.length; ti++) {
      const ts = activeTracks[ti]!;
      const trackAgeSinceSeenHours = Math.max(
        1 / 3600,
        (frameTimeMs - toEpochMs(ts.cell.lastSeenUtc)) / 3_600_000
      );
      for (let di = 0; di < detections.length; di++) {
        const m = scorePair(ts, detections[di]!, trackAgeSinceSeenHours, this.config);
        if (m && m.score >= this.config.minMatchScore) {
          m.trackIdx = ti;
          m.detIdx = di;
          allMatches.push(m);
        }
      }
    }

    // Asignación greedy 1-a-1 ordenada por score descendente
    allMatches.sort((a, b) => b.score - a.score);
    const matchedTrackToDet = new Map<number, CandidateMatch>();
    const matchedDetToTrack = new Map<number, CandidateMatch>();

    for (const m of allMatches) {
      if (matchedTrackToDet.has(m.trackIdx) || matchedDetToTrack.has(m.detIdx)) {
        continue;
      }
      matchedTrackToDet.set(m.trackIdx, m);
      matchedDetToTrack.set(m.detIdx, m);
    }

    // Detectar ambigüedad en asignaciones 1-a-1 (competencia cercana)
    const ambiguityByDet = new Map<number, string[]>();
    for (const [detIdx, chosen] of matchedDetToTrack.entries()) {
      const runnersUp = allMatches.filter(
        (m) =>
          m.detIdx === detIdx &&
          m.trackIdx !== chosen.trackIdx &&
          chosen.score - m.score <= this.config.ambiguityScoreMargin
      );
      if (runnersUp.length > 0) {
        ambiguityByDet.set(detIdx, ['Asociación ambigua entre múltiples celdas candidatas']);
      }
    }

    // Detectar SPLITS: detecciones no asignadas que solapan o están muy cerca de un track ya asignado
    const splitParentsByDet = new Map<number, { parentTrackIdx: number; score: number }>();
    for (let di = 0; di < detections.length; di++) {
      if (matchedDetToTrack.has(di)) continue;
      let bestParent: { parentTrackIdx: number; score: number } | null = null;
      for (const m of allMatches) {
        if (m.detIdx !== di) continue;
        // El track padre fue asignado a otro hijo, pero también cubre o origina esta detección
        if (matchedTrackToDet.has(m.trackIdx) && (m.overlapRatio >= 0.08 || m.distanceKm <= 12)) {
          if (!bestParent || m.score > bestParent.score) {
            bestParent = { parentTrackIdx: m.trackIdx, score: m.score };
          }
        }
      }
      if (bestParent) {
        splitParentsByDet.set(di, bestParent);
      }
    }

    // Detectar MERGES: tracks no asignados que convergen/solapan hacia una detección ya reclamada
    const mergedTrackIntoDet = new Map<number, number>();
    for (let ti = 0; ti < activeTracks.length; ti++) {
      if (matchedTrackToDet.has(ti)) continue;
      let bestMerge: { detIdx: number; score: number } | null = null;
      for (const m of allMatches) {
        if (m.trackIdx !== ti) continue;
        if (matchedDetToTrack.has(m.detIdx) && (m.overlapRatio >= 0.08 || m.distanceKm <= 12)) {
          if (!bestMerge || m.score > bestMerge.score) {
            bestMerge = { detIdx: m.detIdx, score: m.score };
          }
        }
      }
      if (bestMerge) {
        mergedTrackIntoDet.set(ti, bestMerge.detIdx);
      }
    }

    const nextTracks: InternalTrackState[] = [];

    // 1. Actualizar tracks emparejados 1-a-1
    for (const [ti, match] of matchedTrackToDet.entries()) {
      const prevState = activeTracks[ti]!;
      const prevCell = prevState.cell;
      const det = detections[match.detIdx]!;

      const mergedChildren: string[] = [];
      for (const [mTi, mDi] of mergedTrackIntoDet.entries()) {
        if (mDi === match.detIdx) {
          const absorbed = activeTracks[mTi]!;
          mergedChildren.push(absorbed.cell.cellId);
          terminatedEvents.push({
            cellId: absorbed.cell.cellId,
            timestampUtc: frame.timestampUtc,
            cause: 'MERGED',
            targetCellId: prevCell.cellId,
            reason: `Celda ${absorbed.cell.cellId} fusionada con ${prevCell.cellId}`,
          });
        }
      }

      const obs: CellObservation = {
        frameId: frame.frameId,
        timestampUtc: frame.timestampUtc,
        centroidPx: det.centroidPx,
        centroidGeo: det.centroidGeo,
        areaKm2: det.areaKm2,
        pixelCount: det.pixelCount,
        maxDbz: det.maxDbz,
        meanDbz: det.meanDbz,
      };
      const newHistory = [...prevCell.history, obs].slice(-this.config.maxHistoryLength);
      const kin = computeSmoothedKinematics(newHistory, this.config.stationarySpeedKmH, this.config.maxReliableSpeedKmH);

      const trendAnchor = newHistory[Math.max(0, newHistory.length - 4)] ?? obs;
      const maxDbzDelta = det.maxDbz - trendAnchor.maxDbz;
      const intensityTrend: IntensityTrend =
        maxDbzDelta >= 2 ? 'INTENSIFYING' : maxDbzDelta <= -2 ? 'WEAKENING' : 'STABLE';

      const areaChangePct =
        trendAnchor.areaKm2 > 0
          ? ((det.areaKm2 - trendAnchor.areaKm2) / trendAnchor.areaKm2) * 100
          : 0;
      const areaTrend: AreaTrend =
        areaChangePct >= 15 ? 'GROWING' : areaChangePct <= -15 ? 'SHRINKING' : 'STABLE';

      const ambiguities = [...(ambiguityByDet.get(match.detIdx) ?? [])];
      const gapMinutes = (frameTimeMs - toEpochMs(prevCell.lastSeenUtc)) / 60_000;
      if (gapMinutes > 4.5) {
        ambiguities.push(`Salto temporal de ${gapMinutes.toFixed(1)} min entre detecciones`);
      }
      if (kin.unreliableReason !== null) {
        ambiguities.push(kin.unreliableReason);
      }
      if (mergedChildren.length > 0) {
        ambiguities.push(`Fusión con celda(s): ${mergedChildren.join(', ')}`);
      }

      const didSplitFromThis = Array.from(splitParentsByDet.values()).some(
        (sp) => sp.parentTrackIdx === ti
      );
      if (didSplitFromThis) {
        ambiguities.push('División de núcleo detectada en este cuadro');
      }

      const conf = evaluateConfidence({
        observationCount: prevCell.observationCount + 1,
        missedFrameCount: 0,
        matchScore: match.score,
        ambiguityReasons: ambiguities,
        history: newHistory,
      });

      const lifecycleReason =
        mergedChildren.length > 0
          ? `Continuidad de celda con fusión desde ${mergedChildren.join(', ')}`
          : gapMinutes > 4.5
            ? `Reasociada tras hueco temporal (${gapMinutes.toFixed(1)} min)`
            : 'Seguimiento continuo frame a frame';

      nextTracks.push({
        cell: {
          cellId: prevCell.cellId,
          lifecycleState: 'TRACKED',
          lifecycleReason,
          firstSeenUtc: prevCell.firstSeenUtc,
          lastSeenUtc: frame.timestampUtc,
          observationCount: prevCell.observationCount + 1,
          missedFrameCount: 0,
          parentCellId: prevCell.parentCellId,
          mergedFromCellIds: [...prevCell.mergedFromCellIds, ...mergedChildren],
          currentCore: det,
          positionGeo: det.centroidGeo,
          speedKmH: kin.speedKmH,
          bearingDeg: kin.bearingDeg,
          directionLabel: kin.directionLabel,
          isStationary: kin.isStationary,
          intensityTrend,
          maxDbzDelta,
          areaTrend,
          areaChangePct,
          confidenceScore: conf.score,
          trackingConfidence: conf.level,
          ambiguityReasons: ambiguities,
          history: newHistory,
        },
        pixelSet: new Set(det.pixelIndices),
        lastMatchScore: match.score,
        terminated: false,
      });
    }

    // 2. Crear nuevas celdas (o hijas de SPLIT) para detecciones no asignadas
    for (let di = 0; di < detections.length; di++) {
      if (matchedDetToTrack.has(di)) continue;
      const det = detections[di]!;
      const splitInfo = splitParentsByDet.get(di);
      const parentTrack = splitInfo ? activeTracks[splitInfo.parentTrackIdx]?.cell : undefined;

      const cellId = this.allocateCellId();
      const obs: CellObservation = {
        frameId: frame.frameId,
        timestampUtc: frame.timestampUtc,
        centroidPx: det.centroidPx,
        centroidGeo: det.centroidGeo,
        areaKm2: det.areaKm2,
        pixelCount: det.pixelCount,
        maxDbz: det.maxDbz,
        meanDbz: det.meanDbz,
      };

      const isSplit = Boolean(parentTrack);
      const ambiguities = isSplit
        ? [`Celda originada por división de ${parentTrack!.cellId}`]
        : ['Primera detección (sin trayectoria previa)'];

      nextTracks.push({
        cell: {
          cellId,
          lifecycleState: isSplit ? 'SPLIT_CHILD' : 'NEW',
          lifecycleReason: isSplit
            ? `División desde ${parentTrack!.cellId}`
            : 'Nueva celda detectada',
          firstSeenUtc: frame.timestampUtc,
          lastSeenUtc: frame.timestampUtc,
          observationCount: 1,
          missedFrameCount: 0,
          parentCellId: parentTrack ? parentTrack.cellId : null,
          mergedFromCellIds: [],
          currentCore: det,
          positionGeo: det.centroidGeo,
          speedKmH: null,
          bearingDeg: null,
          directionLabel: 'Sin vector (1 frame)',
          isStationary: false,
          intensityTrend: 'STABLE',
          maxDbzDelta: 0,
          areaTrend: 'STABLE',
          areaChangePct: 0,
          confidenceScore: 0.25,
          trackingConfidence: 'LOW',
          ambiguityReasons: ambiguities,
          history: [obs],
        },
        pixelSet: new Set(det.pixelIndices),
        lastMatchScore: splitInfo?.score ?? 0,
        terminated: false,
      });
    }

    // 3. Mantener tracks no emparejados y no absorbidos en coasting hasta maxCoastMinutes
    for (let ti = 0; ti < activeTracks.length; ti++) {
      if (matchedTrackToDet.has(ti) || mergedTrackIntoDet.has(ti)) continue;
      const prevState = activeTracks[ti]!;
      const prevCell = prevState.cell;
      const ageSinceLastSeenMin = (frameTimeMs - toEpochMs(prevCell.lastSeenUtc)) / 60_000;

      if (ageSinceLastSeenMin > this.config.maxCoastMinutes) {
        terminatedEvents.push({
          cellId: prevCell.cellId,
          timestampUtc: frame.timestampUtc,
          cause: 'DISSIPATED',
          reason: `Sin detecciones durante ${ageSinceLastSeenMin.toFixed(1)} min (supera límite de ${this.config.maxCoastMinutes} min)`,
        });
        continue;
      }

      const missedCount = prevCell.missedFrameCount + 1;
      const dtHours = ageSinceLastSeenMin / 60;
      const coastedPos = predictTrackPosition(prevCell, dtHours);
      const ambiguities = [
        ...prevCell.ambiguityReasons,
        `Sin detección directa en cuadro actual (${missedCount} faltante/s)`,
      ];
      const conf = evaluateConfidence({
        observationCount: prevCell.observationCount,
        missedFrameCount: missedCount,
        matchScore: prevState.lastMatchScore,
        ambiguityReasons: ambiguities,
        history: prevCell.history,
      });

      nextTracks.push({
        cell: {
          ...prevCell,
          lifecycleState: 'COASTED',
          lifecycleReason: `Celda mantenida temporalmente tras ${missedCount} cuadro(s) sin detección`,
          missedFrameCount: missedCount,
          positionGeo: coastedPos,
          confidenceScore: conf.score,
          trackingConfidence: conf.level,
          ambiguityReasons: ambiguities,
        },
        pixelSet: prevState.pixelSet,
        lastMatchScore: prevState.lastMatchScore,
        terminated: false,
      });
    }

    nextTracks.sort((a, b) => {
      if (b.cell.currentCore.maxDbz !== a.cell.currentCore.maxDbz) {
        return b.cell.currentCore.maxDbz - a.cell.currentCore.maxDbz;
      }
      return b.cell.currentCore.areaKm2 - a.cell.currentCore.areaKm2;
    });

    this.tracks = nextTracks;
    this.lastFrameTimeMs = frameTimeMs;

    return {
      frameId: frame.frameId,
      timestampUtc: frame.timestampUtc,
      elapsedMinutesFromPrev,
      activeCells: this.getActiveCells(),
      terminatedCells: terminatedEvents,
    };
  }
}

export function trackCellSequence(
  frames: readonly ProcessedRadarFrame[],
  config?: Partial<CellTrackerConfig>
): TrackingFrameSnapshot[] {
  const ordered = [...frames].sort((a, b) => a.timestampUtc.localeCompare(b.timestampUtc));
  const tracker = new CellTracker(config);
  return ordered.map((f) => tracker.update(f));
}
