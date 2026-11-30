import {planningInsights} from '../tracking/insights.js';
import {assistantInstructions,basicPlan,baseSchema,explainInstructions,explainSchema,parseAssistantPlan,parseExplanation} from './planning.js';
import { latestBaseline } from '../supervision/baseline.js';
export {parseAssistantPlan} from './planning.js';
import {boundedContext,conversationHistory,describeActivity,excerpt,requestedDatesMatch,requestedScheduleMatches,namesNewResource,matchItems,normalize,parseWorkflow,workflowLabels,type ConversationContext,type Evidence} from './conversation.js';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import type { AuthOptions } from '../auth/routes.js';
import type { AuthRepository, AuthUser } from '../auth/repository.js';
import type { ReasoningEffort, TrelloSnapshot } from '@dev-project-agent/contracts';
import { fingerprint, safeText } from '../proposals/contracts.js';
import { workProgress } from '../operations/progress.js';
export interface AssistantCard {
    title: string;
    description: string;
    section: string;
    path?: string;
    method?: 'POST' | 'PUT';
    body?: Record<string, unknown>;
    requiresReason?: boolean;
    requiresConsent?: boolean;
    kind?: 'approve' | 'execute' | 'prepare' | 'configure';
    /** false for endpoints guarded by an expected version or hash that do not accept a request key. */
    idempotency?: false;
}
export interface AssistantResponse {
    text: string;
    cards: AssistantCard[];
    observedAt: string;
    usage?: Record<string, number> | null;
    messageId?: string;
    context?: ConversationContext;
    evidence?: Evidence[];
    suggestions?: string[];
    workflow?: { steps: ReturnType<typeof parseWorkflow> };
}
const display = (value: string) => ({ data_quality:'Calidad de datos',completed:'Completado',ready:'Listo',paused:'Pausado',partial:'Parcial',in_review:'En revisión',in_policy_check:'Comprobando política',published: 'Publicado', draft: 'Borrador', queued: 'En cola', running: 'En curso', succeeded: 'Completado', failed: 'Fallido', interrupted: 'Interrumpido', pending_human_approval: 'Esperando decisión del gestor', pending_review: 'Revisión pendiente', pending_policy_check: 'Comprobación de política pendiente', authorized: 'Autorizada', executed: 'Cambio verificado', executing: 'Ejecutando', changes_requested: 'Ajustes solicitados', rejected: 'Rechazada', invalidated: 'Invalidada', overdue: 'Vencidas', due_soon: 'Próximas a vencer', blocked: 'Bloqueadas', baseline_deviation: 'Desviaciones', dependency_risk: 'Riesgos de dependencia', completed_without_code: 'Completadas sin evidencia de código', code_without_progress: 'Código sin avance declarado' } as Record<string, string>)[value] ?? value;
const localDay = (value: string) => new Date(value).toLocaleDateString('es-EC', { timeZone: 'America/Guayaquil', dateStyle: 'long' });
const localDate = (value: string) => new Date(value).toLocaleString('es-EC', { timeZone: 'America/Guayaquil' });
export function registerAssistantRoutes(app: FastifyInstance, options: AuthOptions, requireUser: (request: FastifyRequest, reply: FastifyReply) => Promise<AuthUser | null>, repository: AuthRepository) {
    const db = options.database, params = { type: 'object', required: ['projectId'], properties: { projectId: { type: 'string', format: 'uuid' } } };
    const pending = new Map<string, {
        input: string;
        task: Promise<AssistantResponse>;
    }>();
    async function access(request: FastifyRequest<{
        Params: {
            projectId: string;
        };
    }>, reply: FastifyReply) { const actor = await requireUser(request, reply); if (!actor)
        return null; const project = await repository.projectForUser(actor.id, request.params.projectId); if (!project) {
        reply.code(404).send({ code: 'NOT_FOUND', message: 'No se encontró el proyecto.' });
        return null;
    } return { actor, project }; }
    if (options.assistantWorkflows) {
        const service=options.assistantWorkflows;
        app.get<{Params:{projectId:string}}>('/projects/:projectId/assistant/workflows',{schema:{params}},async(request,reply)=>{
            const context=await access(request,reply); if(!context) return reply;
            return {workflows:await service.list(context.project.id,context.actor.id)};
        });
        app.post<{Params:{projectId:string};Body:{messageId:string;confirmed:boolean;requestKey:string}}>('/projects/:projectId/assistant/workflows',{
            onRequest:[app.csrfProtection],config:{rateLimit:{max:10,timeWindow:'1 minute'}},
            schema:{params,body:{type:'object',additionalProperties:false,required:['messageId','confirmed','requestKey'],properties:{messageId:{type:'string',format:'uuid'},confirmed:{const:true},requestKey:{type:'string',format:'uuid'}}}}
        },async(request,reply)=>{
            const context=await access(request,reply); if(!context) return reply;
            if(!context.project.canManageProject) return reply.code(403).send({code:'FORBIDDEN',message:'Esta acción requiere al gestor.'});
            try { return reply.code(202).send(await service.start(context.project.id,context.actor,request.body.messageId,request.body.requestKey)); }
            catch { return reply.code(409).send({code:'CONFLICT',message:'No se pudo iniciar esta secuencia. Consulta su historial y revisa que el plan pertenezca a tu conversación.'}); }
        });
        app.post<{Params:{projectId:string};Body:{id:string}}>('/projects/:projectId/assistant/workflows/cancel',{
            onRequest:[app.csrfProtection],schema:{params,body:{type:'object',additionalProperties:false,required:['id'],properties:{id:{type:'string',format:'uuid'}}}}
        },async(request,reply)=>{
            const context=await access(request,reply); if(!context) return reply;
            if(!context.project.canManageProject) return reply.code(403).send({code:'FORBIDDEN',message:'Esta acción requiere al gestor.'});
            try { return await service.cancel(context.project.id,context.actor,request.body.id); }
            catch { return reply.code(409).send({code:'CONFLICT',message:'La secuencia ya terminó o no pertenece a tu conversación. Actualiza su estado.'}); }
        });
    }
    app.get<{
        Params: {
            projectId: string;
        };
        Querystring: {
            before?: string;
        };
    }>('/projects/:projectId/assistant', { schema: { params, querystring: { type: 'object', additionalProperties: false, properties: { before: { type: 'string', format: 'date-time' } } } } }, async (request, reply) => { const context = await access(request, reply); if (!context)
        return reply; return { messages: (await db.query('SELECT id,input,response,created_at FROM assistant_messages WHERE project_id=$1 AND user_id=$2 AND ($3::timestamptz IS NULL OR created_at<$3) ORDER BY created_at DESC,id DESC LIMIT 30', [context.project.id, context.actor.id, request.query.before ?? null])).rows.reverse() }; });
    app.post<{
        Params: {
            projectId: string;
        };
        Body: {
            text: string;
            requestKey: string;
            model?: string;
            reasoningEffort?: ReasoningEffort;
            consent?: boolean;
            replyTo?: string;
            newTopic?: boolean;
        };
    }>('/projects/:projectId/assistant', { onRequest: [app.csrfProtection], config: { rateLimit: { max: 15, timeWindow: '1 minute' } }, schema: { params, body: { type: 'object', additionalProperties: false, required: ['text', 'requestKey'], properties: { text: { type: 'string', minLength: 1, maxLength: 2000 }, requestKey: { type: 'string', format: 'uuid' }, model: { type: 'string', minLength: 1, maxLength: 100, pattern: '^[a-zA-Z0-9_./:-]+$' }, reasoningEffort: { type: 'string', enum: ['low', 'medium', 'high', 'xhigh', 'max'] }, consent: { type: 'boolean' }, replyTo: { type: 'string', format: 'uuid' }, newTopic:{type:'boolean'} } } } }, async (request, reply) => {
        const context = await access(request, reply);
        if (!context)
            return reply;
        const { actor, project } = context, body = request.body, root = `/api/v1/projects/${project.id}`;
        try {
            safeText(body.text, 2000);
            if (!body.text.trim())
                throw new Error('EMPTY');
            const key = project.id + ':' + actor.id + ':' + body.requestKey, input = JSON.stringify(body);
            const prior = (await db.query<{
                input: string;
                response: AssistantResponse;
            }>('SELECT input,response FROM assistant_messages WHERE project_id=$1 AND user_id=$2 AND request_key=$3', [project.id, actor.id, body.requestKey])).rows[0];
            if (prior) {
                if (prior.input !== input)
                    return reply.code(409).send({ code: 'CONFLICT', message: 'La solicitud ya existe con otro contenido.' });
                return prior.response;
            }
            const active = pending.get(key);
            if (active) {
                if (active.input !== input)
                    return reply.code(409).send({ code: 'CONFLICT', message: 'La solicitud activa tiene otro contenido.' });
                return active.task;
            }
            const task = (async (): Promise<AssistantResponse> => {
                const snapshot = (await db.query<{
                    id: string;
                    data: TrelloSnapshot;
                    observed_at: Date;
                }>('SELECT id,data,observed_at FROM trello_snapshots WHERE project_id=$1 ORDER BY imported_at DESC,id DESC LIMIT 1', [project.id])).rows[0];
                const proposalRows = (await db.query<{
                    id: string;
                    version: number;
                    state: string;
                    name: string;
                    goal: string;
                }>("SELECT p.id,p.latest_version AS version,v.state,v.context->'card'->>'name' AS name,v.goal FROM proposals p JOIN proposal_versions v ON v.project_id=p.project_id AND v.proposal_id=p.id AND v.version=p.latest_version WHERE p.project_id=$1 ORDER BY p.created_at DESC LIMIT 20", [project.id])).rows;
                const recent = (await db.query<{
                    id: string;
                    cutoff: Date;
                    status: string;
                }>('SELECT id,cutoff,status FROM report_jobs WHERE project_id=$1 ORDER BY cutoff DESC,version DESC LIMIT 5', [project.id])).rows;
                const alerts = (await db.query<{
                    code: string;
                    count: number;
                }>("SELECT code,count(*)::int AS count FROM project_alerts WHERE project_id=$1 AND status<>'resolved' GROUP BY code", [project.id])).rows;
                const alertRows = (await db.query<{ id: string; code: string; status: string; item_id: string | null; hash: string | null; first_seen: Date }>(
                    "SELECT id,code,status,item_id,payload->>'sourceCardHash' AS hash,first_seen FROM project_alerts WHERE project_id=$1 AND status<>'resolved' ORDER BY last_seen DESC,id LIMIT 50", [project.id])).rows;
                const codeOverview = project.canManageProject ? await options.codeReview?.overview(project.id) : null;
                const codeAnalyses = codeOverview ? await Promise.all(codeOverview.analyses.slice(0, 5).map(row => options.codeReview!.analysis(project.id, row.id))) : [];
                const executions = (await db.query("SELECT e.id,e.status,v.context->'card'->>'name' AS name FROM execution_jobs e JOIN proposal_versions v ON v.project_id=e.project_id AND v.proposal_id=e.proposal_id AND v.version=e.version WHERE e.project_id=$1 ORDER BY e.created_at DESC LIMIT 20", [project.id])).rows;
                const historyRows = (await db.query<{id:string;input:string;response:AssistantResponse}>(
                    'SELECT id,input,response FROM assistant_messages WHERE project_id=$1 AND user_id=$2 ORDER BY created_at DESC,id DESC LIMIT 8', [project.id,actor.id])).rows;
                const parent = body.newTopic ? undefined : body.replyTo ? (await db.query<{id:string;input:string;response:AssistantResponse}>(
                    'SELECT id,input,response FROM assistant_messages WHERE project_id=$1 AND user_id=$2 AND id=$3',[project.id,actor.id,body.replyTo])).rows[0] : historyRows[0];
                if(!body.newTopic && body.replyTo && !parent) throw Object.assign(new Error('Unknown conversation.'),{code:'INVALID_TARGET'});
                const history = body.newTopic ? [] : conversationHistory(historyRows);
                const previousContext = parent?.response.context ?? {};
                const items = snapshot?.data.items ?? [];
                const matches = matchItems(items,body.text);
                const focus = matches.length === 1 ? matches[0] : !namesNewResource(body.text) && matches.length === 0 ? items.find(item=>item.id===previousContext.target && !item.archived) : undefined;
                const requestText = previousContext.pendingRequest ? previousContext.pendingRequest.slice(0,Math.max(0,1850-body.text.length)) + '\nAclaración del usuario: ' + body.text : body.text;
                let plan: ReturnType<typeof parseAssistantPlan> = { intent: 'summary', target: '', value: '', date: '', start: '', section: 'overview' }, usage: Record<string, number> | null = null;
                const text = body.text.toLowerCase();
                const binding = { projectId: project.id, userId: actor.id, authVersion: actor.auth_version, sessionId: request.session.sessionId };
                const itemName = (id: string | null) => items.find(item => item.id === id)?.name ?? 'Actividad no disponible en la lectura';
                if (body.model) {
                    if (!project.canManageProject || !body.consent || !options.assistantProvider)
                        throw new Error('CONSENT_REQUIRED');
                    await options.assistantProvider.ensureConnection(binding, body.model);
                    const response = await options.assistantProvider.generate(binding, actor, body.model, body.reasoningEffort ?? null, assistantInstructions, boundedContext({ request: excerpt(body.text,2000), project: excerpt(project.name), now: new Date().toISOString(), timeZone:'America/Guayaquil', conversation: history, focus:focus?.id ?? null, pendingRequest:previousContext.pendingRequest ?? null, sourceObservedAt:snapshot?.observed_at.toISOString() ?? null }, {
                        cards: [...(focus ? [focus] : []),...items.filter(item=>item.id!==focus?.id && !item.archived && item.kind!=='reference')].map(item=>({id:item.id,name:excerpt(item.name,140),start:item.start,due:item.due,memberIds:item.memberIds,labels:item.labelNames.map(label=>excerpt(label,60))})),
                        members:(snapshot?.data.members ?? []).map(member=>({id:member.id,name:excerpt(member.displayName,80)})),
                        proposals:proposalRows.map(row=>({...row,name:excerpt(row.name,120),goal:excerpt(row.goal,160)})),
                        executions:executions.map(row=>({id:row.id,status:row.status,name:excerpt(row.name,100)})),
                        alerts:alertRows.map(row=>({id:row.id,code:row.code,status:row.status,card:excerpt(itemName(row.item_id),120)})),
                        code:codeOverview ? [...codeAnalyses.filter(row=>row!==null).map(row=>({type:'analysis',id:row.id,status:row.status,paths:row.source?.files.slice(0,5).map(file=>file.path),findings:row.result?.findings.slice(0,5).map(finding=>({id:finding.id,path:finding.path,title:excerpt(finding.title,120)}))})),...codeOverview.proposals.slice(0,5).map(row=>({type:'proposal',id:row.id,version:row.version,state:row.state})),...codeOverview.publications.slice(0,5).map(row=>({type:'publication',id:row.id,status:row.status}))] : []
                    }), { schema: baseSchema, strictSchema: true });
                    plan = parseAssistantPlan(response.output);
                    usage = response.usage;
                }
                else plan = basicPlan(body.text,focus?.id);
                if (['activity','dates','priority','members','state'].includes(plan.intent) && focus && (matches.length===1 || !plan.target)) plan.target=focus.id;
                const response: AssistantResponse = { messageId:randomUUID(), text: '', cards: [], evidence:[], observedAt: new Date().toISOString(), usage, context:focus ? {target:focus.id} : {} };
                const persist = async () => {
                    for (const card of response.cards) if (card.path && card.method === 'POST' && card.idempotency !== false) card.body = { ...card.body, requestKey: randomUUID() };
                    const inserted = await db.query('INSERT INTO assistant_messages(id,project_id,user_id,request_key,input,response) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING response',[response.messageId,project.id,actor.id,body.requestKey,input,JSON.stringify(response)]);
                    if(inserted.rows.length) return response;
                    const saved=(await db.query<{input:string;response:AssistantResponse}>('SELECT input,response FROM assistant_messages WHERE project_id=$1 AND user_id=$2 AND request_key=$3',[project.id,actor.id,body.requestKey])).rows[0];
                    if(!saved || saved.input!==input) throw Object.assign(new Error('Request conflict.'),{code:'CONFLICT'});
                    return saved.response;
                };
                const navigate = (section: string, title = 'Abrir pantalla') => response.cards.push({ title, description: 'Consulta el detalle y las evidencias del proyecto.', section });
                const prepare = (card: AssistantCard) => { if (!project.canManageProject) {
                    response.text = 'Tu perfil permite consultas. Esta acción requiere al gestor.';
                    return;
                } response.cards.push(card); };
                const run = (await db.query<{
                    id: string;
                }>('SELECT id FROM supervision_runs WHERE project_id=$1 ORDER BY created_at DESC LIMIT 1', [project.id])).rows[0];
                // Forecast and workload questions are answered from computed values, never by the model.
                const asked=normalize(body.text), insightQuestion=matches.length ? null : /cuando (?:terminamos|terminaremos|acabamos|finalizamos|termina el proyecto)|pronostico/.test(asked) ? 'forecast' : /mas cargad|carga del equipo|mas carga|sobrecargad/.test(asked) ? 'workload' : null;
                if(insightQuestion && ['summary','clarify','activity','search','navigate','explain'].includes(plan.intent)) plan={...plan,intent:'summary'};
                // Models tend to map "why could 3.6 be late?" to the card sheet because a card is named; causes and risks need a synthesis.
                if(plan.intent==='activity' && body.model && /\bpor ?que\b|\bpodria (?:retrasar|atrasar|demorar)|\briesgos?\b/.test(asked)) plan={...plan,intent:'explain',target:'',value:''};
                if(!['activity','dates','priority','members','state','clarify','explain'].includes(plan.intent)) response.context={};
                if(['activity','dates','priority','members','state'].includes(plan.intent) && !focus && !matches.length && /\b(?:su|sus|ella|esa|misma|anterior)\b|quien.*responsable/.test(normalize(body.text))) {
                    plan={...plan,intent:'clarify',value:'¿A qué actividad te refieres? Indica el nombre o identificador para establecer el tema de esta consulta.'};
                }
                if (['activity','dates','priority','members','state'].includes(plan.intent) && namesNewResource(body.text) && matches.length===0) {
                    plan={...plan,intent:'clarify',value:'No encontré la actividad indicada en la lectura disponible. Indica su nombre exacto o identificador; no reutilizaré otra actividad del tema anterior.'};
                    response.context={};
                }
                if (['activity','dates','priority','members','state'].includes(plan.intent) && matches.length>1) {
                    plan={...plan,intent:'clarify',value:'Encontré varias actividades posibles. Indica cuál deseas revisar; no elegiré una por ti.'};
                }
                if (plan.intent==='clarify') {
                    response.text=excerpt(plan.value || '¿Qué actividad o resultado necesitas? Indica el nombre o identificador.',600);
                    response.context={...(focus ? {target:focus.id} : {}),pendingRequest:requestText.slice(0,2000)};
                    response.suggestions=matches.slice(0,5).map(item=>`${body.text} [Actividad: ${item.id}]`.slice(0,2000));
                    navigate(plan.section,'Abrir sección relacionada');
                }
                else if (plan.intent==='activity') {
                    const item=items.find(item=>item.id===plan.target && !item.archived && item.kind!=='reference');
                    if (!item || !snapshot) {
                        response.text=snapshot ? '¿Qué actividad deseas consultar? Indica su nombre o identificador; no encontré una coincidencia única en la lectura disponible.' : 'Todavía no hay una lectura de Trello. Actualiza las fuentes antes de consultar actividades.';
                        response.suggestions=matches.slice(0,5).map(item=>`Consultar actividad ${item.id}`);
                        response.context={pendingRequest:requestText.slice(0,2000)};
                    } else {
                        response.context={target:item.id};
                        const code=run?(await db.query<{commits:number;last:Date|null;branches:string[]}>("SELECT count(*) FILTER (WHERE source_kind='commit')::int AS commits,max(observed_at) FILTER (WHERE source_kind='commit') AS last,coalesce(array_agg(DISTINCT ref) FILTER (WHERE source_kind='branch'),'{}') AS branches FROM code_activity_links WHERE project_id=$1 AND run_id=$2 AND item_id=$3",[project.id,run.id,item.id])).rows[0]:undefined;
                        response.text=describeActivity(item,snapshot.data,body.text,code?{commits:code.commits,last:code.last?.toISOString()??null,branches:code.branches}:undefined);
                        response.evidence=[{id:snapshot.id,label:excerpt(item.name),section:'planning',observedAt:snapshot.observed_at.toISOString(),detail:`Tarjeta ${item.id}. Lectura guardada de Trello; consultar no la actualiza.`}];
                        response.suggestions=['¿Quién es responsable?','¿Cuál es su vencimiento?','Ver alertas'];
                    }
                    navigate('planning','Ver planificación y evidencias');
                }
                else if (plan.intent==='search') {
                    const found=matchItems(items,plan.target || body.text);
                    response.evidence=found.slice(0,8).map(item=>({id:item.id,label:excerpt(item.name),section:'planning',observedAt:snapshot!.observed_at.toISOString(),detail:describeActivity(item,snapshot!.data)}));
                    const terms=normalize(plan.target || body.text).split(/\s+/).filter(term=>term.length>2 && !['busca','buscar','encuentra','sobre','codigo','reporte','informe'].includes(term));
                    if(project.canManageProject) for(const analysis of codeAnalyses) for(const finding of analysis?.result?.findings ?? []) {
                        if(terms.length && terms.every(term=>normalize(finding.path+' '+finding.title).includes(term)) && response.evidence.length<8)
                            response.evidence.push({id:analysis!.id,label:excerpt(finding.title),section:'code',observedAt:analysis!.source?.observedAt ?? analysis!.createdAt,detail:`Análisis ${analysis!.id}, commit ${analysis!.source?.head ?? 'no disponible'}, archivo ${finding.path}, líneas ${finding.startLine}–${finding.endLine}. ${finding.confidence==='confirmed'?'Hallazgo registrado como confirmado':'Hipótesis por comprobar'}. ${excerpt(finding.evidence,500)}. Consulta Código para revisar el alcance y sus límites.`});
                    }
                    if(/reporte|informe/.test(normalize(body.text))) for(const report of recent) {
                        const query=terms.filter(term=>!['los','las','ultimos','ultimo','guardados','disponibles'].includes(term));
                        const metadata=normalize(report.id+' '+report.cutoff.toISOString()+' '+localDate(report.cutoff.toISOString())+' '+display(report.status));
                        if(response.evidence.length<8 && query.every(term=>metadata.includes(term))) response.evidence.push({id:report.id,label:'Informe: '+localDate(report.cutoff.toISOString()),section:'reports',observedAt:report.cutoff.toISOString(),detail:display(report.status)+'. Corte del informe; no representa datos posteriores.'});
                    }
                    response.text=response.evidence.length ? 'Coincidencias en la lectura guardada de actividades en los metadatos de los cinco informes recientes y, para el gestor, en los cinco análisis recientes disponibles. Se muestran hasta ocho resultados; los informes se consultan por su corte. Abre cada fuente para revisar el contexto.' : 'No encontré coincidencias en las fuentes disponibles. Prueba el identificador o palabras del nombre; esto no demuestra ausencia en todo el repositorio.';
                    if(found.length===1) response.context={target:found[0]!.id};
                    navigate('planning','Consultar planificación completa');
                    navigate('code','Consultar análisis y cobertura');
                }
                else if (plan.intent==='workflow') {
                    const steps=parseWorkflow(plan.value);
                    if(!options.assistantWorkflows || !project.canManageProject) response.text='Esta secuencia requiere al gestor y el servicio de automatización disponible. Puedes consultar los resultados desde las pantallas del proyecto.';
                    else {
                        response.workflow={steps};
                        response.text='Revisa esta secuencia antes de iniciarla. Esperaré a que cada trabajo termine correctamente. Ante un fallo o resultado parcial, detendré los pasos siguientes. No incluye aprobaciones ni cambios en Trello o GitHub.';
                        prepare({title:'Iniciar secuencia revisada',description:steps.map((step,index)=>`${index+1}. ${workflowLabels[step]}`).join('\n')+'\nLos avisos por correo ya habilitados pueden notificar resultados. Cerrar el chat no cancela la secuencia.',section:'operations',path:root+'/assistant/workflows',method:'POST',body:{messageId:response.messageId,confirmed:true},kind:'prepare'});
                    }
                }
                else if (plan.intent === 'summary' && insightQuestion) {
                    const insights = await planningInsights(db, project.id);
                    if (insightQuestion === 'forecast') {
                        const range = insights.forecast.project;
                        response.text = range.insufficient ? `${range.message}.${range.message.startsWith('Sin datos') ? ' Se necesitan al menos dos sprints cerrados identificados por etiqueta; no inventaré una fecha.' : ''}` : `Estimación: ${localDay(range.optimistic!)===localDay(range.pessimistic!)?`alrededor del ${localDay(range.optimistic!)}`:`entre el ${localDay(range.optimistic!)} y el ${localDay(range.pessimistic!)}`}. ${range.basis}`;
                    } else {
                        const top = insights.workload.slice(0, 3);
                        response.text = top.length ? 'Integrantes con más actividades abiertas: ' + top.map(row => `${excerpt(row.displayName, 100)}: ${row.open} abiertas, ${row.overdue} vencidas${row.overloaded ? ' (carga alta, al menos el doble de la mediana)' : ''}`).join('; ') + '. La carga solo cuenta actividades abiertas en Trello; no acredita disponibilidad.' : 'No hay integrantes con actividades en la lectura disponible.';
                    }
                    navigate(insightQuestion === 'forecast' ? 'overview' : 'planning', insightQuestion === 'forecast' ? 'Ver pronóstico' : 'Ver carga del equipo');
                }
                else if (plan.intent === 'summary' || plan.intent === 'alerts') {

                    response.text = `${project.name}: ${alerts.reduce((sum, row) => sum + row.count, 0)} alertas activas. ${alerts.map(row => `${display(row.code)}: ${row.count}`).join('; ')}. ${proposalRows.filter(row => row.state === 'pending_human_approval').length} propuestas pendientes de decisión entre las 20 más recientes. Trello observado: ${snapshot ? localDate(snapshot.observed_at.toISOString()) : 'sin lectura'}.`;
                    navigate('alerts', 'Revisar alertas');
                    navigate('proposals', 'Revisar propuestas');
                }
                else if (plan.intent === 'reports') {
                    response.text = recent.length ? 'Últimos informes: ' + recent.map(row => localDate(row.cutoff.toISOString()) + ' · ' + display(row.status)).join('; ') : 'Todavía no hay informes guardados.';
                    navigate('reports', 'Abrir historial de informes');
                }
                else if (plan.intent === 'jobs') {
                    const progress = await workProgress(db, project.id);
                    response.text = progress.jobs.length ? progress.jobs.slice(0, 5).map(job => `${job.target === 'code' ? 'Código' : 'Trello'}: ${display(job.state)} · ${display(job.status)} · última evidencia ${localDate(job.lastActivity)}`).join('\n') : 'No hay trabajos registrados.';
                    navigate('operations', 'Consultar operación');
                }
                else if (plan.intent === 'proposals') {
                    response.text = proposalRows.length ? proposalRows.map(row => `${row.name}: ${display(row.state)} · ${row.id} v${row.version}`).join('\n') : 'No hay propuestas guardadas.';
                    navigate('proposals', 'Revisar propuestas');
                }
                else if (plan.intent === 'navigate') {
                    response.text = 'Para concretar el alcance, revisa esta sección o selecciona un modelo y autoriza la interpretación de tu solicitud.';
                    navigate(plan.section);
                }
                else if (plan.intent === 'report') {
                    response.text = 'Prepararé un informe local con los datos disponibles al corte. No enviará correos por sí mismo; las notificaciones configuradas pueden avisar su publicación.';
                    prepare({ title: 'Generar informe', description: project.name, section: 'reports', path: root + '/reports', method: 'POST', body: {}, kind: 'prepare' });
                }
                else if (plan.intent === 'sync') {
                    response.text = 'Actualización de fuentes y análisis de seguimiento; sin cambios en Trello/GitHub.';
                    prepare({ title: 'Actualizar y supervisar', description: project.name, section: 'operations', path: root + '/supervision/jobs', method: 'POST', body: { kind: 'full' }, kind: 'prepare' });
                }
                else if (plan.intent === 'report_schedule') {
                    const values = plan.value.split(',').map(Number);
                    if (values.length !== 3 || values.some(value => !Number.isInteger(value)) || values[0]! < 0 || values[0]! > 6 || values[1]! < 0 || values[1]! > 23 || values[2]! < 0 || values[2]! > 59)
                        throw new Error('INVALID_PLAN');
                    if(!requestedScheduleMatches(requestText,values)) {
                        response.text='¿Qué día de la semana y a qué hora exacta de Ecuador deseas generar el reporte? Por ejemplo: viernes a las 18:00.';
                        response.context={pendingRequest:requestText.slice(0,2000)};
                        return persist();
                    }
                    const schedule = await options.reports?.schedule(project.id);
                    if (!schedule)
                        throw new Error('UNAVAILABLE');
                    response.text = 'Configuración propuesta de reportes; America/Guayaquil. Se guardará una nueva versión.';
                    prepare({ title: 'Guardar programación de reportes', description: `Antes: ${schedule.enabled ? 'activa' : 'inactiva'}, día ${schedule.weekday} ${schedule.hour}:${String(schedule.minute).padStart(2, '0')}. Después: día ${values[0]} ${values[1]}:${String(values[2]).padStart(2, '0')}, activada.`, section: 'reports', path: root + '/reports/schedule', method: 'PUT', body: { expectedVersion: schedule.version, enabled: true, weekday: values[0], hour: values[1], minute: values[2] }, kind: 'configure' });
                }
                else if (plan.intent === 'decision' || plan.intent === 'execute') {
                    const proposal = proposalRows.find(row => row.id === plan.target);
                    if (!proposal || !options.proposals)
                        throw new Error('INVALID_TARGET');
                    const detail = await options.proposals.version(project.id, proposal.id, proposal.version);
                    if (!detail?.contentHash || !detail.content)
                        throw new Error('INVALID_TARGET');
                    response.text = 'Versión exacta de la propuesta. Revisa el contenido antes de decidir; una aprobación no ejecuta el cambio.';
                    const action = detail.content.actions[0];
                    const description = JSON.stringify(action) + '\nVersión: ' + proposal.version + ' · Huella: ' + detail.contentHash + '\nJustificación: ' + detail.content.justification + '\nImpacto: ' + detail.content.impact + '\nRiesgos: ' + detail.content.risks.join('; ') + '\nVerificación: ' + detail.content.verificationPlan + '\nDictámenes: ' + detail.messages.filter(message => message.stage !== 'executor').map(message => JSON.stringify(message.output)).join('\n');
                    navigate('proposals', 'Abrir todos los dictámenes');
                    if (plan.intent === 'decision' && detail.state === 'pending_human_approval')
                        for (const decision of ['approved', 'rejected', 'changes_requested'])
                            prepare({ title: decision === 'approved' ? 'Aprobar esta versión' : decision === 'rejected' ? 'Rechazar esta versión' : 'Solicitar ajustes', description, section: 'proposals', path: root + `/proposals/${proposal.id}/versions/${proposal.version}/decisions`, method: 'POST', body: { contentHash: detail.contentHash, decision }, requiresReason: true, kind: 'approve' });
                    else if (plan.intent === 'execute' && detail.state === 'authorized')
                        prepare({ title: 'Ejecutar cambio aprobado en Trello', description, section: 'proposals', path: root + `/proposals/${proposal.id}/versions/${proposal.version}/execute`, method: 'POST', body: { contentHash: detail.contentHash, confirmed: true }, kind: 'execute' });
                    else
                        response.text += ' El estado actual no admite esa acción.';
                }
                else if (plan.intent === 'code_decision' || plan.intent === 'code_execute') {
                    const item = codeOverview?.proposals.find(row => row.id === plan.target);
                    if (!item || !options.codeReview)
                        throw new Error('INVALID_TARGET');
                    const detail = await options.codeReview.version(project.id, item.id, item.version);
                    if (!detail.contentHash || !detail.candidate)
                        throw new Error('INVALID_TARGET');
                    response.text = 'Revisa el diff exacto y sus dictámenes. Aprobar no publica ni fusiona código.';
                    navigate('code', 'Abrir corrección completa');
                    const description = detail.candidate.patch + '\n' + (detail.candidate.documentation ?? detail.candidate.correction.justification) + '\nHuella: ' + detail.contentHash + '\nDictámenes: ' + JSON.stringify(detail.messages.filter(message => message.stage !== 'executor').map(message => message.output));
                    if (plan.intent === 'code_decision' && detail.state === 'pending_human_approval')
                        for (const decision of ['approved', 'rejected', 'changes_requested'])
                            prepare({ title: decision === 'approved' ? 'Aprobar corrección exacta' : decision === 'rejected' ? 'Rechazar corrección' : 'Solicitar ajustes de código', description, section: 'code', path: root + `/code-review/proposals/${item.id}/versions/${item.version}/decisions`, method: 'POST', body: { contentHash: detail.contentHash, decision }, requiresReason: true, kind: 'approve' });
                    else if (plan.intent === 'code_execute' && detail.state === 'authorized')
                        prepare({ title: 'Publicar rama y PR borrador aprobados', description, section: 'code', path: root + `/code-review/proposals/${item.id}/versions/${item.version}/publish`, method: 'POST', body: { contentHash: detail.contentHash, confirmed: true }, kind: 'execute' });
                    else
                        response.text += ' El estado actual no admite esa acción.';
                }
                else if (plan.intent === 'code_correction') {
                    if (!body.model)
                        throw new Error('MODEL_REQUIRED');
                    const analysis = codeOverview?.analyses.find(row => row.id === plan.target);
                    if (!analysis)
                        throw new Error('INVALID_TARGET');
                    response.text = 'Se preparará una corrección acotada para los hallazgos indicados; no modifica GitHub.';
                    prepare({ title: 'Preparar corrección de código', description: `Análisis ${analysis.id}. Hallazgos ${plan.value}. Objetivo: ${body.text}`, section: 'code', path: root + '/code-review/proposals', method: 'POST', body: { analysisId: analysis.id, findingIds: plan.value.split(',').map(id => id.trim()), goal: requestText, model: body.model, ...(body.reasoningEffort ? { reasoningEffort: body.reasoningEffort } : {}), purpose: 'live', consent: true }, requiresConsent: true, kind: 'prepare' });
                }
                else if (plan.intent === 'github_reversal') {
                    if (!body.model)
                        throw new Error('MODEL_REQUIRED');
                    response.text = 'Preparar retiro de PR abierto o propuesta de reversión de código fusionado. No ejecuta ni fusiona cambios.';
                    prepare({ title: 'Preparar recuperación de GitHub', description: `Publicación ${plan.target}. Motivo: ${body.text}`, section: 'code', path: root + '/code-review/publications/' + plan.target + '/recovery', method: 'POST', body: { reason: body.text, model: body.model, ...(body.reasoningEffort ? { reasoningEffort: body.reasoningEffort } : {}), consent: true }, requiresConsent: true, kind: 'prepare' });
                }
                else if (plan.intent === 'notifications') {
                    if (!options.notifications || !project.canManageProject)
                        throw new Error('FORBIDDEN');
                    const current = await options.notifications.overview(project.id), changes = JSON.parse(plan.value);
                    if (!changes || typeof changes !== 'object' || Array.isArray(changes) || Object.keys(changes).some(key => !['recipient', 'enabled', 'mode', 'digestTime', 'events', 'reminderHours', 'quietEnabled', 'quietStart', 'quietEnd', 'maxPerDay', 'audience'].includes(key)))
                        throw new Error('INVALID_PLAN');
                    response.text = 'Revisa la configuración propuesta de correo. No se enviará un mensaje de prueba; la activación permite avisos posteriores según tus reglas.';
                    prepare({ title: 'Guardar preferencias de notificaciones', description: 'Valores solicitados: ' + JSON.stringify(changes) + '\nVersión actual: ' + current.version, section: 'settings', path: root + '/notifications', method: 'PUT', body: { expectedVersion: current.version, settings: { ...current.settings, ...changes }, includeExisting: false }, kind: 'configure' });
                }
                else if (plan.intent === 'reversal') {
                    if (!run || !body.model)
                        throw new Error('NO_SOURCE');
                    response.text = 'Se preparará una nueva propuesta de reversión. No se ejecutará ni reutilizará la autorización original.';
                    prepare({ title: 'Preparar reversión Trello', description: `Ejecución original: ${plan.target}. Motivo: ${body.text}`, section: 'proposals', path: root + '/proposal-reversals', method: 'POST', body: { executionId: plan.target, sourceRunId: run.id, model: body.model, ...(body.reasoningEffort ? { reasoningEffort: body.reasoningEffort } : {}), goal: body.text }, requiresConsent: true, kind: 'prepare' });
                }
                else if (plan.intent === 'code_analysis') {
                    const catalog = await options.codeReview?.catalog(project.id, actor);
                    if (!catalog)
                        throw new Error('NO_SOURCE');
                    const paths = plan.target.split(',').map(path => path.trim());
                    response.text = 'Se analizarán únicamente los archivos seleccionados en el commit actual. La revisión no ejecuta scripts del repositorio.';
                    prepare({ title: 'Analizar código seleccionado', description: paths.join('\n'), section: 'code', path: root + '/code-review/analyses', method: 'POST', body: { paths, expectedHead: catalog.head, mode: 'files', withAi: true, consent: true, model: body.model, ...(body.reasoningEffort ? { reasoningEffort: body.reasoningEffort } : {}) }, requiresConsent: true, kind: 'prepare' });
                }
                else if (plan.intent === 'alert_ack') {
                    const alert = alertRows.find(row => row.id === plan.target);
                    if (!alert || !alert.hash)
                        throw new Error('INVALID_TARGET');
                    const note = plan.value.trim();
                    if (note.length < 3) {
                        response.text = '¿Qué nota deseas registrar al marcar esta alerta como atendida? Por ejemplo, la acción tomada o el motivo.';
                        response.context = { pendingRequest: requestText.slice(0, 2000) };
                        return persist();
                    }
                    response.text = 'Marcar la alerta como atendida registra tu nota en su historial. No cambia Trello ni demuestra que la causa esté resuelta.';
                    prepare({ title: 'Marcar alerta como atendida', description: `Alerta: ${display(alert.code)} · ${excerpt(itemName(alert.item_id))}\nNota: ${excerpt(note, 2000)}`, section: 'alerts', path: root + `/alerts/${alert.id}/acknowledge`, method: 'POST', body: { note: note.slice(0, 2000), expectedSourceHash: alert.hash }, kind: 'configure', idempotency: false });
                }
                else if (plan.intent === 'alert_suggestion') {
                    const alert = alertRows.find(row => row.id === plan.target);
                    if (!alert || !['overdue', 'due_soon'].includes(alert.code))
                        throw new Error('INVALID_TARGET');
                    if (!options.alertSuggestions) throw new Error('UNAVAILABLE');
                    const suggestion = await options.alertSuggestions.current(project.id, alert.id);
                    response.text = `Alternativas calculadas con la lectura que originó la alerta de ${excerpt(itemName(alert.item_id))}:\n` + suggestion.options.map(option => `- ${option.title}: ${option.detail}`).join('\n') +
                        '\nPreparar una propuesta no cambia Trello: el Ejecutor, el Revisor y el Aprobador la revisan y después decides y confirmas la ejecución por separado.';
                    if (!body.model) response.text += '\nSelecciona un modelo en el chat para preparar propuestas.';
                    else for (const option of suggestion.options.filter(option => option.change && option.id !== 'keep_plan'))
                        prepare({ title: 'Preparar propuesta: ' + option.title, description: option.detail, section: 'proposals', path: root + `/alerts/${alert.id}/suggestion/proposal`, method: 'POST',
                            body: { expectedSourceHash: suggestion.sourceCardHash, optionId: option.id, model: body.model, ...(body.reasoningEffort ? { reasoningEffort: body.reasoningEffort } : {}) } });
                    if (suggestion.options.some(option => option.missing)) response.text += '\nPara reprogramar con una fecha que elijas, usa «Sugerir solución» en Alertas.';
                    navigate('alerts', 'Abrir la alerta');
                }
                else if (plan.intent === 'acceptance') {
                    const item = items.find(row => row.id === plan.target && !row.archived && row.kind !== 'reference');
                    const parsed = /^(accepted|rejected)\s*;\s*(\S[^;]{1,199})$/.exec(plan.value.trim());
                    if (!item || !snapshot) throw new Error('INVALID_TARGET');
                    if (!parsed) {
                        response.text = `¿Quién aceptó o rechazó «${excerpt(item.name)}» y cuál fue la decisión? Indica el nombre tal como debe quedar registrado.`;
                        response.context = { target: item.id, pendingRequest: requestText.slice(0, 2000) };
                        return persist();
                    }
                    const decided = plan.date && Number.isFinite(Date.parse(plan.date)) ? new Date(plan.date) : new Date();
                    const decision = parsed[1] as 'accepted' | 'rejected', name = parsed[2]!.trim();
                    response.context = { target: item.id };
                    response.text = `Registrar la ${decision === 'accepted' ? 'aceptación' : 'decisión de rechazo'} queda en el historial versionado de la actividad. No cambia Trello; después puedes preparar la propuesta para quitar la etiqueta de aceptación pendiente.`;
                    prepare({ title: decision === 'accepted' ? 'Registrar aceptación del entregable' : 'Registrar rechazo del entregable', description: `Actividad: ${excerpt(item.name)}\nDecisión: ${decision === 'accepted' ? 'Aceptada' : 'Rechazada'}\nQuién decide: ${excerpt(name, 200)}\nFecha: ${localDate(decided.toISOString())}`, section: 'planning',
                        path: root + `/items/${item.id}/acceptances`, method: 'POST', idempotency: false,
                        body: { decision, acceptedByName: name, decidedAt: decided.toISOString(), expectedSourceHash: fingerprint({ itemId: item.id, data: item }) } });
                }
                else if (plan.intent === 'baseline') {
                    if (!snapshot)
                        throw new Error('NO_SOURCE');
                    const current = (await latestBaseline(db, project.id))?.version ?? 0;
                    const observed = localDate(snapshot.observed_at.toISOString());
                    response.text = `La línea base vigente es v${current}. Se confirmará v${current + 1} con la lectura de Trello del ${observed}; las diferencias se medirán desde esa referencia. Si cambiaste Trello después, actualiza las fuentes antes de confirmar.`;
                    prepare({ title: 'Confirmar nueva línea base', description: `Línea base actual: v${current}\nNueva: v${current + 1}\nLectura de Trello: ${observed} (${items.filter(item => !item.archived && item.kind !== 'reference').length} elementos)`, section: 'operations', path: root + '/baseline-versions', method: 'POST', body: { expectedVersion: current, snapshotId: snapshot.id }, kind: 'configure', idempotency: false });
                }
                else if (plan.intent === 'coverage') {
                    if (!options.coverage || !project.canManageProject)
                        throw new Error('FORBIDDEN');
                    const action = plan.value.trim() || 'status';
                    const titles: Record<string, string> = { inventory: 'Preparar inventario del repositorio', start: 'Iniciar revisión progresiva', pause: 'Pausar revisión progresiva', retry: 'Reintentar archivos fallidos' };
                    if (action !== 'status' && !titles[action])
                        throw Object.assign(new Error('Unsupported coverage action.'), { code: 'INVALID_PLAN', reason: 'coverage_action' });
                    const overview = await options.coverage.overview(project.id);
                    response.text = `Revisión progresiva del repositorio: ${overview.counts.reviewed} revisados, ${overview.counts.pending} pendientes, ${overview.counts.reviewing} en revisión, ${overview.counts.failed} fallidos y ${overview.counts.outdated} desactualizados.` + (action === 'status' ? '' : ' Usará la configuración guardada en Código; no modifica GitHub.');
                    navigate('code', 'Consultar cobertura del repositorio');
                    if (action !== 'status')
                        prepare({ title: titles[action]!, description: `Revisión del inventario: ${overview.revision}.`, section: 'code', path: root + '/code-review/coverage/' + (action === 'inventory' ? 'inventory' : 'control'), method: 'POST', body: action === 'inventory' ? { expectedRevision: overview.revision } : { expectedRevision: overview.revision, action }, kind: 'configure', idempotency: false });
                }
                else if (plan.intent === 'publication_reconcile') {
                    const publication = codeOverview?.publications.find(row => row.id === plan.target);
                    if (!publication)
                        throw new Error('INVALID_TARGET');
                    response.text = 'Consultaré GitHub y actualizaré el estado registrado de esta publicación. No publica, cierra ni fusiona nada.';
                    prepare({ title: 'Conciliar publicación con GitHub', description: `Publicación ${publication.id} · estado registrado: ${display(publication.status)}`, section: 'code', path: root + `/code-review/publications/${publication.id}/reconcile`, method: 'POST', body: {}, kind: 'configure', idempotency: false });
                }
                else if (plan.intent === 'explain') {
                    if (!body.model || !options.assistantProvider) {
                        response.text = 'Para redactar una explicación con los datos del proyecto, activa un modelo en las preferencias del asistente. Mientras tanto puedes consultar actividades, alertas o reportes.';
                        navigate(plan.section);
                        return persist();
                    }
                    const facts = (item: typeof items[number]) => {
                        const checks = item.planning?.checklists.flatMap(list => list.items) ?? [];
                        return { id: item.id, name: excerpt(item.name, 140), kind: item.kind, state: item.state, start: item.start, due: item.due, dueComplete: item.dueComplete,
                            members: item.memberIds.map(id => excerpt(snapshot?.data.members.find(member => member.id === id)?.displayName ?? 'No resuelto', 80)),
                            labels: item.labelNames.map(label => excerpt(label, 60)), checklist: `${checks.filter(check => check.completedDeclared).length}/${checks.length}`, qualityIssues: item.qualityIssues.slice(0, 5) };
                    };
                    // Cards with active alerts go first so a tight budget keeps the most relevant evidence.
                    const alerted = new Set(alertRows.map(row => row.item_id));
                    const ordered = [...(focus ? [focus] : []), ...items.filter(item => item.id !== focus?.id && !item.archived && item.kind !== 'reference').sort((a, b) => Number(alerted.has(b.id)) - Number(alerted.has(a.id)))];
                    const explained = await options.assistantProvider.generate(binding, actor, body.model, body.reasoningEffort ?? null, explainInstructions, boundedContext({ request: excerpt(requestText, 2000), project: excerpt(project.name), now: new Date().toISOString(), timeZone: 'America/Guayaquil', conversation: history, sourceObservedAt: snapshot?.observed_at.toISOString() ?? null }, {
                        cards: ordered.map(facts),
                        alerts: alertRows.map(row => ({ id: row.id, code: row.code, status: row.status, cardId: row.item_id, card: excerpt(itemName(row.item_id), 120), since: row.first_seen.toISOString() })),
                        reports: recent.map(row => ({ id: row.id, cutoff: row.cutoff.toISOString(), status: row.status })),
                        proposals: proposalRows.map(row => ({ id: row.id, state: row.state, name: excerpt(row.name, 120) })),
                    }, 24000), { schema: explainSchema, strictSchema: true });
                    const explanation = parseExplanation(explained.output);
                    response.usage = explained.usage;
                    response.text = excerpt(explanation.answer, 1800) + '\n\nRedactado por el modelo con la lectura guardada del proyecto; es una interpretación, no un hecho verificado. Revisa las fuentes antes de decidir.';
                    response.evidence = explanation.sourceIds.flatMap((id): Evidence[] => {
                        const item = items.find(row => row.id === id), alert = alertRows.find(row => row.id === id), report = recent.find(row => row.id === id);
                        if (item && snapshot) return [{ id: item.id, label: excerpt(item.name), section: 'planning', observedAt: snapshot.observed_at.toISOString(), detail: describeActivity(item, snapshot.data) }];
                        if (alert) return [{ id: alert.id, label: 'Alerta: ' + display(alert.code), section: 'alerts', observedAt: alert.first_seen.toISOString(), detail: excerpt(itemName(alert.item_id)) }];
                        if (report) return [{ id: report.id, label: 'Informe ' + localDate(report.cutoff.toISOString()), section: 'reports', observedAt: report.cutoff.toISOString(), detail: display(report.status) }];
                        return [];
                    }).slice(0, 8);
                    if (focus) response.context = { target: focus.id };
                    navigate(plan.section);
                }
                else {
                    const item = snapshot?.data.items.find(item => item.id === plan.target && !item.archived && item.kind !== 'reference');
                    if (!item || !body.model)
                        throw new Error('INVALID_TARGET');
                    let requestedChange: Record<string, unknown> | undefined;
                    let requestedDue: string | undefined;
                    if (plan.intent === 'dates') {
                        if (!requestedDatesMatch(requestText,plan.date,plan.start)) {
                            response.context={target:item.id,pendingRequest:requestText.slice(0,2000)};
                            response.text = 'Indica el vencimiento con fecha explícita y hora de Ecuador; incluye inicio solo si también deseas cambiarlo. No prepararé una fecha relativa ambigua.';
                            return persist();
                        }
                        if (plan.start)
                            requestedChange = { family: 'dates', start: plan.start, due: plan.date };
                        else
                            requestedDue = plan.date;
                    }
                    else if (plan.intent === 'members')
                        requestedChange = { family: 'members', memberIds: plan.value.split(',').map(id => id.trim()) };
                    else
                        requestedChange = { family: plan.intent, label: plan.value };
                    if(!run) throw Object.assign(new Error('No supervision source.'),{code:'NO_SOURCE'});
                    response.text = 'Propuesta por preparar: pasará por Ejecutor, Revisor y Aprobador. Después podrás decidir y confirmar su ejecución por separado.';
                    prepare({ title: 'Preparar propuesta para ' + item.name, description: `Antes: inicio ${item.start ?? 'sin fecha'}, vencimiento ${item.due ?? 'sin fecha'}, etiquetas ${item.labelNames.join(', ')}, miembros ${item.memberIds.join(', ')}.\nSolicitado: ${JSON.stringify(requestedChange ?? { vencimiento: requestedDue })}`, section: 'proposals', path: root + '/proposals', method: 'POST', body: { sourceRunId: run.id, cardId: item.id, ...(requestedChange ? { requestedChange } : { requestedDue }), goal: requestText, model: body.model, ...(body.reasoningEffort ? { reasoningEffort: body.reasoningEffort } : {}), purpose: 'live' }, requiresConsent: true, kind: 'prepare' });
                }
                if (!response.evidence?.length && ['summary','alerts','reports','proposals','jobs'].includes(plan.intent)) {
                    response.evidence=plan.intent==='reports' ? recent.map(row=>({id:row.id,label:'Informe '+localDate(row.cutoff.toISOString()),section:'reports',observedAt:row.cutoff.toISOString(),detail:display(row.status)})) : [{id:project.id,label:'Registros guardados del proyecto',section:plan.section,observedAt:response.observedAt,detail:'Fecha de consulta local. Las observaciones originales y sus límites se muestran en la pantalla relacionada.'}];
                }
                return persist();
            })();
            pending.set(key, { input, task });
            try {
                return await task;
            }
            finally {
                pending.delete(key);
            }
        }
        catch (error) {
            const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : error instanceof Error && /^[A-Z_]+$/.test(error.message) ? error.message : 'ASSISTANT_UNAVAILABLE';
            const reason = error && typeof error === 'object' && 'reason' in error && /^[a-z_]{1,40}$/.test(String(error.reason)) ? String(error.reason) : undefined;
            app.log.warn({requestId:request.id,code:/^[A-Z0-9_]{1,40}$/.test(code)?code:'ASSISTANT_UNAVAILABLE',...(reason?{reason}:{})},'Assistant request did not complete.');
            const messages: Record<string, string> = { '42P01':'Falta actualizar la base local. Detén el servicio, ejecuta npm run db:migrate y vuelve a iniciarlo.', CONSENT_REQUIRED:'Selecciona un modelo y autoriza el envío en las preferencias del asistente.', INVALID_TARGET:'No encontré ese recurso en este proyecto o conversación. Indica el nombre o identificador actual.', INVALID_PLAN:'La interpretación no tiene un alcance seguro. Describe una sola acción o una secuencia de actualizar fuentes, confirmar línea base, consultar alertas y generar informe.', FORBIDDEN:'Esta acción requiere al gestor del proyecto.', MODEL_REQUIRED:'Selecciona un modelo para preparar esta acción.', NO_SOURCE:'Falta una supervisión guardada. Actualiza las fuentes y vuelve a revisar.', CONFLICT:'La solicitud entra en conflicto con el estado actual. Consulta su historial antes de reintentar.', USAGE_LIMIT: 'El proveedor alcanzó su límite de uso. Espera o revisa tu plan; no se cambió de proveedor.', CONNECTION_REQUIRED: 'Conecta el proveedor en Configuración y vuelve a enviar la solicitud.', AUTHORIZATION_EXPIRED: 'La autorización del proveedor venció; vuelve a conectarlo.', MODEL_NOT_AVAILABLE: 'El modelo seleccionado no está disponible. Selecciona otro explícitamente.', INPUT_TOO_LARGE: 'El contexto supera el límite del modelo. Reduce el alcance o utiliza las pantallas del proyecto.', SENSITIVE_CONTEXT: 'Retira las posibles credenciales de tu mensaje.' };
            return reply.code(code === '42P01' ? 503 : code === 'USAGE_LIMIT' ? 429 : 409).send({ code: messages[code] ? code : 'ASSISTANT_UNAVAILABLE', message: (messages[code] ?? 'No se pudo concretar la solicitud. Comprueba el recurso, el modelo y tu conexión.') + ' No se ejecutó ninguna acción; puedes utilizar la pantalla correspondiente.' });
        }
    });
}
