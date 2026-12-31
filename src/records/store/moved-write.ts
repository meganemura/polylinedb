// Diagnose a rejected mutation from the same snapshot as its write gate.
// Another rename can retire or reclaim the name before a separate read.
import { PolylinedbError } from './errors.ts';
import type { SqlExecutor, SqlStatement } from './sql.ts';

export function moveGuard(db: SqlExecutor): string {
  return db.beforeProjectMoves ? "? IS NOT NULL" : "NOT EXISTS(SELECT 1 FROM project_moves WHERE project = ?)";
}

export function moveObservation(db: SqlExecutor, project: string): SqlStatement {
  if (db.beforeProjectMoves) return {sql:"SELECT 1 WHERE 0",params:[]};
  return {sql:'SELECT project,moved_to FROM project_moves WHERE project=?',params:[project]};
}

export function rejectMovedWrite(move?: Record<string,unknown>) {
  if (move) throw new PolylinedbError('rename_conflict','Project moved during the write. Check the current destination before retrying.',409,
    {from:move.project,to:move.moved_to});
}
