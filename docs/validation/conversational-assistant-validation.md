# Comprobación de la ampliación conversacional

Fecha: 23 de octubre de 2026, America/Guayaquil. Rama: `feat/conversational-assistant`, desde `98b4f0e` (`main` con PR #3 fusionado). Backend: `e3b6a83`. Alcance: [contexto, evidencias y secuencias](../conversational-assistant.md). No es aceptación académica nueva ni publicación de versión.

## Evidencia

- `npm run verify`: tipos, 409 pruebas aisladas en 43 archivos sin omisiones, enlaces locales y compilación superados. El paquete JavaScript queda alrededor de 608 kB; permanece la advertencia no bloqueante de Vite.
- Recorrido `node --env-file=.env --import tsx scripts/test-assistant-ui.mjs`: superado sobre aplicación real y base sintética desechable, sin workers externos. Verifica continuación de actividad/responsable, fuente identificada, confirmación separada, persistencia al recargar, bloqueo tras resultado parcial, ausencia del informe posterior, nuevo tema, retorno del foco, claro/oscuro, móvil 390 × 844 sin desbordamiento y ausencia de excepciones del navegador. Se inspeccionaron las capturas.
- `npm run verify:upgrade`: conserva informe histórico, preferencias de correo y permisos al aplicar las migraciones nuevas desde el esquema 1.0.
- `npm run verify:install`: aplicación compilada, salud/dashboard, acceso anónimo denegado, ingreso sintético, cobertura desactivada y ausencia de entregas externas superados en base nueva desechable.
- `npm run db:backup`: respaldo de la base local con restauración comprobada. Después se aplicó `1792700000000_assistant-workflows` mediante `npm run db:migrate`; no se crearon secuencias operativas ni se activaron programaciones.

Las comprobaciones de dominio incluyen reanudación con otro coordinador, recuperación de la frontera enqueue/persistencia sin duplicar el trabajo, conflicto de claves, detención de pasos siguientes, autoridad revocada, aislamiento por proyecto/usuario, CSRF y confirmación explícita. El proveedor simulado permite inspeccionar el contexto de dos lados enviado sin consumir cuentas reales. Las fechas requieren coincidencia con el día/hora explícitos y los recursos nuevos inexistentes no reutilizan silenciosamente el tema anterior.

Una ejecución intermedia de la suite ampliada alcanzó el límite HTTP al compartir la misma IP sintética entre pruebas independientes. Se asignó una dirección de loopback distinta a cada caso; no se alteró el límite de producción ni se introdujeron esperas. En el recorrido visual se ajustó el selector del estado de la secuencia cuando también apareció el estado del paso; ambas etiquetas se conservan. Se espera la estabilización del ancho tras cambiar el viewport, manteniendo las aserciones de ausencia de desbordamiento.

## Límites

No se invocaron modelos reales ni se enviaron correos o escrituras nuevas a Trello/GitHub. La selección semántica con ChatGPT/Ollama debe aceptarse con frases reales y su consentimiento explícito. La búsqueda es léxica y acotada; no incorpora embeddings ni indexación completa del código. Las secuencias automatizan solo fuentes/alertas/informes locales, pueden originar avisos ya habilitados y no equivalen a cancelación de trabajos en vuelo. No se ejecutó una auditoría completa con lector de pantalla.

Capturas y detalles de pruebas permanecen en `work/assistant-validation/`, ignorado. Los respaldos permanecen privados en `backups/`. No se modificó el checkout supervisado, no se hizo merge ni se inició otra entrega final.
