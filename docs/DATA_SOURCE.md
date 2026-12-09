# Investigación Técnica de la Fuente de Datos — Mendoza Radar Alert

**Fecha de verificación:** 2026-12-08 (hora local `America/Argentina/Mendoza`, UTC-3) / `2026-12-09T00:41:50Z` – `00:52:04Z` (UTC observado en encabezados del servidor).  
**Estado:** Investigación empírica de Fase 0 completada. Todos los datos marcados como **Confirmado** provienen de inspección directa de respuestas HTTP, código fuente del visor oficial y decodificación binaria de PNG reales. Los puntos no verificados en campo se listan explícitamente en **Pendientes de validación**.

---

## 1. Visor Oficial y Mecanismo de Publicación

### 1.1. Endpoints inspeccionados

| Recurso | URL | Comportamiento observado |
|---|---|---|
| Portal WordPress DCC | `https://www.mendoza.gov.ar/contingencias/radar/` | `200 OK` (Apache/2.4.37, PHP/7.4.10). Contiene pestañas Bootstrap; la pestaña principal *"Radar meteorológico interactivo y rayos"* embebe un `<iframe>` hacia `https://contingencias.mendoza.gov.ar/radar/web/`. Las pestañas secundarias embeben GIF estáticos (`latest.gif`, `norte.gif`, `centro.gif`, `sur.gif`, `animacion.gif`). |
| Redirección del visor | `https://contingencias.mendoza.gov.ar/radar/web/` | `302 Found` (Apache/2.2.22) → `Location: https://www2.contingencias.mendoza.gov.ar/radar/web/`. |
| Visor interactivo real (SPA) | `https://www2.contingencias.mendoza.gov.ar/radar/web/` | `200 OK` (nginx/1.31.9), `77.918` bytes HTML/JS (`Last-Modified: Fri, 27 Nov 2026 14:24:53 GMT`). Utiliza **Leaflet 1.9.4** y Bootstrap 5.3.2. |
| Listado raíz `/radar/web/` | `https://www2.contingencias.mendoza.gov.ar/radar/web/` sin navegador o con UA bloqueado | Ver sección 6 (restricciones por `User-Agent`). |
| Índice dinámico de frames | `https://www2.contingencias.mendoza.gov.ar/radar/web/file_list.json?v=<epoch_ms>` | `200 OK` (`application/json`, `199.038` bytes al momento de la inspección). JSON indexado por carpeta UTC `YYYYMMDD` con la lista de archivos disponibles. |
| Imágenes de reflectividad | `https://www2.contingencias.mendoza.gov.ar/radar/web/{YYYYMMDD}/{HHMM00}_dbz.png` | `200 OK` (`image/png`). |
| Otras capas presentes | `*_granizo.png`, `*_dbz_manga.png`, `*_granizo_manga.png`, `*_afectacion.json` | Observadas en `file_list.json` y en `CAPAS_RADAR` del visor oficial. Fuera del alcance principal de reflectividad v1, aunque documentadas como referencia. |
| Rayos GLM (auxiliar) | `https://www2.contingencias.mendoza.gov.ar/rayos/rayos.json?nocache=<epoch_ms>` | `200 OK` (`480.295` bytes, `4.677` detecciones en la muestra, formato `[{ id, lat, lng, e, fecha }]`). |

### 1.2. Cómo obtiene las imágenes el visor oficial

1. Al cargar (`DOMContentLoaded`) y luego cada **60 segundos** (`setInterval(..., 60000)`), el visor solicita `file_list.json?v=${Date.now()}`.
2. Parsea cada carpeta `YYYYMMDD` y extrae los primeros 6 dígitos (`HHMMSS`) como timestamp UTC (`Date.UTC`).
3. Para la interfaz humana agrupa las imágenes en una **Jornada Operativa** de 24 horas continuas desde las **11:00 UTC** (08:00 local) hasta las **10:59 UTC** del día siguiente (`HORA_CORTE_UTC = 11`), pero **las rutas de disco siempre usan la fecha calendario UTC `{YYYYMMDD}`**.
4. Construye la URL de reflectividad mediante:
   - Preferente: `{folder}/{HHMMSS}_dbz.png`
   - Fallback histórico soportado en código del visor: `{folder}/{HHMMSS}.png` (no observado en las carpetas actuales `20261206`–`20261209`, donde `plain_png = 0`).
