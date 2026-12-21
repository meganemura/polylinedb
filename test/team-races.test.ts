// Team writes against competing changes and lost responses on local SQLite.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initializeStore, openStore } from '../src/local-store/index.ts';
import { canonicalSnapshot } from '../src/records/persistence/persistence.ts';
import { runTeamRaces } from './fixtures/team-races.ts';

test('a team write that loses a race changes nothing, a retry applies once, and context pages every issue', async t => {
  const root = mkdtempSync(join(tmpdir(), 'pd-team-races-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const location = { directory: join(root, 'store') };
  initializeStore(location);
  const store = openStore(location);
  t.after(() => store.close());
  assert.ok((await runTeamRaces(store.db, 'pd')).length >= 20);
  // Everything these writes left behind is a store that exports and restores exactly.
  const snapshot = store.exportSnapshot();
  const copy = { directory: join(root, 'copy') };
  initializeStore(copy);
  const restored = openStore(copy);
  t.after(() => restored.close());
  restored.importSnapshot(snapshot);
  assert.equal(canonicalSnapshot(restored.exportSnapshot()), canonicalSnapshot(snapshot));
});
