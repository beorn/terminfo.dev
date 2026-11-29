$ErrorActionPreference = 'Stop'
$RunId = $env:TERMINFO_RUN_ID
$RunDirectory = $env:TERMINFO_EDITOR_RUN_DIRECTORY
$ConEmu = $env:TERMINFO_QUALIFICATION_APP -ceq 'conemu'
if ($RunId -cnotmatch '^[a-f0-9]{32}$' -or -not [System.IO.Path]::IsPathRooted($RunDirectory)) {
    throw 'The qualification PowerShell requires a Terminfo run id and an absolute run directory'
}

function Write-Marker([System.ConsoleColor] $Color) {
    if ($ConEmu) {
        $Escape = [char]27
        $Rgb = if ($Color -eq [System.ConsoleColor]::DarkMagenta) { '163;35;84' } else { '24;136;71' }
        # ConEmu's bundled AnsiColors24bit.ps1 uses the bottom viewport for true color.
        $Height = [Console]::WindowHeight
        $Top = [Console]::BufferHeight - $Height
        if ($Height -lt 6 -or [Console]::WindowWidth -lt 40) {
            throw 'The ConEmu terminal viewport is too small for the marker'
        }
        [Console]::SetWindowPosition(0, $Top)
        foreach ($Row in 0..3) {
            [Console]::SetCursorPosition(0, $Top + $Row)
            Write-Host -NoNewline ("${Escape}[48;2;${Rgb}m" + (' ' * 40) + "${Escape}[0m")
        }
        [Console]::SetCursorPosition(0, $Top + 5)
        Write-Host "TERMINFO $RunId"
        return
    }
    [Console]::BackgroundColor = [System.ConsoleColor]::Black
    [Console]::Clear()
    [Console]::SetCursorPosition(0, 0)
    foreach ($row in 0..3) {
        [Console]::SetCursorPosition(0, $row)
        Write-Host (' ' * 40) -BackgroundColor $Color -NoNewline
    }
    [Console]::SetCursorPosition(0, 5)
    Write-Host "TERMINFO $RunId"
}

function Write-Receipt([string] $Phase) {
    $file = Join-Path $RunDirectory "$Phase.json"
    $body = [ordered]@{
        runId = $RunId
        pid = $PID
        phase = $Phase
        at = [DateTime]::UtcNow.ToString('o')
    }
    if ($ConEmu) {
        $body.conemu = @{
            ansi = $env:ConEmuANSI
            guiPid = $env:ConEmuPID
            hwnd = $env:ConEmuHWND
            serverPid = $env:ConEmuServerPID
            viewportTop = [Console]::WindowTop
            viewportHeight = [Console]::WindowHeight
            bufferHeight = [Console]::BufferHeight
        }
    }
    [System.IO.File]::WriteAllText("$file.tmp", ($body | ConvertTo-Json -Compress))
    [System.IO.File]::Move("$file.tmp", $file)
}

function Wait-ForSignal([string] $Name) {
    $path = Join-Path $RunDirectory $Name
    $deadline = [DateTime]::UtcNow.AddSeconds(120)
    while (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
        if ([DateTime]::UtcNow -ge $deadline) {
            throw "Timed out waiting for $Name in the owned VS Code terminal"
        }
        Start-Sleep -Milliseconds 100
    }
}

try {
    Write-Marker 'DarkMagenta'
    Write-Receipt 'before'
    Wait-ForSignal 'advance'
    Write-Marker 'DarkGreen'
    Write-Receipt 'after'
    Wait-ForSignal 'capture-complete'
} catch {
    [System.IO.File]::WriteAllText((Join-Path $RunDirectory 'shell-error.txt'), $_.ToString())
    throw
} finally {
    [Console]::ResetColor()
}
