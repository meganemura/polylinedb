// Owns the links that a rename leaves: an old project name to its current name, and each key an issue ever had to its id.
// The operation boundary reads them to resolve what a caller names and to write the keys a caller reads; projects owns the rename.
import { PolylinedbError } from './errors.ts';
import { issueSortKey, parseIssueId } from './issue-id.ts';

/** A project name that a rename moved, and the name its issues and memories moved to. */
export type ProjectMove = { project: string; moved_to: string; moved_at: string; moved_by: string };
/** A key an issue has or had. Only a renamed issue has key rows; an issue without one has its id as its key. */
export type IssueKey = { key: string; issue_id: string; current: boolean };

export function projectMoveRow(row: Record<string, unknown>): ProjectMove {
  const text = (value: unknown) => typeof value === 'string' && value.length > 0 ? value : undefined;
  const move = { project: text(row.project), moved_to: text(row.moved_to), moved_at: text(row.moved_at), moved_by: text(row.moved_by) };
  if (!move.project || !move.moved_to || !move.moved_at || !move.moved_by || move.project === move.moved_to) throw new PolylinedbError('invalid_store', 'Stored project move is invalid', 500);
  return { project: move.project, moved_to: move.moved_to, moved_at: move.moved_at, moved_by: move.moved_by };
}

export function issueKeyRow(row: Record<string, unknown>): IssueKey {
  try {
    const key = parseIssueId(row.key);
    if (row.current !== 0 && row.current !== 1 && row.current !== false && row.current !== true) throw new Error('current');
    return { key, issue_id: parseIssueId(row.issue_id), current: row.current === 1 || row.current === true };
  } catch { throw new PolylinedbError('invalid_store', 'Stored issue key is invalid', 500); }
}

export const compareKeys = (a: string, b: string): number => {
  const left = issueSortKey(a); const right = issueSortKey(b);
  return left < right ? -1 : left > right ? 1 : 0;
};
