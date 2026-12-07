# Redraws splash-<scale>.bmp (320x180 at 100%), 32-bit with premultiplied alpha for the acrylic backdrop. Run with Windows PowerShell after changing the design.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$icon = [Drawing.Image]::FromFile((Join-Path $PSScriptRoot '..\icons\256x256.png'))
function Color($hex) { [Drawing.ColorTranslator]::FromHtml($hex) }
foreach ($scale in 100, 125, 150, 175, 200, 250, 300) {
    $s = $scale / 100
    $bitmap = New-Object Drawing.Bitmap ([int](320 * $s)), ([int](180 * $s)), ([Drawing.Imaging.PixelFormat]::Format32bppPArgb)
    $g = [Drawing.Graphics]::FromImage($bitmap)
    $g.ScaleTransform($s, $s)
    $g.SmoothingMode = 'AntiAlias'
    $g.InterpolationMode = 'HighQualityBicubic'
    $g.PixelOffsetMode = 'HighQuality'
    $g.TextRenderingHint = 'AntiAlias'
    # Same recipe as the in-app glass surfaces: dark --panel (#171912) at the default 80% opacity.
    $g.Clear([Drawing.Color]::FromArgb(204, 0x17, 0x19, 0x12))
    $tile = New-Object Drawing.Drawing2D.GraphicsPath
    foreach ($arc in @(@(132, 28, 180), @(163, 28, 270), @(163, 59, 0), @(132, 59, 90))) {
        $tile.AddArc($arc[0], $arc[1], 25, 25, $arc[2], 90)
    }
    $tile.CloseFigure()
    $g.SetClip($tile)
    $g.DrawImage($icon, 132, 28, 56, 56)
    $g.ResetClip()
    $center = New-Object Drawing.StringFormat
    $center.Alignment = 'Center'
    $title = New-Object Drawing.Font 'Segoe UI Semibold', 20, ([Drawing.FontStyle]::Regular), ([Drawing.GraphicsUnit]::Pixel)
    $note = New-Object Drawing.Font 'Microsoft YaHei UI', 12, ([Drawing.FontStyle]::Regular), ([Drawing.GraphicsUnit]::Pixel)
    $g.DrawString('Fox CLI', $title, (New-Object Drawing.SolidBrush (Color '#f0e9d8')), (New-Object Drawing.RectangleF 0, 96, 320, 32), $center)
    $text = -join [char[]](0x6B63, 0x5728, 0x5B89, 0x88C5, 0xFF0C, 0x5B8C, 0x6210, 0x540E, 0x81EA, 0x52A8, 0x6253, 0x5F00)
    $g.DrawString($text, $note, (New-Object Drawing.SolidBrush (Color '#b0a993')), (New-Object Drawing.RectangleF 0, 132, 320, 24), $center)
    $g.Dispose()
    # Written by hand: the GDI+ BMP encoder would undo the premultiplied alpha.
    $width = $bitmap.Width
    $height = $bitmap.Height
    $data = $bitmap.LockBits((New-Object Drawing.Rectangle 0, 0, $width, $height), 'ReadOnly', $bitmap.PixelFormat)
    $pixels = New-Object byte[] ($data.Stride * $height)
    [Runtime.InteropServices.Marshal]::Copy($data.Scan0, $pixels, 0, $pixels.Length)
    $bitmap.UnlockBits($data)
    $writer = New-Object IO.BinaryWriter ([IO.File]::Create((Join-Path $PSScriptRoot "splash-$scale.bmp")))
    $writer.Write([uint16]0x4D42)
    foreach ($value in (54 + $pixels.Length), 0, 54, 40, $width, $height) { $writer.Write([int]$value) }
    $writer.Write([uint16]1)
    $writer.Write([uint16]32)
    foreach ($value in 0, $pixels.Length, 0, 0, 0, 0) { $writer.Write([int]$value) }
    for ($row = $height - 1; $row -ge 0; $row--) { $writer.Write($pixels, $row * $data.Stride, $width * 4) }
    $writer.Close()
    $bitmap.Dispose()
}