5. Renderiza sobre Leaflet usando `L.imageOverlay(imageUrl, boundsRadar, { opacity, zIndex: 500 })`.
6. Para lectura de dBZ bajo el cursor, dibuja la imagen en un `<canvas>` oculto con `imageSmoothingEnabled = false` y lee `getImageData()` en tamaño nativo.

---

## 2. Formato, Dimensiones y Evidencia de Imágenes Reales

Se descargaron y decodificaron byte a byte (parsing de chunks `IHDR`, `IDAT` + descompresión `zlib` + unfiltering PNG) múltiples frames reales:

| Archivo | Tamaño (bytes) | `Last-Modified` (GMT) | Dimensiones | Formato PNG | Píxeles opacos (`a=255`) | Píxeles transparentes (`a=0`) |
|---|---|---|---|---|---|---|
| `20261208/234600_dbz.png` | `30.001` | `Tue, 08 Dec 2026 23:46:04 GMT` | `500 x 700` | 8-bit RGBA (`colorType=6`), no entrelazado | `21.284` | `328.716` |
| `20261208/234800_dbz.png` | `29.380` | `Tue, 08 Dec 2026 23:48:07 GMT` | `500 x 700` | 8-bit RGBA (`colorType=6`) | `20.573` | `329.427` |
| `20261208/235000_dbz.png` | `29.645` | `Tue, 08 Dec 2026 23:50:05 GMT` | `500 x 700` | 8-bit RGBA (`colorType=6`) | `21.406` | `328.594` |
| `20261208/235200_dbz.png` | `32.078` | `Tue, 08 Dec 2026 23:52:04 GMT` | `500 x 700` | 8-bit RGBA (`colorType=6`) | `22.434` | `327.566` |
| `20261209/004400_dbz.png` | `27.092` | `Wed, 09 Dec 2026 00:44:06 GMT` | `500 x 700` | 8-bit RGBA (`colorType=6`) | `22.325` | `327.675` |
| `20261209/004600_dbz.png` | `27.496` | `Wed, 09 Dec 2026 00:46:04 GMT` | `500 x 700` | 8-bit RGBA (`colorType=6`) | `22.118` | `327.882` |

### Hallazgos clave de formato

- **Dimensiones exactas:** `500 px` de ancho × `700 px` de alto (`350.000` píxeles totales).
- **Resolución nominal implícita:** `500 km` (Oeste-Este) × `700 km` (Sur-Norte) → **1 píxel ≈ 1 km × 1 km**.
- **Canal Alfa binario:** En los frames verificados todos los píxeles tienen `alpha === 0` (sin eco) o `alpha === 255` (eco). No se observaron valores alpha intermedios ni antialiasing en las imágenes nativas (`offCtx.imageSmoothingEnabled = false` evita interpolación al leer).
- **Cero colores fuera de paleta:** El `100%` de los píxeles opacos en los frames analizados (`21.284/21.284`, `22.434/22.434`, `22.118/22.118`) coincide exactamente bit a bit con los 16 colores RGB de `PALETA_DBZ`. Aun así, el procesador implementará tolerancia configurable (distancia euclidiana en RGB + filtro de alpha mínimo `a >= 180` como en el visor oficial) para absorber eventuales cambios futuros o reescalados.

---

## 3. Límites Geográficos (Bounds) y Proyección

Extraído textualmente de la configuración del mapa Leaflet oficial (`https://www2.contingencias.mendoza.gov.ar/radar/web/`, líneas 789–801 y 1358–1365):

