/**
 * 処置室 振り分け表 ― GAS バックエンド
 *
 * 画面（GitHub Pages）からの依頼を受けて、ログイン・保存・RESERVA の取り込みを行う。
 * データはこのスプレッドシートのシート（days / users / sessions / config）に保存する。
 *
 * 使い方は gas/backend/README.md を見てください。
 * ・RESERVA の ID とパスワードは「プロジェクトの設定」→「スクリプト プロパティ」に
 *   RESERVA_ID / RESERVA_PASSWORD として入れる（コードには書かない）。
 * ・最初の管理者は、スプレッドシートのメニュー「振り分け表」→「管理者を作る」で作る。
 */

var TZ = 'Asia/Tokyo';
var SESSION_HOURS = 12;   // 12時間で自動的にログアウト
var MAX_FAILS = 5;        // 5回まちがえると
var LOCK_SECONDS = 300;   // 5分間ログインできなくする
var HASH_ROUNDS = 300;    // パスワードを元に戻せない形にするときの繰り返し回数
var ROLES = { admin: '管理者', editor: '編集', viewer: '閲覧のみ' };

var DEFAULT_CONFIG = {
  title: '処置室 振り分け表',
  refreshTimes: ['08:30', '12:45', '14:30'],
  slotMinutes: 30, defaultDuration: 30, autoAssign: true, nameField: 'auto',
  sessions: [{ label: '午前', start: '10:00', end: '13:00' }, { label: '午後', start: '15:00', end: '18:30' }],
  rooms: [
    { id: 'r0', name: '処置室0', sub: '' }, { id: 'r1', name: '処置室1', sub: 'Q,粉瘤,紡錘形,ピアス' }, { id: 'r4', name: '処置室4[点滴室1]', sub: 'サージ,ニキビ痕' },
    { id: 'r2', name: '処置室2', sub: 'ピコレーザー' }, { id: 'r3', name: '処置室3', sub: 'ピアス,点滴,注射等' }, { id: 'cs', name: 'カウセ', sub: 'カウンセリング' },
    { id: 'dt', name: '点滴室', sub: 'HA,BTX,アート,メソセラピー' }, { id: 'r5', name: '処置室5', sub: '脱毛,HIFU' }, { id: 'r6', name: '処置室6', sub: 'IPL,ダーマペン' },
    { id: 'r7', name: '処置室7', sub: 'ハイドラ,プラズマ' }, { id: 'r8', name: '処置室8', sub: 'CP/ION/EP' }],
  rules: [
    { room: 'r5', keywords: ['脱毛', 'HIFU', 'ハイフ'] }, { room: 'r6', keywords: ['IPL', 'ダーマペン', 'フォト'] }, { room: 'r7', keywords: ['ハイドラ', 'プラズマ'] },
    { room: 'r8', keywords: ['CP', 'ION', 'EP', 'ケミカルピーリング', 'イオン導入', 'エレクトロポレーション'] }, { room: 'r2', keywords: ['ピコ', 'PS', '取り放題'] },
    { room: 'dt', keywords: ['HA', 'BTX', 'ボトックス', 'ヒアルロン', 'メソ', 'アート'] }, { room: 'cs', keywords: ['カウンセリング', 'カウセ', 'しみ', 'シミ'] },
    { room: 'r4', keywords: ['サージ', 'ニキビ痕'] }, { room: 'r3', keywords: ['点滴', '注射', 'デルマトロン'] }, { room: 'r1', keywords: ['粉瘤', '紡錘', 'ピアス', 'Q'] }],
  // 実際の担当者名は、画面の「設定」から入れる（このコードは公開されるため実名を書かない）
  staff: [{ name: 'スタッフA', short: 'A', color: '#7b4fa0' }, { name: 'スタッフB', short: 'B', color: '#1f6fb2' }, { name: 'スタッフC', short: 'C', color: '#c0392b' }],
  reserva: { listUrl: 'https://reserva.be/rsv/reservations/calendar?cmd=calendar&time1={slash}', loginUrl: '', columns: {} }
};

// =====================================================================
// 入り口
// =====================================================================
function doGet() {
  return json_({ ok: true, app: 'reserva-board' });
}
function doPost(e) {
  var out;
  try {
    var req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    out = route_(String(req.method || 'GET').toUpperCase(), String(req.path || ''), req.body || {}, String(req.token || ''));
  } catch (err) {
    out = { ok: false, status: 500, error: String((err && err.message) || err) };
  }
  return json_(out);
}
function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
function ok_(data) { return { ok: true, status: 200, data: data }; }
function err_(status, msg) { return { ok: false, status: status, error: msg }; }

