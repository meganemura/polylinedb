import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { parseSync } from 'vite';

const presentation = /^src\/(?:service\/ui\/(?:assets|attention|board|brief|forum|glossary|html|member|outcomes|pages|panel|project-picker|rooms|roster|rows|today)|faces\/index)\.ts$/;
const companion = /^(?:changes\/[a-z0-9]+(?:-[a-z0-9]+)*\.md|CHANGELOG(?:\.human)?\.md|test\/(?:faces|agent-display|team-ui|ui-clock|ui-title|image-page|local-ui|worker|team-mcp-worker)\.test\.ts)$/;

// Compare source outside static display regions. Never erase interpolated
// expressions, tag attributes that control actions, or a whole changed line.
function skeleton(path:string, source:string) {
  if (source.includes('\0')) throw Error('binary file');
  const parsed=parseSync(path,source);
  if (parsed.errors.length) throw Error('unparsed source');
  const edits:{start:number;end:number;value:string}[]=[];
  // Preserve initializers for names used as call arguments, including
  // nested batch parameters. Shadowed names conservatively share a guard.
  const argumentsUsed=new Set<string>();
  function collect(value:unknown,inArgument=false) {
    if(!value || typeof value!=='object') return;
    const node=value as Record<string,unknown>;
    if(node.type==="ArrowFunctionExpression") inArgument=false;
    if(inArgument && node.type==='Identifier') argumentsUsed.add(String(node.name));
    for(const [key,child] of Object.entries(node)) collect(child,inArgument || (key==='arguments' && !['pageHeader','document'].includes(String((node.callee as {name?:string})?.name))));
  }
  collect(parsed.program);
  function visit(value:unknown,css=false) {
    if(!value || typeof value!=='object') return;
    const node=value as Record<string,unknown>;
    // HTML can also be data for a query, request or write. Do not mask
    // arguments to those calls. Only descend into inline map renderers.
    if(node.type==='CallExpression'){
      const callee=node.callee as {type?:string;computed?:boolean;object?:unknown;property?:{name?:string}};
      if(callee.type==='MemberExpression' && !callee.computed && callee.property?.name==='join') visit(callee.object);
      if(callee.type==='MemberExpression' && !callee.computed && callee.property?.name==='map'){
        const [callback]=node.arguments as {type:string}[];
        if(callback?.type==='ArrowFunctionExpression') visit(callback);
      }
      return;
    }
    if(['TaggedTemplateExpression','NewExpression','Property','AssignmentExpression',
        'ImportDeclaration','ExportAllDeclaration'].includes(String(node.type))) return;
    if(node.type==='IfStatement'||node.type==='ConditionalExpression'){
      visit(node.consequent);
      visit(node.alternate);
      return;
    }
    if(node.type==='VariableDeclarator'){
      const name=(node.id as {name?:string}).name;
      if(!name || argumentsUsed.has(name)) return;
      if(name && /(?:sql|query|params|statement|payload|request|auth|policy)/i.test(name)) return;
      visit(node.init,!!name && /^(?:styles|css|[a-z]+Styles)$/.test(name));
      return;
    }
    if(node.type==='TemplateLiteral'||(node.type==='Literal'&&typeof node.value==='string')){
      const start=Number(node.start),end=Number(node.end);
      const raw=source.slice(start,end);
      if(!css && /\b(?:SELECT\b[\s\S]*?\bFROM|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b/i.test(raw)) return;
      if(css && /^\s*(?:select|update|delete|insert|with|replace|pragma)\s+[a-z*]/i.test(raw.slice(1))) return;
      if(css && !/\{[^{}]*:[^{}]+\}/.test(raw)) return;
      if(!css && !/^\s*</.test(raw.slice(1))) return;
      if(!css && !/<\/?[a-z][a-z0-9]*[\s>]/i.test(raw)) return;
      if(/<\/?(?:script|style|form|input|button|select|textarea|option)\b/i.test(raw)) return;
      const ranges=node.type==='TemplateLiteral'
        ? node.quasis as {start:number;end:number;tail:boolean}[]
        : [{start,end,tail:true}];
      for(const part of ranges){
        const left=part.start+1,right=part.end-(part.tail?1:2);
        const text=source.slice(left,right);
        if(css && /[<]|@import|url\s*\(/i.test(text)) continue;
        const display=css ? '\0' : text
          .replace(/^[^<>]*(?=<\/(?:span|strong|small|h[1-6]|p|li|em|div)>)/i,'\0')
          .replace(/(<[a-z][a-z0-9]*\s+class=")[\w -]+(")/gi,'$1\0$2')
          .replace(/(<(?:h[1-6]|p|li|b|span|small|strong|em|div|summary|a|label|td|th|title|section|header|article|nav)(?:\s+[^<>]*)?>)[^<>]*(?=<|$)/gi,'$1\0');
        if(text!==display) edits.push({start:left,end:right,value:display});
      }
      if(node.type==='TemplateLiteral') visit(node.expressions);
      return;
    }
    for(const child of Object.values(node)) visit(child);
  }
  visit(parsed.program);
  let result=source;
  for(const edit of edits.sort((a,b)=>b.start-a.start))
    result=result.slice(0,edit.start)+edit.value+result.slice(edit.end);
  return result;
}

export function checkScope(paths:string[],read:(path:string)=>[string,string]) {
  if(!paths.some(p=>presentation.test(p)) || paths.some(p=>!presentation.test(p)&&!companion.test(p))) return 'full';
  try {
    for(const path of paths.filter(p=>presentation.test(p))){
      const [before,after]=read(path);
      if(!before || !after || before===after) return 'full';
      if(path==='src/faces/index.ts'){
        const drawing=(s:string)=>s.replace(/(['"])M[MLHVCSQTAZ0-9., +-]+\1/gi,'\0').replace(/#[0-9a-f]{6}\b/gi,'\0');
        if(drawing(before)!==drawing(after)) return 'full';
      }else if(skeleton(path,before)!==skeleton(path,after)) return 'full';
    }
    return 'ui';
  } catch { return 'full'; }
}
export function matrix(scope:string,verifyUI=false) {
  const ui={os:"ubuntu-24.04",node:"24.22.1",suite:"ui"};
  if(scope==="ui") return {include:[ui]};
  return {os:["ubuntu-24.04","ubuntu-26.04"],node:["24.22.1","26.12.1"],
    suite:["static","unit1","unit2","d1","package"],...(verifyUI?{include:[ui]}:{})};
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
      // A regular new Markdown note can accompany a UI edit. Deletions,
      // moves (--no-renames), executable files and other mode changes cannot.
      const summary=git(...diff,'--summary').trim().split('\n').filter(Boolean);
      if(process.env.GITHUB_EVENT_NAME==='push' &&
          summary.every(line=>/^create mode 100644 changes\/[a-z0-9]+(?:-[a-z0-9]+)*\.md$/.test(line.trim())))
        scope=checkScope(paths,path=>[git('show',base+':'+path),git('show','HEAD:'+path)]);
    } catch {
      verifyUI=true;
      console.warn('Cannot establish UI-only changes. Running the full suite.');
    }
  }
  console.log('matrix='+JSON.stringify(matrix(scope,verifyUI)));
}
