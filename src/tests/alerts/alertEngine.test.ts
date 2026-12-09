import { describe, expect, it } from 'vitest';
import type { TrackedCell } from '../../services/tracking/CellTracker';
import { AlertEngine } from '../../services/alerts/AlertEngine';

function makeCell(overrides: Partial<TrackedCell> = {}): TrackedCell {
  const positionGeo = overrides.positionGeo ?? { lat: -34.3, lon: -68 };
  return {
    cellId: 'cell_001', lifecycleState: 'TRACKED', lifecycleReason: 'test',
    firstSeenUtc: '2026-12-08T23:00:00.000Z', lastSeenUtc: '2026-12-08T23:10:00.000Z',
    observationCount: 4, missedFrameCount: 0, parentCellId: null, mergedFromCellIds: [],
    currentCore: { areaKm2: 25, maxDbz: 52, bboxGeo: { south: positionGeo.lat - 0.01, west: positionGeo.lon - 0.01, north: positionGeo.lat + 0.01, east: positionGeo.lon + 0.01 } } as TrackedCell['currentCore'],
    positionGeo, speedKmH: 60, bearingDeg: 0,
    directionLabel: 'N', isStationary: false, intensityTrend: 'STABLE', maxDbzDelta: 0,
    areaTrend: 'STABLE', areaChangePct: 0, confidenceScore: 0.8, trackingConfidence: 'HIGH',
    ambiguityReasons: [], history: [], ...overrides,
  };
}

describe('AlertEngine con ubicación del usuario', () => {
  const now = new Date('2026-12-08T23:12:00.000Z');

  it('distingue una celda que ya alcanza el punto de ubicación', () => {
    const alert = new AlertEngine().evaluateCell(makeCell({ positionGeo: { lat: -34, lon: -68 } }), now, true, { lat: -34, lon: -68 });
    expect(alert.proximity).toBe('OVER_AREA');
    expect(alert.distanceToTargetKm).toBe(0);
    expect(alert.risk).toBe('HIGH');
  });

  it('marca aproximación y estima ETA cuando la proyección entra al radio de impacto', () => {
    const alert = new AlertEngine().evaluateCell(makeCell(), now, true, { lat: -34, lon: -68 });
    expect(alert.proximity).toBe('APPROACHING');
    expect(alert.etaMinutes).not.toBeNull();
    expect(alert.etaMinutes!).toBeGreaterThan(0);
    expect(alert.etaMinutes!).toBeLessThanOrEqual(45);
  });

  it('no atribuye la trayectoria a la ubicación del usuario cuando no se concedió una ubicación', () => {
    const alert = new AlertEngine().evaluateCell(makeCell(), now, true, null);
    expect(alert.proximity).toBe('UNKNOWN');
    expect(alert.distanceToTargetKm).toBeNull();
    expect(alert.etaMinutes).toBeNull();
    expect(alert.risk).toBe('HIGH');
  });

  it('inhibe la proximidad cuando el frame del radar ya está vencido', () => {
    const alert = new AlertEngine().evaluateCell(makeCell({ positionGeo: { lat: -34, lon: -68 } }), now, false, { lat: -34, lon: -68 });
    expect(alert.proximity).toBe('UNKNOWN');
    expect(alert.risk).toBe('NONE');
  });
});
