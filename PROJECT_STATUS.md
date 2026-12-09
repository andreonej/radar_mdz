# PROJECT_STATUS — Mendoza Radar Alert

**Última actualización:** 2026-12-08 (UTC-3) / `2026-12-09T01:23Z`  
**Fase actual:** Fase 6 — Interfaz PWA Mobile-First (**IMPLEMENTADA**)  
**Próxima fase:** Fase 7 — Fixtures reales, Tests E2E y Documentación final

---

## Resumen de Estado por Fase

| Fase | Nombre | Estado | Notas |
|---|---|---|---|
| **Fase 0** | Investigación de fuente oficial y validación | **APROBADA** | Documentado en [`docs/DATA_SOURCE.md`](./docs/DATA_SOURCE.md). |
| **Fase 1** | Scaffolding PWA + Motor de Ingesta (`RadarIngestion`) | **APROBADA** | Proxy CORS dev verificado en vivo, IndexedDB, 12/12 tests. |
| **Fase 2** | Georreferenciación (`Geography`) | **APROBADA** | `EPSG:3857` + Haversine + validación cruzada GLM, 7/7 tests propios. |
| **Fase 3** | Procesamiento de Imágenes (`ImageProcessor` + Web Worker) | **APROBADA** | `ReflectivityPalette.ts`, `ClutterMask.ts`, `ImageProcessor.ts`, Web Worker + cache `processed_frames`, 5/5 tests propios. |
| **Fase 4** | Tracking de Celdas (`CellTracker`) | **APROBADA** | Asociación multi-criterio, `SPLIT`/`MERGE`/`COASTED`/`DISSIPATED`, cinemática por `dt` real y confianza degradable. 6/6 tests propios (30/30 acumulados). |
| **Fase 5** | Proyección y Motor de Alertas (`AlertEngine`) | **IMPLEMENTADA** | Proyección 15/30/45 min, radio de tolerancia explícitamente no probabilístico, riesgo configurable, aproximación/alejamiento, gating por frescura/confianza, cooldown, sonido y adaptadores HTTP/ntfy. |
| **Fase 6** | Interfaz PWA Mobile-First | **IMPLEMENTADA** | Dashboard adaptable, mapa Leaflet oscuro con overlay radar y núcleos, control temporal, estado operativo, proyecciones, sonido opcional e instalación PWA. |
| **Fase 7** | Fixtures reales, Tests E2E (Playwright) y Documentación final | **PENDIENTE** | Fixtures reales `20261208/234600..235200_dbz.png` validados en pipeline completo hasta tracking. |

---

## Resultados Verificados (Fase 4)

- **Typecheck (`tsc --noEmit`):** 0 errores
- **Tests (`vitest run`):** 5 archivos, **30/30 tests pasando** (`pngValidation.test.ts`: 4, `geography.test.ts`: 7, `ingestion.test.ts`: 8, `processor.test.ts`: 5, `cellTracker.test.ts`: 6)
- **Build (`vite build`):** Exitoso (`dist/assets/index-Dn-k--fb.js`, 37 módulos)

## Resultados Verificados (Fase 6)

- **Build (`npm.cmd run build`):** Exitoso; genera bundle, manifest y service worker PWA.
- **Typecheck (`tsc --noEmit`):** 0 errores.

---

## Pendientes para Siguientes Fases

- **Fase 5:** Calibrar con datos meteorológicos los umbrales predeterminados (35/45/60 dBZ, radio 100 km, crecimiento del radio de incertidumbre 8 km/h). El radio es una tolerancia configurable, no una probabilidad validada. El destino de notificaciones externas y las credenciales de Telegram/Web Push quedan para despliegue backend.
- **Fase 6:** Validar visualmente la superposición en navegador y configurar hosting de producción para servir el proxy CORS junto a la PWA.
- **Fase 7:** Agregar pruebas E2E y revisión final con fixtures reales en el pipeline completo.
