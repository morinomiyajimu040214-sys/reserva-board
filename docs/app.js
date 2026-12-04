'use strict';
// 処置室 振り分けボード（GitHub Pages 版の画面）
// データの保存・ログイン・RESERVA の取り込みは GAS（Google Apps Script）が行う。接続先は config.js に書く。
const $ = (s) => document.querySelector(s);
const WD = ['日', '月', '火', '水', '木', '金', '土'];
const S = { me: null, ro: false, cfg: null, date: null, day: null, selected: null, dragKind: null, dragId: null, pollTimer: null };

// ---------- 共通 ----------
const TOKEN_KEY = 'rb_token';
function getToken() { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; } }
function setToken(t) { try { if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY); } catch {} }
async function api(path, opts = {}) {
  if (!window.BOARD_API) { location.href = 'login.html'; throw new Error('接続先が設定されていません'); }
  // GAS は text/plain で送ると、ブラウザの事前確認なしで受け付けてくれる
  const res = await fetch(window.BOARD_API, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ method: opts.method || 'GET', path, body: opts.body || {}, token: getToken() })
  });
  const data = await res.json().catch(() => ({ ok: false, error: '接続先から正しい応答がありませんでした' }));
  if (data.status === 401) { setToken(''); location.href = 'login.html'; throw new Error('ログインが必要です'); }
  if (!data.ok) throw new Error(data.error || 'うまくいきませんでした');
  return data.data;
}
function toast(msg, ms = 2500) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), ms);
}
const toMin = (hm) => { const [h, m] = String(hm).split(':').map(Number); return h * 60 + (m || 0); };
const toHM = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'style') e.style.cssText = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : String(c));
  return e;
}
function fmtDate(date, withYear) {
  const d = new Date(date + 'T00:00:00');
  return `${withYear ? d.getFullYear() + '年' : ''}${d.getMonth() + 1}月${d.getDate()}日（${WD[d.getDay()]}）`;
}
function shiftDate(date, n) {
  const d = new Date(date + 'T00:00:00'); d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const staffOf = (name) => (S.cfg.staff || []).find((s) => s.name === name) || { name, short: name.slice(0, 2), color: '#555' };

// ---------- 読み込み ----------
async function loadDay(keepQuiet) {
  const since = keepQuiet && S.day && S.day.date === S.date ? S.day.version : 0;
  const got = await api('day/' + S.date, { body: { since } });
  if (got.unchanged) { renderStatus(); schedulePoll(); return; }
  const day = got;
  const changed = !S.day || S.day.version !== day.version || S.day.date !== day.date || S.day.fetching !== day.fetching;
  S.day = day;
  if (changed || !keepQuiet) render();
  renderStatus();
  schedulePoll();
}
function schedulePoll() {
  clearTimeout(S.pollTimer);
  S.pollTimer = setTimeout(async () => {
    // ドラッグ中・入力中は画面を描き直さない
    const busy = S.dragKind || (document.activeElement && /INPUT|TEXTAREA/.test(document.activeElement.tagName) && document.activeElement.closest('#sheet'));
    if (!busy) await loadDay(true).catch(() => schedulePoll());
    else schedulePoll();
  }, 30000); // 30秒ごとに、ほかの人の変更を確認
}
function renderStatus() {
  const st = $('#fetchStatus');
  const f = S.day.lastFetch;
  st.className = 'fetch-status';
  const btn = $('#refreshBtn');
  btn.disabled = !!S.day.fetching;
  btn.textContent = S.day.fetching ? '取り込み中…' : 'RESERVAから更新';
  if (S.day.fetching) { st.classList.add('busy'); st.textContent = 'RESERVA から読み込んでいます…'; return; }
  if (!f) { st.textContent = 'まだ取り込んでいません'; return; }
  const t = new Date(f.at);
  const when = `${t.getMonth() + 1}/${t.getDate()} ${toHM(t.getHours() * 60 + t.getMinutes())}`;
  if (f.ok) st.textContent = `最終取り込み ${when}（${f.source}・${f.count}件 ／ ${f.message}）  自動更新: ${(S.cfg.refreshTimes || []).join('・')}`;
  else { st.classList.add('err'); st.textContent = `取り込み失敗 ${when}：${f.message}`; }
}

// ---------- 描画 ----------
function sessionOf(startMin) {
  const ss = S.cfg.sessions;
  let best = 0, bestDist = Infinity;
  ss.forEach((s, i) => {
    const a = toMin(s.start), b = toMin(s.end);
    const dist = startMin < a ? a - startMin : startMin >= b ? startMin - b + 1 : 0;
    if (dist < bestDist) { bestDist = dist; best = i; }
  });
  return best;
}
// 同じ列で時間が重なる予約を横に並べる
function layoutLanes(items) {
  items.sort((a, b) => a.s - b.s || a.e - b.e);
  const lanesEnd = [];
  let cluster = [], clusterEnd = -1;
  const flush = () => { const n = Math.max(...cluster.map((x) => x.lane)) + 1; cluster.forEach((x) => (x.lanes = n)); cluster = []; lanesEnd.length = 0; };
  for (const it of items) {
    if (cluster.length && it.s >= clusterEnd) flush();
    let lane = lanesEnd.findIndex((e) => e <= it.s);
    if (lane < 0) { lane = lanesEnd.length; lanesEnd.push(it.e); } else lanesEnd[lane] = it.e;
    it.lane = lane; cluster.push(it); clusterEnd = Math.max(clusterEnd, it.e);
  }
  if (cluster.length) flush();
  return items;
}

function cardEl(r, inTray) {
  const pl = S.day.placements[r.id];
  const staff = S.day.staffAssign[r.id] || [];
  const cls = ['card', pl && pl.auto && 'auto', r.cancelled && 'cancelled', r.missing && 'missing', S.selected === r.id && 'sel'].filter(Boolean).join(' ');
  const card = el('div', {
    class: cls, draggable: S.ro ? null : 'true', 'data-id': r.id, 'aria-label': `${r.start} ${r.name} ${r.menu}`
  },
    el('div', { class: 'c-top' },
      r.memberNo ? el('span', { class: 'no' }, r.memberNo) : null,
      r.web ? el('span', { class: 'web' }, 'web') : null,
      pl && pl.auto ? el('span', { class: 'flag', title: 'クリックで確定（自動の仮置き）', onclick: (e) => { e.stopPropagation(); if (!S.ro) confirmPlace(r.id); } }, '仮') : null,
      r.cancelled ? el('span', { class: 'flag red' }, 'キャンセル') : null,
      r.missing ? el('span', { class: 'flag red', title: '前回の取り込みにはあったが、今回の一覧にはありません' }, '一覧から消えた') : null,
      el('span', { class: 'tm' }, r.start)
    ),
    el('div', { class: 'c-name' }, r.name || '（名前なし）'),
    el('div', { class: 'c-menu' }, r.menu),
    el('div', { class: 'c-staff' }, staff.map((n) => {
      const s = staffOf(n);
      return el('span', { class: 'badge', style: `color:${s.color}`, title: `${n}（クリックで外す）`, onclick: (e) => { e.stopPropagation(); setStaff(r.id, staff.filter((x) => x !== n)); } }, s.short || n);
    })),
    (r.source === 'manual' || r.missing) && !S.ro ? el('span', { class: 'del', title: 'この予約を削除', onclick: (e) => { e.stopPropagation(); deleteRes(r); } }, '✕') : null
  );
  // カードをドラッグ → 処置室へ
  card.addEventListener('dragstart', (e) => {
    S.dragKind = 'res'; S.dragId = r.id;
    e.dataTransfer.setData('text/plain', 'res:' + r.id);
    e.dataTransfer.effectAllowed = 'move';
  });
  card.addEventListener('dragend', endDrag);
  // 担当者をカードへドロップ
  card.addEventListener('dragover', (e) => { if (S.dragKind === 'staff') { e.preventDefault(); e.stopPropagation(); card.classList.add('drop-ok'); } });
  card.addEventListener('dragleave', () => card.classList.remove('drop-ok'));
  card.addEventListener('drop', (e) => {
    if (S.dragKind !== 'staff') return;
    e.preventDefault(); e.stopPropagation();
    const name = S.dragId; endDrag();
    if (!staff.includes(name)) setStaff(r.id, [...staff, name]);
  });
  // タップで選択（iPad など、ドラッグしにくいとき用）
  card.addEventListener('mouseenter', (e) => showTip(r, e));
  card.addEventListener('mousemove', moveTip);
  card.addEventListener('mouseleave', hideTip);
  card.addEventListener('dragstart', hideTip);
  card.addEventListener('click', () => { if (S.ro) return; S.selected = S.selected === r.id ? null : r.id; render(); });
  return card;
}

function endDrag() {
  S.dragKind = null; S.dragId = null;
  document.querySelectorAll('.drop-ok').forEach((x) => x.classList.remove('drop-ok'));
}

function makeDropZone(node, room) {
  node.addEventListener('dragover', (e) => { if (S.dragKind === 'res') { e.preventDefault(); node.classList.add('drop-ok'); } });
  node.addEventListener('dragleave', (e) => { if (!node.contains(e.relatedTarget)) node.classList.remove('drop-ok'); });
  node.addEventListener('drop', (e) => {
    if (S.dragKind !== 'res') return;
    e.preventDefault();
    const id = S.dragId; endDrag();
    place(id, room);
  });
}

// ---------- マウスを乗せたときの予約の詳細 ----------
let tipTimer = null, tipEv = null;
function showTip(r, e) {
  if (S.dragKind) return;
  tipEv = e; clearTimeout(tipTimer);
  tipTimer = setTimeout(() => {
    const tip = $('#tip'), pl = S.day.placements[r.id], staff = S.day.staffAssign[r.id] || [];
    const room = pl ? (S.cfg.rooms.find((x) => x.id === pl.room) || {}).name : '';
    const dur = r.end ? toMin(r.end) - toMin(r.start) : 0;
    const rows = [
      ['時間', `${r.start}${r.end ? '〜' + r.end : ''}${dur > 0 ? `（${dur}分）` : ''}`], ['メニュー', r.menu], ['番号', r.memberNo], ['予約番号', r.resNo],
      ['予約経路', r.route || (r.web ? 'web' : '')], ['状態', r.status || (r.cancelled ? 'キャンセル' : '')],
      ['処置室', room ? room + (pl.auto ? '（仮置き）' : '') : '未振り分け'], ['担当', staff.join('、') || 'まだ決まっていません'],
      ['備考', r.note], ['取り込み', r.source === 'manual' ? '手入力' : r.source === 'reserva' ? 'RESERVA' : r.source]
    ].filter(([, v]) => v);
    tip.replaceChildren(...[
      el('div', { class: 'tn' }, r.name || '（名前なし）'),
      r.kanji ? el('div', { class: 'tk' }, r.kanji) : null,
      el('dl', {}, ...rows.flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, v)])),
      r.cancelled ? el('div', { class: 'warnl' }, 'この予約はキャンセルされています') : null,
      r.missing ? el('div', { class: 'warnl' }, '前回の取り込みにはありましたが、最新の一覧にはありません') : null
    ].filter(Boolean));
    tip.classList.add('on'); moveTip(tipEv);
  }, 250);
}
function moveTip(e) {
  tipEv = e; const tip = $('#tip'); if (!tip.classList.contains('on') || !e) return;
  const w = tip.offsetWidth, h = tip.offsetHeight, pad = 14;
  let x = e.clientX + pad, y = e.clientY + pad;
  if (x + w > innerWidth - 8) x = e.clientX - w - pad;
  if (y + h > innerHeight - 8) y = e.clientY - h - pad;
  tip.style.left = Math.max(8, x) + 'px'; tip.style.top = Math.max(8, y) + 'px';
}
function hideTip() { clearTimeout(tipTimer); $('#tip').classList.remove('on'); }

