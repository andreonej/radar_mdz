import {
  DEFAULT_RADAR_BOUNDS,
  estimateKmPerPixel,
  latLonToPixel,
  pixelToLatLon,
  type GeoPoint,
  type RadarBounds,
} from '../geography';
import {
  buildClutterBitmap,
  DEFAULT_CLUTTER_REGIONS,
  type ClutterRegion,
} from './ClutterMask';
import {
  DEFAULT_PALETTE_OPTIONS,
  ReflectivityPaletteClassifier,
  type ReflectivityBand,
} from './ReflectivityPalette';

export interface ProcessorConfig {
  coreMinDbz: number;
  /** Reflectividad mínima para seguir la huella amplia de precipitación. */
  precipitationMinDbz: number;
  precipitationMinPixels: number;
  minClusterPixels: number;
  minAlpha: number;
  maxColorDistance: number;
  connectivity: 4 | 8;
  enableCoreSplitting: boolean;
  splitMinAreaPixels: number;
  splitMinPeakDbz: number;
  minPeakSeparationPx: number;
  minValleyDropDbz: number;
  clutterRegions: readonly ClutterRegion[];
  customBands?: readonly ReflectivityBand[];
}

export const DEFAULT_PROCESSOR_CONFIG: ProcessorConfig = {
  coreMinDbz: 45,
  precipitationMinDbz: 20,
  precipitationMinPixels: 8,
  minClusterPixels: 4,
  minAlpha: DEFAULT_PALETTE_OPTIONS.minAlpha,
  maxColorDistance: DEFAULT_PALETTE_OPTIONS.maxColorDistance,
  connectivity: 8,
  enableCoreSplitting: true,
  splitMinAreaPixels: 80,
  splitMinPeakDbz: 51,
  minPeakSeparationPx: 10,
  minValleyDropDbz: 3,
  clutterRegions: DEFAULT_CLUTTER_REGIONS,
};

export interface PixelBoundingBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface DetectedStormCore {
  /** Índice estable dentro del frame (1..N ordenado por intensidad/área descendente) */
  coreOrder: number;
  centroidPx: { x: number; y: number };
  centroidGeo: GeoPoint;
  pixelCount: number;
  areaKm2: number;
  relativeSurfacePct: number;
  bboxPx: PixelBoundingBox;
  bboxGeo: RadarBounds;
  maxDbz: number;
  meanDbz: number;
  dbzDistribution: Record<string, number>;
  /** Índices lineales (y * width + x) para cálculo exacto de solapamiento en tracking */
  pixelIndices: number[];
}

export interface ProcessedRadarFrame {
  frameId: string;
  timestampUtc: string;
  width: number;
  height: number;
  processingTimeMs: number;
  totalOpaquePixels: number;
  totalCorePixels: number;
  excludedClutterPixels: number;
  discardedNoisePixels: number;
  cells: DetectedStormCore[];
  /** Componentes de eco >= precipitationMinDbz; se siguen aparte de los núcleos intensos. */
  precipitationAreas?: DetectedStormCore[];
}

export function sampleReflectivityAtGeoPoint(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  point: GeoPoint,
  bounds: RadarBounds = DEFAULT_RADAR_BOUNDS,
  classifier = new ReflectivityPaletteClassifier()
) {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) {
    throw new Error('Dimensiones o buffer RGBA inválidos para muestrear reflectividad.');
  }
  const pixel = latLonToPixel(point.lat, point.lon, bounds, { width, height });
  if (!pixel.inBounds) return null;
  const offset = (pixel.row * width + pixel.col) * 4;
  return classifier.classifyPixel(rgba[offset]!, rgba[offset + 1]!, rgba[offset + 2]!, rgba[offset + 3]!);
}

export interface ProcessRgbaInput {
  frameId: string;
  timestampUtc: string;
  width: number;
  height: number;
  rgba: Uint8ClampedArray | Uint8Array;
  bounds?: RadarBounds;
  config?: Partial<ProcessorConfig>;
}

interface CorePeak {
  x: number;
  y: number;
  dbz: number;
}