```javascript
const originLat = -34.00, originLon = -68.00;
const distN = 450, distS = 250, distE = 250, distW = 250;
const degLatKm = 110.924, degLonKm = 92.425;
const latNudge = 0.04600;

const boundsRadar = [
    [(originLat - (distS / degLatKm)) + latNudge, originLon - (distW / degLonKm)],
    [(originLat + (distN / degLatKm)) + latNudge, originLon + (distE / degLonKm)]
];
```

### Valores numéricos resultantes (Confirmados)

| Límite | Fórmula oficial | Valor calculado |
|---|---|---|
| **Latitud Sur (`south`)** | `(-34.00 - 250 / 110.924) + 0.04600` | **`-36.207795°`** |
| **Longitud Oeste (`west`)** | `-68.00 - 250 / 92.425` | **`-70.704896°`** |
| **Latitud Norte (`north`)** | `(-34.00 + 450 / 110.924) + 0.04600` | **`-29.897168°`** |
| **Longitud Este (`east`)** | `-68.00 + 250 / 92.425` | **`-65.295104°`** |

### Proyección Cartográfica (Crítico)

- El visor oficial superpone el PNG mediante `L.imageOverlay(url, boundsRadar)` sobre un mapa Leaflet en **Web Mercator (`EPSG:3857`)**, y realiza el muestreo inverso proyectando explícitamente mediante `L.CRS.EPSG3857.project(latlng)`:
  - `x = Math.floor(((curPoint.x - nwPoint.x) / (sePoint.x - nwPoint.x)) * imgNaturalW)`
  - `y = Math.floor(((nwPoint.y - curPoint.y) / (nwPoint.y - sePoint.y)) * imgNaturalH)`
- **Impacto cuantificado de no usar Web Mercator:** En el punto medio vertical de la imagen (`y = 350` de `700`), una interpolación lineal en latitud arroja `-33.052482°`, mientras que la proyección `EPSG:3857` (real de Leaflet) arroja `-33.109107°`. La diferencia es `0.056625°` (**~6,30 km de desplazamiento sistemático**) en plena zona centro/valle de Uco–Gran Mendoza.
- **Decisión:** El módulo `Geography` implementará proyección exacta `EPSG:3857` para `latLonToPixel` y `pixelToLatLon` (idéntica a `L.imageOverlay`), y Haversine / fórmulas geodésicas esféricas para distancias, rumbos y destinos en km.

---

## 4. Escala Oficial de Reflectividad (`PALETA_DBZ`)

Extraída del objeto `PALETA_DBZ` y la leyenda HTML oficial del visor (`radar_web.html`, líneas 600–699) y verificada contra los RGB reales de los PNG:

| Rango dBZ | RGB | Hex aproximado | Color visual | Observado en PNG reales |
|---|---|---|---|---|
| `70 - 80 dBZ` | `rgb(211, 211, 211)` | `#d3d3d3` | Gris claro / blanco | No en muestra (confirmado en paleta oficial) |
| `65 - 70 dBZ` | `rgb(128, 128, 128)` | `#808080` | Gris oscuro | Sí (`20261208/235200`: 2 px) |
| `60 - 65 dBZ` | `rgb(253, 52, 28)` | `#fd341c` | Rojo intenso | Sí (`234600`: 5 px, `235200`: 12 px, `004600`: 5 px) |
| `57 - 60 dBZ` | `rgb(254, 95, 5)` | `#fe5f05` | Rojo anaranjado | Sí |
| `54 - 57 dBZ` | `rgb(254, 154, 88)` | `#fe9a58` | Naranja claro | Sí |
| `51 - 54 dBZ` | `rgb(254, 250, 3)` | `#fefa03` | Amarillo | Sí |
| `48 - 51 dBZ` | `rgb(250, 196, 49)` | `#fac431` | Amarillo ocre / dorado | Sí |
| `45 - 48 dBZ` | `rgb(210, 136, 59)` | `#d2883b` | Marrón / naranja oscuro | Sí (umbral de núcleo intenso ≥ 45 dBZ) |
| `42 - 45 dBZ` | `rgb(192, 100, 135)` | `#c06487` | Rosa viejo | Sí |
| `39 - 42 dBZ` | `rgb(200, 15, 134)` | `#c80f86` | Magenta | Sí |
| `36 - 39 dBZ` | `rgb(110, 13, 198)` | `#6e0dc6` | Violeta | Sí |
| `35 - 36 dBZ` | `rgb(28, 71, 232)` | `#1c47e8` | Azul fuerte | Sí |
| `30 - 35 dBZ` | `rgb(8, 127, 219)` | `#087fdb` | Celeste / azul claro | Sí |
| `20 - 30 dBZ` | `rgb(0, 112, 0)` | `#007000` | Verde medio | Sí |
| `10 - 20 dBZ` | `rgb(0, 90, 0)` | `#005a00` | Verde oscuro | Sí |
| `5 - 10 dBZ` | `rgb(72, 61, 139)` | `#483d8b` | Índigo / pizarra oscuro | Sí |

