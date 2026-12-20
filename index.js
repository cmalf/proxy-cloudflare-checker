// Proxy Cloudflare Checker — check whether proxies can reach a
// Cloudflare-protected site. Local web UI, streamed results (SSE).
// Only two dependencies: the proxy agents. Everything else is Node built-ins.

import http from 'node:http';
import https from 'node:https';
import { readFile } from 'node:fs/promises';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { SocksProxyAgent } from 'socks-proxy-agent';

const PORT = process.env.PORT || 8701;
const MAX_PROXIES = 500;
const CONCURRENCY = 20;

const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function checkOne(proxy, target, timeoutMs) {
  return new Promise((resolve) => {
    let agent;
    if (proxy) {
      try {
        const url = new URL(proxy);
        agent = url.protocol.startsWith('socks')
          ? new SocksProxyAgent(proxy)
          : new HttpsProxyAgent(proxy);
      } catch {
        resolve({ proxy, ok: false, error: 'invalid proxy URL' });
        return;
      }
    }
    const started = Date.now();
    let settled = false;
    let req;
    // Hard deadline: the socket timeout below only fires on inactivity,
    // so a target that trickles (or streams a huge body) through a proxy
    // could otherwise hold a worker far past the user's timeout.
    const deadline = setTimeout(
      () => req?.destroy(new Error('timeout')),
      timeoutMs,
    );
    const done = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      resolve(result);
    };
    req = https.get(
      target,
      { agent, timeout: timeoutMs, headers: { 'User-Agent': USER_AGENT, Accept: '*/*' } },
      (res) => {
        let body = '';
        const finish = () => {
          const ip = body.match(/^ip=(.+)$/m);
          done({
            proxy: proxy || '(local connection)',
            ok: res.statusCode >= 200 && res.statusCode < 400,
            status: res.statusCode,
            ms: Date.now() - started,
            exitIp: ip ? ip[1].trim() : undefined,
          });
        };
        res.on('data', (chunk) => {
          // Status + trace exit IP live in the first bytes; never pull a
          // whole page/file through the proxy just to check reachability.
          if (body.length < 16384) body += chunk;
          if (body.length >= 16384) {
            finish();
            req.destroy();
          }
        });
        res.on('end', finish);
        res.on('error', (err) =>
          done({ proxy: proxy || '(local connection)', ok: false, error: err.message }),
        );
      },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (err) =>
      done({ proxy: proxy || '(local connection)', ok: false, error: err.message }),
    );
  });
}

async function runChecks(proxies, target, timeoutMs, send) {
  const queue = proxies.length ? [...proxies] : [null];
  async function worker() {
    while (queue.length) {
      const proxy = queue.shift();
      send(await checkOne(proxy, target, timeoutMs));
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker),
  );
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && (req.url === '/' || req.url === '/style.css')) {
    const file = req.url === '/' ? 'index.html' : 'style.css';
    const type = file.endsWith('.css') ? 'text/css' : 'text/html';
    try {
      const body = await readFile(new URL(file, import.meta.url));
      res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8` });
      res.end(body);
    } catch {
      res.writeHead(404).end('not found');
    }
    return;
  }

  if (req.method === 'POST' && req.url === '/check') {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1_000_000) req.destroy();
    });
    req.on('end', async () => {
      let payload;
      try {
        payload = JSON.parse(raw);
      } catch {
        res.writeHead(400).end('bad request');
        return;
      }
      const target = String(payload.target || 'https://www.cloudflare.com/cdn-cgi/trace');
      let targetUrl;
      try {
        targetUrl = new URL(target);
        if (targetUrl.protocol !== 'https:') throw new Error();
      } catch {
        res.writeHead(400).end('target must be an https URL');
        return;
      }
      const timeoutSec = Math.min(60, Math.max(1, Number(payload.timeout) || 10));
      const proxies = String(payload.proxies || '')
        .split('\n')
        .map((p) => p.trim())
        .filter(Boolean)
        .slice(0, MAX_PROXIES);

      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
      await runChecks(proxies, targetUrl, timeoutSec * 1000, send);
      send({ done: true });
      res.end();
    });
    return;
  }

  res.writeHead(404).end('not found');
});

// Local tool: bind loopback only, so other devices on the LAN cannot
// use this machine as an open proxy checker.
server.listen(PORT, '127.0.0.1', () => {
  console.log(`Proxy Cloudflare Checker: http://localhost:${PORT}/`);
});
