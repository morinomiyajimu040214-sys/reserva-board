@echo off
chcp 65001 >nul
cd /d %~dp0
echo 初回の準備をしています（数分かかります）...
call npm install
call npx playwright install chromium
if not exist .env copy .env.example .env
echo.
echo 準備が終わりました。次に login.bat を実行して RESERVA にログインしてください。
pause
