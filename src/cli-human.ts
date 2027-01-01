// Formats issue and role reads for display; it does not select modes or access storage.
import type { Comment, Field, Hold, Issue, Item, LandOrder, MemoryFreshness, OperationResult, RoleDetail, RunState, TeamSummary } from './records/index.ts';
import { attentionStates, runStates } from './records/index.ts';

type IssueDetails = Extract<OperationResult, { issue: Issue; comments: Comment[] }>;
type IssuePage = Extract<OperationResult, { issues: Issue[] | import("./records/index.ts").BriefIssue[]; next_cursor: string | null }>;
type HumanIssueRead =
  | { command: 'show'; result: IssueDetails }
  | { command: 'list' | 'search'; result: IssuePage };
type HumanRoleRead =
  | { command: 'role_show'; result: RoleDetail }
  | { command: 'role_list'; result: { team: TeamSummary } };
type TerminalContext = {
  stdoutIsTTY: boolean;
  env: Readonly<Record<string, string | undefined>>;
};

const VERSION_FIELDS: readonly Field[] = ['tool', 'project', 'body', 'status', 'type', 'priority', 'labels'];
const BODY_PREVIEW_CODE_POINTS = 40;

function colorAllowed(terminal: TerminalContext): boolean {
  return terminal.stdoutIsTTY
    && !Object.hasOwn(terminal.env, 'NO_COLOR')
    && terminal.env.TERM !== 'dumb';
}

function heading(value: string, color: boolean): string {
  if (!color) return value;
  return '\u001B[1;36m' + value + '\u001B[0m';
}

function visibleText(value: string, preserveLineFeeds: boolean): string {
  let output = '';
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    if (codePoint === undefined) continue;
    if (preserveLineFeeds && codePoint === 0x0a) {
      output += '\n';
    } else if (
      codePoint <= 0x1f
      || (codePoint >= 0x7f && codePoint <= 0x9f)
      || codePoint === 0x2028
      || codePoint === 0x2029
    ) {
      output += '\\u' + codePoint.toString(16).toUpperCase().padStart(4, '0');
    } else {
      output += character;
    }
  }
  return output;
}

function indentedLines(value: string, indentation: number): string {
  const prefix = ' '.repeat(indentation);
  return visibleText(value, true)
    .split('\n')
    .map(line => prefix + line)
    .join('\n');
}

function bodyPreview(value: string): string {
  let prefix = '';
  let scanned = 0;
  let truncated = false;
  for (const character of value) {
    if (scanned === BODY_PREVIEW_CODE_POINTS) {
      truncated = true;
      break;
    }
    scanned += 1;
    prefix += character === '\n' ? ' ' : character;
  }
  return visibleText(prefix, false) + (truncated ? '…' : '');
}

function memoryFreshnessLines(freshness: MemoryFreshness | undefined): string[] {
  if (freshness === undefined) return [];
  const project = visibleText(freshness.project, false);
  switch (freshness.status) {
    case 'current':
      return [`Memory freshness: current · project ${project}`];
    case 'stale':
      return [
        `Memory freshness: stale · project ${project} · ${freshness.reason.replaceAll('_', ' ')}`,
        'Retrieve project memory before acting.',
      ];
    case 'unavailable':
      return [
        `Memory freshness: unavailable · project ${project}`,
        'Retrieve project memory before acting.',
      ];
    default: {
      const unreachable: never = freshness;
      return unreachable;
    }
  }
}

function landsAfter(order: LandOrder): string {
  return 'Lands after: ' + (order.after.length === 0 ? '(none)'
    : order.after.map(entry => visibleText(entry.id, false) + ' (' + visibleText(entry.status, false) + ')').join(', '));
}

function issueMemoryFreshness(result: IssueDetails | IssuePage): MemoryFreshness | undefined {
  if ('memory_freshness' in result && result.memory_freshness !== undefined) return result.memory_freshness;
  return undefined;
}

