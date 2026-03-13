param(
  [int]$Port = 3000
)

# Check for Node.js
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host "Node.js not found. Install it from https://nodejs.org/ and re-run this script." -ForegroundColor Yellow
  exit 1
}

# Move to script directory (project root)
Push-Location $PSScriptRoot

Write-Host "Installing dependencies..." -ForegroundColor Cyan
npm install

Write-Host "Starting dev server on port $Port..." -ForegroundColor Cyan
# server.ts sets PORT to 3000 by default; environment variable provided for flexibility
$env:PORT = $Port
npm run dev

Pop-Location
