'use strict';
// 取り込みの動作確認用：今日（または指定日）の予約一覧を読み取って表示するだけ（保存はしない）
// 使い方: npm run fetch -- 2026-12-04
const fs = require('fs'); const path = require('path');
const envPath = path.join(__dirname, '..', '.env');
if (fs.existsSync(envPath)) for (const l of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) { const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/); if (m) process.env[m[1]] = m[2].trim(); }
const store = require('../lib/store');
const { fetchRows } = require('../lib/fetcher');
const { normalizeRows } = require('../lib/mapping');
(async () => {
  const cfg = store.loadConfig();
  const d = new Date();
  const date = process.argv[2] || `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const rows = await fetchRows(cfg, date);
  const r = normalizeRows(rows, date, { columns: cfg.reserva.columns, nameField: cfg.nameField });
  console.log('読み取った行数:', rows.length);
  console.log('見出しの対応:', r.columns);
  console.log(`${date} の予約: ${r.reservations.length}件（対象外 ${r.skipped}行）`);
  for (const x of r.reservations) console.log(x.start, x.end, x.menu, x.cancelled ? '(キャンセル)' : '');
})().catch((e) => { console.error('失敗:', e.message); process.exit(1); });
