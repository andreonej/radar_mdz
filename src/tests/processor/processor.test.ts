import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_RADAR_BOUNDS, isPointInBounds, pixelToLatLon } from '../../services/geography';
import {
  buildClutterBitmap,
  detectPersistentClutterPixels,
  ImageProcessorClient,
  OFFICIAL_DBZ_PALETTE,
  processRgbaFrame,
  sampleReflectivityAtGeoPoint,
  ReflectivityPaletteClassifier,
} from '../../services/processor';
import { RadarStorage } from '../../services/radar/RadarStorage';

function decodePngRgbaForTest(filePath: string): {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  rawBytes: Uint8Array;
} {
  const data = new Uint8Array(fs.readFileSync(filePath));
  let pos = 8;
  let width = 0;
  let height = 0;
  const idatChunks: Buffer[] = [];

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
    const payload = data.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = u32(pos + 8);
      height = u32(pos + 12);
    } else if (type === 'IDAT') {
      idatChunks.push(Buffer.from(payload));
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }

  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const bpp = 4;
  const stride = width * bpp;
  const recon = new Uint8ClampedArray(height * stride);
  let ip = 0;

  for (let y = 0; y < height; y++) {
    const filter = raw[ip++] ?? 0;
    const outOff = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? (recon[outOff + x - bpp] ?? 0) : 0;
      const b = y > 0 ? (recon[outOff - stride + x] ?? 0) : 0;
      const c = y > 0 && x >= bpp ? (recon[outOff - stride + x - bpp] ?? 0) : 0;
      let v = raw[ip++] ?? 0;
      if (filter === 1) v = (v + a) & 0xff;
      else if (filter === 2) v = (v + b) & 0xff;
      else if (filter === 3) v = (v + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        v = (v + pr) & 0xff;
      }
      recon[outOff + x] = v;
    }
  }

  return { width, height, rgba: recon, rawBytes: data };
}

function createBlankRgba(width: number, height: number): Uint8ClampedArray {
  return new Uint8ClampedArray(width * height * 4);
}

function setPixel(
  rgba: Uint8ClampedArray,
  width: number,
  x: number,
  y: number,
  r: number,
  g: number,
  b: number,
  a = 255
): void {
  const i = (y * width + x) * 4;
  rgba[i] = r;
  rgba[i + 1] = g;
  rgba[i + 2] = b;
  rgba[i + 3] = a;
}

