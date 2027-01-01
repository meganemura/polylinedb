/**
 * My tasks: the owner's own list, and the form posts that change a task.
 * The marks that make an issue a task, and who may change one, belong to records/my-tasks. Nothing here reads a live agent or a claim.
 */
import { executeScreenOperation, parseOperation, myTask, myTaskIssues, myTaskLabel, givenAway, projectSummaries, parseDue, parseIssueId, parseTitle, PolylinedbError, taskBody, withDue, type Issue, type MyTask } from '../../records/index.ts';
import type { SqlExecutor } from '../../records/persistence/persistence.ts';
import { canWrite, compactTime, document, escape, hidden, icon, localDay, secondsOf, type Viewer } from './html.ts';
import { messagePage } from './pages.ts';
import { addTaskForm } from './quick-add.ts';
import type { WriteAnswer } from './writes.ts';

export type MyTaskRoute = { kind: 'my'; action: 'add' } | { kind: 'my'; action: 'done' | 'undo' | 'edit' | 'give'; id: string };
const none = { today: 0, stuck: 0 };
const shownDone = 20;
const limit = 200;

const shortDay = (day: string, today: string): string => {
  const [year, month, date] = day.split('-').map(Number);
  return `${day.slice(0, 4) === today.slice(0, 4) ? '' : `${year}/`}${month}/${date}`;
};
const act = (id: string, action: string): string => `/ui/my/${escape(id)}/${action}`;

function editForm(issue: Issue, task: MyTask): string {
  const at = `t-${escape(task.id)}`;
  return `<form method="post" action="${act(task.id, 'edit')}" class="task-edit">${hidden({ 'v.body': issue.versions.body, 'v.labels': issue.versions.labels, 'v.priority': issue.versions.priority })}
    <div class="field"><label for="${at}-title">タスク</label><input id="${at}-title" type="text" name="title" value="${escape(task.title)}" maxlength="200" required autocomplete="off"></div>
    <div class="task-pair"><div class="field"><label for="${at}-due">期限</label><input id="${at}-due" type="date" name="due" value="${task.due ?? ''}"></div>
    <div class="field"><label for="${at}-priority">優先度</label><select id="${at}-priority" name="priority">${priorities.map((word, value) => `<option value="${value}"${value === task.priority ? ' selected' : ''}>${word}</option>`).join('')}</select></div></div>
    <div class="field"><label for="${at}-note">メモ</label><textarea id="${at}-note" name="note" rows="4">${escape(task.note)}</textarea></div>
    <div class="task-pair"><button class="btn sm">保存</button><a class="btn sm ghost" href="${act(task.id, 'give')}">エージェントに渡す</a></div></form>`;
}
const priorities = ['最優先', '高', 'ふつう', '低', 'いつか'] as const;

function row(issue: Issue, today: string, viewer: Viewer, open: string | null): string {
  const task = myTask(issue);
  const write = mayChange(viewer);
  const facts = [task.priority === 2 ? '' : `<span class="task-priority p${task.priority}">${priorities[task.priority] ?? ''}</span>`,
    task.due === null ? '' : `<time datetime="${task.due}">${shortDay(task.due, today)}</time>`,
    task.added_by === null || task.added_by === viewer.actor.id ? '' : `<span>${escape(task.added_by)} が追加</span>`, task.note === '' ? '' : '<span>メモあり</span>'].filter(Boolean).join('');
  const face = `<span class="task-title">${escape(task.title)}</span>${facts === '' ? '' : `<small>${facts}</small>`}`;
  const mark = write ? `<form method="post" action="${act(task.id, 'done')}"><button class="task-done" aria-label="「${escape(task.title)}」を完了にする">${icon('check')}</button></form>` : '';
  const inner = write ? editForm(issue, task) : `<p class="task-note">${escape(task.note === '' ? 'メモはありません。' : task.note)}</p>`;
  return `<li class="task" id="${escape(task.id)}">${mark}<details${open === task.id ? ' open' : ''}><summary>${face}</summary>${inner}</details></li>`;
}

/** Only the person signed in to a page changes a task; the store refuses an agent's post too. */
export const mayChange = (viewer: Viewer): boolean => canWrite(viewer) && viewer.actor.kind === 'human';

const flashes = { added: '追加しました', finished: '完了にしました', reopened: '元に戻しました', saved: '保存しました' } as const;
function flash(url: URL, tasks: readonly Issue[], viewer: Viewer): string {
  for (const [name, words] of Object.entries(flashes)) {
    const found = tasks.find(issue => issue.id === url.searchParams.get(name));
    if (found === undefined) continue;
    const undo = name === 'finished' && mayChange(viewer) ? `<form method="post" action="${act(found.id, 'undo')}"><button class="btn sm ghost">取り消す</button></form>` : '';
    return `<div class="task-flash" role="status"><p>「${escape(myTask(found).title)}」を${words}。</p>${undo}</div>`;
  }
  return '';
}

