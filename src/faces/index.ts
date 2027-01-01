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
  // The product behind the agent. Any label other than these gets a plain line.
  kind?: 'claude' | 'codex' | 'grok' | 'antigravity' | (string & {});
};

// The ground a face stands on, six units high under the 48-unit square, so the
// line covers whole pixels at 16, 24 and 48. Each product has its own pattern,
// because color alone fails for some readers. The colors come from each
// product's own pages. No logo or mark is drawn.
type Strip = readonly [fill: string, d: string];
const bar = (x: number, width: number) => `M${x} 48h${width}v6h-${width}z`;
const dot = (x: number) => `M${x} 51a3 3 0 1 0 6 0a3 3 0 1 0 -6 0`;
const grounds: Record<string, { label: string; strips: readonly Strip[] }> = {
  claude: { label: 'Claude', strips: [['#d97757', bar(6, 36)]] },
  codex: { label: 'Codex', strips: [['#6257ff', [6, 16, 26, 36].map(dot).join('')]] },
  // Black and white in turn, so one of them shows on any background.
  grok: { label: 'Grok', strips: [['#ffffff', bar(6, 6) + bar(21, 6) + bar(36, 6)], ['#000000', bar(12, 9) + bar(27, 9)]] },
  antigravity: { label: 'Antigravity', strips: [['#3186ff', bar(6, 9)], ['#00b95c', bar(15, 9)], ['#fbbc04', bar(24, 9)], ['#fc413d', bar(33, 9)]] },
};
/** The name of a known product, or the label as it was registered. Empty when nobody said. */
export const productName = (kind: string) => Object.hasOwn(grounds, kind) ? grounds[kind]!.label : kind === 'unknown' ? '' : kind;
const plainGround: Strip = ['#8a91a8', 'M6 48h36v3h-36z'];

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
  idle: ['M14 22h.01M34 22h.01', 5.6, 'M19 31q5 4 10 0'],
  thinking: ['M17 21h.01M37 21h.01M12 14l6 -2', 4.5, 'M23 31h6'],
  working: ['M14 19v7M34 19v7', 5, 'M21 32h6'],
  waiting: ['M14 14v8m0 7v.1M34 14v8m0 7v.1', 4.5, 'M23 34h2'],
  done: ['M9 24q5 -10 10 0M29 24q5 -10 10 0', 3.6, 'M17 30q5 9 14 0'],
  error: ['M10 18l8 8m-8 0l8 -8M30 18l8 8m-8 0l8 -8', 3.4, 'M19 34q5 -5 10 0'],
  offline: ['M10 25h8m12 0h8', 3.5, 'M23 33h2'],
} as const;

// A gesture is one short movement, then rest. Each frame is a share of the
// gesture, not of the loop, so the rest can differ between names.
type Frame = readonly [at: number, transform: string];
type Gesture = { seconds: number; body?: readonly Frame[]; gaze?: readonly Frame[] };
// Squash and stretch keep the feet on the ground unless lift raises them.
const pose = (x: number, y: number, lift = 0) => `translateY(${+(24 - 24 * y - lift).toFixed(2)}px) scale(${x},${y})`;
const turn = (degrees: number, x = 0) => `translateX(${x}px) rotate(${degrees}deg)`;
const look = (x: number, y = 0) => `${x}px ${y}px`;

// Every gesture starts with a small wind-up and ends by settling back.
const hop: Gesture = { seconds: 1, body: [[.2, pose(1.06, .84)], [.45, pose(.95, 1.03, 3.5)], [.66, pose(1.06, .88)], [.84, pose(.98, 1.03)]] };
const rock: Gesture = { seconds: 1.4, body: [[.14, turn(3)], [.36, turn(-11, -1)], [.6, turn(8, 1)], [.8, turn(-3)]] };
const glance: Gesture = { seconds: 2, body: [[.1, turn(1)], [.22, turn(-4)], [.42, turn(-4)], [.58, turn(4)], [.8, turn(4)]],
  gaze: [[.1, look(.5)], [.22, look(-5)], [.42, look(-5)], [.58, look(5)], [.8, look(5)]] };
const ponder: Gesture = { seconds: 2.2, body: [[.1, turn(-2)], [.26, turn(9, 1)], [.74, turn(9, 1)], [.88, turn(-2)]],
  gaze: [[.26, look(2, -3)], [.74, look(2, -3)]] };
