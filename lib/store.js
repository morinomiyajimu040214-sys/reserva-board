'use strict';
// 設定（config.json）と日ごとの振り分けデータ（data/days/YYYY-MM-DD.json）の読み書き
const fs = require('fs');
const path = require('path');
const { suggestRoom } = require('./mapping');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const DAYS_DIR = path.join(DATA_DIR, 'days');
const CONFIG_PATH = path.join(ROOT, 'config.json');
const EXAMPLE_PATH = path.join(ROOT, 'config.example.json');

fs.mkdirSync(DAYS_DIR, { recursive: true });

function writeJson(file, obj) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) fs.copyFileSync(EXAMPLE_PATH, CONFIG_PATH);
  const example = JSON.parse(fs.readFileSync(EXAMPLE_PATH, 'utf8'));
  const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  return { ...example, ...cfg, reserva: { ...example.reserva, ...(cfg.reserva || {}) } };
}

function saveConfig(cfg) {
  writeJson(CONFIG_PATH, cfg);
}

function dayPath(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('日付の形式が正しくありません');
  return path.join(DAYS_DIR, date + '.json');
}

function emptyDay(date) {
  return {
    date,
    version: 0,
    reservations: [],
    placements: {},   // 予約ID → { room, auto }
    staffAssign: {},  // 予約ID → [担当者名]
    staffNotes: {},   // 担当者名 → その日のメモ（休み・早番など）
    memo: '',
    lastFetch: null   // { at, ok, source, count, message }
  };
}

function loadDay(date) {
  const p = dayPath(date);
  if (!fs.existsSync(p)) return emptyDay(date);
  return { ...emptyDay(date), ...JSON.parse(fs.readFileSync(p, 'utf8')) };
}

function saveDay(day) {
  day.version = (day.version || 0) + 1;
  day.updatedAt = new Date().toISOString();
  writeJson(dayPath(day.date), day);
  return day;
}

// 変更を1回分まとめて行う（読み込み → 変更 → 保存）
function updateDay(date, fn) {
  const day = loadDay(date);
  fn(day);
  return saveDay(day);
}

/**
 * 取り込んだ予約を、その日のデータに合わせる。
 * - 振り分け済みの処置室・担当者はそのまま残す
 * - 新しい予約は、メニュー名から処置室を推測して仮置きする（設定で切替）
 * - 前回あったのに今回なくなった予約は「一覧から消えた」印を付ける（消さない）
 */
function mergeReservations(day, incoming, source, cfg) {
  const byId = new Map(day.reservations.map((r) => [r.id, r]));
  const seen = new Set();
  let added = 0;
  for (const r of incoming) {
    seen.add(r.id);
    const old = byId.get(r.id);
    if (old) {
      Object.assign(old, r, { source, missing: false });
    } else {
      const nr = { ...r, source, missing: false };
      day.reservations.push(nr);
      byId.set(nr.id, nr);
      added++;
      if (cfg.autoAssign && !day.placements[nr.id]) {
        const room = suggestRoom(nr.menu, cfg.rules);
        if (room && cfg.rooms.some((x) => x.id === room)) day.placements[nr.id] = { room, auto: true };
      }
    }
  }
  let missing = 0;
  for (const r of day.reservations) {
    if (r.source !== 'manual' && !seen.has(r.id)) { r.missing = true; missing++; }
  }
  day.reservations.sort((a, b) => a.start.localeCompare(b.start));
  return { added, missing, total: incoming.length };
}

module.exports = { loadConfig, saveConfig, loadDay, saveDay, updateDay, mergeReservations, DATA_DIR };
