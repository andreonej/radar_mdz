import type { GeoPoint } from '../geography';

export type LocationSource = 'gps' | 'manual';
export interface StoredLocation { point: GeoPoint; accuracyMeters: number; source: LocationSource; savedAtUtc: string; }
/** Subconjunto de la API Storage del navegador (permite inyectar un doble en tests). */
export type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export const LOCATION_KEY = 'mendoza-radar:location:v1';
export const REMEMBER_KEY = 'mendoza-radar:remember-location:v1';

function defaultStorage(): KeyValueStorage | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
}

/** Recordar la ubicación está activado salvo que la persona lo haya desactivado explícitamente. */
export function loadRememberPreference(storage: KeyValueStorage | null = defaultStorage()): boolean {
  try { return storage?.getItem(REMEMBER_KEY) !== '0'; } catch { return true; }
}

export function saveRememberPreference(remember: boolean, storage: KeyValueStorage | null = defaultStorage()): void {
  try { storage?.setItem(REMEMBER_KEY, remember ? '1' : '0'); } catch { /* almacenamiento no disponible */ }
}

export function loadStoredLocation(storage: KeyValueStorage | null = defaultStorage()): StoredLocation | null {
  try {
    const raw = storage?.getItem(LOCATION_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<StoredLocation> | null;
    const lat = value?.point?.lat;
    const lon = value?.point?.lon;
    if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
    if (value?.source !== 'gps' && value?.source !== 'manual') return null;
    const accuracy = typeof value.accuracyMeters === 'number' && Number.isFinite(value.accuracyMeters) && value.accuracyMeters >= 0 ? value.accuracyMeters : 0;
    return { point: { lat, lon }, accuracyMeters: accuracy, source: value.source, savedAtUtc: typeof value.savedAtUtc === 'string' ? value.savedAtUtc : '' };
  } catch { return null; }
}

export function saveStoredLocation(location: Omit<StoredLocation, 'savedAtUtc'>, now = new Date(), storage: KeyValueStorage | null = defaultStorage()): void {
  try { storage?.setItem(LOCATION_KEY, JSON.stringify({ ...location, savedAtUtc: now.toISOString() } satisfies StoredLocation)); } catch { /* almacenamiento no disponible */ }
}

export function clearStoredLocation(storage: KeyValueStorage | null = defaultStorage()): void {
  try { storage?.removeItem(LOCATION_KEY); } catch { /* almacenamiento no disponible */ }
}
