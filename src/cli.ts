#!/usr/bin/env node
// Admit the runtime before loading operational modules. Help and version answers load
// no operational module, so they print on any runtime. The package manifest owns the version
// and engine range used here; the SQLite floor and the refused runtimes follow solarsql's own
// runtime check, which only throws once a store opens and so cannot guard init or cloud commands.
import { readFileSync } from 'node:fs';
import type { InternalError } from './cli-diagnostics.ts';

interface PackageMetadata {
  readonly version: string;
  readonly requiredNode: string;
}

interface NodeVersion {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: boolean;
}

type NodeRangeClause =
  | { readonly kind: 'caret'; readonly floor: NodeVersion }
  | { readonly kind: 'at_least'; readonly floor: NodeVersion };

type BootstrapError =
  | {
    readonly code: 'unsupported_runtime';
    readonly message: string;
    readonly details: {
      readonly actual_node: string;
      readonly required_node: string;
      readonly package_version: string;
      readonly runtime: string;
      readonly runtime_version: string;
      readonly actual_sqlite?: string | null;
      readonly required_sqlite: string;
    };
  }
  | InternalError;

// The package authors these messages from its own manifest, so they stay readable for release checks.
class PackageManifestError extends Error {}

// solarsql 0.8.0 does not export its floor: the SQLite of the workerd that its release tests
// against. A test compares this admission with solarsql's node() on the same runtimes.
const requiredSqlite = '3.53.4';
// Bun and Deno report a Node version they imitate, which says nothing about their node:sqlite.
const otherRuntimes = [['bun', 'Bun'], ['deno', 'Deno']] as const;

const versionPattern = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const comparatorVersionPattern = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseVersion(value: string): NodeVersion | undefined {
  const match = versionPattern.exec(value);
  if (match === null) return undefined;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (![major, minor, patch].every(Number.isSafeInteger)) return undefined;
  return { major, minor, patch, prerelease: match[4] !== undefined };
}

function readPackageMetadata(): PackageMetadata {
  const parsed: unknown = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  if (!isRecord(parsed) || !Object.hasOwn(parsed, 'version') || !Object.hasOwn(parsed, 'engines')) {
    throw new PackageManifestError('Invalid package manifest: version and engines.node are required.');
  }
  const version = parsed.version;
  const engines = parsed.engines;
  if (typeof version !== 'string' || parseVersion(version) === undefined || !isRecord(engines)
    || !Object.hasOwn(engines, 'node') || typeof engines.node !== 'string') {
    throw new PackageManifestError('Invalid package manifest: version and engines.node must be valid strings.');
  }
  return { version, requiredNode: engines.node };
}

function parseComparatorVersion(value: string): NodeVersion {
  if (!comparatorVersionPattern.test(value)) throw new PackageManifestError(`Unsupported Node engine comparator: ${value}`);
  const version = parseVersion(value);
  if (version === undefined) throw new PackageManifestError(`Invalid Node engine version: ${value}`);
  return version;
}

function parseNodeRange(requiredNode: string): readonly NodeRangeClause[] {
  const clauses = requiredNode.split('||').map(clause => clause.trim());
  if (clauses.length === 0 || clauses.some(clause => clause.length === 0)) {
    throw new PackageManifestError('Invalid package manifest: engines.node has an empty range clause.');
  }
  return clauses.map(clause => {
    const caret = /^\^((?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*))$/.exec(clause);
    if (caret !== null) {
      const floor = parseComparatorVersion(caret[1]);
      if (floor.major === 0) throw new PackageManifestError('Unsupported Node engine range: caret clauses require a positive major version.');
      return { kind: 'caret', floor };
    }
    const atLeast = /^>=((?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*))$/.exec(clause);
    if (atLeast !== null) return { kind: 'at_least', floor: parseComparatorVersion(atLeast[1]) };
    throw new PackageManifestError(`Unsupported Node engine range clause: ${clause}`);
  });
}

function compareVersions(left: NodeVersion, right: NodeVersion): number {
  if (left.major !== right.major) return left.major - right.major;
  if (left.minor !== right.minor) return left.minor - right.minor;
  return left.patch - right.patch;
}

function supportsNode(actualNode: string, clauses: readonly NodeRangeClause[]): boolean {
  const actual = parseVersion(actualNode);
  if (actual === undefined || actual.prerelease) return false;
  return clauses.some(clause => {
    const comparison = compareVersions(actual, clause.floor);
    switch (clause.kind) {
      case 'caret': return comparison >= 0 && actual.major === clause.floor.major;
      case 'at_least': return comparison >= 0;
      default: {
        const exhaustive: never = clause;
        return exhaustive;
      }
    }
  });
}

// Every connection in a process links the same SQLite, so a closed in-memory probe reads it.
// The module is looked up at run time because an unsupported runtime may not have node:sqlite,
// and the lookup stays inside the try in case such a runtime throws instead of returning undefined.
function linkedSqliteVersion(): string | null {
  try {
    const sqlite = process.getBuiltinModule?.('node:sqlite') as typeof import('node:sqlite') | undefined;
    if (sqlite === undefined) return null;
    const probe = new sqlite.DatabaseSync(':memory:');
    try { return String(probe.prepare('SELECT sqlite_version() AS version').get()?.version); }
    finally { probe.close(); }
  } catch {
    return null;
  }
}

