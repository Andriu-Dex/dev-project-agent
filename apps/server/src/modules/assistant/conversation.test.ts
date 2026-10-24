import { describe,it,expect } from 'vitest';
import type { TrelloItem } from '@dev-project-agent/contracts';
import { boundedContext,conversationHistory,matchItems,parseWorkflow,requestedDatesMatch,requestedScheduleMatches } from './conversation.js';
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