function route_(method, path, body, token) {
  var parts = path.split('/').filter(String);
  // ---- ログイン（だれでも） ----
  if (parts[0] === 'auth') {
    if (parts[1] === 'state') return ok_({ hasUsers: listUsers_().length > 0 });
    if (parts[1] === 'login' && method === 'POST') return login_(body);
    if (parts[1] === 'logout' && method === 'POST') { destroySession_(token); return ok_({ ok: true }); }
    return err_(404, 'not found');
  }
  var user = sessionUser_(token);
  if (!user) return err_(401, 'ログインが必要です');
  var isAdmin = user.role === 'admin';
  var canEdit = user.role === 'admin' || user.role === 'editor';

  if (parts[0] === 'me') return ok_(user);
  if (parts[0] === 'today') return ok_({ date: today_() });
  if (parts[0] === 'password' && method === 'POST') {
    if (!verifyById_(user.id, body.current)) return err_(400, '今のパスワードがちがいます');
    try { setPassword_(user.id, body.next); } catch (e) { return err_(400, e.message); }
    var t = createSession_(user.id);
    return ok_({ ok: true, token: t });
  }
  if (parts[0] === 'users') {
    if (!isAdmin) return err_(403, 'この操作をする権限がありません');
    var id = parts[1];
    try {
      if (method === 'GET' && !id) return ok_(listUsers_().map(publicUser_));
      if (method === 'POST' && !id) return ok_(createUser_(body));
      if (method === 'PUT' && id) return ok_(updateUser_(id, body));
      if (method === 'POST' && id && parts[2] === 'password') { setPassword_(id, body.password); return ok_({ ok: true }); }
      if (method === 'DELETE' && id) {
        if (id === user.id) return err_(400, '自分のアカウントは削除できません');
        deleteUser_(id); return ok_({ ok: true });
      }
    } catch (e) { return err_(400, e.message); }
    return err_(404, 'not found');
  }
  if (parts[0] === 'config') {
    if (method === 'GET') return ok_(loadConfig_());
    if (!isAdmin) return err_(403, 'この操作をする権限がありません');
    var cfg = merge_(loadConfig_(), body);
    saveConfig_(cfg);
    return ok_(cfg);
  }
  if (parts[0] === 'day' && parts[1]) {
    var date = parts[1], action = parts[2];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return err_(400, '日付の形式が正しくありません');
    if (method === 'GET' && !action) {
      var d = loadDay_(date);
      if (body.since && Number(body.since) === d.version) return ok_({ unchanged: true, version: d.version });
      return ok_(d);
    }
    if (!canEdit) return err_(403, 'この操作をする権限がありません');
    if (method === 'POST' && action === 'refresh') return ok_(refreshFromReserva_(date));
    return ok_(dayAction_(date, method, action, body));
  }
  return err_(404, 'not found');
}

