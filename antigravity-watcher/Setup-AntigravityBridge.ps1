# Setup-AntigravityBridge.ps1
# إعداد مرة واحدة لمراقب Antigravity: يكتب الإعدادات في
# %LOCALAPPDATA%\AI-Team-HQ ويطلب سر الجسر بلصق مخفي ثم يشفره
# DPAPI لحساب ويندوز الحالي. السر لا يظهر على الشاشة ولا يدخل الريبو.
[CmdletBinding()]
param(
  [switch]$FromClipboard,
  [switch]$GenerateSecret,
  [string]$Workspace = "D:\Ali Things\antigravity-test",
  [string]$BridgeUrl = "https://lubapvolggsooicgvndt.supabase.co/functions/v1/muse-bridge"
)
$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
try { [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false) } catch {}

$agy = Join-Path $env:LOCALAPPDATA "agy\bin\agy.exe"
if (-not (Test-Path -LiteralPath $agy)) { throw "agy غير موجود في $agy — ثبّت Antigravity CLI أولًا." }
if (-not (Test-Path -LiteralPath $Workspace -PathType Container)) {
  throw "فولدر العمل غير موجود: $Workspace"
}
Write-Host "نسخة agy:"; & $agy --version
Write-Host "حالة تسجيل الدخول:"; & $agy login --status
if ($LASTEXITCODE -ne 0) { throw "agy غير مسجل دخول. سجّل من تطبيق Antigravity أولًا ثم أعد الإعداد." }

$dir = Join-Path $env:LOCALAPPDATA "AI-Team-HQ"
if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
$nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
$nodePath = if ($nodeCommand) { $nodeCommand.Source } else { "" }
$config = [ordered]@{
  bridge_url = $BridgeUrl
  agy_path = $agy
  default_workspace = $Workspace
  workspaces = [ordered]@{ general = $Workspace }
  timeout_minutes = 10
  # منفذ بطاقات المهام معطّل حتى يطبق Ali SQL وينشر الجسر ويختبر
  # فولدر الاختبار ثم يفعّله صراحة في هذا الملف المحلي. غياب Node
  # يعطّل منفذ المهام وحده ولا يكسر مسار المنشن الحالي.
  task_executor_enabled = $false
  node_path = $nodePath
  task_lease_buffer_minutes = 5
  max_snapshot_files = 2000
  max_snapshot_bytes = 209715200
}
$configPath = Join-Path $dir "antigravity-watcher.json"
[IO.File]::WriteAllText($configPath,
  ($config | ConvertTo-Json -Depth 5),
  [Text.UTF8Encoding]::new($false))
Write-Host "اتكتبت الإعدادات: $configPath"
Write-Host "فولدر العمل المعتمد حاليًا: $Workspace"
Write-Host "منفذ بطاقات مهام Antigravity: معطّل افتراضيًا حتى SQL والجسر واختبار فولدر الاختبار."
if (-not $nodePath) {
  Write-Host "تنبيه: node.exe غير موجود في PATH؛ المنشن يعمل، ومنفذ المهام يبقى معطّلًا حتى ضبط node_path."
}

if ($GenerateSecret) {
  # المسار الأقوى ضد كتابة الحافظة فوق السر بالنسخ أو السكرينات:
  # السكريبت يولّد السر بنفسه، يحفظه مشفرًا، يضعه في الحافظة
  # للصقه في Supabase، وينتظر Enter من Ali بعد الحفظ هناك، ثم
  # يمسح الحافظة. لا كتابة يدوية ولا لصق داخل مطالبة مخفية.
  $bytes = New-Object byte[] 32
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $generated = [Convert]::ToBase64String($bytes)
  $secure = ConvertTo-SecureString $generated -AsPlainText -Force
  $secretPath = Join-Path $dir "antigravity-bridge-secret.dpapi"
  $secure | ConvertFrom-SecureString | Set-Content -LiteralPath $secretPath -Encoding ASCII
  Set-Clipboard $generated
  $generated = $null
  Write-Host "اتولد سر جديد طوله 44 حرف واتحفظ مشفرًا على الجهاز، وهو الآن في الحافظة."
  Write-Host "روح Supabase مشروع ai-team-hq ثم Edge Functions ثم Secrets:"
  Write-Host "Name: ANTIGRAVITY_BRIDGE_SECRET"
  Write-Host "Value: الصق بـCtrl+V ثم Save. دي استبدال لقيمة السر القديم."
  Write-Host "ما تنسخش أي حاجة وما تاخدش سكرين قبل ما ترجع هنا."
  Read-Host "بعد حفظ السر في Supabase ارجع هنا ودوس Enter لمسح الحافظة"
  Set-Clipboard " "
  Write-Host "اتمسحت الحافظة. الإعداد اكتمل."
  Write-Host "الخطوة الجاية: powershell -ExecutionPolicy Bypass -File .\Watch-AntigravityBridge.ps1"
  exit 0
}
if ($FromClipboard) {
  # لصق Ctrl+V داخل مطالبة Read-Host المخفية لا يعمل في كونسول
  # PowerShell القديم (ثبت حيًا 2026-12-24: وصل حرف واحد فقط).
  # هذا المسار يقرأ السر من الحافظة مباشرة، يتحقق من طوله وشكله
  # دون طباعته، ثم يمسح الحافظة بعد الحفظ المشفر.
  $clip = Get-Clipboard -Raw
  if ($clip) { $clip = $clip.Trim() }
  if (-not $clip -or $clip.Length -lt 24 -or $clip -notmatch '^[A-Za-z0-9+/=_-]+$') {
    throw "الحافظة لا تحتوي سرًا صالح الشكل (طول ٢٤+ بلا مسافات). الإعداد وقف من غير حفظ، والسر في Supabase لم يتغير."
  }
  Write-Host "اتقرأ سر من الحافظة طوله $($clip.Length) حرف، من غير ما يظهر."
  $secure = ConvertTo-SecureString $clip -AsPlainText -Force
  $clip = $null
} else {
  Write-Host ""
  Write-Host "الصق سر ANTIGRAVITY_BRIDGE_SECRET نفسه اللي حطيته في Supabase، ثم Enter."
  Write-Host "اللصق مخفي ومش هيظهر على الشاشة، وهيتشفر DPAPI لحسابك على الجهاز ده بس."
  $secure = Read-Host "السر" -AsSecureString
}
if ($secure.Length -lt 24) { throw "السر قصير زيادة عن اللزوم، الإعداد وقف من غير حفظ." }
$secretPath = Join-Path $dir "antigravity-bridge-secret.dpapi"
$secure | ConvertFrom-SecureString | Set-Content -LiteralPath $secretPath -Encoding ASCII
Write-Host "اتحفظ السر مشفرًا: $secretPath"
if ($FromClipboard) {
  Set-Clipboard " "
  Write-Host "اتمسحت الحافظة بعد الحفظ."
}
Write-Host ""
Write-Host "الخطوة الجاية: شغّل المراقب من نفس فولدر السكريبتات:"
Write-Host "powershell -ExecutionPolicy Bypass -File .\Watch-AntigravityBridge.ps1"
