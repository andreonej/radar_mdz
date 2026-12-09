import type { RadarFrameMetadata, RadarFrameRecord } from '../../types/radar';
import type { ProcessedRadarFrame } from '../processor/ImageProcessor';

const STORE_RAW_FRAMES = 'raw_frames';
const STORE_PROCESSED_FRAMES = 'processed_frames';
const STORE_SETTINGS = 'app_settings';

interface StoredRawFrameRow extends RadarFrameMetadata {
  pngBytes: Uint8Array;
}

function requestToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

export function stripBlob(record: RadarFrameRecord): RadarFrameMetadata {
  const { blob: _blob, ...meta } = record;
  return meta;
}

function hydrateRecord(row: StoredRawFrameRow): RadarFrameRecord {
  const { pngBytes, ...meta } = row;
  const bytesCopy = new Uint8Array(pngBytes);
  return {
    ...meta,
    blob: new Blob([bytesCopy.buffer], { type: 'image/png' }),
  };
}

async function blobToUint8Array(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') {
    return new Uint8Array(await blob.arrayBuffer());
  }
  if (typeof FileReader !== 'undefined') {
    return await new Promise<Uint8Array>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
      reader.onerror = () => reject(reader.error ?? new Error('No se pudo leer el Blob PNG'));
      reader.readAsArrayBuffer(blob);
    });
  }
  return new Uint8Array(await new Response(blob).arrayBuffer());
}

export class RadarStorage {
  private readonly dbName: string;
  private readonly dbVersion: number;
  private dbPromise: Promise<IDBDatabase> | null = null;

  constructor(dbName = 'mendoza-radar-alert-db', dbVersion = 1) {
    this.dbName = dbName;
    this.dbVersion = dbVersion;
  }

