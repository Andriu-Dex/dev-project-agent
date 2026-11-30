import pg from 'pg';
import {randomUUID} from 'node:crypto';
import {beforeAll,afterAll,describe,it,expect} from 'vitest';
import {AssistantWorkflows} from './workflows.js';
import {ReportService} from '../reports/service.js';
import type {AuthUser} from '../auth/repository.js';

describe.skipIf(process.env.RUN_AUTH_DB_TESTS!=='true')('Durable assistant sequences without external writes',()=>{
  let admin:pg.Pool,runtime:pg.Pool,actor:AuthUser,project:string,service:AssistantWorkflows;
  beforeAll(async()=>{
    admin=new pg.Pool({connectionString:process.env.DATABASE_URL});
    runtime=new pg.Pool({connectionString:process.env.APP_DATABASE_URL});
    actor=(await admin.query("INSERT INTO users(login,display_name,password_hash) VALUES($1,'Sequence manager','synthetic') RETURNING *",['workflow-'+randomUUID()])).rows[0];
    project=(await admin.query("INSERT INTO projects(name) VALUES('Synthetic sequences') RETURNING id")).rows[0].id;
    await admin.query("INSERT INTO project_memberships(project_id,user_id,role) VALUES($1,$2,'manager')",[project,actor.id]);
    service=new AssistantWorkflows(runtime,new ReportService(runtime));
  });
  afterAll(async()=>{await runtime?.end();await admin?.end();});
  async function plan(steps:string[]) {
    const id=(await admin.query('INSERT INTO assistant_messages(project_id,user_id,request_key,input,response) VALUES($1,$2,$3,$4,$5) RETURNING id',[project,actor.id,randomUUID(),JSON.stringify({text:'Synthetic sequence'}),JSON.stringify({workflow:{steps}})])).rows[0].id;
    return service.start(project,actor,id);
  }
  const reports=async()=>Number((await admin.query('SELECT count(*) AS count FROM report_jobs WHERE project_id=$1',[project])).rows[0].count);
  it('starts once, waits for sync completion, and resumes through a new service instance',async()=>{
    const run=await plan(['sync','summary','report']);
    expect((await service.start(project,actor,run.message_id)).id).toBe(run.id);
    await expect(service.start(project,actor,run.message_id,randomUUID())).rejects.toThrow();
    expect(await reports()).toBe(0);
    await service.tick();
    let saved=(await service.list(project,actor.id)).find(row=>row.id===run.id)!;
    const job=saved.steps[0]!.jobId!;
    expect(job).toBeTruthy();expect(saved.steps[1]!.status).toBe('pending');
    await service.tick();expect(await reports()).toBe(0);
    await admin.query("UPDATE supervision_jobs SET status='succeeded',finished_at=clock_timestamp() WHERE id=$1",[job]);
    service=new AssistantWorkflows(runtime,new ReportService(runtime));
    await service.tick();await service.tick();await service.tick();
    saved=(await service.list(project,actor.id)).find(row=>row.id===run.id)!;
    expect(saved.steps[1]!.output).toContain('alertas activas');
    expect(saved.steps[2]!.jobId).toBeTruthy();expect(await reports()).toBe(1);
    await admin.query("UPDATE report_jobs SET status='published',finished_at=clock_timestamp() WHERE id=$1",[saved.steps[2]!.jobId]);
    await service.tick();expect((await service.list(project,actor.id)).find(row=>row.id===run.id)!.status).toBe('succeeded');
    await service.tick();expect(await reports()).toBe(1);
  });
  it('blocks after a partial result and never generates a report from that sequence',async()=>{
    const before=await reports(),run=await plan(['sync','report']);await service.tick();
    const saved=(await service.list(project,actor.id)).find(row=>row.id===run.id)!;
    await admin.query("UPDATE supervision_jobs SET status='partial',finished_at=clock_timestamp() WHERE id=$1",[saved.steps[0]!.jobId]);
    await service.tick();await service.tick();
    expect((await service.list(project,actor.id)).find(row=>row.id===run.id)!.status).toBe('blocked');
    expect(await reports()).toBe(before);
  });
  it('stops future steps without pretending to cancel a registered domain job',async()=>{
    const before=await reports(),run=await plan(['sync','report']);await service.tick();
    const saved=(await service.list(project,actor.id)).find(row=>row.id===run.id)!;
    await service.cancel(project,actor,run.id);await service.tick();
    expect((await service.list(project,actor.id)).find(row=>row.id===run.id)!.status).toBe('cancelled');
    expect((await admin.query('SELECT status FROM supervision_jobs WHERE id=$1',[saved.steps[0]!.jobId])).rows[0].status).toBe('queued');
    expect(await reports()).toBe(before);
    await admin.query("UPDATE supervision_jobs SET status='failed',finished_at=clock_timestamp() WHERE id=$1",[saved.steps[0]!.jobId]);
  });
  it('recovers a crash after enqueue without duplicating the underlying job',async()=>{
    const run=await plan(['sync','summary']);await service.tick();
    const saved=(await service.list(project,actor.id)).find(row=>row.id===run.id)!;
    const job=saved.steps[0]!.jobId!,steps=saved.steps;
    delete steps[0]!.jobId;steps[0]!.status='pending';
    await admin.query('UPDATE assistant_workflows SET steps=$2 WHERE id=$1',[run.id,JSON.stringify(steps)]);
    await service.tick();
    expect((await service.list(project,actor.id)).find(row=>row.id===run.id)!.steps[0]!.jobId).toBe(job);
    expect((await admin.query('SELECT count(*)::int AS count FROM supervision_jobs WHERE project_id=$1 AND request_key=$2',[project,steps[0]!.requestKey])).rows[0].count).toBe(1);
    await service.cancel(project,actor,run.id);
    await admin.query("UPDATE supervision_jobs SET status='failed',finished_at=clock_timestamp() WHERE id=$1",[job]);
  });
  it('rejects reusing a confirmation key for a different saved plan',async()=>{
    const previous=(await service.list(project,actor.id))[0]!,run=await plan(['summary','report']);
    await expect(service.start(project,actor,run.message_id,previous.message_id)).rejects.toThrow();
    await service.cancel(project,actor,run.id);
  });
  it('rechecks authority after restart and isolates plans by project and user',async()=>{
    const run=await plan(['summary','report']);
    await expect(service.start(randomUUID(),actor,run.message_id)).rejects.toThrow();
    await expect(service.start(project,{...actor,id:randomUUID()},run.message_id)).rejects.toThrow();
    await admin.query('UPDATE users SET auth_version=auth_version+1 WHERE id=$1',[actor.id]);
    await service.tick();
    expect((await service.list(project,actor.id)).find(row=>row.id===run.id)).toMatchObject({status:'blocked',error_code:'FORBIDDEN'});
    await expect(service.start(project,actor,run.message_id)).rejects.toThrow();
  });
});
