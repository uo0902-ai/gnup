@echo off
chcp 65001 >nul
rem 뒤에서 실행 중인 폰 연동 프로그램만 끕니다. (노트북 서버는 그대로 켜져 있습니다)
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$n=0; Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -like '*mobile-link.js*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force; $n++ }; if ($n -gt 0) { Write-Host '폰 연동 프로그램을 껐습니다.' } else { Write-Host '실행 중인 폰 연동 프로그램이 없습니다.' }"
pause
