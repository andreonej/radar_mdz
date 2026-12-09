import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRadarConfig } from '../../config/radarConfig';
import { RadarIngestion } from '../../services/radar/RadarIngestion';
import { createRadarSource, HttpRadarSource, type FetchLike } from '../../services/radar/RadarSource';
import { RadarStorage } from '../../services/radar/RadarStorage';
import { StructuredLogger } from '../../utils/logger';
import { generateBackwardCandidates } from '../../utils/time';

const FIXTURES_DIR = path.resolve(__dirname, '../fixtures/radar');
const realPng2346 = new Uint8Array(
  fs.readFileSync(path.join(FIXTURES_DIR, '20261208_234600_dbz.png'))
);
const realPng2348 = new Uint8Array(
  fs.readFileSync(path.join(FIXTURES_DIR, '20261208_234800_dbz.png'))
);

function makePngResponse(bytes: Uint8Array): Response {
  const copy = new Uint8Array(bytes);
  return new Response(copy.buffer, {
    status: 200,
    headers: { 'Content-Type': 'image/png', 'Last-Modified': 'Tue, 08 Dec 2026 23:48:07 GMT' },
  });
}

function makeStorage(nameSuffix: string): RadarStorage {
  return new RadarStorage(`test-radar-db-${nameSuffix}-${Math.random()}`, 1);
}

const silentLogger = new StructuredLogger('TestIngestion', () => {});

