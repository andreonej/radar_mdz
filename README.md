# Mendoza Radar Alert

PWA mobile-first de monitoreo y alerta temprana de tormentas basada en las imágenes de reflectividad del radar meteorológico de la Dirección de Contingencias Climáticas (DCC) de Mendoza.

> **Estado actual:** Fase 1 (Motor de Ingesta `RadarIngestion`) en verificación. Ver [`PROJECT_STATUS.md`](./PROJECT_STATUS.md).

## Stack Tecnológico

- **Frontend:** React 19 + TypeScript (modo estricto) + Tailwind CSS v4
- **Build & Dev Proxy:** Vite
- **Almacenamiento local:** IndexedDB (`raw_frames`, `processed_frames`, `app_settings`)
- **Tests:** Vitest + `fake-indexeddb` + jsdom (fixtures reales del radar de Mendoza)

## Requisitos de Entorno

- Node.js `v22+`
- En Windows PowerShell con `ExecutionPolicy` restringida, usar `npm.cmd` en lugar de `npm`.

## Comandos

```bash
npm.cmd install
npm.cmd run dev        # Servidor de desarrollo con proxy CORS /api/radar
npm.cmd run typecheck  # Verificación estricta de TypeScript
npm.cmd test           # Suite de pruebas automatizadas (Vitest)
npm.cmd run build      # Compilación de producción
```

## Variables de Entorno Opcionales

- `VITE_RADAR_SOURCE_MODE`: `'proxy'` (predeterminado) o `'direct'`
- `VITE_RADAR_PROXY_BASE_URL`: URL base del proxy CORS en producción (predeterminado `'/api/radar'`)

## Documentación Técnica

- [`docs/DATA_SOURCE.md`](./docs/DATA_SOURCE.md) — Investigación empírica de la fuente oficial.
- [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md) — Arquitectura modular y evolución hacia backend autónomo.
- [`docs/TECHNICAL_DECISIONS.md`](./docs/TECHNICAL_DECISIONS.md) — Registro de decisiones de diseño.
- [`PROJECT_STATUS.md`](./PROJECT_STATUS.md) — Estado por fases y pendientes.
- [`CHANGELOG.md`](./CHANGELOG.md) — Registro de cambios por fase.
