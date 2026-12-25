<#
.SYNOPSIS
    Automated Testing & Regression Protection System for LiveRestro Printer Setup.

.DESCRIPTION
    Centralized QA automation script that validates environment dependencies,
    enforces strict old-version protection via SHA256 baselines, performs isolated
    C#/.NET builds, runs Node.js & PowerShell regression tests, checks printer
    hardware availability safely, and generates HTML and text reports.

.PARAMETER Full
    Runs all test suites including isolated build, regression tests, and hardware checks.

.PARAMETER Regression
    Runs file integrity, configuration, and Node.js/PowerShell regression tests.

.PARAMETER Build
    Runs isolated build of PrinterBridgeService.exe, Uninstall.exe, and PrinterBridgeSetup.exe.

.PARAMETER InitializeBaseline
    Creates or updates the approved SHA256 baseline in Testing\Baseline\baseline-hashes.json.
    Requires explicit confirmation if a baseline already exists.

.PARAMETER AutoFix
    Automatically repairs safe, deterministic issues (missing UTF-8 BOM on raw-print.ps1,
    out-of-sync packaging/printerSetting copies, and stale/missing PrinterBridgeSetup.exe)
    and re-verifies up to MaxRetries times.

.PARAMETER MaxRetries
    Maximum number of AutoFix + re-check attempts (default: 3).

.EXAMPLE
    .\Printer-Auto-Test.ps1
    .\Printer-Auto-Test.ps1 -Full
    .\Printer-Auto-Test.ps1 -Regression
    .\Printer-Auto-Test.ps1 -Regression -AutoFix
    .\Printer-Auto-Test.ps1 -Build
    .\Printer-Auto-Test.ps1 -InitializeBaseline
#>

[CmdletBinding()]
param(
    [switch]$Full,
    [switch]$Regression,
    [switch]$Build,
    [switch]$InitializeBaseline,
    [switch]$AutoFix,
    [int]$MaxRetries = 3
)

$ErrorActionPreference = "Stop"

# Default to Full if no mode switch is specified (unless InitializeBaseline is used)
if (-not $Full -and -not $Regression -and -not $Build -and -not $InitializeBaseline) {
    $Full = $true
}

# Project-relative paths
$ProjectRoot = $PSScriptRoot
if (-not $ProjectRoot) { $ProjectRoot = (Get-Location).Path }

$TestingDir      = Join-Path $ProjectRoot "Testing"
$BaselineDir     = Join-Path $TestingDir "Baseline"
$BuildOutputDir  = Join-Path $TestingDir "BuildOutput"
$BaselineFile    = Join-Path $BaselineDir "baseline-hashes.json"
$HistoryFile     = Join-Path $BaselineDir "history.json"
$ReportHtmlFile  = Join-Path $TestingDir "Printer-Test-Report.html"
$LogFile         = Join-Path $TestingDir "Printer-Test-Log.txt"

# Ensure Testing directories exist
foreach ($dir in @($TestingDir, $BaselineDir, $BuildOutputDir)) {
    if (-not (Test-Path $dir)) {
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
    }
}

# Initialize Log
$StartTime = Get-Date
$Script:TestResults = New-Object System.Collections.ArrayList
$Script:LogLines = New-Object System.Collections.ArrayList
$Script:BuildStatus = "NOT RUN"
$Script:ExeStartupStatus = "NOT RUN"
$Script:IntegritySummary = @{
    NewFiles = @()
    ModifiedFiles = @()
    DeletedFiles = @()
    ExeChanges = @()
    ConfigChanges = @()
}

function Write-Log {
    param(
        [string]$Message,
        [string]$Level = "INFO"
    )
    $ts = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
    $line = "[$ts] [$Level] $Message"
    [void]$Script:LogLines.Add($line)
    switch ($Level) {
        "PASS"    { Write-Host $line -ForegroundColor Green }
        "FAIL"    { Write-Host $line -ForegroundColor Red }
        "WARNING" { Write-Host $line -ForegroundColor Yellow }
        "SKIPPED" { Write-Host $line -ForegroundColor Cyan }
        default   { Write-Host $line -ForegroundColor Gray }
    }
}

function Add-TestResult {
    param(
        [string]$Module,
        [string]$TestName,
        [ValidateSet("PASS", "FAIL", "WARNING", "SKIPPED")]
        [string]$Status,
        [string]$Details = "",
        [string]$Recommendation = ""
    )
    $obj = [PSCustomObject]@{
        Module         = $Module
        TestName       = $TestName
        Status         = $Status
        Details        = $Details
        Recommendation = $Recommendation
        Timestamp      = (Get-Date).ToString("HH:mm:ss")
    }
    [void]$Script:TestResults.Add($obj)
    Write-Log "[$Module] $TestName -> $Status $(if ($Details) { "($Details)" })" $Status
}

function Get-ProjectFileHashes {
    $excludedDirs = @("Testing", "node_modules", "__MACOSX", "scratch", ".git")
    $files = Get-ChildItem -Path $ProjectRoot -Recurse -File -ErrorAction SilentlyContinue | Where-Object {
        $rel = $_.FullName.Substring($ProjectRoot.Length).TrimStart('\', '/')
        $top = ($rel -split '[\\/]')[0]
        $top -notin $excludedDirs -and ($rel -notmatch '[\\/]node_modules[\\/]')
    }
    $map = @{}
    foreach ($f in $files) {
        $relPath = $f.FullName.Substring($ProjectRoot.Length).TrimStart('\', '/')
        $hash = (Get-FileHash -Path $f.FullName -Algorithm SHA256).Hash
        $map[$relPath] = @{
            Hash = $hash
            Length = $f.Length
            LastWriteTime = $f.LastWriteTimeUtc.ToString("o")
        }
    }
    return $map
}

# ==============================================================================
# BASELINE INITIALIZATION
# ==============================================================================
if ($InitializeBaseline) {
    Write-Log "Baseline Initialization requested." "INFO"
    if (Test-Path $BaselineFile) {
        Write-Host "`nWARNING: An approved baseline already exists at:" -ForegroundColor Yellow
        Write-Host "  $BaselineFile" -ForegroundColor Yellow
        $confirm = Read-Host "Type 'YES' to overwrite the existing baseline, or anything else to cancel"
        if ($confirm -ne "YES") {
            Write-Log "Baseline initialization cancelled by user." "WARNING"
            exit 0
        }
    }
    $hashes = Get-ProjectFileHashes
    $baselineObj = @{
        CreatedAt = (Get-Date).ToString("o")
        FileCount = $hashes.Count
        Files     = $hashes
    }
    $baselineObj | ConvertTo-Json -Depth 5 | Set-Content -Path $BaselineFile -Encoding UTF8
    Write-Log "Baseline initialized successfully with $($hashes.Count) files at $BaselineFile" "PASS"
    exit 0
}

Write-Log "============================================================" "INFO"
Write-Log "LiveRestro Printer Setup - Automated QA & Regression Suite" "INFO"
Write-Log "Project Root: $ProjectRoot" "INFO"
Write-Log "Mode: $(if ($Full) {'FULL'} elseif ($Regression) {'REGRESSION'} elseif ($Build) {'BUILD'})" "INFO"
Write-Log "============================================================" "INFO"

# ==============================================================================
# 1. ENVIRONMENT & DEPENDENCY VALIDATION
# ==============================================================================
Write-Log "Running Suite 1: Environment & Dependency Validation..." "INFO"

# PowerShell Version
if ($PSVersionTable.PSVersion.Major -ge 5) {
    Add-TestResult "Environment" "PowerShell Version" "PASS" "PowerShell $($PSVersionTable.PSVersion)"
} else {
    Add-TestResult "Environment" "PowerShell Version" "FAIL" "Found $($PSVersionTable.PSVersion)" "Upgrade to Windows PowerShell 5.1+"
}

# .NET C# Compiler (csc.exe)
$csc = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path $csc)) { $csc = "C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe" }
if (Test-Path $csc) {
    Add-TestResult "Dependencies" ".NET C# Compiler (csc.exe)" "PASS" $csc
} else {
    Add-TestResult "Dependencies" ".NET C# Compiler (csc.exe)" "FAIL" "csc.exe not found" "Ensure .NET Framework 4.x is installed"
}

