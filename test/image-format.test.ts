import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';
import { matchesImage } from '../src/service/image-format.ts';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const root = '<svg xmlns="http://www.w3.org/2000/svg"';
const svg = (body: string) => matchesImage(Buffer.from(body), 'image/svg+xml');

test('accepts only matching image types', () => {
  assert.ok(matchesImage(png, 'image/png'));
  assert.ok(!matchesImage(png, 'image/svg+xml'));
  assert.ok(!matchesImage(png, 'image/jpeg'));
  assert.ok(!matchesImage(Buffer.from(root + '/>'), 'image/png'));
  assert.ok(!matchesImage(new Uint8Array(), 'image/png'));
  assert.ok(!svg(''));
});

test('requires complete PNG chunks, checksums, image data and a valid IHDR', () => {
  for (let i = 0; i < png.length; i++) assert.ok(!matchesImage(png.subarray(0, i), 'image/png'));
  assert.ok(!matchesImage(Buffer.concat([png, png]), 'image/png'));
  assert.ok(!matchesImage(Buffer.concat([png.subarray(0, 33), png.subarray(-12)]), 'image/png'));
  const corrupted = Buffer.from(png);
  corrupted[42] ^= 1;
  assert.ok(!matchesImage(corrupted, 'image/png'));
  for (const [index, value] of [[19, 0], [23, 0], [24, 3], [25, 1], [26, 1], [27, 1], [28, 2]]) {
    const invalid = Buffer.from(png);
    invalid[index] = value;
    invalid.writeUInt32BE(crc32(invalid.subarray(12, 29)), 29);
    assert.ok(!matchesImage(invalid, 'image/png'));
  }
});

test('accepts standalone passive SVG', () => {
  assert.ok(svg(root + '/>'));
  assert.ok(svg(`<?xml version="1.0" encoding="UTF-8"?>
    ${root} viewBox='0 0 20 20'>
      <g transform="translate(1,2)"><path d="M0 0L3 4Z" fill="#abc"/><text>星</text></g>
    </svg>\n`));
});

test('rejects malformed, active and reference-bearing SVG', () => {
  for (const input of [
    '<svg/>', root + '>', root + '/>x', root + '/>' + root + '/>', root + '><g></svg>',
    root + ' width="1" width="2"/>', root + ' onload="go()"/>', root + ' style="fill:red"/>',
    '<!DOCTYPE svg>' + root + '/>', '<?xml-stylesheet href="foo"?>' + root + '/>',
    ...['<script/>', '<foreignObject/>', '<animate/>', '<image/>', '<style/>', '<use href="#a"/>',
      '<path fill="url(#a)"/>', '<text>&entity;</text>', '<g xmlns="other"/>',
      '<g>'.repeat(64) + '</g>'.repeat(64)].map(body => root + '>' + body + '</svg>'),
  ]) assert.equal(svg(input), false, input);
  const invalid = Buffer.concat([Buffer.from(root + '>'), Buffer.of(255), Buffer.from('</svg>')]);
  assert.ok(!matchesImage(invalid, 'image/svg+xml'));
});
