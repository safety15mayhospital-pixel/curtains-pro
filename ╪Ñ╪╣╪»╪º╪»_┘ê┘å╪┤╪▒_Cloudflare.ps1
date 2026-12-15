$ErrorActionPreference = 'Stop'
Write-Host 'برنامج الستائر Pro - إعداد Cloudflare' -ForegroundColor Cyan
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) { throw 'ثبت Node.js 20 أو أحدث أولاً ثم أعد تشغيل الملف.' }
$major = [int]((& node -p "process.versions.node.split('.')[0]").Trim())
if ($major -lt 20) { throw 'يلزم Node.js 20 أو أحدث.' }

Write-Host '1/6 - تثبيت أدوات النشر...' -ForegroundColor Yellow
npm install
Write-Host '2/6 - تسجيل الدخول إلى Cloudflare في المتصفح...' -ForegroundColor Yellow
npx wrangler login

Write-Host '3/6 - إنشاء قاعدة البيانات D1...' -ForegroundColor Yellow
$dbOutput = npx wrangler d1 create curtains-pro-db 2>&1 | Out-String
Write-Host $dbOutput
$match = [regex]::Match($dbOutput, 'database_id\s*=\s*"([0-9a-fA-F-]{36})"')
if (-not $match.Success) {
  $dbId = Read-Host 'إذا كانت قاعدة البيانات موجودة بالفعل، الصق Database ID من Cloudflare. وإلا أعد تشغيل الإعداد بعد حل الخطأ'
} else { $dbId = $match.Groups[1].Value }
if ($dbId -notmatch '^[0-9a-fA-F-]{36}$') { throw 'Database ID غير صالح؛ لم يتم تغيير إعدادات المشروع.' }

Write-Host '4/6 - ضبط wrangler.toml وتطبيق الجداول...' -ForegroundColor Yellow
$toml = Get-Content 'wrangler.toml' -Raw
$toml = $toml -replace 'REPLACE_WITH_YOUR_D1_DATABASE_ID', $dbId
[System.IO.File]::WriteAllText((Join-Path $PWD 'wrangler.toml'), $toml, (New-Object System.Text.UTF8Encoding($false)))
npx wrangler d1 migrations apply curtains-pro-db --remote

Write-Host '5/6 - إنشاء سر التفعيل...' -ForegroundColor Yellow
Write-Host 'أدخل قيمة سرية طويلة وعشوائية، واحتفظ بها في مكان آمن.'
npx wrangler secret put ACTIVATION_SECRET

Write-Host '6/6 - نشر التطبيق...' -ForegroundColor Yellow
npx wrangler deploy
Write-Host 'انتهى النشر. افتح رابط workers.dev الذي ظهر أعلاه من الكمبيوتر أو Android.' -ForegroundColor Green
