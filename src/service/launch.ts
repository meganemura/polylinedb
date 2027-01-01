/** Sends one press that asks for a Claude to the configured routine. The record of the press belongs to the rooms. */
import type { Caller } from './access.ts';
import type { LaunchSent } from '../records/index.ts';
import type { BoardLauncher } from './ui/index.ts';

export const launchSecretNames = ['POLYLINEDB_LAUNCH_URL', 'POLYLINEDB_LAUNCH_TOKEN'] as const;

export type LaunchSettings = { [Name in (typeof launchSecretNames)[number]]?: string } & { LAUNCH_PROJECT?: string };

const timeoutMs = 10_000;

// The token starts sessions in the owner's account, so it goes to this one address and nowhere else.
function routineFrom(env: LaunchSettings): { url: string; token: string } | undefined {
  const token = env.POLYLINEDB_LAUNCH_TOKEN?.trim();
  if (!token || /\s/.test(token)) return undefined;
  let url: URL;
  try { url = new URL(env.POLYLINEDB_LAUNCH_URL?.trim() ?? ''); } catch { return undefined; }
  const fixed = url.origin === 'https://api.anthropic.com' && !url.username && !url.password && !url.search && !url.hash;
  return fixed && /^\/v1\/claude_code\/routines\/[A-Za-z0-9_-]+\/fire$/.test(url.pathname) ? { url: url.href, token } : undefined;
}

// Only these answers mean that no session started. Everything else may have started one.
const refusals: Record<number, string> = {
  400: 'スケジュールタスクが止まっているか、受け付けられません(400)',
  401: 'トークンが違います(401)',
  403: 'このトークンでは始められません(403)',
  404: 'スケジュールタスクが見つかりません(404)',
  429: '起動の上限に達しました(429)',
};

function minutesLater(header: string | null): string {
  const seconds = Number(header);
  return header && Number.isFinite(seconds) && seconds > 0 ? `。${Math.ceil(seconds / 60)}分後に試せます` : '';
}

async function send(routine: { url: string; token: string }, fetcher: typeof fetch): Promise<LaunchSent> {
  try {
    const response = await fetcher(routine.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', authorization: `Bearer ${routine.token}` },
      // The started session reads the press from the store. No text travels with the call.
      body: '{}',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status !== 200) {
      const wait = minutesLater(response.headers.get('retry-after'));
      try { await response.body?.cancel(); } catch { /* the status already says it */ }
      const note = refusals[response.status];
      return note ? { kind: 'refused', note: note + (response.status === 429 ? wait : '') } : { kind: 'unknown' };
    }
    const answer: unknown = await response.json().catch(() => null);
    const link = answer && typeof answer === 'object' && 'claude_code_session_url' in answer ? answer.claude_code_session_url : undefined;
    return { kind: 'sent', ...(typeof link === 'string' && link.length <= 512 && /^https:\/\/claude\.ai\/[^\s"<>]+$/.test(link) ? { url: link } : {}) };
  } catch {
    return { kind: 'unknown' };
  }
}

// The caller is the signed-in person who may write. Anybody else gets no launcher and sees no button.
export function createLauncher(env: LaunchSettings, caller: Caller, fetcher: typeof fetch = fetch): BoardLauncher | undefined {
  if (caller.actor.kind !== 'human' || caller.access !== 'write' || !caller.actor.id.startsWith('access:')) return undefined;
  const routine = routineFrom(env);
  return {
    by: caller.actor.id,
    send: project => routine && project === env.LAUNCH_PROJECT ? () => send(routine, fetcher) : undefined,
  };
}
