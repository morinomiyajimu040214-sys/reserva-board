'use strict';
// 院内PCで動かす小さなWebサーバー。ブラウザで http://localhost:3939 を開いて使う。
const http = require('http');
const fs = require('fs');
const path = require('path');

// .env（ログイン情報）を読み込む
(function loadEnv() {
  const p = path.join(__dirname, '.env');
  if (!fs.existsSync(p)) return;
  for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
})();

const store = require('./lib/store');
const { normalizeRows } = require('./lib/mapping');
const auth = require('./lib/auth');
const os = require('os');

const PUBLIC_DIR = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function nowHM() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function send(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 5e6) req.destroy(); });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

// ---- RESERVA から取り込み ----
const running = new Map();
async function refreshFromReserva(date) {
  if (running.has(date)) return running.get(date);
  const job = (async () => {
    const cfg = store.loadConfig();
    const at = new Date().toISOString();
    try {
      const { fetchRows } = require('./lib/fetcher');
      const rows = await fetchRows(cfg, date);
      const { reservations } = normalizeRows(rows, date, { columns: cfg.reserva.columns, nameField: cfg.nameField });
      // 0件だったのに、前回までの取り込みがある → 画面の変化やログイン切れの可能性。全部「消えた」にはしない
      const before = store.loadDay(date).reservations.filter((r) => r.source === 'reserva' && !r.missing).length;
      if (!reservations.length && before > 0) {
        throw new Error(`今回は0件でした（前回は${before}件）。ログイン切れか画面の変更の可能性があるため、前回の内容のままにしています`);
      }
      let result;
      const day = store.updateDay(date, (d) => {
        result = store.mergeReservations(d, reservations, 'reserva', cfg);
        d.lastFetch = { at, ok: true, source: 'RESERVA', count: reservations.length, message: `新規${result.added}件 / 一覧から消えた${result.missing}件` };
      });
      console.log(`[${nowHM()}] ${date} 取り込み完了: ${reservations.length}件`);
      return day.lastFetch;
    } catch (e) {
      console.error(`[${nowHM()}] ${date} 取り込み失敗:`, e.message);
      const day = store.updateDay(date, (d) => { d.lastFetch = { at, ok: false, source: 'RESERVA', count: 0, message: e.message }; });
      return day.lastFetch;
    } finally {
      running.delete(date);
    }
  })();
  running.set(date, job);
  return job;
}

// ---- 1日3回（設定の時刻）に自動更新 ----
const doneKeys = new Set();
function scheduler() {
  const cfg = store.loadConfig();
  const key = today() + ' ' + nowHM();
  if ((cfg.refreshTimes || []).includes(nowHM()) && !doneKeys.has(key)) {
    doneKeys.add(key);
    refreshFromReserva(today());
  }
}
setInterval(scheduler, 20 * 1000);

