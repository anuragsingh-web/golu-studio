# Install or update Golu Studio on Windows (PowerShell 5.1 and later).
#
#   irm https://raw.githubusercontent.com/anuragsingh-web/golu-studio/main/scripts/install.ps1 | iex
#
# Run the same command again to update. .env, generated games and local data are kept.
# Overrides: $env:GOLU_REPO, $env:GOLU_REF (default main), $env:GOLU_HOME (default ~\GoluStudio), $env:GOLU_NO_START=1.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$Repo = if ($env:GOLU_REPO) { $env:GOLU_REPO } else { 'https://github.com/anuragsingh-web/golu-studio.git' }
$Ref = if ($env:GOLU_REF) { $env:GOLU_REF } else { 'main' }
$Dest = if ($env:GOLU_HOME) { $env:GOLU_HOME } else { Join-Path $env:USERPROFILE 'GoluStudio' }
$env:GIT_TERMINAL_PROMPT = '0'

function Say([string]$Message) { Write-Host ""; Write-Host $Message }

function Invoke-Git([string[]]$GitArgs) {
  & git @GitArgs
  if ($LASTEXITCODE -ne 0) { throw "git $($GitArgs -join ' ') failed." }
}

function Test-Node18 {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if (-not $cmd) { return $false }
  $raw = & node -p "process.versions.node"
  $major = [int]($raw.Split('.')[0])
  return $major -ge 18
}

function Ensure-Node {
  if (Test-Node18) {
    Write-Host "Node $(& node -v) is already installed."
    return
  }
  Write-Host "Node.js 18+ was not found. Trying winget (OpenJS.NodeJS.LTS)."
  $winget = Get-Command winget -ErrorAction SilentlyContinue
  if (-not $winget) {
    throw "winget is not available. Install Node.js 18+ from https://nodejs.org and run this again."
  }
  & winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
  $nodeExe = Join-Path $env:ProgramFiles 'nodejs\node.exe'
  if (Test-Path $nodeExe) {
    $env:Path = "$(Split-Path $nodeExe);$env:Path"
  }
  if (-not (Test-Node18)) {
    throw "Node was installed but this window cannot see it yet. Close PowerShell, open it again, and run the installer again."
  }
  Write-Host "Installed $(& node -v)."
}

