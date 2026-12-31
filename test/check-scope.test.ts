import assert from 'node:assert/strict';
import test from 'node:test';
import { checkScope } from '../scripts/check-scope.ts';

test('limit the short suite to presentation changes across the entire branch',()=>{
  const ui='src/service/ui/panel.ts';
  assert.equal(checkScope([ui,'CHANGELOG.human.md','test/team-ui.test.ts'],'+nav{gap:4px}'),'ui');
  assert.equal(checkScope(['src/faces/index.ts'],'+eyes'),'ui');
  for(const other of ['src/service/ui/writes.ts','src/service/ui/routes.ts','src/service/ui/board.ts','src/service/ui/new.ts','src/service/index.ts','package.json','migrations/table.sql','scripts/check-scope.ts','.github/workflows/check.yml','src/records/rooms/tools.ts']){
    assert.equal(checkScope([ui,other],''),'full');
  }
  for(const patch of ['+import x from "y"','-request.method','+panelPolicy','-script-src','+<form action=','+fetch(url)','-db.batch([])','+POST']){
    assert.equal(checkScope([ui],patch),'full',patch);
  }
  assert.equal(checkScope([],''),'full');
  assert.equal(checkScope(['CHANGELOG.md'],''),'full');
});
