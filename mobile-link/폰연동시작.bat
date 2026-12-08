@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 가 설치되어 있지 않습니다. 노트북 서버 사용법.txt 의 1번을 먼저 하세요.
  pause
  exit /b 1
)
if not exist mobile-link.json (
  echo mobile-link.json 파일이 없습니다. 사용법.txt 의 4번을 먼저 하세요.
  pause
  exit /b 1
)
rem 검은 창 없이 뒤에서 조용히 실행합니다 (이 창은 바로 닫힙니다). 이미 켜져 있으면 아무 일도 하지 않습니다.
start "" wscript.exe "%~dp0mobile-link-run.vbs"
exit /b 0
