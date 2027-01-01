/** The two board buttons that ask for a Claude: hand an agent's work over, and fill an opening. The records own each press, the service sends it. */
import { launches, pressLaunch, resendLaunch, settleLaunch, type LaunchSent } from '../../records/index.ts';
import type { SqlExecutor } from '../../records/persistence/persistence.ts';
import { escape } from './html.ts';

/** What the host lends the board: who presses, and the sender of a project that has one configured. */
export type BoardLauncher = { by: string; send: (project: string) => (() => Promise<LaunchSent>) | undefined };

type Row = NonNullable<Awaited<ReturnType<typeof launches>>>[number];
type Outgoing = { member: string; kind: string; role: string; leads: boolean; active: boolean; task: string; claims: string };

/** Records one press and sends it once. The page that answers reads the record again, so a lost answer shows too. */
export async function launchPress(db: SqlExecutor, project: string, current: string, launcher: BoardLauncher, form: URLSearchParams): Promise<string> {
  const send = launcher.send(current);
  const kind = form.get('launch'), job = Number(form.get('job')), role = form.get('role') ?? '';
  const board = '/ui/board?project='+encodeURIComponent(current);
  // An opening is shown among the records and in its department. The form says which page it came from.
  const location = form.has('job') ? role ? `${board}&dept=${encodeURIComponent(role)}#job-${job}` : `${board}&records=1#job-${job}` : `${board}&dept=${encodeURIComponent(role)}#launches`;
  if (!send || await launches(db,project) === null) return location;
  let id: number | null = null;
  if (kind === 'again') {
    const again = Number(form.get('id'));
    id = await resendLaunch(db,project,again) ? again : null;
  } else if (kind === 'opening' && Number.isSafeInteger(job)) id = await pressLaunch(db,project,launcher.by,{job});
  else if (kind === 'takeover') id = await pressLaunch(db,project,launcher.by,{member:form.get('member') ?? '',role});
  if (id !== null) await settleLaunch(db,id,await send());
  return location;
}

const live = (row: Row | undefined) => !!row && ['sending','waiting','taken'].includes(String(row.state));

export function launchParts(rows: readonly Row[] | null, mode: 'hidden' | 'unset' | 'ready', action: string, time: (value: unknown) => string) {
  const fields = (values: Record<string,unknown>) => Object.entries(values)
    .map(([name,value]) => `<input type="hidden" name="${name}" value="${escape(String(value))}">`).join('');
  const form = (values: Record<string,unknown>, label: string) =>
    `<form method="post" action="${action}">${fields(values)}<button>${label}</button></form>`;
  const state = (row: Row) => {
    const note = escape(String(row.note ?? ''));
    return row.state === 'joined' ? `Claude が参加しました（${escape(String(row.successor))}）`
      : row.state === 'taken' ? `Claude を起動しました。参加処理中です（${escape(String(row.successor))}）`
      : row.state === 'waiting' || row.state === 'sending' ? '起動をリクエストしました'+(row.state === 'sending' || !note ? '' : note === 'unknown' ? '。送信結果を確認できません' : '。再送信できませんでした。'+note)
      : row.state === 'unsent' ? '失敗 · 起動をリクエストできませんでした。'+note
      : row.state === 'expired' || row.note === 'expired' ? '失敗 · 1時間経過しても Claude が参加しませんでした'
      : '失敗 · '+note;
  };
  // Each send may start one more session, so the record says when a repeat makes sense.
  const line = (row: Row, home?: string) => `<p role="status"><b>${state(row)}</b> · ${time(row.pressed_at)}${row.url ? ` · <a href="${escape(String(row.url))}">セッションを開く</a>` : ''}</p>${
    !ready || (row.state !== 'waiting' && row.state !== 'sending') ? '' : row.resend ? form({launch:'again',id:row.id,...(row.job === null ? {role:row.role} : {job:row.job,...(home === undefined ? {} : {role:home})})},'再送信')
      : '<p><small>1分経過しても始まらない場合は、ページを再読み込みすると再送信できます。</small></p>'}`;
  const ready = mode === 'ready' && rows !== null;
  const unset = '<p><small>Claude の起動は未設定です。</small></p>';
  return {
    /** `home` is the department whose page shows the opening. Without it the records do. */
    opening(job: Record<string,unknown>, home?: string): string {
      if (mode === 'hidden') return '';
      const last = rows?.find(row => row.job === job.id);
      return (last ? line(last,home) : '')+(live(last) ? '' : ready ? form({launch:'opening',job:job.id,...(home === undefined ? {} : {role:home})},
        job.state === 'pending' ? '承認して Claude で始める' : 'Claude で始める') : unset);
    },
    takeover(agent: Outgoing): string {
      if (mode === 'hidden' || agent.kind === 'claude') return '';
      if (!ready) return unset;
      if (live(rows.find(row => row.member === agent.member))) return '';
      return `<details class="launch"><summary>Hand over to Claude</summary>
        <p>${escape(agent.member)} を休止にして、新しい Claude が「${escape(agent.role)}」を引き継ぎます。${agent.leads ? 'リーダーも引き継ぎます。' : ''}</p>
        <p>現在のタスク　${escape(agent.task) || '報告なし'}</p>${agent.claims || '<p>担当チケットはありません。</p>'}
        ${agent.active ? '<p><strong>この担当者は直近15分以内に活動しています。停止してから実行してください。</strong></p>' : ''}
        ${form({launch:'takeover',member:agent.member,role:agent.role},'引き継ぎを始める')}</details>`;
    },
    /** The handovers of one role. They outlive the person they were pressed for, who is paused once Claude joins. */
    recent(role: unknown): string {
      const own = (rows ?? []).filter(row => row.operation === 'takeover' && row.role === role);
      return own.length ? `<div id="launches"><h2>Handovers to Claude</h2>${own.slice(0,5).map(row =>
        `<p>${escape(String(row.member ?? ''))} → ${escape(String(row.successor))}</p>${line(row)}`).join('')}</div>` : '';
    },
  };
}
