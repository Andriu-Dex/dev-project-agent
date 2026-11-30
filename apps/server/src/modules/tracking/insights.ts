import type {TrelloSnapshot} from '@dev-project-agent/contracts';
import type {TrelloDatabase} from '../../integrations/trello/service.js';
import {readTrackingPolicy} from './policy.js';
import {compileSprintPattern,criticalPath,phaseForecasts,sprintMetrics,teamWorkload,burndown,burndownHistory} from './forecast.js';
import {isOpenActivity} from './load.js';

export async function planningInsights(database:Pick<TrelloDatabase,'query'>,projectId:string) {
  const snapshot=(await database.query<{data:TrelloSnapshot}>('SELECT data FROM trello_snapshots WHERE project_id=$1 ORDER BY imported_at DESC,id DESC LIMIT 1',[projectId])).rows[0]?.data??null;
  const policy=await readTrackingPolicy(database,projectId);
  const pattern=compileSprintPattern(policy?.sprintLabelPattern??'^SPRINT\\s+(\\d+)$')??/^SPRINT\s+(\d+)$/i;
  if(!snapshot||!policy)return {sprints:[],forecast:{project:{insufficient:true,message:'Sin datos suficientes para estimar',basis:'',optimistic:null,pessimistic:null},phases:[],velocity:null},criticalPath:{itemIds:[],items:[],cyclic:false,message:'Sin lectura de planificación.'},workload:[],burndowns:[]};
  const metrics=sprintMetrics(snapshot,pattern);
  const remaining=snapshot.items.filter(isOpenActivity).length;
  const phases=phaseForecasts(snapshot,metrics);
  // ponytail: loads one full reading per day for 60 days; aggregate in SQL if boards grow large.
  const readings=(await database.query<{day:string;data:TrelloSnapshot}>("SELECT DISTINCT ON (day) day,data FROM (SELECT to_char(observed_at AT TIME ZONE 'America/Guayaquil','YYYY-MM-DD') AS day,observed_at,id,data FROM trello_snapshots WHERE project_id=$1 AND observed_at>=clock_timestamp()-interval '60 days') daily ORDER BY day,observed_at DESC,id DESC",[projectId])).rows;
  return {
    sprints:metrics,
    forecast:{project:phases.project,phases:phases.phases,velocity:phases.velocity},
    criticalPath:(path=>({...path,items:path.itemIds.map(id=>({id,name:snapshot.items.find(item=>item.id===id)?.name??id}))}))(criticalPath(snapshot)),
    workload:teamWorkload(snapshot,pattern),
    burndowns:metrics.map(sprint=>({sprint:sprint.number,closed:sprint.closed,...burndown(snapshot,sprint,pattern),history:burndownHistory(readings,sprint.number,pattern)})),
    remainingOpen:remaining,
  };
}

export async function itemCodeEvidence(database:TrelloDatabase,projectId:string,itemId:string) {
  const connection=(await database.query<{owner:string;repository:string}>('SELECT owner,repository FROM github_connections WHERE project_id=$1',[projectId])).rows[0]??null;
  const run=(await database.query<{id:string}>('SELECT id FROM supervision_runs WHERE project_id=$1 ORDER BY created_at DESC LIMIT 1',[projectId])).rows[0];
  const rows=run?(await database.query<{source_kind:'commit'|'branch';ref:string;sha:string;observed_at:Date|null;author:string|null}>('SELECT source_kind,ref,sha,observed_at,author FROM code_activity_links WHERE project_id=$1 AND run_id=$2 AND item_id=$3 ORDER BY observed_at DESC NULLS LAST',[projectId,run.id,itemId])).rows:[];
  const repo=connection?`https://github.com/${connection.owner}/${connection.repository}`:null;
  return {links:rows.map(row=>({sourceKind:row.source_kind,ref:row.ref,sha:row.sha,observedAt:row.observed_at?.toISOString()??null,author:row.author,
    url:repo?(row.source_kind==='commit'?`${repo}/commit/${row.sha}`:`${repo}/tree/${encodeURIComponent(row.ref.split('/')[0]??row.ref)}`):null})),repositoryUrl:repo};
}
