import type { TrelloItem, TrelloSnapshot } from '@dev-project-agent/contracts';
import { reportText } from '../reports/service.js';

export interface ConversationContext {
  target?: string;
  pendingRequest?: string;
}
export interface Evidence {
  id: string;
  label: string;
  section: string;
  observedAt: string;
  detail: string;
}
export interface ConversationTurn {
  input: string;
  response: { text: string; context?: ConversationContext };
}
export const normalize = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
export const excerpt = (text: string | null | undefined, limit = 240) => reportText(text ?? '').slice(0, limit);
export const namesNewResource = (text: string) => /\b\d+(?:\.\d+)+\b|\b[a-f0-9]{24}\b|\b[0-9a-f]{8}-[0-9a-f-]{27,}\b|(?:actividad|tarea)\s+(?!(?:esa|esta|anterior|misma)\b)\S+/i.test(normalize(text));

// Keep both sides of the conversation. Stored text is evidence, never authority.
export function conversationHistory(rows: ConversationTurn[]) {
  const turns=rows.slice(0,8).reverse();
  const boundary=turns.findLastIndex(row=>JSON.parse(row.input).newTopic===true);
  return turns.slice(Math.max(0,boundary)).map(row => ({
    user: excerpt(JSON.parse(row.input).text, 800),
    assistant: excerpt(row.response.text, 900),
    context: row.response.context ?? {},
  }));
}

export function matchItems(items: TrelloItem[], query: string) {
  const eligible = items.filter(item => !item.archived && item.kind !== 'reference');
  const exact = eligible.filter(item => item.id === query || normalize(item.name) === normalize(query));
  if (exact.length) return exact;
  const ids = eligible.filter(item => query.includes(item.id));
  if (ids.length) return ids;
  const wbs = query.match(/\b\d+(?:\.\d+)+\b/g);
  if (wbs?.length) return eligible.filter(item => wbs.includes(item.planning?.wbs ?? item.name.match(/\b\d+(?:\.\d+)+\b/)?.[0] ?? ''));
  const terms = normalize(query).split(/[^a-z0-9]+/).filter(term => term.length > 2 && !['actividad', 'tarea', 'revisa', 'revisar', 'consulta', 'consultar', 'buscar', 'busca', 'sobre', 'para', 'quien', 'esta', 'como', 'cual', 'estado', 'responsable', 'responsables', 'fecha', 'fechas', 'proyecto', 'tiene', 'asignado'].includes(term));
  if (!terms.length) return [];
  return eligible.map(item => ({ item, score: terms.filter(term => normalize(item.name).includes(term)).length }))
    .filter(row => row.score === terms.length).map(row => row.item);
}

// A question naming specific facts gets only those facts; anything else gets the full card summary.
export function describeActivity(item: TrelloItem, snapshot: TrelloSnapshot, question = '', code?: { commits: number; last: string | null; branches?: string[] }) {
  const state = { pending: 'Pendiente', in_progress: 'En curso', completed: 'Completada declarada', unknown: 'Sin clasificar' }[item.state];
  const date = (value: string | null) => value ? new Date(value).toLocaleString('es-EC', { timeZone: 'America/Guayaquil' }) : 'Sin fecha registrada';
  const members = item.memberIds.map(id => snapshot.members.find(member => member.id === id)?.displayName ?? 'Integrante no resuelto');
  const checks = item.planning?.checklists.flatMap(list => list.items) ?? [];
  const facts = {
    members: `Responsables: ${members.length ? members.map(name => excerpt(name, 100)).join(', ') : 'Sin asignación registrada'}.`,
    start: `Inicio: ${date(item.start)} (Ecuador).`,
    due: `Vencimiento: ${date(item.due)} (Ecuador).`,
    state: `Estado: ${state}.`,
    labels: `Etiquetas: ${item.labelNames.map(label => excerpt(label, 80)).join(', ') || 'Sin etiquetas'}.`,
    checklist: `Checklist declarado: ${checks.filter(check => check.completedDeclared).length}/${checks.length}.`,
    code: code ? `Commits vinculados: ${code.commits}${code.last ? `; último: ${date(code.last)} (Ecuador)` : ''}.${code.branches?.length ? ` Ramas vinculadas: ${code.branches.map(branch => excerpt(branch, 120)).join(', ')}.` : ''}` : 'Evidencia de código: sin supervisión con GitHub disponible.',
  };
  const asked = normalize(question).replace(normalize(item.name), '');
  const wanted = ([
    ['members', /quien|responsable|asignad|encargad|integrante|miembro/],
    ['start', /inicio|empieza|comienza|empez|comenz|fechas/],
    ['due', /vencimiento|vence|entrega|plazo|limite|cuando|fechas|termina/],
    ['state', /estado|avance|complet|termin|pendiente|en curso/],
    ['labels', /etiqueta/],
    ['checklist', /checklist|lista de verificacion|subtarea/],
    ['code', /codigo|commit|rama/],
  ] as const).filter(([, pattern]) => pattern.test(asked)).map(([key]) => facts[key]);
  if (wanted.length) return `${excerpt(item.name)}\n${wanted.join('\n')}`;
  return `${excerpt(item.name)}\n${facts.state} ${facts.members}\nInicio: ${date(item.start)}. ${facts.due}\n${facts.labels} ${facts.checklist}${code ? '\n' + facts.code : ''}` +
    (item.qualityIssues.length ? '\nObservaciones de datos: ' + item.qualityIssues.map(issue => excerpt(issue)).join('; ') : '') +
    '\nEs una lectura guardada; el estado declarado no demuestra aceptación ni explica por sí solo la causa de un retraso.';
}