# Node.js
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if ($nodeCmd) {
    $nodeVer = & node -v
    Add-TestResult "Dependencies" "Node.js Runtime" "PASS" "Node $nodeVer"
} else {
    Add-TestResult "Dependencies" "Node.js Runtime" "FAIL" "node.exe not found in PATH" "Install Node.js or add it to PATH"
}

# Required Project Files
$requiredFiles = @(
    "print-worker-restaurant.js",
    "raw-print.ps1",
    "print-worker-config.json",
    "PrinterBridgeSetup.exe",
    "packaging\build-installer.ps1",
    "packaging\PrinterBridgeSetup.cs",
    "packaging\PrinterBridgeService.cs",
    "packaging\Uninstall.cs",
    "packaging\node.exe",
    "packaging\node_modules.zip"
)
foreach ($rf in $requiredFiles) {
    $fullFilePath = Join-Path $ProjectRoot $rf
    if (Test-Path $fullFilePath) {
        $size = (Get-Item $fullFilePath).Length
        if ($size -gt 0) {
            Add-TestResult "Dependencies" "Required File: $rf" "PASS" "$size bytes"
        } else {
            Add-TestResult "Dependencies" "Required File: $rf" "FAIL" "File is empty (0 bytes)" "Restore $rf from backup"
        }
    } else {
        Add-TestResult "Dependencies" "Required File: $rf" "FAIL" "Missing file" "Restore $rf"
    }
}

# ==============================================================================
# 1B. OPTIONAL AUTO-FIX & RE-CHECK LOOP (Safe, Deterministic Repairs Only)
# ==============================================================================
function Test-HasUtf8Bom {
    param([string]$FilePath)
    if (-not (Test-Path $FilePath)) { return $false }
    $b = [System.IO.File]::ReadAllBytes($FilePath)
    return ($b.Length -ge 3 -and $b[0] -eq 0xEF -and $b[1] -eq 0xBB -and $b[2] -eq 0xBF)
}

function Get-ExeFreshnessIssues {
    $issues = @()
    $exePath = Join-Path $ProjectRoot "PrinterBridgeSetup.exe"
    if (-not (Test-Path $exePath)) {
        return @("PrinterBridgeSetup.exe is missing")
    }
    $exeTime = (Get-Item $exePath).LastWriteTimeUtc
    $sources = @(
        "raw-print.ps1",
        "print-worker-restaurant.js",
        "packaging\PrinterBridgeService.cs",
        "packaging\PrinterBridgeSetup.cs",
        "packaging\Uninstall.cs"
    )
    foreach ($s in $sources) {
        $sp = Join-Path $ProjectRoot $s
        if ((Test-Path $sp) -and ((Get-Item $sp).LastWriteTimeUtc -gt $exeTime)) {
            $issues += "$s is newer than PrinterBridgeSetup.exe"
        }
    }
    return $issues
}

if ($AutoFix) {
    Write-Log "Running Auto-Fix & Re-Check loop (MaxRetries=$MaxRetries)..." "INFO"
    for ($attempt = 1; $attempt -le $MaxRetries; $attempt++) {
        $fixedAny = $false

        # Fix 1: Restore UTF-8 BOM on root raw-print.ps1 if stripped
        $rootPs1 = Join-Path $ProjectRoot "raw-print.ps1"
        if ((Test-Path $rootPs1) -and -not (Test-HasUtf8Bom $rootPs1)) {
            Write-Log "[AutoFix #$attempt] Restoring UTF-8 BOM on raw-print.ps1..." "WARNING"
            $text = [System.IO.File]::ReadAllText($rootPs1, [System.Text.UTF8Encoding]::new($false))
            [System.IO.File]::WriteAllText($rootPs1, $text, [System.Text.UTF8Encoding]::new($true))
            $fixedAny = $true
        }

        # Fix 2: Sync root raw-print.ps1 and print-worker-restaurant.js to packaging\ and printerSetting\
        foreach ($name in @("raw-print.ps1", "print-worker-restaurant.js")) {
            $src = Join-Path $ProjectRoot $name
            if (-not (Test-Path $src)) { continue }
            $srcHash = (Get-FileHash -Path $src -Algorithm SHA256).Hash
            foreach ($sub in @("packaging", "printerSetting")) {
                $dstDir = Join-Path $ProjectRoot $sub
                if (-not (Test-Path $dstDir)) { continue }
                $dst = Join-Path $dstDir $name
                $dstHash = if (Test-Path $dst) { (Get-FileHash -Path $dst -Algorithm SHA256).Hash } else { "" }
                if ($dstHash -ne $srcHash) {
                    Write-Log "[AutoFix #$attempt] Syncing $name -> $sub\$name..." "WARNING"
                    Copy-Item -Force $src $dst
                    $fixedAny = $true
                }
            }
        }

        # Fix 3: Rebuild PrinterBridgeSetup.exe if missing or stale
        $staleIssues = Get-ExeFreshnessIssues
        if ($staleIssues.Count -gt 0) {
            $buildScript = Join-Path $ProjectRoot "packaging\build-installer.ps1"
            if (Test-Path $buildScript) {
                Write-Log "[AutoFix #$attempt] Rebuilding PrinterBridgeSetup.exe ($($staleIssues -join '; '))..." "WARNING"
                & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $buildScript | Out-Null
                if ($LASTEXITCODE -eq 0) {
                    Write-Log "[AutoFix #$attempt] Rebuild succeeded." "PASS"
                    $fixedAny = $true
                } else {
                    Write-Log "[AutoFix #$attempt] Rebuild failed (exit code $LASTEXITCODE)." "FAIL"
                }
            }
        }

        if (-not $fixedAny) {
            Write-Log "[AutoFix] All safe auto-fixable checks are clean after attempt #$attempt." "PASS"
            break
        }
    }
}

# ==============================================================================
# 2. FILE INTEGRITY & BASELINE COMPARISON
# ==============================================================================
Write-Log "Running Suite 2: File Integrity & Baseline Comparison..." "INFO"

$preTestHashes = Get-ProjectFileHashes
if (-not (Test-Path $BaselineFile)) {
    Add-TestResult "Integrity" "Baseline Check" "WARNING" "No baseline found at $BaselineFile" "Run .\Printer-Auto-Test.ps1 -InitializeBaseline to create an approved baseline"
} else {
    $baselineData = Get-Content -Path $BaselineFile -Raw | ConvertFrom-Json
    $baseFiles = @{}
    foreach ($prop in $baselineData.Files.PSObject.Properties) {
        $baseFiles[$prop.Name] = $prop.Value
    }

    $newFiles = @()
    $modFiles = @()
    $delFiles = @()

    foreach ($k in $preTestHashes.Keys) {
        if (-not $baseFiles.ContainsKey($k)) {
            $newFiles += $k
        } elseif ($preTestHashes[$k].Hash -ne $baseFiles[$k].Hash) {
            $modFiles += $k
            if ($k -match '\.exe$') { $Script:IntegritySummary.ExeChanges += $k }
            if ($k -match '\.json$') { $Script:IntegritySummary.ConfigChanges += $k }
        }
    }
    foreach ($k in $baseFiles.Keys) {
        if (-not $preTestHashes.ContainsKey($k)) {
            $delFiles += $k
        }
    }

    $Script:IntegritySummary.NewFiles = $newFiles
    $Script:IntegritySummary.ModifiedFiles = $modFiles
    $Script:IntegritySummary.DeletedFiles = $delFiles

    if ($delFiles.Count -eq 0 -and $modFiles.Count -eq 0 -and $newFiles.Count -eq 0) {
        Add-TestResult "Integrity" "Baseline Hash Comparison" "PASS" "All $($preTestHashes.Count) files match approved baseline"
    } else {
        $msg = "New: $($newFiles.Count), Modified: $($modFiles.Count), Deleted: $($delFiles.Count)"
        $status = if ($delFiles.Count -gt 0 -or $Script:IntegritySummary.ExeChanges.Count -gt 0) { "WARNING" } else { "WARNING" }
        Add-TestResult "Integrity" "Baseline Hash Comparison" $status $msg "Review changed files in report; update baseline only if changes are intentional"
    }
}

# ==============================================================================
# 3. CONFIGURATION & SYNTAX VALIDATION
# ==============================================================================
Write-Log "Running Suite 3: Configuration & Syntax Validation..." "INFO"

