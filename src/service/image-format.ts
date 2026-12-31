/** The caller caps bytes at 2 MiB. This checks framing, not successful rendering. */
export function matchesImage(bytes: Uint8Array, mime: string): boolean {
  if (mime === 'image/png') return png(bytes);
  if (mime === 'image/svg+xml') return svg(bytes);
  return false;
}

const signature = [137, 80, 78, 71, 13, 10, 26, 10];
const depths = new Map([
  [0, [1, 2, 4, 8, 16]], [2, [8, 16]], [3, [1, 2, 4, 8]], [4, [8, 16]], [6, [8, 16]],
]);
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let i = 0; i < 8; i++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value;
});

// Check critical chunk order and CRCs. Leave compressed data and ancillary
// chunk semantics to the decoder.
function png(bytes: Uint8Array): boolean {
  if (bytes.length < 33 || !signature.every((b, i) => bytes[i] === b)) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const depth = bytes[24], color = bytes[25];
  let palette = false, data = false, ended = false, payload = 0;
  for (let start = 8; start + 12 <= bytes.length;) {
    const size = view.getUint32(start);
    const end = start + 8 + size;
    if (end + 4 > bytes.length) return false;
    const type = String.fromCharCode(...bytes.subarray(start + 4, start + 8));
    if (!/^[a-zA-Z]{2}[A-Z][a-zA-Z]$/.test(type)) return false;
    let crc = 0xffffffff;
    for (let i = start + 4; i < end; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[i]) & 255];
    if ((~crc >>> 0) !== view.getUint32(end)) return false;

    if (start === 8) {
      if (type !== 'IHDR' || size !== 13) return false;
      for (const offset of [16, 20]) if (view.getInt32(offset) <= 0) return false;
      if (!depths.get(color)?.includes(depth) || bytes[26] || bytes[27] || bytes[28] > 1) return false;
    } else if (type === 'PLTE') {
      if (palette || data || color === 0 || color === 4 || !size || size % 3 || size > 768) return false;
      if (color === 3 && size > 3 * (1 << depth)) return false;
      palette = true;
    } else if (type === 'IDAT') {
      if (ended || (color === 3 && !palette)) return false;
      data = true;
      payload += size;
    } else if (type === 'IEND') {
      return payload > 0 && size === 0 && end + 4 === bytes.length;
    } else {
      if (type[0] <= 'Z') return false;
      if (data) ended = true;
    }
    start = end + 4;
  }
  return false;
}

const elements = new Set('g path rect circle ellipse line polyline polygon text tspan title desc'.split(' '));
const attributes = new Set([
  'width', 'height', 'viewBox', 'preserveAspectRatio', 'version', 'transform',
  'x', 'y', 'dx', 'dy', 'cx', 'cy', 'r', 'rx', 'ry', 'x1', 'x2', 'y1', 'y2', 'd', 'points',
  'fill', 'fill-opacity', 'fill-rule', 'opacity', 'stroke', 'stroke-width', 'stroke-opacity',
  'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'font-size', 'font-weight',
  'text-anchor', 'dominant-baseline',
]);

// Standalone UTF-8 SVG with simple geometry and text, at most 64 levels deep.
// No entities, comments, styles, links or namespace changes. Restrict paint to
// simple colors and exclude CSS escapes. Geometry values are left to the renderer.
function svg(bytes: Uint8Array): boolean {
  let source: string;
  try {
    source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return false;
  }
  if (/[&\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/.test(source)) return false;
  const declaration = /^<\?xml[ \t\r\n]+version=(["'])1\.0\1(?:[ \t\r\n]+encoding=(["'])utf-8\2)?[ \t\r\n]*\?>/i;
  let pos = source.startsWith('<?xml') ? declaration.exec(source)?.[0].length ?? 0 : 0;
  const tag = /<(\/?)([A-Za-z]+)/y;
  const attr = /[ \t\r\n]+([A-Za-z-]+)[ \t\r\n]*=[ \t\r\n]*(?:"([^"<]*)"|'([^'<]*)')/y;
  const finish = /[ \t\r\n]*(\/?)>/y;
  const stack: string[] = [];
  let root = false;
  while (pos < source.length) {
    const next = source.indexOf('<', pos);
    if (!stack.length && /[^ \t\r\n]/.test(source.slice(pos, next < 0 ? source.length : next))) return false;
    if (next < 0) break;
    tag.lastIndex = next;
    const match = tag.exec(source);
    if (!match) return false;
    const [, closing, name] = match;
    pos = tag.lastIndex;
    if (closing) {
      finish.lastIndex = pos;
      if (stack.pop() !== name || finish.exec(source)?.[1] !== '') return false;
      pos = finish.lastIndex;
      continue;
    }
    if (stack.length >= 64 || (root ? !stack.length || !elements.has(name) : name !== 'svg')) return false;
    const seen = new Set<string>();
    while (true) {
      attr.lastIndex = pos;
      const field = attr.exec(source);
      if (!field) break;
      pos = attr.lastIndex;
      const key = field[1], value = field[2] ?? field[3];
      if (seen.has(key)) return false;
      seen.add(key);
      if (key === 'xmlns') {
        if (root || value !== 'http://www.w3.org/2000/svg') return false;
      } else {
        if (!attributes.has(key) || /[^a-zA-Z0-9#.,%()+ \t\r\n-]/.test(value) || /url/i.test(value)) return false;
        if ((key === 'fill' || key === 'stroke') && !/^(?:[a-zA-Z]+|#[a-fA-F0-9]{3,8})$/.test(value)) return false;
      }
    }
    if (!root && !seen.has('xmlns')) return false;
    root = true;
    finish.lastIndex = pos;
    const tail = finish.exec(source);
    if (!tail) return false;
    if (!tail[1]) stack.push(name);
    pos = finish.lastIndex;
  }
  return root && stack.length === 0;
}
