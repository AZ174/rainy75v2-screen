@echo off
setlocal
chcp 65001 >nul
set PYTHONUTF8=1
pushd "%~dp0"
"runtime\python\python.exe" -B -X utf8 "tools\cat_portable.py" open
set "result=%errorlevel%"
popd
if not "%result%"=="0" pause
exit /b %result%