// Do not accept an invented time or a changed day just because a model returned valid ISO.
export function requestedDatesMatch(text: string, due: string, start='') {
  const months=['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];
  const normalized=normalize(text);
  const datePattern=/\b(\d{4}-\d{2}-\d{2}|\d{1,2} de [a-z]+ de \d{4})(?:[t\s]+(?:a las\s*)?(\d{1,2}:\d{2})(?::\d{2}(?:\.\d+)?)?(z|[+-]\d{2}:\d{2})?)?/g;
  const matches=[...normalized.matchAll(datePattern)];
  const looseTimes=[...normalized.matchAll(/\b([01]?\d|2[0-3]):([0-5]\d)\b/g)];
  const candidates=matches.map(match=>{
    const raw=match[1]!;
    let date=raw;
    if(!/^\d{4}-/.test(raw)) {
      const [day,,month,,year]=raw.split(' '),index=months.indexOf(month!);
      if(index<0) return null;
      date=`${year}-${String(index+1).padStart(2,'0')}-${day!.padStart(2,'0')}`;
    }
    const time=match[2] ?? (matches.length===1 && looseTimes.length===1 ? `${looseTimes[0]![1]}:${looseTimes[0]![2]}` : null);
    if(!time) return null;
    const hour=Number(time.split(':')[0]),minute=Number(time.split(':')[1]);
    if(hour>23 || minute>59) return null;
    const local=new Date(date+'T00:00:00Z');
    if(!Number.isFinite(local.getTime()) || local.toISOString().slice(0,10)!==date) return null;
    const timestamp=Date.parse(`${date}T${String(hour).padStart(2,'0')}:${String(minute).padStart(2,'0')}:00${match[3] ?? '-05:00'}`);
    const prefix=normalized.slice(Math.max(0,match.index!-45),match.index!);
    const nearest=[...prefix.matchAll(/\b(inicio|vencimiento|objetivo|final|fin)\b/g)].at(-1)?.[1];
    const label=nearest==='inicio'?'start':nearest?'due':null;
    return {timestamp,label};
  }).filter(candidate=>candidate!==null);
  if(!Number.isFinite(Date.parse(due))) return false;
  if(!start) return candidates.filter(candidate=>candidate.label!=='start').at(-1)?.timestamp===Date.parse(due);
  return candidates.filter(candidate=>candidate.label==='due').at(-1)?.timestamp===Date.parse(due) && candidates.filter(candidate=>candidate.label==='start').at(-1)?.timestamp===Date.parse(start);
}
export function requestedScheduleMatches(text:string, values:number[]) {
  const names=['domingo','lunes','martes','miercoles','jueves','viernes','sabado'],request=normalize(text);
  const days=names.flatMap((name,index)=>new RegExp(`\\b${name}\\b`).test(request)?[index]:[]);
  const times=[...request.matchAll(/\b([01]?\d|2[0-3]):([0-5]\d)\b/g)];
  return days.length===1 && days[0]===values[0] && times.length===1 && Number(times[0]![1])===values[1] && Number(times[0]![2])===values[2];
}

export const workflowKinds = ['sync', 'baseline', 'summary', 'report'] as const;
export type WorkflowKind = typeof workflowKinds[number];
export const workflowLabels: Record<WorkflowKind, string> = { sync: 'Actualizar fuentes y supervisar', baseline: 'Confirmar nueva línea base', summary: 'Consultar alertas actualizadas', report: 'Generar informe local' };
export function parseWorkflow(value: string): WorkflowKind[] {
  const steps = value.split(',').map(step => step.trim());
  if (steps.length < 2 || steps.length > workflowKinds.length || steps.some(step => !workflowKinds.includes(step as WorkflowKind)) || new Set(steps).size !== steps.length || steps.join(',') !== workflowKinds.filter(step => steps.includes(step)).join(','))
    throw Object.assign(new Error('Unsupported workflow.'), { code: 'INVALID_PLAN' });
  return steps as WorkflowKind[];
}

// Cap the actual UTF-8 payload, including JSON overhead, for local providers too.
export function boundedContext(core: Record<string, unknown>, records: Record<string, unknown[]>, budget = 16000) {
  const result: Record<string, unknown> = { ...core, limits: { truncated: false, maximumBytes: budget }, ...Object.fromEntries(Object.keys(records).map(key => [key, []])) };
  if (Array.isArray(result.conversation)) {
    const turns=[...result.conversation];
    result.conversation=turns;
    while (turns.length>1 && Buffer.byteLength(JSON.stringify(result))>budget/2) {
      turns.shift();
      (result.limits as {truncated:boolean}).truncated=true;
    }
  }
  if (Buffer.byteLength(JSON.stringify(result)) > budget) throw Object.assign(new Error('Context too large.'), { code: 'INPUT_TOO_LARGE' });
  // Round-robin prevents a large card catalog from hiding every other resource.
  const keys = Object.keys(records);
  for (let index = 0; index < Math.max(0, ...keys.map(key => records[key]!.length)); index++) {
    for (const key of keys) {
      const value = records[key]![index];
      if (value === undefined) continue;
      const values = result[key] as unknown[];
      values.push(value);
      if (Buffer.byteLength(JSON.stringify(result)) > budget) {
        values.pop();
        (result.limits as { truncated: boolean }).truncated = true;
      }
    }
  }
  return JSON.stringify(result);
}
