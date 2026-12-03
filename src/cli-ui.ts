// Serves /ui from a local store: `pd ui` answers the same pages the Worker serves, on a loopback address, as the
// local actor. Pages, routes, and writes belong to src/service/ui; this file only carries requests from node:http
// to that handler and keeps the server reachable from this machine alone.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import type { AddressInfo } from 'node:net';
import { openStore } from './local-store/index.ts';
import type { Actor } from './records/index.ts';
import { serveUi, uiTarget, uiWriteOriginAllowed, type UiCaller } from './service/ui/index.ts';

export type LocalUiOptions = { directory: string; actor: Actor; port: number; hostname: '127.0.0.1' | '::1' };
export type LocalUi = { url: string; close(): Promise<void> };

// A page on any site can point a browser at a loopback port, and DNS rebinding can make its own name resolve to one.
// Only a request whose Host names this loopback port is served, so another site's script never reads or writes the store.
function loopbackHost(host: string | undefined, port: number): boolean {
  return host === `127.0.0.1:${port}` || host === `localhost:${port}` || host === `[::1]:${port}`;
}

function json(status: number, code: string, message: string): Response {
  return new Response(JSON.stringify({ error: { code, message } }), { status, headers: { 'content-type': 'application/json' } });
}

async function answer(request: IncomingMessage, options: LocalUiOptions, port: number): Promise<Response> {
  if (!loopbackHost(request.headers.host, port)) return json(421, 'forbidden_host', 'Use the address pd ui printed.');
  const url = new URL(request.url ?? '/', `http://${request.headers.host}`);
  if (url.pathname === '/') return new Response(null, { status: 302, headers: { location: '/ui' } });
  const method = request.method ?? 'GET';
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) if (typeof value === 'string') headers.set(name, value);
  const body = method === 'GET' || method === 'HEAD' ? null : Readable.toWeb(request) as ReadableStream<Uint8Array>;
  const fetched = new Request(url, { method, headers, body, ...(body === null ? {} : { duplex: 'half' }) });
  const target = uiTarget(url, method);
  if (target === null || target.kind === 'missing') return json(404, 'not_found', 'Route not found.');
  if (target.kind === 'redirect') return new Response(null, { status: 301, headers: { location: target.location, 'cache-control': 'no-store' } });
  if (target.kind === 'write' && !uiWriteOriginAllowed(fetched)) return json(403, 'forbidden_origin', 'Origin is not allowed.');
  // The store opens per request, as every other command opens it, so an upgrade or another pd process never meets a held connection.
  const store = openStore({ directory: options.directory });
  try {
    const caller: UiCaller = { actor: options.actor, role: options.actor.kind === 'agent' ? 'agent' : 'human', dispatch: 'hidden' };
    // Dispatch delivers to a webhook only the Worker holds, so the local pages never show it, and a crafted press reports it unavailable.
    return await serveUi(fetched, target, { db: store.db, labels: new Map(), caller, dispatch: async () => ({ kind: 'unavailable' }) });
  } finally { store.close(); }
}

async function send(response: Response, out: ServerResponse): Promise<void> {
  const headers: Record<string, string> = {};
  response.headers.forEach((value, name) => { headers[name] = value; });
  out.writeHead(response.status, headers);
  out.end(response.body === null ? undefined : Buffer.from(await response.arrayBuffer()));
}

/** Starts the local /ui server and resolves once it listens. Port 0 picks a free port. */
export function startLocalUi(options: LocalUiOptions): Promise<LocalUi> {
  let port = options.port;
  const server = createServer((request, out) => {
    answer(request, options, port).then(response => send(response, out)).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      if (!out.headersSent) out.writeHead(500, { 'content-type': 'application/json' });
      out.end(JSON.stringify({ error: { code: 'internal_error', message } }));
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, options.hostname, () => {
      port = (server.address() as AddressInfo).port;
      const host = options.hostname === '::1' ? '[::1]' : options.hostname;
      resolve({ url: `http://${host}:${port}/ui`,
        close: () => new Promise<void>(done => { server.closeAllConnections(); server.close(() => done()); }) });
    });
  });
}
