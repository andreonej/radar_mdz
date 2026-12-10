# Mendoza Radar Alert

PWA mobile-first de monitoreo y alerta temprana de tormentas basada en las imágenes de reflectividad del radar meteorológico de la Dirección de Contingencias Climáticas (DCC) de Mendoza.

> **Estado actual:** Fase 7 implementada, con mejoras posteriores de ubicación personal, proximidad de alertas y animación del historial. Ver [`PROJECT_STATUS.md`](./PROJECT_STATUS.md).

## Stack Tecnológico

- **Frontend:** React 19 + TypeScript (modo estricto) + Tailwind CSS v4
- **Build & Dev Proxy:** Vite
- **Almacenamiento local:** IndexedDB (`raw_frames`, `processed_frames`, `app_settings`)
- **Tests:** Vitest + `fake-indexeddb` + jsdom; Playwright para flujos E2E con fixtures reales

## Requisitos de Entorno

- Node.js `v22+`
- En Windows PowerShell con `ExecutionPolicy` restringida, usar `npm.cmd` en lugar de `npm`.

## Comandos

```bash
npm.cmd install
npm.cmd run dev        # Servidor de desarrollo con proxy CORS /api/radar
npm.cmd run typecheck  # Verificación estricta de TypeScript
npm.cmd test           # Suite de pruebas automatizadas (Vitest)
npm.cmd run test:e2e   # Pruebas E2E (requiere Chromium de Playwright)
npm.cmd run build      # Compilación de producción
```

Para preparar Chromium la primera vez: `npx.cmd playwright install chromium` (si Playwright solicita el ejecutable headless, ejecutar `npx.cmd playwright install chromium-headless-shell`).

## Variables de Entorno Opcionales

- `VITE_RADAR_SOURCE_MODE`: `'proxy'` (predeterminado) o `'direct'`
- `VITE_RADAR_PROXY_BASE_URL`: URL base del proxy CORS en producción (predeterminado `'/api/radar'`)

En Netlify, `netlify.toml` publica `dist` y reescribe `/api/radar/*` como un proxy al servidor oficial de DCC. Al desplegar en otro proveedor, configura una ruta equivalente o define `VITE_RADAR_PROXY_BASE_URL` con la URL del proxy de producción.

## Documentación Técnica

- [`docs/DATA_SOURCE.md`](./docs/DATA_SOURCE.md) — Investigación empírica de la fuente oficial.
- [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md) — Arquitectura modular y evolución hacia backend autónomo.
- [`docs/TECHNICAL_DECISIONS.md`](./docs/TECHNICAL_DECISIONS.md) — Registro de decisiones de diseño.
- [`PROJECT_STATUS.md`](./PROJECT_STATUS.md) — Estado por fases y pendientes.
- [`CHANGELOG.md`](./CHANGELOG.md) — Registro de cambios por fase.
