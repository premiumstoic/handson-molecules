// Local stand-in for Vercel, for trying the app and admin page without deploying.
// Keeps everything in memory, so it is empty again after a restart.
//
//   cd backend && node dev-server.js        # http://localhost:8787, keys "dev-upload" / "dev-admin"
//   browser study app: http://localhost:8787/ (also /study/), admin page: http://localhost:8787/admin

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { memoryStore } from './lib/store.js';
import { makeHandler as participants } from './api/participants.js';
import { makeHandler as sessions } from './api/sessions.js';
import { makeHandler as results } from './api/results.js';

process.env.UPLOAD_KEY ??= 'dev-upload';
process.env.ADMIN_KEY ??= 'dev-admin';
process.env.WEB_OPEN_UNTIL ??= '2999-01-01T00:00:00Z';  // keyless browser study always open locally
const PORT = Number(process.env.PORT || 8787);
const store = memoryStore();
const STUDY = fileURLToPath(new URL('./study', import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
                '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
                '.json': 'application/json; charset=utf-8', '.png': 'image/png' };

// Static files of the browser app, like Vercel serves them; nothing outside study/ is reachable.
async function serveStudy(pathname, res) {
  let rel;
  try { rel = decodeURIComponent(pathname.slice('/study/'.length)); } catch { rel = null; }
  const file = rel === null ? null : resolve(STUDY, rel || 'index.html');
  if (!file || !file.startsWith(STUDY + sep) || !TYPES[extname(file)]) {
    res.writeHead(404);
    return res.end('Not found');
  }
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)], 'Permissions-Policy': 'camera=(self)', 'Cache-Control': 'no-store' });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end('Not found');
  }
}
const routes = {
  '/api/participants': participants(async () => store),
  '/api/sessions': sessions(async () => store),
  '/api/results': results(async () => store),
};

createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  if (url.pathname === '/admin' || url.pathname === '/admin.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(await readFile(new URL('./admin.html', import.meta.url)));
  }
  // Redirect so the page's relative links (app.js, assets/) resolve under /study/, as on Vercel.
  if (url.pathname === '/study') {
    res.writeHead(307, { Location: '/study/' });
    return res.end();
  }
  if (url.pathname.startsWith('/study/')) return serveStudy(url.pathname, res);
  const route = routes[url.pathname];
  // Like the catch-all rewrite in vercel.json: the study app is also served from the root.
  if (!route) return serveStudy('/study' + url.pathname, res);
  let raw = '';
  for await (const chunk of req) raw += chunk;
  req.body = raw;
  req.query = Object.fromEntries(url.searchParams);
  // The few response helpers Vercel adds.
  res.status = code => { res.statusCode = code; return res; };
  res.json = value => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); };
  await route(req, res);
}).listen(PORT, () => console.log(`Study backend on http://localhost:${PORT} (upload key "${process.env.UPLOAD_KEY}", admin key "${process.env.ADMIN_KEY}")`));