---

## 5. Frecuencia Real de Actualización y Comportamiento UTC

Se analizó el catálogo completo de `file_list.json` (4 carpetas disponibles en el servidor al momento de la prueba) más sondeo en vivo entre `00:44` y `00:52 UTC`:

| Carpeta UTC | Cantidad `_dbz.png` | Primer frame | Último frame | Cadencia observada | Anomalías / Cortes |
|---|---|---|---|---|---|
| `20261206` | `575` | `000000_dbz.png` | `235800_dbz.png` | `120 s` (573 intervalos) | **1 corte de 17.520 s (4 h 52 min)** entre `123800_dbz.png` y `173000_dbz.png`. |
| `20261207` | `720` | `000000_dbz.png` | `235800_dbz.png` | `120 s` (719/719 intervalos) | Ninguno (100% completo). |
| `20261208` | `720` | `000000_dbz.png` | `235800_dbz.png` | `120 s` (719/719 intervalos) | Ninguno (100% completo). |
| `20261209` | `23` (en snapshot `00:45Z`) + hasta `005200` verificado en vivo | `000000_dbz.png` | `005200_dbz.png` (HEAD) | `120 s` | `004600_dbz.png` ya existía en disco (`00:46:04Z`) antes de aparecer en el snapshot previo de `file_list.json` (`00:44:16Z`). |

### Hallazgos operativos clave

1. **Cadencia real:** Exactamente **2 minutos (120 s)** en minutos pares UTC (`HHMM00`).
2. **Latencia de publicación:** El encabezado `Last-Modified` muestra publicación entre **+4 y +8 segundos** después del minuto par UTC (`00:46:04`, `00:48:08`, `00:50:05`, `00:52:04`).
3. **Cambio de día UTC:** El servidor crea la nueva carpeta `YYYYMMDD` exactamente a las `00:00:00 UTC` (21:00 hora local de Mendoza). Por ejemplo, `20261208/235800_dbz.png` pasa a `20261209/000000_dbz.png`. Una búsqueda retrospectiva (`T` hasta `T-20 min`) realizada entre `00:00` y `00:18 UTC` debe calcular la carpeta `YYYYMMDD` **por cada timestamp candidato**, no usar una única carpeta del día actual.
4. **Imágenes inexistentes:** Una solicitud a un PNG inexistente (ej. `20261209/235800_dbz.png`) devuelve `HTTP 404 Not Found` con cuerpo `text/html` (`335` bytes), confirmando que un `HTTP 200` sin verificar `Content-Type` o decodificación real nunca debe asumirse válido.
5. **Presencia de ecos persistentes (posible clutter de montaña):** Al comparar dos mañanas separadas por 27 horas (`20261207/120000_dbz.png` y `20261208/150000_dbz.png`), se observaron **873 píxeles idénticamente ocupados** en ambas imágenes, incluyendo **111 píxeles con reflectividad ≥ 45 dBZ** (hasta `60-65 dBZ`). Esto confirma la necesidad de una máscara geográfica configurable de ecos fijos + filtro de área mínima y persistencia estacionaria en Fase 3/4.

