@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 가 설치되어 있지 않습니다. 사용법.txt 의 1번을 먼저 하세요.
  pause
  exit /b 1
)
if not exist node_modules (
  echo 처음 한 번만 필요한 부품을 설치합니다. 인터넷이 필요합니다...
  call npm install --no-audit --no-fund
)
rem 검은 창 없이 시계 옆 트레이 아이콘으로 서버를 실행합니다 (이 창은 바로 닫힙니다)
start "" wscript.exe "%~dp0tray.vbs"
exit /b 0
