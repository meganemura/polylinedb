import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clockTime, compactTime, fullTime } from '../src/service/ui/html.ts';

test('repeated local minutes identify both UTC offsets without lengthening ordinary times', () => {
  const zone = 'America/New_York';
  const first = Date.parse('2026-11-01T05:30:45Z') / 1000;
  for (const [time, offset] of [[first,'-04:00'],[first+3600,'-05:00']] as const) {
    const expected = '01:30 UTC'+offset;
    assert.equal(clockTime(time,zone),expected);
    assert.equal(compactTime(time,zone,first),expected);
    assert.equal(compactTime(time,zone,0),'2026-11-01 '+expected);
    assert.equal(fullTime(time,zone),'2026-11-01 01:30 America/New_York UTC'+offset);
  }
  assert.equal(clockTime(first+7200,zone),'02:30');
  assert.equal(clockTime(first),'14:30');
  assert.equal(clockTime(first,'UTC'),'05:30');
  const half = Date.parse('2026-04-04T14:45:00Z') / 1000;
  assert.equal(clockTime(half,'Australia/Lord_Howe'),'01:45 UTC+11:00');
  assert.equal(clockTime(half+1800,'Australia/Lord_Howe'),'01:45 UTC+10:30');
});