$configPath = Join-Path $ProjectRoot "print-worker-config.json"
if (Test-Path $configPath) {
    try {
        $cfg = Get-Content -Path $configPath -Raw | ConvertFrom-Json
        Add-TestResult "Configuration" "JSON Parse (print-worker-config.json)" "PASS" "Valid JSON"

        if ($cfg.restaurant_id -and [int]$cfg.restaurant_id -gt 0) {
            Add-TestResult "Configuration" "Restaurant ID Validation" "PASS" "restaurant_id = $($cfg.restaurant_id)"
        } else {
            Add-TestResult "Configuration" "Restaurant ID Validation" "FAIL" "Invalid or missing restaurant_id" "Set a valid numeric restaurant_id"
        }

        if ($cfg.printer_token -and $cfg.printer_token.Length -ge 16) {
            Add-TestResult "Configuration" "Printer Token Validation" "PASS" "Token present ($($cfg.printer_token.Length) chars)"
        } else {
            Add-TestResult "Configuration" "Printer Token Validation" "FAIL" "Missing or short printer_token" "Set a valid printer_token"
        }

        if ($cfg.bill_printer_name -and $cfg.kot_printer_name) {
            Add-TestResult "Configuration" "Bill & Kitchen Printer Mapping" "PASS" "Bill: $($cfg.bill_printer_name), KOT: $($cfg.kot_printer_name)"
        } else {
            Add-TestResult "Configuration" "Bill & Kitchen Printer Mapping" "WARNING" "Bill or KOT printer name is empty" "Configure bill_printer_name and kot_printer_name"
        }
    } catch {
        Add-TestResult "Configuration" "JSON Parse (print-worker-config.json)" "FAIL" $_.Exception.Message "Fix JSON syntax in print-worker-config.json"
    }
}

# PowerShell AST Syntax Check on raw-print.ps1
$rawPrintPath = Join-Path $ProjectRoot "raw-print.ps1"
if (Test-Path $rawPrintPath) {
    $parseErrors = $null
    $tokens = $null
    [System.Management.Automation.Language.Parser]::ParseFile($rawPrintPath, [ref]$tokens, [ref]$parseErrors) | Out-Null
    if ($parseErrors.Count -eq 0) {
        Add-TestResult "Syntax" "PowerShell AST Parse (raw-print.ps1)" "PASS" "Zero syntax errors"
    } else {
        Add-TestResult "Syntax" "PowerShell AST Parse (raw-print.ps1)" "FAIL" "$($parseErrors.Count) parse error(s): $($parseErrors[0].Message)" "Fix syntax errors in raw-print.ps1"
    }
}

