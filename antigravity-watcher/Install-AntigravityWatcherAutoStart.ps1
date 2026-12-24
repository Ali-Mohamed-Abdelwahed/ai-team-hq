# Install-AntigravityWatcherAutoStart.ps1
# يركّب تشغيلًا تلقائيًا مخفيًا لمراقب Antigravity مع دخول ويندوز:
# اختصار في فولدر Startup يشغّل المراقب من غير نافذة PowerShell.
# المراقب نفسه يسجل في %LOCALAPPDATA%\AI-Team-HQ\antigravity-watcher.log
# وفيه قفل mutex يمنع نسختين معًا. لا صلاحيات مدير ولا خدمة ويندوز.
[CmdletBinding()]
param(
  [string]$WatcherPath = "",
  [switch]$Remove
)
$ErrorActionPreference = "Stop"
# $PSScriptRoot فارغ داخل القيم الافتراضية للمعاملات في PowerShell 5.1
# (ثبت حيًا 2026-12-24)، فنحسب فولدر السكريبت هنا بعد بدء التنفيذ.
if (-not $WatcherPath) {
  $scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
  if (-not $scriptDir) { $scriptDir = (Get-Location).Path }
  $WatcherPath = Join-Path $scriptDir "Watch-AntigravityBridge.ps1"
}
$startup = [Environment]::GetFolderPath("Startup")
$shortcutPath = Join-Path $startup "AI-Team-HQ Antigravity Watcher.lnk"
if ($Remove) {
  if (Test-Path -LiteralPath $shortcutPath) {
    Remove-Item -LiteralPath $shortcutPath -Force
    Write-Host "اتشال اختصار التشغيل التلقائي: $shortcutPath"
  } else {
    Write-Host "لا يوجد اختصار تشغيل تلقائي أصلًا."
  }
  exit 0
}
if (-not (Test-Path -LiteralPath $WatcherPath)) {
  throw "ملف المراقب غير موجود: $WatcherPath — حط السكريبت ده في نفس فولدر المراقب."
}
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
$shortcut.Arguments = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$WatcherPath`""
$shortcut.WorkingDirectory = Split-Path -Parent $WatcherPath
$shortcut.WindowStyle = 7
$shortcut.Description = "AI Team HQ Antigravity bridge watcher (hidden, logs to LocalAppData)"
$shortcut.Save()
Write-Host "اتركّب التشغيل التلقائي المخفي: $shortcutPath"
Write-Host "المراقب هيشتغل لوحده مع كل دخول ويندوز، من غير نافذة."
Write-Host "السجل: $env:LOCALAPPDATA\AI-Team-HQ\antigravity-watcher.log"
Write-Host "لإلغائه: powershell -ExecutionPolicy Bypass -File .\Install-AntigravityWatcherAutoStart.ps1 -Remove"
