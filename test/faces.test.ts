import assert from 'node:assert/strict';
import test from 'node:test';
import { createFaceComponent, faceSvg, faceSlots, states } from '../src/faces/index.ts';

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

test('registration order keeps earlier faces and exhausts every color and outline before reusing a pair',()=>{
  const names = Array.from({length:36},(_,i)=>'agent-'+i);
  const all = faceSlots(names);
  for (const count of [9,20,36]) {
    const slots = faceSlots(names.slice(0,count));
    const backgrounds = new Set<string>();
    for (const [name,slot] of slots) {
      assert.equal(slot,all.get(name));
      for (const size of [16,24]) {
        const eyes = new Set<string>();
        for (const state of states) {
          const svg = faceSvg({name,slot,size,state,motion:'off'});
          backgrounds.add(svg.split('</title>')[1].split('<g ')[0]);
          eyes.add(svg.split('<g transform=')[1].match(/<path d="([^"]+)"/)![1]);
        }
        assert.equal(eyes.size,7);
      }
    }
    assert.equal(backgrounds.size,count);
  }
  assert.throws(()=>faceSvg({name:'a',slot:-1}),RangeError);
});

test('body and features share bounded motion, with a separate idle blink', () => {
  for (const state of states) for (const size of [16, 24, 48]) {
    for (const slot of [0, 6, 12, 18, 24, 30]) {
      const svg = faceSvg({name:'Nova', size, state, slot});
      assert.match(svg, /<g><(?:rect|path) [^>]+><\/(?:rect|path)><g fill="none"/);
      assert.equal(svg.includes('>g>g{transform-origin:24px 22px;animation:pdface-blink'), state === 'idle');
      const shifts = [...svg.matchAll(/translate([XY]?)\(([-.\d]+)px(?:,([-.\d]+)px)?\) scale([XY]?)\(([.\d]+)(?:,([.\d]+))?\)/g)];
      assert.ok(shifts.length > 0);
      assert.equal(shifts.length, svg.split("transform:translate").length - 1);
      for (const [,axis,d,e,scaleAxis,s,t] of shifts) {
        assert.equal(axis, scaleAxis);
        assert.ok(Math.abs(Number(d)) + 24 * Number(s) <= 24);
        if (!axis) assert.ok(Math.abs(Number(e)) + 24 * Number(t) <= 24);
      }
    }
  }
});
