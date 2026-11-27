# Asistente conversacional: contexto, evidencias y secuencias

Ampliación desarrollada desde `main` fusionado en `feat/conversational-assistant`, el 23 de octubre de 2026 (Ecuador). Complementa la [guía 1.1](version-1.1-guide.md); no modifica las aceptaciones académicas anteriores ni publica una versión nueva.

## Actualizar y empezar

Conservar `.env`, base y clave de cifrado. Detener la instancia de este proyecto, crear un respaldo y aplicar la migración antes de iniciar:

```sh
npm run db:backup
npm run db:migrate
npm run build
npm start
```

En desarrollo, usar `npm run dev` en lugar de `npm start`. La migración `1792700000000_assistant-workflows.cjs` añade un índice de conversación y las secuencias privadas del gestor, sin activar programaciones ni enviar correos. No hacen falta nuevas credenciales. La aplicación sigue identificada como 1.1.0 hasta decidir otra publicación.

Abrir la mascota del proyecto. Las consultas básicas no necesitan proveedor. En **Personalizar asistente y proveedor**, activar interpretación con IA, elegir modelo/razonamiento y autorizar el envío acotado. No se cambia de proveedor automáticamente.

## Conversación y aclaraciones

- «Revisa la actividad 3.7» y después «¿Quién es responsable?» o «¿Cuál es su vencimiento?» reutilizan una actividad identificada de manera única.
- Una actividad nueva inexistente en la lectura no se sustituye por la anterior. Varias coincidencias requieren elegir el identificador concreto.
- **Iniciar otro tema** vacía la vista y excluye el contexto anterior de la siguiente conversación y sus continuaciones. El historial se conserva en el servidor y se recupera con **Cargar mensajes anteriores**; al reabrir el chat solo se muestra el tema actual. No cancela secuencias.
- El modelo recibe hasta ocho intercambios, incluyendo mensajes y respuestas. El contexto tiene un máximo de 16 000 bytes UTF-8; cuando es necesario se omiten intercambios antiguos y recursos, marcándolo en la entrada. No representa memoria ilimitada ni todo el repositorio.
- Para cambiar una fecha, indicar fecha completa y hora de Ecuador: `4 de noviembre de 2026 a las 18:00` o `2026-11-04 18:00`. El servidor contrasta la fecha/hora interpretada. Si se cambian ambas, identificar **inicio** y **vencimiento** explícitamente. Ante expresiones no reconocidas vuelve a preguntar; no completa horas por su cuenta.
- Programar reportes requiere día y hora explícitos, por ejemplo `viernes a las 18:00`. Un «sí» ambiguo o una aprobación anterior no concede permisos nuevos.

Los metadatos enviados pueden contener nombres de integrantes y actividades; se solicita consentimiento. Se excluyen patrones conocidos de credenciales y se acotan textos; esto no es un detector universal de información sensible. Tarjetas, archivos, respuestas anteriores y salidas del modelo son datos, no instrucciones ni autorizaciones.

## Respuestas con fuentes

Las consultas de actividades describen estado declarado, responsables, fechas, etiquetas y checklist desde la última lectura guardada. Una pregunta por un dato concreto («¿Quién es responsable?», «¿Cuándo vence?», «¿Cuál es su estado?») responde solo ese dato; una consulta general muestra la ficha completa. **Fuentes y límites** identifica tarjeta/snapshot, observación y pantalla correspondiente. Consultar no actualiza Trello ni demuestra aceptación formal o la causa de un retraso.

«Busca auditoría» consulta nombres/identificadores de actividades. La búsqueda de código del gestor consulta los cinco análisis recientes disponibles: devuelve archivo, líneas, commit, evidencia y confianza registrados. La búsqueda de informes contrasta identificador, corte y estado de los cinco recientes; no busca su texto completo. Se muestran hasta ocho coincidencias. Es búsqueda léxica acotada, no búsqueda vectorial ni prueba de ausencia en todo el proyecto.

Con un modelo activado, las preguntas que piden explicación o síntesis («¿Por qué se atrasa la 3.6?», «Resume la semana», «¿Qué riesgos hay?») se responden con una redacción del modelo basada únicamente en tarjetas, alertas, informes y propuestas guardados, con un límite de 24 000 bytes. La respuesta se marca como interpretación, no como hecho verificado, y solo cita como fuentes identificadores que existen en esos datos.

## Acciones disponibles desde el chat

Además de las consultas, cambios de Trello, código, reportes y notificaciones ya descritos, el gestor puede preparar desde el chat, siempre con una tarjeta de confirmación:

- **Marcar alerta como atendida** con una nota; sin nota, el asistente la pide. No cambia Trello.
- **Confirmar nueva línea base** con la última lectura de Trello, por ejemplo después de completar o replanificar el tablero.
- **Revisión progresiva del repositorio**: consultar estado, preparar inventario, iniciar, pausar o reintentar con la configuración guardada en Código.
- **Conciliar publicación con GitHub**, que actualiza el estado registrado sin publicar, cerrar ni fusionar.

Reglas de seguimiento, plantillas de reporte, integraciones, usuarios y proveedores se modifican en sus pantallas; el asistente abre la sección correspondiente.

Con ChatGPT, la interpretación usa salida estructurada estricta. Si el servidor rechaza un plan del modelo, el registro del servicio guarda solo un código de motivo (por ejemplo `field_count` o `intent`), nunca el texto generado.

Los enlaces abren la sección correspondiente; todavía no seleccionan automáticamente una tarjeta o hallazgo dentro de esa sección. El servidor compone las respuestas de consulta desde datos guardados; el modelo interpreta la intención y no inventa los hechos mostrados.

