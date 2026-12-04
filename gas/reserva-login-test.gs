/**
 * RESERVA ログイン試験（GAS 版）
 *
 * 目的：Google Apps Script から RESERVA の管理画面にログインし、
 *       予約カレンダーの画面を読めるかどうかだけを確かめる。
 *
 * ・予約の中身（患者さんのお名前など）はログに出しません。
 *   出すのは「ログインできたか」「画面の作り（表の数・見出し・行数）」だけです。
 * ・RESERVA の ID とパスワードは、このコードには書かず、
 *   「プロジェクトの設定」→「スクリプト プロパティ」に入れてください。
 *     RESERVA_ID        … ログインID（メールアドレスなど）
 *     RESERVA_PASSWORD  … パスワード
 *     TARGET_URL        … （省略可）読みたい画面のURL。{slash} は 2026/12/04 の形の日付に置き換わります
 *     LOGIN_URL         … （省略可）ログイン画面のURL。分かっている場合だけ
 * ・試験が終わったら、スクリプト プロパティのパスワードは削除してください。
 *
 * 使い方：関数「testReservaLogin」を選んで「実行」→ 下の「実行ログ」を見る。
 */

var DEFAULT_TARGET = 'https://reserva.be/rsv/reservations/calendar?cmd=calendar&time1={slash}';

function testReservaLogin() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('RESERVA_ID');
  var pw = props.getProperty('RESERVA_PASSWORD');
  var today = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy/MM/dd');
  var target = (props.getProperty('TARGET_URL') || DEFAULT_TARGET).replace(/\{slash\}/g, today);
  var report = [];
  var say = function (s) { report.push(s); console.log(s); };

  if (!id || !pw) {
    say('× スクリプト プロパティに RESERVA_ID と RESERVA_PASSWORD を入れてから、もう一度実行してください。');
    return;
  }
  var jar = {};

  // 1) ログインしていない状態で目的の画面を開き、どこへ案内されるかを見る
  say('【1】目的の画面を開きます：' + hideQuery(target));
  var r = fetchFollow(target, { method: 'get' }, jar, say);
  var loginUrl = props.getProperty('LOGIN_URL') || r.url;
  var html = r.body;

  if (!findLoginForm(html)) {
    if (props.getProperty('LOGIN_URL')) {
      r = fetchFollow(loginUrl, { method: 'get' }, jar, say);
      html = r.body;
    }
  }
  if (/g-recaptcha|recaptcha|hcaptcha|turnstile/i.test(html)) {
    say('！ ログイン画面に「ロボットでないことの確認」（reCAPTCHA など）があるようです。GAS からの自動ログインは難しい可能性が高いです。');
  }
  var form = findLoginForm(html);
  if (!form) {
    say('× ログイン画面の入力欄（パスワード欄）が見つかりませんでした。');
    say('  画面の中で動く仕組み（JavaScript）でログイン画面が作られている可能性があります。この場合、GAS では自動ログインできません。');
    say('  参考：ページのタイトル＝' + pageTitle(html) + ' ／ script タグの数＝' + count(html, /<script\b/gi));
    say('  わかっていればスクリプト プロパティ LOGIN_URL にログイン画面のURLを入れて、もう一度試してください。');
    return summary(report, false);
  }
  say('【2】ログイン画面を見つけました（送り先：' + hideQuery(form.action || loginUrl) + '、入力欄：' + form.idName + ' / ' + form.pwName + '、隠し項目：' + Object.keys(form.hidden).length + '個）');

  // 2) ID・パスワードを送る
  var payload = {};
  Object.keys(form.hidden).forEach(function (k) { payload[k] = form.hidden[k]; });
  payload[form.idName] = id;
  payload[form.pwName] = pw;
  var action = resolveUrl(form.action || loginUrl, r.url);
  var lr = fetchFollow(action, {
    method: form.method === 'get' ? 'get' : 'post',
    contentType: 'application/x-www-form-urlencoded',
    payload: encodeForm(payload)
  }, jar, say);
  if (findLoginForm(lr.body)) {
    say('× ログインできませんでした（送った後もログイン画面のままです）。');
    say('  ID・パスワードの入力まちがい、または追加の確認（認証コードなど）が必要な可能性があります。');
    if (/認証コード|ワンタイム|確認コード|二段階|2段階/.test(lr.body)) say('  ！ 画面に「認証コード」などの言葉があります。二段階認証のため、GAS からの自動ログインは難しいです。');
    return summary(report, false);
  }
  if (/認証コード|ワンタイム|確認コード|二段階|2段階/.test(lr.body)) {
    say('！ ログイン後の画面に「認証コード」などの言葉があります。二段階認証が必要な可能性があります。');
  }
  say('【3】ID・パスワードを送りました（応答：' + lr.code + '）');

  // 3) もう一度、目的の画面を開く
  var tr = fetchFollow(target, { method: 'get' }, jar, say);
  if (findLoginForm(tr.body)) {
    say('× ログインした状態を保てませんでした（目的の画面を開くと、ログイン画面に戻されます）。');
    return summary(report, false);
  }
  var info = describePage(tr.body);
  say('【4】目的の画面を開けました（応答：' + tr.code + '、タイトル：' + info.title + '）');
  say('  表（table）の数：' + info.tables.length);
  info.tables.forEach(function (t, i) {
    say('   表' + (i + 1) + '：行の数＝' + t.rows + '、見出し＝' + (t.headers.length ? t.headers.join(' | ') : '（見出しなし）'));
  });
  say('  時刻らしい文字（例 10:00）の数：' + info.timeCount + ' ／ script タグの数：' + info.scripts + ' ／ 文字の量：' + info.textLength + '文字');
  if (!info.tables.length && info.timeCount < 3) {
    say('！ 予約らしい表や時刻がほとんど見つかりません。予約は画面を開いた後に JavaScript で読み込まれている可能性があります。');
    say('  その場合、画面の裏で使われている「データの取り口（URL）」を探せば読める可能性があります（追加の調査が必要です）。');
    return summary(report, 'partial');
  }
  return summary(report, true);
}

