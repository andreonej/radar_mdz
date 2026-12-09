import type { RadarBounds } from '../services/geography';
import { processRgbaFrame, type ProcessedRadarFrame, type ProcessorConfig } from '../services/processor/ImageProcessor';

export interface WorkerProcessRequest {
  requestId: string;
  frameId: string;
  timestampUtc: string;
  pngBytes: ArrayBuffer;
  bounds: RadarBounds;
  config?: Partial<ProcessorConfig>;
}

export interface WorkerProcessResponse {
  requestId: string;
  ok: true;
  result: ProcessedRadarFrame;
}

export interface WorkerProcessError {
  requestId: string;
  ok: false;
  error: string;
}

export type WorkerResponseMessage = WorkerProcessResponse | WorkerProcessError;

async function decodePngToRgba(
  pngBytes: ArrayBuffer
): Promise<{ width: number; height: number; rgba: Uint8ClampedArray }> {
  const blob = new Blob([pngBytes], { type: 'image/png' });
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('No se pudo inicializar contexto 2D en OffscreenCanvas.');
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

self.onmessage = async (event: MessageEvent<WorkerProcessRequest>) => {
  const req = event.data;
  try {
    const { width, height, rgba } = await decodePngToRgba(req.pngBytes);
    const result = processRgbaFrame({
      frameId: req.frameId,
      timestampUtc: req.timestampUtc,
      width,
      height,
      rgba,
      bounds: req.bounds,
      config: req.config,
    });
    const response: WorkerProcessResponse = {
      requestId: req.requestId,
      ok: true,
      result,
    };
    self.postMessage(response);
  } catch (err) {
    const response: WorkerProcessError = {
      requestId: req.requestId,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(response);
  }
};
