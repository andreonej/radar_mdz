export type RadarSourceMode = 'proxy' | 'direct';

export type RadarOperationalStatus = 'ONLINE' | 'DELAYED' | 'OFFLINE' | 'ERROR';

export type FrameValidationStatus = 'valid' | 'invalid';

export interface RadarFrameMetadata {
  id: string;
  timestampUtc: string;
  timestampLocal: string;
  width: number;
  height: number;
  sourceUrl: string;
  downloadedAt: string;
  validationStatus: FrameValidationStatus;
}

export interface RadarFrameRecord extends RadarFrameMetadata {
  blob: Blob;
}

export interface FrameCandidate {
  id: string;
  timestampUtc: Date;
  folderUtc: string;
  timeSlugUtc: string;
  relativePath: string;
}

export type RadarFetchErrorCode =
  | 'NOT_FOUND'
  | 'HTTP_ERROR'
  | 'TIMEOUT'
  | 'CORS_BLOCKED'
  | 'NETWORK_ERROR'
  | 'INVALID_PATH'
  | 'INVALID_CONTENT_TYPE'
  | 'INVALID_PNG';

export interface RadarFetchSuccess {
  ok: true;
  sourceUrl: string;
  blob: Blob;
  bytes: Uint8Array;
  contentType: string;
  lastModified: string | null;
}

export interface RadarFetchFailure {
  ok: false;
  sourceUrl: string;
  code: RadarFetchErrorCode;
  httpStatus?: number;
  message: string;
  retryable: boolean;
}

export type RadarFetchResult = RadarFetchSuccess | RadarFetchFailure;

export interface RadarSource {
  readonly mode: RadarSourceMode;
  readonly baseUrl: string;
  buildUrl(relativePath: string): string;
  fetchFrame(candidate: FrameCandidate, signal?: AbortSignal): Promise<RadarFetchResult>;
}

export interface ValidationOutcome {
  valid: boolean;
  width: number;
  height: number;
  reason?: string;
}

export interface IngestionCycleSummary {
  startedAt: string;
  finishedAt: string;
  candidatesChecked: number;
  skippedCached: number;
  downloadedCount: number;
  notFoundCount: number;
  errorCount: number;
  latestFrameId: string | null;
  status: RadarOperationalStatus;
  lastError: string | null;
}

export interface RadarIngestionSnapshot {
  status: RadarOperationalStatus;
  statusMessage: string;
  isPolling: boolean;
  isDataFreshForAlerts: boolean;
  latestFrame: RadarFrameMetadata | null;
  storedFrameCount: number;
  lastPollAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  sourceMode: RadarSourceMode;
}
