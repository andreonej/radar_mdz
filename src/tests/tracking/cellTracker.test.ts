import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  calculateDestination,
  DEFAULT_RADAR_BOUNDS,
  DEFAULT_RADAR_DIMENSIONS,
  latLonToPixel,
  pixelToLatLon,
} from '../../services/geography';
import {
  processRgbaFrame,
  type DetectedStormCore,
  type ProcessedRadarFrame,
} from '../../services/processor';
import { CellTracker, computeSmoothedKinematics, trackCellSequence } from '../../services/tracking';
import type { CellObservation } from '../../services/tracking/CellTracker';

function makeSyntheticCore(params: {
  centerLat: number;
  centerLon: number;
  radiusPx?: number;
  maxDbz?: number;
  order?: number;
}): DetectedStormCore {
  const { centerLat, centerLon, radiusPx = 3, maxDbz = 55.5, order = 1 } = params;
  const { width, height } = DEFAULT_RADAR_DIMENSIONS;
  const px = latLonToPixel(centerLat, centerLon);
  const cx = Math.round(px.x);
  const cy = Math.round(px.y);

  const pixelIndices: number[] = [];
  let minX = width;
  let minY = height;
  let maxX = 0;
  let maxY = 0;

  for (let dy = -radiusPx; dy <= radiusPx; dy++) {
    for (let dx = -radiusPx; dx <= radiusPx; dx++) {
      if (dx * dx + dy * dy > radiusPx * radiusPx) continue;
      const x = cx + dx;
      const y = cy + dy;
      if (x < 0 || x >= width || y < 0 || y >= height) continue;
      pixelIndices.push(y * width + x);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }

  const nw = pixelToLatLon(minX, minY);
  const se = pixelToLatLon(maxX + 1, maxY + 1);
  return {
    coreOrder: order,
    centroidPx: { x: px.x, y: px.y },
    centroidGeo: { lat: centerLat, lon: centerLon },
    pixelCount: pixelIndices.length,
    areaKm2: pixelIndices.length,
    relativeSurfacePct: (pixelIndices.length / (width * height)) * 100,
    bboxPx: { minX, minY, maxX, maxY },
    bboxGeo: { south: se.lat, west: nw.lon, north: nw.lat, east: se.lon },
    maxDbz,
    meanDbz: maxDbz - 3,
    dbzDistribution: { '54 - 57 dBZ': pixelIndices.length },
    pixelIndices,
  };
}

function makeProcessedFrame(
  frameId: string,
  timestampUtc: string,
  cells: DetectedStormCore[]
): ProcessedRadarFrame {
  return {
    frameId,
    timestampUtc,
    width: DEFAULT_RADAR_DIMENSIONS.width,
    height: DEFAULT_RADAR_DIMENSIONS.height,
    processingTimeMs: 1,
    totalOpaquePixels: 100,
    totalCorePixels: 50,
    excludedClutterPixels: 0,
    discardedNoisePixels: 0,
    cells,
  };
}

function decodePngRgba(filePath: string): { width: number; height: number; rgba: Uint8ClampedArray } {
  const data = new Uint8Array(fs.readFileSync(filePath));
  let pos = 8;
  let width = 0;
  let height = 0;
  const idats: Buffer[] = [];
  const u32 = (off: number): number =>
    (((data[off] ?? 0) << 24) |
      ((data[off + 1] ?? 0) << 16) |
      ((data[off + 2] ?? 0) << 8) |
      (data[off + 3] ?? 0)) >>>
    0;

  while (pos < data.length) {
    const len = u32(pos);
    const type = String.fromCharCode(
      data[pos + 4] ?? 0,
      data[pos + 5] ?? 0,
      data[pos + 6] ?? 0,
      data[pos + 7] ?? 0
    );
    if (type === 'IHDR') {
      width = u32(pos + 8);
      height = u32(pos + 12);
    } else if (type === 'IDAT') {
      idats.push(Buffer.from(data.subarray(pos + 8, pos + 8 + len)));
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }

  const raw = zlib.inflateSync(Buffer.concat(idats));
  const stride = width * 4;
  const recon = new Uint8ClampedArray(height * stride);
  let ip = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[ip++] ?? 0;
    const oo = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= 4 ? (recon[oo + x - 4] ?? 0) : 0;
      const b = y > 0 ? (recon[oo - stride + x] ?? 0) : 0;
      const c = y > 0 && x >= 4 ? (recon[oo - stride + x - 4] ?? 0) : 0;
      let v = raw[ip++] ?? 0;
      if (filter === 1) v = (v + a) & 0xff;
      else if (filter === 2) v = (v + b) & 0xff;
      else if (filter === 3) v = (v + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff;
      }
      recon[oo + x] = v;
    }
  }
  return { width, height, rgba: recon };
}