const NEIGHBORS_8: ReadonlyArray<readonly [number, number]> = [
  [-1, -1], [0, -1], [1, -1],
  [-1,  0],          [1,  0],
  [-1,  1], [0,  1], [1,  1],
];

const NEIGHBORS_4: ReadonlyArray<readonly [number, number]> = [
  [0, -1], [-1, 0], [1, 0], [0, 1],
];

function hasReflectivityValley(
  a: CorePeak,
  b: CorePeak,
  dbzGrid: Float32Array,
  width: number,
  height: number,
  minValleyDropDbz: number
): boolean {
  const minPeakDbz = Math.min(a.dbz, b.dbz);
  const steps = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y));
  if (steps < 2) return false;

  let minAlongLine = minPeakDbz;
  for (let s = 1; s < steps; s++) {
    const t = s / steps;
    const x = Math.round(a.x + (b.x - a.x) * t);
    const y = Math.round(a.y + (b.y - a.y) * t);
    if (x < 0 || x >= width || y < 0 || y >= height) {
      minAlongLine = 0;
      break;
    }
    const val = dbzGrid[y * width + x] ?? 0;
    if (val < minAlongLine) {
      minAlongLine = val;
    }
  }

  return minPeakDbz - minAlongLine >= minValleyDropDbz;
}

function splitComponentByPeaks(
  indices: number[],
  dbzGrid: Float32Array,
  width: number,
  height: number,
  cfg: ProcessorConfig
): number[][] {
  if (!cfg.enableCoreSplitting || indices.length < cfg.splitMinAreaPixels) {
    return [indices];
  }

  const candidates: CorePeak[] = [];
  for (let i = 0; i < indices.length; i++) {
    const idx = indices[i]!;
    const dbz = dbzGrid[idx] ?? 0;
    if (dbz < cfg.splitMinPeakDbz) continue;

    const y = Math.floor(idx / width);
    const x = idx - y * width;

    let isLocalMax = true;
    for (let dy = -2; dy <= 2 && isLocalMax; dy++) {
      const ny = y + dy;
      if (ny < 0 || ny >= height) continue;
      for (let dx = -2; dx <= 2; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = x + dx;
        if (nx < 0 || nx >= width) continue;
        if ((dbzGrid[ny * width + nx] ?? 0) > dbz) {
          isLocalMax = false;
          break;
        }
      }
    }
    if (isLocalMax) {
      candidates.push({ x, y, dbz });
    }
  }

  if (candidates.length < 2) {
    return [indices];
  }

  // Seleccionar picos dominantes separados espacialmente y con valle intermedio real
  candidates.sort((a, b) => b.dbz - a.dbz);
  const selectedPeaks: CorePeak[] = [];
  const minSepSq = cfg.minPeakSeparationPx * cfg.minPeakSeparationPx;

  for (const cand of candidates) {
    let compatible = true;
    for (const existing of selectedPeaks) {
      const dx = cand.x - existing.x;
      const dy = cand.y - existing.y;
      const distSq = dx * dx + dy * dy;
      if (distSq < minSepSq) {
        compatible = false;
        break;
      }
      if (!hasReflectivityValley(cand, existing, dbzGrid, width, height, cfg.minValleyDropDbz)) {
        compatible = false;
        break;
      }
    }
    if (compatible) {
      selectedPeaks.push(cand);
    }
  }

  if (selectedPeaks.length < 2) {
    return [indices];
  }

  const buckets: number[][] = selectedPeaks.map(() => []);
  for (let i = 0; i < indices.length; i++) {
    const idx = indices[i]!;
    const y = Math.floor(idx / width);
    const x = idx - y * width;

    let bestBucket = 0;
    let bestDistSq = Infinity;
    for (let p = 0; p < selectedPeaks.length; p++) {
      const peak = selectedPeaks[p]!;
      const dx = x - peak.x;
      const dy = y - peak.y;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        bestBucket = p;
      }
    }
    buckets[bestBucket]!.push(idx);
  }

  const validBuckets = buckets.filter((b) => b.length >= cfg.minClusterPixels);
  return validBuckets.length > 0 ? validBuckets : [indices];
}

