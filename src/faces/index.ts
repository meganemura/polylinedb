// One drawing for standalone SVG and host-supplied React. No DOM or runtime clock.
export const states = ['idle', 'thinking', 'working', 'waiting', 'done', 'error', 'offline'] as const;
export type FaceState = typeof states[number];
export type FaceOptions = {
  name: string;
  size?: number;
  colors?: readonly string[];
  square?: boolean;
  slot?: number;
  title?: string;
  state?: FaceState;
  motion?: 'auto' | 'always' | 'hover' | 'off';
};

const palette = ['#b9a5ff', '#64dac0', '#eda9d5', '#ffb66e', '#94cefb', '#f69eac'];
const outlines = [
  '', // circle
  'M12 1H36Q47 1 47 12V36Q47 47 36 47H12Q1 47 1 36V12Q1 1 12 1Z',
  'M24 1C33 1 48 26 47 36Q46 47 24 47Q2 47 1 36C0 26 15 1 24 1Z',
  'M24 1C32 1 47 16 47 24S32 47 24 47S1 32 1 24S16 1 24 1Z',
  'M24 5C39 -7 55 9 43 24C55 39 39 55 24 43C9 55 -7 39 5 24C-7 9 9 -7 24 5Z',
  'M1 12Q1 0 13 6L24 10L35 6Q47 0 47 12V27Q47 47 24 47Q1 47 1 27Z',
];
function nameHash(name:string) {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return hash;
}

// Assign in registration order, independent of activity or display order.
// Exhaust the shapes for the preferred color before moving to another color.
export function faceSlots(names:readonly string[]) {
  const used = new Set<number>(), slots = new Map<string,number>();
  const capacity = palette.length * outlines.length;
  for (const name of names) {
    if (slots.has(name)) continue;
    const hash = nameHash(name);
    let slot = 0;
    for (let i=0;i<capacity;i++) {
      const shape = ((hash >>> 8) + i) % outlines.length;
      const color = (hash + Math.floor(i/outlines.length)) % palette.length;
      slot = shape * palette.length + color;
      if (!used.has(slot)) break;
    }
    slots.set(name,slot);
    used.add(slot);
  }
  return slots;
}

// Paths use a 48-unit canvas. The neutral eye centers are 20 units apart.
const expressions = {
  idle: ['M14 22h.01M34 22h.01', 5.6, 'M19 31q5 4 10 0', 5, '50%{transform:translateY(1px) scaleY(.95)}'],
  thinking: ['M17 21h.01M37 21h.01M12 14l6 -2', 4.5, 'M23 31h6', 3, '35%,58%{transform:translate(-1.5px,-1px) scale(.93,.95)}'],
  working: ['M14 19v7M34 19v7', 5, 'M21 32h6', 1.6, '25%{transform:translateX(-1px) scaleX(.95)}75%{transform:translateX(1px) scaleX(.95)}'],
  waiting: ['M14 14v8m0 7v.1M34 14v8m0 7v.1', 4.5, 'M23 34h2', 2.2, '10%,30%{transform:translateY(-1.5px) scaleY(.93) scaleY(.91)}20%,40%{transform:none}'],
  done: ['M9 24q5 -10 10 0M29 24q5 -10 10 0', 3.6, 'M17 30q5 9 14 0', 3, '18%{transform:translateY(2px) scaleY(.91)}32%{transform:translateY(-2px) scaleY(.91)}48%{transform:none}'],
  error: ['M10 18l8 8m-8 0l8 -8M30 18l8 8m-8 0l8 -8', 3.4, 'M19 34q5 -5 10 0', 3.2, '8%,16%{transform:translateX(-1px) scaleX(.95)}12%,20%{transform:translateX(1px) scaleX(.95)}24%{transform:none}'],
  offline: ['M10 25h8m12 0h8', 3.5, 'M23 33h2', 5, '50%{transform:translateY(1.5px) scaleY(.93)}'],
} as const;

type Attrs = Record<string, string | number>;
type ElementFactory<T> = (tag: string, attrs: Attrs, ...children: (T | string)[]) => T;