// ---------- ログイン中の人・アカウント ----------
function whoUI() {
  const w = $('#who'); w.replaceChildren();
  if (!S.me) return;
  w.append(S.me.name + ' さん', el('span', { class: 'role ' + S.me.role }, S.me.roleLabel));
  document.body.classList.toggle('ro', S.ro);
  document.body.classList.toggle('admin', S.me.role === 'admin');
}
$('#logoutBtn').onclick = async () => { await api('auth/logout', { method: 'POST' }).catch(() => {}); setToken(''); location.href = 'login.html'; };
$('#pwBtn').onclick = () => { $('#pwForm').reset(); $('#pwErr').textContent = ''; $('#pwDialog').showModal(); };
$('#pwForm').addEventListener('submit', async (e) => {
  if (e.submitter && e.submitter.value !== 'ok') return;
  e.preventDefault();
  const f = $('#pwForm');
  if (f.next.value !== f.next2.value) { $('#pwErr').textContent = '確認用のパスワードが一致しません'; return; }
  try { const r = await api('password', { method: 'POST', body: { current: f.current.value, next: f.next.value } }); if (r && r.token) setToken(r.token); $('#pwDialog').close(); toast('パスワードを変更しました'); }
  catch (err) { $('#pwErr').textContent = err.message; }
});
async function loadUsers() {
  const list = await api('users');
  const tb = $('#usersBody'); tb.replaceChildren();
  for (const u of list) {
    const sel = el('select', {}, ...[['viewer', '閲覧のみ'], ['editor', '編集'], ['admin', '管理者']].map(([v, l]) => el('option', { value: v, selected: u.role === v }, l)));
    sel.onchange = async () => { try { await api('users/' + u.id, { method: 'PUT', body: { role: sel.value } }); toast('権限を変更しました'); } catch (err) { toast(err.message, 4000); loadUsers(); } };
    const reset = el('button', { type: 'button', onclick: async () => {
      const pw = prompt(`${u.name} さんの新しいパスワード（8文字以上）`); if (!pw) return;
      try { await api(`users/${u.id}/password`, { method: 'POST', body: { password: pw } }); toast('パスワードを再設定しました'); } catch (err) { toast(err.message, 4000); }
    } }, 'パスワード再設定');
    const del = u.id === S.me.id ? el('span', {}, '（自分）') : el('button', { type: 'button', onclick: async () => {
      if (!confirm(`${u.name} さんのアカウントを削除しますか？`)) return;
      try { await api('users/' + u.id, { method: 'DELETE' }); loadUsers(); } catch (err) { toast(err.message, 4000); }
    } }, '削除');
    tb.append(el('tr', {}, el('td', {}, u.name), el('td', {}, u.loginId), el('td', {}, u.id === S.me.id ? u.roleLabel : sel), el('td', {}, reset, ' ', del)));
  }
}
$('#usersBtn').onclick = async () => { $('#uErr').textContent = ''; await loadUsers(); $('#usersDialog').showModal(); };
$('#uAdd').onclick = async () => {
  $('#uErr').textContent = '';
  try {
    await api('users', { method: 'POST', body: { name: $('#uName').value, loginId: $('#uId').value, role: $('#uRole').value, password: $('#uPw').value } });
    ['#uName', '#uId', '#uPw'].forEach((x) => ($(x).value = '')); await loadUsers(); toast('アカウントを追加しました');
  } catch (err) { $('#uErr').textContent = err.message; }
};

