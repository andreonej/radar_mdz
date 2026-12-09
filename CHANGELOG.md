# Changelog

## [0.1.0] — Fase 1 (2026-12-08)
### Agregado
- Investigación técnica empírica y documentación de la fuente oficial en `docs/DATA_SOURCE.md`.
- Scaffolding Vite + React 19 + TypeScript estricto + Tailwind CSS v4 + Vitest.
- Proxy CORS restringido en desarrollo (`/api/radar`) con allowlist y `User-Agent` compatible.
- Módulo completo `RadarIngestion` (`RadarSource`, `PngValidator`, `RadarStorage`, `RadarStatus`, `RadarIngestion`).
- Fixtures reales del radar (`20261208_234600..235200_dbz.png`) y suite de tests unitarios/integración en Vitest.
- Vista diagnóstica inicial de Fase 1 en `src/app/App.tsx`.

## [0.2.0] — Fase 2 (2026-12-08)
### Agregado
- Módulo `Geography` en `src/services/geography/` (`RadarBounds.ts`, `Projection.ts`, `GeoUtils.ts`).
- Proyección `EPSG:3857` (Web Mercator) exacta para conversión bidireccional entre píxeles y coordenadas geográficas, validada contra rayos GOES-19 GLM reales (`rayos.json`) y puntos de referencia de Mendoza.
- Soporte para configuración externa de bounds (`VITE_RADAR_BOUNDS` y `localStorage`) sin modificar código fuente.
- Suite de tests geográficos en `src/tests/geography/geography.test.ts` (7 casos).

## [0.3.0] — Fase 3 (2026-12-08)
### Agregado
- Módulo `ImageProcessor` (`ReflectivityPalette.ts`, `ClutterMask.ts`, `ImageProcessor.ts`, `ImageProcessorClient.ts`) y Web Worker (`src/workers/imageProcessor.worker.ts`).
- Cache separado de resultados procesados (`processed_frames`) en `RadarStorage.ts`, regenerable sin alterar `raw_frames`.
- Suite de tests en `src/tests/processor/processor.test.ts` (5 casos incluyendo procesamiento completo del PNG real `20261208_234600_dbz.png`).

## [0.4.0] — Fase 4 (2026-12-08)
### Agregado
- Módulo `CellTracker` en `src/services/tracking/CellTracker.ts` con asociación multi-criterio, splits/merges, coasting ante cuadros faltantes, registro explícito de causas de terminación y cinemática basada en tiempo real entre frames.
- Suite de tests en `src/tests/tracking/cellTracker.test.ts` (6 escenarios incluyendo secuencia real `20261208_234600..235200`).