// =====================================================================
// 予約データ（1日ごと）
// =====================================================================
function emptyDay_(date) {
  return { date: date, version: 0, reservations: [], placements: {}, staffAssign: {}, staffNotes: {}, memo: '', lastFetch: null };
}
function daysSheet_() { return sheet_('days', ['date', 'json', 'version', 'updatedAt']); }
function findDayRow_(date) {
  var sh = daysSheet_();
  var hit = sh.getRange('A:A').createTextFinder(date).matchEntireCell(true).findNext();
  return hit ? hit.getRow() : 0;
}
function loadDay_(date) {
  var cache = CacheService.getScriptCache();
  var c = cache.get('day:' + date);
  if (c) return JSON.parse(c);
  var row = findDayRow_(date);
  var d = row ? JSON.parse(daysSheet_().getRange(row, 2).getValue()) : emptyDay_(date);
  d = merge_(emptyDay_(date), d);
  putCache_('day:' + date, d);
  return d;
}
function saveDay_(d) {
  d.version = (d.version || 0) + 1;
  d.updatedAt = new Date().toISOString();
  var text = JSON.stringify(d);
  if (text.length > 49000) throw new Error('この日のデータが大きすぎて保存できません');
  var sh = daysSheet_();
  var row = findDayRow_(d.date);
  if (row) sh.getRange(row, 2, 1, 3).setValues([[text, d.version, d.updatedAt]]);
  else sh.appendRow([d.date, text, d.version, d.updatedAt]);
  putCache_('day:' + d.date, d);
  return d;
}
function withDay_(date, fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    CacheService.getScriptCache().remove('day:' + date);
    var d = loadDay_(date);
    var r = fn(d);
    saveDay_(d);
    return r === undefined ? d : r;
  } finally { lock.releaseLock(); }
}
function dayAction_(date, method, action, body) {
  var cfg = loadConfig_();
  switch (action) {
    case 'place':
      return withDay_(date, function (d) { if (body.room) d.placements[body.id] = { room: body.room, auto: false }; else delete d.placements[body.id]; });
    case 'confirm':
      return withDay_(date, function (d) { if (d.placements[body.id]) d.placements[body.id].auto = false; });
    case 'staff':
      return withDay_(date, function (d) {
        var list = (body.staff || []).filter(function (x, i, a) { return x && a.indexOf(x) === i; });
        if (list.length) d.staffAssign[body.id] = list; else delete d.staffAssign[body.id];
      });
    case 'staffnote':
      return withDay_(date, function (d) { if (body.note) d.staffNotes[body.name] = String(body.note).slice(0, 40); else delete d.staffNotes[body.name]; });
    case 'memo':
      return withDay_(date, function (d) { d.memo = String(body.memo || '').slice(0, 4000); });
    case 'import': {
      var n = normalizeRows_(body.rows || [], date, cfg);
      var day = withDay_(date, function (d) {
        var m = mergeReservations_(d, n.reservations, 'reserva', cfg);
        d.lastFetch = { at: new Date().toISOString(), ok: true, source: 'CSV', count: n.reservations.length, message: '新規' + m.added + '件 / 一覧から消えた' + m.missing + '件 / 対象外' + n.skipped + '行' };
      });
      return { day: day, columns: n.columns, count: n.reservations.length, skipped: n.skipped };
    }
    case 'manual':
      if (method === 'POST') {
        return withDay_(date, function (d) {
          var r = { id: 'M' + Date.now().toString(36), start: String(body.start || ''), end: String(body.end || ''), name: String(body.name || ''), menu: String(body.menu || ''),
            memberNo: String(body.memberNo || ''), note: String(body.note || ''), web: !!body.web, cancelled: false, source: 'manual', missing: false };
          if (!/^\d{2}:\d{2}$/.test(r.start)) throw new Error('開始時刻が正しくありません');
          d.reservations.push(r);
          d.reservations.sort(function (a, b) { return a.start.localeCompare(b.start); });
          if (body.room) d.placements[r.id] = { room: body.room, auto: false };
        });
      }
      if (method === 'DELETE') {
        return withDay_(date, function (d) {
          d.reservations = d.reservations.filter(function (r) { return !(r.id === body.id && (r.source === 'manual' || r.missing)); });
          delete d.placements[body.id]; delete d.staffAssign[body.id];
        });
      }
  }
  throw new Error('不明な操作です');
}

// =====================================================================
// 設定
// =====================================================================
function loadConfig_() {
  var c = CacheService.getScriptCache().get('config');
  if (c) return JSON.parse(c);
  var v = sheet_('config', ['json']).getRange(2, 1).getValue();
  var cfg = merge_(JSON.parse(JSON.stringify(DEFAULT_CONFIG)), v ? JSON.parse(v) : {});
  putCache_('config', cfg);
  return cfg;
}
function saveConfig_(cfg) {
  sheet_('config', ['json']).getRange(2, 1).setValue(JSON.stringify(cfg));
  putCache_('config', cfg);
}

