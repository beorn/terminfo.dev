$ErrorActionPreference = 'Stop'

function Write-Stage([string] $Stage) {
    [Console]::WriteLine("$([DateTime]::UtcNow.ToString('o')) $Stage")
}

function Write-Receipt([string] $Name) {
    $file = Join-Path (Get-Location).Path "$Name.json"
    [System.IO.File]::WriteAllText("$file.tmp", '{}')
    [System.IO.File]::Move("$file.tmp", $file)
}

Write-Stage 'started'
Add-Type -AssemblyName System.Drawing
Write-Stage 'drawing-loaded'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class FrameCapture {
    [DllImport("user32.dll", SetLastError = true)]
    public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
}
'@
Write-Stage 'dpi-interoperability-loaded'
if ([FrameCapture]::SetThreadDpiAwarenessContext([IntPtr](-4)) -eq [IntPtr]::Zero) {
    throw 'The screen capture process could not select physical desktop coordinates'
}
$x, $y, $w, $h = $env:TERMINFO_FRAME_RECT.Split(',') | ForEach-Object { [int]$_ }
Write-Stage 'ready'
Write-Receipt 'capture-ready'

while ($null -ne ($line = [Console]::ReadLine())) {
    $request = $line | ConvertFrom-Json
    $id = $request.id
    if ($id -cnotmatch '^[a-f0-9-]{36}$' -or -not [System.IO.Path]::IsPathRooted($request.file)) {
        throw 'A capture request requires an id and an absolute PNG path'
    }
    Write-Stage "$id bitmap-start"
    $bitmap = [System.Drawing.Bitmap]::new($w, $h, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
    try {
        $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
        try {
            Write-Stage "$id copy-start"
            $graphics.CopyFromScreen($x, $y, 0, 0, $bitmap.Size)
            Write-Stage "$id save-start"
            $bitmap.Save($request.file, [System.Drawing.Imaging.ImageFormat]::Png)
        } finally {
            $graphics.Dispose()
        }
    } finally {
        $bitmap.Dispose()
    }
    Write-Stage "$id saved"
    Write-Receipt "capture-$id"
}
