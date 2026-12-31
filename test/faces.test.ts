import assert from 'node:assert/strict';
import test from 'node:test';
import { createFaceComponent, faceSvg, states } from '../src/faces/index.ts';

test('agent faces keep identity across seven distinct expressions even without motion or mouths', () => {
  for (const size of [16, 24, 48]) {
    const eyes = new Set<string>();
    const colors = new Set<string>();
    for (const state of states) {
      const options = { name: 'Nova', state, size, motion: 'off' as const };
      const svg = faceSvg(options);
      assert.equal(svg, faceSvg(options));
      assert.match(svg, /role="img"/);
      assert.doesNotMatch(svg, /<style|<script/);
      assert.equal(svg.split('<path').length - 1, size < 24 ? 1 : 2);
      eyes.add(svg.match(/<path d="([^"]+)"/)![1]);
      colors.add(svg.match(/<rect[^>]*fill="([^"]+)"/)![1]);
    }
    assert.equal(eyes.size, 7);
    assert.equal(colors.size, 1);
  }
});

test('face text stays text and custom colors cannot load resources', () => {
  const name = '"><script>&';
  const svg = faceSvg({ name, square: true, colors: ['#000'] });
  assert.match(svg, /rx="0" fill="#000"/);
  assert.match(svg, /stroke="#fff"/);
  assert.match(svg, /&quot;&gt;&lt;script&gt;&amp;/);
  assert.doesNotMatch(svg, /<script/);
  assert.match(faceSvg({ name, title: 'Review required' }), /<title>Review required<\/title>/);
  for (const colors of [[], ['url(test)'], ['#aabbcc"']]) assert.throws(() => faceSvg({ name, colors }));
  for (const size of [0, -1, NaN, Infinity]) assert.throws(() => faceSvg({ name, size }));
});

test('motion respects preferences by default and scopes hover and phase per face', () => {
  const name = 'Nova';
  const auto = faceSvg({ name });
  assert.match(auto, /prefers-reduced-motion:no-preference/);
  assert.match(faceSvg({ name, motion: 'hover' }), /:hover>g/);
  assert.doesNotMatch(faceSvg({ name, motion: 'always' }), /prefers-reduced-motion/);
  const phase = (svg: string) => svg.match(/ease-in-out (-[\d.]+)s/)![1];
  assert.notEqual(phase(auto), phase(faceSvg({ name: 'Echo' })));
});

test('the component builds native SVG elements through the host factory', () => {
  type Tree = { tag: string; attrs: Record<string, string | number>; children: (Tree | string)[] };
  const Face = createFaceComponent<Tree>((tag, attrs, ...children) => ({ tag, attrs, children }));
  const tree = Face({ name: 'Nova', state: 'waiting', motion: 'off' });
  assert.equal(tree.tag, 'svg');
  assert.equal(tree.attrs['aria-label'], 'Nova, waiting for owner');
  assert.equal(tree.children.length, 3);
  assert.ok(faceSvg({ name: 'Nova', state: 'waiting', motion: 'off' }).includes(String(tree.attrs.className)));
});
