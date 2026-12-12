import { describe, expect, it } from 'vitest';
import type { TrackedCell } from '../../services/tracking/CellTracker';
import { calculateDestination } from '../../services/geography';
import { AlertEngine, isHailActionable } from '../../services/alerts/AlertEngine';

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

  it('no estima ETA ni marca aproximación si la trayectoria pasa de largo fuera del radio de impacto', () => {
    // Celda ~55 km al oeste-sudoeste del usuario, rumbo 135° (SE): se acerca un poco pero pasa a >30 km.
    const cell = makeCell({ positionGeo: { lat: -34.2, lon: -68.5 }, bearingDeg: 135, speedKmH: 40, currentCore: { areaKm2: 25, maxDbz: 58, bboxGeo: { south: -34.21, west: -68.51, north: -34.19, east: -68.49 } } as TrackedCell['currentCore'], history: [{}, {}, {}] as TrackedCell['history'] });
    const alert = new AlertEngine().evaluateCell(cell, now, true, { lat: -33.9, lon: -68.1 });
    expect(alert.proximity).not.toBe('APPROACHING');
    expect(alert.etaMinutes).toBeNull();
    expect(isHailActionable(alert)).toBe(false);
    expect(new AlertEngine().shouldNotify(alert, 'HAIL', now)).toBe(false);
  });

  it('nunca devuelve un ETA fuera del horizonte de impacto', () => {
    for (const bearingDeg of [0, 45, 90, 135, 180, 225, 270, 315]) {
      const alert = new AlertEngine().evaluateCell(makeCell({ positionGeo: { lat: -34.3, lon: -68.3 }, bearingDeg, speedKmH: 20 }), now, true, { lat: -34, lon: -68 });
      if (alert.etaMinutes !== null) expect(alert.etaMinutes).toBeLessThanOrEqual(90);
    }
  });

  it('solo considera potencial de granizo accionable si la celda está sobre la zona o se dirige a ella', () => {
    const hailCell = (position: { lat: number; lon: number }) => makeCell({ positionGeo: position, currentCore: { areaKm2: 25, maxDbz: 58, bboxGeo: { south: position.lat - 0.01, west: position.lon - 0.01, north: position.lat + 0.01, east: position.lon + 0.01 } } as TrackedCell['currentCore'], history: [{}, {}, {}] as TrackedCell['history'] });
    const engine = new AlertEngine();
    const approaching = engine.evaluateCell(hailCell({ lat: -34.3, lon: -68 }), now, true, { lat: -34, lon: -68 });
    expect(approaching.hailSignal).toBe('POTENTIAL');
    expect(isHailActionable(approaching)).toBe(true);
    const far = engine.evaluateCell(hailCell({ lat: -36, lon: -68 }), now, true, { lat: -34, lon: -68 });
    expect(far.hailSignal).toBe('POTENTIAL');
    expect(isHailActionable(far)).toBe(false);
  });

  it('no marca potencial de granizo con solo 2 cuadros de historial', () => {
    const cell = makeCell({ currentCore: { areaKm2: 25, maxDbz: 62, bboxGeo: { south: -34.31, west: -68.01, north: -34.29, east: -67.99 } } as TrackedCell['currentCore'], history: [{}, {}] as TrackedCell['history'] });
    const alert = new AlertEngine().evaluateCell(cell, now, true, { lat: -34, lon: -68 });
    expect(alert.hailSignal).toBe('INSUFFICIENT');
    expect(isHailActionable(alert)).toBe(false);
  });

  describe('falsas alarmas por incertidumbre o seguimiento degradado', () => {
    const home = { lat: -32.88, lon: -68.85 };
    const around = (bearingFromHomeDeg: number, km: number) => calculateDestination(home, bearingFromHomeDeg, km);

    it('una celda casi estacionaria a ~12 km con seguimiento degradado no genera "Llega en ~1 min"', () => {
      for (const lifecycleState of ['TRACKED', 'COASTED'] as const) {
        const cell = makeCell({ positionGeo: around(340, 12.6), speedKmH: 5, bearingDeg: 20, lifecycleState, trackingConfidence: 'LOW', missedFrameCount: 3 });
        const alert = new AlertEngine().evaluateCell(cell, now, true, home);
        expect(alert.proximity, lifecycleState).not.toBe('APPROACHING');
        expect(alert.etaMinutes, lifecycleState).toBeNull();
      }
    });

    it('una celda lenta (5 km/h) que se acerca desde 20 km no marca llegada: tardaría horas', () => {
      const cell = makeCell({ positionGeo: around(0, 20), speedKmH: 5, bearingDeg: 180, trackingConfidence: 'MEDIUM' });
      const alert = new AlertEngine().evaluateCell(cell, now, true, home);
      expect(alert.proximity).not.toBe('APPROACHING');
      expect(alert.etaMinutes).toBeNull();
    });

    it('una celda sin detección en el último cuadro (COASTED) no se considera en aproximación aunque su posición extrapolada apunte a la zona', () => {
      const cell = makeCell({ positionGeo: around(0, 40), speedKmH: 45, bearingDeg: 180, lifecycleState: 'COASTED', missedFrameCount: 1 });
      expect(new AlertEngine().evaluateCell(cell, now, true, home).proximity).not.toBe('APPROACHING');
    });

    it('una celda real que viene hacia la zona sigue marcando aproximación con un ETA coherente con su velocidad', () => {
      const cell = makeCell({ positionGeo: around(0, 40), speedKmH: 60, bearingDeg: 180, trackingConfidence: 'MEDIUM' });
      const alert = new AlertEngine().evaluateCell(cell, now, true, home);
      expect(alert.proximity).toBe('APPROACHING');
      expect(alert.etaMinutes!).toBeGreaterThanOrEqual(25);
      expect(alert.etaMinutes!).toBeLessThanOrEqual(40);
    });
  });
});
