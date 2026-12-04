param([switch]$Autostart)
# Создаёт ярлык «Обнова» на рабочем столе (и, по желанию, в автозагрузке)
$root = Split-Path $PSScriptRoot -Parent
New-Item -ItemType Directory -Force (Join-Path $root 'data') | Out-Null
$sh = New-Object -ComObject WScript.Shell
$targets = @([Environment]::GetFolderPath('Desktop'), (Join-Path ([Environment]::GetFolderPath('StartMenu')) 'Programs'))
foreach ($t in $targets) {
  $lnk = $sh.CreateShortcut((Join-Path $t 'Обнова.lnk'))
  $lnk.TargetPath = 'wscript.exe'
  $lnk.Arguments = '"' + (Join-Path $root 'Obnova.vbs') + '"'
  $lnk.WorkingDirectory = $root
  $lnk.IconLocation = (Join-Path $root 'app\icon.ico')
  $lnk.Description = 'Обнова — идеи для обновлений приложений'
  $lnk.Save()
}
if ($Autostart) {
  # в автозагрузке запускается только сервер (без окна), чтобы телефон мог синхронизироваться
  $lnk = $sh.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Startup')) 'Обнова (сервер).lnk'))
  $lnk.TargetPath = 'wscript.exe'
  $lnk.Arguments = '"' + (Join-Path $root 'tools\server-only.vbs') + '"'
  $lnk.WorkingDirectory = $root
  $lnk.Save()
  'Добавлено в автозагрузку'
}
'Ярлык «Обнова» создан на рабочем столе и в меню Пуск'
