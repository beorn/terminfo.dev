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
