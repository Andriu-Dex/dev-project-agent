import type {TrelloDatabase} from '../../integrations/trello/service.js';

export const workerKinds=['operations','notifications','assistant','coverage'] as const;
export type WorkerKind=typeof workerKinds[number];
export const workerIntervals:Record<WorkerKind,number>={operations:10_000,notifications:15_000,assistant:5_000,coverage:10_000};
export interface ServiceHeartbeat {
  worker:WorkerKind;intervalMs:number;lastSuccessAt:string|null;lastErrorAt:string|null;lastErrorCode:string|null;stale:boolean;
}

export function heartbeatStale(lastSuccessAt:string|null,intervalMs:number,now=Date.now()) {
  if(!lastSuccessAt)return true;
  const observed=Date.parse(lastSuccessAt);
  return !Number.isFinite(observed)||now-observed>3*intervalMs;
}

export function workerErrorCode(error:unknown) {
  const code=error&&typeof error==='object'&&'code' in error?String(error.code):'';
  return /^[A-Z][A-Z0-9_]{0,39}$/.test(code)?code:'WORKER_FAILED';
}

export async function saveWorkerTick(database:TrelloDatabase,worker:WorkerKind,ok:boolean,error?:unknown) {
  const interval=workerIntervals[worker];
  try {
    if(ok) {
      await database.query(`INSERT INTO service_heartbeats(worker,interval_ms,last_success_at,updated_at) VALUES($1,$2,clock_timestamp(),clock_timestamp())
        ON CONFLICT(worker) DO UPDATE SET interval_ms=$2,last_success_at=clock_timestamp(),updated_at=clock_timestamp()`,[worker,interval]);
      return;
    }
    await database.query(`INSERT INTO service_heartbeats(worker,interval_ms,last_error_at,last_error_code,updated_at) VALUES($1,$2,clock_timestamp(),$3,clock_timestamp())
      ON CONFLICT(worker) DO UPDATE SET interval_ms=$2,last_error_at=clock_timestamp(),last_error_code=$3,updated_at=clock_timestamp()`,[worker,interval,workerErrorCode(error)]);
  } catch {
    // Persistence of a heartbeat must not replace the worker error or write request details.
  }
}

export async function listHeartbeats(database:TrelloDatabase,now=new Date()):Promise<ServiceHeartbeat[]> {
  const rows=(await database.query<{worker:WorkerKind;interval_ms:number;last_success_at:Date|null;last_error_at:Date|null;last_error_code:string|null}>('SELECT worker,interval_ms,last_success_at,last_error_at,last_error_code FROM service_heartbeats')).rows;
  const byWorker=new Map(rows.map(row=>[row.worker,row]));
  return workerKinds.map(worker=>{
    const row=byWorker.get(worker);
    const lastSuccessAt=row?.last_success_at?.toISOString()??null;
    const intervalMs=row?.interval_ms??workerIntervals[worker];
    return {worker,intervalMs,lastSuccessAt,lastErrorAt:row?.last_error_at?.toISOString()??null,lastErrorCode:row?.last_error_code??null,stale:heartbeatStale(lastSuccessAt,intervalMs,now.getTime())};
  });
}

export function attachHeartbeat<T>(database:TrelloDatabase,worker:WorkerKind,work:()=>Promise<T>,onError:()=>void) {
  return work().then(async result=>{await saveWorkerTick(database,worker,true);return result;}).catch(async error=>{await saveWorkerTick(database,worker,false,error);onError();});
}
