import type { ValidationOutcome } from '../../types/radar';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

export interface BrowserImageDimensions {
  naturalWidth: number;
  naturalHeight: number;
}

export type BrowserImageDecoder = (blob: Blob) => Promise<BrowserImageDimensions>;

export interface PngValidationOptions {
  expectedWidth?: number;
  expectedHeight?: number;
  referenceWidth?: number;
  referenceHeight?: number;
  browserDecoder?: BrowserImageDecoder;
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  const b0 = bytes[offset] ?? 0;
  const b1 = bytes[offset + 1] ?? 0;
  const b2 = bytes[offset + 2] ?? 0;
  const b3 = bytes[offset + 3] ?? 0;
  return ((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0;
}

function readChunkType(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset] ?? 0,
    bytes[offset + 1] ?? 0,
    bytes[offset + 2] ?? 0,
    bytes[offset + 3] ?? 0
  );
}

/**
 * Valida firma PNG, chunk IHDR, presencia de IDAT e IEND sin requerir DOM.
 */
export function inspectPngStructure(bytes: Uint8Array): ValidationOutcome {
  if (bytes.length < 33) {
    return { valid: false, width: 0, height: 0, reason: 'Archivo demasiado pequeño para ser PNG.' };
  }

  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      return { valid: false, width: 0, height: 0, reason: 'Firma mágica PNG inválida.' };
    }
  }

  const ihdrLen = readUint32BE(bytes, 8);
  const ihdrType = readChunkType(bytes, 12);
  if (ihdrType !== 'IHDR' || ihdrLen !== 13) {
    return { valid: false, width: 0, height: 0, reason: 'Chunk IHDR ausente o inválido.' };
  }

  const width = readUint32BE(bytes, 16);
  const height = readUint32BE(bytes, 20);
  if (width <= 0 || height <= 0) {
    return { valid: false, width, height, reason: 'Dimensiones PNG no positivas.' };
  }

  let pos = 8;
  let hasIdat = false;
  let hasIend = false;

  while (pos + 12 <= bytes.length) {
    const chunkLen = readUint32BE(bytes, pos);
    const chunkType = readChunkType(bytes, pos + 4);
    const nextPos = pos + 12 + chunkLen;
    if (nextPos > bytes.length) {
      return { valid: false, width, height, reason: `Chunk ${chunkType} truncado.` };
    }
    if (chunkType === 'IDAT' && chunkLen > 0) {
      hasIdat = true;
    }
    if (chunkType === 'IEND') {
      hasIend = true;
      break;
    }
    pos = nextPos;
  }

  if (!hasIdat) {
    return { valid: false, width, height, reason: 'PNG sin datos de imagen (IDAT).' };
  }
  if (!hasIend) {
    return { valid: false, width, height, reason: 'PNG truncado sin chunk IEND.' };
  }

  return { valid: true, width, height };
}

export async function defaultBrowserImageDecoder(blob: Blob): Promise<BrowserImageDimensions> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob);
    try {
      return { naturalWidth: bitmap.width, naturalHeight: bitmap.height };
    } finally {
      bitmap.close();
    }
  }

  if (typeof Image !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const objectUrl = URL.createObjectURL(blob);
    try {
      return await new Promise<BrowserImageDimensions>((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve({ naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight });
        img.onerror = () => reject(new Error('Fallo al decodificar Blob PNG en HTMLImageElement.'));
        img.src = objectUrl;
      });
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  throw new Error('No hay decodificador de imagen disponible en este entorno.');
}

export async function validateRadarPng(
  bytes: Uint8Array,
  blob: Blob,
  options: PngValidationOptions = {}
): Promise<ValidationOutcome> {
  const structural = inspectPngStructure(bytes);
  if (!structural.valid) {
    return structural;
  }

  const { expectedWidth, expectedHeight, referenceWidth, referenceHeight, browserDecoder } = options;

  if (expectedWidth !== undefined && structural.width !== expectedWidth) {
    return {
      valid: false,
      width: structural.width,
      height: structural.height,
      reason: `Ancho inesperado: ${structural.width}px (esperado ${expectedWidth}px).`,
    };
  }

  if (expectedHeight !== undefined && structural.height !== expectedHeight) {
    return {
      valid: false,
      width: structural.width,
      height: structural.height,
      reason: `Alto inesperado: ${structural.height}px (esperado ${expectedHeight}px).`,
    };
  }

  if (referenceWidth !== undefined && structural.width !== referenceWidth) {
    return {
      valid: false,
      width: structural.width,
      height: structural.height,
      reason: `Ancho inconsistente con frames previos: ${structural.width}px vs ${referenceWidth}px.`,
    };
  }

  if (referenceHeight !== undefined && structural.height !== referenceHeight) {
    return {
      valid: false,
      width: structural.width,
      height: structural.height,
      reason: `Alto inconsistente con frames previos: ${structural.height}px vs ${referenceHeight}px.`,
    };
  }

  const canDecodeInBrowser =
    browserDecoder !== undefined || typeof createImageBitmap === 'function';

  if (canDecodeInBrowser) {
    try {
      const decode = browserDecoder ?? defaultBrowserImageDecoder;
      const decoded = await decode(blob);
      if (decoded.naturalWidth <= 0 || decoded.naturalHeight <= 0) {
        return {
          valid: false,
          width: decoded.naturalWidth,
          height: decoded.naturalHeight,
          reason: 'Imagen decodificada con naturalWidth/naturalHeight igual a 0.',
        };
      }
      if (decoded.naturalWidth !== structural.width || decoded.naturalHeight !== structural.height) {
        return {
          valid: false,
          width: decoded.naturalWidth,
          height: decoded.naturalHeight,
          reason: 'Dimensiones decodificadas no coinciden con encabezado IHDR.',
        };
      }
    } catch (err) {
      return {
        valid: false,
        width: structural.width,
        height: structural.height,
        reason: `Error al decodificar PNG: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  return structural;
}
