// Exposes the storage contract and record decoding shared by adapters; command dispatch uses the command entry.
export type { SqlExecutor, SqlStatement } from '../store/sql.ts';
export { briefRow, issueCounts, issueRow, commentRow, storedCommentRow, shownCommentRow } from '../store/issue-record.ts';
export { starRow } from '../posts/posts.ts';
export { memoryRow, memorySortKey } from '../memories/memories.ts';
export { claimRow, claimRequestRow } from '../claims/claims.ts';
export { resourceRow } from '../resources/resources.ts';
export type { MemoryCounter, MemoryRequest } from '../memories/memories.ts';
export { issueSortKey } from '../store/issue-id.ts';
export { fields, statuses } from '../../transition/index.ts';
export { SCHEMA_SQL, SCHEMA_VERSION, SCHEMA_V2_SQL, SCHEMA_V3_SQL, SCHEMA_V4_SQL, SCHEMA_V5_SQL, SCHEMA_V6_SQL, SCHEMA_V7_SQL, SCHEMA_V8_SQL, SCHEMA_V9_SQL, SCHEMA_V10_SQL, SCHEMA_V11_SQL, SCHEMA_V12_SQL, SCHEMA_V13_SQL, SCHEMA_V14_SQL, SCHEMA_V15_SQL, SCHEMA_V16_SQL, SCHEMA_STATEMENTS, schemaUpgradeStatements, ROTATE_MEMORY_IDENTITY_SQL } from './schema.ts';
export { canonicalSnapshot, canonicalSnapshotV3, canonicalSnapshotV5, canonicalSnapshotV6, canonicalSnapshotV7, canonicalSnapshotV8, canonicalSnapshotV9, canonicalSnapshotV10, canonicalSnapshotV11, canonicalSnapshotV12, canonicalSnapshotV13, parseSnapshot, convertSnapshotV2, convertSnapshotV3, convertSnapshotV4, convertSnapshotV5, convertSnapshotV6, convertSnapshotV7, convertSnapshotV8, convertSnapshotV9, convertSnapshotV10, convertSnapshotV11, convertSnapshotV12, convertSnapshotV13 } from './snapshot.ts';
export type { Snapshot, SnapshotImport, SnapshotItem, SnapshotHold, Counter, CreateRequest } from './snapshot.ts';
export { itemRow, storedItemColumns } from '../store/issue-items.ts';
export { discoveryRow } from '../store/issue-discoveries.ts';
export { issueKeyRow, projectMoveRow } from '../store/issue-keys.ts';
export { holdRow, roleRequestRow, roleRow, storedHoldColumns } from '../roles/roles.ts';
export type { Hold, HoldReport, Role, RoleRequest } from '../roles/roles.ts';
export { teamWorkStateRow, teamRequestRow, teamKnowledgeRow, teamNotificationRow, teamReadCursorRow, teamOpReceiptRow, teamRequestSortKey, teamKnowledgeSortKey } from '../team/team.ts';
export type { TeamWorkState, TeamRequest, TeamRequestCounter, TeamKnowledge, TeamKnowledgeCounter, TeamNotification, TeamReadCursor, TeamOpReceipt } from '../team/team.ts';
export type { IssueKey, ProjectMove } from '../store/issue-keys.ts';
export type { IssueDiscovery } from '../store/issue-discoveries.ts';
export type { StoredIssue, StoredComment } from '../store/issue-record.ts';
export type { Star } from '../posts/posts.ts';

// Share the worklist predicate with offline reports without exposing the whole query catalog.
import { statements } from '../store/solarsql.generated.ts';
export const projectWorklistIds = statements.dependencyWorklistByProject.replace('SELECT issues.*','SELECT issues.id');
