'use strict';
(async () => {
  const $ = (s) => document.querySelector(s);
  const call = async (path, body) => {
    const r = await fetch(window.BOARD_API, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ method: 'POST', path, body: body || {} }) });
    const d = await r.json().catch(() => ({ ok: false, error: '接続先から正しい応答がありませんでした' }));
    if (!d.ok) throw new Error(d.error || 'うまくいきませんでした');
    return d.data;
  };
  if (!window.BOARD_API) { $('#sub').textContent = '準備中です'; $('#noApi').hidden = false; return; }
  try {
    const st = await call('auth/state');
    if (!st.hasUsers) { $('#sub').textContent = '準備中です'; $('#noUsers').hidden = false; return; }
  } catch (e) { $('#sub').textContent = '接続できませんでした：' + e.message; return; }
  $('#loginForm').hidden = false; $('#loginId').focus();
  $('#loginForm').addEventListener('submit', async (e) => {
    e.preventDefault(); $('#err').textContent = ''; $('#loginBtn').disabled = true; $('#loginBtn').textContent = '確認中…';
    try {
      const r = await call('auth/login', { loginId: $('#loginId').value, password: $('#password').value });
      try { localStorage.setItem('rb_token', r.token); } catch {}
      location.href = './';
    } catch (err) { $('#err').textContent = err.message; $('#password').value = ''; $('#password').focus(); }
    finally { $('#loginBtn').disabled = false; $('#loginBtn').textContent = 'ログイン'; }
  });
})();
