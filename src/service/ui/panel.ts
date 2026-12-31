// Only the open/closed preference is stored. No tasks, conversations or membership lists.
export const panelScript = `(()=>{
const panel=document.querySelector('.side-panel');
if(!panel)return;
for(const section of panel.querySelectorAll('details[data-section]')){
  const key='pd.section:'+JSON.stringify([panel.dataset.project,section.dataset.section]);
  try{section.open=localStorage.getItem(key)!=='closed'}catch{}
  section.addEventListener('toggle',()=>{
    try{if(section.open)localStorage.removeItem(key);else localStorage.setItem(key,'closed')}catch{}
  });
}
const toggle=document.getElementById('panel-toggle');
addEventListener('keydown',event=>{
  if(event.key==='Escape'&&toggle.checked){toggle.checked=false;toggle.focus()}
});
})();`;

export async function panelPolicy(enabled: boolean) {
  const base = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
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
  .top:has(.panel-toggle):not(:has(.who)){display:none}}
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
.roster{min-width:0;background:var(--surface);color:var(--ink);padding:6px;border-radius:var(--r2);font-size:14px;overflow-wrap:anywhere}
.roster details{margin:0}
.roster details details{margin-left:8px;border-left:1px solid var(--hair);padding-left:3px}
.roster details details details details details{margin-left:0;padding-left:0;border-left:0}
.roster summary{cursor:pointer;padding:8px 6px;font-weight:700;color:var(--ink);border-radius:8px}
.roster summary::marker{color:var(--ink2);font-size:12px}
.roster a{display:grid;grid-template-columns:8px minmax(0,1fr) auto;align-items:center;gap:0 7px;min-height:44px;padding:5px 7px;border-radius:8px;text-decoration:none;color:var(--ink)}
.roster a:hover,.roster summary:hover{background:var(--bg)}
.roster a[aria-current]{background:var(--you-wash);box-shadow:inset 3px 0 var(--you)}
.roster a::before{content:"";width:8px;height:8px;border-radius:50%;background:var(--edge)}
.roster a[data-state="作業中"]::before{background:var(--land)}
.roster a[data-state="相談中"]::before{background:var(--stuck)}
.roster small,.roster p{color:var(--ink2);font-size:12px}
.roster a span{grid-column:2/-1;color:var(--you);font-size:12px;font-weight:700}
.roster p{margin:4px 8px 8px}
`;
