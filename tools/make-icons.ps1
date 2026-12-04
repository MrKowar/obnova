# Рисует иконку «Обнова» и раскладывает её для Android и для ярлыка на ПК
Add-Type -AssemblyName System.Drawing
$root = Split-Path $PSScriptRoot -Parent
$purple = [System.Drawing.Color]::FromArgb(255, 124, 92, 255)

function New-Icon([int]$size, [bool]$bg, [double]$scale) {
  $bmp = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  $g.Clear([System.Drawing.Color]::Transparent)
  if ($bg) {
    $r = [int]($size * 0.22); $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $path.AddArc(0, 0, $r * 2, $r * 2, 180, 90); $path.AddArc($size - $r * 2 - 1, 0, $r * 2, $r * 2, 270, 90)
    $path.AddArc($size - $r * 2 - 1, $size - $r * 2 - 1, $r * 2, $r * 2, 0, 90); $path.AddArc(0, $size - $r * 2 - 1, $r * 2, $r * 2, 90, 90)
    $path.CloseFigure(); $g.FillPath((New-Object System.Drawing.SolidBrush $purple), $path)
  }
  # звезда как в icon.svg (координаты из сетки 64x64)
  $k = $size / 64.0 * $scale; $o = ($size - 64 * $k) / 2
  $pts = @(@(32,13),@(36.6,24.4),@(48,29),@(36.6,33.6),@(32,45),@(27.4,33.6),@(16,29),@(27.4,24.4)) |
    ForEach-Object { New-Object System.Drawing.PointF ([float]($o + $_[0] * $k)), ([float]($o + $_[1] * $k)) }
  $white = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::White)
  $g.FillPolygon($white, [System.Drawing.PointF[]]$pts)
  $g.FillEllipse((New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(217,255,255,255))), [float]($o + 42 * $k), [float]($o + 42 * $k), [float](10 * $k), [float](10 * $k))
  $g.Dispose(); return $bmp
}

$res = Join-Path $root 'mobile\android\app\src\main\res'
$dens = @{ 'mdpi' = 1; 'hdpi' = 1.5; 'xhdpi' = 2; 'xxhdpi' = 3; 'xxxhdpi' = 4 }
foreach ($d in $dens.Keys) {
  $dir = Join-Path $res "mipmap-$d"
  if (-not (Test-Path $dir)) { continue }
  $f = $dens[$d]
  (New-Icon ([int](48 * $f)) $true 1).Save((Join-Path $dir 'ic_launcher.png'))
  (New-Icon ([int](48 * $f)) $true 1).Save((Join-Path $dir 'ic_launcher_round.png'))
  (New-Icon ([int](108 * $f)) $false 0.75).Save((Join-Path $dir 'ic_launcher_foreground.png'))
}
$bgXml = Join-Path $res 'values\ic_launcher_background.xml'
'<?xml version="1.0" encoding="utf-8"?><resources><color name="ic_launcher_background">#7C5CFF</color></resources>' | Out-File -Encoding utf8 $bgXml

# .ico для ярлыка на ПК (PNG внутри ICO)
$png = New-Object System.IO.MemoryStream
(New-Icon 256 $true 1).Save($png, [System.Drawing.Imaging.ImageFormat]::Png)
$bytes = $png.ToArray()
$ico = New-Object System.IO.MemoryStream
$w = New-Object System.IO.BinaryWriter $ico
$w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]1)
$w.Write([byte]0); $w.Write([byte]0); $w.Write([byte]0); $w.Write([byte]0)
$w.Write([uint16]1); $w.Write([uint16]32); $w.Write([uint32]$bytes.Length); $w.Write([uint32]22)
$w.Write($bytes); $w.Flush()
[IO.File]::WriteAllBytes((Join-Path $root 'app\icon.ico'), $ico.ToArray())
'Иконки готовы'
