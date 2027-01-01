// The same single-line blocker travels through old clients, room storage and the board.
// Never turn an arbitrary legacy blocker into a link.
export function ownerAction(blocker: string) {
  const body = /^(?:オーナー確認|オーナーのみ)[：:]\s*(.*)$/u.exec(blocker.trim())?.[1];
  if (!body || /[\p{Cc}\p{Bidi_Control}]/u.test(body)) return null;
  const choices = /^(.+?)\s+選択肢[：:](.+)$/u.exec(body);
  if (choices) {
    const options = choices[2].split('|').map(option => option.trim());
    if (options.length < 2 || options.some(option => !option) || new Set(options).size !== options.length || /:\/\//u.test(body)) return null;
    return { question: choices[1], destination: options.join(' / '), href: null };
  }
  const match = /^(.+?)\s+(https:\/\/[^\s/\\?#][^\s\\]*)$/iu.exec(body);
  if (!match || /:\/\//u.test(match[1])) return null;
  try {
    const url = new URL(match[2]);
    if (url.protocol !== 'https:' || url.username || url.password || !url.hostname) return null;
    return { question: match[1], destination: url.host, href: url.href };
  } catch { return null; }
}
