@echo off
setlocal
chcp 65001 >nul
set PYTHONUTF8=1
pushd "%~dp0"
set "rainy_python=python"
if exist "runtime\python\python.exe" set "rainy_python=runtime\python\python.exe"
"%rainy_python%" -B -X utf8 "tools\cat_portable.py" build
set "result=%errorlevel%"
popd
pause
exit /b %result%