---

## 6. CORS, Caché y Restricciones de Acceso

### 6.1. Prueba empírica de CORS

Se enviaron solicitudes `GET` y `OPTIONS` con `Origin: http://localhost:5173` y `Origin: https://www.mendoza.gov.ar` contra:
- `https://www2.contingencias.mendoza.gov.ar/radar/web/file_list.json`
- `https://www2.contingencias.mendoza.gov.ar/radar/web/20261208/234600_dbz.png`

**Encabezados devueltos por `nginx/1.31.9`:**
```http
Access-Control-Allow-Methods: GET, OPTIONS
Access-Control-Allow-Headers: Content-Type, Authorization, X-Requested-With
```
- **Ausencia total de `Access-Control-Allow-Origin`** (tanto en `GET` como en `OPTIONS` preflight, y para ambos `Origin` probados).
- **Ausencia de `Cache-Control` / `Expires` explícitos** (usa `Last-Modified` y `ETag`, con `Vary: Accept-Encoding` en JSON/HTML).

### 6.2. Consecuencia técnica para la PWA

- El visor oficial funciona porque se sirve desde el **mismo origen** (`https://www2.contingencias.mendoza.gov.ar/radar/web/`).
- Una PWA alojada en `localhost` u otro dominio **no puede leer bytes (`fetch`) ni píxeles (`canvas.getImageData()`) directamente desde el navegador** contra `www2.contingencias.mendoza.gov.ar` debido a la política CORS del navegador (`crossOrigin="anonymous"` falla y sin él el canvas queda *tainted*).
- `no-cors` no permite leer el `Blob` ni los píxeles, por lo que queda descartado.

### 6.3. Restricción de `User-Agent` observada

- Solicitudes con `User-Agent: Mozilla/5.0` (cadena corta/genérica) recibieron **`HTTP 403 Forbidden`**.
- Solicitudes con `User-Agent` completo de navegador Chrome o sin `User-Agent` recibieron **`HTTP 200 OK`**.
- Cualquier proxy o script de backend debe enviar un `User-Agent` estándar de navegador o identificable aceptado, nunca el genérico `Mozilla/5.0` a secas.

---

## 7. Arquitectura Definitiva de Ingesta Propuesta (`RadarIngestion`)

Para cumplir simultáneamente con la lectura de píxeles en navegador, la resiliencia ante cortes/demoras de `file_list.json` y la futura incorporación de monitoreo autónomo en backend, se propone:

1. **Abstracción `RadarSource` con dos estrategias intercambiables por configuración:**
   - **`DirectRadarSource`**: Acceso directo al origen oficial (útil solo si el origen oficial habilitara CORS en el futuro o si la app se desplegara bajo el mismo origen, o en entornos Node/server-side sin restricción CORS).
   - **`ProxyRadarSource` (predeterminada para PWA web):**
     - **En desarrollo:** Proxy integrado en Vite (`server.proxy['/api/radar']` → `https://www2.contingencias.mendoza.gov.ar/radar/web`), reescribiendo únicamente rutas permitidas y añadiendo `Access-Control-Allow-Origin` si corresponde.
     - **En producción:** Micro-proxy CORS estricto (Cloudflare Worker / Vercel Edge / Nginx) con **allowlist rígida**: solo método `GET`/`HEAD`, solo rutas que cumplan `^/(file_list\.json|\d{8}/(\d{6}_dbz\.png|\d{6}\.png))$` hacia `https://www2.contingencias.mendoza.gov.ar/radar/web/`, preservando los bytes originales del PNG, `Content-Type`, `Last-Modified` y agregando `Access-Control-Allow-Origin` específico al dominio de la PWA (nunca un proxy abierto arbitrario).
