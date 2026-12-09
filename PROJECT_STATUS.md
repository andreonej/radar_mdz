# PROJECT_STATUS — Mendoza Radar Alert

**Última actualización:** 2026-12-08 (America/Argentina/Mendoza)  
**Fase actual:** Fase 7 — Fixtures reales, Tests E2E y Documentación final (**IMPLEMENTADA**)

---

## Resumen de Estado por Fase

| Fase | Nombre | Estado | Notas |
|---|---|---|---|
| **Fase 0** | Investigación de fuente oficial y validación | **APROBADA** | Documentado en [`docs/DATA_SOURCE.md`](./docs/DATA_SOURCE.md). |
| **Fase 1** | Scaffolding PWA + Motor de Ingesta (`RadarIngestion`) | **APROBADA** | Proxy CORS dev verificado en vivo, IndexedDB, 12/12 tests. |
| **Fase 2** | Georreferenciación (`Geography`) | **APROBADA** | `EPSG:3857` + Haversine + validación cruzada GLM, 7/7 tests propios. |
| **Fase 3** | Procesamiento de Imágenes (`ImageProcessor` + Web Worker) | **APROBADA** | `ReflectivityPalette.ts`, `ClutterMask.ts`, `ImageProcessor.ts`, Web Worker + cache `processed_frames`, 5/5 tests propios. |
| **Fase 4** | Tracking de Celdas (`CellTracker`) | **APROBADA** | Asociación multi-criterio, `SPLIT`/`MERGE`/`COASTED`/`DISSIPATED`, cinemática por `dt` real y confianza degradable. 6/6 tests propios (30/30 acumulados). |
| **Fase 5** | Proyección y Motor de Alertas (`AlertEngine`) | **IMPLEMENTADA** | Proyección 15/30/45 min, tolerancia no probabilística, riesgo separado de proximidad del usuario, clasificación `OVER_AREA`/`APPROACHING`/`RECEDING` y ETA estimada. |
| **Fase 6** | Interfaz PWA Mobile-First | **IMPLEMENTADA** | Mapa con vista persistente, ubicación por permiso o punto manual, secuencia de 18 imágenes, controles de reproducción y alertas sonoras solo en vivo. |
| **Fase 7** | Fixtures reales, Tests E2E (Playwright) y Documentación final | **IMPLEMENTADA** | Fixtures reales en el pipeline; E2E Chromium verifica ingesta, ubicación, zoom persistente, animación, alertas y layout mobile. |

---

## Resultados Verificados

- **Typecheck (`tsc --noEmit`):** 0 errores
- **Tests unitarios (`npm.cmd test`):** 6 archivos, **34/34 pasando**, incluidos PNG reales en procesamiento/tracking y 4 casos de riesgo/proximidad.
- **E2E (`npm.cmd run test:e2e`):** **6/6 pasando** en Chromium (fixture, zoom, geolocalización, ubicación manual, animación y layout mobile).
- **Build (`npm.cmd run build`):** Exitoso; genera bundle, manifest y service worker PWA.

---

## Validaciones operativas pendientes

- **Fase 5:** Calibrar con datos meteorológicos los umbrales predeterminados (35/45/60 dBZ, radio 100 km, crecimiento del radio de incertidumbre 8 km/h). El radio es una tolerancia configurable, no una probabilidad validada. El destino de notificaciones externas y las credenciales de Telegram/Web Push quedan para despliegue backend.
- **Fase 6:** Validar visualmente la superposición en navegador y configurar hosting de producción para servir el proxy CORS junto a la PWA.

## Mejoras posteriores a Fase 7

- Geolocalización solo bajo acción explícita; se usa durante la sesión y no se persiste.
- El radio inicial de impacto de 10 km y la ETA son estimaciones configurables, no umbrales meteorológicos validados.
- Historial limitado a los 18 frames retenidos (hasta unos 36 minutos según cadencia y disponibilidad); el tiempo real cubierto se calcula con timestamps reales.