describe('ImageProcessor & ReflectivityPalette', () => {
  const storagesToClose: RadarStorage[] = [];

  afterEach(async () => {
    for (const s of storagesToClose) {
      await s.clearAll();
      await s.close();
    }
    storagesToClose.length = 0;
  });

  it('clasifica exactamente los 16 colores oficiales, ignora transparencia y absorbe antialiasing acotado', () => {
    const classifier = new ReflectivityPaletteClassifier();

    expect(classifier.classifyPixel(253, 52, 28, 0)).toBeNull();
    expect(classifier.classifyPixel(253, 52, 28, 179)).toBeNull();

    for (const band of OFFICIAL_DBZ_PALETTE) {
      const res = classifier.classifyPixel(band.r, band.g, band.b, 255);
      expect(res).not.toBeNull();
      expect(res?.exactMatch).toBe(true);
      expect(res?.colorDistance).toBe(0);
      expect(res?.band.id).toBe(band.id);
    }

    // Antialiasing / leve variación alrededor de 60-65 dBZ (253, 52, 28)
    const antialiased = classifier.classifyPixel(245, 58, 34, 255);
    expect(antialiased).not.toBeNull();
    expect(antialiased?.exactMatch).toBe(false);
    expect(antialiased?.band.id).toBe('60-65');

    // Color ajeno fuera de tolerancia
    expect(classifier.classifyPixel(0, 0, 0, 255)).toBeNull();
  });

  it('excluye ecos débiles (<45 dBZ), ruido puntual (<4 px) y respeta umbral configurable', () => {
    const w = 40;
    const h = 40;
    const rgba = createBlankRgba(w, h);

    // Eco débil 20-30 dBZ (0,112,0) de 16 px -> ignorado por coreMinDbz=45
    for (let y = 2; y < 6; y++) {
      for (let x = 2; x < 6; x++) {
        setPixel(rgba, w, x, y, 0, 112, 0, 255);
      }
    }

    // Ruido puntual 60-65 dBZ (253,52,28) de 2 px -> descartado por minClusterPixels=4
    setPixel(rgba, w, 15, 15, 253, 52, 28, 255);
    setPixel(rgba, w, 16, 15, 253, 52, 28, 255);

    // Núcleo válido 51-54 dBZ (254,250,3) de 6 px
    for (let y = 25; y < 27; y++) {
      for (let x = 25; x < 28; x++) {
        setPixel(rgba, w, x, y, 254, 250, 3, 255);
      }
    }

    const res = processRgbaFrame({
      frameId: 'synthetic_1',
      timestampUtc: '2026-12-08T23:46:00.000Z',
      width: w,
      height: h,
      rgba,
    });

    expect(res.totalOpaquePixels).toBe(24);
    expect(res.totalCorePixels).toBe(8); // 2 ruido + 6 núcleo
    expect(res.discardedNoisePixels).toBe(2);
    expect(res.cells).toHaveLength(1);
    expect(res.cells[0]?.pixelCount).toBe(6);
    expect(res.cells[0]?.maxDbz).toBe(52.5);
    expect(res.cells[0]?.centroidPx.x).toBeCloseTo(26.5, 5);
    expect(res.cells[0]?.centroidPx.y).toBeCloseTo(26.0, 5);

    // Si bajamos coreMinDbz a 20, el eco verde también se detecta
    const resLower = processRgbaFrame({
      frameId: 'synthetic_1_low',
      timestampUtc: '2026-12-08T23:46:00.000Z',
      width: w,
      height: h,
      rgba,
      config: { coreMinDbz: 20 },
    });
    expect(resLower.cells).toHaveLength(2);
  });

  it('aplica máscara geográfica de clutter fijo y detecta píxeles persistentes', () => {
    const w = 50;
    const h = 50;
    const rgba = createBlankRgba(w, h);

    // Falso eco fijo en zona oeste
    for (let y = 10; y < 14; y++) {
      for (let x = 5; x < 9; x++) {
        setPixel(rgba, w, x, y, 254, 95, 5, 255); // 57-60 dBZ
      }
    }

    const fixedPixels: Array<[number, number]> = [];
    for (let y = 10; y < 14; y++) {
      for (let x = 5; x < 9; x++) {
        fixedPixels.push([x, y]);
      }
    }

    const res = processRgbaFrame({
      frameId: 'clutter_test',
      timestampUtc: '2026-12-08T23:46:00.000Z',
      width: w,
      height: h,
      rgba,
      config: {
        clutterRegions: [{ type: 'pixelSet', name: 'Cordillera', pixels: fixedPixels }],
      },
    });

    expect(res.excludedClutterPixels).toBe(16);
    expect(res.cells).toHaveLength(0);

    // Verificar también detección de persistencia y compilación de bitmap
    const m1 = new Uint8Array(w * h);
    const m2 = new Uint8Array(w * h);
    m1[10 * w + 5] = 1;
    m2[10 * w + 5] = 1;
    m1[20 * w + 20] = 1; // transitorio

    const persistent = detectPersistentClutterPixels([m1, m2], w, h, 1.0);
    expect(persistent).toEqual([[5, 10]]);

    const bmp = buildClutterBitmap(
      [{ type: 'pixelSet', name: 'Test', pixels: persistent }],
      { width: w, height: h },
      DEFAULT_RADAR_BOUNDS
    );
    expect(bmp[10 * w + 5]).toBe(1);
    expect(bmp[20 * w + 20]).toBe(0);
  });

  it('separa dos núcleos cercanos unidos por un puente débil de 45 dBZ sin fundirlos', () => {
    const w = 60;
    const h = 40;
    const rgba = createBlankRgba(w, h);

    // Bloque continuo de 45-48 dBZ (210,136,59) de x=10..35, y=15..20 (26*5 = 130 px)
    for (let y = 15; y < 20; y++) {
      for (let x = 10; x < 36; x++) {
        setPixel(rgba, w, x, y, 210, 136, 59, 255);
      }
    }

    // Dos picos intensos bien separados: (14, 17) a 60-65 dBZ y (31, 17) a 57-60 dBZ
    for (let y = 16; y <= 18; y++) {
      for (let x = 13; x <= 15; x++) {
        setPixel(rgba, w, x, y, 253, 52, 28, 255);
      }
      for (let x = 30; x <= 32; x++) {
        setPixel(rgba, w, x, y, 254, 95, 5, 255);
      }
    }

    const res = processRgbaFrame({
      frameId: 'split_cores',
      timestampUtc: '2026-12-08T23:46:00.000Z',
      width: w,
      height: h,
      rgba,
    });

    expect(res.cells).toHaveLength(2);
    const xs = res.cells.map((c) => c.centroidPx.x).sort((a, b) => a - b);
    expect(xs[0]).toBeLessThan(20);
    expect(xs[1]).toBeGreaterThan(25);
  });

  it('procesa un PNG real del radar de Mendoza y persiste resultados regenerables por separado', async () => {
    const fixturePath = path.resolve(
      __dirname,
      '../fixtures/radar/20261208_234600_dbz.png'
    );
    const decoded = decodePngRgbaForTest(fixturePath);

    const storage = new RadarStorage(`test-proc-${Math.random()}`, 1);
    storagesToClose.push(storage);

    const blob = new Blob([new Uint8Array(decoded.rawBytes).buffer], { type: 'image/png' });
    const frameRecord = {
      id: '20261208_234600',
      timestampUtc: '2026-12-08T23:46:00.000Z',
      timestampLocal: '2026-12-08 20:46:00 (America/Argentina/Mendoza)',
      width: decoded.width,
      height: decoded.height,
      blob,
      sourceUrl: '/api/radar/20261208/234600_dbz.png',
      downloadedAt: new Date().toISOString(),
      validationStatus: 'valid' as const,
    };
    await storage.saveFrame(frameRecord, 18, 6, decoded.rawBytes);

    const client = new ImageProcessorClient({
      mainThreadDecoder: async () => ({
        width: decoded.width,
        height: decoded.height,
        rgba: decoded.rgba,
      }),
    });

    const processed = await client.processAndCacheFrame(
      frameRecord,
      storage,
      DEFAULT_RADAR_BOUNDS
    );

    expect(processed.totalOpaquePixels).toBe(21284);
    expect(processed.totalCorePixels).toBe(1331);
    expect(processed.cells.length).toBeGreaterThan(20);

    const topCell = processed.cells[0]!;
    expect(topCell.maxDbz).toBe(62.5);
    expect(isPointInBounds(topCell.centroidGeo, DEFAULT_RADAR_BOUNDS)).toBe(true);
    expect(topCell.areaKm2).toBeGreaterThan(0);
    expect(Object.keys(topCell.dbzDistribution).length).toBeGreaterThan(0);

    const cached = await storage.getProcessedFrame('20261208_234600');
    expect(cached?.cells.length).toBe(processed.cells.length);

    // Verificar regeneración limpia sin tocar raw_frames
    await storage.clearProcessedFrames();
    expect(await storage.getProcessedFrame('20261208_234600')).toBeNull();
    expect(await storage.getFrameById('20261208_234600')).not.toBeNull();
  });

  it('lee la reflectividad exacta del píxel geográfico usando la paleta oficial del PNG real', () => {
    const fixturePath = path.resolve(__dirname, '../fixtures/radar/20261208_235200_dbz.png');
    const decoded = decodePngRgbaForTest(fixturePath);
    const band = OFFICIAL_DBZ_PALETTE.find((item) => item.id === '20-30')!;
    let pixelOffset = -1;
    for (let offset = 0; offset < decoded.rgba.length; offset += 4) {
      if (decoded.rgba[offset] === band.r && decoded.rgba[offset + 1] === band.g && decoded.rgba[offset + 2] === band.b && decoded.rgba[offset + 3]! >= 180) {
        pixelOffset = offset;
        break;
      }
    }
    expect(pixelOffset).toBeGreaterThanOrEqual(0);
    const pixel = pixelOffset / 4;
    const point = pixelToLatLon((pixel % decoded.width) + 0.5, Math.floor(pixel / decoded.width) + 0.5);
    const sample = sampleReflectivityAtGeoPoint(decoded.rgba, decoded.width, decoded.height, point);
    expect(sample?.dbz).toBe(25);
    expect(sample?.band.id).toBe('20-30');
  });
});
