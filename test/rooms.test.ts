import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { readFileSync } from 'node:fs';
import { roomSession } from '../src/records/rooms/rooms.ts';
import type { SqlStatement } from '../src/records/store/sql.ts';

function setup(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(readFileSync(new URL('../migrations/agent-rooms.sql', import.meta.url), 'utf8'));
  db.exec(readFileSync(new URL("../migrations/team-retirement.sql", import.meta.url), "utf8"));
  db.exec(`
    INSERT INTO agent_tags(id,project,name,kind) VALUES
      (1,'p','lead','claude'),(2,'p','dev','codex'),(3,'p','review','grok'),
      (4,'p','outside','codex'),(5,'q','dev','codex');
    INSERT INTO room_members VALUES ('p','work',1),('p','work',2),('p','work',3),('q','work',5);
  `);
  const session = (id: number) => roomSession({
    async batch(statements: readonly SqlStatement[]) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const results = statements.map(({ sql, params }) => ({ rows: db.prepare(sql).all(...params) }));
        db.exec('COMMIT');
        return results;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  }, id, () => 123);
  return { db, session };
}

const notice = { room: 'work', body: 'Review the patch', urgency: 'now' as const, mentions: [2, 2] };
const empty = { unread: 0, urgent: 0, other: 0, next: 'continue' };

test('check updates presence without consuming notices or exposing bodies', async t => {
  const { db, session } = setup(t);
  const { message: id } = await session(1).send(notice);
  const counts = await session(2).check('working');
  assert.deepEqual(counts, { unread: 1, urgent: 1, other: 0, next: 'read' });
  assert.ok(Buffer.byteLength(JSON.stringify(counts)) <= 200);
  assert.deepEqual(await session(2).check(), counts);
  assert.deepEqual({ ...db.prepare('SELECT status,last_check FROM agent_tags WHERE id=2').get() },
    { status: 'working', last_check: 123 });
  assert.deepEqual(await session(1).check(), empty);
  assert.deepEqual(await session(3).check(), { ...empty, other: 1 });
  assert.deepEqual((await session(3).inbox()).messages, []);
  assert.deepEqual(await session(5).check(), empty);
  const [message] = (await session(2).inbox()).messages;
  assert.equal(message.id, id);
  assert.equal(message.writer, 'lead');
  assert.ok('body' in message);
  assert.equal(message.body, notice.body);
  assert.deepEqual(await session(2).check(), empty);
  assert.equal(db.prepare('SELECT reader FROM room_delivery WHERE read_at=123').get()?.reader, 2);
});

test('only the returned page for this recipient is marked read', async t => {
  const { session } = setup(t);
  for (let i = 0; i < 26; i++) await session(1).send({ ...notice, mentions: [2,3], urgency: 'break' });
  const page = await session(2).inbox();
  assert.equal(page.messages.length, 25);
  assert.equal(page.next, "read");
  assert.deepEqual(await session(2).check(), { ...empty, unread: 1 });
  assert.deepEqual(await session(2).check(undefined,undefined,{at_break:true}), { ...empty, unread: 1, next: "read" });
  assert.equal(((await session(2).inbox()).messages)[0].id, 26);
  assert.deepEqual((await session(2).inbox()).messages, []);
  assert.equal((await session(3).check()).unread, 26);
});

test('invalid membership rolls back the entire send', async t => {
  const { db, session } = setup(t);
  for (const id of [4,5,6]) {
    await assert.rejects(session(1).send({ ...notice, mentions: [2,id] }), /FOREIGN KEY/);
  }
  await assert.rejects(session(4).send(notice), /FOREIGN KEY/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM room_messages').get()?.n, 0);
  assert.deepEqual(await session(2).check(), empty);
});
