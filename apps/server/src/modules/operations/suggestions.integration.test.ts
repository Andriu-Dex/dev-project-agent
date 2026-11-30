import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../app.js';
import { hashPassword } from '../auth/password.js';
import { boardFixture, boardId, listId } from '../../integrations/trello/fixtures.js';
import { normalizeBoard } from '../../integrations/trello/normalize.js';
import type { AgentProvider } from '../../providers/agents.js';
import type { TrelloDatabase } from '../../integrations/trello/service.js';
import type { ProposalService } from '../proposals/service.js';
import { AlertSuggestions } from './suggestions.js';

describe.skipIf(process.env.RUN_AUTH_DB_TESTS !== 'true')('Alert suggestions', () => {
  let pool: pg.Pool, client: pg.PoolClient, app: ReturnType<typeof buildApp>, projectId: string, alertId: string, hash: string, manager: Record<string, string>, viewer: Record<string, string>;
  const password = 'Synthetic-suggestion-pass-2026', login = 'suggestion-' + randomUUID(), origin = 'http://127.0.0.1:5174';
  let remoteAddress = '127.0.2.1', addressIndex = 1, modelCalls = 0, proposalCalls = 0, modelOutput: unknown = null, capturedOptions: unknown = null, lastPrepare: Record<string, unknown> | null = null;
  beforeEach(() => { remoteAddress = '127.0.2.' + (++addressIndex); });
  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    client = await pool.connect();
    await client.query('BEGIN');
    const database = { query: (sql: string, values?: unknown[]) => client.query(sql, values) } as unknown as TrelloDatabase;
    projectId = (await client.query("INSERT INTO projects(name) VALUES('Suggestion fixture') RETURNING id")).rows[0].id;
    for (const role of ['manager', 'viewer']) {
      const actor = (await client.query('INSERT INTO users(login,display_name,password_hash) VALUES($1,$2,$3) RETURNING id', [login + '-' + role, role, await hashPassword(password)])).rows[0];
      await client.query('INSERT INTO project_memberships(project_id,user_id,role) VALUES($1,$2,$3)', [projectId, actor.id, role]);
    }
    await client.query('INSERT INTO tracking_policy_versions(project_id,version,due_soon_hours,stale_after_minutes,confirmed) VALUES($1,1,72,60,true)', [projectId]);
    const data = normalizeBoard(boardFixture(), boardId, [listId]);
    await client.query('INSERT INTO trello_connections(project_id,board_id,operational_list_ids) VALUES($1,$2,$3)', [projectId, boardId, JSON.stringify([listId])]);
    const snapshotId = (await client.query("INSERT INTO trello_snapshots(project_id,source,observed_at,imported_at,data,changes) VALUES($1,'api',clock_timestamp(),clock_timestamp(),$2,'[]') RETURNING id", [projectId, JSON.stringify(data)])).rows[0].id;
    hash = 'a'.repeat(64);
    const payload = { finding: { itemName: data.items[0]!.name, message: 'La fecha de vencimiento ya pasó.' }, assessment: { cause: { status: 'hypothesis', text: 'Sin causa confirmada.' }, impactedItems: [] }, snapshotId, sourceCardHash: hash, policyVersion: 1 };
    alertId = (await client.query("INSERT INTO project_alerts(project_id,item_id,code,first_seen,last_seen,payload) VALUES($1,$2,'overdue',clock_timestamp(),clock_timestamp(),$3) RETURNING id", [projectId, data.items[0]!.id, JSON.stringify(payload)])).rows[0].id;
    const provider = { ensureConnection: async () => { }, generate: async (...args: unknown[]) => { modelCalls++; capturedOptions = args[6]; return { model: 'synthetic', durationMs: 1, usage: null, output: modelOutput }; } } as unknown as AgentProvider;
    const proposals = { prepare: async (_binding: unknown, _actor: unknown, request: Record<string, unknown>) => { proposalCalls++; lastPrepare = request; return { id: randomUUID() }; } } as unknown as ProposalService;
    app = buildApp({ checkDatabase: async () => { }, auth: { database, sessionSecret: randomBytes(48).toString('hex'), allowedOrigins: [origin], secureCookies: false, alertSuggestions: new AlertSuggestions(database, provider, proposals) } });
    const cookie = (response: any) => String((Array.isArray(response.headers['set-cookie']) ? response.headers['set-cookie'] : [response.headers['set-cookie']]).at(-1)).split(';')[0]!;
    async function session(role: string) {
      const anonymous = await app.inject({ remoteAddress, method: 'GET', url: '/api/v1/session' });
      const response = await app.inject({ remoteAddress, method: 'POST', url: '/api/v1/session/login', headers: { origin, cookie: cookie(anonymous), 'x-csrf-token': anonymous.json().csrfToken }, payload: { login: login + '-' + role, password } });
      expect(response.statusCode).toBe(200);
      return { origin, cookie: cookie(response), 'x-csrf-token': response.json().csrfToken };
    }
    manager = await session('manager');
    viewer = await session('viewer');
  });
  afterAll(async () => { await app?.close(); await client?.query('ROLLBACK'); client?.release(); await pool?.end(); });
  const path = () => `/api/v1/projects/${projectId}/alerts/${alertId}/suggestion`;

  it('computes options without the model and keeps the plan as an option that changes nothing', async () => {
    const response = await app.inject({ remoteAddress, method: 'GET', url: path(), headers: viewer });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ sourceCardHash: hash, explanation: null });
    expect(response.json().options.at(-1)).toMatchObject({ id: 'keep_plan' });
    expect(response.json().options.at(-1).change).toBeUndefined();
    expect(modelCalls).toBe(0);
  });
  it('restricts the model and proposals to the manager and rejects a stale alert', async () => {
    const body = { expectedSourceHash: hash, model: 'synthetic', consent: true };
    expect((await app.inject({ remoteAddress, method: 'POST', url: path(), headers: viewer, payload: body })).statusCode).toBe(403);
    expect((await app.inject({ remoteAddress, method: 'POST', url: path(), headers: manager, payload: { ...body, expectedSourceHash: 'b'.repeat(64) } })).json().code).toBe('CONFLICT');
    expect((await app.inject({ remoteAddress, method: 'POST', url: path(), headers: { origin, cookie: manager.cookie! }, payload: body })).statusCode).toBe(403);
    expect(modelCalls).toBe(0);
  });
  it('stores one strict explanation per card state and model and rejects recommendations outside the options', async () => {
    modelOutput = { summary: 'La actividad venció.', recommendedOption: 'invented', notes: [] };
    const body = { expectedSourceHash: hash, model: 'synthetic', consent: true };
    expect((await app.inject({ remoteAddress, method: 'POST', url: path(), headers: manager, payload: body })).json().code).toBe('INVALID_SUGGESTION');
    modelOutput = { summary: 'La actividad venció y puede afectar a sus sucesoras.', recommendedOption: 'keep_plan', notes: [{ optionId: 'keep_plan', note: 'Si la causa no está clara.' }] };
    const first = await app.inject({ remoteAddress, method: 'POST', url: path(), headers: manager, payload: body });
    expect(first.statusCode).toBe(200);
    expect(first.json().explanation.recommendedOption).toBe('keep_plan');
    expect(capturedOptions).toMatchObject({ strictSchema: true });
    const calls = modelCalls;
    expect((await app.inject({ remoteAddress, method: 'POST', url: path(), headers: manager, payload: body })).json().explanation).toEqual(first.json().explanation);
    expect(modelCalls).toBe(calls);
    expect((await app.inject({ remoteAddress, method: 'GET', url: path(), headers: manager })).json().explanation).toEqual(first.json().explanation);
  });
  it('requires the missing date before preparing and never prepares from the keep-plan option', async () => {
    const options = (await app.inject({ remoteAddress, method: 'GET', url: path(), headers: manager })).json().options;
    const base = { expectedSourceHash: hash, model: 'synthetic', requestKey: randomUUID() };
    expect((await app.inject({ remoteAddress, method: 'POST', url: path() + '/proposal', headers: manager, payload: { ...base, optionId: 'keep_plan' } })).statusCode).toBe(400);
    expect(options.find((option: any) => option.id === 'dates')?.missing).toBeTruthy();
    {
      expect((await app.inject({ remoteAddress, method: 'POST', url: path() + '/proposal', headers: manager, payload: { ...base, optionId: 'dates' } })).json().code).toBe('MISSING_VALUE');
      expect((await app.inject({ remoteAddress, method: 'POST', url: path() + '/proposal', headers: manager, payload: { ...base, optionId: 'dates', requestedDue: '2020-01-01T00:00:00.000Z' } })).json().code).toBe('MISSING_VALUE');
      // Without a supervision run there is no source to prepare against, so nothing reaches the agents.
      expect((await app.inject({ remoteAddress, method: 'POST', url: path() + '/proposal', headers: manager, payload: { ...base, optionId: 'dates', requestedDue: '2099-01-01T23:00:00.000Z' } })).json().code).toBe('NO_SOURCE');
    }
    expect(proposalCalls).toBe(0);
  });
  it('prepares a live proposal from a server-computed option and rejects a client-supplied date for that option', async () => {
    const snapshot = (await client.query<{ data: { members: { id: string; displayName: string; username: string }[]; items: { id: string }[] } }>('SELECT data FROM trello_snapshots WHERE project_id=$1', [projectId])).rows[0]!.data;
    snapshot.members.push({ id: 'e'.repeat(24), displayName: 'Second member', username: 'second' });
    await client.query('UPDATE trello_snapshots SET data=$2 WHERE project_id=$1', [projectId, JSON.stringify(snapshot)]);
    const managerUser = (await client.query<{ id: string; auth_version: number }>('SELECT id,auth_version FROM users WHERE login=$1', [login + '-manager'])).rows[0]!;
    const jobId = (await client.query("INSERT INTO supervision_jobs(project_id,requested_by,requested_auth_version,request_key,kind,status,finished_at) VALUES($1,$2,$3,$4,'full','succeeded',clock_timestamp()) RETURNING id", [projectId, managerUser.id, managerUser.auth_version, randomUUID()])).rows[0].id;
    const runId = (await client.query("INSERT INTO supervision_runs(project_id,job_id,status,policy_version,result) VALUES($1,$2,'complete',1,'{}') RETURNING id", [projectId, jobId])).rows[0].id;
    const options = (await app.inject({ remoteAddress, method: 'GET', url: path(), headers: manager })).json().options;
    const members = options.find((option: { id: string; change?: { requestedChange?: unknown } }) => option.id === 'members');
    expect(members?.change?.requestedChange).toMatchObject({ family: 'members' });
    const base = { expectedSourceHash: hash, optionId: 'members', model: 'synthetic', requestKey: randomUUID() };
    expect((await app.inject({ remoteAddress, method: 'POST', url: path() + '/proposal', headers: manager, payload: { ...base, requestedDue: '2099-01-01T23:00:00.000Z' } })).json().code).toBe('INVALID_REQUEST');
    expect(proposalCalls).toBe(0);
    const prepared = await app.inject({ remoteAddress, method: 'POST', url: path() + '/proposal', headers: manager, payload: { ...base, requestKey: randomUUID() } });
    expect(prepared.statusCode).toBe(202);
    expect(lastPrepare).toMatchObject({ cardId: snapshot.items[0]!.id, requestedChange: members.change.requestedChange, sourceRunId: runId, purpose: 'live' });
    expect(lastPrepare).not.toHaveProperty('requestedDue');
  });
  it('limits suggestions to due-date alerts', async () => {
    await client.query("UPDATE project_alerts SET code='blocked' WHERE id=$1", [alertId]);
    expect((await app.inject({ remoteAddress, method: 'GET', url: path(), headers: manager })).json().code).toBe('UNSUPPORTED_ALERT');
    await client.query("UPDATE project_alerts SET code='overdue' WHERE id=$1", [alertId]);
  });
});
