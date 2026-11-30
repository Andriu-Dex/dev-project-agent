import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../app.js';
import { hashPassword } from '../auth/password.js';
import type { TrelloDatabase } from '../../integrations/trello/service.js';

describe.skipIf(process.env.RUN_AUTH_DB_TESTS !== 'true')('Project management', () => {
  let pool: pg.Pool, client: pg.PoolClient, app: ReturnType<typeof buildApp>, manager: Record<string, string>, viewer: Record<string, string>;
  const password = 'Synthetic-project-pass-2026', login = 'projects-' + randomUUID(), origin = 'http://127.0.0.1:5174';
  const boardId = 'a'.repeat(24), listId = 'b'.repeat(24);
  let remoteAddress = '127.0.4.1', addressIndex = 1, githubStatus = 200;
  beforeEach(() => { remoteAddress = '127.0.4.' + (++addressIndex); });
  const fetcher: typeof fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname === '/1/members/me/boards') return Response.json([{ id: boardId, name: 'Board', shortLink: 'Ab12Cd34' }, { id: 'bad', name: 'Invalid' }]);
    if (url.pathname === '/user/repos') return Response.json([{ owner: { login: 'Andriu-Dex' }, name: 'visionpass', default_branch: 'main', private: true }]);
    if (url.pathname === '/repos/Andriu-Dex/visionpass/branches') return Response.json([{ name: 'main' }, { name: 'develop' }]);
    if (url.hostname === 'api.trello.com') return url.pathname.endsWith('/Ab12Cd34') ? Response.json({ id: boardId, name: 'Board', lists: [{ id: listId, name: 'Backlog' }] }) : new Response('', { status: 404 });
    return new Response('{}', { status: githubStatus });
  };
  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    client = await pool.connect();
    await client.query('BEGIN');
    const query = async (sql: string, values?: unknown[]) => {
      if (sql.startsWith('BEGIN')) return client.query('SAVEPOINT project_test'); if (sql === 'COMMIT') return client.query('RELEASE SAVEPOINT project_test'); if (sql === 'ROLLBACK') return client.query('ROLLBACK TO SAVEPOINT project_test'); return client.query(sql, values);
    };
    const database = { query, connect: async () => ({ query, release: () => { } }) } as unknown as TrelloDatabase;
    const projectId = (await client.query("INSERT INTO projects(name) VALUES('Existing project') RETURNING id")).rows[0].id;
    for (const role of ['manager', 'viewer']) {
      const actor = (await client.query('INSERT INTO users(login,display_name,password_hash) VALUES($1,$2,$3) RETURNING id', [login + '-' + role, role, await hashPassword(password)])).rows[0];
      await client.query('INSERT INTO project_memberships(project_id,user_id,role) VALUES($1,$2,$3)', [projectId, actor.id, role]);
    }
    const credentials = { key: 'k'.repeat(32), token: 't'.repeat(64) };
    app = buildApp({ checkDatabase: async () => { }, auth: { database, sessionSecret: randomBytes(48).toString('hex'), allowedOrigins: [origin], secureCookies: false, trello: { database, credentials, fetcher }, supervision: { database, trelloCredentials: credentials, githubToken: 'g'.repeat(40), fetcher } } });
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
  const body = { name: 'VisionPass', trelloBoard: 'https://trello.com/b/Ab12Cd34/visionpass', github: { owner: 'example', repository: 'visionpass', branch: 'develop' } };

  it('lets only an existing manager create a project after checking Trello and GitHub access', async () => {
    expect((await app.inject({ remoteAddress, method: 'POST', url: '/api/v1/projects', headers: viewer, payload: body })).statusCode).toBe(403);
    expect((await app.inject({ remoteAddress, method: 'POST', url: '/api/v1/projects', headers: manager, payload: { ...body, trelloBoard: 'Zz99Zz99' } })).json().code).toBe('BOARD_NOT_ACCESSIBLE');
    githubStatus = 404;
    expect((await app.inject({ remoteAddress, method: 'POST', url: '/api/v1/projects', headers: manager, payload: body })).json().code).toBe('REPOSITORY_NOT_ACCESSIBLE');
    githubStatus = 200;
    const created = await app.inject({ remoteAddress, method: 'POST', url: '/api/v1/projects', headers: manager, payload: body });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ name: 'VisionPass', role: 'manager', canManageProject: true });
    const id = created.json().id;
    expect((await client.query('SELECT board_id,operational_list_ids FROM trello_connections WHERE project_id=$1', [id])).rows[0]).toEqual({ board_id: boardId, operational_list_ids: [listId] });
    expect((await client.query('SELECT branch FROM github_connections WHERE project_id=$1', [id])).rows[0].branch).toBe('develop');
  });
  it('refuses to bind a board or repository of a project the actor does not manage', async () => {
    const other = (await client.query("INSERT INTO projects(name) VALUES('Foreign project') RETURNING id")).rows[0].id;
    await client.query('INSERT INTO trello_connections(project_id,board_id,operational_list_ids) VALUES($1,$2,$3)', [other, boardId, JSON.stringify([listId])]);
    const viewerId = (await client.query('SELECT id FROM users WHERE login=$1', [login + '-viewer'])).rows[0].id;
    await client.query("INSERT INTO project_memberships(project_id,user_id,role) VALUES($1,$2,'viewer')", [other, viewerId]);
    expect((await app.inject({ remoteAddress, method: 'POST', url: '/api/v1/projects', headers: manager, payload: { ...body, name: 'Takeover', github: null } })).json().code).toBe('SOURCE_IN_USE');
    await client.query("INSERT INTO github_connections(project_id,owner,repository,branch) VALUES($1,'Andriu-Dex','visionpass','develop')", [other]);
    expect((await app.inject({ remoteAddress, method: 'GET', url: '/api/v1/projects/sources', headers: manager })).json()).toEqual({ boards: [], repositories: [] });
    expect((await app.inject({ remoteAddress, method: 'GET', url: '/api/v1/projects/sources/branches?owner=andriu-dex&repository=VisionPass', headers: manager })).json().code).toBe('SOURCE_IN_USE');
    await client.query('DELETE FROM github_connections WHERE project_id=$1', [other]);
    await client.query('DELETE FROM project_memberships WHERE project_id=$1', [other]);
    await client.query('DELETE FROM trello_connections WHERE project_id=$1', [other]);
  });
  it('lists the boards, repositories and branches reachable by the service credentials to managers only', async () => {
    expect((await app.inject({ remoteAddress, method: 'GET', url: '/api/v1/projects/sources', headers: viewer })).statusCode).toBe(403);
    expect((await app.inject({ remoteAddress, method: 'GET', url: '/api/v1/projects/sources', headers: manager })).json()).toEqual({
      boards: [{ id: boardId, name: 'Board', shortLink: 'Ab12Cd34' }], repositories: [{ owner: 'Andriu-Dex', repository: 'visionpass', defaultBranch: 'main', private: true }] });
    expect((await app.inject({ remoteAddress, method: 'GET', url: '/api/v1/projects/sources/branches?owner=Andriu-Dex&repository=visionpass', headers: manager })).json()).toEqual({ branches: ['main', 'develop'] });
    expect((await app.inject({ remoteAddress, method: 'GET', url: '/api/v1/projects/sources/branches?owner=a%20b&repository=x', headers: manager })).json().code).toBe('INVALID_REPOSITORY');
  });

  it('lists only the projects where the user is a member', async () => {
    expect((await app.inject({ remoteAddress, method: 'GET', url: '/api/v1/projects', headers: manager })).json().projects.map((project: { name: string }) => project.name).sort()).toEqual(['Existing project', 'VisionPass']);
    expect((await app.inject({ remoteAddress, method: 'GET', url: '/api/v1/projects', headers: viewer })).json().projects.map((project: { name: string }) => project.name)).toEqual(['Existing project']);
  });

  it('stores the project model preference only from its manager', async () => {
    const project = (await app.inject({ remoteAddress, method: 'GET', url: '/api/v1/projects', headers: viewer })).json().projects[0];
    const url = `/api/v1/projects/${project.id}/ai-preference`;
    expect((await app.inject({ remoteAddress, method: 'GET', url, headers: viewer })).json()).toEqual({ preference: null });
    const payload = { model: 'gpt-test', reasoningEffort: 'medium', dataConsent: true };
    expect((await app.inject({ remoteAddress, method: 'PUT', url, headers: viewer, payload })).statusCode).toBe(403);
    expect((await app.inject({ remoteAddress, method: 'PUT', url, headers: manager, payload: { ...payload, reasoningEffort: 'extreme' } })).statusCode).toBe(400);
    expect((await app.inject({ remoteAddress, method: 'PUT', url, headers: manager, payload })).json().preference).toMatchObject(payload);
    expect((await app.inject({ remoteAddress, method: 'PUT', url, headers: manager, payload: { ...payload, reasoningEffort: null } })).json().preference.reasoningEffort).toBeNull();
    expect((await app.inject({ remoteAddress, method: 'GET', url, headers: viewer })).json().preference).toMatchObject({ model: 'gpt-test', dataConsent: true });
  });

  it('shows project sources and lets only its manager rename it', async () => {
    const projects = (await app.inject({ remoteAddress, method: 'GET', url: '/api/v1/projects', headers: manager })).json().projects;
    const created = projects.find((project: { name: string }) => project.name === 'VisionPass');
    const existing = projects.find((project: { name: string }) => project.name === 'Existing project');
    expect(created).toMatchObject({ trelloBoardId: boardId, github: { owner: 'example', repository: 'visionpass', branch: 'develop' }, memberCount: 1, policyConfirmed: false });
    expect((await app.inject({ remoteAddress, method: 'PATCH', url: `/api/v1/projects/${existing.id}`, headers: viewer, payload: { name: 'Taken' } })).statusCode).toBe(404);
    const renamed = await app.inject({ remoteAddress, method: 'PATCH', url: `/api/v1/projects/${created.id}`, headers: manager, payload: { name: '  VisionPass Access  ' } });
    expect(renamed.json()).toMatchObject({ id: created.id, name: 'VisionPass Access' });
  });
});
