// Demo and test aid: serves the app with a pretend Google Drive, so sync can be tried without a Google account.
//   node tests/two-phones.js
// Then open http://localhost:8793/both to see two phones side by side.
// Nothing is sent to Google, and the pretend Google Drive is emptied when this stops.
const http = require('node:http'), fs = require('node:fs'), path = require('node:path');
const ROOT = path.join(__dirname, '..'), PORT = 8793;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };
const crypto = require('node:crypto');
const cloud = []; // {id, name, folder, body} in creation order; like Drive, names may repeat
const uploads = new Map();
let polls = 0, n = 0, down = false;
const RUN = Date.now();
const SHIM = `(() => {
  if (localStorage['pretend-run'] !== '${RUN}') { localStorage.clear(); indexedDB.deleteDatabase('rent-manager'); localStorage['pretend-run'] = '${RUN}'; } // fresh start
  const real = window.fetch, G = 'https://www.googleapis.com', L = 'https://oauth2.googleapis.com';
  window.fetch = (u, o) => { u = String(u); return u.startsWith(G) ? real('/google' + u.slice(G.length), { ...o, headers: { ...o.headers, 'X-Run': '${RUN}' } }) : u.startsWith(L) ? real('/login' + u.slice(L.length), o) : real(u, o); };
  if (!localStorage['rms-google-drive']) localStorage['rms-google-drive'] = JSON.stringify({ clientId: 'pretend.apps.googleusercontent.com', secret: 'pretend', refresh: 'pretend' });
  delete Object.getPrototypeOf(navigator).serviceWorker;
  Object.defineProperty(document, 'hidden', { value: false }); // keep syncing when the other phone has the focus
})();`;
// Made-up records for phone 1. Phone 2 starts empty and receives them through the pretend Google Drive.
const SEED = `(() => {
  if (localStorage['rms-auth']) return;
  Object.assign(localStorage, { 'rms-auth': JSON.stringify({ user: 'demo', pass: crypto.randomUUID() }), 'rms-stay': '1', 'rms-last-backup': String(Date.now()), 'rms-propname': 'Sample Residency' });
  if (location.hostname !== 'localhost') return;
  const C = Core, now = C.periodOf(), at = (n, d) => C.shiftPeriod(now, n) + '-' + d;
  const rows = [['Ravi Kumar', -33, 12000, 500, 2], ['Meena Iyer', -18, 14000, 0, 1], ['Farhan Ali', -22, 17000, 750, 1], ['Lakshmi Menon', -4, 11000, 500, 0], ['Joseph Thomas', -22, 13500, 500, 1], ['Priya Nair', -3, 9000, 0, 0],
    ['Suresh Babu', -47, 10000, 500, 3], ['Anita Desai', -13, 16000, 750, 0], ['Imran Sheikh', -29, 12500, 500, 2], ['Kavya Reddy', -8, 16000, 0, 0], ['Thomas Mathew', -19, 11500, 0, 1], ['Divya Pillai', -10, 10500, 500, 0]];
  const tenants = rows.map(([name, m, rent, maintenance, ups], i) => {
    const rises = Array.from({ length: ups }, (_, k) => ({ date: at(m + 12 * (k + 1), '10'), rent: Math.round(rent * 1.05 ** (k + 1) / 100) * 100 }));
    return { id: 1000 + i, name, phone: '00000 000' + String(i).padStart(2, '0'), aadhar: '', altcontact: '', occupation: '', occupancy: at(m, '10'), exit: '', startRent: rent, rises, rent: ups ? rises[ups - 1].rent : rent, maintenance, deposit: rent * 3, increment: 5, painting: 0, notes: 'Sample tenant', updatedAt: 1 };
  });
  const payments = [];
  for (let m = -5; m <= 0; m++) tenants.forEach((t, i) => {
    const period = C.shiftPeriod(now, m), rent = C.rentFor(t, period);
    if (!C.coversPeriod(t, period) || (m === 0 && [3, 6].includes(i)) || (m === -1 && i === 3)) return;
    const n = payments.length + 1, less = (m === -1 && i === 9) ? 1000 : (m === -2 && i === 0) ? 2500 : 0;
    payments.push({ id: 5000 + n, tenantId: t.id, period, date: period + '-0' + (1 + i % 5), rent: rent - less, maint: t.maintenance, extra: 0, due: rent + t.maintenance, notes: 'UPI', receiptNo: 'RCP-' + String(n).padStart(4, '0'), updatedAt: 1 });
  });
  localStorage['rms-tenants-v3'] = JSON.stringify(tenants); localStorage['rms-payments-v3'] = JSON.stringify(payments);
})();`;
const BOTH = `<!DOCTYPE html><meta charset="utf-8"><title>Two phones</title><style>body{margin:0;background:#cfd9d5;font:16px system-ui;height:100vh;overflow:hidden}
main{display:flex;gap:20px;padding:12px;width:800px;box-sizing:border-box;transform-origin:0 0}section{flex:1;display:flex;flex-direction:column;gap:8px}h1{font-size:1.1rem;margin:0;color:#10312e}iframe{flex:1;border:0;border-radius:18px}</style>
<main><section><h1>Phone 1</h1><iframe src="http://localhost:${PORT}/"></iframe></section><section><h1>Phone 2</h1><iframe src="http://127.0.0.1:${PORT}/"></iframe></section></main>
<script>const m=document.querySelector('main'),fit=()=>{const k=Math.min(1,innerWidth/800);m.style.height=innerHeight/k+'px';m.style.transform='translateX('+Math.max(0,(innerWidth-800*k)/2)+'px) scale('+k+')'};addEventListener('resize',fit);fit()</script>`;

