# Vinculación de código con actividades de Trello

Cada supervisión completa lee las ramas y commits de GitHub y los vincula con actividades de la lectura de Trello usada en esa misma supervisión. Los vínculos se guardan en `code_activity_links`, asociados a la supervisión (`run_id`), y no se modifican después.

## Convención para el equipo

- Ramas: `feature/<wbs>-descripcion`, por ejemplo `feature/3.6-autenticacion`.
- Commits: empezar el mensaje con `[<wbs>]`, por ejemplo `[3.6] Validar sesión expirada`.
- También se reconoce el identificador de la tarjeta o su enlace corto de Trello.

Solo se vinculan códigos WBS que existen en la lectura actual. Si un texto menciona varias actividades, o un WBS aparece en dos tarjetas activas, la referencia se trata como ambigua y no se vincula. El sistema nunca adivina.

## Hallazgos

Ambos usan atención `review` y se convierten en alertas igual que los demás hallazgos de seguimiento.

| Código | Condición | Activación |
|---|---|---|
| `completed_without_code` | Actividad declarada como completada, con una de las etiquetas de `codeEvidenceLabels` y sin commits vinculados. | Solo si la política define `codeEvidenceLabels`; vacía, la regla queda desactivada (hay actividades que son documentos). |
| `code_without_progress` | Commits vinculados en los últimos `codeProgressDays` días (7 por defecto) mientras la tarjeta sigue pendiente. | Siempre que haya GitHub configurado. |

Los mensajes dicen «no se encontró evidencia» o «hay actividad de código»; nunca afirman que el trabajo no se hizo. La ausencia de un vínculo puede deberse a que no se siguió la convención.

## Dónde se ve

- Planificación y Alertas: sección «Evidencia de código» en el detalle de la actividad, con enlace a GitHub cuando el repositorio está configurado.
- Asistente: al consultar una actividad informa el número de commits vinculados y la fecha del último.
