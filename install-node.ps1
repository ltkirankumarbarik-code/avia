<#
install-node.ps1
Attempts to install Node.js LTS on Windows using winget or Chocolatey.
If neither package manager is present the script opens the Node.js download page.
Run this script from the project root in an elevated PowerShell prompt:

    .\install-node.ps1
#>

function Is-Administrator {
    $current = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($current)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

# Elevate if not admin
if (-not (Is-Administrator)) {
    Write-Host "Elevation required. Re-launching as administrator..." -ForegroundColor Yellow
    Start-Process -FilePath "powershell" -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`"" -Verb RunAs
    exit
}

Write-Host "Running as administrator." -ForegroundColor Green

# Prefer winget
if (Get-Command winget -ErrorAction SilentlyContinue) {
    Write-Host "Found winget — installing Node.js LTS via winget..." -ForegroundColor Cyan
    try {
        winget install --id OpenJS.NodeJS.LTS -e --silent --accept-source-agreements --accept-package-agreements
        Write-Host "Node.js installation (winget) finished." -ForegroundColor Green
    } catch {
        Write-Host "winget installation failed: $_" -ForegroundColor Red
        exit 1
    }
    exit 0
}

# Fallback to Chocolatey
if (Get-Command choco -ErrorAction SilentlyContinue) {
    Write-Host "Found Chocolatey — installing Node.js LTS via choco..." -ForegroundColor Cyan
    try {
        choco install nodejs-lts -y
        Write-Host "Node.js installation (choco) finished." -ForegroundColor Green
    } catch {
        Write-Host "choco installation failed: $_" -ForegroundColor Red
        exit 1
    }
    exit 0
}

# Neither package manager found — open download page
Write-Host "No winget or Chocolatey found. Opening Node.js download page in your browser..." -ForegroundColor Yellow
Start-Process "https://nodejs.org/en/download/"
Write-Host "After installing Node.js manually, re-run the project's run-dev.ps1 to start the server." -ForegroundColor Cyan
exit 0
