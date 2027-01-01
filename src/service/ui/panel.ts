export const panelScript = `(()=>{
const panel=document.querySelector('.side-panel');
if(!panel)return;
const toggle=document.getElementById('panel-toggle');
// The header may hold several rows of agents. CSS needs its height to leave only the menu and the logo on a phone.
const frame=document.querySelector('.frame'),head=frame.firstElementChild,home=head.firstElementChild;
const measure=()=>{
  document.documentElement.style.setProperty('--frame-h',head.offsetHeight+'px');
  const rest=head.offsetHeight-home.offsetHeight;
  frame.classList.toggle('small',rest>12&&scrollY>=rest-1);
};
// The observer answers after the browser has scrolled to the address of a row, so the first height is set here.
measure();
new ResizeObserver(measure).observe(head);
addEventListener('scroll',measure,{passive:true});
const modal=panel.querySelector("#projects-modal");
if(modal){
  const trigger=panel.querySelector("[commandfor=projects-modal]");
  trigger.addEventListener("click",event=>{event.preventDefault();modal.showModal()});
  modal.addEventListener("click",event=>{if(event.target===modal)modal.close()});
  modal.addEventListener("close",()=>trigger.focus());
}
panel.addEventListener('click',event=>{
  if(event.target.closest('a'))toggle.checked=false
});
// One tip for every face and every box. The title is its text, and stays when no script runs.
const tip=document.createElement('div');
tip.className='face-tip';tip.hidden=true;
document.body.append(tip);
for(const link of document.querySelectorAll('.face-link[title],.tipped[title]')){link.dataset.tip=link.title;link.removeAttribute('title')}
// The face with the keyboard focus, while the tip is its own.
let source=null,hideTimer;
const held=()=>{
  const link=document.activeElement?.closest('[data-tip]');
  return !tip.hidden&&(link===source||tip.contains(document.activeElement))?source:null;
};
const point=event=>{
  clearTimeout(hideTimer);
  if(tip.contains(event.target))return;
  const link=event.target.closest?.('[data-tip]');
  // A scroll puts a resting pointer over something new, which must not take the tip of the focused face.
  if(!link&&held())return;
  if(!link){
    if(source?.dataset.action)hideTimer=setTimeout(unpoint,220);
    else unpoint();
    return;
  }
  tip.hidden=false;
  if(link!==source){
    source=link;
    tip.textContent=link.dataset.tip;
    if(link.dataset.action){
      const action=document.createElement('a');
      action.href=link.dataset.action;action.rel='noreferrer';
      action.textContent='開く · '+link.dataset.host;
      tip.append(action);
    }
  }
  const face=link.getBoundingClientRect(),box=tip.getBoundingClientRect(),below=face.bottom+6;
  tip.style.left=Math.max(6,Math.min(face.left+(face.width-box.width)/2,document.documentElement.clientWidth-box.width-6))+'px';
  tip.style.top=(below+box.height>innerHeight?face.top-box.height-6:below)+'px';
};
const unpoint=()=>{tip.hidden=true;source=null};
addEventListener('pointerover',point);
addEventListener('focusin',point);
addEventListener('focusout',event=>{if(!tip.contains(event.relatedTarget))unpoint()});
addEventListener('keydown',event=>{
  if(event.key!=='Tab'||!source)return;
  const action=tip.querySelector('a');
  if(!action)return;
  if(!event.shiftKey&&event.target===source){event.preventDefault();action.focus()}
  else if(event.target===action){
    const face=source;
    if(event.shiftKey)event.preventDefault();
    face.focus();
  }
});
document.documentElement.addEventListener('pointerleave',unpoint);
// Tab scrolls the page to a face outside the view, so the tip of the focused face follows it. Any other tip goes.
addEventListener('scroll',()=>{
  const link=held();
  if(link)point({target:link});else unpoint();
},{capture:true,passive:true});
addEventListener('keydown',event=>{
  if(event.key==='Escape')unpoint();
  if(!modal?.open&&event.key==='Escape'&&toggle.checked){toggle.checked=false;toggle.focus()}
});
})();`;

