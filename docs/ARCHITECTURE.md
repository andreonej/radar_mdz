# Arquitectura del Sistema — Mendoza Radar Alert

## 1. Visión General

La primera versión funciona íntegramente en el navegador como una Progressive Web App (PWA) modular, separando claramente la ingesta de datos crudos, la georreferenciación, el procesamiento de píxeles en Web Workers, el seguimiento de celdas y el motor de alertas.

```text
[Origen Oficial DCC Mendoza]
     │  (sin Access-Control-Allow-Origin)
     ▼
[Proxy CORS Estricto /api/radar]  <── o DirectRadarSource (backend/mismo origen)
     │
     ▼
[RadarIngestion] (Fase 1)
  ├── RadarSource (proxy | direct, timeout, retries, allowlist)
  ├── PngValidator (magic bytes, IHDR/IDAT/IEND, dimensiones, decode)
  ├── RadarStorage (IndexedDB: raw_frames, processed_frames, app_settings)
  └── RadarStatus (ONLINE | DELAYED | OFFLINE | ERROR)
     │
     ├──► [Geography] (Fase 2: EPSG:3857 + Haversine)
     ├──► [ImageProcessor + Web Worker] (Fase 3: PALETA_DBZ, clutter, clusters)
     ├──► [CellTracker] (Fase 4: asociación multi-criterio, velocidad/rumbo)
     └──► [AlertEngine] (Fase 5: proyección, cono, riesgo, cooldown)
            │
            ▼
       [Interfaz PWA Leaflet] (Fase 6)
```

## 2. Módulos Implementados (Fase 1)

- `src/config/radarConfig.ts`: Configuración centralizada con soporte de variables `VITE_*` y overrides para tests.
- `src/types/radar.ts`: Contratos estrictos de metadatos, registros IndexedDB, resultados de red (`RadarFetchResult`) y snapshots de estado.
- `src/utils/time.ts`: Cálculo determinista de minutos pares UTC, generación de candidatos retrospectivos con cruce de medianoche UTC, y formateo local en `America/Argentina/Mendoza`.
- `src/utils/logger.ts`: `StructuredLogger` con niveles (`debug`, `info`, `warn`, `error`) y sink inyectable.
- `src/services/radar/RadarSource.ts`: Implementación `HttpRadarSource` con soporte `proxy` y `direct`, validación estricta de rutas (`^\d{8}/(\d{6}_dbz\.png|\d{6}\.png)$`), timeout con `AbortController` y reintentos solo ante fallos transitorios.
- `src/services/radar/PngValidator.ts`: Inspección binaria PNG (`IHDR`, `IDAT`, `IEND`), verificación dimensional y decodificación opcional en navegador (`createImageBitmap` / `Image`).
- `src/services/radar/RadarStorage.ts`: Repositorio IndexedDB con almacenes separados para frames crudos (`raw_frames` con `Blob` PNG intacto) y resultados derivados (`processed_frames`), retención mínima garantizada de 6 cuadros.
- `src/services/radar/RadarStatus.ts`: Evaluación de frescura y bloqueo estricto de alertas ante datos vencidos (`> 15 min` → `OFFLINE`).
- `src/services/radar/RadarIngestion.ts`: Orquestador de polling (`75 s`), single-flight lock de concurrencia, listener `visibilitychange` y publicación reactiva de snapshots.

### Módulo `Geography` (Fase 2)

- `src/services/geography/RadarBounds.ts`: Límites geográficos oficiales (`south: -36.207795`, `west: -70.704896`, `north: -29.897168`, `east: -65.295104`), validación estructural y carga de overrides externos (`VITE_RADAR_BOUNDS` o `localStorage`) sin modificar código fuente.
- `src/services/geography/Projection.ts`: Proyección Web Mercator `EPSG:3857` exacta (idéntica a `L.imageOverlay` de Leaflet) para `latLonToPixel`, `pixelToLatLon`, `pixelCenterToLatLon` y estimación de escala km/px.
- `src/services/geography/GeoUtils.ts`: Cálculos geodésicos puros mediante Haversine (`calculateDistanceKm`), rumbo inicial (`calculateBearing`), punto destino (`calculateDestination`) y conversión a rosa cardinal en español (`bearingToCardinalEs`).

### Módulo `ImageProcessor` + Web Worker (Fase 3)

- `src/services/processor/ReflectivityPalette.ts`: Clasificador calibrado sobre las 16 bandas oficiales de `PALETA_DBZ` con lookup O(1) para colores exactos, filtro de transparencia (`alpha >= 180`) y tolerancia euclidiana RGB configurable para antialiasing.
- `src/services/processor/ClutterMask.ts`: Compilador de máscaras configurables (`bbox`, `circle`, `pixelSet`) y detector de persistencia estacionaria para ecos fijos de montaña.
- `src/services/processor/ImageProcessor.ts`: Segmentación por componentes conectados (8-conectividad), descarte de ruido puntual (`< 4 px`), separación multi-pico ante valles de reflectividad y cálculo de centroide geográfico, superficie en `km²`, bounding box y distribución dBZ.
- `src/workers/imageProcessor.worker.ts` + `src/services/processor/ImageProcessorClient.ts`: Ejecución fuera del hilo principal mediante `OffscreenCanvas` + `createImageBitmap`, con caché regenerable en el store `processed_frames` de IndexedDB.

