import { defaultRadarConfig, type RadarConfig } from '../../config/radarConfig';
import type {
  IngestionCycleSummary,
  RadarFrameRecord,
  RadarIngestionSnapshot,
  RadarSource,
} from '../../types/radar';
import { StructuredLogger } from '../../utils/logger';
import { formatMendozaLocalTimestamp, generateBackwardCandidates } from '../../utils/time';
import { validateRadarPng, type BrowserImageDecoder } from './PngValidator';
import { createRadarSource } from './RadarSource';
import { evaluateRadarStatus } from './RadarStatus';
import { RadarStorage, stripBlob } from './RadarStorage';

export type SnapshotListener = (snapshot: RadarIngestionSnapshot) => void;

export interface RadarIngestionDeps {
  config?: RadarConfig;
  source?: RadarSource;
  storage?: RadarStorage;
  browserDecoder?: BrowserImageDecoder;
  logger?: StructuredLogger;
  now?: () => Date;
}

export class RadarIngestion {
  private readonly config: RadarConfig;
  private readonly source: RadarSource;
  private readonly storage: RadarStorage;
  private readonly browserDecoder?: BrowserImageDecoder;
  private readonly logger: StructuredLogger;
  private readonly now: () => Date;

  private readonly listeners = new Set<SnapshotListener>();
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private activePollPromise: Promise<IngestionCycleSummary> | null = null;
  private activeAbortController: AbortController | null = null;
  private visibilityListenerAttached = false;

  private lastPollAtMs: number | null = null;
  private lastSuccessAtIso: string | null = null;
  private lastError: string | null = null;
  private hadBlockingError = false;

  private snapshot: RadarIngestionSnapshot;

  constructor(deps: RadarIngestionDeps = {}) {
    this.config = deps.config ?? defaultRadarConfig;
    this.source = deps.source ?? createRadarSource(this.config);
    this.storage = deps.storage ?? new RadarStorage(this.config.dbName, this.config.dbVersion);
    this.browserDecoder = deps.browserDecoder;
    this.logger = deps.logger ?? new StructuredLogger('RadarIngestion');
    this.now = deps.now ?? (() => new Date());

    this.snapshot = {
      status: 'OFFLINE',
      statusMessage: 'Inicializando ingesta de radar...',
      isPolling: false,
      isDataFreshForAlerts: false,
      latestFrame: null,
      storedFrameCount: 0,
      lastPollAt: null,
      lastSuccessAt: null,
      lastError: null,
      sourceMode: this.source.mode,
    };
  }

  getSnapshot(): RadarIngestionSnapshot {
    return this.snapshot;
  }

  subscribe(listener: SnapshotListener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emitSnapshot(): void {
    for (const listener of this.listeners) {
      listener(this.snapshot);
    }
  }

  async hydrateFromStorage(): Promise<void> {
    const validFrames = await this.storage.getAllValidFrames();
    const latest = validFrames.length > 0 ? validFrames[validFrames.length - 1] ?? null : null;
    const latestMeta = latest ? stripBlob(latest) : null;
    const evalStatus = evaluateRadarStatus({
      latestFrame: latestMeta,
      now: this.now(),
      config: this.config,
      lastFetchError: this.lastError,
      hadBlockingError: this.hadBlockingError,
    });

    this.snapshot = {
      ...this.snapshot,
      status: evalStatus.status,
      statusMessage: evalStatus.statusMessage,
      isDataFreshForAlerts: evalStatus.isDataFreshForAlerts,
      latestFrame: latestMeta,
      storedFrameCount: validFrames.length,
    };
    this.emitSnapshot();
  }

  start(): void {
    if (this.pollTimer !== null) return;

    void this.hydrateFromStorage().finally(() => {
      void this.pollOnce();
    });

    this.pollTimer = setInterval(() => {
      void this.pollOnce();
    }, this.config.pollIntervalMs);

    if (typeof document !== 'undefined' && !this.visibilityListenerAttached) {
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
      this.visibilityListenerAttached = true;
    }

    this.logger.info('Motor de ingesta iniciado', {
      pollIntervalMs: this.config.pollIntervalMs,
      sourceMode: this.source.mode,
      baseUrl: this.source.baseUrl,
    });
  }

  stop(): void {
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }

    if (typeof document !== 'undefined' && this.visibilityListenerAttached) {
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
      this.visibilityListenerAttached = false;
    }

    this.activeAbortController?.abort();
    this.activeAbortController = null;
    this.logger.info('Motor de ingesta detenido');
  }

  private readonly handleVisibilityChange = (): void => {
    if (typeof document === 'undefined' || document.visibilityState !== 'visible') {
      return;
    }
    const elapsed = this.lastPollAtMs === null ? Infinity : this.now().getTime() - this.lastPollAtMs;
    if (elapsed >= this.config.minVisibilityPollGapMs && this.activePollPromise === null) {
      this.logger.info('Pestaña visible nuevamente: disparando consulta inmediata');
      void this.pollOnce();
    }
  };

  pollOnce(): Promise<IngestionCycleSummary> {
    if (this.activePollPromise) {
      return this.activePollPromise;
    }

    this.activePollPromise = this.runPollCycle().finally(() => {
      this.activePollPromise = null;
      this.activeAbortController = null;
    });

    return this.activePollPromise;
  }

