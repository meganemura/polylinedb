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
.side-panel{position:fixed;inset:0 auto 0 0;z-index:35;width:224px;overflow:auto;background:var(--surface);border-right:1px solid var(--hair);padding:14px 10px 36px}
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
  body:has(.panel-toggle:checked) .side-panel{display:block}
  body:has(.side-panel):not(.has-bar){padding-bottom:24px}
}
`;

export const rosterStyles = `
.roster{display:flex;align-items:center;min-width:0;gap:4px;overflow-x:auto;scrollbar-width:thin;white-space:nowrap}
.roster a{flex:none;display:grid;grid-template-columns:24px auto;align-items:center;gap:0 8px;padding:4px 10px;min-height:44px;border-radius:9px;color:var(--ink);font-size:14px;line-height:1.3;text-decoration:none}
.roster a:focus-visible{outline-offset:-3px}
.roster a span{grid-row:span 2}
.roster svg{display:block}
.roster b{max-width:15ch;overflow:hidden;text-overflow:ellipsis}
.roster small,.context-links small{color:var(--ink2);font-size:12px}
.roster a[data-state="オーナー待ち"] small,.roster a[data-state="オーナーが呼ぶ番"] small{color:var(--you);font-weight:700}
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