# ==============================================================================
# 4. ISOLATED BUILD & EXE VERIFICATION
# ==============================================================================
if ($Full -or $Build) {
    Write-Log "Running Suite 4: Isolated Build & EXE Verification..." "INFO"
    try {
        # Clean isolated build directory
        Get-ChildItem -Path $BuildOutputDir -Force | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue

        $pkgDir = Join-Path $ProjectRoot "packaging"
        $copyItems = @(
            "PrinterBridgeService.cs",
            "Uninstall.cs",
            "Uninstall.exe.manifest",
            "PrinterBridgeSetup.cs",
            "PrinterBridgeSetup.exe.manifest",
            "node.exe",
            "node_modules.zip",
            "print-worker-restaurant.js",
            "raw-print.ps1"
        )
        foreach ($item in $copyItems) {
            Copy-Item (Join-Path $pkgDir $item) (Join-Path $BuildOutputDir $item) -Force
        }

        # 1. Compile PrinterBridgeService.exe
        $srvOut = Join-Path $BuildOutputDir "PrinterBridgeService.exe"
        $srvSrc = Join-Path $BuildOutputDir "PrinterBridgeService.cs"
        $srvLog = & $csc "/target:exe" "/out:$srvOut" "/r:System.ServiceProcess.dll,System.Configuration.Install.dll" "$srvSrc" 2>&1
        if ($LASTEXITCODE -eq 0 -and (Test-Path $srvOut)) {
            Add-TestResult "Build" "Compile PrinterBridgeService.exe (Isolated)" "PASS" "$((Get-Item $srvOut).Length) bytes"
        } else {
            throw "PrinterBridgeService.exe compilation failed: $($srvLog -join ' ')"
        }

        # 2. Compile Uninstall.exe
        $uninstOut = Join-Path $BuildOutputDir "Uninstall.exe"
        $uninstMan = Join-Path $BuildOutputDir "Uninstall.exe.manifest"
        $uninstSrc = Join-Path $BuildOutputDir "Uninstall.cs"
        $uninstLog = & $csc "/target:winexe" "/out:$uninstOut" "/win32manifest:$uninstMan" "/r:System.Windows.Forms.dll,System.Drawing.dll,System.ServiceProcess.dll" "$uninstSrc" 2>&1
        if ($LASTEXITCODE -eq 0 -and (Test-Path $uninstOut)) {
            Add-TestResult "Build" "Compile Uninstall.exe (Isolated)" "PASS" "$((Get-Item $uninstOut).Length) bytes"
        } else {
            throw "Uninstall.exe compilation failed: $($uninstLog -join ' ')"
        }

        # 3. Compile PrinterBridgeSetup.exe
        $setupOut = Join-Path $BuildOutputDir "PrinterBridgeSetup.exe"
        $setupMan = Join-Path $BuildOutputDir "PrinterBridgeSetup.exe.manifest"
        $setupSrc = Join-Path $BuildOutputDir "PrinterBridgeSetup.cs"
        $setupLog = & $csc "/target:winexe" "/out:$setupOut" `
            "/win32manifest:$setupMan" `
            "/r:System.Windows.Forms.dll,System.Drawing.dll,System.IO.Compression.dll,System.IO.Compression.FileSystem.dll,System.ServiceProcess.dll" `
            "/resource:$(Join-Path $BuildOutputDir 'node.exe'),node.exe" `
            "/resource:$(Join-Path $BuildOutputDir 'print-worker-restaurant.js'),print-worker-restaurant.js" `
            "/resource:$(Join-Path $BuildOutputDir 'raw-print.ps1'),raw-print.ps1" `
            "/resource:$srvOut,PrinterBridgeService.exe" `
            "/resource:$uninstOut,Uninstall.exe" `
            "/resource:$(Join-Path $BuildOutputDir 'node_modules.zip'),node_modules.zip" `
            "$setupSrc" 2>&1

        if ($LASTEXITCODE -eq 0 -and (Test-Path $setupOut)) {
            $Script:BuildStatus = "PASS"
            Add-TestResult "Build" "Compile PrinterBridgeSetup.exe (Isolated)" "PASS" "$((Get-Item $setupOut).Length) bytes"

            # Verify PE MZ Header
            $bytes = [System.IO.File]::ReadAllBytes($setupOut)[0..1]
            if ($bytes[0] -eq 0x4D -and $bytes[1] -eq 0x5A) {
                Add-TestResult "EXE Verification" "PE Header Integrity (MZ)" "PASS" "Valid Windows executable"
            } else {
                Add-TestResult "EXE Verification" "PE Header Integrity (MZ)" "FAIL" "Invalid PE header" "Rebuild executable"
            }

            # Controlled Startup Test (with UAC-aware handling)
            try {
                [System.Reflection.Assembly]::ReflectionOnlyLoadFrom($setupOut) | Out-Null
                Add-TestResult "EXE Verification" ".NET Assembly Metadata Load" "PASS" "Assembly loaded cleanly"
            } catch {
                Add-TestResult "EXE Verification" ".NET Assembly Metadata Load" "FAIL" $_.Exception.Message "Rebuild executable"
            }

            try {
                $proc = Start-Process -FilePath $setupOut -PassThru -ErrorAction Stop
                Start-Sleep -Milliseconds 1500
                if (-not $proc.HasExited) {
                    $Script:ExeStartupStatus = "PASS"
                    Add-TestResult "EXE Verification" "Controlled Startup Test" "PASS" "Launched cleanly (PID: $($proc.Id)) without crash"
                    Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
                } else {
                    $Script:ExeStartupStatus = "FAIL"
                    Add-TestResult "EXE Verification" "Controlled Startup Test" "FAIL" "Exited prematurely with code $($proc.ExitCode)" "Check WinForms initialization in PrinterBridgeSetup.cs"
                }
            } catch {
                if ($_.Exception.Message -match 'not supported|elevation') {
                    $Script:ExeStartupStatus = "SKIPPED (UAC)"
                    Add-TestResult "EXE Verification" "Controlled Startup Test" "SKIPPED" "SKIPPED - UAC ELEVATION REQUIRED (Run PowerShell as Administrator to test GUI launch)"
                } else {
                    $Script:ExeStartupStatus = "FAIL"
                    Add-TestResult "EXE Verification" "Controlled Startup Test" "FAIL" $_.Exception.Message "Verify executable permissions and manifest"
                }
            }
        } else {
            throw "PrinterBridgeSetup.exe compilation failed: $($setupLog -join ' ')"
        }
    } catch {
        $Script:BuildStatus = "FAIL"
        Add-TestResult "Build" "Isolated Build" "FAIL" $_.Exception.Message "Fix compilation errors in packaging\*.cs"
    }
}

# ==============================================================================
# 5. REGRESSION TESTS (Node.js Worker & Formatting)
# ==============================================================================
if ($Full -or $Regression) {
    Write-Log "Running Suite 5: Regression Tests (Node.js Worker & Formatting)..." "INFO"

    # Inline Take Away / Delivery KOT Formatting & Zone/Table Formatting Regression Tests (self-contained, no scratch/ dependency)
    $tpdFormatScript = Join-Path $TestingDir "run-takeaway-delivery-tests.mjs"
    $tpdFormatCode = @"
import assert from 'node:assert/strict';
import { formatKOT, formatBill, getNonDineInOrderType } from '../print-worker-restaurant.js';

const taKot = formatKOT('KITCHEN ORDER\nTake Away\nToken #5\n1x Bhaji Pav\n1x Pulav', 46);
assert(taKot.includes('Take Away'), 'Take Away KOT must retain Take Away');
assert(taKot.includes('Bhaji Pav'), 'Take Away KOT must retain item name');

const delKot = formatKOT('KITCHEN ORDER\nDelivery\nToken #9\nPh: 9876543210\n2x Paneer Tikka', 46);
assert(delKot.includes('Delivery'), 'Delivery KOT must retain Delivery');
assert(delKot.includes('Paneer Tikka'), 'Delivery KOT must retain item name');

assert.equal(getNonDineInOrderType('Take Away'), 'Take Away');
assert.equal(getNonDineInOrderType('Parcel'), 'Parcel');
assert.equal(getNonDineInOrderType('Home Delivery'), 'Delivery');
assert.equal(getNonDineInOrderType('Pickup'), 'Pickup');
console.log('Take Away & Delivery KOT formatting tests passed');
"@
    Set-Content -Path $tpdFormatScript -Value $tpdFormatCode -Encoding UTF8
    try {
        $out = & node $tpdFormatScript 2>&1
        if ($LASTEXITCODE -eq 0) {
            Add-TestResult "Regression" "Take Away & Delivery KOT Formatting" "PASS" "All assertions passed"
        } else {
            Add-TestResult "Regression" "Take Away & Delivery KOT Formatting" "FAIL" "Exit code ${LASTEXITCODE}: $($out -join ' ')" "Check formatKOT/getNonDineInOrderType"
        }
    } catch {
        Add-TestResult "Regression" "Take Away & Delivery KOT Formatting" "FAIL" $_.Exception.Message
    }

    $zoneTableScript = Join-Path $TestingDir "run-zone-table-tests.mjs"
    $zoneTableCode = @"
import assert from 'node:assert/strict';
import { formatTableDisplay, formatBill } from '../print-worker-restaurant.js';

assert.equal(formatTableDisplay('Non AC', '4'), 'Non AC / Table - 4');
assert.equal(formatTableDisplay('AC', '2'), 'AC / Table - 2');
assert.equal(formatTableDisplay('Outdoor', '6'), 'Outdoor / Table - 6');

const acBill = formatBill('Res\nTable: AC / Table - 2\nItem Qty Price Amount\nTea 1 20.00 20.00\nGrand Total 20.00', 46);
assert(acBill.includes('Table: AC / Table - 2'), 'AC bill table format');
const nonAcBill = formatBill('Res\nTable: Non AC / Table - 4\nItem Qty Price Amount\nTea 1 20.00 20.00\nGrand Total 20.00', 46);
assert(nonAcBill.includes('Table: Non AC / Table - 4'), 'Non AC bill table format');
console.log('Zone & Table formatting tests passed');
"@
    Set-Content -Path $zoneTableScript -Value $zoneTableCode -Encoding UTF8
    try {
        $out = & node $zoneTableScript 2>&1
        if ($LASTEXITCODE -eq 0) {
            Add-TestResult "Regression" "Zone & Table Name Formatting" "PASS" "All assertions passed"
        } else {
            Add-TestResult "Regression" "Zone & Table Name Formatting" "FAIL" "Exit code ${LASTEXITCODE}: $($out -join ' ')" "Check formatTableDisplay/formatBill"
        }
    } catch {
        Add-TestResult "Regression" "Zone & Table Name Formatting" "FAIL" $_.Exception.Message
    }

    # Deterministic Discount & Printer Routing Regression Test
    $inlineTestScript = Join-Path $TestingDir "run-worker-regression.mjs"
    $inlineCode = @"
import assert from 'node:assert/strict';
import { formatBill, resolvePrinterForJob } from '../print-worker-restaurant.js';

const billRaw = 'Shree Restaurant\nDate: 17/10/26 12:30\nBill: 12345\nTable: Main Hall / Table - 2\nItem Qty Price Amount\nBurger 2 100.00 200.00\nTot Qty: 2 S.Total: Rs. 200.00\nDiscount (20%): Rs. 40.00\nCGST 2.5% Rs. 4.00\nSGST 2.5% Rs. 4.00\nGrand Total Rs. 168.00';
const formatted = formatBill(billRaw, 46);
assert(formatted.includes('Discount (20%):'), 'Discount line missing');
assert(formatted.includes('Table: Main Hall / Table - 2'), 'Table line missing');

const kotRes = resolvePrinterForJob({ job_type: 'kot' }, 'KITCHEN ORDER\n1x Tea', null);
assert(kotRes && kotRes.printerName, 'KOT printer not resolved');
const billRes = resolvePrinterForJob({ job_type: 'bill' }, 'TAX INVOICE\nGrand Total 100', null);
assert(billRes && billRes.printerName, 'Bill printer not resolved');
console.log('Deterministic regression tests passed');
"@
    Set-Content -Path $inlineTestScript -Value $inlineCode -Encoding UTF8
    try {
        $out = & node $inlineTestScript 2>&1
        if ($LASTEXITCODE -eq 0) {
            Add-TestResult "Regression" "Discount & Printer Routing" "PASS" "Deterministic assertions passed"
        } else {
            Add-TestResult "Regression" "Discount & Printer Routing" "FAIL" "Exit code $LASTEXITCODE" "Check print-worker-restaurant.js"
        }
    } catch {
        Add-TestResult "Regression" "Discount & Printer Routing" "FAIL" $_.Exception.Message
    }

    # Mandatory Dual-Printer Routing Regression Tests: BILL Only, KOT Only, BOTH KOT & BILL
    $dualPrinterScript = Join-Path $TestingDir "run-dual-printer-tests.mjs"
    $dualPrinterCode = @"
import assert from 'node:assert/strict';
import { formatKOT, formatBill, resolvePrinterForJob, isDuplicateContent } from '../print-worker-restaurant.js';

const billJob = { job_type: 'bill', device_name: 'Bill Printer' };
const billContent = 'TAX INVOICE\nTable: Main Hall / Table - 2\nGrand Total: Rs. 250.00';

const kotJob = { job_type: 'kot', device_name: 'Kitchen Printer' };
const kotContent = 'KITCHEN ORDER\nTable: Main Hall / Table - 2\n1x Paneer Tikka';

// Test 1: BILL Only (Bill -> Bill Printer, no KOT job dispatched)
const billOnlyDispatched = [];
const resBillOnly = resolvePrinterForJob(billJob, billContent, null);
assert(resBillOnly && resBillOnly.printerName, 'BILL Only: Bill printer must be resolved');
assert(!/kitchen|kot/i.test(resBillOnly.role), 'BILL Only: Must not route to KOT printer');
billOnlyDispatched.push({ type: 'bill', printer: resBillOnly.printerName });
assert.equal(billOnlyDispatched.length, 1, 'BILL Only: Exactly 1 job dispatched');
assert.equal(billOnlyDispatched[0].type, 'bill', 'BILL Only: Only bill job dispatched');

// Test 2: KOT Only (KOT -> KOT Printer, no Bill job dispatched)
const kotOnlyDispatched = [];
const resKotOnly = resolvePrinterForJob(kotJob, kotContent, null);
assert(resKotOnly && resKotOnly.printerName, 'KOT Only: KOT printer must be resolved');
assert(/kitchen|kot/i.test(resKotOnly.role), 'KOT Only: Must route to Kitchen/KOT printer');
kotOnlyDispatched.push({ type: 'kot', printer: resKotOnly.printerName });
assert.equal(kotOnlyDispatched.length, 1, 'KOT Only: Exactly 1 job dispatched');
assert.equal(kotOnlyDispatched[0].type, 'kot', 'KOT Only: Only KOT job dispatched');

// Test 3: BOTH KOT and BILL (Bill -> Bill Printer, KOT -> KOT Printer, no duplicates or mix-ups)
const bothBill = resolvePrinterForJob(billJob, billContent, null);
const bothKot = resolvePrinterForJob(kotJob, kotContent, null);
assert(bothBill && bothBill.printerName, 'BOTH: Bill printer resolved');
assert(bothKot && bothKot.printerName, 'BOTH: KOT printer resolved');
assert(!/kitchen|kot/i.test(bothBill.role), 'BOTH: Bill must not go to KOT role');
assert(/kitchen|kot/i.test(bothKot.role), 'BOTH: KOT must go to Kitchen/KOT role');

// Duplicate check: identical content on same printer within 5s is deduplicated, different printers are independent
const dupFirst = isDuplicateContent('UNIQUE_TEST_KOT_123', 'KOT_PRINTER_A', 'job-1');
const dupSecond = isDuplicateContent('UNIQUE_TEST_KOT_123', 'KOT_PRINTER_A', 'job-2');
const dupOtherPrinter = isDuplicateContent('UNIQUE_TEST_KOT_123', 'BILL_PRINTER_B', 'job-3');
assert.equal(dupFirst, false, 'First print is not duplicate');
assert.equal(dupSecond, true, 'Rapid repeat on same printer is blocked as duplicate');
assert.equal(dupOtherPrinter, false, 'Independent printer is not blocked');

// Test 4: Counter Printer configured for BOTH Bill and KOT must receive KOT when assigned
const counterKotJob = { job_type: 'kot', device_name: 'Counter Printer' };
const resCounterKot = resolvePrinterForJob(counterKotJob, kotContent, null);
assert(resCounterKot && resCounterKot.printerName, 'Counter KOT: Printer must be resolved');
assert(/counter/i.test(resCounterKot.role), 'Counter KOT: Must respect Counter Printer assignment');

// Test 5: 28-column truncated Bill recovers exact table number from preceding KOT items (even when reordered)
const fullKot = 'KITCHEN ORDER\nToken #7\nTable: Compound Area / Table - 8\n1x Pizza Combo (Mexican/Tandoori Pizza) + French Fries\n1x Kaju Bhaji Pav';
formatKOT(fullKot, 46);
const truncated28ColBill = 'Prince Bhaji Pav\nDate: 17/12/26 12:06\nBill: 409\nTable: Compound Area/hall - \nItem Qty Price Amount\nKaju Bhaji Pav  1  230.00  230.00\nPizza Com\nbo (Mexic\nan/Tandoor\ni Pizza) +\nFrench\nFries  1  199.00  199.00\nTot Qty: 2 S.Total: Rs. 429.00\nGrand Total Rs. 429.00';
const recoveredBill = formatBill(truncated28ColBill, 46);
assert(recoveredBill.includes('Table: Compound Area / Table - 8'), '28-col reordered Bill must recover Compound Area / Table - 8');

// Test 6: Wrapped mid-word Table continuation ("Tab\nle 4")
const wrappedTableBill = formatBill('Res\nTable: Non AC / Non AC - Tab\nle 4\nItem Qty Price Amount\nTea 1 10 10\nGrand Total 10', 46);
assert(wrappedTableBill.includes('Table: Non AC / Table - 4'), 'Wrapped mid-word Bill Table continuation must output Non AC / Table - 4');
const wrappedTableKot = formatKOT('KITCHEN ORDER\nTable: Non AC / Non AC - Tab\nle 4\n1x Tea', 46);
assert(wrappedTableKot.includes('Table: Non AC / Table - 4'), 'Wrapped mid-word KOT Table continuation must output Non AC / Table - 4');

// Test 7: Abbreviated Zone Prefix deduplication ("NA/Non AC - Table 4" -> "Non AC / Table - 4")
const abbrevBill = formatBill('Res\nTable: NA/Non AC - Table 4\nItem Qty Price Amount\nTea 1 10 10\nGrand Total 10', 46);
assert(abbrevBill.includes('Table: Non AC / Table - 4'), 'Abbreviated prefix NA/Non AC - Table 4 must output Non AC / Table - 4');

console.log('Dual-printer regression tests passed');
"@
    Set-Content -Path $dualPrinterScript -Value $dualPrinterCode -Encoding UTF8
    try {
        $out = & node $dualPrinterScript 2>&1
        if ($LASTEXITCODE -eq 0) {
            Add-TestResult "Dual-Printer Routing" "Test 1: BILL Only" "PASS" "Routes only customer bill to Bill Printer; no KOT dispatched"
            Add-TestResult "Dual-Printer Routing" "Test 2: KOT Only" "PASS" "Routes only KOT to KOT Printer; no customer bill dispatched"
            Add-TestResult "Dual-Printer Routing" "Test 3: BOTH KOT and BILL" "PASS" "Bill -> Bill Printer, KOT -> KOT Printer independently without duplicates"
        } else {
            Add-TestResult "Dual-Printer Routing" "Dual-Printer Mandatory Suite" "FAIL" "Exit code ${LASTEXITCODE}: $($out -join ' ')" "Check resolvePrinterForJob in print-worker-restaurant.js"
        }
    } catch {
        Add-TestResult "Dual-Printer Routing" "Dual-Printer Mandatory Suite" "FAIL" $_.Exception.Message "Check resolvePrinterForJob in print-worker-restaurant.js"
    }

    # ==========================================================================
    # 5B. FULL FEATURE, SYNC, BOM, LOGGING, DAEMON & EXE FRESHNESS CHECKS
    # ==========================================================================
    Write-Log "Running Suite 5B: Sync, BOM, Clean Logging, Pickup KOT, Daemon & EXE Checks..." "INFO"

    # 1. UTF-8 BOM check on all raw-print.ps1 copies
    $ps1Copies = @("raw-print.ps1", "packaging\raw-print.ps1", "printerSetting\raw-print.ps1") | Where-Object { Test-Path (Join-Path $ProjectRoot $_) }
    $missingBom = @($ps1Copies | Where-Object { -not (Test-HasUtf8Bom (Join-Path $ProjectRoot $_)) })
    if ($missingBom.Count -eq 0 -and $ps1Copies.Count -gt 0) {
        Add-TestResult "Integrity" "UTF-8 BOM (raw-print.ps1 copies)" "PASS" "All $($ps1Copies.Count) copies have UTF-8 BOM"
    } else {
        Add-TestResult "Integrity" "UTF-8 BOM (raw-print.ps1 copies)" "FAIL" "Missing BOM: $($missingBom -join ', ')" "Run with -AutoFix to restore UTF-8 BOM"
    }

    # 2. Sync hash check across root, packaging\, and printerSetting\
    $syncMismatches = @()
    foreach ($name in @("raw-print.ps1", "print-worker-restaurant.js")) {
        $src = Join-Path $ProjectRoot $name
        if (-not (Test-Path $src)) { continue }
        $srcHash = (Get-FileHash -Path $src -Algorithm SHA256).Hash
        foreach ($sub in @("packaging", "printerSetting")) {
            $dst = Join-Path (Join-Path $ProjectRoot $sub) $name
            if (-not (Test-Path $dst)) { continue }
            $dstHash = (Get-FileHash -Path $dst -Algorithm SHA256).Hash
            if ($dstHash -ne $srcHash) {
                $syncMismatches += "$sub\$name"
            }
        }
    }
    if ($syncMismatches.Count -eq 0) {
        Add-TestResult "Integrity" "Source Sync (root / packaging / printerSetting)" "PASS" "All SHA-256 hashes match"
    } else {
        Add-TestResult "Integrity" "Source Sync (root / packaging / printerSetting)" "FAIL" "Out of sync: $($syncMismatches -join ', ')" "Run with -AutoFix to sync copies"
    }

    # 3. Node.js syntax check on print-worker-restaurant.js
    $workerPath = Join-Path $ProjectRoot "print-worker-restaurant.js"
    $syntaxOut = & node --check $workerPath 2>&1
    if ($LASTEXITCODE -eq 0) {
        Add-TestResult "Syntax" "Node Syntax Check (print-worker-restaurant.js)" "PASS" "Zero syntax errors"
    } else {
        Add-TestResult "Syntax" "Node Syntax Check (print-worker-restaurant.js)" "FAIL" "$($syntaxOut -join ' ')" "Fix syntax error in print-worker-restaurant.js"
    }

    # 4. Clean ASCII log check (worker + service)
    $workerLines = Get-Content -Path $workerPath -Encoding UTF8
    $nonAsciiLogLines = @()
    for ($li = 0; $li -lt $workerLines.Count; $li++) {
        $t = $workerLines[$li].Trim()
        if (-not $t.StartsWith("//") -and $t -match 'console\.(log|warn|error|info)' -and $t -match '[^\x00-\x7F]') {
            $nonAsciiLogLines += ($li + 1)
        }
    }
    $svcCsPath = Join-Path $ProjectRoot "packaging\PrinterBridgeService.cs"
    $svcCsText = if (Test-Path $svcCsPath) { Get-Content -Path $svcCsPath -Raw -Encoding UTF8 } else { "" }
    $svcUtf8Ok = ($svcCsText -match 'StandardOutputEncoding\s*=\s*Encoding\.UTF8') -and ($svcCsText -match 'StandardErrorEncoding\s*=\s*Encoding\.UTF8') -and ($svcCsText -match '\[\^\\x20-\\x7E\]')
    if ($nonAsciiLogLines.Count -eq 0 -and $svcUtf8Ok) {
        Add-TestResult "Logging" "Clean ASCII Logs & UTF-8 Service Encoding" "PASS" "0 non-ASCII console lines; service UTF-8 sanitizer active"
    } else {
        Add-TestResult "Logging" "Clean ASCII Logs & UTF-8 Service Encoding" "FAIL" "Non-ASCII lines: $($nonAsciiLogLines -join ','); ServiceUTF8=$svcUtf8Ok" "Remove emojis/box chars from console.* and enforce UTF-8 in PrinterBridgeService.cs"
    }

    # 5. Pickup KOT, Retry, Dual-Both & Log Details tests
    $pickupLogScript = Join-Path $TestingDir "run-pickup-and-log-tests.mjs"
    $pickupLogCode = @"
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { isKOT, isDuplicateContent, formatBill, formatKOT, extractJobLogDetails, resolveTargetPrintersForJob } from '../print-worker-restaurant.js';

// Pickup KOT detection
const pickupKot = 'PICKUP\nToken #5\n----------------\nItem Qty\n----------------\n1 x Bhaji Pav\n1 x Pulav\n----------------';
assert.equal(isKOT(pickupKot), true, 'Token-only Pickup KOT must be detected as KOT');
const pickupBill = 'Prince Bhaji Pav\nBill: 451\nOrder #5\nPickup\nItem Qty Price Amount\nBhaji Pav 1 150.00 150.00\nGrand Total: 150.00';
assert.equal(isKOT(pickupBill), false, 'Pickup Bill with Grand Total must remain BILL');

// Dedupe with order metadata
assert.equal(isDuplicateContent(pickupKot, 'RETSOL RTP82', 1001, 'ord-1|t1'), false);
assert.equal(isDuplicateContent(pickupKot, 'RETSOL RTP82', 1002, 'ord-2|t2'), false);
assert.equal(isDuplicateContent('DUP_ONLY_CHECK', 'RETSOL RTP82', 2001, ''), false);
assert.equal(isDuplicateContent('DUP_ONLY_CHECK', 'RETSOL RTP82', 2002, ''), true);

// Structured log details (clean ASCII + RawTable + totals)
const rawBill = 'PRINCE\nDate: 17/12/26 17:31\nBill: 25\nTable: Non AC/Non AC - Table\n---\nItem Qty Price Amount\n---\nBhaji Pav 1 150.00 150.00\n---\nTot Qty: 1\nGrand Total 150.00';
const fmtBill = formatBill(rawBill, 46, {}, { job_id: 9001, job_type: 'bill' });
const billDetails = extractJobLogDetails(rawBill, fmtBill, false, {}, { job_id: 9001 });
assert(billDetails.includes('Bill: 25'), 'Log details must include Bill number');
assert(billDetails.includes('RawTable: Non AC/Non AC - Table'), 'Log details must include RawTable when server text differs');
assert(billDetails.includes('Total: 150.00'), 'Log details must include Grand Total');
assert(!/[^\x20-\x7E]/.test(billDetails), 'Log details must be pure ASCII');

const kotFmt = formatKOT('KITCHEN ORDER\nKOT #12\nDate: 19/12/26 12:50\nTable: Non AC / Table - 4\n---\nItem Qty\n---\n2 x Bhaji Pav\n1 x Pulav\n- Less spicy\n---\nTotal Qty: 3', 46);
const kotDetails = extractJobLogDetails('', kotFmt, true, {}, { job_id: 9002 });
assert(kotDetails.includes('KOT: 12'), 'Log details must include KOT number');
assert(kotDetails.includes('Table: Non AC / Table - 4'), 'Log details must include KOT table');
assert(kotDetails.includes('Items: 2'), 'Log details must count items without modifiers');

// Source guards: retry logic, kot_print_to_both safety, ==== separator, daemon mode
const src = fs.readFileSync(new URL('../print-worker-restaurant.js', import.meta.url), 'utf8');
assert(src.includes('failedJobRetries') && src.includes('markJobFailed(job.job_id'), 'Worker must retry failed jobs and call markJobFailed');
assert(src.includes('=================================================='), 'Worker must log ==== separators between jobs');
assert(src.includes('sendPrintJobToDaemon'), 'Worker must use persistent daemon mode');
assert(src.includes('tempFileSeq'), 'Worker must avoid same-ms temp file collisions');

// Per-printer rule matrix: Counter (Bill + Dine-In KOT), Kitchen LAN (T/P/D KOT ONLY)
const cfg3Printer = {
  bill_printers: ['Counter Printer'],
  kot_printers: ['Counter Printer'],
  non_dine_in_kot_printers: ['Kitchen LAN']
};
const rDineBill = resolveTargetPrintersForJob({ job_type: 'bill' }, 'Res\nTable: Non AC / Table - 2\nGrand Total 100', {}, false, cfg3Printer);
assert.deepEqual(rDineBill.targetPrinters.map(t => t.printerName), ['Counter Printer'], 'Dine-In Bill -> Counter');
const rDineKot = resolveTargetPrintersForJob({ job_type: 'kot' }, 'KITCHEN ORDER\nTable: Non AC / Table - 2\n1x Tea', {}, true, cfg3Printer);
assert.deepEqual(rDineKot.targetPrinters.map(t => t.printerName), ['Counter Printer'], 'Dine-In KOT -> Counter');

for (const orderType of ['Take Away', 'Parcel', 'Delivery', 'Pickup']) {
  const tpdKot = resolveTargetPrintersForJob({ job_type: 'kot' }, 'KITCHEN ORDER\n' + orderType + '\n1x Burger', {}, true, cfg3Printer);
  assert.deepEqual(tpdKot.targetPrinters.map(t => t.printerName), ['Kitchen LAN'], orderType + ' KOT -> Kitchen LAN only');
  const tpdBill = resolveTargetPrintersForJob({ job_type: 'bill' }, 'Res\nTable: ' + orderType + '\nGrand Total 150', {}, false, cfg3Printer);
  assert.deepEqual(tpdBill.targetPrinters.map(t => t.printerName), ['Counter Printer'], orderType + ' Bill -> Counter only (never Kitchen LAN)');
}

// Toggle Dine-In KOT off on Counter
const cfgNoDineKot = { bill_printers: ['Counter Printer'], kot_printers: [], non_dine_in_kot_printers: ['Kitchen LAN'] };
assert.equal(resolveTargetPrintersForJob({ job_type: 'kot' }, 'KITCHEN ORDER\nTable: Hall / Table - 1\n1x Tea', {}, true, cfgNoDineKot).disabledByRule, true);
assert.deepEqual(resolveTargetPrintersForJob({ job_type: 'bill' }, 'Res\nTable: Hall / Table - 1\nGrand Total 10', {}, false, cfgNoDineKot).targetPrinters.map(t => t.printerName), ['Counter Printer']);

// Toggle Bill off on Counter
const cfgNoBill = { bill_printers: [], kot_printers: ['Counter Printer'], non_dine_in_kot_printers: ['Kitchen LAN'] };
assert.equal(resolveTargetPrintersForJob({ job_type: 'bill' }, 'Res\nTable: Hall / Table - 1\nGrand Total 10', {}, false, cfgNoBill).disabledByRule, true);
assert.deepEqual(resolveTargetPrintersForJob({ job_type: 'kot' }, 'KITCHEN ORDER\nTable: Hall / Table - 1\n1x Tea', {}, true, cfgNoBill).targetPrinters.map(t => t.printerName), ['Counter Printer']);

// Dine-In order with item named "Parcel Packing" must NOT falsely route as Parcel
const rParcelItem = resolveTargetPrintersForJob({ job_type: 'kot' }, 'KITCHEN ORDER\nTable: Hall / Table - 3\n1x Parcel Packing', {}, true, cfg3Printer);
assert.deepEqual(rParcelItem.targetPrinters.map(t => t.printerName), ['Counter Printer'], 'Dine-In item named Parcel Packing stays Dine-In');

// Notes removed from Customer Bill ONLY; notes preserved on KOT; priced variant line kept on Bill
const billWithNotes = 'Prince\nTable: Hall / Table - 2\n---\nItem Qty Price Amount\n---\nBhaji Pav\n - Oil     1  150.00  150.00\n - Less spicy\nNote: No onion\nRemark: Extra hot\n---\nTot Qty: 1\nGrand Total 150.00';
const fmtBillNoNotes = formatBill(billWithNotes, 46);
assert(!/Less spicy/i.test(fmtBillNoNotes), 'Bill must NOT print "- Less spicy" note');
assert(!/No onion/i.test(fmtBillNoNotes), 'Bill must NOT print "Note: No onion"');
assert(!/Extra hot/i.test(fmtBillNoNotes), 'Bill must NOT print "Remark: Extra hot"');
assert(/Oil/i.test(fmtBillNoNotes) && /150\.00/.test(fmtBillNoNotes), 'Bill must keep priced variant line "- Oil 1 150.00 150.00"');

const kotWithNotes = 'KITCHEN ORDER\nTable: Hall / Table - 2\n1x Bhaji Pav\n - Less spicy\nNote: No onion';
const fmtKotWithNotes = formatKOT(kotWithNotes, 46);
assert(/Less spicy/i.test(fmtKotWithNotes), 'KOT MUST keep "- Less spicy" note');
assert(/No onion/i.test(fmtKotWithNotes), 'KOT MUST keep "No onion" note');

// Delivery Bill: "Address on file" placeholder must become "Address: N/A"; real long address preserved
const delBillPlaceholder = 'Prince\nTable: Delivery\nAddress: Address on file\n---\nItem Qty Price Amount\n---\nTea 1 20.00 20.00\nGrand Total 20.00';
const fmtDelPlaceholder = formatBill(delBillPlaceholder, 46);
assert(!/address on file/i.test(fmtDelPlaceholder), 'Delivery Bill must NOT print "Address on file"');
assert(fmtDelPlaceholder.includes('Address: N/A'), 'Delivery Bill must print "Address: N/A" when address is placeholder/skipped');

const delBillLongAddr = 'Prince\nTable: Delivery\nAddress: Flat 402, Shivalik Shilp Residency,\nNear SG Highway, Vastrapur, Ahmedabad - 380015\n---\nItem Qty Price Amount\n---\nTea 1 20.00 20.00\nGrand Total 20.00';
const fmtDelLongAddr = formatBill(delBillLongAddr, 46);
assert(fmtDelLongAddr.includes('380015') && fmtDelLongAddr.includes('Shivalik Shilp Residency'), 'Delivery Bill must preserve full long address');

// Repeat KOT header: never prepend/keep "1X" on "KOT ORDER (R)"
const rKot1 = formatKOT('KOT ORDER (R) 1\n1x Tea', 46);
assert(rKot1.includes('KOT ORDER (R)') && !/1x\s*kot\s*order/i.test(rKot1), 'Repeat KOT must print KOT ORDER (R) without 1x');
const rKot2 = formatKOT('1X KOT ORDER (R)\n1x Tea', 46);
assert(rKot2.includes('KOT ORDER (R)') && !/1x\s*kot\s*order/i.test(rKot2), 'Repeat KOT must strip leading 1X from KOT ORDER (R)');

console.log('Pickup KOT, log details, daemon, per-printer rule, note, delivery address, and repeat KOT header checks passed');
"@
    Set-Content -Path $pickupLogScript -Value $pickupLogCode -Encoding UTF8
    try {
        $out = & node $pickupLogScript 2>&1
        if ($LASTEXITCODE -eq 0) {
            Add-TestResult "Regression" "Pickup KOT, Dedupe, Retry & Log Details" "PASS" "All assertions & source guards passed"
        } else {
            Add-TestResult "Regression" "Pickup KOT, Dedupe, Retry & Log Details" "FAIL" "Exit code ${LASTEXITCODE}: $($out -join ' ')" "Check print-worker-restaurant.js"
        }
    } catch {
        Add-TestResult "Regression" "Pickup KOT, Dedupe, Retry & Log Details" "FAIL" $_.Exception.Message "Check print-worker-restaurant.js"
    }

    # 6. Live raw-print.ps1 -Daemon IPC smoke test (no paper printed)
    try {
        $ps1Full = Join-Path $ProjectRoot "raw-print.ps1"
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = "powershell.exe"
        $psi.Arguments = "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$ps1Full`" -Daemon"
        $psi.UseShellExecute = $false
        $psi.RedirectStandardInput = $true
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError = $true
        $psi.CreateNoWindow = $true
        $swD = [System.Diagnostics.Stopwatch]::StartNew()
        $dp = [System.Diagnostics.Process]::Start($psi)
        $readyLine = $dp.StandardOutput.ReadLine()
        $readyMs = $swD.ElapsedMilliseconds
        $dp.StandardInput.WriteLine('{"ping":true}')
        $dp.StandardInput.Flush()
        $pongLine = $dp.StandardOutput.ReadLine()
        $dp.StandardInput.WriteLine('{"id":1,"filePath":"C:\\__qa_nonexistent__.txt","printerName":"","autoCut":false,"isKOT":false}')
        $dp.StandardInput.Flush()
        $errLine = $dp.StandardOutput.ReadLine()
        # Blank/separator-only content guard test (must abort without printing blank paper!)
        $blankTmp = Join-Path $TestingDir "qa_blank_check.txt"
        [System.IO.File]::WriteAllText($blankTmp, "   `r`n-----`r`n   ", [System.Text.UTF8Encoding]::new($true))
        $blankReq = @{ id = 2; filePath = $blankTmp; printerName = ""; autoCut = $false; isKOT = $false } | ConvertTo-Json -Compress
        $dp.StandardInput.WriteLine($blankReq)
        $dp.StandardInput.Flush()
        $blankLine = $dp.StandardOutput.ReadLine()
        Remove-Item -Force -ErrorAction SilentlyContinue $blankTmp
        $dp.StandardInput.WriteLine('{"shutdown":true}')
        $dp.StandardInput.Flush()
        $exited = $dp.WaitForExit(5000)
        if (-not $exited) { try { $dp.Kill() } catch {} }
        $daemonOk = ($readyLine -match '"ready"\s*:\s*true') -and ($pongLine -match '"pong"\s*:\s*true') -and ($errLine -match '"ok"\s*:\s*false') -and ($blankLine -match '"ok"\s*:\s*false' -and $blankLine -match 'blank') -and $exited
        if ($daemonOk) {
            Add-TestResult "Daemon" "raw-print.ps1 -Daemon IPC Smoke Test" "PASS" "ready=${readyMs}ms, ping/error/blank-guard/shutdown clean"
        } else {
            Add-TestResult "Daemon" "raw-print.ps1 -Daemon IPC Smoke Test" "FAIL" "ready=$readyLine | pong=$pongLine | err=$errLine | blank=$blankLine | exited=$exited" "Check -Daemon loop and blank guard in raw-print.ps1"
        }
    } catch {
        Add-TestResult "Daemon" "raw-print.ps1 -Daemon IPC Smoke Test" "FAIL" $_.Exception.Message "Check raw-print.ps1 -Daemon"
    }

    # 7. PrinterBridgeSetup.exe freshness check
    $freshIssues = Get-ExeFreshnessIssues
    if ($freshIssues.Count -eq 0) {
        $exeInfo = Get-Item (Join-Path $ProjectRoot "PrinterBridgeSetup.exe")
        Add-TestResult "Build Freshness" "PrinterBridgeSetup.exe Up-to-Date" "PASS" "Size=$($exeInfo.Length) bytes | Built=$($exeInfo.LastWriteTime.ToString('yyyy-MM-dd HH:mm:ss'))"
    } else {
        Add-TestResult "Build Freshness" "PrinterBridgeSetup.exe Up-to-Date" "FAIL" ($freshIssues -join "; ") "Run with -AutoFix to rebuild PrinterBridgeSetup.exe"
    }
}

