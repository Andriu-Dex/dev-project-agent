import { describe,it,expect } from 'vitest';
import type { TrelloItem } from '@dev-project-agent/contracts';
import { boundedContext,conversationHistory,describeActivity,matchItems,parseWorkflow,requestedDatesMatch,requestedScheduleMatches } from './conversation.js';
import { basicPlan,parseAssistantPlan } from './planning.js';

const item=(id:string,name:string):TrelloItem=>({id,name,listId:'phase',kind:'activity',state:'pending',labelNames:[],start:null,due:null,dueComplete:false,archived:false,memberIds:[],qualityIssues:[]});
describe('Conversation interpretation boundaries',()=>{
  it.each([
    ['¿Quién es responsable?', 'activity'],
    ['¿Y su vencimiento?', 'activity'],
    ['Ver reportes', 'reports'],
    ['Genera un informe', 'report'],
    ['Genera un informe de retrasos', 'report'],
    ['Genera informe y después actualiza fuentes', 'clarify'],
    ['Actualiza fuentes, revisa alertas y genera un informe', 'workflow'],
    ['Actualiza fuentes, genera informe y aprueba las propuestas', 'clarify'],
    ['Borra el proyecto y genera el informe', 'clarify'],
    ['Mueve la actividad al viernes', 'clarify'],
    ['Confirma una nueva línea base', 'baseline'],
    ['Actualiza fuentes, confirma la línea base y genera un informe', 'workflow'],
    ['Explícame qué puedes hacer con esto extraño', 'clarify'],
  ])('interprets %s without silently granting unsupported operations',(text,intent)=>{
    expect(basicPlan(text,'focus').intent).toBe(intent);
  });
  it('keeps duplicate WBS matches ambiguous and supports an explicit id selection',()=>{
    const items=[item('first','3.7 Auditoría'),item('second','3.7 Auditoría alternativa'),{...item('hidden','3.7 Archivada'),archived:true}];
    expect(matchItems(items,'Revisa actividad 3.7')).toHaveLength(2);
    expect(matchItems(items,'Revisa actividad 3.7 [Actividad: second]').map(row=>row.id)).toEqual(['second']);
    expect(matchItems(items,'auditoria alternativa').map(row=>row.id)).toEqual(['second']);
  });
  it('includes both sides of the conversation and respects an explicit topic boundary',()=>{
    const turn=(text:string,newTopic=false)=>({input:JSON.stringify({text,newTopic}),response:{text:'Respuesta a '+text,context:{target:text}}});
    const history=conversationHistory([turn('followup'),turn('new',true),turn('old')]);
    expect(history.map(row=>row.user)).toEqual(['new','followup']);
    expect(history[0]?.assistant).toBe('Respuesta a new');
    expect(history[1]?.context.target).toBe('followup');
  });
  it('budgets UTF-8 bytes, preserves resource diversity, and explicitly marks omissions',()=>{
    const records={cards:Array.from({length:500},(_,id)=>({id,name:'á'.repeat(150)})),members:[{id:'member'}],proposals:[{id:'proposal'}],code:[{id:'analysis'}],executions:[{id:'execution'}]};
    const json=boundedContext({request:'Consulta',conversation:[]},records,2400), context=JSON.parse(json);
    expect(Buffer.byteLength(json)).toBeLessThanOrEqual(2400);
    expect(context.limits.truncated).toBe(true);
    expect(context.members).toEqual(records.members);
    expect(context.code).toEqual(records.code);
    expect(context.cards.length).toBeGreaterThan(0);
    expect(context.cards.length).toBeLessThan(500);
  });
  it.each(['sync,execute','report,sync','sync,sync','sync','sync,summary,report,report'])('rejects a dangerous or ambiguous workflow %s',value=>expect(()=>parseWorkflow(value)).toThrow());
  it('requires an explicit schedule day and hour instead of accepting model defaults',()=>{
    expect(requestedScheduleMatches('viernes a las 18:00',[5,18,0])).toBe(true);
    expect(requestedScheduleMatches('viernes',[5,18,0])).toBe(false);
    expect(requestedScheduleMatches('viernes a las 18:00',[4,18,0])).toBe(false);
    expect(requestedScheduleMatches('viernes o sábado a las 18:00',[5,18,0])).toBe(false);
  });
  it('rejects fabricated tools and extra model fields',()=>{
    const plan={intent:'activity',target:'id',value:'',date:'',start:'',section:'planning'};
    expect(parseAssistantPlan(plan).intent).toBe('activity');
    expect(()=>parseAssistantPlan({...plan,command:'shell'})).toThrow();
    expect(()=>parseAssistantPlan({...plan,intent:'run_shell'})).toThrow();
  });
  it.each([
    ['Mueve al viernes','2026-11-06T23:00:00Z','',false],
    ['Vencimiento 2026-11-04','2026-11-04T23:00:00Z','',false],
    ['Vencimiento 2026-11-04 18:00','2026-11-04T23:00:00Z','',true],
    ['Vencimiento 4 de noviembre de 2026 a las 18:00','2026-11-04T23:00:00Z','',true],
    ['Vencimiento 2026-11-04 18:00','2026-11-05T23:00:00Z','',false],
    ['Vencimiento 2026-11-04 18:00','2026-11-04T22:00:00Z','',false],
    ['Vencimiento 2026-02-30 18:00','2026-03-02T23:00:00Z','',false],
    ['Vencimiento 2026-11-04T18:00Z','2026-11-04T18:00:00Z','',true],
    ['Vencimiento 2026-11-04\nAclaración del usuario: a las 18:00','2026-11-04T23:00:00Z','',true],
    ['Inicio 2026-11-03 08:00, vencimiento 2026-11-04 18:00','2026-11-04T23:00:00Z','2026-11-03T13:00:00Z',true],
    ['Inicio 2026-11-03 08:00, vencimiento 2026-11-04 18:00','2026-11-03T13:00:00Z','2026-11-04T23:00:00Z',false],
  ])('requires the exact explicit date and time: %s',(text,due,start,expected)=>expect(requestedDatesMatch(text,due,start)).toBe(expected));
});

