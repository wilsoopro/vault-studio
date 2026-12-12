@echo off
rem Vault Studio: the one command for Windows. Double-click it, or run it with a flag:
rem   START.cmd             start the app and open it
rem   START.cmd --preview   read-only preview with empty data
rem   START.cmd --full      full server with your own config (asks first)
rem Everything else is in scripts\start.mjs (install what is missing, build, start).
setlocal
pushd "%~dp0"
set "NODE_EXE=C:\Program Files\nodejs\node.exe"
if exist "%NODE_EXE%" goto run
set "NODE_EXE=node"
where node >nul 2>nul
if not errorlevel 1 goto run
echo Vault Studio needs Node.js 22 or newer.
echo Double-click INSTALL.cmd to get it, or install it from https://nodejs.org/
set "result=1"
goto done

:run
if /I "%~1"=="--full" goto full
"%NODE_EXE%" scripts\start.mjs %*
set "result=%errorlevel%"
goto done

:full
echo Full app can access configured folders and credentials, upload files and run tools.
echo Native Windows execution is NOT release-ready. Read START-HERE.md first.
choice /C YN /N /M "Start full app anyway? [Y/N] "
set "result=0"
if errorlevel 2 goto done
"%NODE_EXE%" scripts\start.mjs --full --acknowledge-risk
set "result=%errorlevel%"

:done
popd
if not "%result%"=="0" pause
exit /b %result%
