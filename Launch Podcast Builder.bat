@echo off
cd /d "%~dp0"
echo Starting Podcast Episode Builder...
call ".\node_modules\.bin\electron.cmd" .
