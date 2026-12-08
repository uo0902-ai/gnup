@echo off
chcp 65001 >nul
cd /d "%~dp0"
rem 문제 확인용: 검은 창으로 실행해 상태와 오류를 눈으로 봅니다. (이 창을 닫으면 폰 연동이 꺼집니다. 노트북 서버에는 영향 없음)
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 가 설치되어 있지 않습니다.
  pause
  exit /b 1
)
node mobile-link.js
pause
