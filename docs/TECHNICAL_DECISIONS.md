# Decisiones Técnicas — Mendoza Radar Alert

## TD-001: Proxy CORS obligatorio por defecto (`ProxyRadarSource`)
- **Contexto:** La inspección de encabezados de `https://www2.contingencias.mendoza.gov.ar/radar/web/` confirmó que `nginx/1.31.9` no devuelve `Access-Control-Allow-Origin` para orígenes externos.
- **Decisión:** Se implementa `RadarSource` con modos `'proxy'` (predeterminado en navegador) y `'direct'`. El proxy de desarrollo en `vite.config.ts` aplica una allowlist estricta de rutas y métodos (`GET`/`HEAD` únicamente) y envía un `User-Agent` completo de navegador para evitar el `HTTP 403` observado con `Mozilla/5.0` genérico.
- **Consecuencia:** En producción será necesario desplegar un micro-proxy equivalente junto al hosting estático de la PWA.

## TD-002: Búsqueda retrospectiva determinista por URL en lugar de polling de `file_list.json`
- **Contexto:** `file_list.json` pesa ~199 KB y se observó en vivo que los archivos `{HHMM00}_dbz.png` pueden aparecer en disco (`+4..+8 s`) antes de reflejarse en `file_list.json`.
- **Decisión:** `RadarIngestion` consulta directamente los candidatos `[T, T-2m, ..., T-20m]` omitiendo IDs ya validados en IndexedDB. Cada candidato calcula su carpeta `YYYYMMDD` UTC individualmente para soportar el cambio de día (`23:58 UTC` → `00:00 UTC`).

## TD-003: Validación binaria PNG + decodificación de navegador
- **Contexto:** Un `HTTP 200` puede entregar HTML de error o un PNG truncado.
- **Decisión:** `PngValidator` verifica `Content-Type: image/png`, firma mágica PNG, chunks `IHDR`/`IDAT`/`IEND`, consistencia dimensional (`500x700` y coherencia con frames previos) y decodificación con `naturalWidth > 0`.

## TD-004: Proyección `EPSG:3857` (Web Mercator) en Fase 2
- **Contexto:** El visor oficial usa `L.imageOverlay` sobre `EPSG:3857` y `L.CRS.EPSG3857.project` para muestrear píxeles. La interpolación lineal de latitud introduce ~6,30 km de error en el centro del mapa.
- **Decisión:** `Geography` replicará exactamente `EPSG:3857` para conversión píxel ↔ coordenada.
