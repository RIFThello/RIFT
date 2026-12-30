param(
  [switch]$NoBrowser,
  [int]$Port = 0
)

# RIFT launcher: finds Node.js, starts the server if it is not already running,
# waits for the health check, then opens the game in the default browser.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot

function Find-Node {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd -and $cmd.Source) { return $cmd.Source }
  $candidates = @()
  if ($env:USERPROFILE) {
    $candidates += (Join-Path $env:USERPROFILE '.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe')
  }
  if ($env:ProgramFiles) { $candidates += (Join-Path $env:ProgramFiles 'nodejs\node.exe') }
  if (${env:ProgramFiles(x86)}) { $candidates += (Join-Path ${env:ProgramFiles(x86)} 'nodejs\node.exe') }
  foreach ($candidate in $candidates) {
    if ($candidate -and (Test-Path -LiteralPath $candidate)) { return $candidate }
  }
  return $null
}

function Test-Rift([int]$p) {
  try {
    $health = Invoke-RestMethod -Uri "http://127.0.0.1:$p/healthz" -TimeoutSec 1
    if ($health -and $health.ok -and $health.name -eq 'RIFT') { return $true }
  } catch {
    # Nothing listening, or a different service on this port.
  }
  return $false
}

function Test-PortFree([int]$p) {
  $listener = $null
  try {
    $listener = New-Object System.Net.Sockets.TcpListener ([System.Net.IPAddress]::Loopback, $p)
    $listener.Start()
    return $true
  } catch {
    return $false
  } finally {
    if ($listener) { try { $listener.Stop() } catch {} }
  }
}

function Open-Game([int]$p) {
  $url = "http://localhost:$p"
  Write-Host ""
  Write-Host "  RIFT is ready: $url"
  Write-Host "  Keep the server window open while playing."
  Write-Host ""
  if (-not $NoBrowser) {
    try { Start-Process $url } catch { Write-Host "Open this URL manually: $url" }
  }
}

$base = 3000
if ($Port -gt 0) { $base = $Port }

# 1. If RIFT is already running, just open it.
for ($p = $base; $p -lt ($base + 12); $p++) {
  if (Test-Rift $p) {
    Write-Host "RIFT is already running on port $p."
    Open-Game $p
    exit 0
  }
}

$node = Find-Node
if (-not $node) {
  Write-Host "Node.js 20+ was not found."
  Write-Host "Install Node.js from https://nodejs.org/ and run start-game.cmd again."
  exit 1
}

# 2. Pick a free port, preferring 3000 (or -Port).
$chosen = 0
for ($p = $base; $p -lt ($base + 12); $p++) {
  if (Test-PortFree $p) { $chosen = $p; break }
}
if ($chosen -eq 0) {
  Write-Host "No free port found between $base and $($base + 11)."
  exit 1
}

# 3. Start the server in its own window so it keeps running independently.
$env:PORT = [string]$chosen
$env:HOST = '0.0.0.0'
$server = Start-Process -FilePath $node -ArgumentList @('server/index.js') -WorkingDirectory $root -PassThru

# 4. Wait for the health check.
$ready = $false
for ($i = 0; $i -lt 60; $i++) {
  Start-Sleep -Milliseconds 200
  if ($server.HasExited) { break }
  if (Test-Rift $chosen) { $ready = $true; break }
}
if (-not $ready) {
  Write-Host "The server did not become ready on port $chosen. Check the server window for details."
  exit 1
}

Open-Game $chosen
exit 0
