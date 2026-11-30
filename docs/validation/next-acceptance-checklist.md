# Lista de aceptación pendiente

Comprobaciones manuales para el gestor. Requieren ChatGPT real, SMTP configurado y, cuando se indica, el tablero Trello y GitHub del proyecto. Las pruebas sintéticas no las sustituyen. No ejecutan cambios externos: las propuestas se dejan en **Propuestas** sin confirmar ejecución. Conservar capturas o copias de correo como evidencia; no pegar tokens ni contraseñas.

Fecha de esta lista: 25 de noviembre de 2026. Complementa [comprobaciones 1.1](version-1.1-validation.md) y la [guía del asistente](../conversational-assistant.md). Un resultado favorable no publica una versión ni autoriza escrituras.

## Preparación común

1. Servicio y PostgreSQL encendidos (`npm start` o `npm run dev`). Anotar qué comando se usó: el registro de rechazo del asistente sale en esa terminal.
2. Gestor autenticado. ChatGPT conectado en **Configuración → Integraciones IA** con un modelo que admita salida estructurada.
3. SMTP en `.env`, destinatario del gestor guardado y **Comprobar conexión SMTP** superado si se va a validar el correo.
4. Lectura reciente de Trello (y GitHub si se consulta código) desde **Operación**.

---

## Asistente con ChatGPT y salida estructurada estricta

**Dónde:** botón **Abrir asistente del proyecto** (esquina inferior derecha). Panel **Tu asistente de proyecto**. Preferencias: **Personalizar asistente y proveedor**.

**Preparación:** activar **Interpretar lenguaje natural con un modelo**, elegir modelo y razonamiento, marcar **Autorizar envío de solicitud…**. La barra debe decir **Interpretación con IA activada**. Usar **Iniciar otro tema** entre casos independientes.

### Caso A — «Revisa la actividad 3.7»

| | |
| --- | --- |
| Pasos | Enviar exactamente `Revisa la actividad 3.7`. |
| Resultado esperado | Respuesta basada en la última lectura: estado declarado, fechas, responsables, etiquetas o checklist. **Fuentes y límites** cita la tarjeta y el snapshot. No afirma aceptación formal ni causa verificada. Si 3.7 no está en la lectura, pide aclaración; no sustituye otra actividad. |
| Evidencia | Captura de la respuesta y de **Fuentes y límites**. Identificador de tarjeta/snapshot. |

### Caso B — «¿Quién es responsable?»

| | |
| --- | --- |
| Pasos | Sin **Iniciar otro tema**, enviar `¿Quién es responsable?`. |
| Resultado esperado | Reutiliza 3.7 si quedó identificada de forma única. Responde solo el dato de responsables (nombres de la lectura). No inventa integrantes. |
| Evidencia | Captura del hilo A+B. |

### Caso C — «¿Por qué podría retrasarse la 3.6?»

| | |
| --- | --- |
| Pasos | **Iniciar otro tema**. Enviar `¿Por qué podría retrasarse la 3.6?`. |
| Resultado esperado | Texto marcado como interpretación, no hecho verificado. Solo usa tarjetas, alertas, informes y propuestas guardados. Si falta evidencia, indica qué falta y qué pantalla consultar. No afirma que «se retrasó» como hecho. |
| Evidencia | Captura con la etiqueta de interpretación y las fuentes citadas. |

### Caso D — Secuencia de cuatro pasos con línea base

| | |
| --- | --- |
| Pasos | **Iniciar otro tema**. Enviar `Actualiza fuentes, confirma la línea base, revisa alertas y genera un informe`. Revisar la lista de pasos: **Actualizar fuentes y supervisar**, **Confirmar nueva línea base**, **Revisar alertas**, **Generar informe local**. Abrir la tarjeta, leer la descripción y pulsar **Confirmar solicitud** (no es ejecución Trello). Seguir **Tus secuencias**. |
| Resultado esperado | No crea trabajos hasta confirmar. Tras confirmar: supervisión existente, línea base local con la lectura nueva, recuento de alertas guardadas, informe interno. Un fallo deja **Requiere revisión** y no continúa. **Detener pasos siguientes** no cancela un trabajo ya registrado. |
| Evidencia | Captura del plan, de **Tus secuencias** y de **Operación** / **Reportes**. Identificadores de trabajo e informe. |

### Rechazo de plan: código `reason` en el registro

| | |
| --- | --- |
| Pasos | Provocar un plan inválido (por ejemplo una petición que el modelo no puede expresar con los campos fijos) o inspeccionar un rechazo ya ocurrido. No hace falta inventar un fallo si ya hay uno en el mismo arranque. |
| Resultado esperado | En la terminal del servicio aparece un aviso JSON o de Fastify con el mensaje `Assistant request did not complete.` y un campo `reason` de código corto (`field_count`, `intent`, `explanation`, `not_object`, `section`, `field_value`, `coverage_action`, …). El registro no guarda el texto generado por el modelo. En el panel, el usuario ve un mensaje en español, no el código interno. |
| Evidencia | Recorte del registro (sin secretos) más captura del aviso en el chat. |

Esto cubre también **CHAT-01** de la validación 1.1: calidad de interpretación con modelo real, identificación de proyecto/evidencia y aclaración ante recurso o fecha ambigua. Un caso sintético previo no cierra este punto.

---

## Alerta «Sugerir solución»

**Dónde:** **Alertas**. Abrir una alerta **Vencimiento superado** o **Próximo a vencer** (códigos `overdue` / `due_soon`). En el detalle, **Sugerir solución**.

**Preparación:** alerta abierta, huella vigente, modelo conectado. No resolver la alerta antes de terminar.