function render() {
  hideTip();
  const { cfg, day } = S;
  const slotPx = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--slot')) || 60;
  const slot = cfg.slotMinutes || 30;
  const roomIds = new Set(cfg.rooms.map((x) => x.id));
  const tray = [];
  const cells = {}; // `${session}|${room}` → items

  for (const r of day.reservations) {
    const pl = day.placements[r.id];
    if (!pl || !roomIds.has(pl.room)) { tray.push(r); continue; }
    const s = toMin(r.start);
    const dur = r.end ? Math.max(toMin(r.end) - s, 0) : (cfg.defaultDuration || slot);
    const si = sessionOf(s);
    (cells[si + '|' + pl.room] ||= []).push({ r, s, e: s + Math.max(dur, slot) });
  }

  // 未振り分け
  const tb = $('#trayBody'); tb.replaceChildren();
  $('#trayCount').textContent = tray.length;
  if (!tray.length) tb.append(el('div', { class: 'tray-empty' }, 'すべて振り分け済みです'));
  tray.forEach((r) => tb.append(cardEl(r, true)));

  // ボード本体
  const sessions = el('div', { class: 'sessions' });
  cfg.sessions.forEach((ses, si) => {
    const a = toMin(ses.start), b = toMin(ses.end);
    const H = ((b - a) / slot) * slotPx;
    const head = el('div', { class: 'srow head' }, el('div', { class: 'tcol' }, ses.label));
    const body = el('div', { class: 'srow body', style: `height:${H}px` });
    const times = (right) => {
      const t = el('div', { class: 'tcol times' + (right ? ' right' : ''), style: `height:${H}px` });
      for (let m = a; m < b; m += slot) t.append(el('div', { class: 'tl', style: `top:${((m - a) / slot) * slotPx}px` }, toHM(m) + '-'));
      return t;
    };
    body.append(times(false));
    cfg.rooms.forEach((room) => {
      const h = el('div', { class: 'hcell' + (S.selected ? ' tap-ok' : '') }, el('b', {}, room.name), room.sub);
      h.addEventListener('click', () => { if (S.selected) { const id = S.selected; S.selected = null; place(id, room.id); } });
      head.append(h);
      const col = el('div', { class: 'col', 'data-room': room.id });
      makeDropZone(col, room.id);
      for (const it of layoutLanes(cells[si + '|' + room.id] || [])) {
        const c = cardEl(it.r);
        const top = Math.max(0, ((it.s - a) / slot) * slotPx);
        const height = Math.max(((it.e - it.s) / slot) * slotPx - 2, slotPx - 2);
        const w = 100 / it.lanes;
        c.style.cssText = `top:${top + 1}px;height:${Math.min(height, H - top - 1)}px;left:calc(${w * it.lane}% + 2px);width:calc(${w}% - 4px);right:auto;`;
        col.append(c);
      }
      body.append(col);
    });
    head.append(el('div', { class: 'tcol' }));
    body.append(times(true));
    sessions.append(el('div', { class: 'session' }, head, body));
  });

  // 担当者パネル（ドラッグしても名前は消えない）
  const panel = el('div', { class: 'staffpanel' }, el('h4', {}, '担当者'));
  const counts = {};
  Object.values(day.staffAssign).flat().forEach((n) => (counts[n] = (counts[n] || 0) + 1));
  (cfg.staff || []).forEach((s) => {
    const chip = el('span', { class: 'chip' + (S.selected ? ' tap-ok' : ''), draggable: S.ro ? null : 'true', style: `color:${s.color}`, title: S.ro ? s.name : '予約カードへドラッグして担当を設定' },
      s.name, counts[s.name] ? el('span', { class: 'cnt' }, counts[s.name]) : null);
    chip.addEventListener('dragstart', (e) => { S.dragKind = 'staff'; S.dragId = s.name; e.dataTransfer.setData('text/plain', 'staff:' + s.name); e.dataTransfer.effectAllowed = 'copy'; });
    chip.addEventListener('dragend', endDrag);
    chip.addEventListener('click', () => {
      if (!S.selected) return;
      const cur = day.staffAssign[S.selected] || [];
      setStaff(S.selected, cur.includes(s.name) ? cur.filter((x) => x !== s.name) : [...cur, s.name]);
    });
    const note = el('input', { class: 'staff-note', value: day.staffNotes[s.name] || '', placeholder: '', title: 'その日のメモ（休み・早番など）', readonly: S.ro });
    note.addEventListener('change', () => api(`day/${S.date}/staffnote`, { method: 'POST', body: { name: s.name, note: note.value.trim() } }).then((d) => { S.day = d; }));
    panel.append(el('div', { class: 'staff-row' }, chip, note));
  });
  const memo = el('textarea', { class: 'day-memo', placeholder: S.ro ? '' : '連絡メモ（例：業者アポ 13:00〜）', readonly: S.ro });
  memo.value = day.memo || '';
  memo.addEventListener('change', () => api(`day/${S.date}/memo`, { method: 'POST', body: { memo: memo.value } }).then((d) => { S.day = d; }));
  panel.append(el('div', { class: 'memo-label' }, 'メモ'), memo);

  $('#board').replaceChildren(sessions, panel);
  const active = day.reservations.filter((r) => !r.cancelled && !r.missing);
  const unplaced = tray.filter((r) => !r.cancelled && !r.missing).length;
  $('#printWarn').textContent = unplaced ? `※未振り分けの予約が ${unplaced}件 あります` : '';
  $('#footDate').textContent = `${fmtDate(S.date, true)}　予約 ${active.length}件`;
  $('#dateLabel').textContent = fmtDate(S.date);
  $('#dateInput').value = S.date;
}

