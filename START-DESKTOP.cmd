@echo off
setlocal
pushd "%~dp0"
set "NODE_EXE=C:\Program Files\nodejs\node.exe"
if not exist "%NODE_EXE%" set "NODE_EXE=node"
"%NODE_EXE%" scripts\start-desktop.mjs %*
set "result=%errorlevel%"
popd
if not "%result%"=="0" pause
exit /b %result%