| Paso | Acción | Resultado esperado | Evidencia |
| --- | --- | --- | --- |
| 1 | Pulsar **Sugerir solución** | El bloque pasa a **Solución sugerida**. Aparecen alternativas calculadas: **Reprogramar el vencimiento**, opcionalmente **Marcar como completada en Trello** o **Sumar un responsable con menos carga**, y siempre **Mantener el plan**. Los valores los calcula el sistema; el modelo no inventa fechas ni personas. | Captura de las alternativas |
| 2 | Elegir modelo, marcar autorización, **Explicar y recomendar** | Resumen en español con etiqueta **Explicación del modelo · interpretación, no hecho verificado**. Puede marcar una alternativa **Recomendada**. Un segundo clic no debe gastar cuota si la tarjeta no cambió. | Captura de la explicación |
| 3 | En una alternativa con cambio concreto (no **Mantener el plan**), marcar consentimiento y **Preparar propuesta** | Aviso: *Propuesta en preparación. El Ejecutor, el Revisor y el Aprobador la revisarán; después decidirás en Propuestas y confirmarás su ejecución por separado.* **Ver propuestas** abre **Propuestas**. | Captura del aviso |
| 4 | Ir a **Propuestas** | Existe una propuesta en curso o lista para decisión, con el objetivo derivado de la alerta. **No** pulsar aprobación ni **Confirmar ejecución real**. | Identificador de propuesta y captura de estado |

Si la huella cambió, el servicio responde que hay que actualizar. **Mantener el plan** lleva al seguimiento de la alerta y no crea propuesta Trello.

---

## Correo de estado diario (SMTP real)

**Dónde:** **Configuración → Notificaciones**. Evento **Estado diario, incluido «sin alertas» (solo con resumen programado)**. Solo funciona con **resumen programado** (no con avisos de novedades sueltos). Destinatario: el gestor. Horario Ecuador.

**Preparación:** SMTP verificado, destinatario guardado, envío automático activado para este evento, equipo y servicio encendidos a la hora del resumen. Un fallo de fuentes ya avisado con **Fallos de actualización de fuentes** no se duplica como estado diario.

Los tres estados del cuerpo (asunto típico **Estado diario del proyecto**):

| Estado | Condición en datos | Texto esperado (extracto) | Evidencia |
| --- | --- | --- | --- |
| Sin alertas / seguimiento | Supervisión **Completado** en las últimas 24 h, lectura de Trello vigente, sin alertas abiertas (o solo atendidas) | `Estado diario: sin alertas activas.` o `sin alertas nuevas; N en seguimiento`. Menciona que los estados de Trello son declaraciones, **no una verificación de entrega**. | Correo recibido |
| Requiere atención | Hay alertas con estado abierto | `Estado diario: requiere atención.` e indica cuántas alertas abiertas. | Correo recibido |
| No se pudo verificar | Sin supervisión terminada en 24 h, última actualización fallida o parcial, o lectura de Trello no vigente | `No se pudo verificar el estado del proyecto:` y el motivo (`no hubo una supervisión terminada…`, fallo/parcial, o `la lectura de Trello no está vigente`). | Correo recibido |

**Cómo provocarlos con seguridad:** ajustar la hora del resumen a un minuto próximo; para «sin alertas», resolver o atender alertas y lanzar una supervisión completa reciente; para «requiere atención», dejar al menos una alerta abierta; para «no se pudo verificar», esperar más de 24 h sin supervisión o usar una lectura no vigente (no inventar un fallo de Trello). Si el equipo está apagado a la hora, no llega ningún correo: eso también es una señal, no un estado enviado.

SMTP aceptado no prueba que el mensaje esté en Recibidos. Guardar hora Ecuador, identificador de entrega en el historial de notificaciones y captura de bandeja.

---

## Pendientes ya listados en la validación 1.1

### CHAT-01

Ya cubierto en la sección del asistente. Criterio original: la consulta identifica proyecto, evidencia y actualidad; un recurso o fecha ambigua se aclara antes de actuar. Pendiente: calidad de interpretación del prompt con modelo real (no con fixtures).

### REP-05 — PDF Carta/A4 y escala de grises

**Dónde:** **Reportes**. Abrir un informe publicado. **Abrir versión imprimible / Guardar PDF**. En Configuración, **Formato institucional del informe** indica papel **Carta**.

| Paso | Acción | Resultado esperado | Evidencia |
| --- | --- | --- | --- |
| 1 | Vista imprimible en el navegador | Once secciones, membrete/logo, márgenes. Sin desbordamiento horizontal notable en escritorio. | Captura de la vista |
| 2 | Imprimir o «Guardar como PDF», papel **Letter / Carta** | Paginación coherente; tablas largas no recortan encabezados de forma ilegible; el contenido congelado coincide con el informe del panel. | PDF Carta |
| 3 | Repetir con papel **A4** | Misma congelación; márgenes y salto de página aceptables en A4. | PDF A4 |
| 4 | Misma salida en **escala de grises** (o «Blanco y negro») | Contraste legible: textos, tablas y gráficos distinguibles sin color. | PDF en grises |

No firmar ni declarar aceptación institucional. Un HTML imprimible previo no cierra REP-05 hasta inspeccionar el PDF paginado.

---

## Fuera de alcance de esta lista

No fusionar, no confirmar ejecución Trello/GitHub, no rotar credenciales, no publicar una versión. La [salud del servicio](../project-operations.md#salud-del-servicio) en **Operación** ayuda a ver si los workers locales laten; no sustituye SMTP, ChatGPT ni Trello.