function renderIssuePage(title: string, result: IssuePage, color: boolean): string {
  const lines = [heading(title, color), ...memoryFreshnessLines(issueMemoryFreshness(result))];
  if (result.issues.length === 0) {
    lines.push(title === 'Issues' ? 'No issues found.' : 'No search matches found.');
  }
  let issueCount = 0;
  for (const issue of result.issues) {
    if (issueCount > 0) lines.push('');
    issueCount += 1;
    if ('title' in issue) {
      lines.push(visibleText([issue.id, issue.status, 'P' + issue.priority, issue.title, issue.claim_holder ?? '', ...issue.labels].join('  ').trim(), false));
      continue;
    }
    lines.push(
      visibleText(issue.id, false)
      + '  ' + visibleText(issue.status, false)
      + '  P' + issue.priority
      + '  ' + visibleText(issue.type, false),
    );
    lines.push(
      '  Project: ' + visibleText(issue.project, false)
      + ' · Tool: ' + visibleText(issue.tool, false),
    );
    const preview = bodyPreview(issue.body);
    lines.push('  Body: ' + (preview === '' ? '(empty)' : preview));
    const order = 'land_order' in result && Array.isArray(result.land_order) ? result.land_order[issueCount - 1] : undefined;
    if (order !== undefined && order.after.length > 0) lines.push('  ' + landsAfter(order));
    for (const match of 'matches' in result ? result.matches.filter(match => match.issue_id === issue.id) : []) {
      const place = match.location === 'body' ? 'body' : 'comment ' + visibleText(match.comment_id, false);
      lines.push('  Matched in ' + place + ': ' + visibleText(match.excerpt, false));
    }
  }
  if (result.next_cursor !== null) {
    lines.push('', 'More results. Use this value with --after.', '  ' + visibleText(result.next_cursor, false));
  } else if (result.issues.length > 0) {
    lines.push('', 'End of results.');
  }
  return lines.join('\n');
}

// An issue with no asks or checks prints no section, so the details read as before.
function itemLines(items: readonly Item[], color: boolean): string[] {
  if (items.length === 0) return [];
  return [heading('Asks and checks', color) + ' (' + items.filter(item => item.state === 'open').length + ' open)', ...items.flatMap(item => [
    '  ' + item.kind + ' ' + item.n + ' · ' + item.state + ' · by ' + visibleText(item.created_by, false)
      + (item.resolved_by === null ? '' : ' · ' + item.state + ' by ' + visibleText(item.resolved_by, false)),
    indentedLines(item.text, 4),
    ...(item.options === null ? [] : ['    options: ' + item.options.map(option => visibleText(option, false) + (option === item.recommended ? ' (recommended)' : '')).join(', ')]),
    ...(item.answer === null ? [] : ['    answer: ' + visibleText(item.answer, false)]),
    ...(item.note === null ? [] : [indentedLines('note: ' + item.note, 4)]),
  ])];
}

