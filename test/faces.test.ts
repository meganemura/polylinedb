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
  assert.equal(tree.children.length, 2);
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
          backgrounds.add(svg.split('</title>')[1].split('<g fill')[0].replace(/^<g[^>]*>/,''));
          eyes.add(svg.split('<g transform=')[1].match(/<path d="([^"]+)"/)![1]);
        }
        assert.equal(eyes.size,7);
      }
    }
    assert.equal(backgrounds.size,count);
  }
  assert.throws(()=>faceSvg({name:'a',slot:-1}),RangeError);
});

test('each product has its own ground that stays out of the motion and adds room below the face', () => {
  const ground = (svg:string) => [...svg.matchAll(/<path d="(M\d+ (?:48h|51a)[^"]*)" fill="([^"]+)"/g)].map(m=>m[1]+m[2]).join();
  const kinds = ['claude','codex','grok','antigravity','unknown'];
  for (const size of [16,24,48]) {
    const seen = new Set<string>(), shapes = new Set<string>();
    for (const kind of kinds) {
      const svg = faceSvg({name:'Nova',kind,size,state:'working'});
      assert.match(svg,new RegExp(`width="${size}" height="${size*1.125}" viewBox="0 0 48 54"`));
      // Only the direct group moves, so the ground must stand before it.
      const drawn = svg.slice(0,svg.indexOf('<g>'));
      assert.ok(ground(drawn),kind);
      assert.equal(ground(svg.slice(svg.indexOf('<g>'))),'');
      assert.equal(ground(faceSvg({name:'Echo',kind,size,slot:7})),ground(svg));
      seen.add(ground(svg)); shapes.add(ground(svg).replace(/#\w{6}/g,''));
    }
    assert.equal(seen.size,kinds.length);
    assert.equal(shapes.size,kinds.length,'patterns differ without color');
  }
  const plain = faceSvg({name:'Nova'});
  assert.match(plain,/viewBox="0 0 48 48"/);
  assert.equal(ground(plain),'');
  assert.match(faceSvg({name:'Nova',kind:'claude',title:'作業中'}),/aria-label="作業中 · Claude"/);
  assert.match(faceSvg({name:'Nova',kind:'unknown',title:'作業中'}),/aria-label="作業中"/);
  // A label without a pattern of its own is named but not guessed.
  for (const kind of ['cursor','constructor','__proto__']) {
    assert.equal(ground(faceSvg({name:'Nova',kind})),ground(faceSvg({name:'Nova',kind:'unknown'})));
    assert.match(faceSvg({name:'Nova',kind}),new RegExp(' · '+kind+'"'));
  }
});

// Read the gesture back from the CSS that a browser would run.
function motionOf(svg: string) {
  const cls = svg.match(/class="([^"]+)"/)![1];
  const [,frames] = svg.match(new RegExp('@keyframes '+cls+'\\{(.*?\\})\\}'))!;
  const [,loop,start] = svg.match(new RegExp('animation:'+cls+' ([\\d.]+)s ease-in-out -([\\d.]+)s'))!;
  return {frames,loop:Number(loop),start:Number(start),rest:Number(frames.match(/^0%,([\d.]+)%,100%\{transform:none\}/)![1])/100};
}

test('every gesture is short, rests for most of its loop and stays near the icon', () => {
  for (const state of states) {
    const seen = new Set<string>();
    for (let n=0;n<60;n++) {
      const name = 'agent-'+n;
      const {frames,loop,rest} = motionOf(faceSvg({name,state}));
      assert.ok(loop*rest <= 3.05, state+' moves for '+loop*rest+'s');
      assert.ok(rest < .3, state+' rests for '+(1-rest));
      seen.add(frames.match(/\{transform:translate/g)!.length+frames.replace(/[\d.]+%/g,''));
      for (const [,y,sx,sy] of frames.matchAll(/translateY\(([-.\d]+)px\) scale\(([.\d]+),([.\d]+)\)/g)) {
        assert.ok(24*Number(sx) <= 26, 'width');
        const top = 24+Number(y)-24*Number(sy), foot = 24+Number(y)+24*Number(sy);
        assert.ok(top >= -6 && foot <= 48.1, state+' '+top+' '+foot);
      }
      for (const [,x,deg] of frames.matchAll(/translateX\(([-.\d]+)px\) rotate\(([-.\d]+)deg\)/g)) {
        assert.ok(Math.abs(Number(x)) <= 3.5 && Math.abs(Number(deg)) <= 12);
      }
    }
    assert.equal(seen.size, 3, state);
  }
});

test('twenty faces in one state move apart, only a few at a time', () => {
  for (const state of states) {
    const faces = Array.from({length:20},(_,n)=>motionOf(faceSvg({name:'agent-'+n,state})));
    assert.ok(new Set(faces.map(f=>f.loop)).size >= 18, state);
    let total = 0, most = 0, samples = 0;
    for (let t=0;t<300;t+=.25) {
      const moving = faces.filter(f=>((t+f.start)%f.loop)/f.loop < f.rest).length;
      total += moving; most = Math.max(most,moving); samples++;
    }
    assert.ok(total/samples <= 5, state+' average '+total/samples);
    assert.ok(most <= 12, state+' most '+most);
  }
});

test('hover starts the gesture at once and one name always moves the same way', () => {
  assert.match(faceSvg({name:'Nova',motion:'hover'}), /ease-in-out 0s infinite/);
  assert.equal(faceSvg({name:'Nova',state:'working'}), faceSvg({name:'Nova',state:'working'}));
  assert.match(faceSvg({name:'Nova'}), /overflow="visible"/);
  assert.match(faceSvg({name:'Nova'}), /-blink [\d.]+s/);
  assert.doesNotMatch(faceSvg({name:'Nova',state:'working'}), /-blink/);
});