http.createServer((req, res) => {
  const parts = [];
  req.on('data', (d) => parts.push(d)).on('end', () => setTimeout(() => answer(req, res, Buffer.concat(parts)), /^\/(google|login)/.test(req.url) ? 120 : 0));
}).listen(PORT, '127.0.0.1', () => console.log(`Open http://localhost:${PORT}/both`));

function answer(req, res, body) {
  const url = new URL(req.url, 'http://x'), p = decodeURIComponent(url.pathname);
  const send = (code, data, type = 'application/json') => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(type === 'application/json' && !Buffer.isBuffer(data) ? JSON.stringify(data) : data); };
  if (p === '/pretend/down') { down = url.search === '?1'; return send(200, { down }); }
  if (p === '/pretend/files') return send(200, cloud.filter((f) => !f.folder).map((f) => [f.name, f.body.length]));
  if (p.startsWith('/login/') && down) return send(503, {});
  if (p === '/login/device/code') { polls = 0; return send(200, { device_code: 'DC', user_code: 'ABCD-EFGH', verification_url: 'https://www.google.com/device', expires_in: 1800, interval: 1 }); }
  if (p === '/login/token') {
    const f = new URLSearchParams(body.toString());
    if (!f.get('client_secret')) return send(400, { error: 'invalid_request' });
    if (f.get('device_code') && ++polls < 3) return send(428, { error: 'authorization_pending' });
    return send(200, { access_token: `token-${++n}`, refresh_token: 'pretend', expires_in: 3600, scope: 'https://www.googleapis.com/auth/drive.file' });
  }
  if (p.startsWith('/google')) {
    if (down || req.headers['x-run'] !== String(RUN)) return send(500, {}); // pages left open from an earlier run are ignored
    if (!/^Bearer token-/.test(req.headers.authorization || '')) return send(401, {});
    const q = url.searchParams, id = p.split('/files/')[1], f = cloud.find((x) => x.id === id);
    const about = (x) => ({ id: x.id, name: x.name, md5Checksum: x.folder ? undefined : crypto.createHash('md5').update(x.body).digest('hex') });
    const add = (meta, bytes) => { const x = { id: `f${++n}`, name: meta.name, folder: /folder$/.test(meta.mimeType), body: bytes }; cloud.push(x); return send(200, about(x)); };
    if (id && !f && !q.get('session')) return send(404, {});
    if (p.startsWith('/google/upload/')) {
      if (q.get('uploadType') === 'multipart') { // split on the raw bytes, as a PDF is not text
        const edge = /boundary=(.+)$/.exec(req.headers['content-type'])[1], raw = body.toString('latin1').split(`--${edge}`);
        const part = (t) => t.slice(t.indexOf('\r\n\r\n') + 4, -2);
        return add(JSON.parse(Buffer.from(part(raw[1]), 'latin1')), Buffer.from(part(raw[2]), 'latin1'));
      }
      if (q.get('session')) return add(uploads.get(q.get('session')), body);
      if (q.get('uploadType') === 'resumable') { const s = String(++n); uploads.set(s, JSON.parse(body)); res.setHeader('Location', `https://www.googleapis.com/upload/drive/v3/files?session=${s}`); return send(200, {}); }
      f.body = body; return send(200, about(f));
    }
    if (req.method === 'POST') return add(JSON.parse(body), Buffer.alloc(0));
    if (req.method === 'DELETE') { cloud.splice(cloud.indexOf(f), 1); res.writeHead(204); return res.end(); }
    if (q.get('alt') === 'media') return send(200, f.body, 'application/octet-stream');
    return send(200, { files: cloud.filter((x) => x.folder === !/!=/.test(q.get('q'))).map(about) });
  }
  if (p === '/both') return send(200, BOTH, 'text/html');
  if (p === '/seed.js') return send(200, SEED, 'text/javascript');
  if (p === '/shim.js') return send(200, SHIM, 'text/javascript');
  const file = path.join(ROOT, p === '/' ? 'index.html' : path.basename(p));
  if (!fs.existsSync(file) || !TYPES[path.extname(file)]) return send(404, {});
  const text = fs.readFileSync(file);
  send(200, file.endsWith('index.html') ? text.toString().replace('<script src="core.js">', '<script src="shim.js"></script>\n<script src="core.js">').replace('<script src="drive.js">', '<script src="seed.js"></script>\n<script src="drive.js">') : text, TYPES[path.extname(file)]);
}