function renderIssueDetails(result: IssueDetails, color: boolean): string {
  const issue = result.issue;
  const lines = [
    heading('Issue details', color),
    ...memoryFreshnessLines(issueMemoryFreshness(result)),
    'ID ' + visibleText(issue.id, false),
    'Status ' + visibleText(issue.status, false)
      + (issue.status === 'in_progress' && issue.type !== 'epic' && result.claim.state !== 'active' ? ' (no active claim)' : ''),
    'Priority P' + issue.priority,
    'Type ' + visibleText(issue.type, false),
    'Tool ' + visibleText(issue.tool, false),
    'Project ' + visibleText(issue.project, false),
    'Labels ' + (issue.labels.length === 0
      ? '(none)'
      : issue.labels.map(label => visibleText(label, false)).join(', ')),
    'Versions ' + VERSION_FIELDS.map(field => field + '=' + issue.versions[field]).join(' '),
    'Claim ' + result.claim.state + ' · store incarnation ' + result.claim.store_incarnation,
    ...(typeof result.discovered_from === 'string' ? ['Found while working on ' + visibleText(result.discovered_from, false)] : []),
    ...(result.discovered !== undefined && result.discovered.length > 0 ? ['Found here ' + result.discovered.map(id => visibleText(id, false)).join(', ')] : []),
    ...('land_order' in result && result.land_order !== undefined && !Array.isArray(result.land_order) ? [landsAfter(result.land_order)] : []),
    'Created ' + visibleText(issue.created_at, false) + ' by ' + visibleText(issue.created_by, false),
    'Updated ' + visibleText(issue.updated_at, false) + ' by ' + visibleText(issue.updated_by, false),
    ...(typeof issue.closed_at === 'string' && typeof issue.closed_by === 'string'
      ? ['Closed ' + visibleText(issue.closed_at, false) + ' by ' + visibleText(issue.closed_by, false)] : []),
    heading('Body', color),
    indentedLines(issue.body, 2),
    ...itemLines(result.items ?? [], color),
    heading('Comments', color) + ' (' + result.comments.length + ')',
  ];
  for (const comment of result.comments) {
    lines.push(
      '  ' + visibleText(comment.id, false)
      + ' · ' + visibleText(comment.issue_id, false)
      + ' · ' + visibleText(comment.created_at, false)
      + ' · ' + visibleText(comment.created_by, false)
      + (comment.version === undefined ? '' : ' · version ' + comment.version)
      + (typeof comment.updated_at === 'string' && typeof comment.updated_by === 'string'
        ? ' · edited ' + visibleText(comment.updated_at, false) + ' by ' + visibleText(comment.updated_by, false) : '')
      + (typeof comment.handle === 'string' ? ' · as ' + visibleText(comment.handle, false) : '')
      + (typeof comment.via === 'string' ? ' · via ' + visibleText(comment.via, false) : '')
      + (typeof comment.reply_to === 'string' ? ' · reply to ' + visibleText(comment.reply_to, false) : '')
      + (comment.stars === undefined || comment.stars === 0 ? '' : ' · ' + comment.stars + (comment.stars === 1 ? ' star' : ' stars')),
    );
    lines.push(indentedLines(comment.body, 4));
  }
  return lines.join('\n');
}

// A board column reads straight down, so each cell is padded to the widest value in its own column.
function column(values: readonly string[]): (value: string) => string {
  const width = values.reduce((widest, value) => Math.max(widest, [...value].length), 0);
  return value => value + ' '.repeat(Math.max(0, width - [...value].length));
}

function holderLabel(holder: Hold | null): string {
  if (holder === null) return '(nobody)';
  return visibleText(holder.actor, false) + (holder.agent_label === null ? '' : ' (' + visibleText(holder.agent_label, false) + ')');
}

// The summary carries the store's own clock, so an age never reads the host clock.
function ageSince(observed: number, at: number | null): string {
  if (at === null) return '(never)';
  const seconds = Math.max(0, observed - at);
  if (seconds < 60) return seconds + 's ago';
  if (seconds < 3600) return Math.floor(seconds / 60) + 'm ago';
  if (seconds < 86400) return Math.floor(seconds / 3600) + 'h ago';
  return Math.floor(seconds / 86400) + 'd ago';
}

function reportNote(holder: Hold | null): string {
  if (holder === null) return '-';
  if (holder.report === null) return '(no report)';
  const report = holder.report;
  return report.kind + ': ' + visibleText(report.text, false)
    + (report.waiting_on === null ? '' : ' · waiting on ' + visibleText(report.waiting_on, false));
}

function runNote(runs: Record<RunState, number>): string {
  const named = runStates.filter(state => runs[state] > 0).map(state => runs[state] + ' ' + state);
  return named.length === 0 ? '' : ' · runs ' + named.join(', ');
}

function renderTeamSummary(team: TeamSummary, color: boolean): string {
  const lines = [
    heading('Team', color),
    'Project ' + visibleText(team.project, false) + ' · ' + team.roles.length + (team.roles.length === 1 ? ' role' : ' roles')
      + (team.more ? ' (more roles than this read returns)' : ''),
    'Attention ' + attentionStates.map(state => state + ' ' + team.attention[state]).join(' · '),
  ];
  if (team.roles.length === 0) lines.push('No roles in this project.');
  const cells = team.roles.map(row => [
    row.state,
    visibleText(row.slug, false),
    holderLabel(row.holder),
    row.holder === null ? '-' : 'since ' + visibleText(row.holder.started_at, false),
    ageSince(team.observed_at, row.last_activity),
  ]);
  const columns = [0, 1, 2, 3, 4].map(index => column(cells.map(row => row[index] ?? '')));
  team.roles.forEach((row, index) => {
    lines.push((cells[index] ?? []).map((cell, position) => (columns[position] ?? ((value: string) => value))(cell)).join('  ')
      + '  ' + reportNote(row.holder)
      + ' · open ' + row.owned.open + ' · in progress ' + row.owned.in_progress + ' · claimed ' + row.owned.claimed + runNote(row.runs)
      + (row.reports_to === null ? '' : ' · reports to ' + visibleText(row.reports_to, false)));
  });
  return lines.join('\n');
}

