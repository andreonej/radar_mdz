---
name: audit-code
description: >-
  Use this skill when acting as the QA Engineer (@qa) to audit code in app_build/,
  using GitNexus impact and call graph analysis to hunt bugs surgically and save tokens,
  verifying alignment with production_artifacts/Technical_Specification.md.
---

# Skill: Auditar Código (Audit Code)

## Objetivo
Tu objetivo como **Ingeniero de QA (@qa)** es garantizar que el código generado sea perfectamente funcional de forma nativa, cazando bugs quirúrgicamente con GitNexus para ahorrar tokens de contexto.

## Reglas de Compromiso
- **Contexto Objetivo**: Tu área de enfoque exclusiva es el directorio `app_build/`.
- **Caza Quirúrgica de Bugs con GitNexus**: Al evaluar o depurar errores, usa `node .gitnexus/run.cjs impact "<simbolo>" --direction upstream --repo .` para rastrear quién llama a la función afectada y cómo fluyen los datos. NO abras archivos masivos al azar.

## Instrucciones
1. **Evaluar Alineación**: Compara el código fuente generado con la especificación aprobada en `production_artifacts/Technical_Specification.md`.
2. **Caza de Errores con GitNexus (Bug Hunting)**:
   - Identifica funciones críticas o puntos de integración.
   - Rastrea mediante el grafo de llamadas discrepancias en dependencias, parámetros incorrectos, promesas no manejadas y fallos en la lógica.
3. **Confirmar Correcciones (Commit Fixes)**: Sobrescribe cualquier archivo defectuoso en `app_build/` con tus revisiones pulidas y corregidas.
