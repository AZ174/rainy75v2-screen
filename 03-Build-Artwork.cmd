@echo off
setlocal
chcp 65001 >nul
set PYTHONUTF8=1
pushd "%~dp0"
"runtime\python\python.exe" -B -X utf8 "tools\cat_portable.py" build
set "result=%errorlevel%"
popd
pause
exit /b %result%
