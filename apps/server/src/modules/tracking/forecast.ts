import type {TrelloItem,TrelloSnapshot} from '@dev-project-agent/contracts';
import {isOpenActivity} from './load.js';

export interface SprintMetric {
  number:number;label:string;planned:number;completedDeclared:number;completionRate:number|null;overdueAtEnd:number;closed:boolean;
}
export interface ForecastRange {
  basis:string;optimistic:string|null;pessimistic:string|null;insufficient:boolean;message:string;
}
export interface WorkloadRow {
  memberId:string;displayName:string;open:number;overdue:number;dueIn7Days:number;completedInCurrentSprint:number;overloaded:boolean;
}
export interface CriticalPathResult {itemIds:string[];cyclic:boolean;message:string}

const active=(snapshot:TrelloSnapshot)=>snapshot.items.filter(item=>!item.archived&&item.kind!=='reference');
const instant=(value:string|null)=>value&&/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)&&Number.isFinite(Date.parse(value))?Date.parse(value):null;

// The manager configures this value, so arbitrary regular expressions are not run: only the
// template ^<prefix>\s+(\d+)$ (or \s*) is accepted and rebuilt from the escaped literal prefix.
export function compileSprintPattern(pattern:string) {
  const template=/^\^([\p{L}\p{N} _-]{1,40})\\s([+*])\(\\d\+\)\$$/u.exec(pattern);
  if(!template)return null;
  // The prefix only holds letters, digits, space, underscore and hyphen, all literal outside a character class.
  return new RegExp(`^${template[1]}\\s${template[2]}(\\d+)$`,'iu');
}

export function sprintNumber(label:string,pattern:RegExp) {
  const match=label.trim().slice(0,100).match(pattern);
  if(!match?.[1]||!/^\d+$/.test(match[1]))return null;
  return Number(match[1]);
}

export function sprintMetrics(snapshot:TrelloSnapshot,pattern:RegExp,now=new Date()):SprintMetric[] {
  const items=active(snapshot).filter(item=>item.kind==='activity');
  const groups=new Map<number,TrelloItem[]>();
  for(const item of items)for(const label of item.labelNames){
    const number=sprintNumber(label,pattern);if(number===null)continue;
    groups.set(number,[...(groups.get(number)??[]),item]);
  }
  return [...groups.entries()].sort((a,b)=>a[0]-b[0]).map(([number,members])=>{
    const unique=[...new Map(members.map(item=>[item.id,item])).values()];
    const completed=unique.filter(item=>item.state==='completed').length;
    const overdueAtEnd=unique.filter(item=>{
      const due=instant(item.due);return item.state!=='completed'&&due!==null&&due<now.getTime();
    }).length;
    const closed=!unique.some(item=>item.state!=='completed');
    return {number,label:`SPRINT ${number}`,planned:unique.length,completedDeclared:completed,
      completionRate:unique.length?Math.round(completed/unique.length*10000)/100:null,overdueAtEnd,closed};
  });
}

export function velocityAndForecast(metrics:SprintMetric[],remainingOpen:number,now=new Date()):{velocity:number|null;forecast:ForecastRange;closed:SprintMetric[]} {
  const closed=metrics.filter(row=>row.closed).slice(-3);
  if(remainingOpen===0)return {velocity:null,closed,forecast:{basis:'',optimistic:null,pessimistic:null,insufficient:true,message:'No hay actividades abiertas por estimar'}};
  if(closed.length<2)return {velocity:null,closed,forecast:{basis:'',optimistic:null,pessimistic:null,insufficient:true,message:'Sin datos suficientes para estimar'}};
  const rates=closed.map(row=>row.completedDeclared);
  const velocity=rates.reduce((sum,value)=>sum+value,0)/closed.length;
  if(!(velocity>0))return {velocity:0,closed,forecast:{basis:'velocidad 0 en los últimos sprints cerrados',optimistic:null,pessimistic:null,insufficient:true,message:'Sin datos suficientes para estimar'}};
  const min=Math.min(...rates),max=Math.max(...rates);
  const days=14;
  const add=(sprints:number)=>new Date(now.getTime()+sprints*days*86_400_000).toISOString();
  return {velocity,closed,forecast:{
    basis:`Velocidad de ${velocity.toLocaleString('es-EC',{maximumFractionDigits:2})} actividades completadas declaradas por sprint en los últimos ${closed.length} sprints cerrados. Estimación, no compromiso.`,
    optimistic:add(remainingOpen/Math.max(max,velocity)),
    pessimistic:add(remainingOpen/Math.max(min,0.01)),
    insufficient:false,message:'Estimación',
  }};
}

export function phaseForecasts(snapshot:TrelloSnapshot,metrics:SprintMetric[],now=new Date()) {
  const remaining=active(snapshot).filter(isOpenActivity);
  const {forecast,velocity,closed}=velocityAndForecast(metrics,remaining.length,now);
  const byList=new Map<string,TrelloItem[]>();
  for(const item of remaining)byList.set(item.listId,[...(byList.get(item.listId)??[]),item]);
  const lists=snapshot.lists.filter(list=>!list.closed);
  return {project:forecast,velocity,closed,phases:lists.map(list=>{
    const open=byList.get(list.id)?.length??0;
    const {forecast:phase}=velocityAndForecast(metrics,open,now);
    return {listId:list.id,listName:list.name,open,forecast:phase};
  })};
}

