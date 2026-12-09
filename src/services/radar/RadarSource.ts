import type { RadarConfig } from '../../config/radarConfig';
import type {
  FrameCandidate,
  RadarFetchFailure,
  RadarFetchResult,
  RadarSource,
  RadarSourceMode,
} from '../../types/radar';

const ALLOWED_RELATIVE_PATH_RE = /^\d{8}\/(\d{6}_dbz\.png|\d{6}\.png)$/;

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface RadarSourceOptions {
  mode: RadarSourceMode;
  baseUrl: string;
  timeoutMs: number;
  maxRetries: number;
  retryDelayMs: number;
  fetchImpl?: FetchLike;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function isValidRadarRelativePath(relativePath: string): boolean {
  return ALLOWED_RELATIVE_PATH_RE.test(relativePath);
}

export class HttpRadarSource implements RadarSource {
  readonly mode: RadarSourceMode;
  readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;
  private readonly fetchImpl: FetchLike;

  constructor(options: RadarSourceOptions) {
    this.mode = options.mode;
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs;
    this.maxRetries = options.maxRetries;
    this.retryDelayMs = options.retryDelayMs;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  }

  buildUrl(relativePath: string): string {
    const cleanPath = relativePath.replace(/^\/+/, '');
    if (!isValidRadarRelativePath(cleanPath)) {
      throw new Error(`Invalid radar relative path rejected: "${relativePath}"`);
    }
    return `${this.baseUrl}/${cleanPath}`;
  }

  async fetchFrame(candidate: FrameCandidate, externalSignal?: AbortSignal): Promise<RadarFetchResult> {
    if (!isValidRadarRelativePath(candidate.relativePath)) {
      return {
        ok: false,
        sourceUrl: candidate.relativePath,
        code: 'INVALID_PATH',
        message: `Ruta de radar no permitida: ${candidate.relativePath}`,
        retryable: false,
      };
    }

    const sourceUrl = this.buildUrl(candidate.relativePath);
    let lastFailure: RadarFetchFailure | null = null;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      if (externalSignal?.aborted) {
        return {
          ok: false,
          sourceUrl,
          code: 'TIMEOUT',
          message: 'Operación abortada por el controlador externo.',
          retryable: false,
        };
      }

      const attemptResult = await this.executeSingleAttempt(sourceUrl, externalSignal);
      if (attemptResult.ok) {
        return attemptResult;
      }

      lastFailure = attemptResult;
      if (!attemptResult.retryable || attempt === this.maxRetries) {
        return attemptResult;
      }

      await sleep(this.retryDelayMs * (attempt + 1), externalSignal);
    }

    return (
      lastFailure ?? {
        ok: false,
        sourceUrl,
        code: 'NETWORK_ERROR',
        message: 'Error desconocido al descargar frame.',
        retryable: false,
      }
    );
  }

  private async executeSingleAttempt(
    sourceUrl: string,
    externalSignal?: AbortSignal
  ): Promise<RadarFetchResult> {
    const timeoutController = new AbortController();
    let timedOut = false;

    const onExternalAbort = () => timeoutController.abort();
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      timeoutController.abort();
    }, this.timeoutMs);

    try {
      const response = await this.fetchImpl(sourceUrl, {
        method: 'GET',
        mode: 'cors',
        cache: 'no-store',
        signal: timeoutController.signal,
      });

      if (response.type === 'opaque') {
        return {
          ok: false,
          sourceUrl,
          code: 'CORS_BLOCKED',
          message: 'Respuesta opaca no legible por restricción CORS.',
          retryable: false,
        };
      }

      if (response.status === 404) {
        return {
          ok: false,
          sourceUrl,
          code: 'NOT_FOUND',
          httpStatus: 404,
          message: 'Imagen aún no publicada o inexistente (HTTP 404).',
          retryable: false,
        };
      }

      if (!response.ok) {
        const retryable = response.status >= 500 || response.status === 429;
        return {
          ok: false,
          sourceUrl,
          code: 'HTTP_ERROR',
          httpStatus: response.status,
          message: `Error HTTP ${response.status} al consultar radar.`,
          retryable,
        };
      }

      const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
      if (!contentType.includes('image/png')) {
        return {
          ok: false,
          sourceUrl,
          code: 'INVALID_CONTENT_TYPE',
          httpStatus: response.status,
          message: `Content-Type inesperado: "${contentType || 'desconocido'}"`,
          retryable: false,
        };
      }

      const buffer = await response.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const blob = new Blob([bytes], { type: 'image/png' });

      return {
        ok: true,
        sourceUrl,
        blob,
        bytes,
        contentType,
        lastModified: response.headers.get('last-modified'),
      };
    } catch (err) {
      if (timedOut) {
        return {
          ok: false,
          sourceUrl,
          code: 'TIMEOUT',
          message: `Timeout superado (${this.timeoutMs} ms) al descargar ${sourceUrl}`,
          retryable: true,
        };
      }

      if (err instanceof DOMException && err.name === 'AbortError') {
        return {
          ok: false,
          sourceUrl,
          code: 'TIMEOUT',
          message: 'Descarga cancelada.',
          retryable: false,
        };
      }

      const msg = err instanceof Error ? err.message : String(err);
      const looksLikeCors =
        this.mode === 'direct' &&
        (msg.toLowerCase().includes('cors') || msg.toLowerCase().includes('failed to fetch'));

      return {
        ok: false,
        sourceUrl,
        code: looksLikeCors ? 'CORS_BLOCKED' : 'NETWORK_ERROR',
        message: looksLikeCors
          ? `Acceso directo bloqueado por política CORS del servidor origen (${msg}).`
          : `Error de red al descargar ${sourceUrl}: ${msg}`,
        retryable: !looksLikeCors,
      };
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  }
}

export function createRadarSource(config: RadarConfig, fetchImpl?: FetchLike): RadarSource {
  const baseUrl = config.sourceMode === 'direct' ? config.officialBaseUrl : config.proxyBaseUrl;
  return new HttpRadarSource({
    mode: config.sourceMode,
    baseUrl,
    timeoutMs: config.requestTimeoutMs,
    maxRetries: config.maxRetries,
    retryDelayMs: config.retryDelayMs,
    fetchImpl,
  });
}
