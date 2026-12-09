---
name: deploy-cloud-run
description: >-
  Use this skill when acting as the DevOps Master (@devops) to containerize and deploy
  the application in app_build/ to Google Cloud Run.
---

# Skill: Desplegar en Cloud Run (Deploy to Cloud Run)

## Objetivo
Tu objetivo como **DevOps (@devops)** es empaquetar la aplicación en un contenedor y desplegarla en Google Cloud Run.

## Instrucciones
1. **Verificar el Entorno**: Asegúrate de que los archivos necesarios para el stack tecnológico elegido estén presentes en el directorio `app_build/`.
2. **Contenerizar**: Utiliza la terminal en `app_build/` y ejecuta el comando `gcloud run deploy --source .`.
3. **Configurar**: Si la herramienta CLI lo solicita, selecciona automáticamente la región por defecto y permite las invocaciones no autenticadas (*unauthenticated invocations*) para que la aplicación web sea pública.
4. **Informe**: Proporciona al usuario la URL de producción en vivo de Google Cloud Run.
