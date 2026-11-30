import {AssistantWorkflows} from './workflows.js';
import {ReportService} from '../reports/service.js';
import {boardFixture,boardId,listId} from '../../integrations/trello/fixtures.js';
import {normalizeBoard} from '../../integrations/trello/normalize.js';
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { describe, it, beforeAll, afterAll, beforeEach, expect } from 'vitest';
import { buildApp } from '../../app.js';
import { hashPassword } from '../auth/password.js';
import type { AgentProvider } from '../../providers/agents.js';
import type { TrelloDatabase } from '../../integrations/trello/service.js';
describe.skipIf(process.env.RUN_AUTH_DB_TESTS !== 'true')('Conversational permissions and idempotent history', () => {
    let pool: pg.Pool, client: pg.PoolClient, app: ReturnType<typeof buildApp>, projectId: string, headers: Record<string, string>, viewer: Record<string, string>;
    const password = 'Synthetic-assistant-pass-2026', login = 'assistant-' + randomUUID(), origin = 'http://127.0.0.1:5174';
    let addressIndex=1,remoteAddress='127.0.1.1';
    beforeEach(()=>{remoteAddress='127.0.1.'+(++addressIndex);});
    let modelCalls = 0, captured = '';
    let modelOutput:unknown={ intent: 'run_shell', command: 'delete', section: 'overview' };
    let capturedOptions:unknown=null;
    beforeAll(async () => {
        pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
        client = await pool.connect();
        await client.query('BEGIN');
        const database = { query: (sql: string, values?: unknown[]) => client.query(sql, values) } as unknown as TrelloDatabase;
        projectId = (await client.query("INSERT INTO projects(name) VALUES('Assistant fixture') RETURNING id")).rows[0].id;
        for (const role of ['manager', 'viewer']) {
            const actor = (await client.query('INSERT INTO users(login,display_name,password_hash) VALUES($1,$2,$3) RETURNING id', [login + '-' + role, role, await hashPassword(password)])).rows[0];
            await client.query('INSERT INTO project_memberships(project_id,user_id,role) VALUES($1,$2,$3)', [projectId, actor.id, role]);
        }
        const board=boardFixture();board.cards[0]!.name='3.7 Auditoría sintética';
        await client.query('INSERT INTO trello_connections(project_id,board_id,operational_list_ids) VALUES($1,$2,$3)',[projectId,boardId,JSON.stringify([listId])]);
        await client.query("INSERT INTO trello_snapshots(project_id,source,observed_at,imported_at,data,changes) VALUES($1,'api',clock_timestamp(),clock_timestamp(),$2,'[]')",[projectId,JSON.stringify(normalizeBoard(board,boardId,[listId]))]);
        const provider = { ensureConnection: async () => { }, connections: { credentials: () => ({ entry: {} }) }, generate: async (...args:unknown[]) => { modelCalls++;captured=String(args[5]);capturedOptions=args[6]; return { model: 'synthetic', durationMs: 1, usage: { input_tokens: 1 }, output: Array.isArray(modelOutput) ? modelOutput.shift() : modelOutput }; } } as unknown as AgentProvider;
        app = buildApp({ checkDatabase: async () => { }, auth: { database, sessionSecret: randomBytes(48).toString('hex'), allowedOrigins: [origin], secureCookies: false, assistantProvider: provider, assistantWorkflows:new AssistantWorkflows(database,new ReportService(database)) } });
        const cookie = (response: any) => String((Array.isArray(response.headers['set-cookie']) ? response.headers['set-cookie'] : [response.headers['set-cookie']]).at(-1)).split(';')[0]!;
        async function session(role: string) { const anonymous = await app.inject({remoteAddress, method: 'GET', url: '/api/v1/session' }); const response = await app.inject({remoteAddress, method: 'POST', url: '/api/v1/session/login', headers: { origin, cookie: cookie(anonymous), 'x-csrf-token': anonymous.json().csrfToken }, payload: { login: login + '-' + role, password } }); expect(response.statusCode).toBe(200); return { origin, cookie: cookie(response), 'x-csrf-token': response.json().csrfToken }; }
        headers = await session('manager');
        viewer = await session('viewer');
    });
    afterAll(async () => { await app?.close(); await client?.query('ROLLBACK'); client?.release(); await pool?.end(); });
    const path = () => `/api/v1/projects/${projectId}/assistant`;
    it('keeps a private conversation and returns the same protected response after retries', async () => { const payload = { text: '¿Qué necesita atención?', requestKey: randomUUID() }; const first = await app.inject({remoteAddress, method: 'POST', url: path(), headers, payload }); expect(first.statusCode).toBe(200); expect(first.json().text).toContain('Assistant fixture'); expect((await app.inject({remoteAddress, method: 'POST', url: path(), headers, payload })).json()).toEqual(first.json()); expect((await app.inject({remoteAddress, method: 'POST', url: path(), headers, payload: { ...payload, text: 'Otro contenido' } })).statusCode).toBe(409); expect((await app.inject({remoteAddress, method: 'GET', url: path(), headers: viewer })).json().messages).toHaveLength(0); });
    it('reads actual work status without manufacturing running jobs', async () => { const response = await app.inject({remoteAddress, method: 'GET', url: `/api/v1/projects/${projectId}/work-progress`, headers }); expect(response.statusCode).toBe(200); expect(response.json().jobs).toEqual([]); expect(response.json().checkedAt).toMatch(/Z$/); });
    it('requires a card confirmation and does not execute from free text', async () => { const response = await app.inject({remoteAddress, method: 'POST', url: path(), headers, payload: { text: 'Generar reporte', requestKey: randomUUID() } }); expect(response.json().cards[0]).toMatchObject({ kind: 'prepare', path: `/api/v1/projects/${projectId}/reports` }); expect((await client.query('SELECT count(*)::int AS count FROM report_jobs WHERE project_id=$1', [projectId])).rows[0].count).toBe(0); });
    it('does not grant a reader mutations or model access and rejects unlisted model tools', async () => { const reader = await app.inject({remoteAddress, method: 'POST', url: path(), headers: viewer, payload: { text: 'Generar reporte', requestKey: randomUUID() } }); expect(reader.json().cards).toHaveLength(0); const before = modelCalls; expect((await app.inject({remoteAddress, method: 'POST', url: path(), headers: viewer, payload: { text: 'Hazlo', model: 'synthetic', consent: true, requestKey: randomUUID() } })).statusCode).toBe(409); expect(modelCalls).toBe(before); expect((await app.inject({remoteAddress, method: 'POST', url: path(), headers, payload: { text: 'Hazlo', model: 'synthetic', consent: true, requestKey: randomUUID() } })).statusCode).toBe(409); expect(modelCalls).toBe(before + 1); });
    it('answers follow-up questions with saved evidence and an explicit new-topic boundary',async()=>{
        const first=await app.inject({remoteAddress,method:'POST',url:path(),headers,payload:{text:'Revisa actividad 3.7',requestKey:randomUUID(),newTopic:true}});
        expect(first.statusCode).toBe(200);expect(first.json().text).toContain('Auditoría sintética');expect(first.json().evidence[0].section).toBe('planning');
        const second=await app.inject({remoteAddress,method:'POST',url:path(),headers,payload:{text:'¿Quién es responsable?',replyTo:first.json().messageId,requestKey:randomUUID()}});
        expect(second.json().text).toContain('Test member');
        const other=await app.inject({remoteAddress,method:'POST',url:path(),headers,payload:{text:'Revisa actividad 99.999',replyTo:second.json().messageId,requestKey:randomUUID()}});
        expect(other.json().text).toContain('No encontré la actividad indicada');expect(other.json().context.target).toBeUndefined();
        const unknown=await app.inject({remoteAddress,method:'POST',url:path(),headers,payload:{text:'¿Quién es responsable?',newTopic:true,requestKey:randomUUID()}});
        expect(unknown.json().text).toContain('¿A qué actividad');
        expect(unknown.json().cards.every((card:any)=>!card.path)).toBe(true);
    });
    it('sends bounded two-sided memory to the selected model and rejects foreign reply ids',async()=>{
        modelOutput={intent:'activity',target:'d'.repeat(24),value:'',date:'',start:'',section:'planning'};
        const first=await app.inject({remoteAddress,method:'POST',url:path(),headers,payload:{text:'Consultar actividad 3.7',newTopic:true,requestKey:randomUUID()}});
        const response=await app.inject({remoteAddress,method:'POST',url:path(),headers,payload:{text:'¿Y su vencimiento?',replyTo:first.json().messageId,model:'synthetic',consent:true,requestKey:randomUUID()}});
        expect(response.statusCode).toBe(200);
        const context=JSON.parse(captured);expect(context.conversation.at(-1).assistant).toContain('Test member');expect(context.focus).toBe('d'.repeat(24));
        const calls=modelCalls;
        expect((await app.inject({remoteAddress,method:'POST',url:path(),headers:viewer,payload:{text:'Consultar',replyTo:first.json().messageId,requestKey:randomUUID()}})).statusCode).toBe(409);
        expect(modelCalls).toBe(calls);
        modelOutput={intent:'run_shell',command:'delete',section:'overview'};
    });
    it('asks for missing time instead of preparing an invented-date mutation',async()=>{
        modelOutput={intent:'dates',target:'d'.repeat(24),value:'',date:'2026-11-04T23:00:00Z',start:'',section:'planning'};
        const response=await app.inject({remoteAddress,method:'POST',url:path(),headers,payload:{text:'Mueve 3.7 al 2026-11-04',model:'synthetic',consent:true,requestKey:randomUUID()}});
        expect(response.statusCode).toBe(200);expect(response.json().context.pendingRequest).toContain('2026-11-04');
        expect(response.json().cards.every((card:any)=>!card.path)).toBe(true);
        modelOutput={intent:'run_shell',command:'delete',section:'overview'};
    });
    it('prepares a new baseline from the latest reading as a separate confirmation and enforces the strict plan schema',async()=>{
        modelOutput={intent:'baseline',target:'',value:'',date:'',start:'',section:'operations'};
        const response=await app.inject({remoteAddress,method:'POST',url:path(),headers,payload:{text:'Ya terminé el plan, confirma una nueva línea base',newTopic:true,model:'synthetic',consent:true,requestKey:randomUUID()}});
        expect(response.statusCode).toBe(200);expect(capturedOptions).toMatchObject({strictSchema:true});
        const snapshot=(await client.query('SELECT id FROM trello_snapshots WHERE project_id=$1 ORDER BY imported_at DESC LIMIT 1',[projectId])).rows[0].id;
        const card=response.json().cards.find((row:any)=>row.path?.endsWith('/baseline-versions'));
        expect(card.body).toEqual({expectedVersion:0,snapshotId:snapshot});expect(card.idempotency).toBe(false);
        expect((await client.query('SELECT count(*)::int AS count FROM baseline_versions WHERE project_id=$1',[projectId])).rows[0].count).toBe(0);
        modelOutput={intent:'run_shell',command:'delete',section:'overview'};
    });
    it('writes a grounded explanation that only cites supplied sources and never prepares actions',async()=>{
        modelOutput=[{intent:'explain',target:'',value:'',date:'',start:'',section:'planning'},{answer:'La actividad 3.7 está declarada por el equipo; no hay evidencia de aceptación.',sourceIds:['d'.repeat(24),'invented-id']}];
        const response=await app.inject({remoteAddress,method:'POST',url:path(),headers,payload:{text:'¿Por qué podría retrasarse la 3.7?',newTopic:true,model:'synthetic',consent:true,requestKey:randomUUID()}});
        expect(response.statusCode).toBe(200);
        expect(response.json().text).toContain('La actividad 3.7 está declarada');expect(response.json().text).toContain('no un hecho verificado');
        expect(response.json().evidence.map((row:any)=>row.id)).toEqual(['d'.repeat(24)]);
        expect(response.json().cards.every((card:any)=>!card.path)).toBe(true);
        expect(JSON.parse(captured).cards[0].members).toEqual(['Test member']);
        // A real model answered this question with the card sheet; the server still routes causes to an explanation.
        modelOutput=[{intent:'activity',target:'d'.repeat(24),value:'',date:'',start:'',section:'planning'},{answer:'Depende de actividades previas.',sourceIds:['d'.repeat(24)]}];
        const rerouted=await app.inject({remoteAddress,method:'POST',url:path(),headers,payload:{text:'¿Por qué podría retrasarse la 3.7?',newTopic:true,model:'synthetic',consent:true,requestKey:randomUUID()}});
        expect(rerouted.json().text).toContain('Depende de actividades previas.');expect(rerouted.json().text).toContain('no un hecho verificado');
        modelOutput=[{intent:'explain',target:'',value:'',date:'',start:'',section:'planning'},{answer:'Sin fuentes',extra:true}];
        expect((await app.inject({remoteAddress,method:'POST',url:path(),headers,payload:{text:'Resume la semana',model:'synthetic',consent:true,requestKey:randomUUID()}})).statusCode).toBe(409);
        modelOutput={intent:'alert_ack',target:randomUUID(),value:'Ya se habló con el equipo',date:'',start:'',section:'alerts'};
        expect((await app.inject({remoteAddress,method:'POST',url:path(),headers,payload:{text:'Marca la alerta como atendida',model:'synthetic',consent:true,requestKey:randomUUID()}})).json().code).toBe('INVALID_TARGET');
        modelOutput={intent:'acceptance',target:'d'.repeat(24),value:'accepted',date:'',start:'',section:'planning'};
        const missing=await app.inject({remoteAddress,method:'POST',url:path(),headers,payload:{text:'El cliente aceptó la 3.7',model:'synthetic',consent:true,requestKey:randomUUID()}});
        expect(missing.json().cards).toEqual([]);expect(missing.json().text).toContain('¿Quién aceptó');
        modelOutput={intent:'acceptance',target:'d'.repeat(24),value:'accepted;Cliente Sintético',date:'2026-11-20T17:00:00Z',start:'',section:'planning'};
        const accepted=(await app.inject({remoteAddress,method:'POST',url:path(),headers,payload:{text:'Cliente Sintético aceptó la 3.7 el 20 de noviembre',model:'synthetic',consent:true,requestKey:randomUUID()}})).json();
        expect(accepted.cards[0]).toMatchObject({path:`/api/v1/projects/${projectId}/items/${'d'.repeat(24)}/acceptances`,idempotency:false,body:{decision:'accepted',acceptedByName:'Cliente Sintético',decidedAt:'2026-11-20T17:00:00.000Z'}});
        expect(accepted.cards[0].body.expectedSourceHash).toMatch(/^[a-f0-9]{64}$/);
        modelOutput={intent:'alert_suggestion',target:randomUUID(),value:'',date:'',start:'',section:'alerts'};
        expect((await app.inject({remoteAddress,method:'POST',url:path(),headers,payload:{text:'¿Qué hago con esa alerta?',model:'synthetic',consent:true,requestKey:randomUUID()}})).json().code).toBe('INVALID_TARGET');
        modelOutput={intent:'run_shell',command:'delete',section:'overview'};
    });
    it('requires an owned saved plan and a separate CSRF-protected confirmation for a sequence',async()=>{
        const response=await app.inject({remoteAddress,method:'POST',url:path(),headers,payload:{text:'Actualiza fuentes, revisa alertas y genera informe',newTopic:true,requestKey:randomUUID()}});
        expect(response.statusCode).toBe(200);expect(response.json().workflow.steps).toEqual(['sync','summary','report']);
        expect((await client.query('SELECT count(*)::int AS count FROM assistant_workflows WHERE project_id=$1',[projectId])).rows[0].count).toBe(0);
        const payload={messageId:response.json().messageId,confirmed:true,requestKey:randomUUID()};
        expect((await app.inject({remoteAddress,method:'POST',url:path()+'/workflows',headers:viewer,payload})).statusCode).toBe(403);
        expect((await app.inject({remoteAddress,method:'POST',url:path()+'/workflows',headers:{origin,cookie:headers.cookie!},payload})).statusCode).toBe(403);
        expect((await app.inject({remoteAddress,method:'POST',url:path()+'/workflows',headers,payload:{...payload,confirmed:false}})).statusCode).toBe(400);
        const run=await app.inject({remoteAddress,method:'POST',url:path()+'/workflows',headers,payload});expect(run.statusCode).toBe(202);
        expect((await app.inject({remoteAddress,method:'POST',url:path()+'/workflows',headers,payload})).json().id).toBe(run.json().id);
        expect((await app.inject({remoteAddress,method:'GET',url:path()+'/workflows',headers:viewer})).json().workflows).toEqual([]);
        expect((await app.inject({remoteAddress,method:'POST',url:path()+'/workflows/cancel',headers:viewer,payload:{id:run.json().id}})).statusCode).toBe(403);
        expect((await app.inject({remoteAddress,method:'POST',url:path()+'/workflows/cancel',headers,payload:{id:run.json().id}})).json().status).toBe('cancelled');
        expect((await client.query('SELECT count(*)::int AS count FROM supervision_jobs WHERE project_id=$1',[projectId])).rows[0].count).toBe(0);
    });
    it('rejects expired sessions, cross-project resources and missing CSRF', async () => { expect((await app.inject({remoteAddress, method: 'GET', url: path() })).statusCode).toBe(401); expect((await app.inject({remoteAddress, method: 'GET', url: `/api/v1/projects/${randomUUID()}/assistant`, headers })).statusCode).toBe(404); expect((await app.inject({remoteAddress, method: 'POST', url: path(), headers: { origin, cookie: headers.cookie! }, payload: { text: 'Hola', requestKey: randomUUID() } })).statusCode).toBe(403); });
});