describe('computeSmoothedKinematics', () => {
  const start = { lat: -33, lon: -68.9 };
  function observations(stepsKm: Array<{ bearingDeg: number; distKm: number }>, stepMinutes = 2): CellObservation[] {
    let pos = start;
    const out: CellObservation[] = [];
    const t0 = Date.parse('2026-12-08T23:00:00.000Z');
    const push = (idx: number) => out.push({ frameId: `o_${idx}`, timestampUtc: new Date(t0 + idx * stepMinutes * 60_000).toISOString(), centroidPx: { x: 0, y: 0 }, centroidGeo: pos, areaKm2: 20, pixelCount: 20, maxDbz: 55, meanDbz: 45 });
    push(0);
    stepsKm.forEach((step, i) => { pos = calculateDestination(pos, step.bearingDeg, step.distKm); push(i + 1); });
    return out;
  }

  it('un salto aislado del centroide no genera una velocidad espuria', () => {
    const obs = observations([{ bearingDeg: 0, distKm: 0 }, { bearingDeg: 0, distKm: 0 }, { bearingDeg: 315, distKm: 12 }, { bearingDeg: 0, distKm: 0 }, { bearingDeg: 0, distKm: 0 }]);
    const kin = computeSmoothedKinematics(obs, 3);
    expect(kin.isStationary).toBe(true);
    expect(kin.speedKmH!).toBeLessThan(3);
  });

  it('descarta velocidades sostenidas por encima del tope en vez de proyectarlas', () => {
    const obs = observations(Array.from({ length: 4 }, () => ({ bearingDeg: 90, distKm: 4 }))); // 120 km/h
    const kin = computeSmoothedKinematics(obs, 3, 90);
    expect(kin.speedKmH).toBeNull();
    expect(kin.bearingDeg).toBeNull();
    expect(kin.directionLabel).toBe('Sin vector fiable');
    expect(kin.unreliableReason).toContain('descartada');
  });

  it('descarta el rumbo cuando el centroide va y viene sin avanzar', () => {
    const obs = observations([{ bearingDeg: 90, distKm: 1.3 }, { bearingDeg: 270, distKm: 1.3 }, { bearingDeg: 90, distKm: 1.3 }, { bearingDeg: 270, distKm: 1 }, { bearingDeg: 90, distKm: 1.3 }]);
    const kin = computeSmoothedKinematics(obs, 3);
    expect(kin.speedKmH).toBeNull();
    expect(kin.unreliableReason).toContain('inconsistente');
  });

  it('estima bien un movimiento constante (rumbo NE, 40 km/h)', () => {
    const obs = observations(Array.from({ length: 5 }, () => ({ bearingDeg: 45, distKm: 40 * (2 / 60) })));
    const kin = computeSmoothedKinematics(obs, 3);
    expect(kin.speedKmH!).toBeGreaterThan(38);
    expect(kin.speedKmH!).toBeLessThan(42);
    expect(kin.bearingDeg!).toBeGreaterThan(43);
    expect(kin.bearingDeg!).toBeLessThan(47);
    expect(kin.unreliableReason).toBeNull();
  });
});

