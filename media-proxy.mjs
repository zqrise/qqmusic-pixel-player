import http from 'node:http';
import https from 'node:https';
import { randomUUID } from 'node:crypto';

const permittedDomains = ['qq.com', 'qpic.cn', 'gtimg.cn', 'qlogo.cn'];
const redirectStatuses = new Set([301, 302, 303, 307, 308]);
const responseHeaders = ['content-type', 'content-length', 'content-range', 'accept-ranges',
  'cache-control', 'etag', 'last-modified'];

function allowedUrl(value) {
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password ||
        !['', '80', '443'].includes(url.port)) return null;
    if (!permittedDomains.some(host => host === url.hostname || url.hostname.endsWith('.' + host))) return null;
    return url;
  } catch {
    return null;
  }
}

export async function createMediaProxy() {
  const assets = new Map();
  const ids = new Map();
  const requests = new Set();
  let origin;
  function remove(id) {
    const asset = assets.get(id);
    if (asset) ids.delete(asset.key);
    assets.delete(id);
  }
  function register(kind, value) {
    const target = allowedUrl(value);
    if (!target || !['audio', 'img'].includes(kind)) return '';
    const key = kind + '|' + target.href;
    let id = ids.get(key);
    if (!id || assets.get(id).expires <= Date.now()) {
      if (id) remove(id);
      if (assets.size >= 10000) remove(assets.keys().next().value);
      id = randomUUID();
      ids.set(key, id);
      assets.set(id, { key, kind, target, expires: kind === 'audio' ? Date.now() + 8 * 60000 : Infinity });
    }
    if (kind === 'audio') assets.get(id).expires = Date.now() + 8 * 60000;
    return origin + '/' + kind + '/' + id;
  }

  const server = http.createServer((req, res) => {
    function fail(status) {
      if (res.destroyed || res.writableEnded) return;
      if (res.headersSent) { res.destroy(); return; }
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Media request failed');
    }
    if (req.headers.host !== new URL(origin).host) { fail(403); return; }
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Type, Content-Length, Content-Range, Accept-Ranges');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
    if (!['GET', 'HEAD'].includes(req.method)) { fail(405); return; }
    const match = /^\/(audio|img)\/([0-9a-f-]{36})$/.exec(req.url);
    const asset = match && assets.get(match[2]);
    if (!asset || asset.kind !== match[1]) { fail(404); return; }
    if (asset.expires <= Date.now()) { remove(match[2]); fail(410); return; }
    const range = req.headers.range;
    if (range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) { fail(416); return; }

    let active;
    res.once('close', () => active?.destroy());
    function forward(url, hops) {
      if (res.destroyed) return;
      const transport = url.protocol === 'https:' ? https : http;
      const headers = { 'User-Agent': 'QQMusicPixel/1.0', 'Accept': '*/*', 'Accept-Encoding': 'identity' };
      if (range) headers.Range = range;
      const outgoing = transport.request(url, { method: req.method, headers }, upstream => {
        const status = upstream.statusCode;
        if (redirectStatuses.has(status)) {
          let next;
          try { next = allowedUrl(new URL(upstream.headers.location || '', url)); } catch { }
          upstream.destroy();
          if (!next || hops >= 4) { fail(403); return; }
          forward(next, hops + 1);
          return;
        }
        if (status < 200 || status >= 300) {
          upstream.destroy();
          fail(status >= 400 && status <= 599 ? status : 502);
          return;
        }
        const out = {};
        for (const name of responseHeaders) {
          if (upstream.headers[name] !== undefined) out[name] = upstream.headers[name];
        }
        res.writeHead(status, out);
        upstream.on('error', () => res.destroy());
        upstream.pipe(res);
      });
      active = outgoing;
      requests.add(outgoing);
      outgoing.once('close', () => requests.delete(outgoing));
      outgoing.once('error', () => { if (active === outgoing) fail(502); });
      outgoing.setTimeout(30000, () => outgoing.destroy(new Error('Upstream timeout')));
      outgoing.end();
    }
    forward(asset.target, 0);
  });
  server.requestTimeout = 30000;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  origin = 'http://127.0.0.1:' + server.address().port;
  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [id, asset] of assets) if (asset.expires <= now) remove(id);
  }, 60000).unref();
  function clear() {
    ids.clear();
    assets.clear();
    for (const request of requests) request.destroy();
  }
  return { register, clear, close() {
    clear();
    clearInterval(cleanup);
    server.close();
    server.closeAllConnections();
  } };
}