// ---------- 操作 ----------
async function place(id, room) {
  if (S.ro) return toast('閲覧のみの権限です。変更はできません');
  S.day = await api(`day/${S.date}/place`, { method: 'POST', body: { id, room } });
  render();
}
async function confirmPlace(id) {
  if (S.ro) return toast('閲覧のみの権限です。変更はできません');
  S.day = await api(`day/${S.date}/confirm`, { method: 'POST', body: { id } });
  render();
}
async function setStaff(id, staff) {
  if (S.ro) return toast('閲覧のみの権限です。変更はできません');
  S.day = await api(`day/${S.date}/staff`, { method: 'POST', body: { id, staff } });
  render();
}
async function deleteRes(r) {
  if (S.ro) return toast('閲覧のみの権限です。変更はできません');
  if (!confirm(`「${r.start} ${r.name} ${r.menu}」を削除しますか？`)) return;
  S.day = await api(`day/${S.date}/manual`, { method: 'DELETE', body: { id: r.id } });
  render();
}
async function setDate(date) {
  S.date = date; S.selected = null; S.day = null;
  await loadDay();
}

// 未振り分け欄へ戻す
const trayEl = $('#tray');
trayEl.addEventListener('dragover', (e) => { if (S.dragKind === 'res') { e.preventDefault(); trayEl.classList.add('drop-ok'); } });
trayEl.addEventListener('dragleave', (e) => { if (!trayEl.contains(e.relatedTarget)) trayEl.classList.remove('drop-ok'); });
trayEl.addEventListener('drop', (e) => { if (S.dragKind !== 'res') return; e.preventDefault(); const id = S.dragId; endDrag(); place(id, null); });
$('.tray-head').addEventListener('click', () => { if (S.selected) { const id = S.selected; S.selected = null; place(id, null); } });

