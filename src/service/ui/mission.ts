/** How a saved mission is shown. The text itself stays whole, so it still works after /goal. */
import { escape } from './html.ts';

// The first line says what the role brings about. The lines after it are the
// details, one statement each. An older mission is one paragraph. It has no
// lead to take apart, so callers show it as they always did.
export function missionParts(value: unknown): { lead: string; details: string[] } {
  const [lead = '',...details] = String(value ?? '').split('\n').map(line=>line.trim()).filter(Boolean);
  return {lead,details};
}

// Lines that start with "- " are items. A line above items is their heading.
export function missionDetails(details: readonly string[]): string {
  let html = '', items = '';
  const flush = () => { if (items) html += '<ul>'+items+'</ul>'; items = ''; };
  details.forEach((line,index)=>{
    const item = /^[-・]\s*(.+)$/u.exec(line);
    if (item) { items += '<li>'+escape(item[1]!)+'</li>'; return; }
    flush();
    html += /^[-・]/u.test(details[index+1] ?? '') ? '<b>'+escape(line)+'</b>' : '<p>'+escape(line)+'</p>';
  });
  flush();
  return html;
}

export const missionStyles = `
.mission{margin:12px 0}.mission .lead{display:block;font-size:17px;line-height:1.6;font-weight:600;color:var(--ink);margin:0}
.mission details{margin-top:6px;font-size:14px}.mission summary{cursor:pointer;color:var(--ink2);padding:5px 0}
.mission details b{display:block;margin:12px 0 4px}.mission details p{margin:6px 0;line-height:1.65}
.mission ul{margin:0;padding-left:20px;list-style:disc}.mission li{margin:5px 0;line-height:1.6}
.mission .pre{white-space:pre-wrap;margin:0;line-height:1.65}
`;

export function missionBlock(value: unknown): string {
  const {lead,details} = missionParts(value);
  return `<div class="mission"><p class="lead">${escape(lead)}</p>
    ${details.length ? '<details><summary>Mission details</summary>'+missionDetails(details)+'</details>' : ''}</div>`;
}
