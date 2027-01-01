/** The forms with which the owner adds a department or an opening, and how their fields become one record. Who may send them belongs to the board route. */
import { openByOwner, PolylinedbError } from '../../records/index.ts';
import type { SqlExecutor } from '../../records/persistence/persistence.ts';
import { escape } from './html.ts';

type Typed = { get(name: string): string | null };
const blank: Typed = { get: () => null };
const attributes = (name: string, limit: number) => `name="${name}" maxlength="${limit}"`;
const area = (name: string, limit: number, rows: number, value: string, required = true) =>
  `<textarea ${attributes(name,limit)} rows="${rows}"${required ? ' required' : ''}>\n${escape(value)}</textarea>`;
const hidden = (name: string, value: string) => `<input type="hidden" name="${name}" value="${escape(value)}">`;
// Each shown form has its own key, so a second press of it finds what the first one made.
const opened = (add: string, typed: Typed) => hidden('add',add)+hidden('key',typed.get('key') ?? crypto.randomUUID());
const problem = (reason?: string) => reason ? `<p role="alert"><strong>${escape(reason)}</strong></p>` : '';

export function departmentForm(action: string, roles: readonly { role?: unknown; parent?: unknown }[], typed = blank, reason?: string): string {
  const chosen = typed.get('parent') ?? String(roles.find(r => r.parent === null)?.role ?? '');
  return `<form class="hire" method="post" action="${action}">${problem(reason)}${opened('department',typed)}
    <label>名前 <input type="text" ${attributes('role',160)} required value="${escape(typed.get('role') ?? '')}"></label>
    ${roles.length ? `<label>上の部署 <select name="parent">${roles.map(r => `<option${r.role === chosen ? ' selected' : ''}>${escape(String(r.role))}</option>`).join('')}</select></label>` : ''}
    <label>ミッション（短い一文） <input type="text" ${attributes('lead',120)} required value="${escape(typed.get('lead') ?? '')}"></label>
    <label>ミッションの詳細（1行に1つ、なくてもよい） ${area('details',850,4,typed.get('details') ?? '',false)}</label>
    <label>任せること（追う数、聞かずにしてよいこと、オーナーに聞くこと。なくてもよい） ${area('purpose',3900,4,typed.get('purpose') ?? '',false)}</label>
    <button>部署を追加</button></form>`;
}

/** `need` is what the leader last said the role lacks. It is a draft, and nothing is saved before the owner sends the form. */
export function openingForm(action: string, role: string, need: string, typed = blank, reason?: string): string {
  return `<form class="hire" method="post" action="${action}">${problem(reason)}${opened('opening',typed)}${hidden('role',role)}
    <label>募集の期間 <select name="term" required>
      <option value="">選んでください</option>
      <option value="short"${typed.get('term')==='short'?' selected':''}>短期 · 1件ずつ成果を残す</option>
      <option value="long"${typed.get('term')==='long'?' selected':''}>長期 · 部署のミッションを続ける</option>
    </select></label>
    <label>仕事の内容（短期は1件の単位も記入）${need && typed.get('work') === null ? '（リーダーの申告を下書きに入れました）' : ''} ${area('work',2500,4,typed.get('work') ?? need)}</label>
    <label>終わりの条件 ${area('end',1400,3,typed.get('end') ?? '')}</label>
    <button>募集を開始</button></form>`;
}

/** Takes back an opening, or a department nobody joined. The first press only says what goes. */
export function withdrawForm(action: string, job: { id?: unknown; kind?: unknown; role?: unknown }, home?: string): string {
  const made = job.kind === 'role', label = made ? '部署を取り消す' : '募集を取り消す';
  return `<details class="withdraw"><summary>${label}</summary><p>${made ? escape(String(job.role))+' は誰も参加していないので、部署ごと消えます。' : 'この募集だけが消えます。部署はそのままです。'}</p>
    <form method="post" action="${action}">${hidden('withdraw',String(job.id))}${home === undefined ? '' : hidden('role',home)}<button>${label}</button></form></details>`;
}

/** Creates what the form asks for. A refusal comes back as its reason, so the page can show the typed text again. */
export async function addByOwner(db: SqlExecutor, project: string, form: URLSearchParams): Promise<{ id: number; role: string } | { reason: string; status: number }> {
  const field = (name: string) => (form.get(name) ?? '').trim();
  const key = field('key'), role = field('role');
  try {
    if (form.get('add') === 'opening') {
      if (!field('work') || !field('end')) return { reason: '仕事の内容と終わりの条件を入力してください。', status: 400 };
      const term = field('term');
      if (term!=='short' && term!=='long') return {reason:'短期か長期を選んでください。',status:400};
      return await openByOwner(db,project,key,{ kind: 'opening', role, term, purpose: `【仕事の内容】\n${field('work')}\n\n【終わりの条件】\n${field('end')}` });
    }
    // The saved form is one sentence, then one "- " line for each detail, as every screen reads it.
    if (!field('lead')) return { reason: 'ミッションの短い一文を入力してください。', status: 400 };
    const details = field('details').split('\n').map(line => line.trim()).filter(Boolean);
    const mission = [field('lead').replace(/\s+/g,' '),...details.map(line => /^[-・]/u.test(line) ? line : '- '+line)].join('\n');
    // Each detail is saved with a mark in front, so many short lines pass the field's own limit and still come out too long.
    if (mission.length > 1000) return { reason: `ミッションは、詳細の各行に付く「- 」も入れて1000文字以内です。いま${mission.length}文字なので、${mission.length-1000}文字減らしてください。`, status: 400 };
    return await openByOwner(db,project,key,{ kind: 'role', role, parent: field('parent') || null, mission,
      purpose: field('purpose') || 'オーナーが画面で追加した部署です。任せる範囲は書かれていません。上の部署のリーダーに確かめてから始めてください。' });
  } catch (error) {
    // The refused text comes back in a form of its own, so the next press can create it.
    if (error instanceof PolylinedbError && error.status < 500) {
      form.delete('key');
      return { reason: error.message, status: error.status };
    }
    throw error;
  }
}

export const hireStyles = `
main form.hire{display:block;max-width:720px}main .hire-box{display:block}main .hire-box article{max-width:720px}.hire label{display:block;margin:12px 0;font-weight:600}.hire label>*{margin-top:6px;font-weight:400}
.add-department{margin:0 0 12px}.add-department>summary{list-style:none;width:max-content}.add-department>summary::-webkit-details-marker{display:none}.add-department>summary:hover{text-decoration:underline}.add-department>summary,.hire-link{color:var(--you);font-weight:600;font-size:14px;padding:10px 2px;min-height:44px;box-sizing:border-box}
.hire-link{display:flex;align-items:center;text-decoration:none}.hire-link:hover{text-decoration:underline}
.dept{min-width:0}
main .withdraw button{background:transparent;color:var(--stuck);border-color:var(--stuck)}
`;