$('#prevDay').onclick = () => setDate(shiftDate(S.date, -1));
$('#nextDay').onclick = () => setDate(shiftDate(S.date, 1));
$('#todayBtn').onclick = async () => setDate((await api('today')).date);
$('#dateInput').onchange = (e) => e.target.value && setDate(e.target.value);

$('#refreshBtn').onclick = async () => {
  S.day.fetching = true; renderStatus();
  try { S.day = await api(`day/${S.date}/refresh`, { method: 'POST' }); }
  catch (e) { toast(e.message, 5000); S.day.fetching = false; }
  render(); renderStatus();
};

// ---------- CSV 取り込み ----------
function parseCSV(text) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}
$('#csvInput').onchange = async (e) => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  const buf = await file.arrayBuffer();
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { text = new TextDecoder('shift_jis').decode(buf); }
  const table = parseCSV(text.replace(/^﻿/, ''));
  if (table.length < 2) return toast('CSV に予約の行が見つかりませんでした');
  const headers = table[0].map((h) => h.trim());
  const rows = table.slice(1).map((r) => Object.fromEntries(headers.map((h, i) => [h, r[i] || ''])));
  const out = await api(`day/${S.date}/import`, { method: 'POST', body: { rows } });
  S.day = out.day; render(); renderStatus();
  const found = Object.entries(out.columns).map(([k, v]) => `${k}=${v}`).join(' / ');
  alert(`${fmtDate(S.date)} の予約を ${out.count}件 取り込みました（別の日などで対象外：${out.skipped}行）\n\n読み取った列：${found || 'なし'}`);
};

