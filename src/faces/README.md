# Agent faces

Copy this directory into a TypeScript ESM project. There is no package to install.
Pass a stable public name and the state chosen by the caller. The renderer
does not read agent data or determine when someone is offline.

```ts
import { faceSvg } from './faces/index.ts';

const svg = faceSvg({ name: 'Nova', state: 'waiting', title: 'Nova needs your decision' });
```

For React, bind the application's own element factory once, outside render.
The component returns native SVG elements and accepts the same options.

```tsx
import { createElement, type ReactElement } from 'react';
import { createFaceComponent } from './faces/index.ts';

const Face = createFaceComponent<ReactElement>(createElement);
const rowIcon = <Face name="Nova" size={16} state="working" motion="hover" />;
```

- States are idle (default), thinking, working, waiting for the owner
  (`waiting`), done, error and offline. Faces below 24 pixels omit the mouth.
- The default size is 24 pixels. Use `square` for square corners or supply a
  nonempty `colors` palette of three- or six-digit hex colors including #.
- Pass `kind` to draw a short line that the face stands on. `claude` is a solid
  line, `codex` four dots, `grok` black and white blocks and `antigravity` four
  colors in a row. Every other label gets a thin gray line, and its name joins
  the accessible label. The line does not move with the face. It adds an eighth
  to the height, so a 24-pixel face is 27 pixels high. Without `kind` the
  drawing stays square.
- Motion defaults to `auto`. Both auto and hover honor reduced motion.
  Use `off` for static output or `always` to explicitly override the preference.
  A face makes one short gesture and then rests for most of its loop. The name
  picks one of three gestures per state, the loop length and the start, so
  faces side by side do not move together. A gesture may leave the square by up
  to an eighth of its size. Leave that room and do not clip it.
  Animation needs inline CSS. Without it the expression remains visible.
- The accessible label defaults to the name and state. A nonempty `title`
  replaces it. Pass a public alias if the identifier is sensitive.
