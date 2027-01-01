/**
 * The one-line box for the owner's own tasks, which every page opens from its header, and the styles of everything about those tasks.
 * It stands apart from the My tasks page because the shared header draws it, and that page draws the shared header.
 */
/** One line, and the day when it has one. `where` tells the two boxes of one page apart. */
export function addTaskForm(where: string): string {
  return `<form method="post" action="/ui/my/add" class="task-add"><input type="text" name="title" maxlength="200" required autocomplete="off" placeholder="やることを1行で" aria-label="新しいタスク"${where === 'quick' ? ' autofocus' : ''}>
    <label for="${where}-due">期限</label><input id="${where}-due" type="date" name="due"><button class="btn sm">追加</button></form>`;
}
/** The header button of every page. The browser opens and closes the box by itself, so it needs no script, and the cursor is in the line at once. */
export const quickAdd = (store: string, more = ''): string => `<button class="ibtn plus" popovertarget="quick-add" aria-label="自分のタスクを追加"><svg class="i" aria-hidden="true"><use href="#i-plus"/></svg></button>
<div popover id="quick-add" class="quick-add" role="dialog" aria-label="自分のタスクを追加"><strong>自分のタスクを追加 <span class="where">${store}</span></strong>${addTaskForm('quick')}${more}</div>`;

export const myTaskStyles = `
.quick-add{position:fixed;inset:64px 12px auto auto;width:min(440px,calc(100vw - 24px));margin:0;padding:16px;border:1px solid var(--edge);border-radius:16px;background:var(--surface);color:var(--ink);box-shadow:0 12px 40px rgb(0 0 0/.22)}
.quick-add>strong{display:block;margin-bottom:10px}.quick-add>a{display:inline-block;margin-top:12px;font-size:14px}
.task-add{display:flex;flex-wrap:wrap;align-items:center;gap:8px}.task-add input[type=text]{flex:1 1 100%;font-size:16px}.task-add label{color:var(--ink2);font-size:14px}
.task-add .btn{margin-left:auto}
.task-add input[type=date],.task-edit input[type=date]{min-height:44px;padding:8px 10px;border:2px solid var(--edge);border-radius:var(--r2);background:var(--surface);color:var(--ink);font:inherit;font-size:16px}
.ibtn.plus{border:0;padding:0;cursor:pointer}.top .roster+.ibtn.plus{margin:0 0 0 6px}
.quick-add .where,.my-tasks h1 small{margin-left:6px;color:var(--ink2);font-size:14px;font-weight:600;letter-spacing:0}
.top.local{border-top:4px solid var(--stuck)}.store{flex:none;padding:2px 9px;border-radius:9px;background:var(--stuck);color:var(--bg);font-size:13px;font-style:normal;font-weight:800}
.waits a{display:flex;flex:1;flex-wrap:wrap;align-items:center;gap:2px 12px;min-height:44px;padding-left:8px;color:var(--ink);text-decoration:none}
.task-give{padding:16px;border:1px solid var(--hair);border-radius:14px;background:var(--surface)}.task-give>*+*{margin-top:12px}.task-give .task-title{font-weight:700}
.my-tasks{max-width:720px;margin:auto;overflow-wrap:anywhere}.my-tasks h1{margin-bottom:16px}
.my-tasks>.task-add{padding:14px;border:1px solid var(--hair);border-radius:14px;background:var(--surface)}
.tasks{margin-top:24px}.tasks h2{font-size:17px;margin-bottom:8px}.tasks h2 small{color:var(--ink2);font-weight:400}
.tasks.late h2{color:var(--stuck)}.tasks.late time{color:var(--stuck);font-weight:700}
.my-tasks ul{margin:0;padding:0;list-style:none;border:1px solid var(--hair);border-radius:14px;background:var(--surface);overflow:hidden}
.task{display:flex;align-items:flex-start;gap:4px;padding:4px 14px 4px 6px}.task+.task{border-top:1px solid var(--hair)}
.task>details{flex:1;min-width:0}.task summary{display:flex;flex-wrap:wrap;align-items:center;gap:2px 12px;min-height:44px;cursor:pointer;list-style:none}.task summary::-webkit-details-marker{display:none}
.task-title{flex:1 1 200px;min-width:0}.task small{display:flex;flex-wrap:wrap;gap:2px 12px;color:var(--ink2);font-size:13px}
.task-priority.p0,.task-priority.p1{color:var(--ink);font-weight:700}
.task-done{display:grid;place-items:center;width:44px;height:44px;padding:0;border:0;background:none;color:var(--ink);cursor:pointer}
.task-done .i{width:24px;height:24px;padding:3px;border:2px solid var(--edge);border-radius:50%;stroke:transparent}.task-done:is(:hover,:focus-visible) .i{stroke:currentColor;border-color:var(--ink)}
.task-edit{padding:8px 0 14px}.task-pair{display:flex;align-items:center;flex-wrap:wrap;gap:0 12px}.task-pair .field{flex:1 1 150px}.task-note{padding:0 0 12px;white-space:pre-wrap}
.task-flash{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;margin-bottom:14px;padding:8px 14px;border-radius:12px;background:var(--agents-wash)}
.task-none{margin:24px 0;color:var(--ink2)}.tasks-done{margin-top:28px}.tasks-done>summary{min-height:44px;cursor:pointer;color:var(--ink2)}.tasks-done .task{align-items:center;padding-left:14px}
`;