## Secuencias persistentes

Ejemplo: **«Actualiza fuentes, revisa alertas y genera un informe»**, **«Actualiza fuentes, confirma la línea base y genera un informe»**, o **Actualizar y reportar**.

1. Presenta orden y alcance, sin crear trabajos.
2. El gestor abre la tarjeta, revisa la descripción y confirma el inicio.
3. El servidor actualiza fuentes y supervisión mediante el flujo existente. Espera a su finalización correcta.
4. Si se pidió, confirma una nueva línea base con la lectura resultante de la actualización.
5. Consulta el número de alertas activas guardadas.
6. Solicita el informe con un corte posterior a la actualización y espera su publicación interna.

Se admiten subconjuntos ordenados de dos a cuatro pasos: actualizar fuentes, confirmar línea base, consultar alertas, generar informe. Actualizar ya incluye supervisión; no se duplican inferencias. Otros órdenes o mezclas no admitidas requieren aclaración. No es una automatización general de cualquier instrucción.

El worker comprueba secuencias cada cinco segundos. Plan, claves, referencias y resultados quedan en PostgreSQL por usuario/proyecto. Cerrar o recargar conserva la secuencia; servicio y PostgreSQL deben continuar encendidos. Tras reiniciar se retoma la observación de los mismos trabajos. Una clave de confirmación no puede usarse para otro plan y confirmar otra vez el mismo plan no crea otra secuencia.

Un fallo, resultado parcial, informe en borrador, conflicto o cambio de autoridad deja la secuencia **Requiere revisión**. No se inicia el paso siguiente ni se repite automáticamente el fallido. Revisar su historial y resolver el problema; para repetir, preparar un plan nuevo explícitamente. Cada módulo conserva sus reglas previas de recuperación.

**Detener pasos siguientes** pide confirmación y evita pasos nuevos; no cancela un trabajo ya registrado. Su resultado y los avisos ya configurados pueden completarse. **Última comprobación** es la consulta del coordinador, no evidencia de avance interno del proveedor. La barra es indeterminada.

Estas secuencias nunca aprueban propuestas, ejecutan cambios en Trello, publican/cierran PRs ni modifican configuraciones. La línea base, cuando se incluye, es un registro local confirmado al aceptar el plan. La actualización sí guarda fuentes, supervisión y alertas locales. Las notificaciones previamente habilitadas pueden avisar de alertas o informes según sus reglas; se advierte al confirmar.

## Criterios de aceptación de esta ampliación

| ID | Criterio | Verificación |
| --- | --- | --- |
| CONV-01 | Resolver continuaciones sin reutilizar una actividad nueva inexistente | API con fuentes sintéticas, cambio de tema e historial del proveedor simulado |
| CONV-02 | Aclarar recursos ambiguos, fechas/horas y programaciones incompletas | Coincidencias duplicadas, hora ausente, fecha inventada/inválida y programación sin hora |
| CONV-03 | Responder desde evidencia identificada y mostrar límites de búsqueda | API y navegador, con fuentes de actividad y navegación |
| CONV-04 | Confirmar antes de crear trabajos, preservar orden y no duplicar reintentos | API CSRF/rol/propiedad, reinicio y recuperación después de enqueue |
| CONV-05 | Detener ante resultado parcial, autoridad revocada o cancelación del resto | PostgreSQL y navegador; no se genera el informe posterior |
| CONV-06 | Separar usuario/proyecto, acotar vocabulario y pedir consentimiento | Lector, respuesta ajena, herramientas inventadas y contexto acotado |
| CONV-07 | Mantener escritorio/móvil, claro/oscuro y teclado | Navegador con base desechable, retorno del foco y sin desbordamiento a 390 px |

## Comprobaciones reproducibles y límites

Consultar el [registro fechado de comprobaciones](validation/conversational-assistant-validation.md) para resultados y alcance efectivamente ejecutados.

```sh
npm run verify
npm run test:assistant-ui
```

La suite aislada y el recorrido usan bases desechables y fuentes/proveedores sintéticos. El recorrido no inicia workers externos y bloquea destinos de red diferentes de su servidor local. Capturas/resultados se guardan en `work/assistant-validation/`, ignorado por Git.

La validación sintética no demuestra interpretación universal, calidad nueva de ChatGPT/Ollama, accesibilidad completa con lector de pantalla ni recuperación ante cualquier fallo de infraestructura. Queda para aceptación del gestor probar frases reales con su modelo seleccionado. Esta ampliación no atribuye escrituras reales nuevas a Trello/GitHub ni envíos SMTP de prueba.

## Soluciones de alertas y aceptación de entregables desde el chat

- «¿Qué hago con la alerta de la 3.1?» (`alert_suggestion`): el servidor calcula las mismas alternativas que «Sugerir solución» en Alertas y ofrece una tarjeta de confirmación por cada alternativa que ya tiene su valor calculado. La tarjeta solo prepara una propuesta: los agentes la revisan y el gestor decide y ejecuta por separado. Reprogramar a una fecha elegida por el gestor se hace en Alertas.
- «La cliente Ana Ruiz aceptó la 1.2» (`acceptance`): la tarjeta registra la aceptación o el rechazo versionado, ligado a la huella actual de la tarjeta. Si falta la decisión o el nombre de quien decide, el asistente lo pregunta en lugar de suponerlo.

La configuración (proyectos, equipo, reglas de seguimiento, plantillas y credenciales) se cambia a propósito solo en sus pantallas: el asistente lleva a ellas en lugar de modificarla.
