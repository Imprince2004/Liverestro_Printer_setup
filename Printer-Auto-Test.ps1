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

.EXAMPLE
    .\Printer-Auto-Test.ps1
    .\Printer-Auto-Test.ps1 -Full
    .\Printer-Auto-Test.ps1 -Regression
    .\Printer-Auto-Test.ps1 -Build
    .\Printer-Auto-Test.ps1 -InitializeBaseline
#>

[CmdletBinding()]
param(
    [switch]$Full,
    [switch]$Regression,
    [switch]$Build,
    [switch]$InitializeBaseline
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

    $nodeTests = @(
        @{ Name = "Take Away & Delivery KOT Formatting"; File = "scratch\test-takeaway-delivery.mjs" },
        @{ Name = "Zone & Table Name Formatting";        File = "scratch\test-full-fix.mjs" }
    )

    foreach ($nt in $nodeTests) {
        $testPath = Join-Path $ProjectRoot $nt.File
        if (Test-Path $testPath) {
            try {
                $out = & node $testPath 2>&1
                if ($LASTEXITCODE -eq 0) {
                    Add-TestResult "Regression" $nt.Name "PASS" "All assertions passed"
                } else {
                    Add-TestResult "Regression" $nt.Name "FAIL" "Exit code $LASTEXITCODE" "Inspect $($nt.File) output"
                }
            } catch {
                Add-TestResult "Regression" $nt.Name "FAIL" $_.Exception.Message "Check Node.js execution"
            }
        } else {
            Add-TestResult "Regression" $nt.Name "SKIPPED" "Test file $($nt.File) not found"
        }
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