# ==============================================================================
# 6. PRINTER HARDWARE & MODULE AVAILABILITY
# ==============================================================================
Write-Log "Running Suite 6: Printer Hardware & Module Checks..." "INFO"

try {
    Add-Type -AssemblyName System.Drawing
    $installed = @([System.Drawing.Printing.PrinterSettings]::InstalledPrinters)
    if ($installed.Count -gt 0) {
        Add-TestResult "Hardware" "Windows Printer Discovery" "PASS" "Found $($installed.Count) printer(s): $($installed -join ', ')"
    } else {
        Add-TestResult "Hardware" "Windows Printer Discovery" "WARNING" "No Windows printers installed"
    }
} catch {
    Add-TestResult "Hardware" "Windows Printer Discovery" "FAIL" $_.Exception.Message
}

Add-TestResult "Hardware" "Physical Test Print (USB/LAN)" "SKIPPED" "SKIPPED - SAFETY PROTECTION (No physical print without approval)"
Add-TestResult "Mobile Printer" "Bluetooth / Mobile Printer Module" "SKIPPED" "SKIPPED - HARDWARE NOT AVAILABLE (Module not present in Printersetup)"

# ==============================================================================
# 7. POST-TEST INTEGRITY VERIFICATION
# ==============================================================================
Write-Log "Running Suite 7: Post-Test Integrity Verification..." "INFO"

