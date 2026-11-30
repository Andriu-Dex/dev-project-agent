# API implementada del panel y servicio

## Ampliación conversacional

`POST /api/v1/projects/:projectId/assistant` admite `replyTo` (mensaje propio del proyecto) y `newTopic` (excluir contexto anterior). Devuelve `messageId`, contexto acotado, fuentes y sugerencias; opcionalmente un plan de secuencia. La respuesta no ejecuta sus tarjetas. Ver [operación y límites](conversational-assistant.md).

| Ruta | Alcance |
| --- | --- |
| `GET /api/v1/projects/:projectId/assistant/workflows` | Hasta diez secuencias propias con estados, pasos y referencias |
| `POST /api/v1/projects/:projectId/assistant/workflows` | Gestor, CSRF, `messageId` propio, `requestKey` y `confirmed: true`; un inicio durable por plan |
| `POST /api/v1/projects/:projectId/assistant/workflows/cancel` | Gestor y CSRF, cuerpo `{ id }`; detiene pasos siguientes, sin cancelar trabajos ya registrados |

El modelo no proporciona rutas HTTP, comandos ni herramientas libres. El servidor construye tarjetas desde un vocabulario validado; los módulos de dominio mantienen sus comprobaciones originales de decisión y ejecución.

Prefijo `/api/v1`. El servicio Fastify registra rutas y esquemas de cada módulo; esos archivos son la referencia ejecutable. La [API prevista inicialmente](archive/planning/api-design.md) conserva propuestas históricas que no deben usarse como lista actual de endpoints.

## Convenciones

Lecturas requieren sesión y membresía cuando corresponda; las mutaciones del proyecto exigen gestor, origen permitido y CSRF. Login y operaciones sensibles tienen límites de frecuencia. Las rutas validan esquemas y rechazan propiedades adicionales. Los errores mostrados al usuario están en español y no exponen secretos o trazas internas.

Las mutaciones versionadas utilizan `expectedVersion` o `expectedRevision`; las operaciones idempotentes usan `requestKey`. Reutilizar una clave con otro contenido produce conflicto. Recibir una aprobación no implica ejecutar un cambio ni publicar un reporte externamente.

## Familias de rutas

