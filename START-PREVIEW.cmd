@echo off
setlocal
pushd "%~dp0"
node scripts\start-local.mjs
set "result=%errorlevel%"
popd
if not "%result%"=="0" pause
exit /b %result%
