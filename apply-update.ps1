# Elevate script if not running as Administrator
if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    try {
        Start-Process powershell.exe -Verb RunAs -ArgumentList "-ExecutionPolicy Bypass -NoProfile -File `"$PSCommandPath`""
    } catch {
        Write-Host "Please right-click apply-update.bat and select 'Run as administrator'." -ForegroundColor Red
    }
    exit
}

Write-Host "==============================================" -ForegroundColor Cyan
Write-Host "  Applying Take Away / Delivery & KOT Fix     " -ForegroundColor Cyan
Write-Host "==============================================" -ForegroundColor Cyan

$serviceName = "PrinterBridge"
$targetDir = "C:\Program Files\Printer Bridge"
$sourceDir = "D:\Prince\Printersetup"

# 1. Stop Service
Write-Host "`n1. Stopping $serviceName service..." -ForegroundColor Yellow
try {
    Stop-Service -Name $serviceName -Force -ErrorAction Stop
    Start-Sleep -Seconds 2
    Write-Host "   Service stopped successfully." -ForegroundColor Green
} catch {
    Write-Host "   Warning: Could not stop service or service was not running: $($_.Exception.Message)" -ForegroundColor Gray
}

# Also ensure any lingering node processes from the service folder are terminated
try {
    Get-Process -Name "node" -ErrorAction SilentlyContinue | Where-Object {
        $_.Path -and $_.Path.StartsWith($targetDir, [System.StringComparison]::OrdinalIgnoreCase)
    } | Stop-Process -Force -ErrorAction SilentlyContinue
} catch {}

# 2. Copy updated worker & print scripts
Write-Host "`n2. Copying updated print worker and print scripts..." -ForegroundColor Yellow
Copy-Item "$sourceDir\print-worker-restaurant.js" "$targetDir\print-worker-restaurant.js" -Force
Copy-Item "$sourceDir\raw-print.ps1" "$targetDir\raw-print.ps1" -Force
Copy-Item "$sourceDir\print-worker-config.json" "$targetDir\print-worker-config.json" -Force
Write-Host "   Files copied to $targetDir." -ForegroundColor Green

# 3. Clean cache in ProgramData
Write-Host "`n3. Resetting table cache..." -ForegroundColor Yellow
$programDataDir = "C:\ProgramData\PrinterBridge"
if (Test-Path "$programDataDir\.recent_tables.json") {
    $cleanCache = '{ "byOrder": {}, "byToken": {}, "byItems": {}, "byHall": {} }'
    Set-Content -Path "$programDataDir\.recent_tables.json" -Value $cleanCache -Encoding UTF8
    Write-Host "   Cache reset to empty state." -ForegroundColor Green
}

# 4. Start Service
Write-Host "`n4. Starting $serviceName service..." -ForegroundColor Yellow
try {
    Start-Service -Name $serviceName -ErrorAction Stop
    Start-Sleep -Seconds 2
    Write-Host "   Service started successfully!" -ForegroundColor Green
} catch {
    Write-Host "   Error starting service: $($_.Exception.Message)" -ForegroundColor Red
}

# 5. Verify status
$svc = Get-Service -Name $serviceName -ErrorAction SilentlyContinue
Write-Host "`nService Status: " -NoNewline
if ($svc -and $svc.Status -eq 'Running') {
    Write-Host "$($svc.Status)" -ForegroundColor Green
} else {
    Write-Host "$($svc.Status)" -ForegroundColor Red
}

$hashSource = (Get-FileHash "$sourceDir\print-worker-restaurant.js").Hash
$hashTarget = (Get-FileHash "$targetDir\print-worker-restaurant.js").Hash

Write-Host "Source Hash: $hashSource"
Write-Host "Target Hash: $hashTarget"
if ($hashSource -eq $hashTarget) {
    Write-Host "`n[SUCCESS] Update successfully applied to Printer Bridge Service!" -ForegroundColor Green
} else {
    Write-Host "`n[WARNING] Hash mismatch, please re-run." -ForegroundColor Red
}

Write-Host "`nPress any key to exit..."
[void][System.Console]::ReadKey()
