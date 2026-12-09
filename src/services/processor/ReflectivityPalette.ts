export interface ReflectivityBand {
  id: string;
  label: string;
  minDbz: number;
  maxDbz: number;
  representativeDbz: number;
  r: number;
  g: number;
  b: number;
  hex: string;
}

export interface PaletteClassificationOptions {
  /** Alpha mínimo para considerar un píxel como eco válido (visor oficial usa >= 180) */
  minAlpha: number;
  /** Distancia euclidiana RGB máxima para absorber antialiasing o variaciones leves */
  maxColorDistance: number;
  /** Banda personalizada opcional en lugar de la paleta oficial */
  bands?: readonly ReflectivityBand[];
}

export interface PixelClassification {
  band: ReflectivityBand;
  dbz: number;
  exactMatch: boolean;
  colorDistance: number;
}

/**
 * Escala oficial de reflectividad extraída de PALETA_DBZ en
 * https://www2.contingencias.mendoza.gov.ar/radar/web/
 * y verificada byte a byte contra PNG reales.
 */
export const OFFICIAL_DBZ_PALETTE: readonly ReflectivityBand[] = [
  { id: '70-80', label: '70 - 80 dBZ', minDbz: 70, maxDbz: 80, representativeDbz: 75.0, r: 211, g: 211, b: 211, hex: '#d3d3d3' },
  { id: '65-70', label: '65 - 70 dBZ', minDbz: 65, maxDbz: 70, representativeDbz: 67.5, r: 128, g: 128, b: 128, hex: '#808080' },
  { id: '60-65', label: '60 - 65 dBZ', minDbz: 60, maxDbz: 65, representativeDbz: 62.5, r: 253, g: 52,  b: 28,  hex: '#fd341c' },
  { id: '57-60', label: '57 - 60 dBZ', minDbz: 57, maxDbz: 60, representativeDbz: 58.5, r: 254, g: 95,  b: 5,   hex: '#fe5f05' },
  { id: '54-57', label: '54 - 57 dBZ', minDbz: 54, maxDbz: 57, representativeDbz: 55.5, r: 254, g: 154, b: 88,  hex: '#fe9a58' },
  { id: '51-54', label: '51 - 54 dBZ', minDbz: 51, maxDbz: 54, representativeDbz: 52.5, r: 254, g: 250, b: 3,   hex: '#fefa03' },
  { id: '48-51', label: '48 - 51 dBZ', minDbz: 48, maxDbz: 51, representativeDbz: 49.5, r: 250, g: 196, b: 49,  hex: '#fac431' },
  { id: '45-48', label: '45 - 48 dBZ', minDbz: 45, maxDbz: 48, representativeDbz: 46.5, r: 210, g: 136, b: 59,  hex: '#d2883b' },
  { id: '42-45', label: '42 - 45 dBZ', minDbz: 42, maxDbz: 45, representativeDbz: 43.5, r: 192, g: 100, b: 135, hex: '#c06487' },
  { id: '39-42', label: '39 - 42 dBZ', minDbz: 39, maxDbz: 42, representativeDbz: 40.5, r: 200, g: 15,  b: 134, hex: '#c80f86' },
  { id: '36-39', label: '36 - 39 dBZ', minDbz: 36, maxDbz: 39, representativeDbz: 37.5, r: 110, g: 13,  b: 198, hex: '#6e0dc6' },
  { id: '35-36', label: '35 - 36 dBZ', minDbz: 35, maxDbz: 36, representativeDbz: 35.5, r: 28,  g: 71,  b: 232, hex: '#1c47e8' },
  { id: '30-35', label: '30 - 35 dBZ', minDbz: 30, maxDbz: 35, representativeDbz: 32.5, r: 8,   g: 127, b: 219, hex: '#087fdb' },
  { id: '20-30', label: '20 - 30 dBZ', minDbz: 20, maxDbz: 30, representativeDbz: 25.0, r: 0,   g: 112, b: 0,   hex: '#007000' },
  { id: '10-20', label: '10 - 20 dBZ', minDbz: 10, maxDbz: 20, representativeDbz: 15.0, r: 0,   g: 90,  b: 0,   hex: '#005a00' },
  { id: '5-10',  label: '5 - 10 dBZ',  minDbz: 5,  maxDbz: 10, representativeDbz: 7.5,  r: 72,  g: 61,  b: 139, hex: '#483d8b' },
];

export const DEFAULT_PALETTE_OPTIONS: PaletteClassificationOptions = {
  minAlpha: 180,
  maxColorDistance: 45,
};

function packRgb(r: number, g: number, b: number): number {
  return ((r & 0xff) << 16) | ((g & 0xff) << 8) | (b & 0xff);
}

export class ReflectivityPaletteClassifier {
  private readonly bands: readonly ReflectivityBand[];
  private readonly minAlpha: number;
  private readonly maxColorDistanceSq: number;
  private readonly exactLookup = new Map<number, ReflectivityBand>();

  constructor(options: Partial<PaletteClassificationOptions> = {}) {
    this.bands = options.bands ?? OFFICIAL_DBZ_PALETTE;
    this.minAlpha = options.minAlpha ?? DEFAULT_PALETTE_OPTIONS.minAlpha;
    const maxDist = options.maxColorDistance ?? DEFAULT_PALETTE_OPTIONS.maxColorDistance;
    this.maxColorDistanceSq = maxDist * maxDist;

    for (const band of this.bands) {
      this.exactLookup.set(packRgb(band.r, band.g, band.b), band);
    }
  }

  classifyPixel(r: number, g: number, b: number, a: number): PixelClassification | null {
    if (a < this.minAlpha) {
      return null;
    }

    const exact = this.exactLookup.get(packRgb(r, g, b));
    if (exact) {
      return {
        band: exact,
        dbz: exact.representativeDbz,
        exactMatch: true,
        colorDistance: 0,
      };
    }

    let bestBand: ReflectivityBand | null = null;
    let bestDistSq = Infinity;

    for (let i = 0; i < this.bands.length; i++) {
      const band = this.bands[i]!;
      const dr = r - band.r;
      const dg = g - band.g;
      const db = b - band.b;
      const distSq = dr * dr + dg * dg + db * db;
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        bestBand = band;
      }
    }

    if (!bestBand || bestDistSq > this.maxColorDistanceSq) {
      return null;
    }

    return {
      band: bestBand,
      dbz: bestBand.representativeDbz,
      exactMatch: false,
      colorDistance: Math.sqrt(bestDistSq),
    };
  }
}