function buildStormCore(
  indices: number[],
  dbzGrid: Float32Array,
  bandLabels: Array<string | null>,
  width: number,
  height: number,
  bounds: RadarBounds,
  km2PerPixel: number
): DetectedStormCore {
  let sumX = 0;
  let sumY = 0;
  let minX = width;
  let minY = height;
  let maxX = 0;
  let maxY = 0;
  let maxDbz = 0;
  let sumDbz = 0;
  const distribution: Record<string, number> = {};

  for (let i = 0; i < indices.length; i++) {
    const idx = indices[i]!;
    const y = Math.floor(idx / width);
    const x = idx - y * width;
    const dbz = dbzGrid[idx] ?? 0;
    const label = bandLabels[idx];

    sumX += x + 0.5;
    sumY += y + 0.5;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (dbz > maxDbz) maxDbz = dbz;
    sumDbz += dbz;

    if (label) {
      distribution[label] = (distribution[label] ?? 0) + 1;
    }
  }

  const count = indices.length;
  const cx = sumX / count;
  const cy = sumY / count;
  const centroidGeo = pixelToLatLon(cx, cy, bounds, { width, height });
  const nw = pixelToLatLon(minX, minY, bounds, { width, height });
  const se = pixelToLatLon(maxX + 1, maxY + 1, bounds, { width, height });

  return {
    coreOrder: 0,
    centroidPx: { x: cx, y: cy },
    centroidGeo,
    pixelCount: count,
    areaKm2: count * km2PerPixel,
    relativeSurfacePct: (count / (width * height)) * 100,
    bboxPx: { minX, minY, maxX, maxY },
    bboxGeo: {
      south: se.lat,
      west: nw.lon,
      north: nw.lat,
      east: se.lon,
    },
    maxDbz,
    meanDbz: sumDbz / count,
    dbzDistribution: distribution,
    pixelIndices: indices,
  };
}

/**
 * Procesa un buffer RGBA decodificado del radar, clasifica reflectividad,
 * filtra transparencia/ruido/clutter y segmenta núcleos intensos (>= 45 dBZ).
 */
