/**
 * The project part of the side panel: what waits for the owner, the records, the settings and the project list.
 * Every page that has a project asks here, so no page can leave one of them out. A page adds only its own links above them.
 */
import type { roomProject } from '../../records/index.ts';
import { countMyTasks, storeName } from '../../records/index.ts';
import type { SqlExecutor } from '../../records/persistence/persistence.ts';
import { ownerItems } from './attention.ts';
import type { OwnerItem } from './html.ts';
import { panelSettings, projectPicker, type projectDirectory } from './project-picker.ts';
import { visualBoard } from './roster.ts';
import { zoneSetting } from './zone.ts';

type Board = Awaited<ReturnType<typeof visualBoard>>;
export type SidePanel = { panel: string; owner: readonly OwnerItem[]; zone: string; board: Board; /** The owner's open tasks, for the person who may change them. */ tasks?: number; /** The short name of the store. */ store: string };

/** `manage` is a human who may write. Nobody else sees what waits for the owner. */
export async function sidePanel(db: SqlExecutor, page: {
  projects: Awaited<ReturnType<typeof projectDirectory>>; project: NonNullable<Awaited<ReturnType<typeof roomProject>>>;
  tab: 'board' | 'rooms' | 'projects' | 'today' | 'members'; manage: boolean; url: URL; board?: Board; setting?: Awaited<ReturnType<typeof zoneSetting>>; links?: (board: Board) => string;
}): Promise<SidePanel> {
  const { current, key } = page.project;
  const [setting, board, tasks] = await Promise.all([page.setting ?? zoneSetting(db,current), page.board ?? visualBoard(db,key), page.manage ? countMyTasks(db) : undefined]);
  const owner = page.manage ? await ownerItems(db,current,board) : [];
  const team = page.projects.some(p => p.name === current && p.team);
  const settings = team ? panelSettings(current,page.manage,board.language,setting.zone,setting.editable,returnPath(page.url)) : '';
  return { owner, tasks, store: storeName(page.url.hostname), zone: setting.zone, board,
    panel: (page.links?.(board) ?? '')+projectPicker(page.projects,current,page.tab,page.manage,page.url.searchParams,settings,setting.zone) };
}

// A page that reports a finished write would report it again after the settings are saved.
function returnPath(url: URL): string {
  const back = new URL(url);
  back.searchParams.delete('done');
  return back.pathname+back.search;
}

/** Where a saved setting returns. The path comes from a form, so only a page of this site is taken. */
export function settingsReturn(path: string | null, origin: string, fallback: string): string {
  const target = path === null ? null : URL.parse(path,origin);
  return target?.origin === origin && /^\/ui(?:\/|$)/.test(target.pathname) ? target.pathname+target.search : fallback;
}
