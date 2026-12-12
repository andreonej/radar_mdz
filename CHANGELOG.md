# Changelog

## Seguimiento de huella de precipitación (2026-12-12)
### Agregado
- Se segmenta y sigue por separado la huella de ecos ≥20 dBZ y los núcleos ≥45 dBZ. El contorno se dibuja con la forma real de los píxeles, sin imponer celdas hexagonales.
- Nueva tarjeta para eco sobre la ubicación, persistencia entre cuadros y aproximación proyectada de la huella. La señal de precipitación no eleva el riesgo de granizo.
- La colisión proyectada comprueba la máscara real trasladada del eco, en lugar de usar un círculo basado en el área que podía anticipar impactos solo por cercanía.
- El sonido de huella se activa solo cuando la máscara observada cubre el punto ahora o su traslado proyectado lo alcanza; “cerca” por sí solo no notifica. Tiene cooldown propio de 15 minutos.
- Se agrega “VIGILANCIA” granicera cuando la huella que cubre o se proyecta al punto conserva ecos ≥55 dBZ en al menos 2 de sus últimos 3 cuadros, aunque el núcleo intenso no proyecte su centro directamente sobre la ubicación.
- Los cuadros procesados de versiones anteriores se regeneran para incluir las huellas.

### Nota
- ≥20 dBZ es una señal de reflectividad compatible con precipitación, no una medición confirmada de lluvia en superficie. La proyección es lineal y exploratoria.

## Impacto persistente en la ubicación (2026-12-12)
### Cambiado
- La tarjeta principal prioriza la reflectividad medida exactamente en el punto: ≥45 dBZ indica núcleo intenso, ≥35 dBZ eco fuerte y ≥20 dBZ precipitación detectada.
- El estado de impacto sobrevive un cuadro sin eco y se cierra tras dos cuadros recientes consecutivos sin reflectividad. Si queda eco, se degrada el texto a eco fuerte o precipitación en el punto.
- Las señales directas de núcleo/eco fuerte pueden activar sonido con el cooldown de alertas.

## Ajuste de alertas de aproximación y granizo (2026-12-09)
### Cambiado
- Se muestran por separado el aviso de aproximación y la señal de potencial granicero.
- La aproximación puede avisarse cuando la trayectoria va hacia el usuario dentro del radio de seguimiento de 60 km, aunque todavía no alcance el radio de impacto.
- Se muestra una señal de potencial granicero ante núcleos persistentes de 55 dBZ o más, con al menos dos observaciones y confianza media. Es un indicio de reflectividad; no confirma granizo.
- Los tonos de aproximación y potencial granicero aplican cooldown independiente por celda y categoría.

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

## [0.5.0] — Fase 5 (2026-12-08)
### Agregado
- Proyección cinemática de celdas a 15, 30 y 45 minutos con radio de incertidumbre configurable y degradación conservadora por confianza/coasting.
- `AlertEngine` con riesgo configurable por reflectividad, proximidad y movimiento respecto al punto de referencia del radar; inhibición ante datos vencidos, celdas en coasting o confianza insuficiente.
- Cooldown de notificación por `cellId`, reproductor de tono mediante Web Audio y conectores HTTP genérico y ntfy.
### Nota
- Los umbrales iniciales y el radio de incertidumbre son valores operativos configurables, no probabilidades ni umbrales meteorológicos validados.

## [0.6.0] — Fase 6 (2026-12-08)
### Agregado
- Dashboard mobile-first con mapa Leaflet oscuro, overlay del último PNG, marcadores de celdas y selector temporal de frames.
- Estado operativo del radar, lista de celdas y panel de riesgo/proyección con confianza cualitativa.
- Sonido opcional con Web Audio, icono y manifest instalables y service worker generado por `vite-plugin-pwa`.
- Dependencias Leaflet y `vite-plugin-pwa`.

## Corrección de mapa base (2026-12-08)
- Se reemplazaron las teselas CARTO, que ahora muestran marca de API key requerida sin una clave, por las teselas estándar de OpenStreetMap con estilo oscuro aplicado por CSS.

## [0.7.0] — Fase 7 (2026-12-08)
### Agregado
- Suite E2E Playwright en Chromium con fixture PNG real interceptado en la ingesta, comprobando estado online, celdas, proyecciones y tamaño del mapa.
- Caso mobile que valida que el dashboard no desborde el ancho de pantalla.
- Comandos de instalación del navegador y ejecución documentados en README.
### Verificado
- Vitest: 30/30; Playwright: 2/2; `npm.cmd run build`: exitoso.