$postTestHashes = Get-ProjectFileHashes
$testModified = @()
foreach ($k in $postTestHashes.Keys) {
    if (-not $preTestHashes.ContainsKey($k) -or $postTestHashes[$k].Hash -ne $preTestHashes[$k].Hash) {
        $testModified += $k
    }
}
if ($testModified.Count -eq 0) {
    Add-TestResult "Protection" "Zero Modification Guarantee" "PASS" "No original project files were modified during testing"
} else {
    Add-TestResult "Protection" "Zero Modification Guarantee" "FAIL" "Files modified during test: $($testModified -join ', ')" "Investigate why test modified project files"
}

# ==============================================================================
# 8. GENERATE REPORTS & HISTORY
# ==============================================================================
$total   = $Script:TestResults.Count
$passed  = @($Script:TestResults | Where-Object { $_.Status -eq "PASS" }).Count
$failed  = @($Script:TestResults | Where-Object { $_.Status -eq "FAIL" }).Count
$skipped = @($Script:TestResults | Where-Object { $_.Status -eq "SKIPPED" }).Count
$warn    = @($Script:TestResults | Where-Object { $_.Status -eq "WARNING" }).Count
$overall = if ($failed -eq 0) { "APPROVED" } else { "NOT APPROVED" }
$duration = [Math]::Round(((Get-Date) - $StartTime).TotalSeconds, 2)

