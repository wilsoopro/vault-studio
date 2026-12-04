<#
  Vault Studio one-click setup for Windows (run by INSTALL.cmd).

  1. Checks for Node.js 22+. If missing, offers to install Node.js LTS with
     winget (asks first; nothing is installed without a Y).
  2. Installs the pinned dependencies (npm ci) when node_modules is missing.
  3. Builds the UI when dist/ is missing.
  4. Adds "Vault Studio" shortcuts to the Desktop and Start menu.
  5. Opens Studio.

  Flags (for testing): -NoShortcut, -NoLaunch, -Yes (answer yes to the Node prompt).
  Re-running is safe: finished steps are skipped.
#>
param([switch]$NoShortcut, [switch]$NoLaunch, [switch]$Yes)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

function Step($n, $text) { Write-Host "`n[$n/5] $text" -ForegroundColor Cyan }
function Fail($text) { Write-Host "`n$text" -ForegroundColor Red; exit 1 }

Step 1 'Checking Node.js'
$node = Get-Command node -ErrorAction SilentlyContinue
$major = 0
if ($node) {
  $ver = (& node --version) -replace '^v', ''
  $major = [int]($ver.Split('.')[0])
}
if ($major -lt 22) {
  Write-Host 'Vault Studio needs Node.js 22 or newer.'
  $winget = Get-Command winget -ErrorAction SilentlyContinue
  if (-not $winget) { Fail 'Install Node.js LTS from https://nodejs.org/ then double-click INSTALL.cmd again.' }
  $answer = if ($Yes) { 'Y' } else { Read-Host 'Install Node.js LTS now with winget? [Y/N]' }
  if ($answer -notmatch '^[Yy]') { Fail 'Setup stopped. Install Node.js LTS from https://nodejs.org/ and run INSTALL.cmd again.' }
  & winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
  if ($LASTEXITCODE -ne 0) { Fail 'Node.js did not install. Install it from https://nodejs.org/ and run INSTALL.cmd again.' }
  # winget updates PATH for new windows only; pick it up here too.
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Fail 'Node.js installed. Close this window and double-click INSTALL.cmd again to finish.' }
}
Write-Host "Node.js $(& node --version) found."

Step 2 'Installing dependencies (a few minutes the first time)'
if (Test-Path (Join-Path $root 'node_modules\tsx\dist\cli.mjs')) { Write-Host 'Already installed.' }
else {
  & npm ci --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { Fail 'npm ci failed. If it mentions E401 or a registry, your npm points at a company mirror; ask IT, then run INSTALL.cmd again.' }
}

Step 3 'Preparing the app'
if (Test-Path (Join-Path $root 'dist\index.html')) { Write-Host 'Already built.' }
else {
  & npm run build:web
  if ($LASTEXITCODE -ne 0) { Fail 'The build failed. Send the text above to support.' }
}

Step 4 'Adding shortcuts'
if ($NoShortcut) { Write-Host 'Skipped (-NoShortcut).' }
else {
  $target = Join-Path $root 'START-DESKTOP.cmd'
  $shell = New-Object -ComObject WScript.Shell
  $places = @([Environment]::GetFolderPath('Desktop'), (Join-Path ([Environment]::GetFolderPath('Programs')) ''))
  foreach ($dir in $places) {
    $lnk = $shell.CreateShortcut((Join-Path $dir 'Vault Studio.lnk'))
    $lnk.TargetPath = $target
    $lnk.WorkingDirectory = $root
    $lnk.WindowStyle = 7  # minimised: the server window stays out of the way
    $lnk.Description = 'Open Vault Studio'
    $lnk.Save()
  }
  Write-Host 'Desktop and Start menu shortcuts: "Vault Studio".'
}

Step 5 'Opening Vault Studio'
if ($NoLaunch) { Write-Host 'Skipped (-NoLaunch).' }
else { Start-Process -FilePath (Join-Path $root 'START-DESKTOP.cmd') -WorkingDirectory $root -WindowStyle Minimized }

Write-Host "`nDone. Next time, double-click 'Vault Studio' on your Desktop." -ForegroundColor Green