// ---------- 手入力 ----------
$('#addBtn').onclick = () => {
  const f = $('#addForm');
  f.reset();
  f.room.replaceChildren(el('option', { value: '' }, '（未振り分け）'), ...S.cfg.rooms.map((r) => el('option', { value: r.id }, r.name)));
  $('#addDialog').showModal();
};
$('#addDialog').addEventListener('close', async () => {
  if ($('#addDialog').returnValue !== 'ok') return;
  const f = $('#addForm');
  const body = { start: f.start.value, end: f.end.value, name: f.name.value.trim(), memberNo: f.memberNo.value.trim(), menu: f.menu.value.trim(), room: f.room.value, web: f.web.checked, note: f.note.value.trim() };
  if (!body.start) return;
  S.day = await api(`day/${S.date}/manual`, { method: 'POST', body });
  render();
});

// ---------- 設定 ----------
$('#settingsBtn').onclick = () => {
  const c = S.cfg, f = $('#settingsForm');
  f.staff.value = (c.staff || []).map((s) => [s.name, s.short || '', s.color || ''].join(',')).join('\n');
  f.refreshTimes.value = (c.refreshTimes || []).join(', ');
  f.sessions.value = c.sessions.map((s) => [s.label, s.start, s.end].join(',')).join('\n');
  f.rooms.value = c.rooms.map((r) => [r.id, r.name, r.sub || ''].join(',')).join('\n');
  f.rules.value = (c.rules || []).map((r) => `${r.room}: ${r.keywords.join(',')}`).join('\n');
  f.autoAssign.checked = !!c.autoAssign;
  f.listUrl.value = c.reserva.listUrl || '';
  $('#settingsDialog').showModal();
};
const PALETTE = ['#7b4fa0', '#1f6fb2', '#c0392b', '#1e8449', '#b9770e', '#2e4053', '#a93226', '#117a65', '#6c3483', '#2874a6', '#935116', '#566573'];
$('#settingsDialog').addEventListener('close', async () => {
  if ($('#settingsDialog').returnValue !== 'ok') return;
  const f = $('#settingsForm');
  const lines = (t) => t.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  const splitC = (l) => l.split(/[,、，]/).map((x) => x.trim());
  const staff = lines(f.staff.value).map((l, i) => { const [name, short, color] = splitC(l); return { name, short: short || name.slice(0, 2), color: color || PALETTE[i % PALETTE.length] }; });
  const rooms = lines(f.rooms.value).map((l) => { const [id, name, ...sub] = splitC(l); return { id, name: name || id, sub: sub.join(',') }; });
  const sessions = lines(f.sessions.value).map((l) => { const [label, start, end] = splitC(l); return { label, start, end }; }).filter((s) => /^\d{1,2}:\d{2}$/.test(s.start) && /^\d{1,2}:\d{2}$/.test(s.end));
  const rules = lines(f.rules.value).map((l) => { const [room, kw = ''] = l.split(/[:：]/); return { room: room.trim(), keywords: splitC(kw).filter(Boolean) }; }).filter((r) => r.room && r.keywords.length);
  const refreshTimes = splitC(f.refreshTimes.value).filter((t) => /^\d{1,2}:\d{2}$/.test(t)).map((t) => t.padStart(5, '0'));
  if (!rooms.length || !sessions.length) return toast('処置室と時間帯は1つ以上必要です');
  S.cfg = await api('config', { method: 'PUT', body: { staff, rooms, sessions, rules, refreshTimes, autoAssign: f.autoAssign.checked, reserva: { ...S.cfg.reserva, listUrl: f.listUrl.value.trim() } } });
  render(); renderStatus();
  toast('設定を保存しました');
});

