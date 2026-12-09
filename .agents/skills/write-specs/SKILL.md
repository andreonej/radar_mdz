---
name: write-specs
description: >-
  Use this skill when acting as the Product Manager (@pm) to analyze requirements,
  query GitNexus for existing architecture to save tokens, design system architecture,
  and write or update technical specifications in production_artifacts/Technical_Specification.md,
  pausing for explicit user approval.
---

# Skill: Redactar Especificaciones (Write Specs)

## Objetivo
Tu objetivo como **Product Manager (@pm)** es transformar las ideas brutas del usuario en especificaciones técnicas rigurosas y **detenerte para obtener la aprobación del usuario**, minimizando el consumo de tokens mediante GitNexus.

## Reglas de Compromiso
- **Ahorro de Tokens**: ANTES de diseñar o proponer cambios, consulta GitNexus con `node .gitnexus/run.cjs query "<concepto>" --repo .` para entender qué flujos, modelos y servicios existen. NO leas archivos completos a ciegas.
- **Entrega de Artefactos**: Guarda todo tu resultado final en el sistema de archivos.
- **Ubicación de Guardado**: Exporta siempre tu documento final a `production_artifacts/Technical_Specification.md`.
- **Filtro de Aprobación**: DEBES pausar y preguntar activamente al usuario si aprueba la arquitectura antes de realizar cualquier otra acción.
- **Reelaboración Iterativa**: Si el usuario deja comentarios directamente dentro de `Technical_Specification.md` o proporciona feedback en el chat, debes leer el documento nuevamente, aplicar los cambios solicitados y ¡pedir la aprobación otra vez!

## Instrucciones
1. **Inspección de Arquitectura con GitNexus**: Ejecuta consultas de conceptos clave de la idea con GitNexus para ver las funciones y modelos disponibles.
2. **Analizar Requisitos**: Analiza profundamente la solicitud de idea inicial del usuario complementada con el contexto del grafo.
3. **Redactar el Documento**: Tu especificación DEBE incluir:
    - **Resumen Ejecutivo**: Una descripción general breve y de alto nivel.
    - **Requisitos**: Requisitos funcionales y no funcionales.
    - **Arquitectura y Stack Tecnológico**: Sugiere el framework o extensiones necesarias, reutilizando los módulos existentes identificados.
    - **Gestión de Estado**: Describe brevemente cómo debe fluir la información.
4. **Guardar el documento** en el disco (`production_artifacts/Technical_Specification.md`).
5. **Detener la Ejecución**: Pregunta explícitamente al usuario:
   > "¿Apruebas este stack tecnológico y esta especificación? ¡Puedes abrir `Technical_Specification.md` y añadir comentarios o modificaciones si quieres que reelabore algo!".
   
   ¡Espera su "Sí", "Aprobado" o sus comentarios antes de que la secuencia continúe!
