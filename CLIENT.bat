@echo off
setlocal
cd /d "%~dp0"
echo Ban Database
echo 1. Start
echo 2. Install dependencies
echo 3. Run database migrations
choice /c 123 /n /m "Select one: "
if errorlevel 3 goto migrate
if errorlevel 2 goto install
call npm.cmd start
exit /b %errorlevel%

:install
call npm.cmd ci
exit /b %errorlevel%

:migrate
call npm.cmd run migrate
exit /b %errorlevel%
