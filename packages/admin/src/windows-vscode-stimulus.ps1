$ErrorActionPreference = 'Stop'
$RunId = $env:TERMINFO_RUN_ID
$RunDirectory = $env:TERMINFO_EDITOR_RUN_DIRECTORY
if ($RunId -cnotmatch '^[a-f0-9]{32}$' -or -not [System.IO.Path]::IsPathRooted($RunDirectory)) {
    throw 'VS Code PowerShell requires a Terminfo run id and an absolute run directory'
}

function Write-Marker([System.ConsoleColor] $Color) {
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
    } | ConvertTo-Json -Compress
    [System.IO.File]::WriteAllText("$file.tmp", $body)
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