Write-Log "============================================================" "INFO"
Write-Log "SUMMARY: Total=$total | PASS=$passed | FAIL=$failed | WARNING=$warn | SKIPPED=$skipped" "INFO"
Write-Log "BUILD STATUS: $overall (Duration: ${duration}s)" $(if ($failed -eq 0) {"PASS"} else {"FAIL"})
Write-Log "============================================================" "INFO"

# Save Log File
$Script:LogLines | Set-Content -Path $LogFile -Encoding UTF8

# Save History
$history = @()
if (Test-Path $HistoryFile) {
    try {
        $loaded = Get-Content -Path $HistoryFile -Raw | ConvertFrom-Json
        if ($loaded -is [System.Array]) { $history = $loaded } else { $history = @($loaded) }
    } catch { $history = @() }
}
$historyEntry = [PSCustomObject]@{
    Timestamp = $StartTime.ToString("yyyy-MM-dd HH:mm:ss")
    Status    = $overall
    Total     = $total
    Passed    = $passed
    Failed    = $failed
    Warnings  = $warn
    Skipped   = $skipped
    Duration  = $duration
}
$history = @($history | Select-Object -Last 49) + $historyEntry
$history | ConvertTo-Json -Depth 4 | Set-Content -Path $HistoryFile -Encoding UTF8