describe('RadarIngestion & RadarSource', () => {
  const storagesToClose: RadarStorage[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const s of storagesToClose) {
      await s.clearAll();
      await s.close();
    }
    storagesToClose.length = 0;
  });

  it('construye candidatos retrospectivos cruzando correctamente el cambio de día UTC', () => {
    const now = new Date('2026-12-09T00:06:35Z');
    const candidates = generateBackwardCandidates(now, 20, 2, '_dbz.png');

    expect(candidates).toHaveLength(11);
    expect(candidates[0]?.relativePath).toBe('20261209/000600_dbz.png');
    expect(candidates[3]?.relativePath).toBe('20261209/000000_dbz.png');
    expect(candidates[4]?.relativePath).toBe('20261208/235800_dbz.png');
    expect(candidates[10]?.relativePath).toBe('20261208/234600_dbz.png');
  });

  it('descarga imagen disponible, valida PNG real y guarda en IndexedDB evitando duplicados', async () => {
    const storage = makeStorage('available-dup');
    storagesToClose.push(storage);

    const fetchMock = vi.fn<FetchLike>(async (input) => {
      const url = String(input);
      if (url.endsWith('20261208/234800_dbz.png')) return makePngResponse(realPng2348);
      if (url.endsWith('20261208/234600_dbz.png')) return makePngResponse(realPng2346);
      return new Response('<html>Not Found</html>', {
        status: 404,
        headers: { 'Content-Type': 'text/html' },
      });
    });

    const config = createRadarConfig({
      sourceMode: 'proxy',
      proxyBaseUrl: '/api/radar',
      maxRetries: 0,
      retrospectiveWindowMinutes: 4,
    });

    const ingestion = new RadarIngestion({
      config,
      source: createRadarSource(config, fetchMock),
      storage,
      browserDecoder: async () => ({ naturalWidth: 500, naturalHeight: 700 }),
      logger: silentLogger,
      now: () => new Date('2026-12-08T23:50:15Z'),
    });

    const first = await ingestion.pollOnce();
    expect(first.downloadedCount).toBe(2);
    expect(first.notFoundCount).toBe(1);
    expect(first.skippedCached).toBe(0);
    expect(first.latestFrameId).toBe('20261208_234800');
    expect(first.status).toBe('ONLINE');

    const stored = await storage.getAllValidFrames();
    expect(stored).toHaveLength(2);
    expect(stored[1]?.width).toBe(500);
    expect(stored[1]?.height).toBe(700);
    expect(stored[1]?.validationStatus).toBe('valid');
    expect(stored[1]?.blob.size).toBe(realPng2348.length);
    expect(stored[1]?.timestampLocal).toContain('America/Argentina/Mendoza');

    // Segundo ciclo con el mismo reloj: no debe re-descargar los 2 frames cacheados
    const callsBefore = fetchMock.mock.calls.length;
    const second = await ingestion.pollOnce();
    expect(second.skippedCached).toBe(2);
    expect(second.downloadedCount).toBe(0);
    expect(fetchMock.mock.calls.length).toBe(callsBefore + 1); // solo intentó 235000 que seguía 404
  });

  it('maneja HTTP 404 sin reintentos y HTTP 500 con reintento controlado', async () => {
    let attempts500 = 0;
    const fetchMock = vi.fn<FetchLike>(async (input) => {
      const url = String(input);
      if (url.endsWith('20261208/234800_dbz.png')) {
        return new Response('Not Found', { status: 404 });
      }
      if (url.endsWith('20261208/234600_dbz.png')) {
        attempts500++;
        if (attempts500 < 2) {
          return new Response('Server Error', { status: 500 });
        }
        return makePngResponse(realPng2346);
      }
      return new Response('Not Found', { status: 404 });
    });

    const source = new HttpRadarSource({
      mode: 'proxy',
      baseUrl: '/api/radar',
      timeoutMs: 2000,
      maxRetries: 2,
      retryDelayMs: 1,
      fetchImpl: fetchMock,
    });

    const candidates = generateBackwardCandidates(new Date('2026-12-08T23:48:10Z'), 2, 2);
    const res404 = await source.fetchFrame(candidates[0]!);
    expect(res404.ok).toBe(false);
    if (!res404.ok) expect(res404.code).toBe('NOT_FOUND');

    const resRecovered = await source.fetchFrame(candidates[1]!);
    expect(resRecovered.ok).toBe(true);
    expect(attempts500).toBe(2);
  });

  it('rechaza respuesta HTTP 200 con Content-Type HTML no-imagen', async () => {
    const fetchMock = vi.fn<FetchLike>(async () => {
      return new Response('<html>Maintenance</html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
    });

    const source = new HttpRadarSource({
      mode: 'proxy',
      baseUrl: '/api/radar',
      timeoutMs: 1000,
      maxRetries: 0,
      retryDelayMs: 0,
      fetchImpl: fetchMock,
    });

    const [candidate] = generateBackwardCandidates(new Date('2026-12-08T23:46:10Z'), 0, 2);
    const res = await source.fetchFrame(candidate!);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe('INVALID_CONTENT_TYPE');
  });

  it('aplica timeout controlado con AbortController', async () => {
    const fetchMock = vi.fn<FetchLike>((_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    });

    const source = new HttpRadarSource({
      mode: 'proxy',
      baseUrl: '/api/radar',
      timeoutMs: 20,
      maxRetries: 1,
      retryDelayMs: 1,
      fetchImpl: fetchMock,
    });

    const [candidate] = generateBackwardCandidates(new Date('2026-12-08T23:46:10Z'), 0, 2);
    const res = await source.fetchFrame(candidate!);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe('TIMEOUT');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('detecta bloqueo CORS en modo directo y rechaza rutas fuera de allowlist', async () => {
    const corsFailFetch = vi.fn<FetchLike>(async () => {
      throw new TypeError('Failed to fetch');
    });

    const directSource = new HttpRadarSource({
      mode: 'direct',
      baseUrl: 'https://www2.contingencias.mendoza.gov.ar/radar/web',
      timeoutMs: 1000,
      maxRetries: 1,
      retryDelayMs: 0,
      fetchImpl: corsFailFetch,
    });

    const [candidate] = generateBackwardCandidates(new Date('2026-12-08T23:46:10Z'), 0, 2);
    const corsRes = await directSource.fetchFrame(candidate!);
    expect(corsRes.ok).toBe(false);
    if (!corsRes.ok) {
      expect(corsRes.code).toBe('CORS_BLOCKED');
    }
    expect(corsFailFetch).toHaveBeenCalledTimes(1);

    const opaqueFetch = vi.fn<FetchLike>(async () => {
      return { type: 'opaque' } as unknown as Response;
    });
    const opaqueSource = new HttpRadarSource({
      mode: 'direct',
      baseUrl: 'https://www2.contingencias.mendoza.gov.ar/radar/web',
      timeoutMs: 1000,
      maxRetries: 0,
      retryDelayMs: 0,
      fetchImpl: opaqueFetch,
    });
    const opaqueRes = await opaqueSource.fetchFrame(candidate!);
    expect(opaqueRes.ok).toBe(false);
    if (!opaqueRes.ok) expect(opaqueRes.code).toBe('CORS_BLOCKED');

    expect(() => directSource.buildUrl('../../etc/passwd')).toThrow();
  });

  it('marca RADAR OFFLINE / SIN DATOS RECIENTES cuando los datos tienen > 15 minutos y conserva mínimo 6 frames', async () => {
    const storage = makeStorage('stale-retention');
    storagesToClose.push(storage);

    // Sembrar 8 frames antiguos (entre 23:20 y 23:34 UTC)
    for (let i = 0; i < 8; i++) {
      const ts = new Date(Date.UTC(2026, 11, 8, 23, 20 + i * 2, 0));
      const mm = String(20 + i * 2).padStart(2, '0');
      await storage.saveFrame(
        {
          id: `20261208_23${mm}00`,
          timestampUtc: ts.toISOString(),
          timestampLocal: '2026-12-08 20:00:00 (America/Argentina/Mendoza)',
          width: 500,
          height: 700,
          blob: new Blob([realPng2346], { type: 'image/png' }),
          sourceUrl: `/api/radar/20261208/23${mm}00_dbz.png`,
          downloadedAt: ts.toISOString(),
          validationStatus: 'valid',
        },
        7,
        6
      );
    }

    const storedAfterPrune = await storage.getAllValidFrames();
    expect(storedAfterPrune).toHaveLength(7);

    // Intentar respetar minStoredFrames=6 aunque maxStoredFrames sea menor
    await storage.saveFrame(
      {
        id: '20261208_233600',
        timestampUtc: new Date(Date.UTC(2026, 11, 8, 23, 36, 0)).toISOString(),
        timestampLocal: '2026-12-08 20:36:00 (America/Argentina/Mendoza)',
        width: 500,
        height: 700,
        blob: new Blob([realPng2346], { type: 'image/png' }),
        sourceUrl: '/api/radar/20261208/233600_dbz.png',
        downloadedAt: new Date().toISOString(),
        validationStatus: 'valid',
      },
      3,
      6
    );
    expect(await storage.getAllValidFrames()).toHaveLength(6);

    // A las 23:55 UTC (19 min después del último frame 23:36 UTC) sin nuevos frames disponibles:
    const fetchAll404 = vi.fn<FetchLike>(async () => new Response('Not Found', { status: 404 }));
    const config = createRadarConfig({
      retrospectiveWindowMinutes: 10,
      maxRetries: 0,
      delayedMaxAgeMinutes: 15,
    });
    const ingestion = new RadarIngestion({
      config,
      source: createRadarSource(config, fetchAll404),
      storage,
      logger: silentLogger,
      now: () => new Date('2026-12-08T23:55:00Z'),
    });

    const summary = await ingestion.pollOnce();
    const snap = ingestion.getSnapshot();
    expect(summary.status).toBe('OFFLINE');
    expect(snap.status).toBe('OFFLINE');
    expect(snap.statusMessage).toContain('RADAR OFFLINE / SIN DATOS RECIENTES');
    expect(snap.isDataFreshForAlerts).toBe(false);
  });

  it('evita polling simultáneo concurrente y soporta visibilitychange', async () => {
    const storage = makeStorage('concurrency-vis');
    storagesToClose.push(storage);

    let resolveFetch: ((res: Response) => void) | null = null;
    const fetchMock = vi.fn<FetchLike>(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        })
    );

    let clockMs = Date.UTC(2026, 11, 8, 23, 46, 10);
    const config = createRadarConfig({
      retrospectiveWindowMinutes: 0,
      pollIntervalMs: 75_000,
      minVisibilityPollGapMs: 10_000,
      maxRetries: 0,
    });

    const ingestion = new RadarIngestion({
      config,
      source: createRadarSource(config, fetchMock),
      storage,
      browserDecoder: async () => ({ naturalWidth: 500, naturalHeight: 700 }),
      logger: silentLogger,
      now: () => new Date(clockMs),
    });

    const p1 = ingestion.pollOnce();
    const p2 = ingestion.pollOnce();
    expect(p1).toBe(p2);
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    resolveFetch!(makePngResponse(realPng2346));
    const res1 = await p1;
    expect(res1.downloadedCount).toBe(1);

    // Simular start + visibilitychange tras 20 s
    ingestion.start();
    clockMs += 20_000;
    const fetchQuick404 = vi.spyOn(ingestion as unknown as { pollOnce: () => Promise<unknown> }, 'pollOnce');
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(fetchQuick404).toHaveBeenCalled();
    ingestion.stop();
  });
});
