import type {ProjectAccess} from '@dev-project-agent/contracts';
import type {AuthDatabase,AuthUser} from '../auth/repository.js';
import type {TrelloCredentials} from '../../integrations/trello/client.js';

export class ProjectError extends Error { constructor(readonly code:string) { super('Project operation failed.'); } }
export interface ProjectRequest { name:string; trelloBoard:string; github?:{owner:string;repository:string;branch:string} | null }
type Database=AuthDatabase & {connect():Promise<{query:AuthDatabase['query'];release():void}>};

export async function listProjects(database:AuthDatabase,userId:string):Promise<ProjectAccess[]> {
  const rows=(await database.query<{id:string;name:string;time_zone:string;role:ProjectAccess['role'];trello_member_id:string|null}>(
    'SELECT p.id,p.name,p.time_zone,m.role,m.trello_member_id FROM projects p JOIN project_memberships m ON m.project_id=p.id WHERE m.user_id=$1 AND m.active=true ORDER BY p.created_at,p.id',[userId])).rows;
  return rows.map(row=>({id:row.id,name:row.name,timeZone:row.time_zone,role:row.role,canManageProject:row.role==='manager',trelloMemberId:row.trello_member_id}));
}

// Accepts a board id, short link or board URL and returns the board id with its open lists.
export async function resolveTrelloBoard(value:string,credentials:TrelloCredentials,fetcher:typeof fetch=fetch) {
  const reference=/^https:\/\/trello\.com\/b\/([a-zA-Z0-9]{8})(?:\/|$)/.exec(value.trim())?.[1]??value.trim();
  if(!/^(?:[a-f0-9]{24}|[a-zA-Z0-9]{8})$/.test(reference))throw new ProjectError('INVALID_BOARD');
  const url=new URL(`https://api.trello.com/1/boards/${reference}`);url.search=new URLSearchParams({fields:'id,name',lists:'open',list_fields:'id,name'}).toString();
  const response=await fetcher(url,{redirect:'error',signal:AbortSignal.timeout(20_000),headers:{Accept:'application/json',Authorization:`OAuth oauth_consumer_key="${credentials.key}", oauth_token="${credentials.token}"`}}).catch(()=>null);
  if(!response?.ok)throw new ProjectError(response&&[401,403,404].includes(response.status)?'BOARD_NOT_ACCESSIBLE':'SOURCE_UNAVAILABLE');
  const board=await response.json() as {id?:unknown;lists?:{id?:unknown}[]};
  const lists=(board.lists??[]).map(list=>list.id).filter((id):id is string=>typeof id==='string'&&/^[a-f0-9]{24}$/.test(id));
  if(typeof board.id!=='string'||!/^[a-f0-9]{24}$/.test(board.id)||!lists.length)throw new ProjectError('INVALID_BOARD');
  return {boardId:board.id,listIds:lists};
}

export async function verifyRepository(github:NonNullable<ProjectRequest['github']>,token:string|null,fetcher:typeof fetch=fetch) {
  const name=/^[A-Za-z0-9_.-]{1,100}$/;
  if(!name.test(github.owner)||!name.test(github.repository)||!/^[A-Za-z0-9_./-]{1,200}$/.test(github.branch)||github.branch.includes('..'))throw new ProjectError('INVALID_REPOSITORY');
  const response=await fetcher(`https://api.github.com/repos/${github.owner}/${github.repository}/branches/${encodeURIComponent(github.branch)}`,{redirect:'error',signal:AbortSignal.timeout(20_000),headers:{Accept:'application/vnd.github+json',...(token?{Authorization:`Bearer ${token}`}:{})}}).catch(()=>null);
  if(!response?.ok)throw new ProjectError(response&&[401,403,404].includes(response.status)?'REPOSITORY_NOT_ACCESSIBLE':'SOURCE_UNAVAILABLE');
}

// Only someone who already manages a project may create another, because new projects use the service's Trello and GitHub credentials.
export async function createProject(database:Database,actor:AuthUser,request:ProjectRequest,sources:{trello:TrelloCredentials|null;githubToken:string|null;fetcher?:typeof fetch}) {
  const name=request.name.trim();
  if(!name||name.length>120)throw new ProjectError('INVALID_NAME');
  const allowed=await database.query("SELECT 1 FROM users u JOIN project_memberships m ON m.user_id=u.id WHERE u.id=$1 AND u.active AND u.auth_version=$2 AND m.active AND m.role='manager' LIMIT 1",[actor.id,actor.auth_version]);
  if(!allowed.rows.length)throw new ProjectError('FORBIDDEN');
  if(!sources.trello)throw new ProjectError('CREDENTIALS_REQUIRED');
  const board=await resolveTrelloBoard(request.trelloBoard,sources.trello,sources.fetcher);
  if(request.github)await verifyRepository(request.github,sources.githubToken,sources.fetcher);
  const client=await database.connect();
  try {
    await client.query('BEGIN');
    // A board or repository already supervised elsewhere may only be reused by someone who manages that project;
    // otherwise a viewer there could gain manager rights over its sources through a new project.
    const foreign=await client.query(`SELECT 1 FROM (
        SELECT project_id FROM trello_connections WHERE board_id=$2
        UNION SELECT project_id FROM github_connections WHERE lower(owner)=lower($3) AND lower(repository)=lower($4)
      ) bound WHERE NOT EXISTS (SELECT 1 FROM project_memberships m WHERE m.project_id=bound.project_id AND m.user_id=$1 AND m.active AND m.role='manager') LIMIT 1`,
      [actor.id,board.boardId,request.github?.owner??'',request.github?.repository??'']);
    if(foreign.rows.length)throw new ProjectError('SOURCE_IN_USE');
    const project=(await client.query<{id:string}>('INSERT INTO projects(name) VALUES($1) RETURNING id',[name])).rows[0]!;
    await client.query("INSERT INTO project_memberships(project_id,user_id,role) VALUES($1,$2,'manager')",[project.id,actor.id]);
    await client.query('INSERT INTO trello_connections(project_id,board_id,operational_list_ids) VALUES($1,$2,$3)',[project.id,board.boardId,JSON.stringify(board.listIds)]);
    if(request.github)await client.query('INSERT INTO github_connections(project_id,owner,repository,branch) VALUES($1,$2,$3,$4)',[project.id,request.github.owner,request.github.repository,request.github.branch]);
    await client.query('INSERT INTO tracking_policy_versions(project_id,version,due_soon_hours,stale_after_minutes,confirmed,changed_by) VALUES($1,1,72,60,false,$2)',[project.id,actor.id]);
    await client.query("INSERT INTO audit_events(project_id,actor_type,actor_id,action,resource_type,resource_id,outcome) VALUES($1,'user',$2,'project.create','project',$3,'succeeded')",[project.id,actor.id,project.id]);
    await client.query('COMMIT');
    return (await listProjects(database,actor.id)).find(row=>row.id===project.id)!;
  } catch(error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
}
