import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../app.js';
import { hashPassword } from '../auth/password.js';
import { boardFixture, boardId, listId } from '../../integrations/trello/fixtures.js';
import { normalizeBoard } from '../../integrations/trello/normalize.js';
import type { TrelloDatabase } from '../../integrations/trello/service.js';
import type { ProposalService } from '../proposals/service.js';
import { AlertSuggestions } from '../operations/suggestions.js';

describe.skipIf(process.env.RUN_AUTH_DB_TESTS !== 'true')('Deliverable acceptance and member links', () => {
  let pool: pg.Pool, client: pg.PoolClient, app: ReturnType<typeof buildApp>, projectId: string, itemId: string, manager: Record<string, string>, viewer: Record<string, string>, viewerId: string;
  const password = 'Synthetic-acceptance-pass-2026', login = 'acceptance-' + randomUUID(), origin = 'http://127.0.0.1:5174', memberId = 'f'.repeat(24);
  let remoteAddress = '127.0.3.1', addressIndex = 1, snapshotId = '', prepared: Record<string, unknown> | null = null;
  beforeEach(() => { remoteAddress = '127.0.3.' + (++addressIndex); });
  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    client = await pool.connect();
    await client.query('BEGIN');
    const query = async (sql: string, values?: unknown[]) => {
      if (sql.startsWith('BEGIN')) return client.query('SAVEPOINT acceptance_test'); if (sql === 'COMMIT') return client.query('RELEASE SAVEPOINT acceptance_test'); if (sql === 'ROLLBACK') return client.query('ROLLBACK TO SAVEPOINT acceptance_test'); return client.query(sql, values);
    };
    const database = { query, connect: async () => ({ query, release: () => { } }) } as unknown as TrelloDatabase;
    projectId = (await client.query("INSERT INTO projects(name) VALUES('Acceptance fixture') RETURNING id")).rows[0].id;
    for (const role of ['manager', 'viewer']) {
      const actor = (await client.query('INSERT INTO users(login,display_name,password_hash) VALUES($1,$2,$3) RETURNING id', [login + '-' + role, role, await hashPassword(password)])).rows[0];
      await client.query('INSERT INTO project_memberships(project_id,user_id,role) VALUES($1,$2,$3)', [projectId, actor.id, role]);
      if (role === 'viewer') viewerId = actor.id;
    }
    await client.query('INSERT INTO tracking_policy_versions(project_id,version,due_soon_hours,stale_after_minutes,confirmed) VALUES($1,1,72,60,true)', [projectId]);
    const data = normalizeBoard(boardFixture(), boardId, [listId]);
    data.items[0]!.labelNames.push('ACEPTACIÓN PENDIENTE');
    itemId = data.items[0]!.id;
    await client.query('INSERT INTO trello_connections(project_id,board_id,operational_list_ids) VALUES($1,$2,$3)', [projectId, boardId, JSON.stringify([listId])]);
    snapshotId = (await client.query("INSERT INTO trello_snapshots(project_id,source,observed_at,imported_at,data,changes) VALUES($1,'api',clock_timestamp(),clock_timestamp(),$2,'[]') RETURNING id", [projectId, JSON.stringify(data)])).rows[0].id;
    const proposals = { prepare: async (_binding: unknown, _actor: unknown, request: Record<string, unknown>) => { prepared = request; return { id: randomUUID() }; } } as unknown as ProposalService;
    app = buildApp({ checkDatabase: async () => { }, auth: { database, sessionSecret: randomBytes(48).toString('hex'), allowedOrigins: [origin], secureCookies: false, trello: { database, credentials: null }, alertSuggestions: new AlertSuggestions(database, undefined, proposals) } });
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
  const root = () => `/api/v1/projects/${projectId}`;

  it('restricts acceptance to the manager, versions each decision and rejects a stale card', async () => {
    const read = await app.inject({ remoteAddress, method: 'GET', url: root() + '/acceptances', headers: viewer });
    expect(read.statusCode).toBe(200);
    const hash = read.json().hashes[itemId];
    const body = { decision: 'accepted', acceptedByName: 'Cliente sintético', decidedAt: '2026-11-20T17:00:00.000Z', expectedSourceHash: hash };
    const url = `${root()}/items/${itemId}/acceptances`;
    expect((await app.inject({ remoteAddress, method: 'POST', url, headers: viewer, payload: body })).statusCode).toBe(403);
    expect((await app.inject({ remoteAddress, method: 'POST', url, headers: manager, payload: { ...body, expectedSourceHash: 'b'.repeat(64) } })).json().code).toBe('CONFLICT');
    expect((await app.inject({ remoteAddress, method: 'POST', url, headers: manager, payload: { ...body, evidenceUrl: 'javascript:alert(1)' } })).statusCode).toBe(400);
    expect((await app.inject({ remoteAddress, method: 'POST', url, headers: manager, payload: { ...body, decidedAt: new Date(Date.now() + 86_400_000).toISOString() } })).statusCode).toBe(400);
    expect((await app.inject({ remoteAddress, method: 'POST', url, headers: manager, payload: { ...body, decision: 'rejected' } })).statusCode).toBe(200);
    const second = await app.inject({ remoteAddress, method: 'POST', url, headers: manager, payload: { ...body, evidenceUrl: 'https://example.com/acta' } });
    expect(second.json().acceptances).toEqual([expect.objectContaining({ itemId, version: 2, decision: 'accepted', evidenceUrl: 'https://example.com/acta' })]);
    expect((await client.query('SELECT count(*)::int AS count FROM deliverable_acceptances WHERE project_id=$1', [projectId])).rows[0].count).toBe(2);
  });
  it('lets only the manager link a user to a Trello member and exposes the link to that user only', async () => {
    const url = `${root()}/members/${viewerId}/trello-member`;
    expect((await app.inject({ remoteAddress, method: 'PUT', url, headers: viewer, payload: { trelloMemberId: memberId } })).statusCode).toBe(403);
    expect((await app.inject({ remoteAddress, method: 'PUT', url, headers: manager, payload: { trelloMemberId: 'not-an-id' } })).statusCode).toBe(400);
    expect((await app.inject({ remoteAddress, method: 'PUT', url, headers: manager, payload: { trelloMemberId: memberId } })).statusCode).toBe(200);
    expect((await app.inject({ remoteAddress, method: 'GET', url: '/api/v1/projects/current', headers: viewer })).json().trelloMemberId).toBe(memberId);
    expect((await app.inject({ remoteAddress, method: 'GET', url: '/api/v1/projects/current', headers: manager })).json().trelloMemberId).toBeNull();
  });
  it('prepares the label removal only after an acceptance of the current card from a supervision run', async () => {
    const hash = (await app.inject({ remoteAddress, method: 'GET', url: root() + '/acceptances', headers: manager })).json().hashes[itemId];
    const url = `${root()}/items/${itemId}/acceptance-proposal`, body = { expectedSourceHash: hash, model: 'synthetic', requestKey: randomUUID() };
    expect((await app.inject({ remoteAddress, method: 'POST', url, headers: viewer, payload: body })).statusCode).toBe(403);
    expect((await app.inject({ remoteAddress, method: 'POST', url, headers: manager, payload: body })).json().code).toBe('NO_SOURCE');
    const managerUser = (await client.query('SELECT id,auth_version FROM users WHERE login=$1', [login + '-manager'])).rows[0];
    const jobId = (await client.query("INSERT INTO supervision_jobs(project_id,requested_by,requested_auth_version,request_key,kind,status,finished_at) VALUES($1,$2,$3,$4,'full','succeeded',clock_timestamp()) RETURNING id", [projectId, managerUser.id, managerUser.auth_version, randomUUID()])).rows[0].id;
    const runId = (await client.query("INSERT INTO supervision_runs(project_id,job_id,status,policy_version,trello_snapshot_id,result) VALUES($1,$2,'complete',1,$3,'{}') RETURNING id", [projectId, jobId, snapshotId])).rows[0].id;
    expect((await app.inject({ remoteAddress, method: 'POST', url, headers: manager, payload: { ...body, expectedSourceHash: 'b'.repeat(64) } })).json().code).toBe('SOURCE_CHANGED');
    expect((await app.inject({ remoteAddress, method: 'POST', url, headers: manager, payload: body })).statusCode).toBe(202);
    expect(prepared).toMatchObject({ cardId: itemId, sourceRunId: runId, purpose: 'live', requestedChange: { family: 'acceptance', label: 'ACEPTACIÓN PENDIENTE' } });
  });
});