export async function panelPolicy(enabled: boolean, script = panelScript) {
  const base = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
  if (!enabled) return base;
  const bytes = new TextEncoder().encode(script);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  return base+"; script-src 'sha256-"+btoa(String.fromCharCode(...digest))+"'";
}

export const panelStyles = `
.outcomes{max-width:780px;margin:auto;overflow-wrap:anywhere}
.outcomes header,.outcomes h2{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px}
.outcomes nav{display:flex;padding:4px;background:var(--surface);border:1px solid var(--hair);border-radius:12px}
.outcomes nav a{padding:9px 14px;text-decoration:none;border-radius:8px;font-weight:600}
.outcomes nav a[aria-current]{background:var(--you-wash);color:var(--you)}
.outcomes section{padding:18px 0}
.outcomes h2{justify-content:flex-start;margin:0}
.outcomes h2 a{font-size:clamp(21px,2.4vw,26px);line-height:1.35;color:var(--ink);font-weight:700;text-decoration:none;min-width:0}
.outcomes h2 a:hover{color:var(--you);text-decoration:underline}
.light{font-family:"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",var(--sans)}
.outcomes .sign{font-size:30px;line-height:1}
.outcomes .standing{margin:6px 0 10px;color:var(--ink2);font-size:14px}.outcomes .standing b{font-size:17px;color:var(--ink)}
.outcomes h3{margin:12px 0 4px;font-size:17px;line-height:1.55;letter-spacing:normal}
.outcomes ul{list-style:none;margin:0;padding:0}.outcomes .mission ul{list-style:disc;padding-left:20px}
.outcomes .bars{margin-top:18px}.earlier{margin:8px 0}.earlier summary{cursor:pointer;color:var(--ink2);font-size:14px;padding:6px 0}.bars a{display:grid;grid-template-columns:minmax(0,13em) minmax(0,1fr) 3.6em minmax(0,11em);gap:4px 14px;align-items:center;padding:8px;color:var(--ink);text-decoration:none;border-radius:10px;line-height:1.35}
.bars a:hover{background:var(--surface)}.bars b{text-align:right;white-space:nowrap}
.bar-name{display:flex;gap:8px;min-width:0;font-weight:600}
.gauge{display:block;width:100%;height:16px;border-radius:8px;overflow:hidden}
.gauge .track{fill:var(--hair)}.gauge .fill{fill:var(--agents)}.gauge.past .fill{opacity:.35}
.outcome-tree>li>ul,.outcome-tree ul ul{margin-left:13px}.outcome-tree>li>ul,.outcome-tree li li>ul{padding-left:20px;border-left:2px solid var(--hair)}
.outcome-tree li li{border-top:1px solid var(--hair)}
.report+.report{margin-top:14px;padding-top:4px;border-top:1px dashed var(--hair)}
@media(max-width:720px){.bars a{grid-template-columns:minmax(0,1fr) auto;gap:5px 10px}.gauge{grid-row:2;grid-column:1/-1;height:12px}.bars b{grid-column:2;grid-row:1}.bars small{grid-column:1/-1}.outcome-tree>li>ul,.outcome-tree li li>ul{margin-left:4px;padding-left:12px}}
.outcomes p{margin:8px 0 12px;line-height:1.65}
.outcomes small{color:var(--ink2);font-size:13px}
.side-panel{display:flex;flex-direction:column;scroll-padding-bottom:136px}
.side-panel>*{flex:none}
.side-panel>.context-links{flex:0 1 auto;overflow:auto;min-height:112px}
.owner-items{margin:12px 0 4px;border-radius:9px;background:var(--you-wash)}
.pending-link{display:flex;justify-content:space-between;padding:10px 13px 6px;color:var(--you);font-size:14px;font-weight:700;text-decoration:none}
.owner-items ul{list-style:none;margin:0;padding:0 0 6px}
.owner-items li a{display:block;padding:6px 13px;color:var(--ink);font-size:13px;line-height:1.45;text-decoration:none;overflow-wrap:anywhere}
.owner-items li a:hover span,.owner-items .more:hover{text-decoration:underline}
.owner-items li span{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
.owner-items li .owner-question{display:block;overflow-wrap:anywhere}
.owner-items small{overflow-wrap:anywhere;display:block;color:var(--ink2);font-size:12px}
.owner-items .more{display:block;padding:4px 13px 12px;color:var(--you);font-size:13px;text-decoration:none}
.panel-bottom{margin-top:auto;padding-top:24px;overflow-wrap:anywhere}
.panel-settings{padding:12px 8px;font-size:14px}
.panel-settings summary{cursor:pointer}
.panel-settings small,.project-picker small{color:var(--ink2)}
.panel-settings input,.panel-settings button,.project-picker button{max-width:100%;padding:8px;border:1px solid var(--hair);border-radius:8px;background:var(--surface);color:inherit;font:inherit}
.panel-settings form{display:flex;gap:4px}
.panel-settings input{min-width:0;flex:1}
.panel-settings button{flex:none}
.side-panel .project-picker{position:sticky;bottom:0;padding-bottom:36px;background:var(--surface);border-top:1px solid var(--hair)}
.project-picker>button{width:100%;text-align:left;border:0;font-size:13px;padding:12px 8px;cursor:pointer}
.project-picker strong{display:block;font-size:15px}
#projects-modal{width:min(560px,94vw);max-height:85dvh;background:var(--surface);color:var(--ink);padding:0;border:1px solid var(--hair);border-radius:16px;margin:auto;box-shadow:0 20px 70px #10163433}
#projects-modal::backdrop{background:#10163466}
#projects-modal form{position:sticky;top:0;background:var(--surface);display:flex;align-items:center;justify-content:space-between;padding:12px 18px;border-bottom:1px solid var(--hair)}
#projects-modal button{width:40px;font-size:18px;cursor:pointer}
#projects-modal nav{display:grid;gap:4px;padding:10px}
#projects-modal a{display:block;padding:12px;color:inherit;border-radius:10px;text-decoration:none;font-weight:600}
#projects-modal small{display:block;font-size:13px;margin-top:5px;font-weight:400}
#projects-modal a[aria-current],#projects-modal a:hover,.project-picker>button:hover{background:var(--you-wash);color:var(--you)}
/* One header over the whole width. The menu hangs from its lower edge, so it starts at the right place for any number of rows. */
.frame{position:sticky;top:0;z-index:40;view-transition-name:top}
.frame .top{position:static;view-transition-name:none}
.home{display:flex;align-items:center;flex:none;height:var(--head-h)}
.home .brand span{display:inline}
.home .brand b{transition:transform .45s cubic-bezier(.3,1.5,.6,1)}
.side-panel{position:absolute;top:100%;left:0;height:calc(100dvh - 100%);width:224px;overflow:auto;background:var(--surface);border-right:1px solid var(--hair);padding:14px 10px 0}
:where(main :is([id],a,button,input,select,summary,textarea)){scroll-margin-top:calc(var(--head-h) + 12px)}
.side-panel .tabs{display:flex;flex-direction:column;position:static;gap:3px;margin:0;padding:0 0 12px;border:0;border-bottom:1px solid var(--hair);background:none;view-transition-name:none}
.side-panel .tabs a{display:flex;flex-direction:row;justify-content:flex-start;align-items:center;gap:12px;min-height:42px;padding:8px 13px;font-size:15px;border-radius:9px}
.side-panel .tabs a .i{display:block;width:20px;height:20px}
.side-panel .tabs a[aria-current]{background:var(--you-wash);color:var(--you);font-weight:700}
.side-panel .tabs a[aria-current]::before{display:none}
.side-panel .scope{margin:16px 10px 4px;font-size:13px;overflow-wrap:anywhere;color:var(--ink2);font-weight:700}
.panel-toggle,.panel-label{display:none}
@media(min-width:971px){body:has(.side-panel){padding-left:224px}
  .frame{margin-left:-224px}.frame .top{--head-h:64px;padding-left:12px;gap:0}.home{width:212px}
  .frame~main{--head-h:var(--frame-h,64px)}}
@media(max-width:970px){
  .panel-toggle{display:block;position:absolute;width:1px;height:1px;opacity:0}
  /* The logo stands midway between the drawn lines of the menu and the first agents, not between their boxes. */
  .home .brand{padding-right:13px}
  .panel-label{position:relative;display:grid;place-items:center end;box-sizing:border-box;margin-left:-6px;padding-right:4px;min-width:44px;min-height:44px;cursor:pointer;color:var(--ink)}
  .panel-label svg{width:22px;height:22px}
  .panel-label b{position:absolute;top:-4px;left:29px;min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:var(--you);color:var(--on);font-size:12px;line-height:18px;text-align:center}
  .panel-toggle:focus-visible+.panel-label{outline:2px solid var(--you)}
  /* The agents scroll away. The menu and the logo start in the middle of the header and stop at the top of the screen. */
  .frame{--home-h:calc(var(--head-h) + env(safe-area-inset-top));top:min(0px,calc(var(--home-h) + 1px - var(--frame-h,0px)))}
  .frame .top{gap:0;padding-top:0}
  .home{position:sticky;top:0;z-index:1;align-self:center;height:var(--home-h);padding-top:env(safe-area-inset-top)}
  .home:has(~.roster) .brand span{position:absolute;left:calc(100% - 7px);opacity:0;transform:translateX(-8px);transition:opacity .25s,transform .25s}
  .frame .roster{transition:opacity .15s,visibility .15s}
  .frame.small .roster{opacity:0;visibility:hidden}
  .frame.small .brand span{opacity:1;transform:none}
  .frame.small .brand b{transform:rotate(360deg)}
  .frame.small .side-panel{height:calc(100dvh - var(--home-h))}
  .side-panel{display:none;width:min(300px,100vw);box-shadow:8px 16px 25px #1016341a}
  body:has(.panel-toggle:checked) .side-panel{display:flex}
  body:has(.side-panel){padding-bottom:24px}
}
@media(prefers-reduced-motion:reduce){.home .brand b,.home .brand span,.frame .roster{transition:none!important}}
`;

