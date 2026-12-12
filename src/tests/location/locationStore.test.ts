import { describe, expect, it } from 'vitest';
import { LOCATION_KEY, clearStoredLocation, loadRememberPreference, loadStoredLocation, saveRememberPreference, saveStoredLocation, type KeyValueStorage } from '../../services/location';

function fakeStorage(initial: Record<string, string> = {}): KeyValueStorage & { data: Record<string, string> } {
  const data = { ...initial };
  return { data, getItem: (k) => data[k] ?? null, setItem: (k, v) => { data[k] = v; }, removeItem: (k) => { delete data[k]; } };
}

describe('LocationStore', () => {
  it('guarda y recupera la ubicación', () => {
    const storage = fakeStorage();
    saveStoredLocation({ point: { lat: -32.8801, lon: -68.8536 }, accuracyMeters: 33, source: 'gps' }, new Date('2026-12-12T15:00:00Z'), storage);
    expect(loadStoredLocation(storage)).toEqual({ point: { lat: -32.8801, lon: -68.8536 }, accuracyMeters: 33, source: 'gps', savedAtUtc: '2026-12-12T15:00:00.000Z' });
  });

  it('rechaza datos corruptos o fuera de rango', () => {
    expect(loadStoredLocation(fakeStorage({ [LOCATION_KEY]: 'no es json' }))).toBeNull();
    expect(loadStoredLocation(fakeStorage({ [LOCATION_KEY]: JSON.stringify({ point: { lat: 200, lon: 0 }, source: 'gps' }) }))).toBeNull();
    expect(loadStoredLocation(fakeStorage({ [LOCATION_KEY]: JSON.stringify({ point: { lat: -33, lon: -68 }, source: 'otro' }) }))).toBeNull();
    expect(loadStoredLocation(fakeStorage())).toBeNull();
  });

  it('clearStoredLocation borra la ubicación', () => {
    const storage = fakeStorage();
    saveStoredLocation({ point: { lat: -33, lon: -68 }, accuracyMeters: 0, source: 'manual' }, new Date(), storage);
    clearStoredLocation(storage);
    expect(loadStoredLocation(storage)).toBeNull();
  });

  it('recordar está activado por defecto y se puede desactivar', () => {
    const storage = fakeStorage();
    expect(loadRememberPreference(storage)).toBe(true);
    saveRememberPreference(false, storage);
    expect(loadRememberPreference(storage)).toBe(false);
  });

  it('no falla si el almacenamiento no está disponible', () => {
    expect(loadStoredLocation(null)).toBeNull();
    expect(() => saveStoredLocation({ point: { lat: -33, lon: -68 }, accuracyMeters: 0, source: 'gps' }, new Date(), null)).not.toThrow();
    expect(loadRememberPreference(null)).toBe(true);
  });
});