## [0.8.0] — Ubicación, alertas personales e historial animado (2026-12-08)
### Agregado
- Instancia Leaflet persistente para conservar zoom/centro al actualizar la imagen y las celdas.
- Ubicación solicitada bajo acción del usuario, precisión visible, marcador GPS y alternativa de punto manual; no se guarda ni envía.
- Estado de proximidad separado del riesgo dBZ: sobre zona, aproximación con ETA estimada, alejamiento, cercano o fuera de proyección.
- Reproducción/pausa y velocidad para hasta 18 frames retenidos; el audio se inhibe durante el historial.
- Regresiones Vitest y Playwright para alertas personales, zoom, ubicación, animación y móvil.
### Verificado
- Vitest: 34/34; Playwright Chromium: 6/6; build de producción exitoso.

## Corrección de ETA y relevancia del aviso de granizo (2026-12-11)
### Corregido
- El ETA ya no se extrapola linealmente desde la velocidad de acercamiento radial (podía dar valores como ~421 min para una celda que pasa de largo). Ahora solo existe si la trayectoria entra al radio de impacto (con incertidumbre) dentro de 90 min.
- "Aproximación" exige que la trayectoria alcance el radio de impacto; estar a menos de 60 km y acercarse levemente ya no alcanza.
- La tarjeta y el sonido de potencial granicero solo aplican a celdas sobre la zona o con trayectoria hacia ella (`isHailActionable`); antes el sonido no verificaba proximidad.
### Agregado
- 3 tests de regresión (celda que pasa de largo, tope del ETA, relevancia del granizo).

## Cinemática robusta y avisos de granizo más estrictos (2026-12-12)
### Corregido
- Velocidad y rumbo de celdas: ahora se estiman con la mediana de las velocidades paso a paso en una ventana de hasta 6 observaciones, en lugar del desplazamiento entre la observación más vieja y la más nueva. Un salto aislado del centroide ya no produce una velocidad espuria.
- Se descartan los vectores no fiables (velocidad > 90 km/h o rumbo inconsistente entre cuadros): la celda queda "Sin vector fiable" y se registra el motivo en `ambiguityReasons`.
- El potencial de granizo requiere ≥ 3 cuadros de historial (antes 2).
- No se dibuja la proyección en modo histórico, ni cuando la celda es estacionaria o no tiene vector fiable.
### Agregado
- `maxReliableSpeedKmH` en la configuración del tracker; `computeSmoothedKinematics` exportada; 5 tests nuevos.

## Zona de interés y ubicación recordada (2026-12-12)
### Agregado
- Zona de interés de 100 km alrededor de la ubicación: la lista de celdas y los marcadores del mapa solo muestran las celdas dentro de ese radio (más la celda enfocada). El botón "Mostrar N celdas más lejanas" las incluye a demanda. El radar sigue mostrando toda la imagen y las alertas siguen evaluando todas las celdas.
- La ubicación (GPS o punto manual) se guarda solo en el dispositivo (`localStorage`, módulo `services/location`) y se restaura al abrir la app. Si el permiso de geolocalización ya fue concedido, la posición GPS se actualiza sola al abrir, sin mostrar avisos de permiso por sorpresa.
- Casilla "Recordar mi ubicación en este dispositivo" (activada por defecto; al desactivarla se borra lo guardado). "Quitar ubicación" también borra lo guardado. La ubicación nunca se envía.
### Cambiado
- Los E2E de geolocalización reflejan el nuevo comportamiento (ubicación automática con permiso concedido, opción de no recordar, persistencia del punto manual).

## Corrección de falsas alarmas de aproximación (2026-12-12)
### Corregido
- Una celda casi estacionaria, lejana (~12 km) o con seguimiento degradado podía marcar "Llega en ~1 min": la incertidumbre de la trayectoria (que crece con el tiempo y con los cuadros perdidos) alcanzaba el radio de impacto aunque el núcleo nunca se acercara. Ahora el ETA se calcula solo para celdas que realmente se acercan (movimiento APPROACHING), observadas en el último cuadro (no COASTED), y la tolerancia por incertidumbre se acota a la mitad del radio de impacto y excluye la penalización por cuadros perdidos.
- Las celdas de menos de 8 km/h (`MIN_APPROACH_SPEED_KMH`) se tratan como casi estacionarias: no se estima llegada ni se dibuja trayectoria (evita los rótulos +15/+30/+45 apilados).
- La tabla de proyección muestra la distancia estimada del núcleo, en lugar de "distancia mínima" (distancia − incertidumbre), que podía mostrar 0.0 km para una celda que estaba a 12 km.
### Agregado
- 4 tests de regresión con el caso observado (celda lenta con seguimiento degradado, celda lenta que se acerca, celda COASTED y celda real con ETA coherente).
