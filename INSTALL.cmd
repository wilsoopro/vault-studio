@echo off
rem Vault Studio one-click setup. Double-click this file once; it is safe to run again.
setlocal
pushd "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "scripts\install-windows.ps1" %*
set "result=%errorlevel%"
popd
echo.
pause
exit /b %result%
