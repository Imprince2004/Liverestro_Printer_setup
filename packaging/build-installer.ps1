# Build script for PrinterBridgeSetup.exe and components
$ErrorActionPreference = "Stop"

$csc = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path $csc)) {
    $csc = "C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe"
}

$pkgDir = $PSScriptRoot
if (-not $pkgDir) { $pkgDir = (Get-Location).Path }

Write-Host "Compiling in directory: $pkgDir"

# 1. Compile PrinterBridgeService.exe
Write-Host "1. Compiling PrinterBridgeService.exe..."
$srvOut = Join-Path $pkgDir "PrinterBridgeService.exe"
$srvSrc = Join-Path $pkgDir "PrinterBridgeService.cs"
& $csc "/target:exe" "/out:$srvOut" "/r:System.ServiceProcess.dll,System.Configuration.Install.dll" "$srvSrc"
if ($LASTEXITCODE -ne 0) { throw "Failed to compile PrinterBridgeService.exe" }

# 2. Compile Uninstall.exe
Write-Host "2. Compiling Uninstall.exe..."
$uninstOut = Join-Path $pkgDir "Uninstall.exe"
$uninstMan = Join-Path $pkgDir "Uninstall.exe.manifest"
$uninstSrc = Join-Path $pkgDir "Uninstall.cs"
& $csc "/target:winexe" "/out:$uninstOut" "/win32manifest:$uninstMan" "/r:System.Windows.Forms.dll,System.Drawing.dll,System.ServiceProcess.dll" "$uninstSrc"
if ($LASTEXITCODE -ne 0) { throw "Failed to compile Uninstall.exe" }

# 3. Zip node_modules if needed
$nodeModulesDir = Join-Path $pkgDir "node_modules"
$nodeModulesZip = Join-Path $pkgDir "node_modules.zip"
if (Test-Path $nodeModulesDir) {
    Write-Host "3. Creating node_modules.zip..."
    if (Test-Path $nodeModulesZip) { Remove-Item $nodeModulesZip -Force }
    Compress-Archive -Path $nodeModulesDir -DestinationPath $nodeModulesZip -Force
}

# 4. Compile PrinterBridgeSetup.exe with all embedded resources
Write-Host "4. Compiling PrinterBridgeSetup.exe..."
$setupOut = Join-Path $pkgDir "PrinterBridgeSetup.exe"
$setupMan = Join-Path $pkgDir "PrinterBridgeSetup.exe.manifest"
$setupSrc = Join-Path $pkgDir "PrinterBridgeSetup.cs"

$rNode = "node.exe," + (Join-Path $pkgDir "node.exe")
$rWorker = "print-worker-restaurant.js," + (Join-Path $pkgDir "print-worker-restaurant.js")
$rPs = "raw-print.ps1," + (Join-Path $pkgDir "raw-print.ps1")
$rSrv = "PrinterBridgeService.exe," + (Join-Path $pkgDir "PrinterBridgeService.exe")
$rUninst = "Uninstall.exe," + (Join-Path $pkgDir "Uninstall.exe")
$rZip = "node_modules.zip," + (Join-Path $pkgDir "node_modules.zip")

$nodeRes = (Join-Path $pkgDir 'node.exe') + ',node.exe'
$workerRes = (Join-Path $pkgDir 'print-worker-restaurant.js') + ',print-worker-restaurant.js'
$psRes = (Join-Path $pkgDir 'raw-print.ps1') + ',raw-print.ps1'
$srvRes = (Join-Path $pkgDir 'PrinterBridgeService.exe') + ',PrinterBridgeService.exe'
$uninstRes = (Join-Path $pkgDir 'Uninstall.exe') + ',Uninstall.exe'
$zipRes = (Join-Path $pkgDir 'node_modules.zip') + ',node_modules.zip'

& $csc "/target:winexe" "/out:$setupOut" `
  "/win32manifest:$setupMan" `
  "/r:System.Windows.Forms.dll,System.Drawing.dll,System.IO.Compression.dll,System.IO.Compression.FileSystem.dll,System.ServiceProcess.dll" `
  "/resource:$nodeRes" `
  "/resource:$workerRes" `
  "/resource:$psRes" `
  "/resource:$srvRes" `
  "/resource:$uninstRes" `
  "/resource:$zipRes" `
  "$setupSrc"

if ($LASTEXITCODE -ne 0) { throw "Failed to compile PrinterBridgeSetup.exe" }

Write-Host "PrinterBridgeSetup.exe built successfully!"

# Also copy to workspace root
Copy-Item $setupOut (Join-Path $pkgDir "..\PrinterBridgeSetup.exe") -Force -ErrorAction SilentlyContinue
Write-Host "Copied PrinterBridgeSetup.exe to workspace root."
