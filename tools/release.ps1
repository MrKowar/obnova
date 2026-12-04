param(
  [Parameter(Mandatory = $true)][string]$Version,   # например 1.0.1
  [string]$Notes = ''                                # что нового (покажется в телефоне)
)
# Выпуск новой версии: собирает подписанный APK, пушит код на GitHub и создаёт релиз.
# Телефоны с «Обновой» сами увидят релиз и предложат обновиться.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw 'Версия должна быть вида 1.2.3' }
if (-not (Test-Path "$root\keys\keystore.properties")) { throw 'Нет ключа подписи в папке keys — без него обновления не встанут поверх' }

# 1. Версия в Android
$gradle = "$root\mobile\android\app\build.gradle"
$g = [IO.File]::ReadAllText($gradle)
$code = [int]([regex]::Match($g, 'versionCode (\d+)').Groups[1].Value) + 1
$g = $g -replace 'versionCode \d+', "versionCode $code" -replace 'versionName "[^"]*"', "versionName `"$Version`""
[IO.File]::WriteAllText($gradle, $g)
Write-Host "Версия $Version (код $code)"

# 2. Сборка
Push-Location "$root\mobile"
node copy-web.js
npx cap sync android
Set-Location android
if (-not $env:JAVA_HOME) { $env:JAVA_HOME = Split-Path (Split-Path (Get-Command java).Source) }
if (-not $env:ANDROID_HOME) { $env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk" }
.\gradlew.bat assembleRelease --no-daemon -q
if ($LASTEXITCODE -ne 0) { Pop-Location; throw 'Сборка не удалась' }
Pop-Location
$apk = "$root\obnova-$Version.apk"
Copy-Item "$root\mobile\android\app\build\outputs\apk\release\app-release.apk" $apk -Force
Copy-Item $apk "$root\Обнова.apk" -Force

# 3. GitHub
Set-Location $root
git add -A
git commit -m "Release v$Version" | Out-Null
git push
if (-not $Notes) { $Notes = "Обнова $Version" }
gh release create "v$Version" $apk --title "Обнова $Version" --notes $Notes
Write-Host "Готово: релиз v$Version опубликован, телефоны получат обновление."