// =====================================================================
// アカウント・ログイン
// =====================================================================
function usersSheet_() { return sheet_('users', ['id', 'loginId', 'name', 'role', 'salt', 'hash', 'createdAt']); }
function listUsers_() {
  var c = CacheService.getScriptCache().get('users');
  if (c) return JSON.parse(c);
  var sh = usersSheet_(), n = sh.getLastRow() - 1;
  var list = n > 0 ? sh.getRange(2, 1, n, 7).getValues().filter(function (r) { return r[0]; }).map(function (r) {
    return { id: String(r[0]), loginId: String(r[1]), name: String(r[2]), role: String(r[3]), salt: String(r[4]), hash: String(r[5]), createdAt: String(r[6]) };
  }) : [];
  putCache_('users', list);
  return list;
}
function saveUsers_(list) {
  var sh = usersSheet_(), n = sh.getLastRow() - 1;
  if (n > 0) sh.getRange(2, 1, n, 7).clearContent();
  if (list.length) sh.getRange(2, 1, list.length, 7).setValues(list.map(function (u) { return [u.id, u.loginId, u.name, u.role, u.salt, u.hash, u.createdAt]; }));
  putCache_('users', list);
}
function publicUser_(u) { return { id: u.id, loginId: u.loginId, name: u.name, role: u.role, roleLabel: ROLES[u.role], createdAt: u.createdAt }; }
function hashPw_(pw, salt) {
  var h = salt + ':' + String(pw), bytes = null;
  for (var i = 0; i < HASH_ROUNDS; i++) {
    bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, h, Utilities.Charset.UTF_8);
    h = Utilities.base64Encode(bytes) + salt;
  }
  return Utilities.base64Encode(bytes);
}
function checkPassword_(pw) {
  if (typeof pw !== 'string' || pw.length < 8) throw new Error('パスワードは8文字以上にしてください');
  if (pw.length > 128) throw new Error('パスワードが長すぎます');
}
function createUser_(o) {
  var loginId = String(o.loginId || '').trim(), name = String(o.name || '').trim(), role = o.role;
  if (!/^[A-Za-z0-9_.-]{3,32}$/.test(loginId)) throw new Error('ログインIDは半角英数字（3〜32文字）にしてください');
  if (!name) throw new Error('名前を入れてください');
  if (!ROLES[role]) throw new Error('権限の指定が正しくありません');
  checkPassword_(o.password);
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var list = listUsers_();
    if (list.some(function (u) { return u.loginId.toLowerCase() === loginId.toLowerCase(); })) throw new Error('そのログインIDはすでに使われています');
    var salt = Utilities.getUuid();
    var u = { id: Utilities.getUuid(), loginId: loginId, name: name, role: role, salt: salt, hash: hashPw_(o.password, salt), createdAt: new Date().toISOString() };
    list.push(u); saveUsers_(list);
    return publicUser_(u);
  } finally { lock.releaseLock(); }
}
function updateUser_(id, o) {
  var list = listUsers_(), u = list.filter(function (x) { return x.id === id; })[0];
  if (!u) throw new Error('アカウントが見つかりません');
  if (o.role && !ROLES[o.role]) throw new Error('権限の指定が正しくありません');
  if (o.role && u.role === 'admin' && o.role !== 'admin' && list.filter(function (x) { return x.role === 'admin'; }).length === 1) throw new Error('管理者が1人もいなくなるため変更できません');
  if (o.name) u.name = String(o.name).trim();
  if (o.role) u.role = o.role;
  saveUsers_(list);
  return publicUser_(u);
}
function setPassword_(id, pw) {
  checkPassword_(pw);
  var list = listUsers_(), u = list.filter(function (x) { return x.id === id; })[0];
  if (!u) throw new Error('アカウントが見つかりません');
  u.salt = Utilities.getUuid(); u.hash = hashPw_(pw, u.salt);
  saveUsers_(list);
  destroyUserSessions_(id);
}
function deleteUser_(id) {
  var list = listUsers_(), u = list.filter(function (x) { return x.id === id; })[0];
  if (!u) return;
  if (u.role === 'admin' && list.filter(function (x) { return x.role === 'admin'; }).length === 1) throw new Error('最後の管理者は削除できません');
  saveUsers_(list.filter(function (x) { return x.id !== id; }));
  destroyUserSessions_(id);
}
function verifyById_(id, pw) {
  var u = listUsers_().filter(function (x) { return x.id === id; })[0];
  return !!u && hashPw_(pw || '', u.salt) === u.hash;
}
function login_(body) {
  var loginId = String(body.loginId || '').trim().toLowerCase();
  var cache = CacheService.getScriptCache(), key = 'fail:' + loginId;
  var fails = Number(cache.get(key) || 0);
  if (fails >= MAX_FAILS) return err_(429, '何度もまちがえたため、5分ほど待ってからもう一度お試しください');
  var u = listUsers_().filter(function (x) { return x.loginId.toLowerCase() === loginId; })[0];
  if (!u || hashPw_(body.password || '', u.salt) !== u.hash) {
    cache.put(key, String(fails + 1), LOCK_SECONDS);
    logAccess_('login-fail', loginId);
    return err_(401, 'ログインIDかパスワードがちがいます');
  }
  cache.remove(key);
  logAccess_('login', u.loginId);
  return ok_({ token: createSession_(u.id), user: publicUser_(u) });
}
function sessionsSheet_() { return sheet_('sessions', ['token', 'userId', 'exp']); }
function createSession_(userId) {
  var token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  var exp = Date.now() + SESSION_HOURS * 3600 * 1000;
  var sh = sessionsSheet_();
  // 期限切れのログインを片づける
  var n = sh.getLastRow() - 1;
  if (n > 0) {
    var rows = sh.getRange(2, 1, n, 3).getValues().filter(function (r) { return r[0] && Number(r[2]) > Date.now(); });
    sh.getRange(2, 1, n, 3).clearContent();
    if (rows.length) sh.getRange(2, 1, rows.length, 3).setValues(rows);
  }
  sh.appendRow([token, userId, exp]);
  CacheService.getScriptCache().put('sess:' + token, userId + '|' + exp, 21600);
  return token;
}
function sessionUser_(token) {
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
  var c = CacheService.getScriptCache().get('sess:' + token), userId, exp;
  if (c) { userId = c.split('|')[0]; exp = Number(c.split('|')[1]); }
  else {
    var hit = sessionsSheet_().getRange('A:A').createTextFinder(token).matchEntireCell(true).findNext();
    if (!hit) return null;
    var r = sessionsSheet_().getRange(hit.getRow(), 1, 1, 3).getValues()[0];
    userId = String(r[1]); exp = Number(r[2]);
    CacheService.getScriptCache().put('sess:' + token, userId + '|' + exp, 21600);
  }
  if (!exp || exp < Date.now()) return null;
  var u = listUsers_().filter(function (x) { return x.id === userId; })[0];
  return u ? publicUser_(u) : null;
}
function destroySession_(token) {
  if (!token) return;
  CacheService.getScriptCache().remove('sess:' + token);
  var hit = sessionsSheet_().getRange('A:A').createTextFinder(token).matchEntireCell(true).findNext();
  if (hit) sessionsSheet_().deleteRow(hit.getRow());
}
function destroyUserSessions_(userId) {
  var sh = sessionsSheet_(), n = sh.getLastRow() - 1;
  if (n <= 0) return;
  var all = sh.getRange(2, 1, n, 3).getValues();
  all.forEach(function (r) { if (String(r[1]) === userId) CacheService.getScriptCache().remove('sess:' + r[0]); });
  var keep = all.filter(function (r) { return r[0] && String(r[1]) !== userId; });
  sh.getRange(2, 1, n, 3).clearContent();
  if (keep.length) sh.getRange(2, 1, keep.length, 3).setValues(keep);
}
function logAccess_(what, loginId) {
  try { sheet_('log', ['at', 'event', 'loginId']).appendRow([new Date().toISOString(), what, String(loginId).slice(0, 32)]); } catch (e) {}
}