// ---- API ----
async function api(req, res, parts, user, token) {
  const method = req.method;
  const isAdmin = user.role === 'admin';
  const canEdit = user.role === 'admin' || user.role === 'editor';
  const deny = () => send(res, 403, { error: 'この操作をする権限がありません' });

  // ---- 自分のアカウント ----
  if (parts[0] === 'me' && method === 'GET') return send(res, 200, user);
  if (parts[0] === 'password' && method === 'POST') {
    const body = await readBody(req);
    if (!auth.verifyById(user.id, body.current)) return send(res, 400, { error: '今のパスワードがちがいます' });
    try { auth.setPassword(user.id, body.next); } catch (e) { return send(res, 400, { error: e.message }); }
    res.setHeader('Set-Cookie', auth.cookieHeader(auth.createSession(user.id), auth.SESSION_HOURS * 3600));
    return send(res, 200, { ok: true });
  }
  // ---- スタッフのアカウント管理（管理者だけ） ----
  if (parts[0] === 'users') {
    if (!isAdmin) return deny();
    const id = parts[1];
    try {
      if (method === 'GET' && !id) return send(res, 200, auth.listUsers().map(auth.publicUser));
      const body = method === 'GET' ? {} : await readBody(req);
      if (method === 'POST' && !id) return send(res, 200, auth.createUser(body));
      if (method === 'PUT' && id) return send(res, 200, auth.updateUser(id, body));
      if (method === 'POST' && id && parts[2] === 'password') { auth.setPassword(id, body.password); return send(res, 200, { ok: true }); }
      if (method === 'DELETE' && id) { if (id === user.id) return send(res, 400, { error: '自分のアカウントは削除できません' }); auth.deleteUser(id); return send(res, 200, { ok: true }); }
    } catch (e) { return send(res, 400, { error: e.message }); }
    return send(res, 404, { error: 'not found' });
  }
  if (method !== 'GET' && parts[0] === 'config' && !isAdmin) return deny();
  if (method !== 'GET' && parts[0] === 'day' && !canEdit) return deny();
  if (parts[0] === 'config') {
    if (method === 'GET') return send(res, 200, store.loadConfig());
    if (method === 'PUT') {
      const body = await readBody(req);
      const cfg = { ...store.loadConfig(), ...body };
      store.saveConfig(cfg);
      return send(res, 200, cfg);
    }
  }
  if (parts[0] === 'today') return send(res, 200, { date: today() });

  if (parts[0] === 'day' && parts[1]) {
    const date = parts[1];
    const action = parts[2];
    if (method === 'GET' && !action) {
      const day = store.loadDay(date);
      return send(res, 200, { ...day, fetching: running.has(date) });
    }
    if (method === 'POST' && action === 'refresh') {
      refreshFromReserva(date);
      return send(res, 202, { started: true });
    }
    const body = method === 'POST' || method === 'DELETE' ? await readBody(req) : {};
    const cfg = store.loadConfig();
    let out;
    switch (action) {
      case 'place': // 処置室へ移動（room が null なら未振り分けへ戻す）
        out = store.updateDay(date, (d) => {
          if (body.room) d.placements[body.id] = { room: body.room, auto: false };
          else delete d.placements[body.id];
        });
        break;
      case 'confirm': // 自動の仮置きを確定
        out = store.updateDay(date, (d) => { if (d.placements[body.id]) d.placements[body.id].auto = false; });
        break;
      case 'staff': // 担当者の設定（配列で丸ごと置き換え）
        out = store.updateDay(date, (d) => {
          const list = Array.from(new Set((body.staff || []).filter(Boolean)));
          if (list.length) d.staffAssign[body.id] = list; else delete d.staffAssign[body.id];
        });
        break;
      case 'staffnote':
        out = store.updateDay(date, (d) => { if (body.note) d.staffNotes[body.name] = body.note; else delete d.staffNotes[body.name]; });
        break;
      case 'memo':
        out = store.updateDay(date, (d) => { d.memo = String(body.memo || ''); });
        break;
      case 'import': { // CSV などから取り込み（画面から送られた行）
        const { reservations, columns, skipped } = normalizeRows(body.rows || [], date, { columns: cfg.reserva.columns, nameField: cfg.nameField });
        let result;
        out = store.updateDay(date, (d) => {
          result = store.mergeReservations(d, reservations, 'reserva', cfg);
          d.lastFetch = { at: new Date().toISOString(), ok: true, source: 'CSV', count: reservations.length, message: `新規${result.added}件 / 一覧から消えた${result.missing}件 / 対象外${skipped}行` };
        });
        return send(res, 200, { day: out, columns, count: reservations.length, skipped });
      }
      case 'manual': // 手入力の予約
        if (method === 'POST') {
          out = store.updateDay(date, (d) => {
            const r = {
              id: 'M' + Date.now().toString(36), start: body.start, end: body.end || '', name: body.name || '', menu: body.menu || '',
              memberNo: body.memberNo || '', note: body.note || '', web: !!body.web, cancelled: false, source: 'manual', missing: false
            };
            d.reservations.push(r);
            d.reservations.sort((a, b) => a.start.localeCompare(b.start));
            if (body.room) d.placements[r.id] = { room: body.room, auto: false };
          });
        } else if (method === 'DELETE') {
          out = store.updateDay(date, (d) => {
            d.reservations = d.reservations.filter((r) => !(r.id === body.id && (r.source === 'manual' || r.missing)));
            delete d.placements[body.id];
            delete d.staffAssign[body.id];
          });
        }
        break;
      default:
        return send(res, 404, { error: 'not found' });
    }
    return send(res, 200, out);
  }
  return send(res, 404, { error: 'not found' });
}

function serveStatic(req, res) {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, p));
  if (!file.startsWith(PUBLIC_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404); return res.end('not found');
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(file).pipe(res);
}