export const rosterStyles = `
.top:has(.roster){height:auto;min-height:var(--head-h);padding-block:6px}
.roster{display:flex;align-items:center;gap:12px;flex:1;min-width:0;white-space:nowrap}
.roster>div{display:flex;flex-direction:column;align-items:flex-start;gap:4px;flex:1;min-width:0}
.roster-row{display:flex;align-items:center;flex-wrap:wrap;gap:4px 14px;max-width:100%}
.roster-group{display:inline-flex;align-items:center;flex-wrap:wrap;gap:2px}
/* Every group of faces has one shape on every page, so their words and faces start on one line. Only the colors differ. */
.roster-group,.crew,.faces{padding:0 6px 0 10px;border-radius:10px;background:var(--bg);box-shadow:inset 0 -2px var(--edge)}
/* The words hang to the left of the faces, so a second line of faces starts below the first. */
.faces{align-items:center;padding:5px 6px 7px 121px}.faces .roster-count{width:106px;margin-left:-111px;white-space:nowrap}
.crew{min-height:38px;background:var(--surface)}
.roster-group.on,.faces.on{background:var(--agents-wash);box-shadow:inset 0 -2px var(--agents)}
.resting .roster-group,.crew.resting,.faces.resting{background:var(--hair)}
/* Only the face fades. The ground below it names the product, so it keeps its color in every state. */
.still svg>g,.resting svg>g{opacity:.5;filter:saturate(.35)}
:is(.face-link:is(:hover,:focus-visible),.face-chip:hover) svg>g{opacity:1;filter:none}
.roster-count{flex:none;color:var(--ink2);font-size:13px;font-weight:400}.roster-count b{font-weight:700;color:var(--ink)}
.roster-row .roster-count,.crew .roster-count{margin-right:6px;font-size:12px}
.face-link{position:relative;flex:none;display:grid;place-items:center;width:40px;height:40px;border-radius:9px;text-decoration:none}
.face-link:focus-visible{outline-offset:-3px}
.face-link svg{display:block;pointer-events:none}
.face-link .leads{position:absolute;top:0;right:1px;color:var(--you);font-size:12px;line-height:1;pointer-events:none}
.face-tip:has(a){pointer-events:auto}
.face-tip a{display:block;color:inherit;text-decoration:underline}
.face-tip{position:fixed;z-index:60;max-width:calc(100vw - 12px);padding:7px 11px;border-radius:8px;background:var(--ink);color:var(--bg);font-size:13px;line-height:1.5;white-space:pre-line;overflow-wrap:anywhere;pointer-events:none}
.crew{display:flex;flex-wrap:wrap;align-items:center;gap:2px;width:fit-content;max-width:100%;margin:2px 0}
.context-links small{color:var(--ink2);font-size:12px}
.face-link[data-state="オーナー確認待ち"],.face-link[data-state="オーナー対応待ち"]{color:var(--you);background:var(--you-wash)}
@media(max-width:970px){.top:has(.roster){padding:0 6px}.roster{padding-block:6px}.roster{flex-direction:column;align-items:stretch;gap:2px}.roster-row{flex-wrap:nowrap;overflow-x:auto}.roster-group{flex-wrap:nowrap}.roster>div>.resting{align-self:stretch}.roster>div{width:100%}}
.context-links{display:block;margin-top:8px;font-size:14px;overflow-wrap:anywhere}
.context-links ul ul{margin-left:12px;border-left:1px solid var(--hair)}
.context-links ul ul ul ul ul{margin-left:0;border:0}
.context-links a{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:8px 10px;min-height:44px;text-decoration:none;border-radius:9px;color:var(--ink)}
.context-links p{margin:8px 10px;color:var(--ink2)}
.context-links .menu-heading{margin:10px 10px 2px;color:var(--ink2);font-size:12px;line-height:1.5;font-weight:700;letter-spacing:.02em}
.menu-heading small{font-weight:400}
.panel-bottom .context-links{padding-top:4px;border-top:1px solid var(--hair)}
.agent-list{margin-top:18px}.agent-list h2 small{color:var(--ink2);font-weight:400}
.agent-list ul{list-style:none;margin:6px 0 0;padding:0;border:1px solid var(--hair);border-radius:12px;background:var(--surface);overflow:hidden}
.agent-list li+li{border-top:1px solid var(--hair)}
.agent-list a{display:grid;grid-template-columns:24px minmax(150px,1.2fr) minmax(110px,1fr) 104px minmax(0,2fr) 176px;align-items:center;gap:2px 12px;min-height:44px;padding:8px 14px;color:var(--ink);text-decoration:none;font-size:14px}
.agent-list a:hover{background:var(--bg)}.agent-list a:focus-visible{outline-offset:-3px}
.agent-list a>*{min-width:0;overflow-wrap:anywhere}.agent-list svg{display:block}
.agent-list .of,.agent-list small,.agent-list .still .state{color:var(--ink2)}.agent-list .on .state{font-weight:700}
.agent-list small{font-size:12px;white-space:nowrap;text-align:right}.agent-list .doing{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
.agent-list .resting{background:var(--hair)}
@media(max-width:970px){.agent-list a{grid-template-columns:24px minmax(0,1fr) auto}.agent-list a>span:first-child{grid-row:1/4;align-self:start}.agent-list b{grid-column:2}.agent-list .state{grid-area:1/3}.agent-list .of{grid-area:2/2}.agent-list small{grid-area:2/3}.agent-list .doing{grid-column:2/-1}}
.context-links a:hover{background:var(--bg)}.face-link:hover{background:var(--surface)}
.context-links a[aria-current],.face-link[aria-current]{background:var(--you-wash);color:var(--you)}
[id^="dept-"]:target>.node,#unassigned:target{outline:2px solid var(--you);outline-offset:2px}
`;
