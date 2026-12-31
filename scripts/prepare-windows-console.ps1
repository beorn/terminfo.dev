# What Windows itself needs before a classic console opens for its tests. The Windows job runs this right after its first
# sample. Which tests need what is decided here, so a new one changes only this file. The collector checks each of these
# again and refuses the test if it isn't so. Plain ASCII only: Windows PowerShell reads a file without a mark as ANSI.
param(
  [Parameter(Mandatory)] [string] $App,
  [Parameter(Mandatory)] [bool] $ConsoleInput,
  [Parameter(Mandatory)] [bool] $ConsoleClipboard,
  # The job's probe_ids as they came, a JSON list or null for all tests.
  [Parameter(Mandatory)] [string] $ProbeIds
)
$ErrorActionPreference = 'Stop'
if ($App -cne 'conhost') { return }
$tests = ConvertFrom-Json $ProbeIds

# A fresh machine may already hold something. From here on the collector refuses whatever it didn't put there itself.
if ($ConsoleClipboard) {
  # .NET's Clipboard.Clear() leaves an empty data object there, and the collector refuses that. So ask Windows itself.
  Add-Type -Namespace Win32 -Name Clipboard -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool OpenClipboard(IntPtr owner);
[DllImport("user32.dll")] public static extern bool EmptyClipboard();
[DllImport("user32.dll")] public static extern bool CloseClipboard();
[DllImport("user32.dll")] public static extern int CountClipboardFormats();
'@
  $opened = $false
  for ($try = 0; -not $opened -and $try -lt 20; $try++) {
    $opened = [Win32.Clipboard]::OpenClipboard([IntPtr]::Zero)
    if (-not $opened) { Start-Sleep -Milliseconds 100 }
  }
  if (-not $opened) { throw 'The clipboard could not be opened' }
  try {
    if (-not [Win32.Clipboard]::EmptyClipboard()) { throw 'The clipboard could not be emptied' }
  } finally {
    [void][Win32.Clipboard]::CloseClipboard()
  }
  if ([Win32.Clipboard]::CountClipboardFormats() -ne 0) { throw 'The clipboard is not empty after it was emptied' }
  Write-Output 'The clipboard was emptied'
}

# The console reads this switch when its window is created, and keeps blinking text still while it is off.
if ($ConsoleInput -and $tests -ccontains 'sgr.blink') {
  Add-Type -Namespace Win32 -Name Animation -MemberDefinition @'
[DllImport("user32.dll", EntryPoint = "SystemParametersInfoW")] public static extern bool Read(uint action, uint size, out bool on, uint notify);
[DllImport("user32.dll", EntryPoint = "SystemParametersInfoW")] public static extern bool Write(uint action, uint size, IntPtr on, uint notify);
'@
  $found = $false
  if (-not [Win32.Animation]::Read(0x1042, 0, [ref]$found, 0)) { throw 'The animation effects could not be read' }
  if (-not $found -and -not [Win32.Animation]::Write(0x1043, 0, [IntPtr]1, 2)) { throw 'The animation effects could not be switched on' }
  "TERMINFO_ANIMATION_EFFECTS_FOUND=$($found.ToString().ToLower())" | Out-File -FilePath $env:GITHUB_ENV -Encoding utf8 -Append
  Write-Output "The animation effects are on; found on: $found"
}

