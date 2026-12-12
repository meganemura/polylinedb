// Recognizes the D1 daily limits and describes any other unexpected failure for Workers Logs; the routes own the response.
// A caller never sees the raw message: it can name tables, constraints, and account details.

export type DailyLimit = 'read' | 'write';

const causeDepth = 8;
const excerptLength = 300;

function causes(error: unknown): Error[] {
  const chain: Error[] = [];
  let cause = error;
  while (cause instanceof Error && chain.length < causeDepth && !chain.includes(cause)) {
    chain.push(cause);
    cause = cause.cause;
  }
  return chain;
}

// D1 gives these errors no code, so the published sentence is the only signal. Its advice and link can change, so only the first sentence counts.
export function dailyLimitReached(error: unknown): DailyLimit | undefined {
  for (const { message } of causes(error)) {
    const limit = /\bexceeded D1's free tier daily row (read|write) limit\b/.exec(message)?.[1];
    if (limit === 'read' || limit === 'write') return limit;
  }
  return undefined;
}

// Long identifier-shaped runs are removed, because a message can carry a token, an account ID, or a request ID.
export function failureExcerpt(error: unknown): string {
  const chain = causes(error);
  if (chain.length === 0) return `thrown ${typeof error}`;
  const text = chain.map(({ name, message }) => `${name}: ${message}`).join(' <- ')
    .replace(/[A-Za-z0-9_+/=-]{20,}/g, '[redacted]').replace(/\p{Cc}+/gu, ' ').trim();
  return text.length > excerptLength ? `${text.slice(0, excerptLength)}...` : text;
}