export function criticalPath(snapshot:TrelloSnapshot):CriticalPathResult {
  const items=active(snapshot);
  const byId=new Map(items.map(item=>[item.id,item]));
  const cyclic=new Set<string>();
  function visit(id:string,path:string[],done:Set<string>) {
    const index=path.indexOf(id);if(index>=0){for(const member of path.slice(index))cyclic.add(member);return;}
    if(done.has(id))return;
    for(const dependency of byId.get(id)?.planning?.dependencies??[])if(dependency.itemId&&byId.has(dependency.itemId))visit(dependency.itemId,[...path,id],done);
    done.add(id);
  }
  const done=new Set<string>();for(const item of items)visit(item.id,[],done);
  if(cyclic.size)return {itemIds:[],cyclic:true,message:'El grafo de dependencias tiene un ciclo; no se calcula la ruta crítica.'};
  const open=items.filter(item=>item.state!=='completed');
  const milestones=open.filter(item=>item.kind==='milestone');
  const last=milestones.sort((a,b)=>(instant(b.due)??0)-(instant(a.due)??0))[0]??open.at(-1);
  if(!last)return {itemIds:[],cyclic:false,message:'No hay actividades abiertas para una ruta crítica.'};
  const duration=(item:TrelloItem)=>{const start=instant(item.start),due=instant(item.due);return start!==null&&due!==null&&due>start?due-start:0;};
  const memo=new Map<string,{length:number;path:string[]}>();
  function longest(id:string):{length:number;path:string[]} {
    const saved=memo.get(id);if(saved)return saved;
    const item=byId.get(id)!;
    if(item.state==='completed'){const empty={length:0,path:[] as string[]};memo.set(id,empty);return empty;}
    let best={length:duration(item),path:[id]};
    for(const dependency of item.planning?.dependencies??[]){
      if(!dependency.itemId||!byId.has(dependency.itemId))continue;
      const previous=longest(dependency.itemId);
      const lag=dependency.lagHours*3_600_000;
      const length=previous.length+lag+duration(item);
      if(length>best.length)best={length,path:[...previous.path,id]};
    }
    memo.set(id,best);return best;
  }
  const best=longest(last.id);
  return {itemIds:[...new Set(best.path)],cyclic:false,message:best.path.length?`Cadena abierta más larga hasta ${last.name}. Usa declaraciones de Trello y desfases; no acredita duración real.`:'Sin cadena de dependencias abiertas hacia el último hito.'};
}

function median(values:number[]) {
  if(!values.length)return 0;
  const sorted=[...values].sort((a,b)=>a-b);
  const mid=Math.floor(sorted.length/2);
  return sorted.length%2?sorted[mid]!:(sorted[mid-1]!+sorted[mid]!)/2;
}

export function teamWorkload(snapshot:TrelloSnapshot,pattern:RegExp,now=new Date()):WorkloadRow[] {
  const metrics=sprintMetrics(snapshot,pattern,now);
  const current=metrics.filter(row=>!row.closed).at(-1)??metrics.at(-1);
  const currentItems=current?active(snapshot).filter(item=>item.labelNames.some(label=>sprintNumber(label,pattern)===current.number)):[];
  const week=now.getTime()+7*86_400_000;
  // Cards without Trello members are owned by the principal declared in their description, counted under that name.
  const key=(name:string)=>name.trim().toLocaleLowerCase('es');
  const memberByName=new Map(snapshot.members.map(member=>[key(member.displayName),member.id]));
  const declaredNames=new Map<string,string>();
  for(const item of active(snapshot))if(!item.memberIds.length&&item.planning?.principal&&!declaredNames.has(key(item.planning.principal)))declaredNames.set(key(item.planning.principal),item.planning.principal.trim());
  const declared=[...declaredNames].filter(([name])=>!memberByName.has(name)).map(([name,displayName])=>({id:'principal:'+name,displayName}));
  const owns=(item:TrelloItem,person:{id:string;displayName:string})=>item.memberIds.includes(person.id)
    ||(!item.memberIds.length&&!!item.planning?.principal&&key(item.planning.principal)===key(person.displayName));
  const people=[...snapshot.members,...declared];
  const loads=people.map(person=>active(snapshot).filter(item=>isOpenActivity(item)&&owns(item,person)).length);
  const mid=median(loads);
  return people.map((member,index)=>{
    const open=loads[index]!;
    const assigned=active(snapshot).filter(item=>owns(item,member));
    return {
      memberId:member.id,displayName:member.displayName,open,
      overdue:assigned.filter(item=>isOpenActivity(item)&&instant(item.due)!==null&&instant(item.due)!<now.getTime()).length,
      dueIn7Days:assigned.filter(item=>isOpenActivity(item)&&instant(item.due)!==null&&instant(item.due)!>=now.getTime()&&instant(item.due)!<=week).length,
      completedInCurrentSprint:currentItems.filter(item=>item.state==='completed'&&owns(item,member)).length,
      overloaded:mid>0&&open>=2*mid,
    };
  }).sort((a,b)=>b.open-a.open||a.displayName.localeCompare(b.displayName));
}

export function burndown(snapshot:TrelloSnapshot,sprint:SprintMetric,pattern:RegExp) {
  const items=active(snapshot).filter(item=>item.kind==='activity'&&item.labelNames.some(label=>sprintNumber(label,pattern)===sprint.number));
  return {planned:sprint.planned,remaining:items.filter(item=>item.state!=='completed').length,completedDeclared:sprint.completedDeclared};
}

// Remaining open activities of each sprint per day, from the last saved reading of each day.
export function burndownHistory(readings:{day:string;data:TrelloSnapshot}[],sprint:number,pattern:RegExp) {
  return readings.map(({day,data})=>{
    const items=active(data).filter(item=>item.kind==='activity'&&item.labelNames.some(label=>sprintNumber(label,pattern)===sprint));
    return {day,planned:items.length,remaining:items.filter(item=>item.state!=='completed').length};
  }).filter(row=>row.planned>0);
}
