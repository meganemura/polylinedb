// Read a consistent SQLite snapshot. No issue bodies, actors or claim proofs leave the store.
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { reportDatabase } from '../src/local-store/index.ts';
export { readyHistory } from '../src/local-store/index.ts';

export function report(file:string, project:string, from:number, until:number, saved:readonly unknown[]=[]) {
  const db = new DatabaseSync(file,{readOnly:true});
  try { db.exec('BEGIN'); return reportDatabase(db,project,from,until,saved); }
  finally { db.close(); }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  const [file,project,from,until,...files]=process.argv.slice(2);
  console.log(JSON.stringify(report(file,project,Number(from),Number(until),files.map(path=>JSON.parse(readFileSync(path,"utf8")))),null,2));
}