function draw<T>(element: ElementFactory<T>, options: FaceOptions): T {
  const { name, size = 24, state = 'idle', motion = 'auto', colors = palette } = options;
  if (!Number.isFinite(size) || size <= 0) throw new RangeError('Expected a positive face size');
  if (!states.includes(state) || !['auto', 'always', 'hover', 'off'].includes(motion)) throw new TypeError('Invalid face state or motion');
  if (!colors.length || !colors.every(c => /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(c))) throw new TypeError('Expected hex colors');
  const hash = nameHash(name);
  const slot = options.slot;
  if (slot !== undefined && (!Number.isInteger(slot) || slot<0 || slot>=outlines.length*palette.length)) throw new RangeError('Invalid face slot');
  const color = colors[(slot === undefined ? hash : slot % palette.length) % colors.length];
  const outline = slot === undefined || options.square ? '' : outlines[Math.floor(slot/palette.length)];
  const hex = color.length === 4 ? color.slice(1).replace(/./g, '$&$&') : color.slice(1);
  const [r, g, b] = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16));
  const ink = r * 299 + g * 587 + b * 114 < 126000 ? '#fff' : '#1b2436';
  const [eyes, width, mouth, seconds, frames] = expressions[state];
  const title = options.title?.trim() || name + ', ' + (state === 'waiting' ? 'waiting for owner' : state);
  const small = size < 24;
  const children = [element('title', {}, title)];
  const body =
    outline ? element('path',{d:outline,fill:color}) : element('rect', { width: 48, height: 48, rx: options.square ? 0 : 24, fill: color });
  const variant = slot === undefined ? 0 : (hash >>> 16) % 3;
  const ring = 'M10 22a4 4 0 1 0 8 0a4 4 0 1 0 -8 0M30 22a4 4 0 1 0 8 0a4 4 0 1 0 -8 0';
  // Reserve crosses, exclamation marks and closed eyes for their status.
  const custom = state === 'working' ? [eyes,ring+'M21 13h6','M14 24h.01M34 24h.01']
    : state === 'idle' ? [eyes,ring,'M14 19v6M34 19v6'] : [eyes];
  const features = [element('path', { d: custom[variant] ?? eyes, strokeWidth: variant===1 && custom.length>1 ? 3 : width })];
  if (state === "working" && variant === 2) features.push(element('path', { d: 'M10 15l8 2.5M38 15l-8 2.5', strokeWidth: 2.5 }));
  if (!small) features.push(element('path', { d: mouth, strokeWidth: 2.5 }));
  // A style inside an inline SVG shares the document cascade. Scope every
  // animation by state, phase and mode so adjacent static faces stay still.
  const phase = hash % 997;
  const cls = `pdface-${state}-${phase}-${motion}`;
  if (motion !== 'off') {
    const selector = 'svg.' + cls + (motion === 'hover' ? ':hover' : '') + '>g';
    // A shift of d needs at least d/24 compression on that axis, even for a square.
    const timing = `${seconds}s ease-in-out -${phase * seconds / 997}s infinite`;
    const rule = `${selector}{transform-origin:24px 24px;animation:pdface-${state} ${timing}}` +
      (state === 'idle' ? `${selector}>g{transform-origin:24px 22px;animation:pdface-blink ${timing}}` : '');
    const blink = state === 'idle' ? '@keyframes pdface-blink{42%,47%{transform:none}45%{transform:scaleY(.14)}}' : '';
    children.push(element('style', {}, `@keyframes pdface-${state}{${frames}}` + blink +
      (motion === 'always' ? rule : '@media(prefers-reduced-motion:no-preference){' + rule + '}')));
  }
  const face = element('g', { fill: 'none', stroke: ink, strokeLinecap: 'round' },
    element('g', { transform: `translate(${(hash >>> 8) % 3 - 1} ${small ? 2 : 0})` }, ...features));
  if (motion === 'off') children.push(body, face);
  else children.push(element('g', {}, body, face));
  return element('svg', { xmlns: 'http://www.w3.org/2000/svg', width: size, height: size, viewBox: '0 0 48 48',
    role: 'img', 'aria-label': title, className: cls, opacity: state === 'offline' ? .65 : 1 }, ...children);
}

function escape(value: string) {
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '�')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}
const attributes: Record<string, string> = { className: 'class', strokeWidth: 'stroke-width', strokeLinecap: 'stroke-linecap' };
export function faceSvg(options: FaceOptions): string {
  return draw<string>((tag, attrs, ...children) => {
    const fields = Object.entries(attrs).map(([key, value]) => ` ${attributes[key] ?? key}="${escape(String(value))}"`).join('');
    const content = tag === 'title' ? escape(children.join('')) : children.join('');
    return `<${tag}${fields}>${content}</${tag}>`;
  }, options);
}

export function createFaceComponent<T>(createElement: ElementFactory<T>) {
  return function Face(props: FaceOptions) { return draw(createElement, props); };
}
