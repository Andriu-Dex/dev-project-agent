import {describe,expect,it} from 'vitest';
import {heartbeatStale,workerErrorCode,workerIntervals} from './heartbeats.js';

describe('service heartbeats', () => {
  it('treats a missing or old tick as stale after three intervals', () => {
    const interval=workerIntervals.operations;
    expect(heartbeatStale(null,interval)).toBe(true);
    expect(heartbeatStale(new Date(1_000).toISOString(),interval,1_000+3*interval)).toBe(false);
    expect(heartbeatStale(new Date(1_000).toISOString(),interval,1_001+3*interval)).toBe(true);
  });
  it('keeps worker error codes bounded and never copies free text', () => {
    expect(workerErrorCode({code:'TRELLO_UNAVAILABLE'})).toBe('TRELLO_UNAVAILABLE');
    expect(workerErrorCode({code:'not a secret'})).toBe('WORKER_FAILED');
    expect(workerErrorCode(new Error('smtp://user:pass@host'))).toBe('WORKER_FAILED');
  });
});
