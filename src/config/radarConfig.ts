import type { RadarSourceMode } from '../types/radar';

export interface RadarConfig {
  officialBaseUrl: string;
  proxyBaseUrl: string;
  sourceMode: RadarSourceMode;
  imageSuffix: string;
  cadenceMinutes: number;
  retrospectiveWindowMinutes: number;
  pollIntervalMs: number;
  minVisibilityPollGapMs: number;
  requestTimeoutMs: number;
  maxRetries: number;
  retryDelayMs: number;
  expectedWidth: number;
  expectedHeight: number;
  minStoredFrames: number;
  maxStoredFrames: number;
  onlineMaxAgeMinutes: number;
  delayedMaxAgeMinutes: number;
  localTimezone: string;
  dbName: string;
  dbVersion: number;
}

function resolveEnvString(key: string, fallback: string): string {
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  const val = env?.[key];
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : fallback;
}

export function createRadarConfig(overrides: Partial<RadarConfig> = {}): RadarConfig {
  const envMode = resolveEnvString('VITE_RADAR_SOURCE_MODE', 'proxy');
  const sourceMode: RadarSourceMode = envMode === 'direct' ? 'direct' : 'proxy';

  return {
    officialBaseUrl: 'https://www2.contingencias.mendoza.gov.ar/radar/web',
    proxyBaseUrl: resolveEnvString('VITE_RADAR_PROXY_BASE_URL', '/api/radar'),
    sourceMode,
    imageSuffix: '_dbz.png',
    cadenceMinutes: 2,
    retrospectiveWindowMinutes: 20,
    pollIntervalMs: 75_000,
    minVisibilityPollGapMs: 15_000,
    requestTimeoutMs: 10_000,
    maxRetries: 2,
    retryDelayMs: 750,
    expectedWidth: 500,
    expectedHeight: 700,
    minStoredFrames: 6,
    maxStoredFrames: 18,
    onlineMaxAgeMinutes: 6,
    delayedMaxAgeMinutes: 15,
    localTimezone: 'America/Argentina/Mendoza',
    dbName: 'mendoza-radar-alert-db',
    dbVersion: 1,
    ...overrides,
  };
}

export const defaultRadarConfig: RadarConfig = createRadarConfig();
