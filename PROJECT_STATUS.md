# PROJECT_STATUS — Mendoza Radar Alert

**Última actualización:** 2026-12-08 (UTC-3) / `2026-12-09T01:23Z`  
**Fase actual:** Fase 4 — Tracking de Celdas (`CellTracker`) (**APROBADA**)  
**Próxima fase:** Fase 5 — Proyección y Motor de Alertas (`AlertEngine`)

---

## Resumen de Estado por Fase

| Fase | Nombre | Estado | Notas |
|---|---|---|---|
| **Fase 0** | Investigación de fuente oficial y validación | **APROBADA** | Documentado en [`docs/DATA_SOURCE.md`](./docs/DATA_SOURCE.md). |
| **Fase 1** | Scaffolding PWA + Motor de Ingesta (`RadarIngestion`) | **APROBADA** | Proxy CORS dev verificado en vivo, IndexedDB, 12/12 tests. |
| **Fase 2** | Georreferenciación (`Geography`) | **APROBADA** | `EPSG:3857` + Haversine + validación cruzada GLM, 7/7 tests propios. |
| **Fase 3** | Procesamiento de Imágenes (`ImageProcessor` + Web Worker) | **APROBADA** | `ReflectivityPalette.ts`, `ClutterMask.ts`, `ImageProcessor.ts`, Web Worker + cache `processed_frames`, 5/5 tests propios. |
| **Fase 4** | Tracking de Celdas (`CellTracker`) | **APROBADA** | Asociación multi-criterio, `SPLIT`/`MERGE`/`COASTED`/`DISSIPATED`, cinemática por `dt` real y confianza degradable. 6/6 tests propios (30/30 acumulados). |
| **Fase 5** | Proyección y Motor de Alertas (`AlertEngine`) | **PENDIENTE** | Cono de incertidumbre (15/30/45 min), evaluación de riesgo, cooldown por `cellId`, sonido y hooks externos. |
| **Fase 6** | Interfaz PWA Mobile-First | **PENDIENTE** | Mapa Leaflet oscuro, reproductor temporal `America/Argentina/Mendoza`, estado operativo, `vite-plugin-pwa`. |
| **Fase 7** | Fixtures reales, Tests E2E (Playwright) y Documentación final | **PENDIENTE** | Fixtures reales `20261208/234600..235200_dbz.png` validados en pipeline completo hasta tracking. |

---

## Resultados Verificados (Fase 4)

- **Typecheck (`tsc --noEmit`):** 0 errores
- **Tests (`vitest run`):** 5 archivos, **30/30 tests pasando** (`pngValidation.test.ts`: 4, `geography.test.ts`: 7, `ingestion.test.ts`: 8, `processor.test.ts`: 5, `cellTracker.test.ts`: 6)
- **Build (`vite build`):** Exitoso (`dist/assets/index-Dn-k--fb.js`, 37 módulos)

---

## Pendientes para Siguientes Fases

- **Fase 5:** Implementar `AlertEngine` (proyección 15/30/45 min, cono de tolerancia, niveles de riesgo diferenciando aproximación vs alejamiento, indicador de confianza sin porcentajes no validados, cooldown por `cellId` y conectores opcionales Telegram / `ntfy.sh` / Web Push).
