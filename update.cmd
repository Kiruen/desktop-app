@echo off
setlocal
git -C "%~dp0." pull --ff-only
set "result=%ERRORLEVEL%"
if not "%result%"=="0" echo Update failed. See the Git output above.
if /i not "%~1"=="--no-pause" pause
exit /b %result%
