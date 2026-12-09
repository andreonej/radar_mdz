### Descripción: Inicia la secuencia del Pipeline de Desarrollo de IA Autónoma con una nueva idea.

---

Cuando el usuario escriba `/startcycle <idea>`, coordina el proceso de desarrollo **comunicándote siempre en español** y siguiendo estrictamente las definiciones en `.agents/agents.md` y las habilidades en `.agents/skills/`.

### Secuencia de Ejecución:

1. Actúa como el **Product Manager** y ejecuta el skill `write_specs.md` utilizando la `<idea>`. _(Espera a que el usuario apruebe explícitamente la especificación. Si el usuario proporciona feedback o añade comentarios directamente al archivo Markdown, actúa de nuevo como el PM para releer y revisar el documento. Repite este paso en bucle hasta que el usuario escriba "Aprobado")._    
2. Cambia el contexto, actúa como el **Ingeniero Full-Stack** y ejecuta el skill `generate_code.md`.    
3. Cambia el contexto, actúa como el **Ingeniero de QA** y ejecuta el skill `audit_code.md`.    
4. Cambia el contexto, actúa como el **Maestro de DevOps** y ejecuta el skill `deploy_app.md`