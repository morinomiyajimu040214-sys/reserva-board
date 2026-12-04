@echo off
chcp 65001 >nul
cd /d %~dp0
start "" http://localhost:3939
echo 処置室振り分けボードを起動しました。この黒い画面は閉じないでください（閉じると自動更新が止まります）。
node server.js
pause
