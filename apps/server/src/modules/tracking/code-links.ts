import type {GitHubSnapshot,TrelloItem,TrelloSnapshot,TrackingFinding} from '@dev-project-agent/contracts';

export interface CodeActivityLink {
  itemId:string;sourceKind:'commit'|'branch';ref:string;sha:string;observedAt:string|null;author:string|null;
}
export interface CodeLinkMatch {itemId:string|null;ambiguous:boolean;wbs:string|null}

const escape=(value:string)=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const active=(snapshot:TrelloSnapshot)=>snapshot.items.filter(item=>!item.archived&&item.kind!=='reference');

function wbsPattern(wbs:string) {
  return new RegExp(`(^|[^0-9])${escape(wbs)}(?![0-9])`,'i');
}

export function matchActivityRefs(text:string,snapshot:TrelloSnapshot):CodeLinkMatch {
  const items=active(snapshot);
  const byId=items.filter(item=>item.id&&text.toLowerCase().includes(item.id.toLowerCase()));
  if(byId.length===1)return {itemId:byId[0]!.id,ambiguous:false,wbs:byId[0]!.planning?.wbs??null};
  if(byId.length>1)return {itemId:null,ambiguous:true,wbs:null};
  const shorts=items.filter(item=>item.shortLink&&new RegExp(`(?:^|[^a-z0-9])${escape(item.shortLink)}(?:[^a-z0-9]|$)`,'i').test(text));
  if(shorts.length===1)return {itemId:shorts[0]!.id,ambiguous:false,wbs:shorts[0]!.planning?.wbs??null};
  if(shorts.length>1)return {itemId:null,ambiguous:true,wbs:null};
  const wbsValues=[...new Set(items.map(item=>item.planning?.wbs).filter((value):value is string=>!!value))];
  const hits=wbsValues.filter(wbs=>wbsPattern(wbs).test(text));
  if(!hits.length)return {itemId:null,ambiguous:false,wbs:null};
  if(hits.length>1)return {itemId:null,ambiguous:true,wbs:null};
  const wbs=hits[0]!;
  const cards=items.filter(item=>item.planning?.wbs===wbs);
  if(cards.length!==1)return {itemId:null,ambiguous:true,wbs};
  return {itemId:cards[0]!.id,ambiguous:false,wbs};
}

function resolveItem(snapshot:TrelloSnapshot,match:CodeLinkMatch) {
  if(match.ambiguous||!match.itemId)return null;
  return active(snapshot).find(item=>item.id===match.itemId)??null;
}

export function collectCodeActivityLinks(snapshot:TrelloSnapshot,github:GitHubSnapshot|null):{links:CodeActivityLink[];ambiguous:string[]} {
  const links:CodeActivityLink[]=[];const ambiguous=new Set<string>();
  if(!github)return {links,ambiguous:[]};
  const push=(match:CodeLinkMatch,sourceKind:CodeActivityLink['sourceKind'],ref:string,sha:string,observedAt:string|null,author:string|null)=>{
    if(match.ambiguous){ambiguous.add(match.wbs??ref);return;}
    const resolved=resolveItem(snapshot,match);
    if(!resolved)return;
    links.push({itemId:resolved.id,sourceKind,ref:ref.slice(0,500),sha,observedAt,author});
  };
  for(const branch of github.branches)push(matchActivityRefs(branch.name,snapshot),'branch',branch.name,branch.sha,null,null);
  for(const commit of github.commits)push(matchActivityRefs(commit.message,snapshot),'commit',commit.message.split('\n')[0]??commit.message,commit.sha,commit.committedAt,commit.author);
  return {links,ambiguous:[...ambiguous]};
}

export function codeEvidenceFindings(snapshot:TrelloSnapshot,links:CodeActivityLink[],policy:{codeEvidenceLabels:string[];codeProgressDays:number},now:Date):TrackingFinding[] {
  const findings:TrackingFinding[]=[];
  const linked=new Map<string,CodeActivityLink[]>();
  for(const link of links)linked.set(link.itemId,[...(linked.get(link.itemId)??[]),link]);
  const labels=new Set(policy.codeEvidenceLabels.map(label=>label.trim()).filter(Boolean));
  const windowMs=policy.codeProgressDays*86_400_000;
  for(const item of active(snapshot).filter(value=>value.kind==='activity')) {
    const itemLinks=linked.get(item.id)??[];
    const commits=itemLinks.filter(link=>link.sourceKind==='commit');
    if(labels.size&&item.state==='completed'&&item.labelNames.some(label=>labels.has(label))&&!commits.length) {
      findings.push({id:`code:${item.id}:completed_without_code`,itemId:item.id,itemName:item.name,kind:'activity',code:'completed_without_code',attention:'review',
        message:'No se encontró evidencia de código vinculada a esta actividad declarada como completada. El estado de Trello es una declaración del equipo.',
        impact:'not_assessed',evidence:[{field:'state',value:item.state},{field:'labelNames',value:item.labelNames}]});
    }
    const recent=commits.filter(link=>link.observedAt&&Number.isFinite(Date.parse(link.observedAt))&&now.getTime()-Date.parse(link.observedAt)<=windowMs);
    if(item.state==='pending'&&recent.length) {
      findings.push({id:`code:${item.id}:code_without_progress`,itemId:item.id,itemName:item.name,kind:'activity',code:'code_without_progress',attention:'review',
        message:`Hay actividad de código vinculada en los últimos ${policy.codeProgressDays} días mientras la tarjeta permanece pendiente. Eso no acredita avance aceptado.`,
        impact:'not_assessed',evidence:[{field:'state',value:item.state},{field:'commits',value:String(recent.length)}]});
    }
  }
  return findings;
}
