// Routing reads can precede a concurrent rename. The mutation gates test
// project_moves inside the write batch. Diagnose a miss only on failure.
import { PolylinedbError } from './errors.ts';
import { issueQueries } from './issue-queries.ts';
import type { SqlExecutor } from './sql.ts';

export async function rejectMovedWrite(db: SqlExecutor, project: string) {
  const [move] = await db.reads.all(issueQueries.projectMove,{project});
  if (move) throw new PolylinedbError('rename_conflict','Project moved during the write. Retry with the current project.',409,
    {from:project,to:move.moved_to});
}
