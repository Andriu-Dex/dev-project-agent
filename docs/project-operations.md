# Operación programada y alertas

Las lecturas de fuentes y la revisión diaria de código se configuran en **Operación**. Ambas comienzan desactivadas y requieren que el servicio permanezca encendido. El horario usa `America/Guayaquil`; tras una interrupción, la lectura se recupera al estado disponible sin inventar snapshots de los periodos omitidos.

Cada configuración conserva gestor, versión de autoridad, fecha, consentimiento y límites. Las solicitudes periódicas reutilizan la cola de supervisión, sus leases y su historial. El análisis diario compara hashes de blobs con la cobertura anterior, procesa lotes de hasta cuatro archivos y enumera archivos aplazados y excluidos. Sin consentimiento de IA, realiza comprobaciones locales; con IA, valida la conexión, modelo y razonamiento autorizados. Un límite o fallo se registra; no se presenta como análisis completado. La revocación de autoridad suspende la programación.

Las alertas se conservan al guardar supervisiones con lectura reciente. La clave estable es proyecto/tarjeta/regla; nuevas observaciones no crean alertas duplicadas. Cuando un hallazgo desaparece de un corte reciente, queda resuelto y mantiene sus eventos. Lecturas históricas o desactualizadas no resuelven alertas.

El análisis muestra causas declaradas explícitamente en la descripción (`CAUSA:` o `CAUSA DE RETRASO:`), o hipótesis identificadas como tales. Recorre sucesoras explícitas y presenta alternativas con ventajas, riesgos y elegibilidad. El gestor puede registrar seguimiento y confirmar una causa. Esto no autoriza una escritura. Las alternativas conducen a la preparación de propuestas; el flujo de tres agentes y la aprobación específica siguen siendo obligatorios.

Actualización del 12 de octubre: también se conservan alertas de desviaciones contra línea base y riesgos explícitos de dependencias. Una exclusión del alcance ofrece seguimiento, sin sugerir escribir sobre una tarjeta ausente. Las causas confirmadas se muestran en el detalle y quedan disponibles para reportes históricos. El historial común consulta hasta 200 eventos y permite filtrar actor, referencia o resultado.

## Sugerir solución en alertas de vencimiento

En alertas **Vencimiento superado** y **Próximo a vencer**, el gestor puede pulsar **Sugerir solución**. El sistema calcula alternativas concretas con la lectura que originó la alerta:

- **Reprogramar el vencimiento**: propone el último momento que no desplaza a las sucesoras fin-inicio, respetando su desfase declarado. Si ninguna sucesora con fecha lo delimita, o si ya deberían haber empezado, no inventa una fecha: pide solo la nueva fecha y hora de Ecuador.
- **Marcar como completada en Trello**: solo si todo el checklist está declarado como cumplido, existe una etiqueta configurada como completada y no hay etiqueta de bloqueo.
- **Sumar un responsable con menos carga**: solo si un integrante del tablero tiene menos actividades abiertas que el responsable actual. La carga cuenta actividades abiertas; no acredita disponibilidad.
- **Mantener el plan**: no cambia Trello y lleva al registro de seguimiento.

Con un modelo y consentimiento, **Explicar y recomendar** redacta qué se detectó y a qué puede afectar, y puede recomendar una de las alternativas calculadas. No puede proponer otras fechas, personas ni etiquetas. La explicación se guarda por alerta, huella de la tarjeta y modelo, y se reutiliza sin volver a consultar el modelo mientras la tarjeta no cambie.

**Preparar propuesta** recalcula la alternativa con la alerta vigente; si la huella cambió o la alerta se resolvió, la rechaza. La propuesta sigue el flujo habitual: Ejecutor, Revisor y Aprobador, decisión del gestor y confirmación de ejecución por separado. **Nueva propuesta** sigue disponible para cambios que no nacen de una alerta.

Cada seguimiento confirma la huella de la tarjeta observada (`expectedSourceHash`). Si cambió durante la revisión, el gestor debe actualizar el detalle antes de registrar la nota. Una causa confirmada solo se reutiliza mientras coincide esa evidencia; un cambio posterior conserva el historial, pero no presenta automáticamente la explicación anterior como causa de los datos nuevos. Los reportes aplican la misma comprobación al corte congelado.

La cobertura de cada lote se conserva transaccionalmente antes de pasar al siguiente. Un análisis pendiente reutiliza su clave y presupuesto; no vuelve a contabilizar los archivos ya revisados. Se aplica espera de quince minutos entre reintentos y suspensión tras tres fallos transitorios o un error terminal de permisos/cuota/conexión. Para reanudar, corregir la causa y guardar explícitamente configuración. No se revisa nuevamente contenido sin cambios por el mero paso de un día.

Verificación: once pruebas PostgreSQL de configuración, recuperación sin duplicados, alertas/diferencias/dependencias correlacionadas, cobertura entre commits, recuperación de lote pendiente respetando el límite, fallos acotados y revocación. Se usa transporte sintético y rollback. La activación y su validación representativa están registradas en [validación real](validation/real-acceptance-validation.md); la cobertura entre dos commits reales sigue pendiente.

Si un lote contiene posibles credenciales, la programación aísla los archivos uno por uno. Excluye el archivo sensible por ruta/blob y motivo, sin guardar ni enviar su contenido. La exclusión consume presupuesto de intento, pero no incrementa cobertura revisada. Tanto el modo por archivo como las exclusiones se conservan al reintentar el mismo corte; un trabajo pendiente reutiliza su clave. Los archivos aplazados permanecen explícitos y el resultado es parcial cuando corresponde. Los análisis automáticos registran actor sistema y conservan por separado el gestor que autorizó la programación.

## Salud del servicio

En **Operación** aparece el bloque **Salud del servicio**. Muestra el último latido correcto y el último código de error de cuatro workers del proceso: programación de supervisión y operaciones, notificaciones, flujos del asistente y cobertura. Cada worker actualiza `service_heartbeats` al terminar un ciclo, también cuando no había trabajo. Un aviso aparece si no hay un latido correcto en tres intervalos. Los códigos de error son identificadores fijos; no se registran secretos ni textos del proveedor. El bloque no acredita Trello, GitHub, SMTP ni el modelo.

Actualización del 14/10: Configuración → Automatización centraliza las lecturas y permite elegir los días, hora y minuto de revisión de código; Operación conserva el historial. Las versiones anteriores reciben todos los días/minuto cero y conservan sus cursores. El envío al gestor se configura por separado en [Notificaciones](notifications.md).