describe('Focused activity answers',()=>{
  const card={...item('card','3.7 Desarrollo de auditoría'),memberIds:['m1'],due:'2026-10-15T22:00:00.000Z',labelNames:['COMPLETADA'],state:'completed' as const};
  const snapshot={members:[{id:'m1',displayName:'Gabriel Llerena'}]} as never;
  it('answers only the requested fact',()=>{
    const text=describeActivity(card,snapshot,'¿Quién es responsable?');
    expect(text).toContain('Responsables: Gabriel Llerena.');
    expect(text).not.toMatch(/Vencimiento|Etiquetas|Checklist|lectura guardada/);
    expect(describeActivity(card,snapshot,'¿Cuándo vence?')).toMatch(/^[^\n]+\nVencimiento: [^\n]+$/);
  });
  it('keeps the full summary for general questions and ignores words inside the card name',()=>{
    expect(describeActivity(card,snapshot,'Revisa la actividad 3.7')).toContain('Checklist declarado');
    expect(describeActivity({...card,name:'6.3 Entrega final'},snapshot,'6.3 Entrega final')).toContain('Checklist declarado');
  });
});

describe('Extended assistant planning',()=>{
  it('orders a sequence that includes a new baseline and rejects unknown or reordered steps',()=>{
    expect(basicPlan('Actualiza fuentes, confirma la línea base, revisa alertas y genera un informe').value).toBe('sync,baseline,summary,report');
    expect(parseWorkflow('sync,baseline,summary,report')).toEqual(['sync','baseline','summary','report']);
    expect(()=>parseWorkflow('baseline,sync')).toThrow();
    expect(()=>parseWorkflow('sync,approve')).toThrow();
  });
  it('reports why a model plan was rejected without keeping its text',()=>{
    expect(()=>parseAssistantPlan({intent:'activity',target:'',value:'',date:'',start:'',section:'planning',answer:'x'})).toThrow(expect.objectContaining({code:'INVALID_PLAN',reason:'field_count'}));
    expect(()=>parseAssistantPlan({intent:'delete',target:'',value:'',date:'',start:'',section:'planning'})).toThrow(expect.objectContaining({reason:'intent'}));
    expect(parseAssistantPlan({intent:'explain',target:'',value:'',date:'',start:'',section:'planning'}).intent).toBe('explain');
  });
});
