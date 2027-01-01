// Only release preparation edits both histories. Ordinary changes stay independent.
import { existsSync, lstatSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function pendingChanges(root: string) {
  const dir = join(root, 'changes');
  if (!existsSync(dir)) return [];
  if (!lstatSync(dir).isDirectory()) throw new Error('Expected a changes directory');
  return readdirSync(dir).sort().map(name => {
    const path = join(dir, name);
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*\.md$/.test(name) || !lstatSync(path).isFile()) {
      throw new Error('Expected changes/lowercase-slug.md, got ' + name);
    }
    const body = readFileSync(path, 'utf8').replaceAll('\r\n', '\n').trim();
    if (/\bpd\s*[-#]?\s*\d/i.test(name+'\n'+body)) throw new Error(name+' names a pd issue');
    const [prefix,people,agents,...extra] = body.split(/^## (?:People|Agents)$/m);
    if (prefix || extra.length || !body.startsWith('## People\n') || !body.includes('\n## Agents\n') ||
        !people?.trim() || !agents?.trim() || /^ {0,3}#{1,2}(?:\s|$)/m.test(people+'\n'+agents)) {
      throw new Error(name+' needs nonempty ## People and ## Agents sections in that order');
    }
    return { path, people: people.trim(), agents: agents.trim() };
  });
}

export function collectChanges(root: string, version: string, date: string) {
  if (!/^\d+\.\d+\.\d+$/.test(version) || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10) !== date) {
    throw new Error('Usage: node scripts/collect-changes.ts X.Y.Z YYYY-MM-DD');
  }
  const changes = pendingChanges(root);
  // Validate both destinations before writing either. Retain pre-transition entries.
  const outputs = (['people','agents'] as const).map(audience => {
    const path = join(root, audience === 'people' ? 'CHANGELOG.human.md' : 'CHANGELOG.md');
    const input = readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
    if (input.split('\n').some(line => line === '## '+version || line.startsWith('## '+version+' ('))) {
      throw new Error(path+' already includes '+version);
    }
    const [intro,rest,...extra] = input.split(/^## Unreleased$/m);
    if (rest === undefined || extra.length) throw new Error(path+' needs exactly one Unreleased section');
    const next = rest.search(/^## /m);
    const existing = (next < 0 ? rest : rest.slice(0,next)).trim();
    const history = next < 0 ? '' : rest.slice(next);
    const entries = [...changes.map(change=>change[audience]),existing].filter(Boolean).join('\n\n');
    if (!entries) throw new Error(path+' has no changes');
    return { path, text: intro+'## Unreleased\n\n## '+version+' ('+date+')\n\n'+entries+'\n\n'+history };
  });
  for (const output of outputs) writeFileSync(output.path, output.text);
  for (const change of changes) unlinkSync(change.path);
}

if (import.meta.main) collectChanges(process.cwd(), process.argv[2] ?? '', process.argv[3] ?? '');
