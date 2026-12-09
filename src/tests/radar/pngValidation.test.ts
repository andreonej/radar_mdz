import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { inspectPngStructure, validateRadarPng } from '../../services/radar/PngValidator';

const FIXTURE_PATH = path.resolve(__dirname, '../fixtures/radar/20261208_234600_dbz.png');
const realPngBytes = new Uint8Array(fs.readFileSync(FIXTURE_PATH));

describe('PngValidator', () => {
  it('valida correctamente un PNG real 500x700 del radar de Mendoza', async () => {
    const struct = inspectPngStructure(realPngBytes);
    expect(struct).toEqual({ valid: true, width: 500, height: 700 });

    const blob = new Blob([realPngBytes], { type: 'image/png' });
    const result = await validateRadarPng(realPngBytes, blob, {
      expectedWidth: 500,
      expectedHeight: 700,
      browserDecoder: async () => ({ naturalWidth: 500, naturalHeight: 700 }),
    });
    expect(result).toEqual({ valid: true, width: 500, height: 700 });
  });

  it('rechaza contenido HTML disfrazado o bytes sin firma PNG', async () => {
    const htmlBytes = new TextEncoder().encode('<html><body>404 Not Found</body></html>');
    const blob = new Blob([htmlBytes], { type: 'image/png' });
    const result = await validateRadarPng(htmlBytes, blob);
    expect(result.valid).toBe(false);
    expect(result.reason).toBeDefined();
  });

  it('rechaza un PNG truncado sin chunk IEND', async () => {
    const truncated = realPngBytes.slice(0, realPngBytes.length - 12);
    const blob = new Blob([truncated], { type: 'image/png' });
    const result = await validateRadarPng(truncated, blob);
    expect(result.valid).toBe(false);
    expect(result.reason).toContain('IEND');
  });

  it('rechaza imágenes con naturalWidth === 0 o dimensiones incoherentes', async () => {
    const blob = new Blob([realPngBytes], { type: 'image/png' });

    const zeroDim = await validateRadarPng(realPngBytes, blob, {
      browserDecoder: async () => ({ naturalWidth: 0, naturalHeight: 700 }),
    });
    expect(zeroDim.valid).toBe(false);

    const wrongRef = await validateRadarPng(realPngBytes, blob, {
      referenceWidth: 800,
      referenceHeight: 800,
    });
    expect(wrongRef.valid).toBe(false);
  });
});
