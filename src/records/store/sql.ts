// Names the storage port every record command writes through; adapters supply the database.
import type { Database } from 'solarsql';

export type SqlStatement = { sql: string; params: readonly (string | number | null)[] };
export type SqlExecutor = {
  /** Only set on the current operation when routing found a pre-v15 store. */
  readonly beforeProjectMoves?: boolean;
  reads: Pick<Database, 'all'>;
  batch(statements: readonly SqlStatement[]): Promise<readonly { rows: readonly Record<string, unknown>[] }[]>;
};
