@echo off
rem Uploads SNU Hide & Seek to Firebase Hosting and publishes the database rules.
cd /d "%~dp0"
where npx >nul 2>nul
if errorlevel 1 (
  echo Node.js isn't installed. Get the LTS version from https://nodejs.org and run this again.
  pause
  exit /b 1
)
echo Signing in to Firebase. A browser window may open.
call npx -y firebase-tools@latest login
echo.
echo Uploading...
call npx -y firebase-tools@latest deploy --only hosting,database
echo.
echo Done. Your link is shown above (it ends in .web.app).
pause
