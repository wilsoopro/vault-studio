@echo off
setlocal
pushd "%~dp0"
echo Full app can access configured folders and credentials, upload files and run tools.
echo Native Windows execution is NOT release-ready. Read START-HERE.md first.
choice /C YN /N /M "Start full app anyway? [Y/N] "
if errorlevel 2 exit /b 0
node scripts\start-local.mjs --full --acknowledge-risk
set "result=%errorlevel%"
popd
if not "%result%"=="0" pause
exit /b %result%
