import assert from 'node:assert/strict';
import test from 'node:test';
import { metricsBlock, readMetrics } from '../src/service/ui/metrics.ts';

const note = (body: string) => ({id:'pd-m1',several:false,...readMetrics(body)});

test('a metric shows its goal, and each value with its day and author', () => {
  const body = `## 人が読む前提の比率
目標: 型を付けられる場所の1%以下
- Writebook | 0.8% (7 / 887) | 2027-01-01 | claude-types
- Campfire
## バグ検出率`;
  const {metrics,unread} = readMetrics(body);
  assert.deepEqual(unread,[]);
  assert.deepEqual(metrics.map(m=>[m.name,m.goal,m.values.length]),[['人が読む前提の比率','型を付けられる場所の1%以下',2],['バグ検出率','',0]]);
  const html = metricsBlock(note(body));
  assert.match(html,/目標 型を付けられる場所の1%以下/);
  assert.match(html,/Writebook<\/span><strong>0\.8% \(7 \/ 887\)<\/strong><small>2027-01-01 · claude-types/);
  // Not measured is not zero, for one app and for a whole metric.
  assert.match(html,/Campfire<\/span><strong class="none">未計測/);
  assert.match(html,/バグ検出率<\/b><span class="aim">目標未設定<\/span>\s*<ul><li><span><\/span><strong class="none">未計測/);
});

test('a measured zero stays a value', () => {
  assert.match(metricsBlock(note('## Wrong types\n- All | 0 | 2027-01-01 | dev')),/<strong>0<\/strong>/);
});

test('a value without a real day or an author is named, never shown as measured', () => {
  for (const line of ['- App | 3','- App | 3 | 2027-02-30 | dev','- App | 3 | yesterday | dev','- App | 3 | 2027-01-01','- App | 3 | 2027-01-01 | dev | more','- App |  | 2027-01-01 | dev','free text']) {
    const {metrics,unread} = readMetrics('## Name\n'+line);
    assert.deepEqual([metrics[0]!.values,unread],[[],[line]],line);
  }
  assert.deepEqual(readMetrics('- App | 3 | 2027-01-01 | dev').unread.length,1,'a value needs a metric');
  const html = metricsBlock(note('## Name\n<script>x</script>'));
  assert.match(html,/読み込めない行が1行/);
  assert.doesNotMatch(html,/<script>/);
});

test('no note leaves no text', () => {
  assert.equal(metricsBlock(null),'');
  assert.equal(metricsBlock(note('\n')),'');
});