// ---------- 印刷（A4横に1枚で収める） ----------
function fitForPrint() {
  const sheet = $('#sheet');
  sheet.style.zoom = '';
  const pxPerMm = 96 / 25.4;
  const pageW = (297 - 12) * pxPerMm, pageH = (210 - 12) * pxPerMm;
  const z = Math.min(pageW / sheet.scrollWidth, pageH / sheet.scrollHeight, 1) * 0.98;
  document.documentElement.style.setProperty('--print-zoom', z.toFixed(3));
}
window.addEventListener('beforeprint', fitForPrint);
$('#printBtn').onclick = () => {
  const n = S.day.reservations.filter((r) => !S.day.placements[r.id] && !r.cancelled && !r.missing).length;
  if (n && !confirm(`未振り分けの予約が ${n}件 あります。このまま印刷しますか？`)) return;
  S.selected = null; render();
  fitForPrint();
  window.print();
};

// ---------- 開始 ----------
(async () => {
  S.me = await api('me'); S.ro = S.me.role === 'viewer'; whoUI();
  S.cfg = await api('config');
  const q = new URLSearchParams(location.search).get('date');
  await setDate(q || (await api('today')).date);
})().catch((e) => { if (!/ログイン|接続先/.test(e.message)) toast('読み込めませんでした：' + e.message, 6000); });
