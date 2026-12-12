@echo off
rem Kept so shortcuts made by earlier installs still work. START.cmd is the one command now.
call "%~dp0START.cmd" %*
exit /b %errorlevel%