// ---------- ここから下は道具 ----------

function summary(report, ok) {
  var line = ok === true ? '◎ 判定：GAS から RESERVA にログインして画面を読めました。'
    : ok === 'partial' ? '△ 判定：ログインはできましたが、予約の表は読めませんでした（追加の調査が必要）。'
    : '× 判定：GAS からは読めませんでした。';
  console.log(line);
  console.log('（この結果を、患者さんの情報が含まれていないことを確かめてから Claude に貼り付けてください）');
  return line;
}

// 転送（リダイレクト）を自分でたどりながら、クッキーを受け取る
function fetchFollow(url, opts, jar, say) {
  var current = url, method = opts.method, payload = opts.payload, contentType = opts.contentType;
  for (var i = 0; i < 8; i++) {
    var o = { method: method, followRedirects: false, muteHttpExceptions: true, headers: { Cookie: cookieString(jar) } };
    if (payload && method !== 'get') { o.payload = payload; o.contentType = contentType; }
    var res = UrlFetchApp.fetch(current, o);
    storeCookies(res, jar);
    var code = res.getResponseCode();
    var headers = res.getAllHeaders();
    var loc = headers.Location || headers.location;
    if (code >= 300 && code < 400 && loc) {
      if (Array.isArray(loc)) loc = loc[0];
      var next = resolveUrl(loc, current);
      say('   → 転送されました：' + hideQuery(next));
      current = next; method = 'get'; payload = null;
      continue;
    }
    return { code: code, url: current, body: res.getContentText('UTF-8') };
  }
  throw new Error('転送が多すぎます');
}

