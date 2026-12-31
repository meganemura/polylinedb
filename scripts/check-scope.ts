import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const presentation = /^src\/(?:service\/ui\/(?:panel|glossary)|faces\/index)\.ts$/;
const companion = /^(?:CHANGELOG(?:\.human)?\.md|test\/(?:faces|agent-display|team-ui|ui-clock|ui-title|image-page|local-ui|worker|team-mcp-worker)\.test\.ts)$/;

// Classify the whole branch, including both sides of renames. A later CSS
// tweak cannot downgrade earlier changes to persistence or request handling.
export function checkScope(paths: string[], patch: string) {
  if (!paths.some(p=>presentation.test(p)) ||
      paths.some(p=>!presentation.test(p) && !companion.test(p))) return 'full';
  const sensitive = /^[+-].*(?:\b(?:import|export .* from|POST|PUT|DELETE|PATCH|authorization|authenticate|fetch|origin|cookie|session_id|access|db|sql|saveZone|setLanguage|panelPolicy|script-src|frame-ancestors|form-action|default-src|base-uri|crypto|liveForm|canWrite|canDispatch|Request|Response)\b|<\/?form\b|\.method\b|\b(?:INSERT INTO|UPDATE .* SET|DELETE FROM)\b)/im;
  return sensitive.test(patch) ? 'full' : 'ui';
}

export function matrix(scope:string,verifyUI=false) {
  const ui={os:"ubuntu-24.04",node:"24.22.1",suite:"ui"};
  if(scope==="ui") return {include:[ui]};
  return {os:["ubuntu-24.04","ubuntu-26.04"],node:["24.22.1","26.12.1"],
    suite:["static","unit","d1","package"],...(verifyUI?{include:[ui]}:{})};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let scope='full';
  let verifyUI=process.env.GITHUB_EVENT_NAME==='pull_request';
  if(process.env.GITHUB_EVENT_NAME==='push' || verifyUI) {
    const git=(...args:string[])=>execFileSync('git',args,{encoding:'utf8',maxBuffer:8*1024*1024});
    try {
      const base=git('merge-base','origin/main','HEAD').trim();
      const diff=['diff','--no-renames',base,'HEAD'];
      const paths=git(...diff,'--name-only','-z').split('\0').filter(Boolean);
      verifyUI=paths.some(p=>p==='.github/workflows/check.yml' || p==='scripts/check-scope.ts');
      if(process.env.GITHUB_EVENT_NAME==='push') scope=checkScope(paths,git(...diff,'-U0','--','src'));
    } catch {
      verifyUI=true;
      console.warn('Cannot establish UI-only changes. Running the full suite.');
    }
  }
  console.log('matrix='+JSON.stringify(matrix(scope,verifyUI)));
}
