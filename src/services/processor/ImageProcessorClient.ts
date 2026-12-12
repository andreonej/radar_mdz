import type { GeoPoint, RadarBounds } from '../geography';
import type { RadarFrameRecord } from '../../types/radar';
import type { RadarStorage } from '../radar/RadarStorage';
import type {
  WorkerProcessRequest,
  WorkerResponseMessage,
} from '../../workers/imageProcessor.worker';
import {
  processRgbaFrame,
  sampleReflectivityAtGeoPoint,
  type ProcessedRadarFrame,
  type ProcessorConfig,
} from './ImageProcessor';

export type MainThreadPngDecoder = (
  blob: Blob
) => Promise<{ width: number; height: number; rgba: Uint8ClampedArray }>;

async function defaultMainThreadDecoder(
  blob: Blob
): Promise<{ width: number; height: number; rgba: Uint8ClampedArray }> {
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('No se pudo obtener contexto 2D del Canvas.');
    }
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, bitmap.width, bitmap.height);
    ctx.drawImage(bitmap, 0, 0, bitmap.width, bitmap.height);
    const imageData = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    return {
      width: bitmap.width,
      height: bitmap.height,
      rgba: imageData.data,
    };
  } finally {
    bitmap.close();
  }
}

async function blobToArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') {
    return await blob.arrayBuffer();
  }
  if (typeof FileReader !== 'undefined') {
    return await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = () => reject(reader.error ?? new Error('Fallo leyendo Blob'));
      reader.readAsArrayBuffer(blob);
    });
  }
  return await new Response(blob).arrayBuffer();
}

export class ImageProcessorClient {
  private worker: Worker | null = null;
  private readonly pending = new Map<
    string,
    { resolve: (res: ProcessedRadarFrame) => void; reject: (err: Error) => void }
  >();
  private seq = 0;
  private readonly mainThreadDecoder?: MainThreadPngDecoder;

  constructor(options: { mainThreadDecoder?: MainThreadPngDecoder } = {}) {
    this.mainThreadDecoder = options.mainThreadDecoder;
  }

  private canUseWebWorker(): boolean {
    return (
      typeof Worker !== 'undefined' &&
      typeof OffscreenCanvas !== 'undefined' &&
      typeof createImageBitmap === 'function'
    );
  }

  private getOrCreateWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(
      new URL('../../workers/imageProcessor.worker.ts', import.meta.url),
      { type: 'module' }
    );

    worker.onmessage = (event: MessageEvent<WorkerResponseMessage>) => {
      const msg = event.data;
      const entry = this.pending.get(msg.requestId);
      if (!entry) return;
      this.pending.delete(msg.requestId);
      if (msg.ok) {
        entry.resolve(msg.result);
      } else {
        entry.reject(new Error(msg.error));
      }
    };

    worker.onerror = (err) => {
      const error = new Error(err.message || 'Error en Web Worker de procesamiento');
      for (const [, entry] of this.pending) {
        entry.reject(error);
      }
      this.pending.clear();
      this.worker?.terminate();
      this.worker = null;
    };

    this.worker = worker;
    return worker;
  }

  async processFrame(
    frame: RadarFrameRecord,
    bounds: RadarBounds,
    config?: Partial<ProcessorConfig>
  ): Promise<ProcessedRadarFrame> {
    if (this.canUseWebWorker() && !this.mainThreadDecoder) {
      const pngBytes = await blobToArrayBuffer(frame.blob);
      const worker = this.getOrCreateWorker();
      const requestId = `proc_${++this.seq}_${frame.id}`;

      return await new Promise<ProcessedRadarFrame>((resolve, reject) => {
        this.pending.set(requestId, { resolve, reject });
        const payload: WorkerProcessRequest = {
          requestId,
          frameId: frame.id,
          timestampUtc: frame.timestampUtc,
          pngBytes,
          bounds,
          config,
        };
        worker.postMessage(payload, [pngBytes]);
      });
    }

    const decode = this.mainThreadDecoder ?? defaultMainThreadDecoder;
    const decoded = await decode(frame.blob);
    return processRgbaFrame({
      frameId: frame.id,
      timestampUtc: frame.timestampUtc,
      width: decoded.width,
      height: decoded.height,
      rgba: decoded.rgba,
      bounds,
      config,
    });
  }

  async sampleReflectivityAtPoint(
    frame: RadarFrameRecord,
    point: GeoPoint,
    bounds: RadarBounds
  ) {
    const decode = this.mainThreadDecoder ?? defaultMainThreadDecoder;
    const decoded = await decode(frame.blob);
    return sampleReflectivityAtGeoPoint(decoded.rgba, decoded.width, decoded.height, point, bounds);
  }

  async processAndCacheFrame(
    frame: RadarFrameRecord,
    storage: RadarStorage,
    bounds: RadarBounds,
    config?: Partial<ProcessorConfig>,
    forceRecompute = false
  ): Promise<ProcessedRadarFrame> {
    if (!forceRecompute) {
      const cached = await storage.getProcessedFrame(frame.id);
      // Los frames procesados anteriores a la huella de precipitación deben regenerarse.
      if (cached && Array.isArray(cached.precipitationAreas)) return cached;
    }

    const processed = await this.processFrame(frame, bounds, config);
    await storage.saveProcessedFrame(processed);
    return processed;
  }

  dispose(): void {
    for (const [, entry] of this.pending) {
      entry.reject(new Error('ImageProcessorClient terminado.'));
    }
    this.pending.clear();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }
}
