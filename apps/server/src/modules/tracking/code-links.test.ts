import {describe,expect,it} from 'vitest';
import type {GitHubSnapshot,TrelloItem,TrelloSnapshot} from '@dev-project-agent/contracts';
import {codeEvidenceFindings,collectCodeActivityLinks,matchActivityRefs} from './code-links.js';

const planning=(wbs:string)=>({description:'',wbs,principal:null,dependencyDeclaration:'none' as const,dependencies:[],checklists:[]});
const item=(id:string,wbs:string,extra:Partial<TrelloItem>={}):TrelloItem=>({
  id,name:`Activity ${wbs}`,listId:'b'.repeat(24),kind:'activity',state:'pending',labelNames:['PENDIENTE'],
  start:'2026-10-01T13:00:00.000Z',due:'2026-10-10T22:00:00.000Z',dueComplete:false,archived:false,memberIds:[],qualityIssues:[],planning:planning(wbs),...extra,
});
const snapshot=(items:TrelloItem[]):TrelloSnapshot=>({board:{id:'a'.repeat(24),name:'Board'},lists:[],members:[],items});
const github=(commits:GitHubSnapshot['commits'],branches:GitHubSnapshot['branches']=[]):GitHubSnapshot=>({
  repository:{owner:'o',name:'r',defaultBranch:'develop'},branch:'develop',head:'a'.repeat(40),base:null,branches,commits,files:[],comparison:'ahead',limitations:[],
});

describe('code activity references', () => {
  it('matches existing WBS in branch names and commit messages and ignores unknown numbers', () => {
    const board=snapshot([item('d'.repeat(24),'3.6')]);
    expect(matchActivityRefs('feature/3.6-auth',board).itemId).toBe('d'.repeat(24));
    expect(matchActivityRefs('[3.6] fix login',board).itemId).toBe('d'.repeat(24));
    expect(matchActivityRefs('#3.6',board).itemId).toBe('d'.repeat(24));
    expect(matchActivityRefs('3.6',board).itemId).toBe('d'.repeat(24));
    expect(matchActivityRefs('feature/3.61-other',board).itemId).toBeNull();
    expect(matchActivityRefs('work on 9.9',board).itemId).toBeNull();
  });
  it('matches a card id or short link and reports ambiguous duplicate WBS', () => {
    const id='c'.repeat(24);
    const board=snapshot([item(id,'3.6',{shortLink:'Ab12Cd34'}),item('e'.repeat(24),'3.6')]);
    expect(matchActivityRefs(`Mentions ${id}`,snapshot([item(id,'1.1')])).itemId).toBe(id);
    expect(matchActivityRefs('https://trello.com/c/Ab12Cd34/title',snapshot([item(id,'1.1',{shortLink:'Ab12Cd34'})])).itemId).toBe(id);
    expect(matchActivityRefs('[3.6] change',board).ambiguous).toBe(true);
    expect(matchActivityRefs('[3.6] change',board).itemId).toBeNull();
  });
  it('collects unambiguous links and findings; empty labels disable completed_without_code', () => {
    const card=item('d'.repeat(24),'3.6',{state:'completed',dueComplete:true,labelNames:['COMPLETADA','ENTREGABLE']});
    const pending=item('e'.repeat(24),'3.7');
    const board=snapshot([card,pending]);
    const data=github([{sha:'b'.repeat(40),message:'[3.7] start work',author:'Ada',committedAt:'2026-11-24T12:00:00.000Z'}],[{name:'feature/3.7-api',sha:'b'.repeat(40)}]);
    const {links,ambiguous}=collectCodeActivityLinks(board,data);
    expect(ambiguous).toEqual([]);
    expect(links.some(link=>link.itemId===pending.id&&link.sourceKind==='commit')).toBe(true);
    const now=new Date('2026-11-25T12:00:00.000Z');
    expect(codeEvidenceFindings(board,links,{codeEvidenceLabels:[],codeProgressDays:7},now).some(row=>row.code==='completed_without_code')).toBe(false);
    const findings=codeEvidenceFindings(board,links,{codeEvidenceLabels:['ENTREGABLE'],codeProgressDays:7},now);
    expect(findings.map(row=>row.code).sort()).toEqual(['code_without_progress','completed_without_code']);
    expect(findings.find(row=>row.code==='completed_without_code')!.message).toMatch(/no se encontró evidencia/i);
    expect(findings.find(row=>row.code==='code_without_progress')!.message).toMatch(/hay actividad de código/i);
  });
});