// ---- ログイン（だれでも開ける部分） ----
const PUBLIC_FILES = new Set(['/login.html', '/login.js', '/style.css']);
const isLocal = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
const clientIp = (req) => String(req.socket.remoteAddress || '');
function logAccess(text) {
  const line = `${new Date().toISOString()} ${text}\n`;
  fs.appendFile(path.join(store.DATA_DIR, 'access.log'), line, () => {});
}
async function authApi(req, res, action) {
  if (action === 'state' && req.method === 'GET') return send(res, 200, { hasUsers: auth.hasUsers(), local: isLocal(req) });
  if (req.method !== 'POST') return send(res, 404, { error: 'not found' });
  const body = await readBody(req);
  if (action === 'setup') { // 最初の管理者は、サーバーのパソコンからだけ作れる
    if (auth.hasUsers()) return send(res, 403, { error: 'すでにアカウントがあります' });
    if (!isLocal(req)) return send(res, 403, { error: '最初の設定は、サーバーのパソコンで行ってください' });
    try {
      const u = auth.createUser({ ...body, role: 'admin' });
      res.setHeader('Set-Cookie', auth.cookieHeader(auth.createSession(u.id), auth.SESSION_HOURS * 3600));
      logAccess(`setup admin=${u.loginId}`);
      return send(res, 200, u);
    } catch (e) { return send(res, 400, { error: e.message }); }
  }
  if (action === 'login') {
    const key = clientIp(req);
    const wait = auth.lockedFor(key);
    if (wait) return send(res, 429, { error: `何度もまちがえたため、${wait}分ほど待ってからもう一度お試しください` });
    const u = auth.verify(body.loginId, body.password);
    if (!u) { auth.recordFail(key); logAccess(`login-fail id=${String(body.loginId || '').slice(0, 32)} ip=${key}`); return send(res, 401, { error: 'ログインIDかパスワードがちがいます' }); }
    auth.clearFails(key);
    res.setHeader('Set-Cookie', auth.cookieHeader(auth.createSession(u.id), auth.SESSION_HOURS * 3600));
    logAccess(`login id=${u.loginId} ip=${key}`);
    return send(res, 200, auth.publicUser(u));
  }
  if (action === 'logout') {
    auth.destroySession(auth.parseCookies(req).rb_session);
    res.setHeader('Set-Cookie', auth.cookieHeader('', 0));
    return send(res, 200, { ok: true });
  }
  return send(res, 404, { error: 'not found' });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    // ほかのサイトからの書き換えを防ぐ（画面からの操作には必ずこの印が付く）
    if (req.method !== 'GET' && req.headers['x-board'] !== '1') return send(res, 403, { error: '不正なリクエストです' });
    if (p.startsWith('/api/auth/')) return await authApi(req, res, p.slice(10));
    const token = auth.parseCookies(req).rb_session;
    const user = auth.getSessionUser(token);
    if (!user) {
      if (p.startsWith('/api/')) return send(res, 401, { error: 'ログインが必要です' });
      if (PUBLIC_FILES.has(p)) return serveStatic(req, res);
      res.writeHead(302, { Location: '/login.html' }); return res.end();
    }
    if (p.startsWith('/api/')) return await api(req, res, p.slice(5).split('/').filter(Boolean), user, token);
    if (p === '/login.html') { res.writeHead(302, { Location: '/' }); return res.end(); }
    serveStatic(req, res);
  } catch (e) {
    send(res, 500, { error: e.message });
  }
});

const cfg = store.loadConfig();
const port = Number(process.env.PORT || cfg.port || 3939);
const host = process.env.HOST || '0.0.0.0'; // 院内LANの別PC・iPadからも開けるように
server.listen(port, host, () => {
  console.log(`処置室振り分けボード: http://localhost:${port}`);
  const lan = Object.values(os.networkInterfaces()).flat().filter((x) => x && x.family === 'IPv4' && !x.internal).map((x) => `http://${x.address}:${port}`);
  if (lan.length) console.log(`院内のほかのパソコン・iPadからは: ${lan.join('  ')}`);
  if (!auth.hasUsers()) console.log('まだアカウントがありません。このパソコンで http://localhost:' + port + ' を開き、最初の管理者を作ってください。');
  console.log(`自動更新の時刻: ${(cfg.refreshTimes || []).join(', ')}`);
  if (process.env.NO_STARTUP_FETCH !== '1') {
    const d = store.loadDay(today());
    if (!d.lastFetch) refreshFromReserva(today()); // その日まだ取り込んでいなければ起動時に1回
  }
});