function sqliteAtLeast(actual: string | null, floor: string): boolean {
  const parts = (version: string) => /^(\d+)\.(\d+)\.(\d+)/.exec(version)?.slice(1).map(Number);
  const current = actual === null ? undefined : parts(actual);
  const required = parts(floor);
  if (current === undefined || required === undefined) return false;
  const difference = current[0] - required[0] || current[1] - required[1] || current[2] - required[2];
  return difference >= 0;
}

// The order follows solarsql: the runtime's name, then the Node range, then the SQLite build.
// A Node outside the range is refused before the probe, because older Node prints an
// experimental warning to stderr when node:sqlite loads, and stderr carries only the JSON error.
function runtimeRefusal(metadata: PackageMetadata, clauses: readonly NodeRangeClause[]): BootstrapError | undefined {
  const actualNode = process.versions.node;
  const other = otherRuntimes.find(([key]) => typeof process.versions[key] === 'string');
  const runtime = other === undefined ? 'node' : other[0];
  const runtimeVersion = other === undefined ? actualNode : String(process.versions[other[0]]);
  const requirement = `polylinedb requires Node ${metadata.requiredNode} with node:sqlite on SQLite ${requiredSqlite} or later.`;
  const refuse = (message: string, actualSqlite?: string | null): BootstrapError => ({
    code: 'unsupported_runtime',
    message,
    details: {
      actual_node: actualNode,
      required_node: metadata.requiredNode,
      package_version: metadata.version,
      runtime,
      runtime_version: runtimeVersion,
      ...(actualSqlite === undefined ? {} : { actual_sqlite: actualSqlite }),
      required_sqlite: requiredSqlite,
    },
  });
  const sqliteText = (actualSqlite: string | null) => actualSqlite === null ? 'reports no SQLite version' : `runs SQLite ${actualSqlite}`;
  if (other !== undefined) {
    const actualSqlite = linkedSqliteVersion();
    return refuse(`Unsupported runtime ${other[1]} ${runtimeVersion}, which reports Node ${actualNode} and whose node:sqlite ${sqliteText(actualSqlite)}. ${requirement} Run pd with Node.`, actualSqlite);
  }
  if (!supportsNode(actualNode, clauses)) {
    return refuse(`Unsupported Node runtime ${actualNode}; required range is ${metadata.requiredNode}.`);
  }
  const actualSqlite = linkedSqliteVersion();
  if (!sqliteAtLeast(actualSqlite, requiredSqlite)) {
    return refuse(`Unsupported SQLite build: Node ${actualNode} ${sqliteText(actualSqlite)}. ${requirement} A Node build that links a system SQLite can do this; use an official Node build.`, actualSqlite);
  }
  return undefined;
}

function isVersionInquiry(args: readonly string[]): boolean {
  if (args.length === 1) return args[0] === '--version';
  return args.length === 2 && args.includes('--version') && args.includes('--json');
}

// Accepts only forms that the command parser also answers with help. Every argument before the help
// flag is a command word, so no option can consume the flag as its value and no -- can end options.
function isHelpInquiry(args: readonly string[]): boolean {
  if (args.length === 0) return true;
  const helpIndex = args.findIndex(arg => arg === '--help' || arg === '-h');
  return helpIndex >= 0 && args.slice(0, helpIndex).every(arg => !arg.startsWith('-'));
}

function reportBootstrapError(error: BootstrapError): void {
  process.stderr.write(JSON.stringify({ error }) + '\n');
  process.exitCode = 1;
}

// The bootstrap must format its own failures even when other package files are missing,
// so it loads the diagnostic module only on this path and keeps a fixed message as a fallback.
async function reportInternalError(error: unknown): Promise<void> {
  if (error instanceof PackageManifestError) {
    reportBootstrapError({ code: 'internal_error', message: error.message });
    return;
  }
  try {
    const { describeUnexpectedError } = await import('./cli-diagnostics.ts');
    reportBootstrapError(describeUnexpectedError(error));
  } catch {
    reportBootstrapError({ code: 'internal_error', message: 'The command failed on an unexpected error.' });
  }
}

async function runBootstrap(): Promise<void> {
  let metadata: PackageMetadata;
  let clauses: readonly NodeRangeClause[];
  try {
    metadata = readPackageMetadata();
    clauses = parseNodeRange(metadata.requiredNode);
  } catch (error: unknown) {
    await reportInternalError(error);
    return;
  }

  const actualNode = process.versions.node;
  const args = process.argv.slice(2);
  if (isVersionInquiry(args)) {
    process.stdout.write(JSON.stringify({ version: metadata.version, node: actualNode }) + '\n');
    return;
  }
  if (isHelpInquiry(args)) {
    try {
      const { help, overview } = await import('./cli-help.ts');
      // Only bare help is brief. Command help and --help --all keep the complete reference.
      process.stdout.write(args.length <= 1 ? overview : help);
    } catch (error: unknown) {
      await reportInternalError(error);
    }
    return;
  }

  const refusal = runtimeRefusal(metadata, clauses);
  if (refusal !== undefined) {
    reportBootstrapError(refusal);
    return;
  }

  try {
    const { runCli } = await import('./cli-commands.ts');
    await runCli(args);
  } catch (error: unknown) {
    await reportInternalError(error);
  }
}

void runBootstrap();
