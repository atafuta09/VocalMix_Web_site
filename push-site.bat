@echo off
setlocal
cd /d "%~dp0"

where git >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Git was not found. Please install Git first.
  pause
  exit /b 1
)

echo ========================================
echo  KITAGAWA-SUNAME // Site Push Tool
echo ========================================
echo.

set "HAS_CHANGES="
for /f "delims=" %%A in ('git status --porcelain') do set "HAS_CHANGES=1"

if not defined HAS_CHANGES (
  echo [INFO] No local changes to commit.
  echo Checking unpushed commits...
  git push origin main
  echo.
  echo [DONE] Finished.
  pause
  exit /b 0
)

echo [Changed files]
git status --short
echo.
set "MSG="
set /p "MSG=Commit message (Press Enter for auto timestamp, or type q to cancel): "
if /i "%MSG%"=="q" (
  echo [CANCELED] Push canceled.
  pause
  exit /b 0
)

if "%MSG%"=="" (
  for /f "delims=" %%I in ('powershell -NoProfile -Command "Get-Date -Format 'yyyy-MM-dd HH:mm'"') do set "NOW_STR=%%I"
)
if "%MSG%"=="" (
  set "MSG=Update site (%NOW_STR%)"
)

echo.
echo [1/3] Staging files...
git add -A
if errorlevel 1 (
  echo [ERROR] git add failed.
  pause
  exit /b 1
)

echo [2/3] Committing: %MSG%
git commit -m "%MSG%"
if errorlevel 1 (
  echo [ERROR] git commit failed.
  pause
  exit /b 1
)

echo [3/3] Pushing to origin/main...
git push origin main
if errorlevel 1 (
  echo [ERROR] git push failed. Please check network or credentials.
  pause
  exit /b 1
)

echo.
echo [SUCCESS] Pushed to GitHub! Cloudflare will deploy automatically.
pause
exit /b 0
