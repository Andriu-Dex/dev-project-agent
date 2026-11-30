import { describe, expect, it } from 'vitest';
import type { TrackingPolicyResponse, TrelloItem, TrelloSnapshot } from '@dev-project-agent/contracts';
import { parseExplanation, suggestionOptions } from './suggestions.js';

const now = new Date('2026-11-25T15:00:00.000Z');
const card = (id: string, extra: Partial<TrelloItem> = {}): TrelloItem => ({ id, name: 'Actividad ' + id, listId: 'list', kind: 'activity', state: 'in_progress', labelNames: [], start: '2026-11-10T13:00:00.000Z', due: '2026-11-20T22:00:00.000Z', dueComplete: false, archived: false, memberIds: ['m1'], qualityIssues: [], ...extra });
const planning = (dependencies: { itemId: string; relation?: 'finish_start' | 'start_start'; lagHours?: number }[] = [], checks: boolean[] = []) => ({
  description: '', wbs: null, principal: null, dependencyDeclaration: 'provided' as const,
  dependencies: dependencies.map(dependency => ({ wbs: '', relation: dependency.relation ?? 'finish_start', lagHours: dependency.lagHours ?? 0, itemId: dependency.itemId })),
  checklists: [{ id: 'c', name: 'Checklist', items: checks.map((completedDeclared, index) => ({ id: 'i' + index, name: 'Paso', completedDeclared })) }],
});
const snapshot = (items: TrelloItem[]): TrelloSnapshot => ({ items, members: [{ id: 'm1', displayName: 'Ana' }, { id: 'm2', displayName: 'Luis' }] } as unknown as TrelloSnapshot);
const policy = { stateLabels: { COMPLETADA: 'completed', 'EN CURSO': 'in_progress' }, blockedLabels: ['BLOQUEADA'], version: 1 } as unknown as TrackingPolicyResponse;
const byId = (options: ReturnType<typeof suggestionOptions>, id: string) => options.find(option => option.id === id);

describe('Alert suggestion options', () => {
  it('proposes the latest due date that keeps finish-to-start successors in place, respecting lag', () => {
    const late = card('late');
    const successor = card('next', { start: '2026-12-01T13:00:00.000Z', planning: planning([{ itemId: 'late', lagHours: 24 }]) });
    const parallel = card('parallel', { start: '2026-11-26T13:00:00.000Z', planning: planning([{ itemId: 'late', relation: 'start_start' }]) });
    const option = byId(suggestionOptions(snapshot([late, successor, parallel]), late, policy, now), 'dates')!;
    expect(option.change).toEqual({ requestedDue: '2026-11-30T13:00:00.000Z' });
    expect(option.missing).toBeUndefined();
  });
  it('asks for the date instead of inventing one when nothing bounds it or successors already start', () => {
    const late = card('late');
    expect(byId(suggestionOptions(snapshot([late]), late, policy, now), 'dates')).toMatchObject({ missing: expect.any(String) });
    const successor = card('next', { start: '2026-11-24T13:00:00.000Z', planning: planning([{ itemId: 'late' }]) });
    const option = byId(suggestionOptions(snapshot([late, successor]), late, policy, now), 'dates')!;
    expect(option.change).toBeUndefined(); expect(option.missing).toBeTruthy();
  });
  it('offers completion only when the checklist is fully declared and no blocking label is present', () => {
    const done = card('done', { planning: planning([], [true, true]) });
    expect(byId(suggestionOptions(snapshot([done]), done, policy, now), 'state')?.change).toEqual({ requestedChange: { family: 'state', label: 'COMPLETADA' } });
    const partial = card('partial', { planning: planning([], [true, false]) });
    expect(byId(suggestionOptions(snapshot([partial]), partial, policy, now), 'state')).toBeUndefined();
    const blocked = card('blocked', { labelNames: ['BLOQUEADA'], planning: planning([], [true]) });
    expect(byId(suggestionOptions(snapshot([blocked]), blocked, policy, now), 'state')).toBeUndefined();
  });
  it('adds the least loaded member only when they carry less open work than the current responsible', () => {
    const late = card('late'), other = card('other');
    expect(byId(suggestionOptions(snapshot([late, other]), late, policy, now), 'members')?.change).toEqual({ requestedChange: { family: 'members', memberIds: ['m1', 'm2'] } });
    const busy = [card('b1', { memberIds: ['m2'] }), card('b2', { memberIds: ['m2'] })];
    expect(byId(suggestionOptions(snapshot([late, ...busy]), late, policy, now), 'members')).toBeUndefined();
  });
  it('always keeps the plan option and never proposes changes for a completed card', () => {
    const completed = card('done', { state: 'completed' });
    expect(suggestionOptions(snapshot([completed]), completed, policy, now).map(option => option.id)).toEqual(['keep_plan']);
  });
});

describe('Model explanation boundaries', () => {
  const options = suggestionOptions(snapshot([card('late')]), card('late'), policy, now);
  it('accepts only recommendations among the computed options', () => {
    expect(parseExplanation({ summary: 'Resumen', recommendedOption: 'keep_plan', notes: [{ optionId: 'dates', note: 'Si se acuerda fecha' }] }, options).recommendedOption).toBe('keep_plan');
    expect(() => parseExplanation({ summary: 'Resumen', recommendedOption: 'state', notes: [] }, options)).toThrow();
    expect(() => parseExplanation({ summary: 'Resumen', recommendedOption: '', notes: [{ optionId: 'delete', note: 'x' }] }, options)).toThrow();
    expect(() => parseExplanation({ summary: '', recommendedOption: '', notes: [] }, options)).toThrow();
  });
});