2. **Estrategia híbrida de descubrimiento y búsqueda retrospectiva:**
   - **Primaria (búsqueda retrospectiva determinista por URL):** Calcular el minuto par UTC actual `T` (con tolerancia si estamos en los primeros 10–15 s del minuto par, dado que la publicación ocurre a `+4..+8 s`) y recorrer hacia atrás `T, T-2m, T-4m, ..., T-20m`, construyendo `{YYYYMMDD}/{HHMM00}_dbz.png` con la fecha UTC de **cada** timestamp candidato (cubriendo automáticamente el cruce `23:58 UTC` → `00:00 UTC`).
   - **Ventaja:** Evita descargar `file_list.json` (~200 KB) cada minuto cuando ya tenemos los frames anteriores en IndexedDB, y detecta frames recién publicados (`+4 s`) incluso antes de que `file_list.json` se regenere.
   - **Secundaria / Diagnóstico opcional:** Consultar `file_list.json` solo al inicializar si la búsqueda retrospectiva de 20 min no encuentra ningún frame (para distinguir rápidamente si el radar está offline desde hace horas vs caída de red).
3. **Control de concurrencia, caché y validación estricta:**
   - Un único loop de polling activo (`60–90 s`), cancelable y protegido por lock `isPolling`, disparado también por `visibilitychange === 'visible'` si el último intento superó el intervalo mínimo.
   - Antes de hacer `GET` de un frame candidato, verificar en **IndexedDB** si ese `id` (`YYYYMMDD_HHMMSS`) ya existe con `validationStatus === 'valid'`.
   - Validar el `Blob` recibido: `res.ok`, `Content-Type` empieza con `image/png`, firma mágica PNG (`89 50 4E 47`), decodificación real (`createImageBitmap` o `Image`) con `naturalWidth > 0 && naturalHeight > 0` y coherencia dimensional (`500 x 700` por defecto o coincidencia con frames previos válidos).
   - Timeout (`AbortController`, ej. `10.000 ms`) y reintento controlado (máx. 1–2 reintentos ante errores transitorios `5xx`/red, nunca ante `404`).
4. **Estados del radar:**
   - `ONLINE`: Último frame válido con antigüedad `≤ 6 min` (cubre retrasos menores de 1–2 ciclos).
   - `DELAYED`: Último frame válido entre `> 6 min` y `≤ 15 min`.
   - `OFFLINE`: Sin frames válidos en los últimos `> 15–20 min` (umbral configurable, muestra `RADAR OFFLINE / SIN DATOS RECIENTES` y bloquea la emisión de alertas meteorológicas).
   - `ERROR`: Fallo de red/proxy/decodificación que impide consultar la fuente.

---

## 8. Aspectos Pendientes de Validación

1. **Validación geográfica con puntos de referencia conocidos:** Contrastar en mapa real (`Fase 2`) la superposición de `boundsRadar` + `latNudge = 0.04600` usando coordenadas conocidas de ciudades (Mendoza Capital, San Martín, Tunuyán, San Rafael) y cordillera contra ecos reales o rayos GLM.
2. **Validación de máscara de ecos fijos de montaña:** Analizar una secuencia prolongada de días despejados (sin convección) para diferenciar de forma concluyente los ecos permanentes del terreno (como los 873 píxeles coincidentes observados entre `20261207/120000` y `20261208/150000`) de la precipitación estratiforme real.
3. **Comportamiento del CORS en navegador real (Playwright):** Ejecutar la prueba de lectura en `<canvas>` desde origen distinto (`localhost`) durante la implementación de Fase 1 para confirmar el flujo completo a través de `ProxyRadarSource` y el rechazo esperado en modo directo sin CORS.
4. **Destino de despliegue del proxy de producción:** Definir en fases posteriores si la PWA se hospedará junto con una función serverless/Worker (Cloudflare Workers / Vercel / Nginx propio) para el proxy CORS restringido.
5. **Confirmación de ventana de retención en servidor:** Se observó que `file_list.json` mantenía 4 días (`20261206`–`20261209`); queda pendiente confirmar si la retención del servidor es fija en 3–4 días o variable.