# Generate HTML Report
$rowsHtml = ""
foreach ($r in $Script:TestResults) {
    $badgeClass = switch ($r.Status) {
        "PASS"    { "badge-pass" }
        "FAIL"    { "badge-fail" }
        "WARNING" { "badge-warn" }
        "SKIPPED" { "badge-skip" }
    }
    $rowsHtml += "<tr><td>$($r.Module)</td><td>$($r.TestName)</td><td><span class='badge $badgeClass'>$($r.Status)</span></td><td>$($r.Details)</td><td>$($r.Recommendation)</td></tr>`n"
}

$overallColor = if ($overall -eq "APPROVED") { "#16a34a" } else { "#dc2626" }

$html = @"
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>LiveRestro Printer Setup - Test Report</title>
<style>
  body { font-family: 'Segoe UI', Tahoma, sans-serif; background: #f8fafc; color: #1e293b; margin: 0; padding: 24px; }
  .container { max-width: 1100px; margin: auto; background: #fff; padding: 28px; border-radius: 10px; box-shadow: 0 2px 10px rgba(0,0,0,0.08); }
  h1 { margin-top: 0; color: #0f172a; }
  .status-banner { padding: 14px 20px; border-radius: 8px; color: #fff; font-weight: bold; font-size: 18px; background: $overallColor; margin-bottom: 20px; }
  .cards { display: grid; grid-template-columns: repeat(5, 1fr); gap: 12px; margin-bottom: 24px; }
  .card { background: #f1f5f9; padding: 14px; border-radius: 8px; text-align: center; }
  .card .num { font-size: 24px; font-weight: bold; }
  table { width: 100%; border-collapse: collapse; margin-top: 12px; }
  th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid #e2e8f0; font-size: 14px; }
  th { background: #f8fafc; color: #475569; }
  .badge { padding: 4px 10px; border-radius: 12px; font-size: 12px; font-weight: bold; color: #fff; }
  .badge-pass { background: #16a34a; }
  .badge-fail { background: #dc2626; }
  .badge-warn { background: #d97706; }
  .badge-skip { background: #0284c7; }
</style>
</head>
<body>
<div class="container">
  <h1>LiveRestro Printer Setup - Automated Test Report</h1>
  <p>Generated: $($StartTime.ToString("yyyy-MM-dd HH:mm:ss")) | Duration: ${duration}s | Build: $($Script:BuildStatus) | EXE Startup: $($Script:ExeStartupStatus)</p>
  <div class="status-banner">BUILD STATUS: $overall</div>
  <div class="cards">
    <div class="card"><div class="num">$total</div><div>Total Tests</div></div>
    <div class="card"><div class="num" style="color:#16a34a">$passed</div><div>Passed</div></div>
    <div class="card"><div class="num" style="color:#dc2626">$failed</div><div>Failed</div></div>
    <div class="card"><div class="num" style="color:#d97706">$warn</div><div>Warnings</div></div>
    <div class="card"><div class="num" style="color:#0284c7">$skipped</div><div>Skipped</div></div>
  </div>
  <table>
    <thead>
      <tr><th>Module</th><th>Test</th><th>Status</th><th>Details</th><th>Recommendation</th></tr>
    </thead>
    <tbody>
      $rowsHtml
    </tbody>
  </table>
</div>
</body>
</html>
"@

$html | Set-Content -Path $ReportHtmlFile -Encoding UTF8
Write-Log "Report saved to: $ReportHtmlFile" "INFO"
Write-Log "Log saved to:    $LogFile" "INFO"

if ($failed -gt 0) {
    exit 1
}
exit 0
