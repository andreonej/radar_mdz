---
name: startcycle
description: >-
  Use this skill when the user types /startcycle <idea> or wants to execute the Autonomous
  AI Development Pipeline: Product Manager spec -> Full-Stack code -> QA audit -> DevOps deploy.
---

# Skill: Autonomous Development Pipeline (Start Cycle)

## Descripción
Inicia la secuencia del Pipeline de Desarrollo de IA Autónoma con una nueva idea.

Cuando el usuario escriba `/startcycle <idea>`, coordina el proceso de desarrollo **comunicándote siempre en español** y siguiendo estrictamente las definiciones de roles y las habilidades en `.agents/skills/`.

## Secuencia de Ejecución:

1. **Product Manager (@pm)**:
   - Ejecuta la habilidad `write-specs` utilizando la `<idea>`.
   - Genera el archivo en `production_artifacts/Technical_Specification.md`.
   - **Pausa obligatoria**: Espera a que el usuario apruebe explícitamente la especificación. Si el usuario proporciona feedback o añade comentarios directamente al archivo Markdown, actúa de nuevo como el PM para releer y revisar el documento. Repite este paso en bucle hasta que el usuario escriba "Aprobado".

2. **Ingeniero Full-Stack (@engineer)**:
   - Cambia el contexto y ejecuta la habilidad `generate-code`.
   - Genera todo el código fuente en `app_build/` siguiendo fielmente la especificación aprobada.

3. **Ingeniero de QA (@qa)**:
   - Cambia el contexto y ejecuta la habilidad `audit-code`.
   - Audita `app_build/`, detecta discrepancias o errores y corrige los archivos directamente.

4. **Maestro de DevOps (@devops)**:
   - Cambia el contexto y ejecuta la habilidad `deploy-app` (o `deploy-cloud-run` si se solicitó despliegue en la nube).
   - Instala dependencias e inicia el servidor entregando la URL al usuario.
