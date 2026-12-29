: << 'CMDBLOCK'
@echo off
REM Polyglot launcher for this plugin's hook scripts (same technique as the superpowers and design plugins).
REM cmd.exe runs the batch part, which finds Git Bash and runs the named script with it.
REM POSIX sh reads ":" as a no-op, skips the heredoc, and runs the script with sh.
REM The scripts are POSIX sh so hooks never require Node; the Node path is an optional upgrade.
REM
REM Usage: run-hook.cmd <script-name> [args...]

if "%~1"=="" exit /b 0
set "HOOK_DIR=%~dp0"
set "HOOK_SCRIPT=%HOOK_DIR%%~1"

for %%G in (bash.exe) do set "BASH_ON_PATH=%%~$PATH:G"
if defined BASH_ON_PATH (
    "%BASH_ON_PATH%" "%HOOK_SCRIPT%" %2 %3 %4 %5 %6 %7 %8 %9
    exit /b 0
)
if exist "%ProgramFiles%\Git\bin\bash.exe" (
    "%ProgramFiles%\Git\bin\bash.exe" "%HOOK_SCRIPT%" %2 %3 %4 %5 %6 %7 %8 %9
    exit /b 0
)
if exist "%ProgramFiles(x86)%\Git\bin\bash.exe" (
    "%ProgramFiles(x86)%\Git\bin\bash.exe" "%HOOK_SCRIPT%" %2 %3 %4 %5 %6 %7 %8 %9
    exit /b 0
)
if exist "%LOCALAPPDATA%\Programs\Git\bin\bash.exe" (
    "%LOCALAPPDATA%\Programs\Git\bin\bash.exe" "%HOOK_SCRIPT%" %2 %3 %4 %5 %6 %7 %8 %9
    exit /b 0
)

REM No bash: exit quietly so the session is never blocked.
exit /b 0
CMDBLOCK

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" 2>/dev/null && pwd) || exit 0
script_name=$1
[ -n "$script_name" ] || exit 0
shift
exec sh "$script_dir/$script_name" "$@"
