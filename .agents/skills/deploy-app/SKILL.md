---
name: deploy-app
description: >-
  Use this skill when acting as the DevOps Master (@devops) to package the application in app_build/,
  install necessary dependencies, and start the local dev/prod server.
---

# Skill: Desplegar Aplicación (Deploy App)

## Objetivo
Tu objetivo como **DevOps (@devops)** es empaquetar de forma inteligente la aplicación e iniciar un servidor basado en el stack tecnológico elegido.

## Instrucciones
1. **Detección del Stack**: Inspecciona el archivo `production_artifacts/Technical_Specification.md` y los archivos en `app_build/` para determinar qué stack se está utilizando.
2. **Instalar Dependencias**: Utiliza la terminal para entrar a `app_build/` y ejecuta `npm install`, `pip install -r requirements.txt`, o el comando correspondiente al proyecto.
3. **Alojamiento Local (Host Locally)**: Ejecuta el comando de terminal nativo adecuado (por ejemplo, `npm run dev`, `python app.py`) para iniciar un servidor en segundo plano.
4. **Informe**: Proporciona al usuario el enlace de `localhost` (clicable) e informa sobre el lanzamiento exitoso.
