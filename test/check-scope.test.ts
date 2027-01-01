import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { checkScope, matrix } from '../scripts/check-scope.ts';

const board='src/service/ui/board.ts';
const scope=(before:string,after:string,path=board)=>checkScope([path],()=>[before,after]);

test('classify static rendering without treating nearby words as operations',()=>{
  const label='const body = `<p>access for session_id</p>${escape(name)}`;';
  const css='const styles = `.panel>div:hover { color:red }`;';
  const motion=css.replace(".panel>div:hover","select").replace("}","} @keyframes fade {from{opacity:0}to{opacity:1}}");
  assert.equal(scope(css,motion),"ui");
  for(const file of ['board','rooms','project-picker','outcomes','html','glossary','panel']){
    const path='src/service/ui/'+file+'.ts';
    assert.equal(scope(label,label.replace('access','Access details'),path),'ui',file);
    assert.equal(scope(css,css.replace('red','blue'),path),'ui',file);
  }
  assert.equal(scope("const path='M12 1H36'","const path='M11 1H36'",'src/faces/index.ts'),'ui');
  assert.equal(checkScope([board,'CHANGELOG.human.md','test/team-ui.test.ts'],()=>[label,label.replace('access','help')]),'ui');
  assert.equal(checkScope([board,'changes/face-label.md'],()=>[label,label.replace('access','help')]),'ui');
  assert.equal(checkScope([board,'changes/script.ts'],()=>[label,label.replace('access','help')]),'full');
});

test('verify actual mixed renderer files including nested templates',()=>{
  for(const [file,part] of [['html','In progress</span>'],['rooms','<p>No rooms'],['board','.pulls{margin:16px'],['project-picker','menu-heading">Records'],['outcomes','<small>前回の'],['glossary','<small>Related terms']]){
    const path='src/service/ui/'+file+'.ts';
    const src=readFileSync(new URL('../'+path,import.meta.url),'utf8');
    assert.equal(scope(src,src.replace(part,part.endsWith('px')?'.pulls{margin:20px':part.replace('In progress','Working')+(file==='html'?'':'一覧')),path),'ui',path);
  }
});

test('keep changes to operations and unknown files on the full matrix',()=>{
  const ui="const view='<p>表示</p>';";
  for(const other of ['src/service/ui/writes.ts','src/service/ui/routes.ts','src/service/ui/new.ts','src/service/index.ts','package.json','migrations/table.sql','scripts/check-scope.ts','.github/workflows/check.yml','src/records/rooms/tools.ts']){
    assert.equal(checkScope([board,other],()=>[ui,ui.replace('表示','詳細')]),'full',other);
  }
  for(const code of ['import a from "x";','request.method;','authorize(access);','db.batch([]);',
      'await saveZone(db,project,zone);','if(manage) submit();','fetch(url);','const a="POST";',
      'const policy="script-src";','const sql=`UPDATE roles SET note="<p>test</p>"`;',
      'const a=`<div>${write()}</div>`;','const a=`<form action="/save">`;']){
    assert.equal(scope(ui,ui.replace('表示','詳細')+code),'full',code);
    assert.equal(scope(ui+code,ui),'full',code);
  }
  for(const expr of ['<a href="/one">A</a>','<button name="one">A</button>','<p>${one}</p>',
    'SELECT "<p>one</p>" FROM agents','<script>one</script>']){
    const before='const view=`'+expr+'`;';
    assert.equal(scope(before,before.replace('one','two')),'full',expr);
  }
  for(const source of [
    'db.batch([{sql:"SELECT \'<p>one</p>\' AS body",params:[]}])',
    'const args={params:["<p>one</p>"]}',
    'saveZone(db, project, "<p>one</p>")',
    'const sql="SELECT \'<p>one</p>\' AS body"',
    'const payload="<p>one</p>"; write(payload)',
    'const body="<p>one</p>"; write(body)',
    'const body="<p>one</p>"; db.batch([{sql:"UPDATE notes SET body=?",params:[body]}])',
    'if (access === "<p>one</p>") render()',
  ]) assert.equal(scope(source,source.replace('one','two')),'full',source);
  assert.equal(scope(ui,''),'full');
  assert.equal(scope(ui,ui+'('),'full');
  assert.equal(checkScope([],()=>[ui,ui]),'full');
  assert.equal(checkScope(['CHANGELOG.md'],()=>[ui,ui]),'full');
  assert.equal(checkScope([board],()=>{throw Error('unreadable')}),'full');
});

test('full checks retain every pair and workflow changes also run the UI suite',()=>{
  const ui={os:'ubuntu-24.04',node:'24.22.1',suite:'ui'};
  const full={os:['ubuntu-24.04','ubuntu-26.04'],node:['24.22.1','26.12.1'],suite:['static','unit1','unit2','d1','package']};
  assert.deepEqual(matrix('full'),full);
  assert.deepEqual(matrix('unknown'),full);
  assert.deepEqual(matrix('ui'),{include:[ui]});
  assert.deepEqual(matrix('full',true),{...full,include:[ui]});
});

test('the push entry point accepts new regular notes but keeps mode changes and moves on full checks', t=>{
  const cwd=mkdtempSync(join(tmpdir(),'scope-notes-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const git=(...args:string[])=>execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.com',...args],{cwd});
  const run=()=>{
    const script=fileURLToPath(new URL('../scripts/check-scope.ts',import.meta.url));
    return JSON.parse(execFileSync(process.execPath,[script],{cwd,encoding:'utf8',
      env:{...process.env,GITHUB_EVENT_NAME:'push'}}).slice('matrix='.length));
  };
  git('init','-q');
  mkdirSync(join(cwd,'src/service/ui'),{recursive:true});
  mkdirSync(join(cwd,'changes'));
  const label='const body = `<p>Old</p>`;';
  writeFileSync(join(cwd,board),label);
  git('add',board);git('commit','-qm','Initial');
  git('update-ref','refs/remotes/origin/main','HEAD');
  writeFileSync(join(cwd,board),label.replace('Old','New'));
  writeFileSync(join(cwd,'changes/label.md'),'## People\n\n- New label\n\n## Agents\n\n- Text only\n');
  git('add','.');git('commit','-qm','New label');
  assert.deepEqual(run(),matrix('ui'));
  git('update-index','--chmod=+x','changes/label.md');git('commit','-qm','Executable');
  assert.deepEqual(run(),matrix('full'));
  git('update-index','--chmod=-x','changes/label.md');git('commit','-qm','Regular');
  git('update-ref','refs/remotes/origin/main','HEAD');
  git('mv','changes/label.md','changes/renamed.md');
  writeFileSync(join(cwd,board),label);
  git('add',board);git('commit','-qm','Moved');
  assert.deepEqual(run(),matrix('full'));
});