describe('CellTracker', () => {
  it('calcula velocidad y rumbo reales respetando intervalos temporales irregulares en movimiento constante', () => {
    const start = { lat: -33.2, lon: -68.9 };
    const speedKmH = 48; // 0.8 km/min
    const bearingDeg = 90; // Este

    const times = [
      '2026-12-08T23:00:00.000Z',
      '2026-12-08T23:02:00.000Z', // +2 min
      '2026-12-08T23:06:00.000Z', // +4 min (hueco irregular)
      '2026-12-08T23:10:00.000Z', // +4 min
    ];

    const frames = times.map((ts, idx) => {
      const elapsedMin = (Date.parse(ts) - Date.parse(times[0]!)) / 60_000;
      const pos = calculateDestination(start, bearingDeg, (speedKmH * elapsedMin) / 60);
      return makeProcessedFrame(`f_${idx}`, ts, [
        makeSyntheticCore({ centerLat: pos.lat, centerLon: pos.lon, radiusPx: 4, maxDbz: 55.5 + idx }),
      ]);
    });

    const snapshots = trackCellSequence(frames);
    expect(snapshots[0]?.activeCells[0]?.cellId).toBe('cell_001');
    expect(snapshots[0]?.activeCells[0]?.lifecycleState).toBe('NEW');

    const last = snapshots[3]!;
    expect(last.elapsedMinutesFromPrev).toBe(4);
    expect(last.activeCells).toHaveLength(1);
    const cell = last.activeCells[0]!;
    expect(cell.cellId).toBe('cell_001');
    expect(cell.lifecycleState).toBe('TRACKED');
    expect(cell.speedKmH).not.toBeNull();
    expect(cell.speedKmH!).toBeGreaterThan(44);
    expect(cell.speedKmH!).toBeLessThan(52);
    expect(cell.bearingDeg!).toBeCloseTo(90, 1);
    expect(cell.directionLabel).toBe('E');
    expect(cell.intensityTrend).toBe('INTENSIFYING');
    expect(cell.trackingConfidence).toBe('HIGH');
  });

  it('identifica correctamente una celda estacionaria', () => {
    const pos = { lat: -33.5, lon: -68.5 };
    const frames = ['23:00', '23:02', '23:04', '23:06'].map((hhmm, idx) =>
      makeProcessedFrame(`s_${idx}`, `2026-12-08T${hhmm}:00.000Z`, [
        makeSyntheticCore({
          centerLat: pos.lat + (idx % 2) * 0.001,
          centerLon: pos.lon,
          radiusPx: 4,
        }),
      ])
    );

    const snapshots = trackCellSequence(frames);
    const cell = snapshots[3]?.activeCells[0];
    expect(cell?.cellId).toBe('cell_001');
    expect(cell?.isStationary).toBe(true);
    expect(cell?.directionLabel).toBe('Estacionaria');
    expect(cell?.bearingDeg).toBeNull();
  });

  it('detecta división de una celda (SPLIT) conservando el cellId dominante y vinculando la hija', () => {
    const parentPos = { lat: -33.1, lon: -68.4 };
    const f1 = makeProcessedFrame('f1', '2026-12-08T23:00:00.000Z', [
      makeSyntheticCore({ centerLat: parentPos.lat, centerLon: parentPos.lon, radiusPx: 6, maxDbz: 58.5 }),
    ]);

    // En f2 se divide en dos núcleos cercanos solapantes/próximos
    const childA = makeSyntheticCore({
      centerLat: parentPos.lat + 0.015,
      centerLon: parentPos.lon + 0.015,
      radiusPx: 5,
      maxDbz: 58.5,
      order: 1,
    });
    const childB = makeSyntheticCore({
      centerLat: parentPos.lat - 0.035,
      centerLon: parentPos.lon - 0.035,
      radiusPx: 4,
      maxDbz: 52.5,
      order: 2,
    });
    const f2 = makeProcessedFrame('f2', '2026-12-08T23:02:00.000Z', [childA, childB]);

    const snapshots = trackCellSequence([f1, f2]);
    const active = snapshots[1]!.activeCells;
    expect(active).toHaveLength(2);

    const dominant = active.find((c) => c.cellId === 'cell_001');
    const splitChild = active.find((c) => c.lifecycleState === 'SPLIT_CHILD');
    expect(dominant).toBeDefined();
    expect(splitChild).toBeDefined();
    expect(splitChild?.parentCellId).toBe('cell_001');
    expect(dominant?.ambiguityReasons.some((r) => r.includes('División'))).toBe(true);
  });

  it('detecta fusión de dos celdas (MERGE) y registra la causa de pérdida de identidad', () => {
    const p1 = { lat: -33.4, lon: -68.6 };
    const p2 = { lat: -33.44, lon: -68.56 };

    const f1 = makeProcessedFrame('m1', '2026-12-08T23:00:00.000Z', [
      makeSyntheticCore({ centerLat: p1.lat, centerLon: p1.lon, radiusPx: 5, maxDbz: 60, order: 1 }),
      makeSyntheticCore({ centerLat: p2.lat, centerLon: p2.lon, radiusPx: 4, maxDbz: 52, order: 2 }),
    ]);

    const mergedCenter = { lat: -33.415, lon: -68.585 };
    const f2 = makeProcessedFrame('m2', '2026-12-08T23:02:00.000Z', [
      makeSyntheticCore({
        centerLat: mergedCenter.lat,
        centerLon: mergedCenter.lon,
        radiusPx: 7,
        maxDbz: 60,
      }),
    ]);

    const snapshots = trackCellSequence([f1, f2]);
    const snap2 = snapshots[1]!;
    expect(snap2.activeCells).toHaveLength(1);
    expect(snap2.activeCells[0]?.cellId).toBe('cell_001');
    expect(snap2.activeCells[0]?.mergedFromCellIds).toContain('cell_002');
    expect(snap2.terminatedCells).toHaveLength(1);
    expect(snap2.terminatedCells[0]?.cellId).toBe('cell_002');
    expect(snap2.terminatedCells[0]?.cause).toBe('MERGED');
    expect(snap2.terminatedCells[0]?.targetCellId).toBe('cell_001');
  });

  it('tolera frames faltantes en coasting, reasocia si reaparece y marca DISSIPATED al expirar', () => {
    const start = { lat: -33.3, lon: -68.7 };
    const p1 = start;
    const p2 = calculateDestination(start, 90, 2);
    const p4 = calculateDestination(start, 90, 6); // tras frame faltante en 23:04

    const tracker = new CellTracker({ maxCoastMinutes: 6 });

    const s1 = tracker.update(
      makeProcessedFrame('c1', '2026-12-08T23:00:00.000Z', [
        makeSyntheticCore({ centerLat: p1.lat, centerLon: p1.lon, radiusPx: 4 }),
      ])
    );
    expect(s1.activeCells).toHaveLength(1);

    const s2 = tracker.update(
      makeProcessedFrame('c2', '2026-12-08T23:02:00.000Z', [
        makeSyntheticCore({ centerLat: p2.lat, centerLon: p2.lon, radiusPx: 4 }),
      ])
    );
    expect(s2.activeCells[0]?.cellId).toBe('cell_001');

    // Frame 23:04 vacío -> entra en COASTED
    const s3 = tracker.update(makeProcessedFrame('c3', '2026-12-08T23:04:00.000Z', []));
    expect(s3.activeCells).toHaveLength(1);
    expect(s3.activeCells[0]?.lifecycleState).toBe('COASTED');
    expect(s3.activeCells[0]?.missedFrameCount).toBe(1);

    // Frame 23:06 reaparece -> conserva cell_001
    const s4 = tracker.update(
      makeProcessedFrame('c4', '2026-12-08T23:06:00.000Z', [
        makeSyntheticCore({ centerLat: p4.lat, centerLon: p4.lon, radiusPx: 4 }),
      ])
    );
    expect(s4.activeCells).toHaveLength(1);
    expect(s4.activeCells[0]?.cellId).toBe('cell_001');
    expect(s4.activeCells[0]?.lifecycleState).toBe('TRACKED');

    // Sin detecciones a las 23:14 (8 min > maxCoastMinutes=6) -> DISSIPATED
    const s5 = tracker.update(makeProcessedFrame('c5', '2026-12-08T23:14:00.000Z', []));
    expect(s5.activeCells).toHaveLength(0);
    expect(s5.terminatedCells).toHaveLength(1);
    expect(s5.terminatedCells[0]?.cellId).toBe('cell_001');
    expect(s5.terminatedCells[0]?.cause).toBe('DISSIPATED');
  });

  it('ejecuta seguimiento coherente sobre la secuencia real de 4 fixtures (234600..235200)', () => {
    const dir = path.resolve(__dirname, '../fixtures/radar');
    const files = [
      { id: '20261208_234600', ts: '2026-12-08T23:46:00.000Z', fn: '20261208_234600_dbz.png' },
      { id: '20261208_234800', ts: '2026-12-08T23:48:00.000Z', fn: '20261208_234800_dbz.png' },
      { id: '20261208_235000', ts: '2026-12-08T23:50:00.000Z', fn: '20261208_235000_dbz.png' },
      { id: '20261208_235200', ts: '2026-12-08T23:52:00.000Z', fn: '20261208_235200_dbz.png' },
    ];

    const processedFrames = files.map((f) => {
      const { width, height, rgba } = decodePngRgba(path.join(dir, f.fn));
      return processRgbaFrame({
        frameId: f.id,
        timestampUtc: f.ts,
        width,
        height,
        rgba,
        bounds: DEFAULT_RADAR_BOUNDS,
      });
    });

    const snapshots = trackCellSequence(processedFrames);
    expect(snapshots).toHaveLength(4);

    const finalCells = snapshots[3]!.activeCells;
    const persistentTracks = finalCells.filter((c) => c.observationCount >= 3);
    expect(persistentTracks.length).toBeGreaterThan(10);

    const highConfidenceTracks = persistentTracks.filter((c) => c.trackingConfidence !== 'LOW');
    expect(highConfidenceTracks.length).toBeGreaterThan(5);
    for (const c of highConfidenceTracks) {
      if (c.speedKmH !== null) {
        expect(c.speedKmH).toBeLessThan(130);
      }
    }
  });
});