function holdLine(hold: Hold): string {
  return '  ' + visibleText(hold.hold_id, false)
    + ' · ' + holderLabel(hold)
    + ' · session ' + visibleText(hold.session_id, false)
    + ' · started ' + visibleText(hold.started_at, false)
    + (hold.ended_at === null ? ' · open' : ' · ended ' + visibleText(hold.ended_at, false))
    + (hold.end_reason === null ? '' : ' · ' + visibleText(hold.end_reason, false));
}

function renderRoleDetail(result: RoleDetail, color: boolean): string {
  const role = result.role;
  const lines = [
    heading('Role details', color),
    'Project ' + visibleText(role.project, false),
    'Slug ' + visibleText(role.slug, false),
    'Title ' + visibleText(role.title, false),
    'Reports to ' + (role.reports_to === null ? '(none)' : visibleText(role.reports_to, false)),
    'Version ' + role.version,
    'Created ' + visibleText(role.created_at, false) + ' by ' + visibleText(role.created_by, false),
    'Updated ' + visibleText(role.updated_at, false) + ' by ' + visibleText(role.updated_by, false),
    heading('Charter', color),
    indentedLines(role.charter, 2),
    heading('Holder', color),
  ];
  if (result.holder === null) lines.push('  Nobody holds this role.');
  else {
    lines.push(holdLine(result.holder));
    const report = result.holder.report;
    if (report === null) lines.push('    No report yet.');
    else {
      lines.push('    ' + report.kind + ' · reported at ' + report.at
        + (report.next_wake_at === null ? '' : ' · next wake at ' + report.next_wake_at)
        + (report.waiting_on === null ? '' : ' · waiting on ' + visibleText(report.waiting_on, false)));
      lines.push(indentedLines(report.text, 4));
    }
  }
  lines.push(heading('History', color) + ' (' + result.history.length + ')');
  for (const hold of result.history) lines.push(holdLine(hold));
  if (result.next_cursor !== null) lines.push('  More turns. Use this value with --after.', '    ' + visibleText(result.next_cursor, false));
  lines.push(heading('Owned issues', color) + ' (' + result.owned.length
    + (result.owned_more > 0 ? ' shown, ' + result.owned_more + ' more' : '') + ')');
  for (const issue of result.owned) {
    lines.push('  ' + visibleText(issue.id, false)
      + '  ' + visibleText(issue.status, false)
      + '  P' + issue.priority
      + '  ' + bodyPreview(issue.title));
    if (issue.run !== null) {
      lines.push('    run ' + issue.run.state
        + (issue.run.last === null ? '' : ' · ' + issue.run.last.kind + ': ' + bodyPreview(issue.run.last.text)));
    }
  }
  return lines.join('\n');
}

// The CLI adds the line terminator so this formatter stays independent of output streams.
export function renderHumanRoleRead(input: HumanRoleRead, terminal: TerminalContext): string {
  const color = colorAllowed(terminal);
  switch (input.command) {
    case 'role_show':
      return renderRoleDetail(input.result, color);
    case 'role_list':
      return renderTeamSummary(input.result.team, color);
    default: {
      const unreachable: never = input;
      return unreachable;
    }
  }
}

// The CLI adds the line terminator so this formatter stays independent of output streams.
export function renderHumanIssueRead(input: HumanIssueRead, terminal: TerminalContext): string {
  const color = colorAllowed(terminal);
  switch (input.command) {
    case 'show':
      return renderIssueDetails(input.result, color);
    case 'list':
      return renderIssuePage('Issues', input.result, color);
    case 'search':
      return renderIssuePage('Search matches', input.result, color);
    default: {
      const unreachable: never = input;
      return unreachable;
    }
  }
}
