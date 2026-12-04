'use strict';
// RESERVA に一度だけ手動でログインするための窓を開く。
// ログインが終わったら、この黒い画面で Enter を押してください。ログイン状態が保存されます。
const store = require('../lib/store');
const { openContext } = require('../lib/fetcher');
(async () => {
  const cfg = store.loadConfig();
  const ctx = await openContext(false);
  const page = ctx.pages()[0] || (await ctx.newPage());
  await page.goto(cfg.reserva.loginUrl || cfg.reserva.listUrl);
  console.log('ブラウザで RESERVA にログインしてください。終わったらここで Enter を押してください。');
  process.stdin.once('data', async () => { await ctx.close(); console.log('ログイン状態を保存しました。'); process.exit(0); });
})();