export async function myTasksPage(db: SqlExecutor, viewer: Viewer, url: URL, open: string | null = null, waiting: readonly Wait[] = []): Promise<string> {
  const [active, finished] = await Promise.all([myTaskIssues(db, 'open', limit), myTaskIssues(db, 'done', shownDone)]);
  const today = localDay(viewer.now, viewer.zone);
  const groups: [string, string, Issue[]][] = [['late', '期限切れ', []], ['now', '今日', []], ['next', 'これから', []], ['', '期限なし', []]];
  for (const issue of active.issues) {
    const { due } = myTask(issue);
    groups[due === null ? 3 : due < today ? 0 : due === today ? 1 : 2]?.[2].push(issue);
  }
  const lists = groups.filter(([, , issues]) => issues.length > 0).map(([tone, name, issues]) =>
    `<section class="tasks ${tone}"><h2>${name} <small>${issues.length}</small></h2><ul>${issues.map(issue => row(issue, today, viewer, open)).join('')}</ul></section>`).join('');
  const past = finished.issues.map(issue => {
    const task = myTask(issue);
    return `<li class="task"><span class="task-title">${escape(task.title)}</span><small>${task.done_at === null ? '' : compactTime(secondsOf(task.done_at), viewer.zone, viewer.now)}</small>${mayChange(viewer) ? `<form method="post" action="${act(task.id, 'undo')}"><button class="btn sm ghost">戻す</button></form>` : ''}</li>`;
  }).join('');
  const body = `<div class="my-tasks"><h1>My tasks <small>${escape(viewer.store ?? '')}</small></h1>${flash(url, [...active.issues, ...finished.issues], viewer)}${mayChange(viewer) ? addTaskForm('page') : ''}${waits(waiting)}
    ${lists || '<p class="task-none">いまあるタスクはありません。</p>'}${active.more ? `<p>先の${limit}件を表示しています。</p>` : ''}
    ${past === '' ? '' : `<details class="tasks-done"${open !== null && finished.issues.some(issue => issue.id === open) ? ' open' : ''}><summary>完了したもの</summary><ul>${past}</ul>${finished.more ? `<p>新しい${shownDone}件を表示しています。</p>` : ''}</details>`}</div>`;
  return document({ title: 'My tasks', viewer, counts: none, tab: 'mine', body });
}

/** The other list the owner acts on: what agents wait for. It carries no count into the menu, which counts the owner's own tasks alone. */
const waits = (items: readonly Wait[]): string => items.length === 0 ? '' : `<section class="tasks waits"><h2>エージェントがあなたを待っています <small>${items.length}</small></h2><ul>${
  items.map(item => `<li class="task"><a href="${escape(item.href)}"><span class="task-title">${escape(item.text)}</span><small>${escape(item.source)}</small></a></li>`).join('')}</ul></section>`;
export type Wait = { href: string; text: string; source: string };

/** Asks which project takes the task. Agents see it from then on and may change it, so it is a page of its own and not one press in the list. */
export async function giveTaskPage(db: SqlExecutor, viewer: Viewer, id: string): Promise<string> {
  const back = '<p><a class="btn ghost" href="/ui/my">My tasks へ</a></p>';
  if (!mayChange(viewer)) return messagePage('エージェントに渡す', '自分のタスクを渡せるのはオーナーだけです。', viewer, none, back);
  const [issue, projects] = await Promise.all([read(db, viewer, parseIssueId(id)), places(db)]);
  const task = myTask(issue);
  if (projects.size === 0) return messagePage('エージェントに渡す', 'まだプロジェクトがありません。', viewer, none, back);
  const body = `<div class="my-tasks"><h1>エージェントに渡す</h1><form method="post" action="${act(task.id, 'give')}" class="task-give">
    <p class="task-title">${escape(task.title)}</p>
    <div class="field"><label for="give-project">渡すプロジェクト</label><select id="give-project" name="project" required>${[...projects.keys()].map(project => `<option${project === viewer.panelProject ? ' selected' : ''}>${escape(project)}</option>`).join('')}</select></div>
    <p>番号 ${escape(task.id)} のまま、そのプロジェクトのチケットになります。エージェントがすぐに始められるようになり、My tasks からは消えます。</p>
    <div class="task-pair"><button class="btn">渡す</button><a class="btn ghost" href="/ui/my">やめる</a></div></form></div>`;
  return document({ title: 'エージェントに渡す', viewer, counts: none, tab: 'mine', body });
}
/** Each project with the tool its issues use most, the last changed first. */
async function places(db: SqlExecutor): Promise<Map<string, string>> {
  const rows = await projectSummaries(db, 50, 'projects');
  const size = ({ counts }: (typeof rows)[number]): number => counts.open + counts.in_progress + counts.deferred + counts.closed;
  const found = new Map<string, (typeof rows)[number]>();
  for (const row of rows) { const best = found.get(row.project); if (best === undefined || size(row) > size(best)) found.set(row.project, row); }
  return new Map([...found].map(([project, row]) => [project, row.tool]));
}

