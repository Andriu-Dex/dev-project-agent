import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuthUser } from '../auth/repository.js';
import type { TrelloDatabase } from '../../integrations/trello/service.js';
import { NotificationService } from './service.js';
import { defaultSettings } from './settings.js';
import type { MailMessage } from './smtp.js';

describe.skipIf(process.env.RUN_NOTIFICATIONS_DB_TESTS !== 'true')('Daily status notification', () => {
  let pool: pg.Pool, client: pg.PoolClient, projectId: string, actor: AuthUser, service: NotificationService, version = 0;
  const messages: MailMessage[] = [];
  // 18:30 in Ecuador (UTC-5), after a 18:00 digest time.
  const day = (offset: number) => new Date(Date.UTC(2026, 10, 25 + offset, 23, 30));
  const settings = { ...defaultSettings, enabled: true, recipient: 'manager@example.com', mode: 'digest' as const, digestTime: '18:00', quietEnabled: false, reminderHours: 0, events: ['daily_status' as const, 'source_failure' as const] };
  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 }); client = await pool.connect(); await client.query('BEGIN');
    const query = async (sql: string, values?: unknown[]) => {
      if (sql.startsWith('BEGIN')) return client.query('SAVEPOINT daily_status_test'); if (sql === 'COMMIT') return client.query('RELEASE SAVEPOINT daily_status_test'); if (sql === 'ROLLBACK') return client.query('ROLLBACK TO SAVEPOINT daily_status_test'); return client.query(sql, values);
    };
    const database = { query, connect: async () => ({ query, release: () => { } }) } as unknown as TrelloDatabase;
    projectId = (await client.query("INSERT INTO projects(name) VALUES('Daily status fixture') RETURNING id")).rows[0].id;
    actor = (await client.query("INSERT INTO users(login,display_name,password_hash) VALUES($1,'Fixture manager','unusable') RETURNING *", ['daily-' + randomBytes(8).toString('hex')])).rows[0];
    await client.query("INSERT INTO project_memberships(project_id,user_id,role) VALUES($1,$2,'manager')", [projectId, actor.id]);
    await client.query('INSERT INTO tracking_policy_versions(project_id,version,due_soon_hours,stale_after_minutes,confirmed) VALUES($1,1,72,60,true)', [projectId]);
    service = new NotificationService(database, { verify: async () => { }, send: async message => { messages.push(message); } }, 'CONFIGURED');
    // The configuration must predate the simulated days so their events are collected.
    await service.configure(projectId, actor, version++, settings);
    await client.query("UPDATE notification_configurations SET changed_at=$2 WHERE project_id=$1", [projectId, day(-1)]);
  });
  afterAll(async () => { await client?.query('ROLLBACK'); client?.release(); await pool?.end(); });
  async function supervision(status: 'succeeded' | 'failed', finishedAt: Date, freshness = 'recent') {
    const job = (await client.query("INSERT INTO supervision_jobs(project_id,requested_by,requested_auth_version,request_key,kind,status,finished_at,error_code) VALUES($1,$2,$3,$4,'full',$5,$6,$7) RETURNING id", [projectId, actor.id, actor.auth_version, randomUUID(), status, finishedAt, status === 'failed' ? 'TRELLO_UNAVAILABLE' : null])).rows[0].id;
    if (status === 'succeeded') await client.query("INSERT INTO supervision_runs(project_id,job_id,status,policy_version,result) VALUES($1,$2,'complete',1,$3)", [projectId, job, JSON.stringify({ tracking: { source: { freshness } } })]);
    return job;
  }
  const statusEvents = async () => (await client.query("SELECT summary FROM notification_events WHERE project_id=$1 AND kind='daily_status' ORDER BY occurred_at", [projectId])).rows.map(row => row.summary as string);

  it('waits for the digest time and reports that the state could not be verified without a recent supervision', async () => {
    await service.tick(projectId, new Date(Date.UTC(2026, 10, 25, 22, 0)));
    expect(await statusEvents()).toHaveLength(0);
    await service.tick(projectId, day(0));
    expect(messages).toHaveLength(1);
    expect(messages[0]!.subject).toContain('Estado diario del proyecto');
    expect(messages[0]!.text).toContain('No se pudo verificar el estado del proyecto: no hubo una supervisión terminada en las últimas 24 horas');
    await service.tick(projectId, new Date(day(0).getTime() + 60_000));
    expect(messages).toHaveLength(1);
  });
  it('confirms a clean day only after a successful supervision with a recent reading and no active alerts', async () => {
    await supervision('succeeded', new Date(day(1).getTime() - 3600_000));
    await service.tick(projectId, day(1));
    expect(messages).toHaveLength(2);
    expect(messages[1]!.text).toContain('Estado diario: sin alertas activas.');
    expect(messages[1]!.text).toContain('no una verificación de entrega');
  });
  it('distinguishes alerts in follow-up and stale readings', async () => {
    await client.query("INSERT INTO project_alerts(project_id,item_id,code,status,first_seen,last_seen,payload) VALUES($1,'followed-card','overdue','acknowledged',clock_timestamp(),clock_timestamp(),'{}')", [projectId]);
    await supervision('succeeded', new Date(day(2).getTime() - 3600_000));
    await service.tick(projectId, day(2));
    expect((await statusEvents()).at(-1)).toContain('sin alertas nuevas; 1 en seguimiento');
    await supervision('succeeded', new Date(day(3).getTime() - 3600_000), 'stale');
    await service.tick(projectId, day(3));
    expect((await statusEvents()).at(-1)).toContain('la lectura de Trello no está vigente');
  });
  it('does not repeat a failed update that was already announced as a source failure', async () => {
    const job = await supervision('failed', new Date(day(4).getTime() - 3600_000));
    await client.query("INSERT INTO notification_events(project_id,event_key,kind,source_id,summary,occurred_at) VALUES($1,$2,'source_failure',$3,'La actualización de fuentes necesita atención.',$4)", [projectId, 'source:' + job, job, day(4)]);
    const before = (await statusEvents()).length;
    await service.tick(projectId, day(4));
    expect(await statusEvents()).toHaveLength(before);
  });
});
