export const panelScript = `(()=>{
const panel=document.querySelector('.side-panel');
if(!panel)return;
const toggle=document.getElementById('panel-toggle');
panel.addEventListener('click',event=>{
  if(event.target.closest('a'))toggle.checked=false
});
addEventListener('keydown',event=>{
  if(event.key==='Escape'&&toggle.checked){toggle.checked=false;toggle.focus()}
});
})();`;

export async function panelPolicy(enabled: boolean) {
  const base = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
  if (!enabled) return base;
  const bytes = new TextEncoder().encode(panelScript);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  return base+"; script-src 'sha256-"+btoa(String.fromCharCode(...digest))+"'";
}

export const panelStyles = `
.side-panel{display:flex;flex-direction:column;scroll-padding-bottom:136px}
.side-panel>*{flex:none}
.side-panel .project-picker{position:sticky;bottom:0;margin-top:auto;padding-bottom:36px;background:var(--surface);border-top:1px solid var(--hair);overflow-wrap:anywhere}
.project-picker summary{padding:12px 8px;cursor:pointer;font-size:13px}
.project-picker strong{display:block;font-size:15px}
.project-picker nav{max-height:45dvh;overflow:auto}
.side-panel{position:fixed;inset:0 auto 0 0;z-index:35;width:224px;overflow:auto;background:var(--surface);border-right:1px solid var(--hair);padding:14px 10px 0}
.side-panel .brand{padding-inline:8px;margin-bottom:12px}
.side-panel .brand span{display:inline}
.side-panel .tabs{display:flex;flex-direction:column;position:static;gap:3px;margin:0;padding:0 0 12px;border:0;border-bottom:1px solid var(--hair);background:none;view-transition-name:none}
.side-panel .tabs a{display:flex;flex-direction:row;justify-content:flex-start;align-items:center;gap:12px;min-height:42px;padding:8px 13px;font-size:15px;border-radius:9px}
.side-panel .tabs a .i{display:block;width:20px;height:20px}
.side-panel .tabs a[aria-current]{background:var(--you-wash);color:var(--you);font-weight:700}
.side-panel .tabs a[aria-current]::before{display:none}
.side-panel .scope{margin:16px 10px 4px;font-size:13px;overflow-wrap:anywhere;color:var(--ink2);font-weight:700}
.panel-toggle,.panel-label{display:none}
@media(min-width:971px){body:has(.side-panel){padding-left:224px}
  .top:has(.panel-toggle):not(:has(.who,.roster)){display:none}}
@media(max-width:970px){
  .panel-toggle{display:block;position:absolute;width:1px;height:1px;opacity:0}
  .panel-label{display:grid;place-items:center;min-width:44px;min-height:44px;font-size:22px;cursor:pointer;color:var(--ink)}
  .panel-toggle:focus-visible+.panel-label{outline:2px solid var(--you)}
  .side-panel{display:none;top:calc(var(--head-h) + env(safe-area-inset-top));width:min(300px,100vw);box-shadow:8px 16px 25px #1016341a}
  body:has(.panel-toggle:checked) .side-panel{display:flex}
  body:has(.side-panel):not(.has-bar){padding-bottom:24px}
}
`;

export const rosterStyles = `
.top:has(.roster){position:relative;height:auto;min-height:var(--head-h);padding-block:6px}
.roster{position:relative;display:flex;flex:1;align-items:center;flex-wrap:wrap;min-width:0;gap:3px;white-space:nowrap}
.roster a{min-width:0;width:max-content;max-width:148px;display:grid;grid-template-columns:minmax(0,1fr);justify-items:center;gap:3px;padding:3px 6px;min-height:46px;border-radius:9px;color:var(--ink);font-size:12px;line-height:1.25;text-decoration:none}
.roster a:focus-visible{outline-offset:-3px}
.roster svg{display:block}
.roster b{max-width:100%;min-width:0;text-align:center;white-space:normal;overflow-wrap:anywhere}
.roster small{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
.context-links small{color:var(--ink2);font-size:12px}
.roster a[data-state="オーナー待ち"],.roster a[data-state="オーナーが呼ぶ番"]{color:var(--you);background:var(--you-wash)}
.roster-count{display:none}@media(max-width:970px){.roster-count{display:block;flex:none;align-self:center;font-size:11px}}
@media(max-width:970px){.top:has(.roster){align-items:flex-start;padding-inline:6px}.roster{gap:2px;flex-wrap:nowrap;overflow-x:auto}.roster a{width:max-content;flex:none}}
.top:has(.roster) .who{flex:none;max-width:30%}
.context-links{display:block;margin-top:8px;font-size:14px;overflow-wrap:anywhere}
.context-links ul ul{margin-left:12px;border-left:1px solid var(--hair)}
.context-links ul ul ul ul ul{margin-left:0;border:0}
.context-links a{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:8px 10px;min-height:44px;text-decoration:none;border-radius:9px;color:var(--ink)}
.context-links p{margin:8px 10px;color:var(--ink2)}
.context-links a:hover,.roster a:hover{background:var(--bg)}
.context-links a[aria-current],.roster a[aria-current]{background:var(--you-wash);color:var(--you)}
[id^="dept-"],#unassigned{scroll-margin-top:calc(76px + env(safe-area-inset-top))}
[id^="dept-"]:target>.node,#unassigned:target{outline:2px solid var(--you);outline-offset:2px}
`;