# JetBrains Mono 2.304 for the single-row font-ligatures run only, on GitHub's throwaway Windows runner only.
if ($env:GITHUB_ACTIONS -ceq 'true' -and $env:RUNNER_ENVIRONMENT -ceq 'github-hosted' -and $null -ne $tests -and @($tests).Count -eq 1 -and @($tests)[0] -ceq 'extensions.font-ligatures') {
  $zipUrl = 'https://github.com/JetBrains/JetBrainsMono/releases/download/v2.304/JetBrainsMono-2.304.zip'
  $expectedZipSha = '6f6376c6ed2960ea8a963cd7387ec9d76e3f629125bc33d1fdcd7eb7012f7bbf'
  $fontDir = Join-Path $env:RUNNER_TEMP 'ligature-font'
  $zipPath = Join-Path $env:RUNNER_TEMP 'JetBrainsMono-2.304.zip'
  $unpackDir = Join-Path $env:RUNNER_TEMP 'ligature-font-unpack'
  New-Item -ItemType Directory -Path $fontDir -Force | Out-Null
  Invoke-WebRequest -Uri $zipUrl -OutFile $zipPath -UseBasicParsing
  $actualZipSha = (Get-FileHash -Algorithm SHA256 -LiteralPath $zipPath).Hash.ToLowerInvariant()
  if ($actualZipSha -cne $expectedZipSha) {
    throw "JetBrainsMono-2.304.zip SHA-256 mismatch: expected $expectedZipSha, got $actualZipSha"
  }
  Expand-Archive -LiteralPath $zipPath -DestinationPath $unpackDir -Force
  Remove-Item -LiteralPath $zipPath -Force
  $extractedTtf = Join-Path $unpackDir 'fonts\ttf\JetBrainsMono-Regular.ttf'
  if (-not (Test-Path -LiteralPath $extractedTtf -PathType Leaf)) {
    throw "Extracted JetBrainsMono-Regular.ttf missing at $extractedTtf"
  }
  $ttfPath = Join-Path $fontDir 'JetBrainsMono-Regular.ttf'
  Copy-Item -LiteralPath $extractedTtf -Destination $ttfPath -Force
  Remove-Item -LiteralPath $unpackDir -Recurse -Force
  $ttfSha = (Get-FileHash -Algorithm SHA256 -LiteralPath $ttfPath).Hash.ToLowerInvariant()

  $systemTtf = 'C:\Windows\Fonts\JetBrainsMono-Regular.ttf'
  Copy-Item -LiteralPath $ttfPath -Destination $systemTtf -Force
  Set-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts' -Name 'JetBrains Mono (TrueType)' -Value 'JetBrainsMono-Regular.ttf' -Type String
  Add-Type -Namespace Win32 -Name FontInstall -MemberDefinition @'
[DllImport("gdi32.dll", CharSet = CharSet.Unicode)] public static extern int AddFontResourceW(string path);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessageTimeoutW(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam, uint flags, uint timeout, out IntPtr result);
'@
  if ([Win32.FontInstall]::AddFontResourceW($systemTtf) -le 0) {
    throw "AddFontResourceW failed for $systemTtf"
  }
  $broadcastResult = [IntPtr]::Zero
  [void][Win32.FontInstall]::SendMessageTimeoutW([IntPtr]0xffff, 0x001D, [IntPtr]::Zero, [IntPtr]::Zero, 2, 5000, [ref]$broadcastResult)

  $ttKey = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Console\TrueTypeFont'
  $ttProps = Get-ItemProperty -Path $ttKey
  $alreadyListed = $false
  foreach ($prop in $ttProps.PSObject.Properties) {
    if ($prop.Name -cmatch '^0+$' -and $prop.Value -ceq 'JetBrains Mono') { $alreadyListed = $true }
  }
  if (-not $alreadyListed) {
    $slot = '0'
    while ($null -ne $ttProps.PSObject.Properties[$slot]) { $slot += '0' }
    Set-ItemProperty -Path $ttKey -Name $slot -Value 'JetBrains Mono' -Type String
  }

  if (-not (Test-Path -LiteralPath 'HKCU:\Console')) { New-Item -Path 'HKCU:\Console' -Force | Out-Null }
  $consoleKeys = @('HKCU:\Console')
  foreach ($sub in (Get-ChildItem -Path 'HKCU:\Console' -ErrorAction SilentlyContinue)) {
    if ($sub.PSChildName -ilike '*powershell*') { $consoleKeys += $sub.PSPath }
  }
  foreach ($key in $consoleKeys) {
    $before = Get-ItemProperty -Path $key -ErrorAction SilentlyContinue
    foreach ($name in @('FaceName', 'FontFamily', 'FontSize', 'FontWeight')) {
      $val = if ($null -ne $before -and $null -ne $before.PSObject.Properties[$name]) { $before.$name } else { 'not set' }
      Write-Output "$key $name before: $val"
    }
    Set-ItemProperty -Path $key -Name 'FaceName' -Value 'JetBrains Mono' -Type String
    Set-ItemProperty -Path $key -Name 'FontFamily' -Value 54 -Type DWord
    Set-ItemProperty -Path $key -Name 'FontSize' -Value 0x00100000 -Type DWord
    Set-ItemProperty -Path $key -Name 'FontWeight' -Value 400 -Type DWord
  }

  @(
    'TERMINFO_LIGATURE_FONT_FAMILY=JetBrains Mono'
    "TERMINFO_LIGATURE_FONT_TTF=$ttfPath"
    "TERMINFO_LIGATURE_FONT_SHA256=$ttfSha"
  ) | Out-File -FilePath $env:GITHUB_ENV -Encoding utf8 -Append
  Write-Output "JetBrains Mono 2.304 installed for conhost font-ligatures (ttf sha256: $ttfSha)"
}
