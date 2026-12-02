import {describe,expect,it} from 'vitest';
import type {TrelloItem,TrelloSnapshot} from '@dev-project-agent/contracts';
import {burndownHistory,compileSprintPattern,criticalPath,sprintMetrics,teamWorkload,velocityAndForecast} from './forecast.js';

const pattern=compileSprintPattern('^SPRINT\\s+(\\d+)$')!;
const planning=(deps:TrelloItem['planning'] extends infer T ? T : never)=>({description:'',wbs:null,principal:null,dependencyDeclaration:'provided' as const,dependencies:deps??[],checklists:[]});
const item=(id:string,extra:Partial<TrelloItem>={}):TrelloItem=>({
  id,name:id,listId:'list',kind:'activity',state:'pending',labelNames:[],start:'2026-01-01T00:00:00.000Z',due:'2026-01-08T00:00:00.000Z',
  dueComplete:false,archived:false,memberIds:['m1'],qualityIssues:[],planning:planning([]),...extra,
});
const snapshot=(items:TrelloItem[],members:{id:string;displayName:string;username:string}[]=[{id:'m1',displayName:'Ada',username:'ada'},{id:'m2',displayName:'Bob',username:'bob'}]):TrelloSnapshot=>({
  board:{id:'b',name:'Board'},lists:[{id:'list',name:'Fase',closed:false}],members,items,
});

describe('sprint forecast and workload', () => {
  it('computes velocity from the last closed sprints and withholds a date when data is insufficient', () => {
    const one=snapshot([item('a',{labelNames:['SPRINT 1'],state:'completed',dueComplete:true})]);
    expect(velocityAndForecast(sprintMetrics(one,pattern),3).forecast.insufficient).toBe(true);
    expect(velocityAndForecast(sprintMetrics(one,pattern),3).forecast.message).toBe('Sin datos suficientes para estimar');
    const items=[
      item('s1a',{labelNames:['SPRINT 1'],state:'completed',dueComplete:true}),
      item('s1b',{labelNames:['SPRINT 1'],state:'completed',dueComplete:true}),
      item('s2a',{labelNames:['SPRINT 2'],state:'completed',dueComplete:true}),
      item('s2b',{labelNames:['SPRINT 2'],state:'completed',dueComplete:true}),
      item('s2c',{labelNames:['SPRINT 2'],state:'completed',dueComplete:true}),
      item('s3a',{labelNames:['SPRINT 3'],state:'pending'}),
    ];
    const metrics=sprintMetrics(snapshot(items),pattern,new Date('2026-02-01T00:00:00.000Z'));
    expect(metrics.find(row=>row.number===1)).toMatchObject({planned:2,completedDeclared:2,closed:true,completionRate:100});
    const {velocity,forecast}=velocityAndForecast(metrics,4,new Date('2026-02-01T00:00:00.000Z'));
    expect(velocity).toBe(2.5);
    expect(forecast.insufficient).toBe(false);
    expect(forecast.message).toBe('Estimación');
    expect(forecast.optimistic).toBeTruthy();
    expect(forecast.pessimistic).toBeTruthy();
  });
  it('computes a critical path with lag and skips cyclic graphs', () => {
    const a=item('a',{due:'2026-01-03T00:00:00.000Z',planning:planning([])});
    const b=item('b',{start:'2026-01-04T00:00:00.000Z',due:'2026-01-10T00:00:00.000Z',planning:planning([{wbs:'a',relation:'finish_start',lagHours:24,itemId:'a'}])});
    const mile=item('m',{kind:'milestone',due:'2026-01-20T00:00:00.000Z',planning:planning([{wbs:'b',relation:'finish_start',lagHours:0,itemId:'b'}])});
    expect(criticalPath(snapshot([a,b,mile])).itemIds).toEqual(['a','b','m']);
    const cyclicA=item('a',{planning:planning([{wbs:'b',relation:'finish_start',lagHours:0,itemId:'b'}])});
    const cyclicB=item('b',{planning:planning([{wbs:'a',relation:'finish_start',lagHours:0,itemId:'a'}])});
    expect(criticalPath(snapshot([cyclicA,cyclicB])).cyclic).toBe(true);
  });
  it('flags members whose open load is at least twice the team median', () => {
    const items=[
      item('1',{memberIds:['m1']}),item('2',{memberIds:['m1']}),item('3',{memberIds:['m1']}),item('4',{memberIds:['m1']}),
      item('5',{memberIds:['m2']}),item('6',{memberIds:['m3']}),
    ];
    const members=[{id:'m1',displayName:'Ada',username:'ada'},{id:'m2',displayName:'Bob',username:'bob'},{id:'m3',displayName:'Cy',username:'cy'}];
    const rows=teamWorkload(snapshot(items,members),pattern,new Date('2026-01-02T00:00:00.000Z'));
    expect(rows.find(row=>row.memberId==='m1')?.overloaded).toBe(true);
    expect(rows.find(row=>row.memberId==='m2')).toMatchObject({open:1,overloaded:false});
  });
  it('counts cards without Trello members under the principal declared in their description', () => {
    const owner=(principal:string)=>({...planning([]),principal});
    const items=[item('1',{memberIds:[],planning:owner('Diego Salazar')}),item('2',{memberIds:[],planning:owner('diego salazar ')}),item('3',{memberIds:[],planning:owner('Ada')}),item('4',{memberIds:['m1'],planning:owner('Diego Salazar')})];
    const rows=teamWorkload(snapshot(items,[{id:'m1',displayName:'Ada',username:'ada'}]),pattern,new Date('2026-01-02T00:00:00.000Z'));
    expect(rows).toEqual([expect.objectContaining({memberId:'m1',displayName:'Ada',open:2}),expect.objectContaining({memberId:'principal:diego salazar',displayName:'Diego Salazar',open:2})]);
  });
  it('rebuilds the remaining work of a sprint per day and skips days where the sprint did not exist', () => {
    const open=item('a',{labelNames:['SPRINT 2']}),done=item('a',{labelNames:['SPRINT 2'],state:'completed'});
    const history=burndownHistory([{day:'2026-11-01',data:snapshot([item('x')])},{day:'2026-11-02',data:snapshot([open,item('b',{labelNames:['SPRINT 2']})])},{day:'2026-11-03',data:snapshot([done,item('b',{labelNames:['SPRINT 2']})])}],2,pattern);
    expect(history).toEqual([{day:'2026-11-02',planned:2,remaining:2},{day:'2026-11-03',planned:2,remaining:1}]);
    expect(compileSprintPattern('SPRINT')).toBeNull();
    expect(compileSprintPattern('^(a+)+$')).toBeNull();expect(compileSprintPattern('^(\\d)\\1$')).toBeNull();expect(compileSprintPattern('^SPRINT\\s+(\\d+)$')).not.toBeNull();
    expect(compileSprintPattern('^(a|a)+\\s+(\\d+)$')).toBeNull();expect(compileSprintPattern('^ITERACIÓN\\s*(\\d+)$')!.exec('iteración3')?.[1]).toBe('3');
    expect(compileSprintPattern('^FASE-A_1\\s+(\\d+)$')!.exec('fase-a_1 4')?.[1]).toBe('4');
    const closedSprints=sprintMetrics(snapshot([item('c',{labelNames:['SPRINT 1'],state:'completed'}),item('d',{labelNames:['SPRINT 2'],state:'completed'})]),pattern);
    expect(velocityAndForecast(closedSprints,0).forecast).toMatchObject({insufficient:true,optimistic:null,message:'No hay actividades abiertas por estimar'});
  });
});