async function read(db: SqlExecutor, viewer: Viewer, id: string): Promise<Issue> {
  const shown = await executeScreenOperation(db, { op: 'show', id }, viewer.actor);
  if (!('issue' in shown) || !shown.issue.labels.includes(myTaskLabel)) throw new PolylinedbError('not_found', 'そのタスクはありません', 404);
  return shown.issue;
}
const field = (form: URLSearchParams, name: string): string => (form.get(name) ?? '').trim();
const changedMeanwhile = '別の画面で先に変わっていました。今の内容を見て、もう一度入力してください。';

async function change(db: SqlExecutor, viewer: Viewer, id: string, form: URLSearchParams): Promise<void> {
  const issue = await read(db, viewer, id);
  const now = myTask(issue);
  const title = parseTitle(field(form, 'title'));
  const note = (form.get('note') ?? '').replaceAll('\r\n', '\n').trim();
  const due = field(form, 'due') === '' ? null : parseDue(field(form, 'due'));
  const priority = Number(field(form, 'priority'));
  if (!/^[0-4]$/.test(field(form, 'priority'))) throw new PolylinedbError('invalid_input', '優先度を選んでください', 400);
  const wanted = [
    ...(title === now.title && note === now.note ? [] : [{ field: 'body', value: taskBody(title, note), expected: Number(form.get('v.body')) }]),
    ...(due === now.due ? [] : [{ field: 'labels', value: withDue(issue.labels, due), expected: Number(form.get('v.labels')) }]),
    ...(priority === now.priority ? [] : [{ field: 'priority', value: priority, expected: Number(form.get('v.priority')) }]),
  ];
  if (wanted.some(entry => entry.expected !== issue.versions[entry.field as 'body' | 'labels' | 'priority'])) throw new PolylinedbError('conflict', changedMeanwhile, 409);
  if (wanted.length > 0) await executeScreenOperation(db, parseOperation({ op: 'update', id, changes: wanted }), viewer.actor);
}

/** Runs one post and goes to My tasks, which says what happened. A finished task that is finished again stays finished. */
export async function myTaskWrite(db: SqlExecutor, viewer: Viewer, route: MyTaskRoute, form: URLSearchParams | 'invalid'): Promise<WriteAnswer> {
  const refuse = (status: number, message: string): WriteAnswer => ({ status, html: messagePage('保存できませんでした', escape(message), viewer, none, '<p><a class="btn ghost" href="/ui/my">My tasks へ</a></p>') });
  if (!mayChange(viewer)) return refuse(403, '自分のタスクを変えられるのはオーナーだけです。');
  if (form === 'invalid') return refuse(400, '入力を読めませんでした。画面を読み込み直して、もう一度試してください。');
  const done = (what: keyof typeof flashes, id: string): WriteAnswer => ({ status: 303, location: `/ui/my?${what}=${encodeURIComponent(id)}` });
  try {
    if (route.action === 'add') {
      const due = field(form, 'due');
      const made = await executeScreenOperation(db, { op: 'my_task_add', title: parseTitle(field(form, 'title')), ...(due === '' ? {} : { due: parseDue(due) }), request_id: crypto.randomUUID() }, viewer.actor);
      return 'task' in made ? done('added', made.task.id) : refuse(500, '保存した内容を読めませんでした。');
    }
    const id = parseIssueId(route.id);
    if (route.action === 'edit') { await change(db, viewer, id, form); return done('saved', id); }
    const issue = await read(db, viewer, id);
    if (route.action === 'give') {
      const project = field(form, 'project');
      const tool = (await places(db)).get(project);
      if (tool === undefined) return refuse(400, '渡すプロジェクトを選んでください。');
      await executeScreenOperation(db, givenAway(issue, tool, project), viewer.actor);
      return { status: 303, location: `/ui/i/${encodeURIComponent(id)}` };
    }
    const close = route.action === 'done';
    if ((issue.status === 'closed') !== close) await executeScreenOperation(db, parseOperation({ op: close ? 'close' : 'reopen', id, expected: issue.versions.status }), viewer.actor);
    return done(close ? 'finished' : 'reopened', id);
  } catch (error) {
    if (!(error instanceof PolylinedbError) || error.status >= 500) throw error;
    return refuse(error.status, error.status === 409 ? changedMeanwhile : error.code === 'invalid_input' ? 'タスクは1行（200文字まで）、期限は日付で入力してください。' : 'そのタスクはありません。');
  }
}