// =====================================================================
// RESERVA から取り込み
// =====================================================================
function refreshFromReserva_(date) {
  var cfg = loadConfig_();
  var at = new Date().toISOString();
  try {
    var rows = fetchReservaRows_(cfg, date);
    var n = normalizeRows_(rows, date, cfg);
    var before = loadDay_(date).reservations.filter(function (r) { return r.source === 'reserva' && !r.missing; }).length;
    if (!n.reservations.length && before > 0) throw new Error('今回は0件でした（前回は' + before + '件）。ログイン切れか画面の変更の可能性があるため、前回の内容のままにしています');
    var m;
    var day = withDay_(date, function (d) {
      m = mergeReservations_(d, n.reservations, 'reserva', cfg);
      d.lastFetch = { at: at, ok: true, source: 'RESERVA', count: n.reservations.length, message: '新規' + m.added + '件 / 一覧から消えた' + m.missing + '件' };
    });
    return day;
  } catch (e) {
    return withDay_(date, function (d) { d.lastFetch = { at: at, ok: false, source: 'RESERVA', count: 0, message: String(e.message || e) }; });
  }
}
// 時刻のきっかけ（トリガー）から呼ばれる
function autoFetch() {
  refreshFromReserva_(today_());
}

function fetchReservaRows_(cfg, date) {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('RESERVA_ID'), pw = props.getProperty('RESERVA_PASSWORD');
  if (!id || !pw) throw new Error('スクリプト プロパティに RESERVA_ID と RESERVA_PASSWORD が入っていません');
  var p = date.split('-');
  var target = cfg.reserva.listUrl.replace(/\{date\}/g, date).replace(/\{ymd\}/g, p.join('')).replace(/\{slash\}/g, p.join('/'));
  var jar = {};
  var r = fetchFollow_(target, { method: 'get' }, jar);
  var form = findLoginForm_(r.body);
  if (!form && cfg.reserva.loginUrl) { r = fetchFollow_(cfg.reserva.loginUrl, { method: 'get' }, jar); form = findLoginForm_(r.body); }
  if (form) {
    var payload = {};
    Object.keys(form.hidden).forEach(function (k) { payload[k] = form.hidden[k]; });
    payload[form.idName] = id; payload[form.pwName] = pw;
    var lr = fetchFollow_(resolveUrl_(form.action || r.url, r.url), { method: form.method === 'get' ? 'get' : 'post', contentType: 'application/x-www-form-urlencoded', payload: encodeForm_(payload) }, jar);
    if (findLoginForm_(lr.body)) throw new Error('RESERVA にログインできませんでした（ID・パスワード、または追加の確認が必要な可能性）');
    r = fetchFollow_(target, { method: 'get' }, jar);
    if (findLoginForm_(r.body)) throw new Error('RESERVA のログイン状態を保てませんでした');
  }
  var tables = extractTables_(r.body);
  if (!tables.length) throw new Error('予約一覧の表が見つかりませんでした（設定の「予約一覧のURL」を確認してください）');
  tables.sort(function (a, b) { return scoreTable_(b) - scoreTable_(a); });
  return tables[0].rows;
}
function scoreTable_(t) {
  return Object.keys(resolveColumns_(t.headers)).length * 1000 + t.rows.length;
}
function extractTables_(html) {
  return (html.match(/<table\b[\s\S]*?<\/table>/gi) || []).map(function (t) {
    var trs = t.match(/<tr\b[\s\S]*?<\/tr>/gi) || [];
    if (trs.length < 2) return null;
    var cells = function (tr) { return (tr.match(/<t[hd]\b[\s\S]*?<\/t[hd]>/gi) || []).map(stripTags_); };
    var headers = cells(trs[0]);
    var rows = trs.slice(1).map(function (tr) {
      var c = cells(tr), o = {};
      headers.forEach(function (h, i) { if (h) o[h] = c[i] || ''; });
      return o;
    }).filter(function (o) { return Object.keys(o).some(function (k) { return o[k]; }); });
    return { headers: headers, rows: rows };
  }).filter(Boolean);
}
function fetchFollow_(url, opts, jar) {
  var current = url, method = opts.method, payload = opts.payload;
  for (var i = 0; i < 8; i++) {
    var o = { method: method, followRedirects: false, muteHttpExceptions: true, headers: { Cookie: Object.keys(jar).map(function (k) { return k + '=' + jar[k]; }).join('; ') } };
    if (payload && method !== 'get') { o.payload = payload; o.contentType = opts.contentType; }
    var res = UrlFetchApp.fetch(current, o);
    var h = res.getAllHeaders();
    var sc = h['Set-Cookie'] || h['set-cookie'];
    if (sc) (Array.isArray(sc) ? sc : [sc]).forEach(function (c) { var f = String(c).split(';')[0], j = f.indexOf('='); if (j > 0) jar[f.slice(0, j).trim()] = f.slice(j + 1).trim(); });
    var code = res.getResponseCode(), loc = h.Location || h.location;
    if (code >= 300 && code < 400 && loc) { current = resolveUrl_(Array.isArray(loc) ? loc[0] : loc, current); method = 'get'; payload = null; continue; }
    return { code: code, url: current, body: res.getContentText('UTF-8') };
  }
  throw new Error('転送が多すぎます');
}
function findLoginForm_(html) {
  var forms = html.match(/<form\b[\s\S]*?<\/form>/gi) || [];
  for (var i = 0; i < forms.length; i++) {
    var inputs = forms[i].match(/<input\b[^>]*>/gi) || [];
    var pw = inputs.filter(function (t) { return /type\s*=\s*["']?password/i.test(t); })[0];
    if (!pw) continue;
    var idIn = inputs.filter(function (t) { return !/type\s*=\s*["']?(password|hidden|submit|button|checkbox|radio)/i.test(t) && attr_(t, 'name'); })[0];
    var hidden = {};
    inputs.filter(function (t) { return /type\s*=\s*["']?hidden/i.test(t); }).forEach(function (t) { var n = attr_(t, 'name'); if (n) hidden[n] = decode_(attr_(t, 'value') || ''); });
    var open = forms[i].match(/<form\b[^>]*>/i)[0];
    return { action: decode_(attr_(open, 'action') || ''), method: (attr_(open, 'method') || 'post').toLowerCase(), idName: idIn ? attr_(idIn, 'name') : 'email', pwName: attr_(pw, 'name') || 'password', hidden: hidden };
  }
  return null;
}
function attr_(tag, name) {
  var m = tag.match(new RegExp('\\s' + name + '\\s*=\\s*("([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i'));
  return m ? (m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4]) : null;
}
function decode_(s) { return String(s).replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>'); }
function stripTags_(s) { return decode_(String(s).replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim(); }
function encodeForm_(o) { return Object.keys(o).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(o[k]); }).join('&'); }
function resolveUrl_(u, base) {
  if (/^https?:\/\//i.test(u)) return u;
  var m = base.match(/^(https?:\/\/[^\/]+)(\/[^?#]*)?/i), origin = m[1], dir = (m[2] || '/').replace(/[^\/]*$/, '');
  if (u.indexOf('//') === 0) return base.split(':')[0] + ':' + u;
  if (u.charAt(0) === '/') return origin + u;
  if (u.charAt(0) === '?') return origin + (m[2] || '/') + u;
  return origin + dir + u;
}

// =====================================================================
// 一覧の見出し → 予約データ（院内パソコン版 lib/mapping.js と同じ考え方）
// =====================================================================
var COLUMNS = {
  id: ['予約番号', '予約ID', '予約No', '予約NO', '受付番号'], end: ['終了時間', '終了日時', '終了'],
  datetime: ['予約日時', '利用日時', '来店日時', '日時', '予約日', '利用日'], start: ['開始時間', '開始日時', '予約時間', '開始', '時間'],
  kana: ['フリガナ', 'ふりがな', 'カナ', 'セイメイ'], name: ['氏名', 'お名前', '名前', '顧客名', 'お客様名', '予約者', '会員名'],
  menu: ['メニュー', 'コース', '予約内容', 'サービス', 'プラン'], status: ['ステータス', '予約状況', '状態'],
  memberNo: ['診察券番号', 'カルテ番号', '患者番号', '会員番号', '顧客番号', '会員ID'], route: ['予約経路', '受付経路', '受付方法', '予約元', '経路'], note: ['備考', 'メモ', '要望', 'コメント']
};
function clean_(v) { return String(v == null ? '' : v).replace(/\s+/g, ' ').trim(); }
function resolveColumns_(headers, override) {
  var cols = {}, used = {};
  ['exact', 'partial'].forEach(function (pass) {
    Object.keys(COLUMNS).forEach(function (k) {
      if (cols[k]) return;
      var cand = override && override[k] && override[k].length ? [].concat(override[k]) : COLUMNS[k];
      for (var i = 0; i < cand.length; i++) {
        var h = headers.filter(function (x) { return !used[x] && (pass === 'exact' ? x === cand[i] : x.indexOf(cand[i]) >= 0); })[0];
        if (h) { cols[k] = h; used[h] = true; break; }
      }
    });
  });
  return cols;
}
function parseTimes_(t) {
  var out = [], re = /(\d{1,2})\s*[:：時]\s*(\d{2})/g, m;
  while ((m = re.exec(t))) if (+m[1] < 24 && +m[2] < 60) out.push(('0' + m[1]).slice(-2) + ':' + m[2]);
  return out;
}
function parseDate_(t) {
  var m = t.match(/(\d{4})\s*[\/\-年.]\s*(\d{1,2})\s*[\/\-月.]\s*(\d{1,2})/);
  if (m) return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
  m = t.match(/(?:^|[^\d])(\d{1,2})\s*[\/月]\s*(\d{1,2})日?/);
  if (m) return '????-' + ('0' + m[1]).slice(-2) + '-' + ('0' + m[2]).slice(-2);
  return null;
}
function hashStr_(s) { var h = 5381; for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0; return h.toString(16); }
function normalizeRows_(rows, date, cfg) {
  var headers = [];
  rows.forEach(function (r) { Object.keys(r).forEach(function (k) { k = clean_(k); if (headers.indexOf(k) < 0) headers.push(k); }); });
  var cols = resolveColumns_(headers, cfg.reserva && cfg.reserva.columns);
  var get = function (row, k) { return cols[k] ? clean_(row[cols[k]]) : ''; };
  var out = [], skipped = 0;
  rows.forEach(function (row) {
    var dt = get(row, 'datetime'), st = get(row, 'start'), en = get(row, 'end');
    var times = parseTimes_([dt, st].filter(String).join(' ')), d = parseDate_(dt) || parseDate_(st);
    if (d && (d.indexOf('????') === 0 ? d.slice(5) !== date.slice(5) : d !== date)) { skipped++; return; }
    if (!times[0]) { skipped++; return; }
    var kana = get(row, 'kana'), kanji = get(row, 'name');
    var name = (cfg.nameField === 'kana' ? kana : cfg.nameField === 'name' ? kanji : (kana || kanji)).replace(/\s*様$/, '');
    var menu = get(row, 'menu'), idRaw = get(row, 'id'), status = get(row, 'status'), route = get(row, 'route');
    out.push({
      id: idRaw ? 'R' + idRaw.replace(/[^\w-]/g, '') : 'H' + hashStr_([date, times[0], name, menu].join('|')),
      start: times[0], end: parseTimes_(en)[0] || times[1] || '', name: name, menu: menu, memberNo: get(row, 'memberNo'), note: get(row, 'note'),
      kanji: kana && kanji ? kanji.replace(/\s*様$/, '') : '', route: route, status: status, resNo: idRaw,
      web: /web|ネット|オンライン|インターネット|ＷＥＢ/i.test(route), cancelled: /キャンセル|取消|取り消し/.test(status)
    });
  });
  return { reservations: out, columns: cols, skipped: skipped };
}
function suggestRoom_(menu, rules) {
  var text = String(menu || '');
  for (var i = 0; i < (rules || []).length; i++) {
    var kws = rules[i].keywords || [];
    for (var j = 0; j < kws.length; j++) {
      var kw = kws[j]; if (!kw) continue;
      if (/^[A-Za-z]{1,4}$/.test(kw) ? new RegExp('(^|[^A-Za-z])' + kw + '([^A-Za-z]|$)', 'i').test(text) : text.indexOf(kw) >= 0) return rules[i].room;
    }
  }
  return null;
}
function mergeReservations_(day, incoming, source, cfg) {
  var byId = {}, seen = {}, added = 0, missing = 0;
  day.reservations.forEach(function (r) { byId[r.id] = r; });
  incoming.forEach(function (r) {
    seen[r.id] = true;
    var old = byId[r.id];
    if (old) { Object.keys(r).forEach(function (k) { old[k] = r[k]; }); old.source = source; old.missing = false; }
    else {
      var nr = JSON.parse(JSON.stringify(r)); nr.source = source; nr.missing = false;
      day.reservations.push(nr); byId[nr.id] = nr; added++;
      if (cfg.autoAssign && !day.placements[nr.id]) {
        var room = suggestRoom_(nr.menu, cfg.rules);
        if (room && cfg.rooms.some(function (x) { return x.id === room; })) day.placements[nr.id] = { room: room, auto: true };
      }
    }
  });
  day.reservations.forEach(function (r) { if (r.source !== 'manual' && !seen[r.id]) { r.missing = true; missing++; } });
  day.reservations.sort(function (a, b) { return a.start.localeCompare(b.start); });
  return { added: added, missing: missing };
}

// =====================================================================
// スプレッドシートのメニュー（スプレッドシートを開いた人＝持ち主が使う）
// =====================================================================
function onOpen() {
  SpreadsheetApp.getUi().createMenu('振り分け表')
    .addItem('管理者を作る', 'menuCreateAdmin')
    .addItem('自動取り込みの時刻を反映する', 'setupTriggers')
    .addItem('今日の予約を今すぐ取り込む（試験）', 'menuFetchToday')
    .addToUi();
}
function menuCreateAdmin() {
  var ui = SpreadsheetApp.getUi();
  var ask = function (q) { var r = ui.prompt('管理者を作る', q, ui.ButtonSet.OK_CANCEL); return r.getSelectedButton() === ui.Button.OK ? r.getResponseText().trim() : null; };
  var name = ask('名前（例：受付 花子）'); if (!name) return;
  var loginId = ask('ログインID（半角英数字 3〜32文字）'); if (!loginId) return;
  var pw = ask('パスワード（8文字以上）※入力した文字は画面に見えるので、周りに注意してください'); if (!pw) return;
  try { createUser_({ name: name, loginId: loginId, role: 'admin', password: pw }); ui.alert('管理者「' + name + '」を作りました。画面（GitHub Pages）からログインできます。'); }
  catch (e) { ui.alert('作れませんでした：' + e.message); }
}
function setupTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'autoFetch') ScriptApp.deleteTrigger(t); });
  var times = loadConfig_().refreshTimes || [];
  times.forEach(function (hm) {
    var p = hm.split(':');
    ScriptApp.newTrigger('autoFetch').timeBased().atHour(Number(p[0])).nearMinute(Number(p[1])).everyDays(1).inTimezone(TZ).create();
  });
  var msg = '自動取り込みを ' + times.join('・') + ' ごろ（前後15分ほど）に設定しました。';
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { console.log(msg); }
}
function menuFetchToday() {
  var d = refreshFromReserva_(today_());
  var f = d.lastFetch || {};
  var msg = f.ok ? '取り込みました：' + f.count + '件（' + f.message + '）' : '取り込めませんでした：' + f.message;
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { console.log(msg); }
}

// =====================================================================
// 道具
// =====================================================================
function today_() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'); }
function sheet_(name, headers) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, headers.length).setValues([headers]);
    sh.getRange('A:A').setNumberFormat('@'); // 日付などを勝手に変換させない
  }
  return sh;
}
function putCache_(key, obj) {
  try { var s = JSON.stringify(obj); if (s.length < 90000) CacheService.getScriptCache().put(key, s, 600); } catch (e) {}
}
function merge_(base, extra) {
  Object.keys(extra || {}).forEach(function (k) { base[k] = extra[k]; });
  return base;
}