  private openDb(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;

    this.dbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('IndexedDB no está disponible en este entorno.'));
        return;
      }

      const req = indexedDB.open(this.dbName, this.dbVersion);

      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_RAW_FRAMES)) {
          const rawStore = db.createObjectStore(STORE_RAW_FRAMES, { keyPath: 'id' });
          rawStore.createIndex('timestampUtc', 'timestampUtc', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_PROCESSED_FRAMES)) {
          db.createObjectStore(STORE_PROCESSED_FRAMES, { keyPath: 'frameId' });
        }
        if (!db.objectStoreNames.contains(STORE_SETTINGS)) {
          db.createObjectStore(STORE_SETTINGS, { keyPath: 'key' });
        }
      };

      req.onsuccess = () => {
        const db = req.result;
        db.onclose = () => {
          this.dbPromise = null;
        };
        resolve(db);
      };

      req.onerror = () => {
        this.dbPromise = null;
        reject(req.error ?? new Error('No se pudo abrir IndexedDB'));
      };
    });

    return this.dbPromise;
  }

  async hasValidFrame(id: string): Promise<boolean> {
    const db = await this.openDb();
    const tx = db.transaction(STORE_RAW_FRAMES, 'readonly');
    const store = tx.objectStore(STORE_RAW_FRAMES);
    const existing = await requestToPromise<StoredRawFrameRow | undefined>(store.get(id));
    await transactionDone(tx);
    return existing?.validationStatus === 'valid';
  }

  async getFrameById(id: string): Promise<RadarFrameRecord | null> {
    const db = await this.openDb();
    const tx = db.transaction(STORE_RAW_FRAMES, 'readonly');
    const store = tx.objectStore(STORE_RAW_FRAMES);
    const row = await requestToPromise<StoredRawFrameRow | undefined>(store.get(id));
    await transactionDone(tx);
    return row ? hydrateRecord(row) : null;
  }

  async saveFrame(
    record: RadarFrameRecord,
    maxStoredFrames = 18,
    minStoredFrames = 6,
    rawBytes?: Uint8Array
  ): Promise<void> {
    const pngBytes = rawBytes ? new Uint8Array(rawBytes) : await blobToUint8Array(record.blob);
    const row: StoredRawFrameRow = {
      ...stripBlob(record),
      pngBytes,
    };

    const db = await this.openDb();
    const retentionCap = Math.max(minStoredFrames, maxStoredFrames);

    const tx = db.transaction(STORE_RAW_FRAMES, 'readwrite');
    const store = tx.objectStore(STORE_RAW_FRAMES);
    store.put(row);

    const allRecords = await requestToPromise<StoredRawFrameRow[]>(store.getAll());
    const validSortedAsc = allRecords
      .filter((r) => r.validationStatus === 'valid')
      .sort((a, b) => a.timestampUtc.localeCompare(b.timestampUtc));

    if (validSortedAsc.length > retentionCap) {
      const toDeleteCount = validSortedAsc.length - retentionCap;
      for (let i = 0; i < toDeleteCount; i++) {
        const old = validSortedAsc[i];
        if (old) {
          store.delete(old.id);
        }
      }
    }

    await transactionDone(tx);
  }

  async getAllValidFrames(): Promise<RadarFrameRecord[]> {
    const db = await this.openDb();
    const tx = db.transaction(STORE_RAW_FRAMES, 'readonly');
    const store = tx.objectStore(STORE_RAW_FRAMES);
    const all = await requestToPromise<StoredRawFrameRow[]>(store.getAll());
    await transactionDone(tx);

    return all
      .filter((r) => r.validationStatus === 'valid')
      .sort((a, b) => a.timestampUtc.localeCompare(b.timestampUtc))
      .map(hydrateRecord);
  }

  async getValidFramesMetadata(): Promise<RadarFrameMetadata[]> {
    const db = await this.openDb();
    const tx = db.transaction(STORE_RAW_FRAMES, 'readonly');
    const store = tx.objectStore(STORE_RAW_FRAMES);
    const all = await requestToPromise<StoredRawFrameRow[]>(store.getAll());
    await transactionDone(tx);

    return all
      .filter((r) => r.validationStatus === 'valid')
      .sort((a, b) => a.timestampUtc.localeCompare(b.timestampUtc))
      .map(({ pngBytes: _pngBytes, ...meta }) => meta);
  }

  async getLatestValidFrame(): Promise<RadarFrameRecord | null> {
    const frames = await this.getAllValidFrames();
    return frames.length > 0 ? (frames[frames.length - 1] ?? null) : null;
  }

  async saveProcessedFrame(processed: ProcessedRadarFrame): Promise<void> {
    const db = await this.openDb();
    const tx = db.transaction(STORE_PROCESSED_FRAMES, 'readwrite');
    tx.objectStore(STORE_PROCESSED_FRAMES).put(processed);
    await transactionDone(tx);
  }

  async getProcessedFrame(frameId: string): Promise<ProcessedRadarFrame | null> {
    const db = await this.openDb();
    const tx = db.transaction(STORE_PROCESSED_FRAMES, 'readonly');
    const res = await requestToPromise<ProcessedRadarFrame | undefined>(
      tx.objectStore(STORE_PROCESSED_FRAMES).get(frameId)
    );
    await transactionDone(tx);
    return res ?? null;
  }

  async getAllProcessedFrames(): Promise<ProcessedRadarFrame[]> {
    const db = await this.openDb();
    const tx = db.transaction(STORE_PROCESSED_FRAMES, 'readonly');
    const all = await requestToPromise<ProcessedRadarFrame[]>(
      tx.objectStore(STORE_PROCESSED_FRAMES).getAll()
    );
    await transactionDone(tx);
    return all.sort((a, b) => a.timestampUtc.localeCompare(b.timestampUtc));
  }

  async clearProcessedFrames(): Promise<void> {
    const db = await this.openDb();
    const tx = db.transaction(STORE_PROCESSED_FRAMES, 'readwrite');
    tx.objectStore(STORE_PROCESSED_FRAMES).clear();
    await transactionDone(tx);
  }

  async clearAll(): Promise<void> {
    const db = await this.openDb();
    const tx = db.transaction([STORE_RAW_FRAMES, STORE_PROCESSED_FRAMES], 'readwrite');
    tx.objectStore(STORE_RAW_FRAMES).clear();
    tx.objectStore(STORE_PROCESSED_FRAMES).clear();
    await transactionDone(tx);
  }

  async close(): Promise<void> {
    if (!this.dbPromise) return;
    const db = await this.dbPromise;
    db.close();
    this.dbPromise = null;
  }
}
