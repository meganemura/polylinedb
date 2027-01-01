// Exercise project isolation, UTC boundaries and overlapping asks on a disposable store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readyHistory, report } from '../scripts/flow-report.ts';

test('flow report counts completed intervals, joins overlapping asks and keeps issue evidence',t=>{
  const dir=mkdtempSync(join(tmpdir(),'flow-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'store.db');
  const db=new DatabaseSync(file);
  db.exec(`
    CREATE TABLE issues(id,project,created_at,closed_at,status,labels_json,sort_key,tool,type,priority);
    CREATE TABLE memory_store_identity(singleton,incarnation);
    INSERT INTO memory_store_identity VALUES(1,'current');
    CREATE TABLE issue_claims(issue_id TEXT PRIMARY KEY,incarnation,released_at,expires_at);
    CREATE TABLE claim_requests(issue_id,created_at,outcome,generation,revision,incarnation DEFAULT 'current',session_id DEFAULT 'private-session',actor DEFAULT 'private-actor');
    CREATE TABLE issue_items(issue_id,kind,state,created_at,resolved_at);
    CREATE TABLE dependencies(dependent_id,blocker_id);
    INSERT INTO issues VALUES
      ('owner-only','test',datetime(0,'unixepoch'),datetime(3610,'unixepoch'),'closed','["my-task"]','z','my','task',1),
      ('a','test',datetime(0,'unixepoch'),datetime(3600,'unixepoch'),'closed','[]','a','t','task',1),
      ('b','test',datetime(50,'unixepoch'),datetime(7200,'unixepoch'),'closed','[]','b','t','task',1),
      ('c','test',datetime(60,'unixepoch'),NULL,'open','[]','c','t','task',1),
      ('d','test',datetime(60,'unixepoch'),NULL,'open','[]','d','t','task',1),
      ('e','other',datetime(0,'unixepoch'),NULL,'open','[]','e','t','task',1);
    INSERT INTO claim_requests(issue_id,created_at,outcome,generation,revision) VALUES ('owner-only',101,'acquired',1,1),('owner-only',111,'released',1,2),('owner-only',115,'acquired',2,1),('a',100,'acquired',1,1),('a',150,'released',1,2),
      ('a',230,'acquired',2,1),('b',250,'acquired',1,1),('e',180,'acquired',1,1);
    INSERT INTO issue_items VALUES
      ('owner-only','ask','open',datetime(130,'unixepoch'),NULL),
      ('d','ask','answered',datetime(45,'unixepoch'),datetime(250,'unixepoch')),
      ('d','ask','answered',datetime(125,'unixepoch'),datetime(225,'unixepoch')),
      ('d','ask','open',datetime(7150,'unixepoch'),NULL);
  `);
  db.close();
  const r=report(file,'test',100,7200,[{project:'test',ready_snapshot:{observed:300,count:2,ids:['owner-only','c']}}]);
  assert.deepEqual(r.ready_history,[{observed:300,count:1,ids:['c']}]);
  assert.ok(!JSON.stringify(r).includes('owner-only'));
  assert.deepEqual(r.closed_hours,[{hour:3600,count:1,ids:['a']}]);
  assert.equal(r.create_to_first_claim.median_seconds,150);
  assert.equal(r.create_to_first_claim.p90_seconds,200);
  assert.deepEqual(r.release_to_reclaim.samples,[{id:'a',seconds:80}]);
  assert.equal(r.first_claim_to_close.median_seconds,3500);
  assert.equal(r.ask_wait.total_issue_seconds,200);
  assert.deepEqual(r.ready_snapshot.ids,['c']);
  assert.deepEqual(r.ready_claims.never_claimed,['c']);
  assert.deepEqual(r.reclaim_by_session.same_session.samples,r.release_to_reclaim.samples);
  const update=new DatabaseSync(file);
  update.exec(`
    INSERT INTO claim_requests(issue_id,created_at,outcome,generation,revision,incarnation,session_id) VALUES
      ('a',240,'released',2,2,'current','private-session'),
      ('a',240,'acquired',3,3,'current','other-session'),
      ('a',250,'released',3,4,'current','other-session'),
      ('a',260,'acquired',4,5,'restored','third-session'),
      ('b',275,'released',1,2,'current','private-session'),
      ('b',285,'acquired',3,4,'current','other-session');
    INSERT INTO claim_requests VALUES
      ('c',205,'acquired',1,1,'current','private-session','private-actor'),
      ('c',247,'released',1,2,'current','private-session','private-actor'),
      ('c',252,'acquired',2,3,'current','private-session','different-actor');
  `);
  const split=report(file,'test',200,300);
  assert.deepEqual(split.reclaim_by_session.same_session.samples,[{id:'a',seconds:80}]);
  assert.deepEqual(split.reclaim_by_session.new_session.samples,[{id:'a',seconds:0},{id:'c',seconds:5}]);
  assert.equal(split.release_to_reclaim.count,3);
  assert.doesNotMatch(JSON.stringify(split),/private-session|other-session|third-session|private-actor|different-actor/);
  update.exec(`
    INSERT INTO issues SELECT value,'test',datetime(100,'unixepoch'),NULL,'open','[]',value,'t','task',1
      FROM json_each('["f","g","h","i","j"]');
    INSERT INTO issue_claims VALUES
      ('d','current',20,200),('e','current',30,300),('f','current',NULL,unixepoch()+3600),
      ('g','current',NULL,500),('h','old',200,300),('i','current',900,1200),('j','current',700,1200);
  `);
  update.close();
  assert.deepEqual(report(file,'test',200,300).ready_claims,{
    active:['f'],never_claimed:['c'],invalidated:['h'],expired:['g'],
    released:[{id:'j',released_at:700},{id:'i',released_at:900}],
  });
  assert.equal(report(file,'test',200,240).release_to_reclaim.count,1);
  assert.equal(report(file,'none',100,7200).create_to_first_claim.p90_seconds,null);
  assert.throws(()=>report(file,'test',100,100));
});

test('ready history retains only actual snapshots within the window and rejects ambiguity',()=>{
  const sample=(observed:number,ids:string[])=>({project:'test',ready_snapshot:{observed,count:ids.length,ids},extra:'ignore'});
  const history=(...samples:unknown[])=>readyHistory('test',100,200,samples);
  assert.deepEqual(history(),[]);
  assert.deepEqual(history(sample(199,[]),sample(99,['old']),sample(100,['b','a']),sample(100,['a','b']),sample(200,['late'])),
    [{observed:100,count:2,ids:['a','b']},{observed:199,count:0,ids:[]}]);
  assert.throws(()=>history(sample(120,['a']),sample(120,['b'])),/Conflicting/);
  for(const invalid of [null,{},sample(100,['a','a']),sample(100.1,[]),{...sample(100,[]),project:'other'}])
    assert.throws(()=>history(invalid),/saved flow report/);
});