| Familia | Función y referencia |
| --- | --- |
| `/health` | Salud del servicio y conexión a PostgreSQL. |
| `/session` | Estado de sesión; login/logout bajo esa familia. [Autenticación](authentication.md). |
| `/projects/:projectId` | Recursos limitados por membresía del proyecto. |
| Trello y seguimiento | Consultas/importación/sincronización, configuración e indicadores. [Trello](trello-integration.md), [reglas](tracking-rules.md). |
| Supervisión y línea base | Solicitudes persistidas, resultados e historial. [Supervisión](supervision.md). |
| `/projects/:projectId/proposals` | Preparación, versiones, recuperación, decisiones y vigencia. [Agentes](agent-workflow.md). |
| Ejecución Trello | Solicitud confirmada, detalle y reconciliación. [Ejecución](trello-execution.md). |
| `/projects/:projectId/code-review` | Catálogo, análisis, propuestas de código, decisiones, simulación y publicación real separadas. [Código](code-review.md), [GitHub](github-publication.md). |
| `/projects/:projectId/code-review/coverage` | Inventario, paginación, límites, start/pause/retry y evidencia. [Cobertura](repository-coverage.md#api). |
| `/projects/:projectId/reports` | Cortes, revisiones, programación y salida imprimible. [Reportes](weekly-reports.md). |
| `/projects/:projectId/operations` | Programación de lecturas, revisión de código y latidos de workers (`heartbeats`). [Operación](project-operations.md). |
| `/projects/:projectId/alerts` | Alertas y seguimiento con evidencia vigente. [Operación](project-operations.md). |
| `/projects/:projectId/notifications` | Preferencias, verificación SMTP y prueba confirmada. [Notificaciones](notifications.md). |
| ChatGPT y Ollama | Estado, autorización cuando procede, modelos y evaluaciones. [Proveedores](agent-providers.md), [renovación](renewable-access.md). |

Los nombres de familias descriptivas de la tabla no inventan endpoints: consultar el documento del módulo o sus `routes.ts` para verbos, parámetros y cuerpos exactos. No existe una ruta de ejecución libre de comandos del repositorio ni una ruta de merge automático.

## Contratos y permisos

[packages/contracts/src/index.ts](../packages/contracts/src/index.ts) comparte vistas/tipos; los esquemas de rutas y validadores del servidor aplican los controles en ejecución. No confiar en tipos TypeScript como autorización. El frontend oculta acciones de gestor a lectores, pero la decisión final siempre la toma el servidor.

Las claves, versiones y estados se enlazan con proyecto, actor y contenido sellado. Fuente modificada, aprobación obsoleta, revocación o resultado incierto impiden un reintento ciego. Los límites y la paginación de cada listado son explícitos; el historial completo de la base no implica que todos sus registros estén en una sola respuesta.

## Ampliación 1.1

Se añaden `/projects/:projectId/assistant` (historial privado e interpretación sin ejecución implícita), `/work-progress` bajo proyecto, `/report-template`, filtros/paginación de reportes, vista previa de notificaciones y preparación de reversiones. El retiro de PR utiliza planes en `/code-review/recoveries`, con acciones distintas de aprobación, ejecución, retirada y reconciliación. Las mutaciones conservan sesión, ámbito de proyecto, CSRF y permisos del gestor. Las tarjetas del chat remiten a rutas de dominio; una respuesta del modelo no puede otorgar aprobación ni escoger una URL libre. Consulte la [guía 1.1](version-1.1-guide.md) y las rutas implementadas para sus esquemas exactos.

## Planificación, evidencia de código y aceptación

- `GET /projects/:projectId/planning-insights`: sprints por etiqueta, velocidad, pronóstico por fase y proyecto (rango o «Sin datos suficientes para estimar»), ruta crítica, carga del equipo y trabajo restante por sprint, con su evolución diaria según la última lectura guardada de cada día (60 días). Lectura para cualquier integrante.
- `GET /projects/:projectId/items/:itemId/code-evidence`: commits y ramas vinculados en la última supervisión. Ver [vinculación de código](code-task-links.md).
- `GET /projects/:projectId/acceptances`: última aceptación por actividad, etiqueta configurada y huellas actuales de las tarjetas.
- `POST /projects/:projectId/items/:itemId/acceptances`: solo gestor, con CSRF y `expectedSourceHash`; una tarjeta modificada devuelve `CONFLICT`. El enlace de evidencia debe ser `http` o `https`.
- `POST /projects/:projectId/items/:itemId/acceptance-proposal`: solo gestor; prepara, sin ejecutar, la propuesta que quita la etiqueta de aceptación pendiente. Exige una aceptación registrada sobre la tarjeta actual y una supervisión que la incluya; la decisión y la ejecución siguen el flujo normal de Propuestas.
- `PUT /projects/:projectId/members/:userId/trello-member`: solo gestor; vincula un usuario con un integrante de Trello para «Mis tareas».
- La política de seguimiento acepta `codeEvidenceLabels`, `codeProgressDays`, `sprintLabelPattern` (solo la forma `^PREFIJO\s+(\d+)$` o `^PREFIJO\s*(\d+)$`, con letras, números, espacio, guion o guion bajo en el prefijo; no se ejecutan expresiones regulares libres) y `acceptanceLabel`.

## Proyectos

- `GET /projects`: proyectos donde el usuario es integrante, con fecha de creación, tablero, repositorio y rama conectados, número de integrantes activos y si la política vigente está confirmada.
- `GET|PUT /projects/:projectId/ai-preference`: modelo, razonamiento y autorización de envío de datos de seguimiento predeterminados del proyecto. Lectura para integrantes; cambio solo gestor, con CSRF y auditoría. Cada solicitud sigue indicando su modelo de forma explícita.
- `PATCH /projects/:projectId`: solo gestor de ese proyecto, con CSRF; cambia el nombre (1–120 caracteres) y lo registra en auditoría. Para quien no lo gestiona responde `NOT_FOUND`.
- `GET /projects/sources`: solo para quien gestiona algún proyecto. Lista los tableros abiertos que ve la conexión de Trello del servicio y los repositorios (hasta 100, por actualización reciente) a los que accede el token de lectura de GitHub. Si una fuente no responde, su lista es `null` y el formulario permite escribirla a mano. Omite los tableros y repositorios vinculados a proyectos que quien consulta no gestiona.
- `GET /projects/sources/branches?owner=&repository=`: ramas reales del repositorio (hasta 100), con las mismas restricciones; un repositorio de un proyecto ajeno responde `SOURCE_IN_USE`.
- `POST /projects`: solo para quien ya gestiona algún proyecto, porque el nuevo proyecto usa las credenciales de Trello y GitHub del servicio. Recibe nombre, tablero de Trello (enlace, enlace corto o identificador) y, opcionalmente, propietario, repositorio y rama de GitHub; comprueba el acceso a ambos antes de crear. Supervisa las listas abiertas del tablero y crea la política de seguimiento por defecto sin confirmar.
