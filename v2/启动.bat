@echo off
setlocal
cd /d "%~dp0"
set "ELECTRON_RENDERER_URL="
if not exist "node_modules\electron\dist\electron.exe" (
  call npm ci || goto fail
)
if not exist "dist-electron\main.js" goto build
if not exist "dist-electron\preload.js" goto build
if exist "dist\index.html" goto launch
:build
call npm run build || goto fail
:launch
start "" "node_modules\electron\dist\electron.exe" .
exit /b
:fail
pause
exit /b 1
