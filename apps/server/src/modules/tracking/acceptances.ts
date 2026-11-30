import type {TrelloSnapshot} from '@dev-project-agent/contracts';
import type {AuthUser} from '../auth/repository.js';
import type {TrelloDatabase} from '../../integrations/trello/service.js';
import {assertManager} from '../supervision/access.js';
import {fingerprint} from '../proposals/contracts.js';
import {readTrackingPolicy} from './policy.js';
import {OperationError} from '../operations/errors.js';
import type {ProposalService} from '../proposals/service.js';
import type {ConnectionBinding} from '../../providers/chatgpt/connection.js';
import type {ReasoningEffort} from '@dev-project-agent/contracts';

export async function latestAcceptances(database:TrelloDatabase,projectId:string) {
  const rows=(await database.query<{item_id:string;version:number;decision:string;accepted_by_name:string;decided_at:Date;note:string;evidence_url:string|null;source_card_hash:string}>(`
    SELECT DISTINCT ON (item_id) item_id,version,decision,accepted_by_name,decided_at,note,evidence_url,source_card_hash
    FROM deliverable_acceptances WHERE project_id=$1 ORDER BY item_id,version DESC`,[projectId])).rows;
  return rows.map(row=>({itemId:row.item_id,version:row.version,decision:row.decision,acceptedByName:row.accepted_by_name,decidedAt:row.decided_at.toISOString(),note:row.note,evidenceUrl:row.evidence_url,sourceCardHash:row.source_card_hash}));
}

export async function registerAcceptance(database:TrelloDatabase,projectId:string,actor:AuthUser,itemId:string,body:{decision:'accepted'|'rejected';acceptedByName:string;decidedAt:string;note?:string;evidenceUrl?:string;expectedSourceHash:string}) {
  if(!['accepted','rejected'].includes(body.decision)||!body.acceptedByName.trim()||body.acceptedByName.length>200||(body.note??'').length>2000)throw new OperationError('INVALID_REQUEST');
  // The link is rendered in the dashboard, so only web URLs are stored.
  if(body.evidenceUrl?.trim()){let url:URL;try{url=new URL(body.evidenceUrl.trim());}catch{throw new OperationError('INVALID_REQUEST');}if(!['http:','https:'].includes(url.protocol))throw new OperationError('INVALID_REQUEST');}
  const decided=new Date(body.decidedAt);// A decision cannot be recorded before it happens; five minutes absorb client clock drift.
  if(!Number.isFinite(decided.getTime())||decided.getTime()>Date.now()+5*60_000)throw new OperationError('INVALID_REQUEST');
  const policy=await readTrackingPolicy(database,projectId);if(!policy)throw new OperationError('NO_SOURCE');
  const snapshot=(await database.query<{data:TrelloSnapshot}>('SELECT data FROM trello_snapshots WHERE project_id=$1 ORDER BY imported_at DESC,id DESC LIMIT 1',[projectId])).rows[0];
  const item=snapshot?.data.items.find(value=>value.id===itemId);
  if(!item)throw new OperationError('NOT_FOUND');
  const label=policy.acceptanceLabel??'ACEPTACIÓN PENDIENTE';
  if(!item.labelNames.includes(label))throw new OperationError('UNSUPPORTED_ALERT');
  const hash=fingerprint({itemId,data:item});
  if(hash!==body.expectedSourceHash)throw new OperationError('CONFLICT');
  const client=await database.connect();
  try {
    await client.query('BEGIN');await assertManager(client,projectId,actor);
    const version=Number((await client.query<{version:string}>('SELECT COALESCE(MAX(version),0)+1 AS version FROM deliverable_acceptances WHERE project_id=$1 AND item_id=$2',[projectId,itemId])).rows[0]?.version??1);
    await client.query('INSERT INTO deliverable_acceptances(project_id,item_id,version,decision,accepted_by_name,decided_at,note,evidence_url,source_card_hash,actor_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
      [projectId,itemId,version,body.decision,body.acceptedByName.trim(),decided,(body.note??'').trim(),body.evidenceUrl?.trim()||null,hash,actor.id]);
    await client.query('INSERT INTO audit_events(project_id,actor_type,actor_id,action,resource_type,resource_id,outcome) VALUES($1,\'user\',$2,\'deliverable.accept\',\'deliverable_acceptance\',$3,\'succeeded\')',[projectId,actor.id,`${itemId}:v${version}`]);
    await client.query('COMMIT');
  } catch(error){await client.query('ROLLBACK');throw error;} finally{client.release();}
  return {acceptances:await latestAcceptances(database,projectId),itemId,sourceCardHash:hash};
}

// Prepares (never executes) the Trello change that removes the pending label, only after a recorded acceptance of the current card.
export async function prepareAcceptanceProposal(database:TrelloDatabase,proposals:ProposalService|undefined,binding:ConnectionBinding,actor:AuthUser,itemId:string,request:{expectedSourceHash:string;model:string;reasoningEffort?:ReasoningEffort;requestKey:string}) {
  await assertManager(database,binding.projectId,actor);
  if(!proposals)throw new OperationError('UNAVAILABLE');
  const policy=await readTrackingPolicy(database,binding.projectId);if(!policy)throw new OperationError('NO_SOURCE');
  const label=policy.acceptanceLabel??'ACEPTACIÓN PENDIENTE';
  const run=(await database.query<{id:string;data:TrelloSnapshot}>('SELECT r.id,s.data FROM supervision_runs r JOIN trello_snapshots s ON s.project_id=r.project_id AND s.id=r.trello_snapshot_id WHERE r.project_id=$1 ORDER BY r.created_at DESC LIMIT 1',[binding.projectId])).rows[0];
  if(!run)throw new OperationError('NO_SOURCE');
  const item=run.data.items.find(value=>value.id===itemId);
  if(!item)throw new OperationError('NOT_FOUND');
  const hash=fingerprint({itemId,data:item});
  if(hash!==request.expectedSourceHash)throw new OperationError('SOURCE_CHANGED');
  const accepted=(await database.query<{decision:string;source_card_hash:string;accepted_by_name:string}>('SELECT decision,source_card_hash,accepted_by_name FROM deliverable_acceptances WHERE project_id=$1 AND item_id=$2 ORDER BY version DESC LIMIT 1',[binding.projectId,itemId])).rows[0];
  if(accepted?.decision!=='accepted'||accepted.source_card_hash!==hash)throw new OperationError('INVALID_REQUEST');
  return proposals.prepare(binding,actor,{sourceRunId:run.id,cardId:itemId,requestedChange:{family:'acceptance',label},
    goal:`Quitar la etiqueta ${label} de ${item.name}: el entregable fue aceptado por ${accepted.accepted_by_name}.`.slice(0,1000),
    model:request.model,...(request.reasoningEffort?{reasoningEffort:request.reasoningEffort}:{}),requestKey:request.requestKey,purpose:'live'});
}
