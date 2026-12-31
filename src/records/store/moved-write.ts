// Diagnose a rejected mutation from the same snapshot as its write gate.
// Another rename can retire or reclaim the name before a separate read.
import { PolylinedbError } from './errors.ts';
import type { SqlStatement } from './sql.ts';

export function moveObservation(project: string): SqlStatement {
  return {sql:'SELECT project,moved_to FROM project_moves WHERE project=?',params:[project]};
}

export function rejectMovedWrite(move?: Record<string,unknown>) {
  if (move) throw new PolylinedbError('rename_conflict','Project moved during the write. Check the current destination before retrying.',409,
    {from:move.project,to:move.moved_to});
}
