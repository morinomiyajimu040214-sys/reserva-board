'use strict';
(async () => {
  const $ = (s) => document.querySelector(s);
  const post = async (path, body) => {
    const r = await fetch('/api/auth/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Board': '1' }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'うまくいきませんでした');
    return d;
  };
  const st = await (await fetch('/api/auth/state')).json();
  if (st.hasUsers) {
    $('#loginForm').hidden = false; $('#loginId').focus();
  } else if (st.local) {
    $('#sub').textContent = 'はじめに、管理者のアカウントを作ります';
    $('#setupForm').hidden = false; $('#sName').focus();
  } else {
    $('#sub').textContent = '準備中です'; $('#remote').hidden = false;
  }
  $('#loginForm').addEventListener('submit', async (e) => {
    e.preventDefault(); $('#err').textContent = ''; $('#loginBtn').disabled = true;
    try { await post('login', { loginId: $('#loginId').value, password: $('#password').value }); location.href = '/'; }
    catch (err) { $('#err').textContent = err.message; $('#password').value = ''; $('#password').focus(); }
    finally { $('#loginBtn').disabled = false; }
  });
  $('#setupForm').addEventListener('submit', async (e) => {
    e.preventDefault(); $('#sErr').textContent = '';
    if ($('#sPw').value !== $('#sPw2').value) { $('#sErr').textContent = '確認用のパスワードが一致しません'; return; }
    try { await post('setup', { name: $('#sName').value, loginId: $('#sId').value, password: $('#sPw').value }); location.href = '/'; }
    catch (err) { $('#sErr').textContent = err.message; }
  });
})();
