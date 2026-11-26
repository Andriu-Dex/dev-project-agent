import { randomUUID } from 'node:crypto';
import type { TrelloDatabase } from '../../integrations/trello/service.js';
import type { AuthUser } from '../auth/repository.js';
import { assertManager } from '../supervision/access.js';
import { confirmBaseline, latestBaseline } from '../supervision/baseline.js';
import { enqueueJob } from '../supervision/jobs.js';
import type { ReportService } from '../reports/service.js';
import { parseWorkflow, workflowLabels, type WorkflowKind } from './conversation.js';
import { attachHeartbeat } from '../operations/heartbeats.js';

interface Step { kind: WorkflowKind; label: string; requestKey: string; status: 'pending'|'running'|'succeeded'|'blocked'; jobId?: string; output?: string }
interface Workflow { id: string; project_id: string; user_id: string; auth_version: number; message_id: string; request_key: string; status: 'running'|'succeeded'|'blocked'|'cancelled'; steps: Step[]; error_code: string|null; created_at: Date; updated_at: Date }
const errorCode = (error: unknown) => error && typeof error === 'object' && 'code' in error && ['FORBIDDEN','CONFLICT'].includes(String(error.code)) ? String(error.code) : 'WORKFLOW_FAILED';
export class AssistantWorkflows {
  constructor(readonly database: TrelloDatabase, readonly reports: Pick<ReportService,'request'>) {}
  async list(projectId: string, userId: string) {
    return (await this.database.query<Workflow>('SELECT * FROM assistant_workflows WHERE project_id=$1 AND user_id=$2 ORDER BY created_at DESC,id DESC LIMIT 10',[projectId,userId])).rows;
  }
  async start(projectId: string, actor: AuthUser, messageId: string, requestKey=messageId) {
    await assertManager(this.database,projectId,actor);
    const message = (await this.database.query<{response: { workflow?: { steps: WorkflowKind[] } }}>('SELECT response FROM assistant_messages WHERE project_id=$1 AND user_id=$2 AND id=$3',[projectId,actor.id,messageId])).rows[0];
    if (!message?.response.workflow) throw Object.assign(new Error('Missing plan.'),{code:'INVALID_PLAN'});
    const kinds = parseWorkflow(message.response.workflow.steps.join(','));
    const steps: Step[] = kinds.map(kind => ({kind,label:workflowLabels[kind],requestKey:randomUUID(),status:'pending'}));
    // One durable run per saved plan; repeated confirmation cannot enqueue another run.
    const prior=(await this.database.query<Workflow>('SELECT * FROM assistant_workflows WHERE project_id=$1 AND user_id=$2 AND request_key=$3',[projectId,actor.id,requestKey])).rows[0];
    if(prior && prior.message_id!==messageId) throw Object.assign(new Error('Request key already used.'),{code:'CONFLICT'});
    await this.database.query('INSERT INTO assistant_workflows(project_id,user_id,auth_version,message_id,request_key,steps) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING',[projectId,actor.id,actor.auth_version,messageId,requestKey,JSON.stringify(steps)]);
    const saved=(await this.database.query<Workflow>('SELECT * FROM assistant_workflows WHERE project_id=$1 AND user_id=$2 AND message_id=$3',[projectId,actor.id,messageId])).rows[0];
    if(!saved || saved.request_key!==requestKey) throw Object.assign(new Error('Request key conflict.'),{code:'CONFLICT'});
    return saved;
  }
  async cancel(projectId: string, actor: AuthUser, id: string) {
    await assertManager(this.database,projectId,actor);
    const row = (await this.database.query<Workflow>("UPDATE assistant_workflows SET status='cancelled',updated_at=clock_timestamp() WHERE project_id=$1 AND user_id=$2 AND id=$3 AND status IN ('running','blocked') RETURNING *",[projectId,actor.id,id])).rows[0];
    if (!row) throw Object.assign(new Error('Cannot cancel.'),{code:'CONFLICT'});
    return row;
  }
  async tick() {
    const ids = (await this.database.query<{id:string}>("SELECT id FROM assistant_workflows WHERE status='running' ORDER BY updated_at,id LIMIT 10")).rows;
    for (const {id} of ids) await this.advance(id);
  }
  private async advance(id: string) {
    const client = await this.database.connect();
    try {
      await client.query('BEGIN');
      const run = (await client.query<Workflow>("SELECT * FROM assistant_workflows WHERE id=$1 AND status='running' FOR UPDATE SKIP LOCKED",[id])).rows[0];
      if (!run) { await client.query('COMMIT'); return; }
      await client.query('SAVEPOINT advance_step');
      try {
        const actor = (await client.query<AuthUser>('SELECT * FROM users WHERE id=$1',[run.user_id])).rows[0];
        if (!actor || actor.auth_version !== run.auth_version) throw Object.assign(new Error('Authority changed.'),{code:'FORBIDDEN'});
        await assertManager(client,run.project_id,actor);
        const step = run.steps.find(step => step.status !== 'succeeded');
        if (!step) run.status='succeeded';
        else if (step.kind === 'summary') {
          const alerts = (await client.query<{count:number}>("SELECT count(*)::int AS count FROM project_alerts WHERE project_id=$1 AND status<>'resolved'",[run.project_id])).rows[0]!;
          step.output=`${alerts.count} alertas activas en la consulta guardada. Revisa Alertas para ver sus evidencias.`;
          step.status='succeeded';
        } else if (step.kind === 'baseline') {
          // Uses the reading left by the preceding sync step, so the plan the manager confirmed is the one measured.
          const latest = (await client.query<{id:string}>('SELECT id FROM trello_snapshots WHERE project_id=$1 ORDER BY imported_at DESC,id DESC LIMIT 1',[run.project_id])).rows[0];
          if (!latest) throw Object.assign(new Error('No reading.'),{code:'CONFLICT'});
          const confirmed = await confirmBaseline(this.database,run.project_id,actor,(await latestBaseline(client,run.project_id))?.version ?? 0,latest.id);
          step.output=`Línea base v${confirmed.version} confirmada con la lectura de Trello más reciente.`;
          step.status='succeeded';
        } else if (!step.jobId) {
          const job = step.kind === 'sync' ? await enqueueJob(this.database,run.project_id,actor,'full',step.requestKey) : await this.reports.request(run.project_id,actor,step.requestKey);
          step.jobId=job.id; step.status='running';
        } else {
          const table = step.kind === 'sync' ? 'supervision_jobs' : 'report_jobs';
          const job = (await client.query<{status:string}>(`SELECT status FROM ${table} WHERE project_id=$1 AND id=$2`,[run.project_id,step.jobId])).rows[0];
          if (!job) throw new Error('Missing job.');
          if (job.status === (step.kind === 'sync' ? 'succeeded' : 'published')) {
            step.status='succeeded'; step.output=step.kind === 'sync' ? 'Fuentes y supervisión completadas.' : 'Informe publicado internamente. Consulta sus fuentes y limitaciones.';
          } else if (!['queued','running'].includes(job.status)) {
            run.status='blocked'; run.error_code='STEP_INCOMPLETE';
            step.status='blocked';
            step.output='El trabajo terminó con fallo, borrador o resultado parcial. No se iniciarán los pasos siguientes; revisa su historial.';
          }
        }
        if (run.steps.every(step => step.status === 'succeeded')) run.status='succeeded';
      } catch (error) {
        await client.query('ROLLBACK TO SAVEPOINT advance_step');
        run.status='blocked'; run.error_code=errorCode(error);
        const step=run.steps.find(step=>step.status!=='succeeded');
        if(step) {step.status='blocked';step.output=run.error_code==='CONFLICT'?'Hay otro trabajo activo o un estado incompatible. Consulta Operación antes de preparar otra secuencia.':'No se pudo continuar con la autorización o los recursos actuales.';}
      }
      await client.query('UPDATE assistant_workflows SET status=$2,steps=$3,error_code=$4,updated_at=clock_timestamp() WHERE id=$1',[id,run.status,JSON.stringify(run.steps),run.error_code]);
      await client.query('COMMIT');
    } catch(error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
  }
}
export function startAssistantWorker(service: AssistantWorkflows, onError: () => void) {
  let stopped=false, pending: Promise<void>|null=null;
  const tick=()=>{ if(stopped || pending) return; pending=attachHeartbeat(service.database,'assistant',()=>service.tick(),onError).finally(()=>{pending=null;}); };
  const timer=setInterval(tick,5000); timer.unref(); tick();
  return { async close() { stopped=true; clearInterval(timer); await pending; } };
}