function storeCookies(res, jar) {
  var h = res.getAllHeaders();
  var sc = h['Set-Cookie'] || h['set-cookie'];
  if (!sc) return;
  (Array.isArray(sc) ? sc : [sc]).forEach(function (c) {
    var first = String(c).split(';')[0];
    var i = first.indexOf('=');
    if (i > 0) jar[first.slice(0, i).trim()] = first.slice(i + 1).trim();
  });
}
function cookieString(jar) {
  return Object.keys(jar).map(function (k) { return k + '=' + jar[k]; }).join('; ');
}

// パスワード欄のある form を探して、送り先・入力欄の名前・隠し項目を取り出す
function findLoginForm(html) {
  var forms = html.match(/<form\b[\s\S]*?<\/form>/gi) || [];
  for (var i = 0; i < forms.length; i++) {
    var f = forms[i];
    var inputs = f.match(/<input\b[^>]*>/gi) || [];
    var pw = inputs.filter(function (t) { return /type\s*=\s*["']?password/i.test(t); })[0];
    if (!pw) continue;
    var idInput = inputs.filter(function (t) {
      return !/type\s*=\s*["']?(password|hidden|submit|button|checkbox|radio)/i.test(t) && attr(t, 'name');
    })[0];
    var hidden = {};
    inputs.filter(function (t) { return /type\s*=\s*["']?hidden/i.test(t); }).forEach(function (t) {
      var n = attr(t, 'name'); if (n) hidden[n] = decodeEntities(attr(t, 'value') || '');
    });
    var open = f.match(/<form\b[^>]*>/i)[0];
    return {
      action: decodeEntities(attr(open, 'action') || ''),
      method: (attr(open, 'method') || 'post').toLowerCase(),
      idName: idInput ? attr(idInput, 'name') : 'email',
      pwName: attr(pw, 'name') || 'password',
      hidden: hidden
    };
  }
  return null;
}

// 画面の作りだけを調べる（中身の文字は記録しない。見出し行だけ記録）
function describePage(html) {
  var tables = (html.match(/<table\b[\s\S]*?<\/table>/gi) || []).map(function (t) {
    var rows = t.match(/<tr\b[\s\S]*?<\/tr>/gi) || [];
    var head = (t.match(/<thead\b[\s\S]*?<\/thead>/i) || [])[0] || '';
    var ths = (head || t).match(/<th\b[\s\S]*?<\/th>/gi) || [];
    var headers = ths.slice(0, 15).map(function (c) { return stripTags(c).slice(0, 20); }).filter(String);
    return { rows: rows.length, headers: headers };
  });
  var text = stripTags(html.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, ''));
  return {
    title: pageTitle(html),
    tables: tables,
    timeCount: (text.match(/\b([01]?\d|2[0-3]):[0-5]\d\b/g) || []).length,
    scripts: count(html, /<script\b/gi),
    textLength: text.length
  };
}

function attr(tag, name) {
  var m = tag.match(new RegExp('\\s' + name + '\\s*=\\s*("([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i'));
  return m ? (m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4]) : null;
}
function decodeEntities(s) {
  return String(s).replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}
function stripTags(s) { return decodeEntities(String(s).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim(); }
function pageTitle(html) { var m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i); return m ? stripTags(m[1]).slice(0, 60) : '（なし）'; }
function count(s, re) { return (s.match(re) || []).length; }
function encodeForm(o) {
  return Object.keys(o).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(o[k]); }).join('&');
}
function resolveUrl(u, base) {
  if (/^https?:\/\//i.test(u)) return u;
  var m = base.match(/^(https?:\/\/[^\/]+)(\/[^?#]*)?/i);
  var origin = m[1], dir = (m[2] || '/').replace(/[^\/]*$/, '');
  if (u.indexOf('//') === 0) return base.split(':')[0] + ':' + u;
  if (u.charAt(0) === '/') return origin + u;
  if (u.charAt(0) === '?') return origin + (m[2] || '/') + u;
  return origin + dir + u;
}
// ログに出すURLから、?以降（トークンなどが入ることがある）を隠す
function hideQuery(u) { return String(u).replace(/\?.*$/, '?…'); }