function Copy-Tree([string]$From, [string]$To) {
  if (-not (Test-Path $From)) { return }
  $parent = Split-Path $To -Parent
  if ($parent -and -not (Test-Path $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
  if (Test-Path $To) { Remove-Item -Recurse -Force $To }
  Copy-Item -Recurse -Force $From $To
}

function Preserve-Local([string]$Bucket) {
  $rels = @('.env', 'games', 'data\icons', 'data\ideas', 'data\cache', 'data\rated-games', 'data\rated_games.json', 'data\install.json')
  foreach ($rel in $rels) {
    $src = Join-Path $Dest $rel
    if (Test-Path $src) { Copy-Tree $src (Join-Path $Bucket $rel) }
  }
}

function Restore-Local([string]$Bucket) {
  if (-not (Test-Path $Bucket)) { return }
  $rels = @('.env', 'games', 'data\icons', 'data\ideas', 'data\cache', 'data\rated-games', 'data\rated_games.json', 'data\install.json')
  foreach ($rel in $rels) {
    $src = Join-Path $Bucket $rel
    if (Test-Path $src) { Copy-Tree $src (Join-Path $Dest $rel) }
  }
}

function Get-TarballUrl {
  $slug = $Repo -replace '\.git$', ''
  $slug = $slug -replace '^https://github.com/', ''
  $slug = $slug -replace '^http://github.com/', ''
  return "https://codeload.github.com/$slug/tar.gz/refs/heads/$Ref"
}

function Install-Tarball {
  $url = Get-TarballUrl
  Say "Downloading $url"
  $tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("golu-" + [guid]::NewGuid().ToString('n'))
  New-Item -ItemType Directory -Force -Path $tmp | Out-Null
  $archive = Join-Path $tmp 'src.tar.gz'
  Invoke-WebRequest -Uri $url -OutFile $archive -UseBasicParsing
  tar -xzf $archive -C $tmp
  $src = Get-ChildItem $tmp -Directory | Select-Object -First 1
  if (-not $src) { throw "The download did not contain the app." }
  if (-not (Test-Path $Dest)) { New-Item -ItemType Directory -Force -Path $Dest | Out-Null }
  Get-ChildItem $Dest -Force | Where-Object { $_.Name -ne '.env' } | Remove-Item -Recurse -Force
  Get-ChildItem -Force $src.FullName | ForEach-Object { Copy-Item -Recurse -Force $_.FullName -Destination $Dest }
  Remove-Item -Recurse -Force $tmp
}

function Install-Source {
  $hasGit = [bool](Get-Command git -ErrorAction SilentlyContinue)
  $bucket = Join-Path ([System.IO.Path]::GetTempPath()) ("golu-keep-" + [guid]::NewGuid().ToString('n'))
  if (Test-Path (Join-Path $Dest '.git')) {
    Say "Updating the existing install in $Dest"
    New-Item -ItemType Directory -Force -Path $bucket | Out-Null
    Preserve-Local $bucket
    Invoke-Git @('-C', $Dest, 'remote', 'set-url', 'origin', $Repo)
    Invoke-Git @('-C', $Dest, 'fetch', '--depth', '1', 'origin', "refs/heads/${Ref}:refs/remotes/origin/${Ref}")
    Invoke-Git @('-C', $Dest, 'checkout', '-B', $Ref, "refs/remotes/origin/${Ref}")
    Invoke-Git @('-C', $Dest, 'reset', '--hard', "refs/remotes/origin/${Ref}")
    Restore-Local $bucket
    Remove-Item -Recurse -Force $bucket
    return
  }
  if ((Test-Path $Dest) -and (Get-ChildItem $Dest -Force | Select-Object -First 1)) {
    if (-not $hasGit) {
      Say "Updating files in $Dest (git is not installed, using a tarball)"
      New-Item -ItemType Directory -Force -Path $bucket | Out-Null
      Preserve-Local $bucket
      Install-Tarball
      Restore-Local $bucket
      Remove-Item -Recurse -Force $bucket
      return
    }
  }
  if (-not $hasGit) {
    Say "git is not installed. Downloading a tarball of $Ref."
    Install-Tarball
    return
  }
  Say "Downloading Golu Studio ($Ref) into $Dest"
  if (Test-Path $Dest) { Remove-Item -Recurse -Force $Dest }
  Invoke-Git @('clone', '--depth', '1', '--branch', $Ref, '--single-branch', $Repo, $Dest)
}

function Write-Launcher {
  $cmd = Join-Path $Dest 'Golu Studio.cmd'
  @(
    '@echo off'
    'cd /d "%~dp0"'
    'where node >nul 2>&1'
    'if errorlevel 1 ('
    '  echo Node.js was not found. Install Node 18+ from https://nodejs.org and run this again.'
    '  pause'
    '  exit /b 1'
    ')'
    'npm start'
  ) | Set-Content -Path $cmd -Encoding ASCII
  try {
    $desk = [Environment]::GetFolderPath('Desktop')
    if ($desk) {
      $shell = New-Object -ComObject WScript.Shell
      $lnk = $shell.CreateShortcut((Join-Path $desk 'Golu Studio.lnk'))
      $lnk.TargetPath = $cmd
      $lnk.WorkingDirectory = $Dest
      $lnk.Description = 'Start Golu Studio'
      $lnk.Save()
      Write-Host "Desktop shortcut: Golu Studio"
    }
  } catch {
    Write-Host "Could not create a Desktop shortcut. Start the app with: $cmd"
  }
}

function Write-InstallMark {
  $mark = Join-Path $Dest 'data\install.json'
  if (Test-Path $mark) { return }
  New-Item -ItemType Directory -Force -Path (Join-Path $Dest 'data') | Out-Null
  $json = @{ mode = 'teammate'; setupComplete = $false; installedAt = (Get-Date).ToUniversalTime().ToString('o') } | ConvertTo-Json
  $utf8 = New-Object System.Text.UTF8Encoding $false
  [System.IO.File]::WriteAllText($mark, $json.Trim() + "`n", $utf8)
}

function Test-Chrome {
  Push-Location $Dest
  try {
    $found = & node -e "process.stdout.write(require('./lib/browser').chromePath()||'')"
  } finally { Pop-Location }
  if ($found) {
    Write-Host "Chrome found: $found"
  } else {
    Write-Host ""
    Write-Host "Chrome or Chromium was not found."
    Write-Host "Golu uses it to record mockup GIFs and to check the playable games it writes."
    Write-Host "Install Google Chrome (https://www.google.com/chrome/) or Microsoft Edge, then start Golu again."
    Write-Host "You can still open the shelf and pick an AI without it."
    Write-Host "If Chrome is installed somewhere else, set CHROME_PATH in $Dest\.env."
    Write-Host ""
  }
}

Say "Golu Studio installer"
Ensure-Node
Install-Source
Say "Installing dependencies (npm install)"
Push-Location $Dest
try { & npm install --no-audit --no-fund } finally { Pop-Location }
if ($LASTEXITCODE -ne 0) { throw "npm install failed." }
Write-InstallMark
Write-Launcher
Test-Chrome
Say "Fetching store icons in the background (the shelf still works if some are missing)"
Start-Process -FilePath node -ArgumentList 'scripts/fetch-icons.js' -WorkingDirectory $Dest -WindowStyle Hidden
Write-Host "Start Golu again later with the Desktop shortcut, or:"
Write-Host "  $(Join-Path $Dest 'Golu Studio.cmd')"
if ($env:GOLU_NO_START -eq '1') {
  Say "Install finished. GOLU_NO_START=1, so the app was not started."
  return
}
try {
  $health = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:5173/health' -TimeoutSec 3
  if ($health.StatusCode -eq 200) {
    Say "Golu Studio is already running at http://localhost:5173"
    Start-Process 'http://localhost:5173'
    return
  }
} catch { }
Say "Starting Golu Studio at http://localhost:5173"
Push-Location $Dest
try { & npm start } finally { Pop-Location }