const stretch: Gesture = { seconds: 1.3, body: [[.2, pose(1.06, .86)], [.45, pose(.88, 1.12)], [.62, pose(.88, 1.12)], [.82, pose(1.03, .95)]] };
const gestures: Record<FaceState, { every: readonly [number, number]; moves: readonly Gesture[] }> = {
  idle: { every: [9, 16], moves: [hop, rock, glance] },
  thinking: { every: [9, 15], moves: [ponder, glance, rock] },
  working: { every: [6, 11], moves: [
    { seconds: 1.3, body: [[.12, pose(1.05, .86)], [.28, pose(.96, 1.03, 2.5)], [.42, pose(1.05, .88)], [.58, pose(.96, 1.03, 2.5)], [.74, pose(1.05, .9)], [.88, pose(.99, 1.02)]] },
    { seconds: 1.1, body: [[.14, turn(-3)], [.32, turn(8, 2)], [.48, turn(4, 1)], [.64, turn(8, 2)], [.84, turn(-2)]] },
    stretch,
  ] },
  waiting: { every: [5, 9], moves: [
    { seconds: 1.4, body: [[.13, pose(1.07, .82)], [.3, pose(.94, 1.04, 4)], [.44, pose(1.07, .84)], [.6, pose(.94, 1.04, 4)], [.75, pose(1.06, .88)], [.88, pose(.98, 1.03)]] },
    { seconds: 1.4, body: [[.12, turn(4)], [.26, turn(-12)], [.42, turn(12)], [.58, turn(-10)], [.74, turn(7)], [.88, turn(-2)]] },
    stretch,
  ] },
  done: { every: [8, 14], moves: [hop, rock, stretch] },
  error: { every: [7, 12], moves: [
    { seconds: .9, body: [[.12, turn(0, -1)], [.26, turn(-3, 3.5)], [.4, turn(3, -3.5)], [.54, turn(-2, 3)], [.68, turn(2, -2)], [.84, turn(0, 1)]] },
    { seconds: 1.6, body: [[.12, pose(.98, 1.03)], [.34, pose(1.08, .8)], [.66, pose(1.08, .8)], [.84, pose(.98, 1.03)]] },
    rock,
  ] },
  offline: { every: [11, 18], moves: [
    { seconds: 3, body: [[.45, pose(1.03, .92)], [.6, pose(1.03, .92)]] },
    { seconds: 3, body: [[.4, turn(5)], [.65, turn(5)]] },
    { seconds: 3, body: [[.4, pose(.98, 1.04)], [.75, pose(1.03, .94)]] },
  ] },
};

// The share of the loop after the gesture has no frames, so the face rests.
function keyframes(name: string, property: string, frames: readonly Frame[], share: number) {
  const at = (value: number) => +(value * share * 100).toFixed(2) + '%';
  return `@keyframes ${name}{0%,${at(1)},100%{${property}:none}${frames.map(([when, value]) => `${at(when)}{${property}:${value}}`).join('')}}`;
}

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
  const [eyes, width, mouth] = expressions[state];
  const { kind } = options;
  const known = kind !== undefined && Object.hasOwn(grounds, kind) ? grounds[kind] : undefined;
  const product = known?.label ?? (kind === 'unknown' ? '' : kind);
  const title = (options.title?.trim() || name + ', ' + (state === 'waiting' ? 'waiting for owner' : state)) + (product ? ' · ' + product : '');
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
  // rule and keyframe by state, phase and mode so faces never drive each other.
  // The phase alone decides the gesture, the loop length and the start, because
  // two names with one phase share these rules.
  const phase = hash % 997;
  const cls = `pdface-${state}-${phase}-${motion}`;
  if (motion !== 'off') {
    const { every: [shortest, longest], moves } = gestures[state];
    const gesture = moves[(phase * 7 >> 3) % moves.length];
    const loop = +(shortest + (longest - shortest) * (phase * 389 % 997) / 997).toFixed(2);
    // A hovered face answers at once. Others start somewhere in their own loop.
    const timing = (seconds: number, start: number) =>
      `${seconds}s ease-in-out ${motion === 'hover' ? 0 : -+(seconds * start / 997).toFixed(2)}s infinite`;
    const selector = 'svg.' + cls + (motion === 'hover' ? ':hover' : '') + '>g';
    const start = phase * 613 % 997;
    const share = gesture.seconds / loop;
    const face: string[] = [], frames: string[] = [];
    if (gesture.body) frames.push(keyframes(cls, 'transform', gesture.body, share));
    if (gesture.gaze) {
      frames.push(keyframes(cls + '-gaze', 'translate', gesture.gaze, share));
      face.push(`${cls}-gaze ${timing(loop, start)}`);
    }
    if (state === 'idle') {
      const blink = +(3 + phase * 271 % 997 / 250).toFixed(2);
      frames.push(keyframes(cls + '-blink', 'transform', [[.5, 'scaleY(.14)']], .3 / blink));
      face.push(`${cls}-blink ${timing(blink, phase)}`);
    }
    const rule = `${selector}{transform-origin:24px 24px;animation:${cls} ${timing(loop, start)}}` +
      (face.length ? `${selector}>g{transform-origin:24px 22px;animation:${face.join(',')}}` : '');
    children.push(element('style', {}, frames.join('') +
      (motion === 'always' ? rule : '@media(prefers-reduced-motion:no-preference){' + rule + '}')));
  }
  // Drawn beside the moving group, never inside it: the ground stays still
  // while the face hops. A group here would catch the motion rules too.
  if (kind !== undefined) for (const [fill, d] of known?.strips ?? [plainGround]) children.push(element('path', { d, fill }));
  const face = element('g', { fill: 'none', stroke: ink, strokeLinecap: 'round' },
    element('g', { transform: `translate(${(hash >>> 8) % 3 - 1} ${small ? 2 : 0})` }, ...features));
  // Only the face pales, so the ground names the product in every state.
  children.push(element('g', state === 'offline' ? { opacity: .65 } : {}, body, face));
  return element('svg', { xmlns: 'http://www.w3.org/2000/svg', width: size,
    height: kind === undefined ? size : size * 1.125, viewBox: kind === undefined ? '0 0 48 48' : '0 0 48 54',
    // Gestures may leave the square by a few units. Never cut them at the edge.
    overflow: 'visible', role: 'img', 'aria-label': title, className: cls }, ...children);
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