  private async runPollCycle(): Promise<IngestionCycleSummary> {
    const startTime = this.now();
    const startedAtIso = startTime.toISOString();
    this.lastPollAtMs = startTime.getTime();

    const abortController = new AbortController();
    this.activeAbortController = abortController;

    this.snapshot = {
      ...this.snapshot,
      isPolling: true,
      lastPollAt: startedAtIso,
    };
    this.emitSnapshot();

    const candidates = generateBackwardCandidates(
      startTime,
      this.config.retrospectiveWindowMinutes,
      this.config.cadenceMinutes,
      this.config.imageSuffix
    );

    let skippedCached = 0;
    let downloadedCount = 0;
    let notFoundCount = 0;
    let errorCount = 0;
    let cycleError: string | null = null;
    let hadBlockingError = false;

    const existingFrames = await this.storage.getAllValidFrames();
    const latestExisting =
      existingFrames.length > 0 ? existingFrames[existingFrames.length - 1] ?? null : null;
    let refWidth = latestExisting?.width ?? this.config.expectedWidth;
    let refHeight = latestExisting?.height ?? this.config.expectedHeight;

    for (const candidate of candidates) {
      if (abortController.signal.aborted) {
        break;
      }

      const alreadyStored = await this.storage.hasValidFrame(candidate.id);
      if (alreadyStored) {
        skippedCached++;
        continue;
      }

      const fetchRes = await this.source.fetchFrame(candidate, abortController.signal);
      if (!fetchRes.ok) {
        if (fetchRes.code === 'NOT_FOUND') {
          notFoundCount++;
          continue;
        }

        errorCount++;
        cycleError = fetchRes.message;
        hadBlockingError = true;
        this.logger.warn('Fallo al descargar candidato', {
          candidateId: candidate.id,
          code: fetchRes.code,
          message: fetchRes.message,
        });

        if (fetchRes.code === 'CORS_BLOCKED') {
          break;
        }
        continue;
      }

      const validation = await validateRadarPng(fetchRes.bytes, fetchRes.blob, {
        expectedWidth: this.config.expectedWidth,
        expectedHeight: this.config.expectedHeight,
        referenceWidth: refWidth,
        referenceHeight: refHeight,
        browserDecoder: this.browserDecoder,
      });

      if (!validation.valid) {
        errorCount++;
        cycleError = validation.reason ?? 'PNG inválido';
        hadBlockingError = true;
        this.logger.warn('Imagen descartada por validación', {
          candidateId: candidate.id,
          reason: validation.reason,
          sourceUrl: fetchRes.sourceUrl,
        });
        continue;
      }

      refWidth = validation.width;
      refHeight = validation.height;

      const downloadedAt = this.now().toISOString();
      const record: RadarFrameRecord = {
        id: candidate.id,
        timestampUtc: candidate.timestampUtc.toISOString(),
        timestampLocal: formatMendozaLocalTimestamp(
          candidate.timestampUtc,
          this.config.localTimezone
        ),
        width: validation.width,
        height: validation.height,
        blob: fetchRes.blob,
        sourceUrl: fetchRes.sourceUrl,
        downloadedAt,
        validationStatus: 'valid',
      };

      await this.storage.saveFrame(
        record,
        this.config.maxStoredFrames,
        this.config.minStoredFrames,
        fetchRes.bytes
      );
      downloadedCount++;
      this.lastSuccessAtIso = downloadedAt;
      this.logger.info('Frame válido almacenado', {
        id: record.id,
        dimensions: `${record.width}x${record.height}`,
      });
    }

    const updatedFrames = await this.storage.getAllValidFrames();
    const latestValid =
      updatedFrames.length > 0 ? updatedFrames[updatedFrames.length - 1] ?? null : null;
    const latestMeta = latestValid ? stripBlob(latestValid) : null;

    if (downloadedCount > 0) {
      this.lastError = null;
      this.hadBlockingError = false;
    } else if (cycleError !== null) {
      this.lastError = cycleError;
      this.hadBlockingError = hadBlockingError;
    } else {
      this.lastError = null;
      this.hadBlockingError = false;
    }

    const endNow = this.now();
    const evaluated = evaluateRadarStatus({
      latestFrame: latestMeta,
      now: endNow,
      config: this.config,
      lastFetchError: this.lastError,
      hadBlockingError: this.hadBlockingError,
    });

    this.snapshot = {
      status: evaluated.status,
      statusMessage: evaluated.statusMessage,
      isPolling: false,
      isDataFreshForAlerts: evaluated.isDataFreshForAlerts,
      latestFrame: latestMeta,
      storedFrameCount: updatedFrames.length,
      lastPollAt: startedAtIso,
      lastSuccessAt: this.lastSuccessAtIso,
      lastError: this.lastError,
      sourceMode: this.source.mode,
    };
    this.emitSnapshot();

    return {
      startedAt: startedAtIso,
      finishedAt: endNow.toISOString(),
      candidatesChecked: candidates.length,
      skippedCached,
      downloadedCount,
      notFoundCount,
      errorCount,
      latestFrameId: latestMeta?.id ?? null,
      status: evaluated.status,
      lastError: this.lastError,
    };
  }
}
