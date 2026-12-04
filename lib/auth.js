'use strict';
// スタッフのログイン（ID・パスワード）とログイン状態の管理
// パスワードはそのまま保存せず、元に戻せない形（scrypt）に変えて data/users.json に保存する。
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./store');

const USERS_PATH = path.join(DATA_DIR, 'users.json');
const SESSIONS_PATH = path.join(DATA_DIR, 'sessions.json');
const SESSION_HOURS = 12;          // 12時間で自動的にログアウト
const MAX_FAILS = 5;               // 5回まちがえると
const LOCK_MINUTES = 5;            // 5分間ログインできなくする
const ROLES = { admin: '管理者', editor: '編集', viewer: '閲覧のみ' };

function load(file, def) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return def; }
}
function save(file, obj) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}
const hashPw = (pw, salt) => crypto.scryptSync(String(pw), salt, 64).toString('hex');

// ---- アカウント ----
function listUsers() { return load(USERS_PATH, []); }
function publicUser(u) { return { id: u.id, loginId: u.loginId, name: u.name, role: u.role, roleLabel: ROLES[u.role], createdAt: u.createdAt }; }
function hasUsers() { return listUsers().length > 0; }

function checkPassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8) throw new Error('パスワードは8文字以上にしてください');
  if (pw.length > 128) throw new Error('パスワードが長すぎます');
}
function createUser({ loginId, name, role, password }) {
  loginId = String(loginId || '').trim();
  name = String(name || '').trim();
  if (!/^[A-Za-z0-9_.-]{3,32}$/.test(loginId)) throw new Error('ログインIDは半角英数字（3〜32文字）にしてください');
  if (!name) throw new Error('名前を入れてください');
  if (!ROLES[role]) throw new Error('権限の指定が正しくありません');
  checkPassword(password);
  const users = listUsers();
  if (users.some((u) => u.loginId.toLowerCase() === loginId.toLowerCase())) throw new Error('そのログインIDはすでに使われています');
  const salt = crypto.randomBytes(16).toString('hex');
  const u = { id: crypto.randomUUID(), loginId, name, role, salt, hash: hashPw(password, salt), createdAt: new Date().toISOString() };
  users.push(u);
  save(USERS_PATH, users);
  return publicUser(u);
}
function updateUser(id, { name, role }) {
  const users = listUsers();
  const u = users.find((x) => x.id === id);
  if (!u) throw new Error('アカウントが見つかりません');
  if (role && !ROLES[role]) throw new Error('権限の指定が正しくありません');
  if (role && u.role === 'admin' && role !== 'admin' && users.filter((x) => x.role === 'admin').length === 1) throw new Error('管理者が1人もいなくなるため変更できません');
  if (name) u.name = String(name).trim();
  if (role) u.role = role;
  save(USERS_PATH, users);
  return publicUser(u);
}
function setPassword(id, password) {
  checkPassword(password);
  const users = listUsers();
  const u = users.find((x) => x.id === id);
  if (!u) throw new Error('アカウントが見つかりません');
  u.salt = crypto.randomBytes(16).toString('hex');
  u.hash = hashPw(password, u.salt);
  save(USERS_PATH, users);
  destroyUserSessions(id); // 変更したら、ほかの端末のログインは切る
}
function deleteUser(id) {
  const users = listUsers();
  const u = users.find((x) => x.id === id);
  if (!u) return;
  if (u.role === 'admin' && users.filter((x) => x.role === 'admin').length === 1) throw new Error('最後の管理者は削除できません');
  save(USERS_PATH, users.filter((x) => x.id !== id));
  destroyUserSessions(id);
}
function verify(loginId, password) {
  const u = listUsers().find((x) => x.loginId.toLowerCase() === String(loginId || '').trim().toLowerCase());
  const salt = u ? u.salt : 'dummy-salt-to-keep-timing-similar';
  const h = Buffer.from(hashPw(password || '', salt), 'hex');
  const ok = u && crypto.timingSafeEqual(h, Buffer.from(u.hash, 'hex'));
  return ok ? u : null;
}
function verifyById(id, password) {
  const u = listUsers().find((x) => x.id === id);
  return !!u && crypto.timingSafeEqual(Buffer.from(hashPw(password || '', u.salt), 'hex'), Buffer.from(u.hash, 'hex'));
}

// ---- ログイン状態（セッション） ----
let sessions = load(SESSIONS_PATH, {});
function persistSessions() {
  const now = Date.now();
  for (const [k, v] of Object.entries(sessions)) if (v.exp < now) delete sessions[k];
  save(SESSIONS_PATH, sessions);
}
function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions[token] = { userId, exp: Date.now() + SESSION_HOURS * 3600 * 1000 };
  persistSessions();
  return token;
}
function getSessionUser(token) {
  const s = token && sessions[token];
  if (!s || s.exp < Date.now()) return null;
  const u = listUsers().find((x) => x.id === s.userId);
  return u ? publicUser(u) : null;
}
function destroySession(token) { if (sessions[token]) { delete sessions[token]; persistSessions(); } }
function destroyUserSessions(userId) {
  for (const [k, v] of Object.entries(sessions)) if (v.userId === userId) delete sessions[k];
  persistSessions();
}

// ---- 何度もまちがえたときのロック ----
const fails = new Map();
function lockedFor(key) {
  const f = fails.get(key);
  return f && f.until > Date.now() ? Math.ceil((f.until - Date.now()) / 60000) : 0;
}
function recordFail(key) {
  const f = fails.get(key) || { n: 0, until: 0 };
  f.n += 1;
  if (f.n >= MAX_FAILS) { f.until = Date.now() + LOCK_MINUTES * 60000; f.n = 0; }
  fails.set(key, f);
}
function clearFails(key) { fails.delete(key); }

function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function cookieHeader(token, maxAgeSec) {
  return `rb_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSec}`;
}

module.exports = {
  ROLES, SESSION_HOURS, listUsers, publicUser, hasUsers, createUser, updateUser, setPassword, deleteUser, verify, verifyById,
  createSession, getSessionUser, destroySession, lockedFor, recordFail, clearFails, parseCookies, cookieHeader
};