export function processRgbaFrame(input: ProcessRgbaInput): ProcessedRadarFrame {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const { frameId, timestampUtc, width, height, rgba } = input;
  const bounds = input.bounds ?? DEFAULT_RADAR_BOUNDS;
  const cfg: ProcessorConfig = { ...DEFAULT_PROCESSOR_CONFIG, ...input.config };

  const expectedLen = width * height * 4;
  if (rgba.length !== expectedLen) {
    throw new Error(
      `Tamaño de buffer RGBA inválido: ${rgba.length} bytes (esperados ${expectedLen}).`
    );
  }

  const classifier = new ReflectivityPaletteClassifier({
    minAlpha: cfg.minAlpha,
    maxColorDistance: cfg.maxColorDistance,
    bands: cfg.customBands,
  });

  const clutterBitmap = buildClutterBitmap(cfg.clutterRegions, { width, height }, bounds);
  const totalPixels = width * height;
  const dbzGrid = new Float32Array(totalPixels);
  const precipitationDbzGrid = new Float32Array(totalPixels);
  const bandLabels = new Array<string | null>(totalPixels).fill(null);

  let totalOpaquePixels = 0;
  let totalCorePixels = 0;
  let excludedClutterPixels = 0;

  for (let i = 0; i < totalPixels; i++) {
    const offset = i * 4;
    const r = rgba[offset] ?? 0;
    const g = rgba[offset + 1] ?? 0;
    const b = rgba[offset + 2] ?? 0;
    const a = rgba[offset + 3] ?? 0;

    if (a < cfg.minAlpha) continue;
    totalOpaquePixels++;

    if (clutterBitmap[i] === 1) {
      excludedClutterPixels++;
      continue;
    }

    const classified = classifier.classifyPixel(r, g, b, a);
    if (!classified) continue;

    if (classified.dbz >= cfg.precipitationMinDbz) {
      precipitationDbzGrid[i] = classified.dbz;
      bandLabels[i] = classified.band.label;
    }
    if (classified.dbz >= cfg.coreMinDbz) {
      dbzGrid[i] = classified.dbz;
      totalCorePixels++;
    }
  }

  const visited = new Uint8Array(totalPixels);
  const queue = new Int32Array(totalPixels);
  const neighbors = cfg.connectivity === 4 ? NEIGHBORS_4 : NEIGHBORS_8;
  const rawComponents: number[][] = [];
  let discardedNoisePixels = 0;

  for (let startIdx = 0; startIdx < totalPixels; startIdx++) {
    if (dbzGrid[startIdx]! < cfg.coreMinDbz || visited[startIdx] === 1) {
      continue;
    }

    let head = 0;
    let tail = 0;
    queue[tail++] = startIdx;
    visited[startIdx] = 1;
    const component: number[] = [];

    while (head < tail) {
      const idx = queue[head++]!;
      component.push(idx);
      const y = Math.floor(idx / width);
      const x = idx - y * width;

      for (let k = 0; k < neighbors.length; k++) {
        const [dx, dy] = neighbors[k]!;
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        const nIdx = ny * width + nx;
        if (visited[nIdx] === 0 && dbzGrid[nIdx]! >= cfg.coreMinDbz) {
          visited[nIdx] = 1;
          queue[tail++] = nIdx;
        }
      }
    }

    if (component.length < cfg.minClusterPixels) {
      discardedNoisePixels += component.length;
    } else {
      rawComponents.push(component);
    }
  }

  const { km2PerPixel } = estimateKmPerPixel(bounds, { width, height });
  const cells: DetectedStormCore[] = [];
  const precipitationAreas: DetectedStormCore[] = [];

  // Segmentar la huella de precipitación con su propio umbral: no dividirla
  // artificialmente en varios núcleos intensos ni mezclarla con el aviso de granizo.
  const echoVisited = new Uint8Array(totalPixels);
  for (let startIdx = 0; startIdx < totalPixels; startIdx++) {
    if (precipitationDbzGrid[startIdx]! < cfg.precipitationMinDbz || echoVisited[startIdx] === 1) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = startIdx;
    echoVisited[startIdx] = 1;
    const component: number[] = [];
    while (head < tail) {
      const idx = queue[head++]!;
      component.push(idx);
      const y = Math.floor(idx / width);
      const x = idx - y * width;
      for (const [dx, dy] of neighbors) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        const next = ny * width + nx;
        if (echoVisited[next] === 0 && precipitationDbzGrid[next]! >= cfg.precipitationMinDbz) {
          echoVisited[next] = 1;
          queue[tail++] = next;
        }
      }
    }
    if (component.length >= cfg.precipitationMinPixels) {
      precipitationAreas.push(buildStormCore(component, precipitationDbzGrid, bandLabels, width, height, bounds, km2PerPixel));
    }
  }
  precipitationAreas.sort((a, b) => b.areaKm2 - a.areaKm2);
  for (let i = 0; i < precipitationAreas.length; i++) precipitationAreas[i]!.coreOrder = i + 1;

  for (const comp of rawComponents) {
    const subClusters = splitComponentByPeaks(comp, dbzGrid, width, height, cfg);
    for (const sub of subClusters) {
      cells.push(
        buildStormCore(sub, dbzGrid, bandLabels, width, height, bounds, km2PerPixel)
      );
    }
  }

  cells.sort((a, b) => {
    if (b.maxDbz !== a.maxDbz) return b.maxDbz - a.maxDbz;
    return b.pixelCount - a.pixelCount;
  });

  for (let i = 0; i < cells.length; i++) {
    cells[i]!.coreOrder = i + 1;
  }

  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();

  return {
    frameId,
    timestampUtc,
    width,
    height,
    processingTimeMs: Math.max(0, t1 - t0),
    totalOpaquePixels,
    totalCorePixels,
    excludedClutterPixels,
    discardedNoisePixels,
    cells,
    precipitationAreas,
  };
}
