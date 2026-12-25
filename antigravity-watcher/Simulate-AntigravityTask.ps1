# Simulate-AntigravityTask.ps1
# محاكاة محلية فقط لمنفذ مهام Antigravity: تقرأ JSON بطاقة مهمة من
# ملف يسميه المشغّل، وتفحصها مقابل فولدر اختبار صريح، وتلتقط عدد
# ملفاته وبصماته في الذاكرة، ثم تطبع نتيجة التحقق وprompt.
# لا جسر، لا agy، لا استلام، لا كتابة ملفات، ولا تسليم artifact.
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$TaskJsonPath,
  [Parameter(Mandatory = $true)][string]$Workspace,
  [string]$NodePath = ""
)
$ErrorActionPreference = "Stop"
try { [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false) } catch {}

if (-not (Test-Path -LiteralPath $TaskJsonPath -PathType Leaf)) {
  throw "ملف JSON المهمة غير موجود: $TaskJsonPath"
}
if (-not (Test-Path -LiteralPath $Workspace -PathType Container)) {
  throw "فولدر المحاكاة غير موجود: $Workspace"
}
if (-not $NodePath) {
  $nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($nodeCommand) { $NodePath = $nodeCommand.Source }
}
if (-not $NodePath -or -not (Test-Path -LiteralPath $NodePath)) {
  throw "node.exe غير موجود؛ مرّر -NodePath بمساره الصريح."
}
$corePath = Join-Path $PSScriptRoot "task-executor-core.mjs"
if (-not (Test-Path -LiteralPath $corePath)) {
  throw "task-executor-core.mjs غير موجود بجانب سكربت المحاكاة."
}

$task = Get-Content -LiteralPath $TaskJsonPath -Raw -Encoding UTF8 |
  ConvertFrom-Json
$inputObject = @{
  task = $task
  workspace = (Resolve-Path -LiteralPath $Workspace).Path
  userProfile = $env:USERPROFILE
}
$json = $inputObject | ConvertTo-Json -Depth 14 -Compress
$json | & $NodePath $corePath simulate --workspace $inputObject.workspace
if ($LASTEXITCODE -ne 0) {
  throw "فشلت المحاكاة المحلية بكود خروج $LASTEXITCODE؛ لم يُنادَ الجسر أو agy."
}