### Módulo `CellTracker` (Fase 4)

- `src/services/tracking/CellTracker.ts`: Motor de seguimiento multi-criterio entre cuadros reales (`distancia`, `solapamiento IoU/contención`, `tamaño`, `forma`, `intensidad` y `coherencia con vector previo`), con identidad persistente (`cellId`), registro explícito de causas (`NEW`, `TRACKED`, `SPLIT_CHILD`, `MERGED`, `COASTED`, `DISSIPATED`), cinemática con delta temporal real (`km/h`, rumbo, rosa cardinal), tendencia de intensidad/superficie e indicador de confianza degradable ante ambigüedades o huecos.

### Módulo `AlertEngine` (Fase 5)

- `src/services/alerts/TrajectoryProjector.ts`: Proyecta la posición de la celda a 15/30/45 minutos y entrega un radio configurable de tolerancia que crece con el horizonte y se amplía ante menor confianza o cuadros perdidos. El radio no expresa probabilidad estadística.
- `src/services/alerts/PrecipitationFootprint.ts`: Evalúa por separado áreas conectadas de eco ≥20 dBZ, su persistencia y su intersección/proyección con la ubicación. La colisión futura traslada la máscara real del eco, no un radio equivalente; no modela crecimiento ni confirma precipitación en superficie. El sonido solo se activa para solapamiento actual o proyectado, con cooldown de 15 minutos.
- `src/app/App.tsx`: Mantiene el estado de impacto local a partir de la reflectividad del píxel exacto: ≥45 dBZ núcleo intenso, ≥35 dBZ eco fuerte y ≥20 dBZ precipitación. Retiene el aviso durante un cuadro sin eco y lo despeja tras dos cuadros recientes consecutivos sin reflectividad; los datos vencidos lo inhiben.
- La tarjeta de granizo distingue el potencial del núcleo con trayectoria directa de una vigilancia de tormenta: un eco ≥55 dBZ persistente en la misma huella que alcanza/se proyecta al punto puede activar vigilancia aunque el centro del núcleo no cruce la ubicación. No se presenta como probabilidad de granizo.
- `src/services/alerts/AlertEngine.ts`: Separa el aviso de aproximación del indicio de potencial granicero. La aproximación considera dirección y trayectoria dentro del radio de seguimiento (60 km por defecto), da ETA estimada y no avisa por mera cercanía si la celda se aleja. El indicio de potencial granicero requiere reflectividad de núcleo ≥55 dBZ en al menos dos observaciones y confianza media; es una señal basada en radar, no confirmación de granizo ni umbral calibrado localmente. Los dos tipos tienen cooldown separado por celda. Datos vencidos bloquean ambas alertas.
- `SoundAlertPlayer.ts` ofrece un tono Web Audio tras interacción del usuario. `ExternalNotifiers.ts` incluye adaptadores HTTP genérico y ntfy; Telegram/Web Push requieren un backend seguro y no se envían credenciales desde el cliente.
- Valores de partida (35/45/60 dBZ, 100 km, crecimiento de tolerancia 8 km/h) son configurables y requieren calibración meteorológica.

### Interfaz PWA (Fase 6)

- `src/app/App.tsx` integra la ingesta, procesa hasta 18 frames retenidos con `ImageProcessorClient`, reconstruye el tracking para el frame seleccionado y presenta en tarjetas separadas la aproximación a la ubicación y la señal de potencial granicero en celdas próximas. El usuario puede reproducir/pausar el historial a distintas velocidades; las alertas actuales y los sonidos solo se evalúan en vivo.
- Leaflet mantiene una única instancia de mapa al cambiar de frame. Muestra el PNG sobre teselas estándar de OpenStreetMap con filtro CSS oscuro, los centros de celdas, el origen del radar y la ubicación/precisión del usuario. Geolocalización solo se solicita al pulsar; ubicación manual disponible en mapa; no se persiste.
- La PWA se genera con `vite-plugin-pwa` (manifest instalable y service worker de precache para el shell). La disponibilidad de frames nuevos sigue dependiendo del proxy de radar accesible desde el hosting.

### Validación final (Fase 7)

- `src/tests/fixtures/radar/` conserva cuatro PNG reales consecutivos. Vitest valida sus bytes, bandas, detecciones y continuidad de tracking.
- `e2e/radar-dashboard.spec.ts` intercepta la ruta de ingesta y entrega un fixture real a Chromium, comprobando el estado operativo, las celdas y las proyecciones; una segunda prueba comprueba el layout mobile.
- Las regresiones adicionales cubren conservar zoom, ubicación GPS/manual, reproducción temporal y evitar audio histórico.
- Ejecutar `npm run test` y `npm run test:e2e`. La segunda requiere Chromium instalado (`npx playwright install chromium`).

## 3. Preparación para Backend de Monitoreo Permanente

Toda la lógica pura (`time.ts`, `PngValidator.ts`, `RadarStatus.ts`, y futuros `Geography`, `CellTracker`, `AlertEngine`) está desacoplada de React y del DOM, permitiendo reutilizarla en un servicio Node/Worker continuo para alertas push externas (Telegram, `ntfy.sh`, Web Push) cuando la PWA esté cerrada.
