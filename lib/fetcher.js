'use strict';
// RESERVA の管理画面を自動で開き、予約一覧の表を読み取る。
// ログイン状態は data/browser-profile に保存されるので、一度ログインすれば次回からはそのまま使える。
const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./store');

const PROFILE_DIR = path.join(DATA_DIR, 'browser-profile');
const DEBUG_DIR = path.join(DATA_DIR, 'debug');

function fillUrl(url, date) {
  const [y, m, d] = date.split('-');
  return url
    .replace(/\{date\}/g, date)
    .replace(/\{ymd\}/g, `${y}${m}${d}`)
    .replace(/\{slash\}/g, `${y}/${m}/${d}`)
    .replace(/\{y\}/g, y).replace(/\{m\}/g, m).replace(/\{d\}/g, d);
}

async function openContext(headless) {
  const { chromium } = require('playwright');
  fs.mkdirSync(PROFILE_DIR, { recursive: true });
  return chromium.launchPersistentContext(PROFILE_DIR, { headless, locale: 'ja-JP', viewport: { width: 1400, height: 1000 } });
}

async function needsLogin(page) {
  return (await page.locator('input[type="password"]:visible').count()) > 0;
}

async function tryLogin(page, cfg) {
  const id = process.env.RESERVA_LOGIN_ID;
  const pw = process.env.RESERVA_PASSWORD;
  if (!id || !pw) throw new Error('ログインが必要です（.env にログイン情報がないため、「npm run login」で一度手動ログインしてください）');
  const sel = cfg.reserva.loginSelectors || {};
  const pwBox = page.locator(sel.password || 'input[type="password"]:visible').first();
  const idBox = sel.id
    ? page.locator(sel.id).first()
    : page.locator('input[type="email"]:visible, input[type="text"]:visible, input:not([type]):visible').first();
  await idBox.fill(id);
  await pwBox.fill(pw);
  if (sel.submit) await page.locator(sel.submit).first().click();
  else {
    const btn = page.locator('button[type="submit"]:visible, input[type="submit"]:visible').first();
    if (await btn.count()) await btn.click(); else await pwBox.press('Enter');
  }
  await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
  if (await needsLogin(page)) throw new Error('自動ログインに失敗しました（ID・パスワード、または二段階認証を確認してください）');
}

// ページ内のいちばん「予約一覧らしい」表を、見出し → 値 の行として取り出す
async function extractTables(page) {
  const frames = page.frames();
  const all = [];
  for (const f of frames) {
    const tables = await f.evaluate(() => {
      const txt = (el) => (el ? el.innerText.replace(/\s+/g, ' ').trim() : '');
      return Array.from(document.querySelectorAll('table')).map((t) => {
        let headRow = t.querySelector('thead tr') || t.querySelector('tr');
        if (!headRow) return null;
        const headers = Array.from(headRow.querySelectorAll('th,td')).map(txt);
        const bodyRows = Array.from(t.querySelectorAll('tr')).filter((r) => r !== headRow);
        const rows = bodyRows.map((r) => {
          const cells = Array.from(r.querySelectorAll('th,td')).map(txt);
          const o = {};
          headers.forEach((h, i) => { if (h) o[h] = cells[i] || ''; });
          return o;
        }).filter((o) => Object.values(o).some((v) => v));
        return { headers, rows };
      }).filter(Boolean);
    }).catch(() => []);
    all.push(...tables);
  }
  return all;
}

function scoreTable(t) {
  const keys = ['予約', '日時', '時間', '名', 'メニュー', 'コース', 'ステータス', '番号'];
  return keys.filter((k) => t.headers.some((h) => h.includes(k))).length * 1000 + t.rows.length;
}

async function fetchRows(cfg, date, { headless } = {}) {
  const ctx = await openContext(headless ?? cfg.reserva.headless !== false);
  const page = ctx.pages()[0] || (await ctx.newPage());
  try {
    const listUrl = fillUrl(cfg.reserva.listUrl, date);
    await page.goto(listUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
    if (await needsLogin(page)) {
      if (cfg.reserva.loginUrl) await page.goto(cfg.reserva.loginUrl, { waitUntil: 'domcontentloaded' });
      await tryLogin(page, cfg);
      await page.goto(listUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
    }
    if (cfg.reserva.waitSelector) await page.waitForSelector(cfg.reserva.waitSelector, { timeout: 15000 }).catch(() => {});
    const tables = await extractTables(page);
    // うまく読めなかったときの調整用に、最後に見た画面を保存しておく（院内PCの中だけ）
    fs.mkdirSync(DEBUG_DIR, { recursive: true });
    fs.writeFileSync(path.join(DEBUG_DIR, 'last-page.html'), await page.content(), 'utf8');
    await page.screenshot({ path: path.join(DEBUG_DIR, 'last-page.png'), fullPage: true }).catch(() => {});
    if (!tables.length) throw new Error('予約一覧の表が見つかりませんでした（設定の「予約一覧のURL」を確認してください）');
    tables.sort((a, b) => scoreTable(b) - scoreTable(a));
    return tables[0].rows;
  } finally {
    await ctx.close();
  }
}

module.exports = { fetchRows, openContext, fillUrl, PROFILE_DIR };
