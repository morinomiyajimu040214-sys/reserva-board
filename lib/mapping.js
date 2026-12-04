'use strict';
// 予約一覧の「表」（見出し → 値 の行の集まり）を、ボードで使う予約データに変換する。
// RESERVA の画面・CSV のどちらから取り込んだ行にも使う。

const DEFAULT_COLUMNS = {
  id: ['予約番号', '予約ID', '予約No', '予約NO', '受付番号'],
  end: ['終了時間', '終了日時', '終了'],
  datetime: ['予約日時', '利用日時', '来店日時', '日時', '予約日', '利用日'],
  start: ['開始時間', '開始日時', '予約時間', '開始', '時間'],
  kana: ['フリガナ', 'ふりがな', 'カナ', 'セイメイ'],
  name: ['氏名', 'お名前', '名前', '顧客名', 'お客様名', '予約者', '会員名'],
  menu: ['メニュー', 'コース', '予約内容', 'サービス', 'プラン'],
  status: ['ステータス', '予約状況', '状態'],
  memberNo: ['診察券番号', 'カルテ番号', '患者番号', '会員番号', '顧客番号', '会員ID'],
  route: ['予約経路', '受付経路', '受付方法', '予約元', '経路'],
  note: ['備考', 'メモ', '要望', 'コメント']
};

function clean(v) {
  return String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
}

// 見出しの並びから、各項目がどの列かを決める（完全一致 → 部分一致の順）
function resolveColumns(headers, override) {
  const cols = {};
  const used = new Set();
  const keys = Object.keys(DEFAULT_COLUMNS);
  const cand = (k) => (override && override[k] && override[k].length ? [].concat(override[k]) : DEFAULT_COLUMNS[k]);
  for (const pass of ['exact', 'partial']) {
    for (const k of keys) {
      if (cols[k]) continue;
      for (const c of cand(k)) {
        const h = headers.find((x) => !used.has(x) && (pass === 'exact' ? x === c : x.includes(c)));
        if (h) { cols[k] = h; used.add(h); break; }
      }
    }
  }
  return cols;
}

function hash(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(16);
}

function parseDate(text) {
  let m = text.match(/(\d{4})\s*[\/\-年.]\s*(\d{1,2})\s*[\/\-月.]\s*(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = text.match(/(?:^|[^\d])(\d{1,2})\s*[\/月]\s*(\d{1,2})日?/);
  if (m) return `????-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  return null;
}

function parseTimes(text) {
  const out = [];
  const re = /(\d{1,2})\s*[:：時]\s*(\d{2})/g;
  let m;
  while ((m = re.exec(text))) {
    const h = +m[1], mi = +m[2];
    if (h < 24 && mi < 60) out.push(`${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}`);
  }
  return out;
}

function sameDay(parsed, target) {
  if (!parsed) return true;
  if (parsed.startsWith('????')) return parsed.slice(5) === target.slice(5);
  return parsed === target;
}

/**
 * rows: [{見出し: 値, ...}]
 * 戻り値: { reservations: [...], columns: {...}, skipped: n }
 */
function normalizeRows(rows, targetDate, opts = {}) {
  if (!rows || !rows.length) return { reservations: [], columns: {}, skipped: 0 };
  const headers = Array.from(new Set(rows.flatMap((r) => Object.keys(r)))).map(clean);
  const cols = resolveColumns(headers, opts.columns);
  const get = (row, k) => (cols[k] ? clean(row[cols[k]]) : '');
  const nameField = opts.nameField || 'auto';
  const out = [];
  let skipped = 0;

  for (const row of rows) {
    const dt = get(row, 'datetime');
    const st = get(row, 'start');
    const en = get(row, 'end');
    const times = parseTimes([dt, st].filter(Boolean).join(' '));
    const endTimes = parseTimes(en);
    const date = parseDate(dt) || parseDate(st);
    if (!sameDay(date, targetDate)) { skipped++; continue; }
    const start = times[0];
    if (!start) { skipped++; continue; }
    const end = endTimes[0] || times[1] || '';

    const kana = get(row, 'kana');
    const kanji = get(row, 'name');
    let name = nameField === 'kana' ? kana : nameField === 'name' ? kanji : (kana || kanji);
    name = name.replace(/\s*様$/, '');
    const menu = get(row, 'menu');
    const status = get(row, 'status');
    const route = get(row, 'route');
    const memberNo = get(row, 'memberNo');
    const idRaw = get(row, 'id');
    const id = idRaw ? 'R' + idRaw.replace(/[^\w-]/g, '') : 'H' + hash([targetDate, start, name, menu].join('|'));

    out.push({
      id,
      start,
      end,
      name,
      menu,
      memberNo,
      note: get(row, 'note'),
      kanji: kana && kanji ? kanji.replace(/\s*様$/, '') : '',
      route,
      status,
      resNo: idRaw,
      web: /web|ネット|オンライン|インターネット|ＷＥＢ/i.test(route),
      cancelled: /キャンセル|取消|取り消し/.test(status)
    });
  }
  return { reservations: out, columns: cols, skipped };
}

// メニュー名から処置室を推測する（最初に当てはまったルール）
function suggestRoom(menu, rules) {
  const text = String(menu || '');
  for (const r of rules || []) {
    for (const kw of r.keywords || []) {
      if (!kw) continue;
      // 英字の短いキーワード（CP, EP, HA など）は単語として一致したときだけ
      if (/^[A-Za-z]{1,4}$/.test(kw)) {
        if (new RegExp(`(^|[^A-Za-z])${kw}([^A-Za-z]|$)`, 'i').test(text)) return r.room;
      } else if (text.includes(kw)) {
        return r.room;
      }
    }
  }
  return null;
}

module.exports = { normalizeRows, resolveColumns, suggestRoom, parseTimes, parseDate, DEFAULT_COLUMNS };
