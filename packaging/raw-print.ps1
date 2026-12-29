param (
    [Parameter(Mandatory = $false)]
    [string]$FilePath = "",
    [Parameter(Mandatory = $false)]
    [string]$PrinterName = "",
    [Parameter(Mandatory = $false)]
    [string]$FontFamily = "Poppins",
    [Parameter(Mandatory = $false)]
    [float]$FontSize = 10.5,
    [Parameter(Mandatory = $false)]
    [string]$RestaurantName = "",
    [Parameter(Mandatory = $false)]
    [string]$InstagramHandle = "",
    [Parameter(Mandatory = $false)]
    [string]$CustomerAddress = "",
    [Parameter(Mandatory = $false)]
    [string]$BillSlogan = "",
    [Parameter(Mandatory = $false)]
    [string]$LogoPath = "",
    [Parameter(Mandatory = $false)]
    [string]$PaperSize = "",
    [Parameter(Mandatory = $false)]
    [switch]$AutoCut,
    [Parameter(Mandatory = $false)]
    [switch]$IsKOT,
    [Parameter(Mandatory = $false)]
    [switch]$Daemon
)

if (-not $Daemon -and -not $FilePath) {
    Write-Error "FilePath is required"
    exit 1
}

Add-Type -AssemblyName System.Drawing

# Reusable ESC/POS RawPrinterHelper (compiled at most once per process lifetime)
function Ensure-RawPrinterHelper {
    if (([System.Management.Automation.PSTypeName]'RawPrinterHelper').Type) { return }
    $rawPrinterCode = @"
using System;
using System.Runtime.InteropServices;

public class RawPrinterHelper
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
    public class DOCINFOA
    {
        [MarshalAs(UnmanagedType.LPStr)] public string pDocName;
        [MarshalAs(UnmanagedType.LPStr)] public string pOutputFile;
        [MarshalAs(UnmanagedType.LPStr)] public string pDataType;
    }

    [DllImport("winspool.Drv", EntryPoint = "OpenPrinterA", SetLastError = true, CharSet = CharSet.Ansi, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool OpenPrinter([MarshalAs(UnmanagedType.LPStr)] string szPrinter, out IntPtr hPrinter, IntPtr pd);

    [DllImport("winspool.Drv", EntryPoint = "ClosePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool ClosePrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "StartDocPrinterA", SetLastError = true, CharSet = CharSet.Ansi, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool StartDocPrinter(IntPtr hPrinter, int level, [In, MarshalAs(UnmanagedType.LPStruct)] DOCINFOA di);

    [DllImport("winspool.Drv", EntryPoint = "EndDocPrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool EndDocPrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "StartPagePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool StartPagePrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "EndPagePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool EndPagePrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "WritePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool WritePrinter(IntPtr hPrinter, IntPtr pBytes, int dwCount, out int dwWritten);

    public static bool SendBytesToPrinter(string szPrinterName, byte[] bytes)
    {
        if (string.IsNullOrEmpty(szPrinterName) || bytes == null || bytes.Length == 0) return false;
        IntPtr hPrinter = IntPtr.Zero;
        DOCINFOA di = new DOCINFOA();
        di.pDocName = "RAW_CUT";
        di.pDataType = "RAW";
        bool success = false;

        if (OpenPrinter(szPrinterName.Normalize(), out hPrinter, IntPtr.Zero))
        {
            if (StartDocPrinter(hPrinter, 1, di))
            {
                if (StartPagePrinter(hPrinter))
                {
                    IntPtr pUnmanagedBytes = Marshal.AllocCoTaskMem(bytes.Length);
                    Marshal.Copy(bytes, 0, pUnmanagedBytes, bytes.Length);
                    int written = 0;
                    success = WritePrinter(hPrinter, pUnmanagedBytes, bytes.Length, out written);
                    Marshal.FreeCoTaskMem(pUnmanagedBytes);
                    EndPagePrinter(hPrinter);
                }
                EndDocPrinter(hPrinter);
            }
            ClosePrinter(hPrinter);
        }
        return success;
    }
}
"@
    try {
        Add-Type -TypeDefinition $rawPrinterCode -ErrorAction SilentlyContinue
    } catch {}
}

if ($AutoCut) {
    Ensure-RawPrinterHelper
}

function Clean-TableString {
    param([string]$raw, [string]$passedHall = '', [string]$passedTable = '')
    if (-not $raw -and -not $passedHall -and -not $passedTable) { return "" }
    $text = if ($raw) { $raw.Trim() } else { "" }

    # Check for special non-dine-in order types (Take Away, Delivery, Parcel, Pickup)
    $combinedCheck = "$text $passedHall $passedTable".Trim()
    if ($combinedCheck -match '(?i)\b(?:take\s*away|takeaway|take\-away|takeout|take\s*out)\b') {
        return "Take Away"
    }
    if ($combinedCheck -match '(?i)\b(?:home\s*delivery|delivery)\b') {
        return "Delivery"
    }
    if ($combinedCheck -match '(?i)\bparcel\b') {
        return "Parcel"
    }
    if ($combinedCheck -match '(?i)\b(?:pickup|pick\s*up|pick\-up)\b') {
        return "Pickup"
    }
    
    # Strip leading Table: / Zone: / Tab: / Zone/Table:
    $text = $text -replace '(?i)^(?:Zone\/Table|Zone|Table|Tab|Table\s*No\.?)\s*[:.\-]?\s*', ''
    $text = $text.Trim()

    if (-not $text) {
        if ($passedHall -and $passedTable) { return "$passedHall / $passedTable" }
        return if ($passedTable) { $passedTable } elseif ($passedHall) { $passedHall } else { "" }
    }

    $zonePart = ""
    $tablePart = ""

    # 1. Check if there is an explicit "Table" or "Tab" keyword
    $m = [regex]::Match($text, '(?i)\b(?:Table|Tab|Table\s*No\.?)\b')
    if ($m.Success) {
        $idx = $m.Index
        $zonePart = $text.Substring(0, $idx).Trim()
        $tablePart = $text.Substring($idx).Trim()
        if (-not $zonePart -and $tablePart -match '/') {
            $slashIdx = $tablePart.LastIndexOf('/')
            $leftSide = $tablePart.Substring(0, $slashIdx).Trim()
            $rightSide = $tablePart.Substring($slashIdx + 1).Trim()
            if (($leftSide -match '\d') -and $rightSide -and ($rightSide -notmatch '\d')) {
                $zonePart = $rightSide
                $tablePart = $leftSide
            }
        }
    } elseif ($text -match '/') {
        $lastSlash = $text.LastIndexOf('/')
        $zonePart = $text.Substring(0, $lastSlash).Trim()
        $tablePart = $text.Substring($lastSlash + 1).Trim()
    } elseif ($text -match '\s+-\s+') {
        $lastDash = $text.LastIndexOf(' - ')
        $zonePart = $text.Substring(0, $lastDash).Trim()
        $tablePart = $text.Substring($lastDash + 3).Trim()
    } elseif ($text -match '^(.*?)[\s\-_]+(\d+[A-Za-z]?)$') {
        $zonePart = $matches[1].Trim()
        $tablePart = $matches[2].Trim()
    } elseif ($text -match '\d') {
        $tablePart = $text
    } else {
        $zonePart = $text
        $tablePart = ""
    }

    # Handle reversed zone-second format like "4 / Non AC" or "Table 4 - Non AC"
    if ($zonePart -and $tablePart -and ($zonePart -match '\d') -and ($tablePart -notmatch '\d') -and ($tablePart -notmatch '(?i)^(?:table|tab|null|undefined|none|[Nn])$')) {
        $tmpZ = $tablePart
        $tablePart = $zonePart
        $zonePart = $tmpZ
    }

    if (-not $zonePart -and $passedHall) { $zonePart = $passedHall.Trim() }
    if (-not $tablePart -and $passedTable) { $tablePart = $passedTable.Trim() }

    # Clean zonePart: strip leading/trailing slashes, dashes, colons, and stray trailing 'T'/'t' from split 'Table'
    $zonePart = $zonePart.Trim(' ', '/', '-', '_', ':')
    $zonePart = ($zonePart -replace '\s+[Tt]$', '').Trim()

    # If tablePart has no digits and is prefix/substring of zonePart or literal 'n'/'N', discard it
    if ($tablePart -and ($tablePart -notmatch '\d')) {
        $tpLow = $tablePart.ToLower()
        $zpLow = $zonePart.ToLower()
        if ($zpLow.StartsWith($tpLow) -or $zpLow.Contains($tpLow) -or ($tablePart -match '(?i)^[Nn]$') -or ($tablePart -match '(?i)^(?:table|tab|null|undefined|none)$')) {
            $tablePart = ""
        }
    }

    # Deduplicate repeated zone names
    if ($zonePart) {
        $subParts = $zonePart -split '\s*[\/\-]\s*' | ForEach-Object { $_.Trim() } | Where-Object { $_.Length -gt 0 }
        if ($subParts.Count -gt 1) {
            $first = $subParts[0]
            $allSame = $true
            foreach ($sp in $subParts) {
                if ($sp -ine $first) { $allSame = $false; break }
            }
            if ($allSame) {
                $zonePart = $first
            } else {
                $unique = New-Object System.Collections.ArrayList
                foreach ($sp in $subParts) {
                    $isSub = $false
                    $spClean = ($sp.ToLower() -replace '[^a-z0-9]', '')
                    foreach ($other in $subParts) {
                        if ($other.Length -gt $sp.Length) {
                            if ($other.ToLower().Contains($sp.ToLower())) {
                                $isSub = $true
                                break
                            }
                            if ($spClean.Length -ge 1 -and $spClean.Length -le 4) {
                                $initials = (($other.Trim() -split '\s+') | ForEach-Object { if ($_.Length -gt 0) { $_.Substring(0, 1) } }) -join ''
                                if ($initials -ieq $spClean) {
                                    $isSub = $true
                                    break
                                }
                            }
                        }
                    }
                    if (-not $isSub) {
                        $found = $false
                        foreach ($u in $unique) {
                            if ($u -ieq $sp) { $found = $true; break }
                        }
                        if (-not $found) { [void]$unique.Add($sp) }
                    }
                }
                $zonePart = ($unique -join ' ')
            }
        }

        # Handle repeated words/phrases like "Garden Area Garden Area"
        $words = $zonePart -split '\s+' | Where-Object { $_.Length -gt 0 }
        if ($words.Count -ge 2 -and ($words.Count % 2 -eq 0)) {
            $half = $words.Count / 2
            $firstHalf = ($words[0..($half - 1)] -join ' ')
            $secondHalf = ($words[$half..($words.Count - 1)] -join ' ')
            if ($firstHalf -ieq $secondHalf) {
                $zonePart = $firstHalf
            }
        }
        $words = $zonePart -split '\s+' | Where-Object { $_.Length -gt 0 }
        if ($words.Count -ge 3) {
            $leadClean = ($words[0].ToLower() -replace '[^a-z0-9]', '')
            $restWords = $words[1..($words.Count - 1)]
            $restInit = ($restWords | ForEach-Object { $_.Substring(0, 1) }) -join ''
            if ($leadClean -and ($leadClean -ieq $restInit)) {
                $zonePart = ($restWords -join ' ')
            }
        }
    }

    # If tablePart contains zone name or first word of zone, strip it
    if ($zonePart -and $tablePart) {
        $escZone = [regex]::Escape($zonePart)
        $tablePart = ($tablePart -replace "(?i)^$escZone\s*[\/\-_]?\s*", '').Trim()
        $zoneWords = $zonePart -split '\s+' | Where-Object { $_.Length -gt 0 }
        if ($zoneWords.Count -gt 0) {
            $escFirstWord = [regex]::Escape($zoneWords[0])
            $tablePart = ($tablePart -replace "(?i)^$escFirstWord\s*[\/\-_]?\s*", '').Trim()
        }
    }

    # Format tablePart as "Table - N"
    $tableNum = ""
    $cleanedTablePart = ($tablePart -replace '(?i)^(?:Table|Tab|T\s*able|able|ble)\s*[-#:]?\s*', '').Trim()
    if ($cleanedTablePart -match '(\d+[A-Za-z]?)$') {
        $tableNum = $matches[1].Trim()
    } elseif ($cleanedTablePart -match '\d') {
        $tableNum = $cleanedTablePart
    }

    if ($tableNum -match '(?i)^[Nn]$' -or ($tableNum -and $tableNum -notmatch '\d')) {
        $tableNum = ""
    }

    $formattedTable = if ($tableNum) {
        $digitsOnly = ($tableNum -replace '(?i)^(?:Table|Tab)\s*[-#:]?\s*', '').Trim()
        $tVal = if ($digitsOnly) { $digitsOnly } else { $tableNum }
        "Table - $tVal"
    } elseif ($tablePart -and $tablePart -match '\d') {
        $tablePart
    } else {
        ""
    }

    if (-not $formattedTable -and $passedTable -and $passedTable -match '\d' -and $passedTable -notmatch '(?i)^[Nn]$') {
        $digitsOnly = ($passedTable -replace '(?i)^(?:Table|Tab)\s*[-#:]?\s*', '').Trim()
        $tVal = if ($digitsOnly) { $digitsOnly } else { $passedTable }
        $formattedTable = "Table - $tVal"
    }

    if ($zonePart) {
        $zonePart = ($zonePart -replace '(?i)\bnon[\s\-_]*ac\b', 'Non AC' -replace '(?i)\bac\b', 'AC' -replace '\s+', ' ').Trim()
    }

    if ($zonePart -and $formattedTable) {
        return "$zonePart / $formattedTable"
    }
    if ($formattedTable) {
        return $formattedTable
    }
    return $zonePart
}

# Process-level caches (makes daemon printing sub-second by avoiding repeated WinSpool/GDI+/csc.exe overhead)
$script:installedPrinters = @()
$script:defaultWindowsPrinter = $null
$script:loadedConfig = $null
$script:printerCacheTime = [DateTime]::MinValue
$script:resolvedPrinterCache = @{}
$script:printerPaperWidthCache = @{}
$script:fontCache = @{}
$script:brush = [System.Drawing.Brushes]::Black

$fmtTypoInit = [System.Drawing.StringFormat]::GenericTypographic
$script:formatLeft = New-Object System.Drawing.StringFormat($fmtTypoInit)
$script:formatLeft.Alignment = [System.Drawing.StringAlignment]::Near
$script:formatLeft.LineAlignment = [System.Drawing.StringAlignment]::Near
$script:formatLeft.FormatFlags = [System.Drawing.StringFormatFlags]((([int]$script:formatLeft.FormatFlags) -band (-bnot [int][System.Drawing.StringFormatFlags]::LineLimit)) -bor [int][System.Drawing.StringFormatFlags]::MeasureTrailingSpaces)

$script:formatCenter = New-Object System.Drawing.StringFormat($script:formatLeft)
$script:formatCenter.Alignment = [System.Drawing.StringAlignment]::Center

$script:formatRight = New-Object System.Drawing.StringFormat($script:formatLeft)
$script:formatRight.Alignment = [System.Drawing.StringAlignment]::Far

$script:formatRightNoWrap = New-Object System.Drawing.StringFormat($script:formatRight)
$script:formatRightNoWrap.FormatFlags = [System.Drawing.StringFormatFlags]([int]$script:formatRight.FormatFlags -bor [int][System.Drawing.StringFormatFlags]::NoWrap)

function Refresh-PrinterCache {
    param([switch]$Force)
    $ageSec = ([DateTime]::UtcNow - $script:printerCacheTime).TotalSeconds
    if (-not $Force -and $script:installedPrinters.Count -gt 0 -and $ageSec -lt 60) {
        return
    }
    $script:installedPrinters = @([System.Drawing.Printing.PrinterSettings]::InstalledPrinters)
    $script:defaultWindowsPrinter = $null
    try {
        $script:defaultWindowsPrinter = (New-Object System.Drawing.Printing.PrinterSettings).PrinterName
    } catch { }
    if (-not $script:defaultWindowsPrinter -and $script:installedPrinters.Count -gt 0) {
        $script:defaultWindowsPrinter = $script:installedPrinters[0]
    }
    $script:loadedConfig = $null
    $cfgPaths = @(
        (Join-Path $PSScriptRoot "print-worker-config.json"),
        "C:\Program Files\Printer Bridge\print-worker-config.json"
    )
    foreach ($cp in $cfgPaths) {
        if (Test-Path $cp) {
            try {
                $script:loadedConfig = Get-Content $cp -Raw | ConvertFrom-Json
                if ($script:loadedConfig) { break }
            } catch { }
        }
    }
    $script:resolvedPrinterCache.Clear()
    $script:printerPaperWidthCache.Clear()
    $script:printerCacheTime = [DateTime]::UtcNow
}

function Get-CachedFontSet {
    param([string]$FamilyName = "Poppins")
    $key = if ($FamilyName) { $FamilyName } else { "Poppins" }
    if ($script:fontCache.ContainsKey($key)) {
        return $script:fontCache[$key]
    }
    $fs = @{
        Header     = New-Object System.Drawing.Font($key, 12.0, [System.Drawing.FontStyle]::Bold)
        Token      = New-Object System.Drawing.Font($key, 13.0, [System.Drawing.FontStyle]::Bold)
        Label      = New-Object System.Drawing.Font($key, 10.5, [System.Drawing.FontStyle]::Bold)
        LabelSmall = New-Object System.Drawing.Font($key, 10.0, [System.Drawing.FontStyle]::Bold)
        Value      = New-Object System.Drawing.Font($key, 9.5, [System.Drawing.FontStyle]::Regular)
        ValueSmall = New-Object System.Drawing.Font($key, 9.0, [System.Drawing.FontStyle]::Regular)
        ValueBold  = New-Object System.Drawing.Font($key, 9.5, [System.Drawing.FontStyle]::Bold)
        Handle     = New-Object System.Drawing.Font($key, 10.5, [System.Drawing.FontStyle]::Bold)
        Item         = New-Object System.Drawing.Font($key, 9.5, [System.Drawing.FontStyle]::Regular)
        KOTHeader    = New-Object System.Drawing.Font($key, 14.0, [System.Drawing.FontStyle]::Bold)
        KOTToken     = New-Object System.Drawing.Font($key, 15.5, [System.Drawing.FontStyle]::Bold)
        KOTItem      = New-Object System.Drawing.Font($key, 12.5, [System.Drawing.FontStyle]::Regular)
        KOTNote      = New-Object System.Drawing.Font($key, 11.5, [System.Drawing.FontStyle]::Bold)
        KOTMetaLabel = New-Object System.Drawing.Font($key, 11.5, [System.Drawing.FontStyle]::Bold)
        KOTMetaValue = New-Object System.Drawing.Font($key, 11.0, [System.Drawing.FontStyle]::Regular)
        Bill58Item      = New-Object System.Drawing.Font($key, 8.5, [System.Drawing.FontStyle]::Regular)
        Bill58Header    = New-Object System.Drawing.Font($key, 7.0, [System.Drawing.FontStyle]::Bold)
        Bill58Small     = New-Object System.Drawing.Font($key, 7.0, [System.Drawing.FontStyle]::Regular)
        Bill58SmallBold = New-Object System.Drawing.Font($key, 7.5, [System.Drawing.FontStyle]::Bold)
        Header11     = New-Object System.Drawing.Font($key, 11.0, [System.Drawing.FontStyle]::Bold)
    }
    $script:fontCache[$key] = $fs
    return $fs
}

if (-not $Daemon) {
    Refresh-PrinterCache -Force
    $installedPrinters = $script:installedPrinters
    $defaultWindowsPrinter = $script:defaultWindowsPrinter
    $loadedConfig = $script:loadedConfig
}

function Find-MatchingPrinter {
    param([string]$target)
    if (-not $target) { return $defaultWindowsPrinter }
    $clean = $target.Trim()
    if ($clean.Length -eq 0 -or $clean -ieq 'default') { return $defaultWindowsPrinter }

    # 1. Exact case-insensitive match
    foreach ($p in $installedPrinters) {
        if ($p -ieq $clean) { return $p }
    }

    # 2. Check config.printers map if clean target is a logical alias (e.g. "Default Bill Printer", "Kitchen Printer")
    if ($loadedConfig) {
        if ($loadedConfig.printers) {
            $pObj = $loadedConfig.printers
            if ($pObj.$clean) {
                $mapped = $pObj.$clean
                foreach ($p in $installedPrinters) {
                    if ($p -ieq $mapped) { return $p }
                }
            }
        }
        if ($clean -match '(?i)kitchen|kot' -and $loadedConfig.kot_printer_name) {
            foreach ($p in $installedPrinters) {
                if ($p -ieq $loadedConfig.kot_printer_name) { return $p }
            }
        }
        if ($clean -match '(?i)bill|cash|counter' -and $loadedConfig.bill_printer_name) {
            foreach ($p in $installedPrinters) {
                if ($p -ieq $loadedConfig.bill_printer_name) { return $p }
            }
        }
    }

    # 3. Match with trailing parentheses stripped / added (e.g. "Rugtek Printer(1)" vs "Rugtek Printer")
    $cleanNoParen = ($clean -replace '\(\d+\)$', '').Trim()
    foreach ($p in $installedPrinters) {
        if ($p -ieq $cleanNoParen) { return $p }
    }

    # 4. Substring match (either installed printer contains target or target contains installed printer)
    foreach ($p in $installedPrinters) {
        if ($p.ToLower().Contains($clean.ToLower()) -or $clean.ToLower().Contains($p.ToLower())) {
            return $p
        }
    }

    # 5. Normalized alphanumeric match (strip spaces, hyphens, etc.)
    $cleanNorm = ($clean -replace '[^a-zA-Z0-9]', '').ToLower()
    if ($cleanNorm.Length -gt 0) {
        foreach ($p in $installedPrinters) {
            $pNorm = ($p -replace '[^a-zA-Z0-9]', '').ToLower()
            if ($pNorm -eq $cleanNorm -or $pNorm.Contains($cleanNorm) -or $cleanNorm.Contains($pNorm)) {
                return $p
            }
        }
    }

    # 6. Check if target is a known WebUSB/driver alias for Rugtek or 80mm receipt printers
    if ($clean -match '(?i)_?80\s*series|pos-?80|receipt|rugtek') {
        foreach ($p in $installedPrinters) {
            if ($p -match '(?i)rugtek|pos-?80|80mm|receipt') {
                return $p
            }
        }
    }

    # 7. Check if target indicates Bill / Billing / Cashier -> map to Bill printer (e.g. Rugtek)
    if ($clean -match '(?i)bill|billing|cash|counter') {
        foreach ($p in $installedPrinters) {
            if ($p -match '(?i)rugtek|bill|receipt|pos-?80|80mm') {
                return $p
            }
        }
    }

    # 8. Check if target indicates Kitchen / KOT / Cook -> map to KOT printer (e.g. TP 3260)
    if ($clean -match '(?i)kitchen|kot|cook') {
        foreach ($p in $installedPrinters) {
            if ($p -match '(?i)tp|kitchen|kot|3260') {
                return $p
            }
        }
    }

    return $defaultWindowsPrinter
}

function Invoke-ReceiptPrint {
    param (
        [string]$FilePath,
        [string]$PrinterName = "",
        [string]$FontFamily = "Poppins",
        [float]$FontSize = 10.5,
        [string]$RestaurantName = "",
        [string]$InstagramHandle = "",
        [string]$CustomerAddress = "",
        [string]$BillSlogan = "",
        [string]$LogoPath = "",
        [string]$PaperSize = "",
        [bool]$AutoCut = $false,
        [bool]$IsKOT = $false,
        [switch]$SilentDaemon,
        [switch]$Retried
    )

    if (-not $FilePath -or -not (Test-Path $FilePath)) {
        throw "Print file not found: $FilePath"
    }

    if ($CustomerAddress -and ($CustomerAddress -match '^(?:https?:\/\/)?(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?$' -or $CustomerAddress -match '^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$')) {
        $CustomerAddress = ""
    }

    Refresh-PrinterCache
    $installedPrinters = $script:installedPrinters
    $defaultWindowsPrinter = $script:defaultWindowsPrinter
    $loadedConfig = $script:loadedConfig

    $cacheKey = "$($PrinterName)|$($IsKOT)"
    $resolvedPrinter = $null
    if ($script:resolvedPrinterCache.ContainsKey($cacheKey)) {
        $resolvedPrinter = $script:resolvedPrinterCache[$cacheKey]
    } else {
        # Resolve target printer against Windows installed printers
        if ($PrinterName) {
            $resolvedPrinter = Find-MatchingPrinter -target $PrinterName
        }

        # If not resolved yet (e.g. POS sent "Kitchen Printer" which is a profile name, not Windows driver name)
        if (-not $resolvedPrinter -and $loadedConfig) {
            if (($IsKOT -or $PrinterName -match '(?i)kitchen|kot') -and $loadedConfig.kot_printer_name) {
                $resolvedPrinter = Find-MatchingPrinter -target $loadedConfig.kot_printer_name
            } elseif ($PrinterName -match '(?i)bill|cash' -and $loadedConfig.bill_printer_name) {
                $resolvedPrinter = Find-MatchingPrinter -target $loadedConfig.bill_printer_name
            } elseif (-not $IsKOT -and $loadedConfig.bill_printer_name) {
                $resolvedPrinter = Find-MatchingPrinter -target $loadedConfig.bill_printer_name
            } elseif ($loadedConfig.printer_name) {
                $resolvedPrinter = Find-MatchingPrinter -target $loadedConfig.printer_name
            }
        }

        # Fallback: Windows default printer
        if (-not $resolvedPrinter -and $defaultWindowsPrinter) {
            $resolvedPrinter = Find-MatchingPrinter -target $defaultWindowsPrinter
            if (-not $resolvedPrinter) { $resolvedPrinter = $defaultWindowsPrinter }
        }

        # Fallback: first available thermal/POS printer (excluding PDF, OneNote, XPS, Fax)
        if (-not $resolvedPrinter) {
            foreach ($p in $installedPrinters) {
                if (-not ($p -match '(?i)pdf|onenote|xps|fax|document writer|root print queue')) {
                    $resolvedPrinter = $p
                    break
                }
            }
        }

        # Ultimate fallback: first installed printer
        if (-not $resolvedPrinter -and $installedPrinters.Count -gt 0) {
            $resolvedPrinter = $installedPrinters[0]
        }

        if ($resolvedPrinter) {
            $script:resolvedPrinterCache[$cacheKey] = $resolvedPrinter
        }
    }

    if (-not $resolvedPrinter) {
        if ($SilentDaemon) {
            throw "No valid printer found on this system"
        }
        Write-Error "No valid printer found on this system"
        exit 1
    }

    if (-not $SilentDaemon -and $PrinterName -and $PrinterName -ne $resolvedPrinter) {
        Write-Host "Routing requested printer '$PrinterName' to physical printer: '$resolvedPrinter'"
    }

    $PrinterName = $resolvedPrinter

    if (-not $SilentDaemon) {
        Write-Host "Printing in $FontFamily to: $PrinterName"
    }

# Read file and remove ESC/POS control sequences safely (never swallow receipt text or newlines!)
$rawText = [System.IO.File]::ReadAllText($FilePath, [System.Text.Encoding]::UTF8)
if ($null -eq $rawText) { $rawText = "" }
$rawText = $rawText.TrimStart([char]0xFEFF)
$cleanText = $rawText `
    -replace '\x1B[@=<>c]', '' `
    -replace '\x1B[!\-a-zA-Z%][\x00-\x1F]', '' `
    -replace '\x1D[V!a-zA-Z][\x00-\x1F]?', '' `
    -replace '\x1B', '' `
    -replace '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]', ''

# Auto-switch font to Nirmala UI if Gujarati (\u0A80-\u0AFF) or Indic script (\u0900-\u097F) is detected
if ($cleanText -match '[\u0A80-\u0AFF\u0900-\u097F]') {
    $FontFamily = "Nirmala UI"
}

$lines = $cleanText -split "`r?`n"

# Hard guard: NEVER send a blank or separator-only page to a thermal printer
$printableContentLines = @($lines | Where-Object {
    $tCheck = $_.Trim()
    $tCheck.Length -gt 0 -and -not ($tCheck -match '^[-=_*\u2500-\u257F\u2014\u2013\s]+$')
})
if ($printableContentLines.Count -eq 0) {
    throw "Skipped blank print job (no printable content in $FilePath)"
}

# Pre-scan for missing discount in Customer Bill
$hasDiscountLine = $false
$scanSubtotal = 0.0
$scanGrandTotal = 0.0
$scanTaxes = 0.0
$scanOtherCharges = 0.0
$scanRoundOff = 0.0

foreach ($l in $lines) {
    $tr = $l.Trim()
    if (-not $tr) { continue }
    if ($tr -match '(?i)^(?:Dine[\s\-]*In\s+Discount|Table\s+Discount|Order\s+Discount|Flat\s+Discount|Item\s+Discount|Special\s+Discount|Bill\s+Discount|Cust(?:omer)?\s+Discount|General\s+Discount|Loyalty\s+Discount|Discount|Disc\.?)\b' -and -not ($tr -match '(?i)After\s*Disc')) {
        $hasDiscountLine = $true
    }
    if ($tr -match '(?i)(?:Tot(?:al)?\s*Qty\s*:\s*[^\s]+\s+)?(?:S\.?\s*Total|Sub\s*Total|Subtotal|S\-Total)\s*:?\s*(?:Rs\.?|Rs.)?\s*([\d,]+\.?\d*)' -and -not ($tr -match '(?i)After\s*Disc')) {
        try { $scanSubtotal = [double]($matches[1] -replace ',', '') } catch {}
    }
    if ($tr -match '(?i)^(?:CGST|SGST|IGST|GST|VAT)[\d.%\s]*:?\s*(?:Rs\.?|Rs.)?\s*([\d,]+\.?\d*)') {
        try { $scanTaxes += [double]($matches[1] -replace ',', '') } catch {}
    }
    if ($tr -match '(?i)^(?:Service\s*Charge|Delivery(?:\s*Charge)?|Packaging(?:\s*Charge)?|Container(?:\s*Charge)?|Tips?)\b[\d.%\s]*:?\s*(?:Rs\.?|Rs.)?\s*([\d,]+\.?\d*)') {
        try { $scanOtherCharges += [double]($matches[1] -replace ',', '') } catch {}
    }
    if ($tr -match '(?i)^(?:Round\s*Off|Rounding)\s*:?\s*(?:Rs\.?|Rs.)?\s*([+\-]?[\d,]+\.?\d*)') {
        try { $scanRoundOff += [double]($matches[1] -replace ',', '') } catch {}
    }
    if ($tr -match '(?i)^(?:Grand\s*Total|Final\s*Total|Net\s*Amount|Total\s*Amount|Total\s*Payable|Net\s*Payable)\s*:?\s*(?:Rs\.?|Rs.)?\s*([\d,]+\.?\d*)') {
        try { $scanGrandTotal = [double]($matches[1] -replace ',', '') } catch {}
    }
}

if (-not $hasDiscountLine -and $scanSubtotal -gt 0 -and $scanGrandTotal -gt 0) {
    $expectedGt = [Math]::Round(($scanSubtotal + $scanTaxes + $scanOtherCharges + $scanRoundOff), 2)
    $diff = [Math]::Round(($expectedGt - $scanGrandTotal), 2)
    if ($diff -ge 0.50) {
        $calcPct = [Math]::Round(($diff / $scanSubtotal) * 100.0, 1)
        if ([Math]::Abs($calcPct - [Math]::Round($calcPct)) -le 0.15) {
            $calcPct = [Math]::Round($calcPct)
        }
        $discLabel = if ($calcPct -gt 0) {
            $pctStr = if ($calcPct % 1 -eq 0) { [int]$calcPct } else { $calcPct }
            "Discount ($pctStr%):"
        } else {
            "Discount:"
        }
        $discLine = "$discLabel Rs. " + ("{0:N2}" -f $diff)

        # Inject right after Sub Total line in $lines
        $newLines = [System.Collections.Generic.List[string]]::new()
        $injected = $false
        foreach ($l in $lines) {
            $newLines.Add($l)
            if (-not $injected -and ($l.Trim() -match '(?i)(?:S\.?\s*Total|Sub\s*Total|Subtotal|S\-Total)' -and -not ($l.Trim() -match '(?i)After\s*Disc'))) {
                $newLines.Add($discLine)
                $injected = $true
            }
        }
        if (-not $injected) {
            $tempLines = [System.Collections.Generic.List[string]]::new()
            foreach ($l in $newLines) {
                if (-not $injected -and ($l.Trim() -match '(?i)^(?:Grand\s*Total|Final\s*Total|Net\s*Amount|Total\s*Amount)')) {
                    $tempLines.Add($discLine)
                    $injected = $true
                }
                $tempLines.Add($l)
            }
            $newLines = $tempLines
        }
        $lines = $newLines.ToArray()
    }
}

$isKOT = $IsKOT -or ($cleanText -match '(?i)kitchen\s*order|kot\s*#|kot\s*:|order\s*#.*kot|\bkot\b|\bkitchen\b')
$hasTableOrZone = ($cleanText -match '(?i)\b(?:table|tab|zone)\b')
$isDeliveryKOT = $isKOT -and (-not $hasTableOrZone) -and ($cleanText -match '(?i)\b(?:type|order\s*type)\s*[:.\-]?\s*delivery\b' -or $cleanText -match '(?i)\bdelivery\s*(?:order|kot)\b' -or ($cleanText -match '(?i)\bdelivery\b' -and -not ($cleanText -match '(?i)\b(?:dine[\s\-]?in|table)\b')))

# Resolve Restaurant Name dynamically if not passed
$resolvedRestaurantName = $RestaurantName.Trim()
if (-not $resolvedRestaurantName) {
    for ($idx = 0; $idx -lt [Math]::Min($lines.Count, 5); $idx++) {
        $t = $lines[$idx].Trim()
        if ($t.Length -gt 0 -and -not ($t -match '^[-=_*]{3,}$') -and -not ($t -match '^(Token|GSTIN|Lic|Date|Bill|Zone|Item|Table|Cashier|Ph|Phone|Order)') -and -not ($t -match ':')) {
            $resolvedRestaurantName = $t
            # Check if next line is continuation of multi-line restaurant name (e.g. "Varnamn -" followed by "The Southern Stories")
            if ($idx + 1 -lt $lines.Count) {
                $nextT = $lines[$idx + 1].Trim()
                if ($nextT.Length -gt 0 -and -not ($nextT -match '^[-=_*]{3,}$') -and -not ($nextT -match '^(GSTIN|Lic|Date|Bill|Zone|Item|Table|Cashier|Ph|Phone|Order|Address|Addr|Loc|Location)') -and -not ($nextT -match ':') -and -not ($nextT -match '^(TAX|RETAIL|CASH|KOT|BILL)\b') -and -not ($nextT -match '\d{5,}') -and ($t -match '[---&,]$' -or $nextT -match '^(The|And|&|Story|Stories|Kitchen|Cafe|Restaurant|Bistro|Lounge|Dhaba)\b')) {
                    $resolvedRestaurantName = "$t $nextT"
                }
            }
            break
        }
    }
}
if (-not $resolvedRestaurantName) {
    $resolvedRestaurantName = "Restaurant"
}

# Resolve Instagram Handle
$resolvedInstagramHandle = $InstagramHandle.Trim().TrimStart('@')
if (-not $resolvedInstagramHandle) {
    foreach ($l in $lines) {
        $t = $l.Trim()
        if ($t -match '^@([A-Za-z0-9_.]+)$' -or $t -match '(?i)instagram\s*:?\s*@?([A-Za-z0-9_.]+)' -or $t -match '(?i)follow\s*us\s*on\s*instagram\s*:?\s*@?([A-Za-z0-9_.]+)') {
            $resolvedInstagramHandle = $matches[1].Trim().TrimStart('@')
            break
        }
    }
}

# Dynamic validation only when not already cached (avoids slow WinSpool IsValid query on every print)
if (-not $script:resolvedPrinterCache.ContainsKey($cacheKey)) {
    $testSettings = New-Object System.Drawing.Printing.PrinterSettings
    if ($resolvedPrinter) { $testSettings.PrinterName = $resolvedPrinter }
    if (-not $resolvedPrinter -or -not $testSettings.IsValid) {
        $thermal = @($installedPrinters | Where-Object { $_ -match '(?i)(?:TP|POS|Thermal|Receipt|80|RP|Rugtek|Epson)' })
        if ($thermal.Count -gt 0) {
            $resolvedPrinter = $thermal[0]
        } elseif ($installedPrinters.Count -gt 0) {
            $resolvedPrinter = $installedPrinters[0]
        }
    }
    if ($resolvedPrinter) {
        $script:resolvedPrinterCache[$cacheKey] = $resolvedPrinter
    }
}

$printDoc = New-Object System.Drawing.Printing.PrintDocument
if ($resolvedPrinter) {
    $printDoc.PrinterSettings.PrinterName = $resolvedPrinter
}
$printDoc.PrintController = New-Object System.Drawing.Printing.StandardPrintController # Suppress print status dialog

# Reuse cached GDI+ fonts, brush, and StringFormats (0ms allocation per print)
$fontSet        = Get-CachedFontSet -FamilyName $FontFamily
$fontHeader     = $fontSet.Header
$fontToken      = $fontSet.Token
$fontLabel      = $fontSet.Label
$fontLabelSmall = $fontSet.LabelSmall
$fontValue      = $fontSet.Value
$fontValueSmall = $fontSet.ValueSmall
$fontValueBold  = $fontSet.ValueBold
$fontHandle     = $fontSet.Handle
$fontItem         = $fontSet.Item
$fontKOTHeader    = $fontSet.KOTHeader
$fontKOTToken     = $fontSet.KOTToken
$fontKOTItem      = $fontSet.KOTItem
$fontKOTNote      = $fontSet.KOTNote
$fontKOTMetaLabel = $fontSet.KOTMetaLabel
$fontKOTMetaValue = $fontSet.KOTMetaValue
$font11Cached     = $fontSet.Header11
$brush            = $script:brush

# Dynamic height calculation to prevent printer from ejecting empty blank page at bottom or cutting footer
$lineCount = [Math]::Max(1, ($lines | Where-Object { $_.Trim().Length -gt 0 }).Count)
$estimatedHeight = if ($isKOT) { [int]($lineCount * 28 + 80) } else { [int]($lineCount * 18 + 45) }
if ($estimatedHeight -lt 80) { $estimatedHeight = 80 }

# Preserve the thermal driver's full printable roll width (cached per printer to avoid driver IPC overhead per job)
$targetPaperW = 284
if ($resolvedPrinter -and $script:printerPaperWidthCache.ContainsKey($resolvedPrinter)) {
    $targetPaperW = $script:printerPaperWidthCache[$resolvedPrinter]
} else {
    $driverPaperW = 0
    try {
        $rawPaperW = [int]$printDoc.DefaultPageSettings.PaperSize.Width
        $rawPrintW = [int][Math]::Ceiling($printDoc.DefaultPageSettings.PrintableArea.Width)
        if ($rawPaperW -gt 100 -and $rawPaperW -le 350) {
            $driverPaperW = $rawPaperW
            if ($rawPrintW -gt $driverPaperW -and $rawPrintW -le 350) {
                $driverPaperW = $rawPrintW
            }
        }
    } catch {}
    $targetPaperW = if ($driverPaperW -gt 100) { $driverPaperW } else { 284 }
    if ($resolvedPrinter) {
        $script:printerPaperWidthCache[$resolvedPrinter] = $targetPaperW
    }
}
$explicitPaperSize = if ($PaperSize) { $PaperSize.Trim() } else { "" }
if ($explicitPaperSize -match '^58' -and $targetPaperW -gt 192) {
    $targetPaperW = 192
}

$printDoc.DefaultPageSettings.PaperSize = New-Object System.Drawing.Printing.PaperSize("CustomReceipt", $targetPaperW, $estimatedHeight)
$printDoc.DefaultPageSettings.Margins = New-Object System.Drawing.Printing.Margins(0, 0, 0, 0)

$formatLeft   = $script:formatLeft
$formatCenter = $script:formatCenter
$formatRight  = $script:formatRight
$formatRightNoWrap = $script:formatRightNoWrap
$printState   = @{ Drawn = 0; Error = $null }

$printDoc.add_PrintPage({
    param($sender, $e)
    try {
    
    # Enable crisp 100% solid black thermal rendering
    $e.Graphics.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::SingleBitPerPixelGridFit
    $e.Graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::None
    
    $y = 4
    
    # Calculate maximum usable printable width without shrinking driver bounds
    $clipW = $e.Graphics.VisibleClipBounds.Width
    $printAreaW = $e.PageSettings.PrintableArea.Width
    if ($clipW -gt 0 -and $clipW -le 350 -and $printAreaW -gt 0 -and $printAreaW -le 350) {
        $paperWidth = [Math]::Min($clipW, $printAreaW)
    } elseif ($clipW -gt 0 -and $clipW -le 350) {
        $paperWidth = $clipW
    } elseif ($printAreaW -gt 0 -and $printAreaW -le 350) {
        $paperWidth = $printAreaW
    } else {
        $paperWidth = $targetPaperW
    }
    $margin = 0
    $rightMargin = 1
    $contentWidth = $paperWidth - ($margin + $rightMargin)

    # Determine 58mm vs 80mm bill layout (explicit config overrides driver width; empty falls back to auto-detect)
    if ($explicitPaperSize -match '^58') {
        $is58mm = $true
        if ($contentWidth -gt 192) { $contentWidth = 192 }
    } elseif ($explicitPaperSize -match '^80') {
        $is58mm = $false
    } else {
        $is58mm = ($contentWidth -lt 235)
    }
    $is58mmBill = ($is58mm -and -not $isKOT)

    # Column widths for item table & summary rows utilizing full printable width (58mm drops "No." column; 80mm unchanged)
    if ($is58mmBill) {
        $colNoWidth = 0
        if ($contentWidth -lt 180) {
            $colQtyWidth = 20
            $colPriceWidth = 36
            $colAmountWidth = 42
        } else {
            $colQtyWidth = 22
            $colPriceWidth = 38
            $colAmountWidth = 44
        }
        $colItemWidth = [Math]::Max(52, $contentWidth - ($colQtyWidth + $colPriceWidth + $colAmountWidth))
        $summaryAmountWidth = [Math]::Max(70, [int][Math]::Round($contentWidth * 0.40))
    } elseif ($is58mm) {
        $colNoWidth = [Math]::Max(20, [int][Math]::Round($contentWidth * 0.11))
        $colQtyWidth = [Math]::Max(22, [int][Math]::Round($contentWidth * 0.12))
        $colPriceWidth = [Math]::Max(36, [int][Math]::Round($contentWidth * 0.19))
        $colAmountWidth = [Math]::Max(42, [int][Math]::Round($contentWidth * 0.22))
        $colItemWidth = [Math]::Max(55, $contentWidth - ($colNoWidth + $colQtyWidth + $colPriceWidth + $colAmountWidth))
        $summaryAmountWidth = [Math]::Max(68, [int][Math]::Round($contentWidth * 0.36))
    } else {
        $colNoWidth = 24
        $colQtyWidth = 24
        $colPriceWidth = 48
        $colAmountWidth = 56
        $colItemWidth = [Math]::Max(60, $contentWidth - ($colNoWidth + $colQtyWidth + $colPriceWidth + $colAmountWidth))
        $summaryAmountWidth = 98
    }
    $billHdrFont      = if ($is58mmBill) { $fontSet.Bill58Header }    else { $fontLabelSmall }
    $billItemFont     = if ($is58mmBill) { $fontSet.Bill58Item }      else { $fontItem }
    $billItemNumFont  = if ($is58mmBill) { $fontSet.Bill58Small }     else { $fontItem }
    $billSumLabelFont = if ($is58mmBill) { $fontSet.Bill58SmallBold } else { $fontLabelSmall }
    $billSumValFont   = if ($is58mmBill) { $fontSet.Bill58Small }     else { $fontValueSmall }
    $billNumFmt       = if ($is58mmBill) { $formatRightNoWrap }       else { $formatRight }
    $summaryLabelWidth = $contentWidth - $summaryAmountWidth
    $billItemSerialNo = 0

    $seenRestaurantName = $false
    $seenGrandTotal = $false
    $lastSubtotal = 0.0
    $seenDeliveryKOTDetails = $false
    $separatorCount = 0
    $hasPrintedTable = $false
    $seenOrderTypeHeader = $false
    $passedItemHeader = $false

    $fullTableDisplay = ""
    $scanZone = ""
    $scanTable = ""
    for ($si = 0; $si -lt $lines.Count; $si++) {
        $st = $lines[$si].Trim()
        if ($st -match '(?i)^(?:Zone\/Table|Table\s*&\s*Zone|Zone\s*&\s*Table|Zone|Hall|Area|Section|Table|Tab|Table\s*No\.?)\s*[:.\-]\s*(.*)$') {
            $rawVal = $matches[1].Trim()
            if ($si + 1 -lt $lines.Count) {
                $nxt = $lines[$si + 1].Trim()
                if ($nxt -and ($nxt -notmatch ':') -and ($nxt -notmatch '^\d+\s*[xX]\s+') -and ($nxt -match '(?i)^(?:Table|Tab|able|ble|le|e|[-#\/])?\s*[-#:]?\s*\d+[A-Za-z]?$')) {
                    $joinSep = if (($rawVal -match '[A-Za-z]$') -and ($nxt -cmatch '^[a-z]')) { "" } else { " " }
                    $rawVal = ($rawVal + $joinSep + $nxt).Trim()
                    $si++
                }
            }
            if ($st -match '(?i)^(?:Zone|Hall|Area|Section)\s*[:.\-]') {
                $z = Clean-TableString $rawVal
                if ($z -and (-not $scanZone -or $z.Length -gt $scanZone.Length)) { $scanZone = $z }
            } else {
                $parsed = Clean-TableString $rawVal
                if ($parsed -match '^(.*?)\s*\/\s*(Table\s*-\s*.*)$') {
                    if (-not $scanZone -or $matches[1].Trim().Length -gt $scanZone.Length) { $scanZone = $matches[1].Trim() }
                    if (-not $scanTable) { $scanTable = $matches[2].Trim() }
                } elseif ($parsed -match '\d') {
                    if (-not $scanTable) { $scanTable = $parsed }
                } elseif ($parsed) {
                    if (-not $scanZone -or $parsed.Length -gt $scanZone.Length) { $scanZone = $parsed }
                }
            }
        } elseif (($st -notmatch ':') -and ($st -notmatch '^\d+\s*[xX]\s+') -and ($st -match '(?i)^(?:Non[\s\-_]*AC|AC|Main\s*Hall|Hall|Outdoor|Garden(?:\s*Area)?|Compound(?:\s*Area)?|VIP|Terrace|Roof)\s*[\/\-]\s*(?:Table\s*[-#:]?\s*)?\d+[A-Za-z]?$')) {
            $parsed = Clean-TableString $st
            if ($parsed -match '^(.*?)\s*\/\s*(Table\s*-\s*.*)$') {
                if (-not $scanZone -or $matches[1].Trim().Length -gt $scanZone.Length) { $scanZone = $matches[1].Trim() }
                if (-not $scanTable) { $scanTable = $matches[2].Trim() }
            }
        }
    }
    if ($scanZone -and $scanTable) {
        $fullTableDisplay = Clean-TableString "$scanZone / $scanTable"
    } elseif ($scanTable) {
        $fullTableDisplay = Clean-TableString "$scanTable"
    } elseif ($scanZone) {
        $fullTableDisplay = Clean-TableString "$scanZone"
    }

    # Optional Restaurant Logo (Bills only, scaled to fit 58mm/80mm width)
    if (-not $isKOT -and $LogoPath -and $LogoPath.Trim() -and (Test-Path $LogoPath.Trim())) {
        try {
            $logoImg = [System.Drawing.Image]::FromFile($LogoPath.Trim())
            $maxLogoW = [Math]::Min($contentWidth, 180)
            $maxLogoH = 60
            $scale = [Math]::Min($maxLogoW / $logoImg.Width, $maxLogoH / $logoImg.Height)
            if ($scale -gt 1) { $scale = 1 }
            $drawW = [int][Math]::Round($logoImg.Width * $scale)
            $drawH = [int][Math]::Round($logoImg.Height * $scale)
            $drawX = [int][Math]::Round($margin + ($contentWidth - $drawW) / 2)
            $e.Graphics.DrawImage($logoImg, $drawX, [int]$y, $drawW, $drawH)
            $logoImg.Dispose()
            $y += $drawH + 4
        } catch {}
    }

    $prevY = $y
    $prevNonContent = $true
    for ($i = 0; $i -lt $lines.Count; $i++) {
        if ($i -gt 0 -and -not $prevNonContent -and $y -gt $prevY) {
            $printState.Drawn++
        }
        $prevY = $y
        $trimmed = $lines[$i].Trim()
        if ($trimmed.Length -eq 0) {
            $prevNonContent = $true
            $y += 4
            continue
        }
        
        # 1. Separator lines
        if ($trimmed -match '^[-=_*\u2500-\u257F\u2014\u2013]{3,}$') {
            $prevNonContent = $true
            $separatorCount++
            if ($seenItemTable) {
                $seenItemTable = $false
            }
            $dashPen = New-Object System.Drawing.Pen([System.Drawing.Color]::Black, 1.5)
            $dashPen.DashStyle = [System.Drawing.Drawing2D.DashStyle]::Solid
            $e.Graphics.DrawLine($dashPen, [float]$margin, [float]($y + 3), [float]($margin + $contentWidth), [float]($y + 3))
            $dashPen.Dispose()
            $y += 9
            continue
        }
        $prevNonContent = $false
        
        # 2. Token line (skip combined "Token #X Cashier: Y" so section 7.8 aligns left/right)
        if (($trimmed -match '^(Token|Token\s*#|Token\s*:|TOKEN|--\s*Token|-+\s*Token)') -and -not ($trimmed -match 'Cashier\s*:')) {
            $cleanedToken = $trimmed -replace '^[-=\s*]+', '' -replace '[-=\s*]+$', ''
            $tokFont = if ($isKOT) { $fontKOTToken } else { $fontToken }
            $tokMeasured = $e.Graphics.MeasureString($cleanedToken, $tokFont, [int]$contentWidth, $formatCenter)
            $lineHeight = [Math]::Max($tokFont.GetHeight($e.Graphics) + 2, $tokMeasured.Height)
            $rect = New-Object System.Drawing.RectangleF([float]$margin, [float]$y, [float]$contentWidth, [float]$lineHeight)
            $e.Graphics.DrawString($cleanedToken, $tokFont, $brush, $rect, $formatCenter)
            $y += $lineHeight + 1
            continue
        }

        # 3. Dynamic Footer: "Thank You for Visiting (Restaurant_name)" & Instagram section
        if ($trimmed -match '(?i)^(Thank\s*You|Thanks|Visit\s*Again|Have\s*a\s*Nice\s*Day|Powered\s*by)' -or ($trimmed -match '(?i)\b(thank\s*you|thanks|visit\s*again)\b')) {
            # On KOTs, print the exact footer line (e.g. "Thank You for Visiting - Kitchen Order")
            if ($isKOT) {
                $kotFootMeasured = $e.Graphics.MeasureString($trimmed, $fontKOTMetaLabel, [int]$contentWidth, $formatCenter)
                $lineHeight1 = [Math]::Max($fontKOTMetaLabel.GetHeight($e.Graphics) + 2, $kotFootMeasured.Height)
                $rect1 = New-Object System.Drawing.RectangleF([float]$margin, [float]$y, [float]$contentWidth, [float]$lineHeight1)
                $e.Graphics.DrawString($trimmed, $fontKOTMetaLabel, $brush, $rect1, $formatCenter)
                $y += $lineHeight1 + 4
                continue
            }

            # Consume restaurant name if on next line
            if ($i + 1 -lt $lines.Count) {
                $nextT = $lines[$i + 1].Trim()
                if ($nextT -ieq $resolvedRestaurantName -or ($resolvedRestaurantName -and $nextT -match [regex]::Escape($resolvedRestaurantName))) {
                    $i++
                }
            }
            
            # Consume restaurant phone if on next line
            $footerPhone = ""
            if ($i + 1 -lt $lines.Count) {
                $nextT = $lines[$i + 1].Trim()
                if ($nextT -match '^(?:Ph|Phone|Tel|Mob|Mobile|Contact)\s*[:.\-]?\s*(\+?[\d\s\-]+)$') {
                    $footerPhone = $nextT
                    $i++
                }
            }

            # Line 1: Thank You for Visiting
            $lineHeight1 = $fontLabel.GetHeight($e.Graphics) + 2
            $rect1 = New-Object System.Drawing.RectangleF([float]$margin, [float]$y, [float]$contentWidth, [float]$lineHeight1)
            $e.Graphics.DrawString("Thank You for Visiting", $fontLabel, $brush, $rect1, $formatCenter)
            $y += $lineHeight1
            
            # Line 2: Restaurant Name
            if ($resolvedRestaurantName) {
                $measuredResSize = $e.Graphics.MeasureString($resolvedRestaurantName, $fontLabel, [int]$contentWidth, $formatCenter)
                $lineHeight2 = [Math]::Max($fontLabel.GetHeight($e.Graphics) + 2, $measuredResSize.Height)
                $rect2 = New-Object System.Drawing.RectangleF([float]$margin, [float]$y, [float]$contentWidth, [float]$lineHeight2)
                $e.Graphics.DrawString($resolvedRestaurantName, $fontLabel, $brush, $rect2, $formatCenter)
                $y += $lineHeight2 + 4
            }
            
            # Line 3: Restaurant Phone Number (center-aligned below footer greeting)
            if ($footerPhone) {
                $lineHeightP = $fontValue.GetHeight($e.Graphics) + 2
                $rectPhone = New-Object System.Drawing.RectangleF([float]$margin, [float]$y, [float]$contentWidth, [float]$lineHeightP)
                $e.Graphics.DrawString($footerPhone, $fontValue, $brush, $rectPhone, $formatCenter)
                $y += $lineHeightP + 4
            }

            # If Instagram handle is available, print Instagram section at bottom
            if ($resolvedInstagramHandle -and $resolvedInstagramHandle -ne "________") {
                # Line 1: Follow us on Instagram
                $instaTitle = "Follow us on Instagram"
                $lineHeightI = $fontValueSmall.GetHeight($e.Graphics) + 2
                $rectInsta = New-Object System.Drawing.RectangleF([float]$margin, [float]$y, [float]$contentWidth, [float]$lineHeightI)
                $e.Graphics.DrawString($instaTitle, $fontValueSmall, $brush, $rectInsta, $formatCenter)
                $y += $lineHeightI + 2

                # Line 2: @instagram_id (on a separate line, center-aligned, bold)
                $handleText = "@$resolvedInstagramHandle"
                $lineHeightH = $fontHandle.GetHeight($e.Graphics) + 2
                $rectHandle = New-Object System.Drawing.RectangleF([float]$margin, [float]$y, [float]$contentWidth, [float]$lineHeightH)
                $e.Graphics.DrawString($handleText, $fontHandle, $brush, $rectHandle, $formatCenter)
                $y += $lineHeightH + 8
            } else {
                $y += 4
            }
            continue
        }

        # Explicit Instagram section (skip duplicate since handled in footer)
        if ($trimmed -match '^Follow\s*us\s*on\s*Instagram' -or $trimmed -match '^Instagram\s*:') {
            if ($i + 1 -lt $lines.Count) {
                $nextTrimmed = $lines[$i + 1].Trim()
                if ($nextTrimmed -match '^@?([A-Za-z0-9_.]+)$' -and -not ($nextTrimmed -match '^(Thank|GST|Ph|Lic|Item|Total|Token)')) {
                    $i++
                }
            }
            continue
        }

        # Standalone Instagram handle (@handle) (skip duplicate)
        if ($trimmed -match '^@([A-Za-z0-9_.]+)$') {
            continue
        }

        # 4. Center-aligned metadata: GSTIN, Lic No, FSSAI
        if ($trimmed -match '^(GSTIN|GST|GSTIN\/UIN|Lic\s*No\.?|Licence\s*No\.?|License\s*No\.?|FSSAI(\s*(Lic|No|Lic\.?\s*No\.?))?)(\s*:|\s*-|\s+)(.*)$' -or $trimmed -match '^(GSTIN|FSSAI|Lic\s*No\.?)\s*:') {
            $labelPart = ""
            $valuePart = ""
            if ($trimmed -match '^([^:]+:)(.*)$') {
                $labelPart = $matches[1].Trim() + " "
                $valuePart = $matches[2].Trim()
            } else {
                $labelPart = $trimmed
            }

            if ($valuePart) {
                $labelSize = $e.Graphics.MeasureString($labelPart, $fontValueBold, [int]1000, $formatLeft)
                $valueSize = $e.Graphics.MeasureString($valuePart, $fontValue, [int]1000, $formatLeft)
                $totalWidth = $labelSize.Width + $valueSize.Width
                
                $startX = $margin + ($contentWidth - $totalWidth) / 2
                $lineHeight = [Math]::Max($labelSize.Height, $valueSize.Height) + 2
                
                $e.Graphics.DrawString($labelPart, $fontValueBold, $brush, [float]$startX, [float]$y, $formatLeft)
                
                $valX = $startX + $labelSize.Width
                $e.Graphics.DrawString($valuePart, $fontValue, $brush, [float]$valX, [float]$y, $formatLeft)
                
                $y += $lineHeight
            } else {
                $lineHeight = $fontValueBold.GetHeight($e.Graphics) + 2
                $rect = New-Object System.Drawing.RectangleF([float]$margin, [float]$y, [float]$contentWidth, [float]$lineHeight)
                $e.Graphics.DrawString($trimmed, $fontValueBold, $brush, $rect, $formatCenter)
                $y += $lineHeight
            }
            continue
        }

        # 5. Center-aligned phone number (Restaurant header in Bill - top header only)
        if (-not $isDeliveryKOT -and $separatorCount -eq 0 -and ($trimmed -match '^(Ph|Phone|Tel|Telephone|Mob|Mobile|Contact|Call|Ph\.)\s*[:.\-]?\s*(\+?[\d\s\-]+)$')) {
            $lineHeight = $fontValue.GetHeight($e.Graphics) + 2
            $rect = New-Object System.Drawing.RectangleF([float]$margin, [float]$y, [float]$contentWidth, [float]$lineHeight)
            $e.Graphics.DrawString($trimmed, $fontValue, $brush, $rect, $formatCenter)
            $y += $lineHeight
            continue
        }

        # 6. Restaurant Address lines (Center-aligned, Regular weight - merge pre-wrapped lines to use full printable width)
        if (-not $isDeliveryKOT -and $separatorCount -eq 0 -and ($trimmed -match '^(Address|Addr|Add|Location)\s*[:\-]?\s*(.*)$' -or ($seenRestaurantName -and -not ($trimmed -match '^(TAX|RETAIL|CASH|KOT|BILL|ORDER|Token|Date|Bill|Zone|Item|Name:|Customer|Cashier|Table|Server|Waiter|Time|Type)\b') -and -not ($trimmed -match '^(GSTIN|GST|Lic|FSSAI)\b')))) {
            $addrText = $trimmed
            if ($trimmed -match '^(Address|Addr|Add|Location)\s*[:\-]\s*(.+)$') {
                $addrText = $matches[2].Trim()
            }
            while ($i + 1 -lt $lines.Count) {
                $nextAddr = $lines[$i + 1].Trim()
                if (-not $nextAddr -or ($nextAddr -match '^[-=_*\u2500-\u257F\u2014\u2013]{3,}$') -or ($nextAddr -match '^(GSTIN|GST|GSTIN\/UIN|Lic\s*No\.?|Licence\s*No\.?|License\s*No\.?|FSSAI|Ph|Phone|Tel|Telephone|Mob|Mobile|Contact|Call|Ph\.|Follow\s*us\s*on\s*Instagram|Instagram\s*:|@|TAX|RETAIL|CASH|KOT|BILL|ORDER|Token|Date|Bill|Zone|Item|Name:|Customer|Cashier|Table|Server|Waiter|Time|Type)\b')) {
                    break
                }
                if ($nextAddr -match '^(Address|Addr|Add|Location)\s*[:\-]\s*(.+)$') {
                    $nextAddr = $matches[2].Trim()
                }
                $addrText = ($addrText.TrimEnd() + " " + $nextAddr.TrimStart()).Trim()
                $i++
            }
            $measured = $e.Graphics.MeasureString($addrText, $fontValue, [int]$contentWidth, $formatCenter)
            $lineHeight = [Math]::Max($fontValue.GetHeight($e.Graphics) + 2, $measured.Height)
            $rect = New-Object System.Drawing.RectangleF([float]$margin, [float]$y, [float]$contentWidth, [float]$lineHeight)
            $e.Graphics.DrawString($addrText, $fontValue, $brush, $rect, $formatCenter)
            $y += $lineHeight + 1
            continue
        }

        # 7. Main Restaurant Name or Document Headers at top of receipt (strip stray "1x " on KOT ORDER headers)
        if ($trimmed -match '^(?:\d+\s*[xX]\s+)?(KITCHEN\s*ORDER|KOT\s*ORDER|KOT\s*#|DELIVERY|DINE\s*IN|TAKEAWAY|TAKE\s*AWAY|PARCEL|PICKUP|PICK\s*UP|TAX\s*INVOICE|RETAIL\s*INVOICE|CASH\s*RECEIPT|BILL\s*OF\s*SUPPLY|ESTIMATE|ORDER\s*#)') {
            $headerText = $trimmed -replace '^\d+\s*[xX]\s+(?=(?:KOT|KITCHEN)\s*ORDER\b)', ''
            if ($headerText -match '(?i)^(?:Delivery|Takeaway|Take\s*away|Parcel|Pickup|Pick\s*up)$') {
                $seenOrderTypeHeader = $true
            }
            $hdrFont = if ($isKOT) {
                if ($headerText -match '(?i)^parcel\b') { $fontKOTToken } else { $fontKOTHeader }
            } else {
                $fontHeader
            }
            $hdrMeasured = $e.Graphics.MeasureString($headerText, $hdrFont, [int]$contentWidth, $formatCenter)
            $lineHeight = [Math]::Max($hdrFont.GetHeight($e.Graphics) + 2, $hdrMeasured.Height)
            $rect = New-Object System.Drawing.RectangleF([float]$margin, [float]$y, [float]$contentWidth, [float]$lineHeight)
            $e.Graphics.DrawString($headerText, $hdrFont, $brush, $rect, $formatCenter)
            $y += $lineHeight + 2
            continue
        }

        # 7.2 Intercept standalone Order Type / Table lines in KOT before item parser
        if ($isKOT -and ($trimmed -match '(?i)^(?:Delivery|Take\s*Away|Takeaway|Parcel|Pickup)(?:\s*[\/\-]\s*Table.*|\s+Table.*)?$')) {
            $cleanTbl = Clean-TableString $trimmed
            if (-not $seenOrderTypeHeader) {
                $otFont = if ($cleanTbl -match '(?i)^parcel$') { $fontKOTToken } else { $fontKOTHeader }
                $otMeasured = $e.Graphics.MeasureString($cleanTbl, $otFont, [int]$contentWidth, $formatCenter)
                $lineHeight = [Math]::Max($otFont.GetHeight($e.Graphics) + 2, $otMeasured.Height)
                $rect = New-Object System.Drawing.RectangleF([float]$margin, [float]$y, [float]$contentWidth, [float]$lineHeight)
                $e.Graphics.DrawString($cleanTbl, $otFont, $brush, $rect, $formatCenter)
                $y += $lineHeight + 2
                $seenOrderTypeHeader = $true
            }
            $hasPrintedTable = $true
            continue
        }

        # Restaurant Name at the top (Bold, Center-aligned, dynamically measured so it is never truncated or cut off)
        if (-not $seenRestaurantName -and ($trimmed -ieq $resolvedRestaurantName -or ($resolvedRestaurantName -and $resolvedRestaurantName.StartsWith($trimmed, [System.StringComparison]::OrdinalIgnoreCase)) -or ($y -lt 45 -and -not ($trimmed -match ':') -and -not ($trimmed -match '^[-=_*]{3,}$') -and -not ($trimmed -match '^(KITCHEN|KOT|TAX|RETAIL|CASH|BILL|ORDER)\b')))) {
            $seenRestaurantName = $true
            
            # The text to print is the full resolved restaurant name
            $resNameToPrint = if ($resolvedRestaurantName -and $resolvedRestaurantName -ne "Restaurant") { $resolvedRestaurantName } else { $trimmed }

            # If the next line in $lines was part of a multi-line restaurant name, advance counter so it is not printed twice
            if ($i + 1 -lt $lines.Count) {
                $nextT = $lines[$i + 1].Trim()
                if ($resNameToPrint -ieq "$trimmed $nextT" -or ($resNameToPrint.EndsWith($nextT, [System.StringComparison]::OrdinalIgnoreCase) -and $nextT.Length -gt 2)) {
                    $i++
                }
            }

            # Choose optimal font size so restaurant name is bold, prominent, and clearly visible
            $resFont = $fontHeader
            $size12 = $e.Graphics.MeasureString($resNameToPrint, $fontHeader, [int]$contentWidth, $formatCenter)
            if ($size12.Height -gt ($fontHeader.GetHeight($e.Graphics) + 6)) {
                $size11 = $e.Graphics.MeasureString($resNameToPrint, $font11Cached, [int]1000, $formatLeft)
                if ($size11.Width -le $contentWidth) {
                    $resFont = $font11Cached
                }
            }

            # Measure full multi-line height so no part is EVER cut off or shortened
            $measuredResSize = $e.Graphics.MeasureString($resNameToPrint, $resFont, [int]$contentWidth, $formatCenter)
            $resHeight = [Math]::Max($resFont.GetHeight($e.Graphics) + 2, $measuredResSize.Height)
            $rect = New-Object System.Drawing.RectangleF([float]$margin, [float]$y, [float]$contentWidth, [float]$resHeight)
            
            $e.Graphics.DrawString($resNameToPrint, $resFont, $brush, $rect, $formatCenter)
            $y += $resHeight + 3

            # Optional Bill Slogan / Heading (Bills only, printed AFTER Restaurant Name)
            if (-not $isKOT -and $BillSlogan -and $BillSlogan.Trim()) {
                $sloganText = $BillSlogan.Trim()
                $measuredSlogan = $e.Graphics.MeasureString($sloganText, $fontValueBold, [int]$contentWidth, $formatCenter)
                $sloganH = [Math]::Max($fontValueBold.GetHeight($e.Graphics) + 2, $measuredSlogan.Height)
                $rectSlogan = New-Object System.Drawing.RectangleF([float]$margin, [float]$y, [float]$contentWidth, [float]$sloganH)
                $e.Graphics.DrawString($sloganText, $fontValueBold, $brush, $rectSlogan, $formatCenter)
                $y += $sloganH + 2
            }
            continue
        }

        # 7.5 Delivery KOT Section: Left Column (KOT Details), Right Column (Customer Details)
        if ($isDeliveryKOT -and (-not $seenDeliveryKOTDetails) -and ($trimmed -match '^(Date|Time|Order\s*#|Server|Waiter|Cashier|Customer|Name|Table|Zone|Type|Ph|Phone|Mob|Address|Addr)\s*[:.\-]?' -or ($trimmed -match '^(\+?91[\-\s]?)?[6-9]\d{9}$'))) {
            $seenDeliveryKOTDetails = $true
            
            $leftLines = New-Object System.Collections.ArrayList
            $custPhone = ""
            $custAddressParts = New-Object System.Collections.ArrayList
            
            # Scan forward from current line up to item separator or item line
            $k = $i
            while ($k -lt $lines.Count) {
                $curTrim = $lines[$k].Trim()
                if ($curTrim -match '^[-=_*]{3,}$' -or $curTrim -match '^\d+\s*[xX]\s+') {
                    break
                }
                if ($curTrim.Length -gt 0) {
                    if ($curTrim -match '^(?:Ph|Phone|Mob|Mobile|Contact|Tel|Telephone)\s*[:.\-]?\s*(\+?[\d\s\-]+)$' -or ($curTrim -match '^(\+?91[\-\s]?)?[6-9]\d{9}$')) {
                        if ($matches[1]) {
                            $custPhone = $matches[1].Trim()
                        } else {
                            $custPhone = $curTrim
                        }
                    }
                    elseif ($curTrim -match '^(?:Address|Addr|Delivery\s*Address|Cust(?:omer)?\s*Address)\s*[:.\-]?\s*(.*)$') {
                        $val = $matches[1].Trim()
                        if ($val) { [void]$custAddressParts.Add($val) }
                    }
                    elseif ($custAddressParts.Count -gt 0 -and ($curTrim -notmatch '^[A-Za-z0-9\/\s\-]+:')) {
                        [void]$custAddressParts.Add($curTrim)
                    }
                    else {
                        [void]$leftLines.Add($curTrim)
                    }
                }
                $k++
            }
            $i = $k - 1 # Advance outer loop to last scanned line
            
            $custAddress = ($custAddressParts -join ' ').Trim()
            
            if ($contentWidth -lt 235) {
                $leftColWidth = [int][Math]::Round($contentWidth * 0.45)
                $rightColX = $margin + $leftColWidth + 6
                $rightColWidth = [Math]::Max(50, $contentWidth - ($leftColWidth + 6))
            } else {
                $leftColWidth = 118
                $rightColX = $margin + 124
                $rightColWidth = $contentWidth - 124
            }
            
            $startY = $y
            $leftY = $startY
            $rightY = $startY
            
            # 1. Render Left Column (KOT Metadata)
            foreach ($lLine in $leftLines) {
                if ($lLine -match '^([^:]+:)(.*)$') {
                    $metaLabel = $matches[1].Trim() + " "
                    $metaVal = $matches[2].Trim()
                    if ($metaLabel -match '(?i)^(?:Table|Zone|Zone\/Table):') {
                        if ($hasPrintedTable) {
                            continue
                        }
                        $cleanTbl = if ($fullTableDisplay) { $fullTableDisplay } else { Clean-TableString $metaVal $scanZone $scanTable }
                        if ($cleanTbl) {
                            if ($cleanTbl -match '(?i)^(?:Take\s*Away|Takeaway|Delivery|Parcel|Pickup)$') {
                                $hasPrintedTable = $true
                                continue
                            }
                            $metaLabel = "Table: "
                            $metaVal = $cleanTbl
                            $hasPrintedTable = $true
                        }
                    }
                    $lineH = $fontLabelSmall.GetHeight($e.Graphics) + 2
                    $labelSize = $e.Graphics.MeasureString($metaLabel, $fontLabelSmall, [int]1000, $formatLeft)
                    
                    $e.Graphics.DrawString($metaLabel, $fontLabelSmall, $brush, [float]$margin, [float]$leftY, $formatLeft)
                    
                    $valX = $margin + $labelSize.Width
                    $isTableField = ($metaLabel -match '(?i)^Table:')
                    $valW = if ($isTableField) { [Math]::Max(50, [int]($contentWidth - $labelSize.Width)) } else { [Math]::Max(10, $leftColWidth - $labelSize.Width) }
                    $valMeasure = $e.Graphics.MeasureString($metaVal, $fontValueSmall, [int]$valW, $formatLeft)
                    $rowH = [Math]::Max($lineH, [int][Math]::Ceiling($valMeasure.Height))
                    $rectVal = New-Object System.Drawing.RectangleF([float]$valX, [float]$leftY, [float]$valW, [float]$rowH)
                    $e.Graphics.DrawString($metaVal, $fontValueSmall, $brush, $rectVal, $formatLeft)
                    $leftY += $rowH
                } else {
                    $lineH = $fontValueSmall.GetHeight($e.Graphics) + 2
                    $lineMeasure = $e.Graphics.MeasureString($lLine, $fontValueSmall, [int]$leftColWidth, $formatLeft)
                    $rowH = [Math]::Max($lineH, [int][Math]::Ceiling($lineMeasure.Height))
                    $rectLine = New-Object System.Drawing.RectangleF([float]$margin, [float]$leftY, [float]$leftColWidth, [float]$rowH)
                    $e.Graphics.DrawString($lLine, $fontValueSmall, $brush, $rectLine, $formatLeft)
                    $leftY += $rowH
                }
            }
            
            # 2. Render Right Column (Customer Details: Ph & Address)
            if ($custPhone) {
                $phLabel = "Ph: "
                $phLabelSize = $e.Graphics.MeasureString($phLabel, $fontLabelSmall, [int]1000, $formatLeft)
                $lineH = $fontLabelSmall.GetHeight($e.Graphics) + 2
                
                $e.Graphics.DrawString($phLabel, $fontLabelSmall, $brush, [float]$rightColX, [float]$rightY, $formatLeft)
                
                $phValX = $rightColX + $phLabelSize.Width
                $e.Graphics.DrawString($custPhone, $fontValueSmall, $brush, [float]$phValX, [float]$rightY, $formatLeft)
                $rightY += $lineH
            }
            
            if ($custAddress) {
                $lineH = $fontValueSmall.GetHeight($e.Graphics) + 2
                # Word-wrap address text neatly across right column WITHOUT "Address:" label on KOT
                $words = $custAddress -split '\s+'
                $curLineWords = New-Object System.Collections.ArrayList
                
                foreach ($w in $words) {
                    if (-not $w) { continue }
                    $testList = New-Object System.Collections.ArrayList
                    $testList.AddRange($curLineWords)
                    [void]$testList.Add($w)
                    $testText = $testList -join ' '
                    $measuredW = $e.Graphics.MeasureString($testText, $fontValueSmall, [int]1000, $formatLeft).Width
                    
                    if ($measuredW -le $rightColWidth -or $curLineWords.Count -eq 0) {
                        [void]$curLineWords.Add($w)
                    } else {
                        $drawText = $curLineWords -join ' '
                        $rectWord = New-Object System.Drawing.RectangleF([float]$rightColX, [float]$rightY, [float]$rightColWidth, [float]$lineH)
                        $e.Graphics.DrawString($drawText, $fontValueSmall, $brush, $rectWord, $formatLeft)
                        $rightY += $lineH
                        $curLineWords.Clear()
                        [void]$curLineWords.Add($w)
                    }
                }
                if ($curLineWords.Count -gt 0) {
                    $drawText = $curLineWords -join ' '
                    $rectWord = New-Object System.Drawing.RectangleF([float]$rightColX, [float]$rightY, [float]$rightColWidth, [float]$lineH)
                    $e.Graphics.DrawString($drawText, $fontValueSmall, $brush, $rectWord, $formatLeft)
                    $rightY += $lineH
                }
            }
            
            # Advance Y past whichever column was taller + spacing
            $y = [Math]::Max($leftY, $rightY) + 6
            continue
        }

        # Standalone restaurant phone in footer (after Grand Total)
        if ($seenGrandTotal -and ($trimmed -match '^(?:Ph|Phone|Tel|Mob|Mobile|Contact)\s*[:.\-]?\s*(\+?[\d\s\-]+)$')) {
            $lineHeight = $fontValue.GetHeight($e.Graphics) + 2
            $rect = New-Object System.Drawing.RectangleF([float]$margin, [float]$y, [float]$contentWidth, [float]$lineHeight)
            $e.Graphics.DrawString($trimmed, $fontValue, $brush, $rect, $formatCenter)
            $y += $lineHeight + 4
            continue
        }

        # Standalone restaurant name in footer (after Grand Total)
        if ($seenGrandTotal -and ($trimmed -ieq $resolvedRestaurantName -or ($resolvedRestaurantName -and $trimmed -match [regex]::Escape($resolvedRestaurantName)))) {
            $resFooterText = if ($resolvedRestaurantName -and $resolvedRestaurantName -ne "Restaurant") { $resolvedRestaurantName } else { $trimmed }
            $measuredResSize = $e.Graphics.MeasureString($resFooterText, $fontLabel, [int]$contentWidth, $formatCenter)
            $lineHeight = [Math]::Max($fontLabel.GetHeight($e.Graphics) + 2, $measuredResSize.Height)
            $rect = New-Object System.Drawing.RectangleF([float]$margin, [float]$y, [float]$contentWidth, [float]$lineHeight)
            $e.Graphics.DrawString($resFooterText, $fontLabel, $brush, $rect, $formatCenter)
            $y += $lineHeight + 4
            continue
        }

        # 7.6 Customer Phone (Bill only): Left-aligned
        if (-not $isKOT -and -not $seenGrandTotal -and ($trimmed -match '^(?:Ph|Phone|Mob|Mobile|Contact|Tel)\s*[:.\-]?\s*(\+?[\d\s\-]+)$')) {
            $custPhone = $matches[1].Trim()
            $phLabel = "Ph: "
            $phLabelSize = $e.Graphics.MeasureString($phLabel, $fontLabelSmall, [int]1000, $formatLeft)
            $lineH = $fontLabelSmall.GetHeight($e.Graphics) + 2
            
            $e.Graphics.DrawString($phLabel, $fontLabelSmall, $brush, [float]$margin, [float]$y, $formatLeft)
            $valX = $margin + $phLabelSize.Width
            $e.Graphics.DrawString($custPhone, $fontValueSmall, $brush, [float]$valX, [float]$y, $formatLeft)
            $y += $lineH
            continue
        }

        # 7.7 Customer Address (Bill header ONLY - NEVER fire inside or after the Item section!)
        if (-not $isKOT -and -not $passedItemHeader -and -not $seenGrandTotal -and -not ($trimmed -match '^(.+?)\s+(\d+)\s+([\d.,]+)\s+([\d.,]+)$') -and ($trimmed -match '^(?:Address|Addr|Location|Delivery\s*Address)\s*[:.\-]?\s*(.*)$' -or ($separatorCount -ge 1 -and -not $seenItemTable -and ($trimmed -match '(?i)\b(street|road|rd|st|sector|sec|nagar|floor|shop|plot|near|opp|opposite|behind|complex|market|colony|chowk|marg|lane|block|city|pincode|pin|\d{6})\b' -or $trimmed -match ',')))) {
            $addrVal = $trimmed -replace '^(?:Address|Addr|Location|Delivery\s*Address)\s*[:.\-]?\s*', ''
            
            # Look ahead for address continuation lines (allow "No:", "Flat:", etc., stop at metadata/items/separators)
            while ($i + 1 -lt $lines.Count) {
                $nextTrimmed = $lines[$i + 1].Trim()
                if ($nextTrimmed.Length -gt 0 -and ($nextTrimmed -notmatch '^[-=_*\u2500-\u257F\u2014\u2013]{3,}$') -and ($nextTrimmed -notmatch '^(.+?)\s+(\d+)\s+([\d.,]+)\s+([\d.,]+)$') -and ($nextTrimmed -notmatch '^(?:No\.?\s+)?Item\s+Qty\s+Price\s+Amount') -and ($nextTrimmed -notmatch '(?i)^(?:Token|Item|ITEM|Qty|Tot|Total|Sub|Grand|Cashier|Ph|Phone|Mob|Mobile|Date|Bill|Table|Zone|Order|Name|Customer|CGST|SGST|IGST|GST|Discount|Service|Thanks|Thank\s*You)\b')) {
                    if ($addrVal -match '[a-zA-Z]$' -and $nextTrimmed -match '^[a-z]') {
                        $addrVal += $nextTrimmed
                    } else {
                        $addrVal += " " + $nextTrimmed
                    }
                    $i++
                } else {
                    break
                }
            }
            $addrVal = ($addrVal -replace '\s+', ' ').Trim()
            
            # If CustomerAddress parameter was passed and is a real address, use it
            if ($CustomerAddress -and $CustomerAddress.Trim().Length -gt 0 -and -not ($CustomerAddress.Trim() -match '(?i)^(?:address\s+on\s+file|on\s+file|no\s+address|not\s+provided|not\s+available|n\/?a|none|null|undefined|-+)$')) {
                $addrVal = $CustomerAddress.Trim()
            }
            
            # Replace empty or placeholder addresses like "Address on file" with "N/A"
            if (-not $addrVal -or ($addrVal -match '(?i)^(?:address\s+on\s+file|on\s+file|no\s+address|not\s+provided|not\s+available|n\/?a|none|null|undefined|-+)$')) {
                $addrVal = "N/A"
            }
            
            $addrLabel = "Address: "
            $addrLabelSize = $e.Graphics.MeasureString($addrLabel, $fontLabelSmall, [int]1000, $formatLeft)
            $lineH = $fontValueSmall.GetHeight($e.Graphics) + 2
            
            # Draw "Address: " bold on left
            $e.Graphics.DrawString($addrLabel, $fontLabelSmall, $brush, [float]$margin, [float]$y, $formatLeft)
            
            # Draw ALL address lines aligned straight underneath the first word (hanging indent)
            # using a bounded RectangleF so long addresses (even comma-joined without spaces) NEVER clip!
            $addrValX = $margin + $addrLabelSize.Width
            $addrAvailW = [Math]::Max(50, [int]($contentWidth - $addrLabelSize.Width))
            $addrDisplay = ($addrVal -replace ',(?=\S)', ', ')
            $addrMeasured = $e.Graphics.MeasureString($addrDisplay, $fontValueSmall, [int]$addrAvailW, $formatLeft)
            $addrH = [Math]::Max($lineH, $addrMeasured.Height + 2)
            $addrRect = New-Object System.Drawing.RectangleF([float]$addrValX, [float]$y, [float]$addrAvailW, [float]$addrH)
            $e.Graphics.DrawString($addrDisplay, $fontValueSmall, $brush, $addrRect, $formatLeft)
            $y += $addrH
            continue
        }

        # 7.8 Combined Token # & Cashier on single line
        if ($trimmed -match '^(Token\s*#?:?\s*\S+)\s+(Cashier\s*:\s*.+)$') {
            $tokPart = $matches[1].Trim()
            $cashPart = $matches[2].Trim()
            $tcFont = if ($isKOT) { $fontKOTMetaLabel } else { $fontLabelSmall }
            $tokW = $e.Graphics.MeasureString($tokPart, $tcFont, [int]1000, $formatLeft).Width
            $cashW = $e.Graphics.MeasureString($cashPart, $tcFont, [int]1000, $formatLeft).Width
            $lineH = $tcFont.GetHeight($e.Graphics) + 2
            if (($tokW + $cashW + 8) -le $contentWidth) {
                $rectTok = New-Object System.Drawing.RectangleF([float]$margin, [float]$y, [float]($contentWidth * 0.55), [float]$lineH)
                $e.Graphics.DrawString($tokPart, $tcFont, $brush, $rectTok, $formatLeft)
                $rectCash = New-Object System.Drawing.RectangleF([float]($margin + $contentWidth * 0.45), [float]$y, [float]($contentWidth * 0.55), [float]$lineH)
                $e.Graphics.DrawString($cashPart, $tcFont, $brush, $rectCash, $formatRight)
                $y += $lineH
            } else {
                $rectTok = New-Object System.Drawing.RectangleF([float]$margin, [float]$y, [float]$contentWidth, [float]$lineH)
                $e.Graphics.DrawString($tokPart, $tcFont, $brush, $rectTok, $formatLeft)
                $y += $lineH
                $rectCash = New-Object System.Drawing.RectangleF([float]$margin, [float]$y, [float]$contentWidth, [float]$lineH)
                $e.Graphics.DrawString($cashPart, $tcFont, $brush, $rectCash, $formatLeft)
                $y += $lineH
            }
            continue
        }

        # 8. Item Table Header: "No. Item Qty Price Amount" in BOLD (58mm omits "No." column)
        if ($trimmed -match '^(?:No\.?\s+)?Item\s+Qty\s+Price\s+Amount' -or $trimmed -match '^(?:NO\.?\s+)?ITEM\s+QTY\s+PRICE\s+AMOUNT') {
            $seenItemTable = $true
            $passedItemHeader = $true
            $billItemSerialNo = 0
            $lineHeight = $billHdrFont.GetHeight($e.Graphics) + 3
            
            if (-not $is58mmBill) {
                # No. Header (Bold, Left-aligned)
                $rectNo = New-Object System.Drawing.RectangleF([float]$margin, [float]$y, [float]$colNoWidth, [float]$lineHeight)
                $e.Graphics.DrawString("No.", $billHdrFont, $brush, $rectNo, $formatLeft)
            }
            
            # Item Header (Bold, Left-aligned)
            $rectItem = New-Object System.Drawing.RectangleF([float]($margin + $colNoWidth), [float]$y, [float]$colItemWidth, [float]$lineHeight)
            $e.Graphics.DrawString("Item", $billHdrFont, $brush, $rectItem, $formatLeft)
            
            # Qty Header (Bold, Right-aligned)
            $rectQty = New-Object System.Drawing.RectangleF([float]($margin + $colNoWidth + $colItemWidth), [float]$y, [float]$colQtyWidth, [float]$lineHeight)
            $e.Graphics.DrawString("Qty", $billHdrFont, $brush, $rectQty, $billNumFmt)
            
            # Price Header (Bold, Right-aligned)
            $rectPrice = New-Object System.Drawing.RectangleF([float]($margin + $colNoWidth + $colItemWidth + $colQtyWidth), [float]$y, [float]$colPriceWidth, [float]$lineHeight)
            $e.Graphics.DrawString("Price", $billHdrFont, $brush, $rectPrice, $billNumFmt)
            
            # Amount Header (Bold, Right-aligned)
            $rectAmount = New-Object System.Drawing.RectangleF([float]($margin + $colNoWidth + $colItemWidth + $colQtyWidth + $colPriceWidth), [float]$y, [float]$colAmountWidth, [float]$lineHeight)
            $e.Graphics.DrawString("Amount", $billHdrFont, $brush, $rectAmount, $billNumFmt)
            
            $y += $lineHeight
            continue
        }

        # 9. Bill Item Row with numbers (e.g. "Dabeli 1 39.00 39.00")
        if ($trimmed -match '^(.+?)\s+(\d+)\s+([\d.,]+)\s+([\d.,]+)$') {
            $seenItemTable = $true
            $passedItemHeader = $true
            $billItemSerialNo++
            $itemName = $matches[1].Trim()
            $qty = $matches[2].Trim()
            $price = $matches[3].Trim()
            $amount = $matches[4].Trim()

            # Merge any pre-wrapped item continuation lines so item names fill full pixel column width
            while ($i + 1 -lt $lines.Count) {
                $nextItemCont = $lines[$i + 1].Trim()
                if (-not $nextItemCont -or ($nextItemCont -match ':') -or ($nextItemCont -match '^[-=_*\u2500-\u257F\u2014\u2013]{3,}$') -or ($nextItemCont -match '^(.+?)\s+(\d+)\s+([\d.,]+)\s+([\d.,]+)$') -or ($nextItemCont -match '^\d+\s*[xX]\s+') -or ($nextItemCont -match '(?i)^(?:Tot|Total|Sub|Discount|Loyalty|Service|CGST|SGST|IGST|GST|Round|Grand|Final|Tax|Delivery|Packaging|Container|Tip|Thank)')) {
                    break
                }
                $itemName = ($itemName + " " + $nextItemCont).Trim()
                $i++
            }
            
            $lineHeight = $billItemFont.GetHeight($e.Graphics) + 2
            $itemMeasured = $e.Graphics.MeasureString($itemName, $billItemFont, [int]$colItemWidth, $formatLeft)
            $rowHeight = [Math]::Max($lineHeight, $itemMeasured.Height)
            
            if (-not $is58mmBill) {
                # Sr. No. (left-aligned)
                $rectNo = New-Object System.Drawing.RectangleF([float]$margin, [float]$y, [float]$colNoWidth, [float]$lineHeight)
                $e.Graphics.DrawString("$billItemSerialNo", $billItemFont, $brush, $rectNo, $formatLeft)
            }
            
            # Item Name (left-aligned, wraps strictly inside $colItemWidth)
            $rectItem = New-Object System.Drawing.RectangleF([float]($margin + $colNoWidth), [float]$y, [float]$colItemWidth, [float]$rowHeight)
            $e.Graphics.DrawString($itemName, $billItemFont, $brush, $rectItem, $formatLeft)
            
            # Qty (right-aligned)
            $rectQty = New-Object System.Drawing.RectangleF([float]($margin + $colNoWidth + $colItemWidth), [float]$y, [float]$colQtyWidth, [float]$lineHeight)
            $e.Graphics.DrawString($qty, $billItemNumFont, $brush, $rectQty, $billNumFmt)
            
            # Price (right-aligned)
            $rectPrice = New-Object System.Drawing.RectangleF([float]($margin + $colNoWidth + $colItemWidth + $colQtyWidth), [float]$y, [float]$colPriceWidth, [float]$lineHeight)
            $e.Graphics.DrawString($price, $billItemNumFont, $brush, $rectPrice, $billNumFmt)
            
            # Amount (right-aligned)
            $rectAmount = New-Object System.Drawing.RectangleF([float]($margin + $colNoWidth + $colItemWidth + $colQtyWidth + $colPriceWidth), [float]$y, [float]$colAmountWidth, [float]$lineHeight)
            $e.Graphics.DrawString($amount, $billItemNumFont, $brush, $rectAmount, $billNumFmt)
            
            $y += $rowHeight
            continue
        }

        # 10. Grand Total line (bold label on left, bold amount right-aligned)
        if ($trimmed -match '^(Grand\s*Total|GRAND\s*TOTAL|Final\s*Total|Net\s*Amount|Total\s*Amount)\s*:?\s+(.+)$') {
            $seenGrandTotal = $true
            $seenItemTable = $false
            $label = $matches[1].Trim()
            if ($label -notmatch ':$') { $label = $label + ":" }
            $amt = $matches[2].Trim()
            if ($amt -notmatch '^Rs\.') {
                $amt = "Rs. " + ($amt -replace '^Rs\.?\s*', '')
            }
            
            $lineHeight = $billSumLabelFont.GetHeight($e.Graphics) + 2
            
            $rectLeft = New-Object System.Drawing.RectangleF([float]$margin, [float]$y, [float]$summaryLabelWidth, [float]$lineHeight)
            $e.Graphics.DrawString($label, $billSumLabelFont, $brush, $rectLeft, $formatLeft)
            
            $rectRight = New-Object System.Drawing.RectangleF([float]($margin + $summaryLabelWidth), [float]$y, [float]$summaryAmountWidth, [float]$lineHeight)
            $e.Graphics.DrawString($amt, $billSumLabelFont, $brush, $rectRight, $billNumFmt)
            
            $y += $lineHeight
            continue
        }

        # 9.5 Combined Total Qty and Sub Total / S.Total on single line (matching Tot Qty and Total Qty)
        if ($trimmed -match '^(Tot(?:al)?\s*Qty\s*:\s*[^\s]+)\s+(?:S\.?\s*Total|Sub\s*Total|Subtotal|S\-Total)\s*:?\s*(?:Rs\.?|Rs.)?\s*(.+)$') {
            $seenItemTable = $false
            $qtyPart = $matches[1].Trim()
            $amt = $matches[2].Trim()
            if ($amt -notmatch '^Rs\.') {
                $amt = "Rs. " + ($amt -replace '^(?:Rs\.?|Rs.)\s*', '')
            }
            if ($amt -match '(\d+(?:\.\d+)?)') {
                try { $lastSubtotal = [double]$matches[1] } catch {}
            }
            
            # Line 1: Total Qty (normalized label, left-aligned)
            $qtyVal = ($qtyPart -split ':\s*')[-1].Trim()
            $qtyLabel = "Total Qty: "
            $lineHeight = $billSumLabelFont.GetHeight($e.Graphics) + 2
            $labelSize = $e.Graphics.MeasureString($qtyLabel, $billSumLabelFont, [int]1000, $formatLeft)
            $e.Graphics.DrawString($qtyLabel, $billSumLabelFont, $brush, [float]$margin, [float]$y, $formatLeft)
            $valX = $margin + $labelSize.Width
            $e.Graphics.DrawString($qtyVal, $billSumValFont, $brush, [float]$valX, [float]$y, $formatLeft)
            $y += $lineHeight
            
            # Line 2: Sub Total (on next line, full label left-aligned, amount right-aligned)
            $subLabel = "Sub Total:"
            $rectLeft = New-Object System.Drawing.RectangleF([float]$margin, [float]$y, [float]$summaryLabelWidth, [float]$lineHeight)
            $e.Graphics.DrawString($subLabel, $billSumLabelFont, $brush, $rectLeft, $formatLeft)
            
            $rectRight = New-Object System.Drawing.RectangleF([float]($margin + $summaryLabelWidth), [float]$y, [float]$summaryAmountWidth, [float]$lineHeight)
            $e.Graphics.DrawString($amt, $billSumValFont, $brush, $rectRight, $billNumFmt)
            $y += $lineHeight
            continue
        }

        # 9.55 Standalone Tot / Total Qty
        if ($trimmed -match '^(Tot(?:al)?\s*Qty)\s*:\s*(.+)$') {
            $seenItemTable = $false
            $qtyVal = $matches[2].Trim()
            $qtyLabel = "Total Qty: "
            $qLabFont = if ($isKOT) { $fontKOTMetaLabel } else { $billSumLabelFont }
            $qValFont = if ($isKOT) { $fontKOTMetaValue } else { $billSumValFont }
            $lineHeight = $qLabFont.GetHeight($e.Graphics) + 2
            $labelSize = $e.Graphics.MeasureString($qtyLabel, $qLabFont, [int]1000, $formatLeft)
            $e.Graphics.DrawString($qtyLabel, $qLabFont, $brush, [float]$margin, [float]$y, $formatLeft)
            $valX = $margin + $labelSize.Width
            $e.Graphics.DrawString($qtyVal, $qValFont, $brush, [float]$valX, [float]$y, $formatLeft)
            $y += $lineHeight
            continue
        }

        # 9.58 Subtotal After Disc. / Sub Total After Discount line
        if ($trimmed -match '^(?:Subtotal\s*After\s*Disc\.?|Sub\s*Total\s*After\s*Disc\.?|Subtotal\s*After\s*Discount|Sub\s*Total\s*After\s*Discount|Net\s*Sub\s*Total|Net\s*Subtotal)\s*:?\s*(?:Rs\.?|Rs.)?\s*(.+)$') {
            $seenItemTable = $false
            $amt = $matches[1].Trim()
            if ($amt -notmatch '^Rs\.') {
                $amt = "Rs. " + ($amt -replace '^(?:Rs\.?|Rs.)\s*', '')
            }
            $label = "Subtotal After Disc.:"
            $lineHeight = $billSumValFont.GetHeight($e.Graphics) + 2
            
            $rectLeft = New-Object System.Drawing.RectangleF([float]$margin, [float]$y, [float]$summaryLabelWidth, [float]$lineHeight)
            $e.Graphics.DrawString($label, $billSumValFont, $brush, $rectLeft, $formatLeft)
            
            $rectRight = New-Object System.Drawing.RectangleF([float]($margin + $summaryLabelWidth), [float]$y, [float]$summaryAmountWidth, [float]$lineHeight)
            $e.Graphics.DrawString($amt, $billSumValFont, $brush, $rectRight, $billNumFmt)
            
            $y += $lineHeight
            continue
        }

        # 9.6 Sub Total line (full label "Sub Total:", regular amount right-aligned "Rs. ...")
        if ($trimmed -match '^(Sub\s*Total|Subtotal|S\.?\s*Total|S\-Total)(?!\s+(?:After|Post))\s*:?\s*(?:Rs\.?|Rs.)?\s*(.+)$') {
            $seenItemTable = $false
            $amt = $matches[2].Trim()
            if ($amt -notmatch '^Rs\.') {
                $amt = "Rs. " + ($amt -replace '^(?:Rs\.?|Rs.)\s*', '')
            }
            if ($amt -match '(\d+(?:\.\d+)?)') {
                try { $lastSubtotal = [double]$matches[1] } catch {}
            }
            
            $label = "Sub Total:"
            $lineHeight = $billSumLabelFont.GetHeight($e.Graphics) + 2
            
            $rectLeft = New-Object System.Drawing.RectangleF([float]$margin, [float]$y, [float]$summaryLabelWidth, [float]$lineHeight)
            $e.Graphics.DrawString($label, $billSumLabelFont, $brush, $rectLeft, $formatLeft)
            
            $rectRight = New-Object System.Drawing.RectangleF([float]($margin + $summaryLabelWidth), [float]$y, [float]$summaryAmountWidth, [float]$lineHeight)
            $e.Graphics.DrawString($amt, $billSumValFont, $brush, $rectRight, $billNumFmt)
            
            $y += $lineHeight
            continue
        }

        # 10.4 Dedicated Loyalty Discount line handling
        if ($trimmed -match '(?i)^(?:Loyalty\s*Discount|Loyalty\s*Disc\.?|Loyalty\s*Points\s*Discount|Discount\s*\(Loyalty\)|Loyalty\s*Redemption|Loyalty\s*Redeem|Loyalty)') {
            $seenItemTable = $false
            
            # Extract percentage (e.g. from "(10%)", "10%", "Loyalty Discount 10%")
            $pct = 0.0
            $hasPct = $false
            if ($trimmed -match '(\d+(?:\.\d+)?)\s*%') {
                try {
                    $pct = [double]$matches[1]
                    $hasPct = $true
                } catch {}
            }
            
            # Extract rupee amount if present
            $amtVal = 0.0
            $hasAmt = $false
            if ($trimmed -match '(?i)Rs\.?\s*([\d,]+\.?\d*)') {
                $rawAmt = $matches[1] -replace ',', ''
                try {
                    $amtVal = [double]$rawAmt
                    $hasAmt = $true
                } catch {}
            } elseif ($trimmed -match '(?:\s+|^)([\d,]+\.\d{2})(?!\s*%)') {
                $rawAmt = $matches[1] -replace ',', ''
                try {
                    $amtVal = [double]$rawAmt
                    $hasAmt = $true
                } catch {}
            }
            
            # If percentage is given but amount is missing, calculate amount
            if (-not $hasAmt -and $hasPct -and $lastSubtotal -gt 0) {
                $amtVal = [Math]::Round(($lastSubtotal * $pct / 100.0), 2)
                $hasAmt = $true
            }
            
            # If amount is given but percentage is missing, calculate percentage
            if (-not $hasPct -and $hasAmt -and $lastSubtotal -gt 0 -and $amtVal -gt 0) {
                $pct = [Math]::Round(($amtVal / $lastSubtotal) * 100.0, 1)
                $hasPct = $true
            }
            
            # Skip 0% discount completely
            if (($hasPct -and $pct -le 0) -or ($hasAmt -and $amtVal -le 0) -or (-not $hasPct -and -not $hasAmt)) {
                continue
            }
            
            # Format label: Loyalty Discount (X%): or Loyalty Discount:
            if ($hasPct -and $pct -gt 0) {
                $pctStr = if ($pct % 1 -eq 0) { [int]$pct } else { $pct }
                $label = 'Loyalty Discount (' + $pctStr + '%):'
            } else {
                $label = 'Loyalty Discount:'
            }
            
            $amt = "Rs. " + ("{0:N2}" -f $amtVal)
            $lineHeight = $billSumValFont.GetHeight($e.Graphics) + 2
            
            $rectLeft = New-Object System.Drawing.RectangleF([float]$margin, [float]$y, [float]$summaryLabelWidth, [float]$lineHeight)
            $e.Graphics.DrawString($label, $billSumValFont, $brush, $rectLeft, $formatLeft)
            
            $rectRight = New-Object System.Drawing.RectangleF([float]($margin + $summaryLabelWidth), [float]$y, [float]$summaryAmountWidth, [float]$lineHeight)
            $e.Graphics.DrawString($amt, $billSumValFont, $brush, $rectRight, $billNumFmt)
            
            $y += $lineHeight
            continue
        }

        # 10.5 Dedicated General Discount line handling (matching Dine-In Discount, Table Discount, Disc, etc.)
        if ($trimmed -match '(?i)^(?:Dine[\s\-]*In\s+Discount|Table\s+Discount|Order\s+Discount|Flat\s+Discount|Item\s+Discount|Special\s+Discount|Bill\s+Discount|Cust(?:omer)?\s+Discount|General\s+Discount|Discount|Disc\.?)\b' -and -not ($trimmed -match '(?i)After\s*Disc')) {
            $seenItemTable = $false
            
            # Extract percentage (e.g. from "(10%)", "10%", "Discount 10%")
            $pct = 0.0
            $hasPct = $false
            if ($trimmed -match '(\d+(?:\.\d+)?)\s*%') {
                try {
                    $pct = [double]$matches[1]
                    $hasPct = $true
                } catch {}
            }
            
            # Extract rupee amount if present (not followed by %)
            $amtVal = 0.0
            $hasAmt = $false
            if ($trimmed -match '(?i)(?:Rs\.?|Rs.)\s*([\d,]+\.?\d*)') {
                $rawAmt = $matches[1] -replace ',', ''
                try {
                    $amtVal = [double]$rawAmt
                    $hasAmt = $true
                } catch {}
            } elseif ($trimmed -match '(?:\s+|^)[-]?([\d,]+\.\d{2})(?!\s*%)') {
                $rawAmt = $matches[1] -replace ',', ''
                try {
                    $amtVal = [double]$rawAmt
                    $hasAmt = $true
                } catch {}
            }
            
            # If percentage is given but amount is missing (or captured as percentage), calculate amount
            if (-not $hasAmt -and $hasPct -and $lastSubtotal -gt 0) {
                $amtVal = [Math]::Round(($lastSubtotal * $pct / 100.0), 2)
                $hasAmt = $true
            }
            
            # If amount is given but percentage is missing, calculate percentage
            if (-not $hasPct -and $hasAmt -and $lastSubtotal -gt 0 -and $amtVal -gt 0) {
                $pct = [Math]::Round(($amtVal / $lastSubtotal) * 100.0, 1)
                $hasPct = $true
            }
            
            # Skip 0% discount completely
            if (($hasPct -and $pct -le 0) -or ($hasAmt -and $amtVal -le 0) -or (-not $hasPct -and -not $hasAmt)) {
                continue
            }
            
            # Format label: Discount (X%):
            if ($hasPct -and $pct -gt 0) {
                $pctStr = if ($pct % 1 -eq 0) { [int]$pct } else { $pct }
                $label = 'Discount (' + $pctStr + '%):'
            } else {
                $label = 'Discount:'
            }
            
            $amt = "Rs. " + ("{0:N2}" -f $amtVal)
            $lineHeight = $billSumValFont.GetHeight($e.Graphics) + 2
            
            $rectLeft = New-Object System.Drawing.RectangleF([float]$margin, [float]$y, [float]$summaryLabelWidth, [float]$lineHeight)
            $e.Graphics.DrawString($label, $billSumValFont, $brush, $rectLeft, $formatLeft)
            
            $rectRight = New-Object System.Drawing.RectangleF([float]($margin + $summaryLabelWidth), [float]$y, [float]$summaryAmountWidth, [float]$lineHeight)
            $e.Graphics.DrawString($amt, $billSumValFont, $brush, $rectRight, $billNumFmt)
            
            $y += $lineHeight
            continue
        }

        # 10.6 Dedicated Service Charge line handling
        if ($trimmed -match '(?i)^Service\s*Charge') {
            $seenItemTable = $false
            
            # Extract percentage (e.g. from "(5%)", "5%", "Service Charge 5%")
            $pct = 0.0
            $hasPct = $false
            if ($trimmed -match '(\d+(?:\.\d+)?)\s*%') {
                try {
                    $pct = [double]$matches[1]
                    $hasPct = $true
                } catch {}
            }
            
            # Extract rupee amount if present
            $amtVal = 0.0
            $hasAmt = $false
            if ($trimmed -match '(?i)Rs\.?\s*([\d,]+\.?\d*)') {
                $rawAmt = $matches[1] -replace ',', ''
                try {
                    $amtVal = [double]$rawAmt
                    $hasAmt = $true
                } catch {}
            } elseif ($trimmed -match '(?:\s+|^)([\d,]+\.\d{2})(?!\s*%)') {
                $rawAmt = $matches[1] -replace ',', ''
                try {
                    $amtVal = [double]$rawAmt
                    $hasAmt = $true
                } catch {}
            }
            
            # If percentage is given but amount is missing, calculate amount using lastSubtotal
            if (-not $hasAmt -and $hasPct -and $lastSubtotal -gt 0) {
                $amtVal = [Math]::Round(($lastSubtotal * $pct / 100.0), 2)
                $hasAmt = $true
            }
            
            # If disabled, zero amount, 0%, or explicitly disabled: do NOT display it!
            if (($hasPct -and $pct -le 0) -or ($hasAmt -and $amtVal -le 0) -or (-not $hasPct -and -not $hasAmt) -or ($trimmed -match '(?i)\b(disabled|none|off|no)\b')) {
                continue
            }
            
            # Format label: Service Charge (X%): or Service Charge:
            if ($hasPct -and $pct -gt 0) {
                $pctStr = if ($pct % 1 -eq 0) { [int]$pct } else { $pct }
                $label = 'Service Charge (' + $pctStr + '%):'
            } else {
                if ($trimmed -match '(?i)^(Service\s*Charge(?:\s*\([^)]+\))?)\s*:') {
                    $label = $matches[1].Trim() + ':'
                } else {
                    $label = 'Service Charge:'
                }
            }
            
            $amt = "Rs. " + ("{0:N2}" -f $amtVal)
            $lineHeight = $billSumValFont.GetHeight($e.Graphics) + 2
            
            $rectLeft = New-Object System.Drawing.RectangleF([float]$margin, [float]$y, [float]$summaryLabelWidth, [float]$lineHeight)
            $e.Graphics.DrawString($label, $billSumValFont, $brush, $rectLeft, $formatLeft)
            
            $rectRight = New-Object System.Drawing.RectangleF([float]($margin + $summaryLabelWidth), [float]$y, [float]$summaryAmountWidth, [float]$lineHeight)
            $e.Graphics.DrawString($amt, $billSumValFont, $brush, $rectRight, $billNumFmt)
            
            $y += $lineHeight
            continue
        }

        # 11. Billing Summary lines: CGST, SGST, IGST, Round Off
        if ($trimmed -match '^(CGST[\d.%\s]*|SGST[\d.%\s]*|IGST[\d.%\s]*|GST[\d.%\s]*|VAT[\d.%\s]*|Round\s*Off[\d.%\s]*|Rounding|Delivery\s*Charge[\d.%\s]*|Packaging\s*Charge[\d.%\s]*|Container\s*Charge[\d.%\s]*|Tips?)\s*:?\s+(.+)$') {
            $seenItemTable = $false
            $label = $matches[1].Trim()
            $amt = $matches[2].Trim()
            if ($amt -notmatch '^Rs\.') {
                $amt = "Rs. " + ($amt -replace '^Rs\.?\s*', '')
            }

            # Ensure label has a colon at end
            if ($label -notmatch ':$') {
                $label = $label + ":"
            }

            # Skip 0% GST lines (CGST 0%, SGST 0%, etc.)
            if ($label -match '(?i)^(CGST|SGST|IGST|GST)') {
                $isZeroPercent = ($label -match '(?i)\b0+(\.0+)?\s*%')
                $isZeroAmount = ($amt -match '^([A-Za-z.\s]*\s*)?0+(\.0+)?$')
                if ($isZeroPercent -or ($label -notmatch '\d' -and $isZeroAmount)) {
                    continue
                }
            }
            
            $lineHeight = $billSumValFont.GetHeight($e.Graphics) + 2
            
            $rectLeft = New-Object System.Drawing.RectangleF([float]$margin, [float]$y, [float]$summaryLabelWidth, [float]$lineHeight)
            $e.Graphics.DrawString($label, $billSumValFont, $brush, $rectLeft, $formatLeft)
            
            $rectRight = New-Object System.Drawing.RectangleF([float]($margin + $summaryLabelWidth), [float]$y, [float]$summaryAmountWidth, [float]$lineHeight)
            $e.Graphics.DrawString($amt, $billSumValFont, $brush, $rectRight, $billNumFmt)
            
            $y += $lineHeight
            continue
        }

        # 9.1 Item wrap line (e.g. "Burger")
        if ($seenItemTable -and -not ($trimmed -match ':') -and -not ($trimmed -match '^[-=_*\u2500-\u257F\u2014\u2013]{3,}$') -and -not ($trimmed -match '(?i)^(Tot|Total|Sub|Discount|CGST|SGST|IGST|GST|Round|Grand|Final|Tax|Service|Delivery|Packaging|Container|Tip|Thank)')) {
            $lineHeight = $billItemFont.GetHeight($e.Graphics) + 2
            $itemMeasured = $e.Graphics.MeasureString($trimmed, $billItemFont, [int]$colItemWidth, $formatLeft)
            $rowHeight = [Math]::Max($lineHeight, $itemMeasured.Height)
            $rectItem = New-Object System.Drawing.RectangleF([float]($margin + $colNoWidth), [float]$y, [float]$colItemWidth, [float]$rowHeight)
            $e.Graphics.DrawString($trimmed, $billItemFont, $brush, $rectItem, $formatLeft)
            $y += $rowHeight
            continue
        }

        # 12. KOT Items, Combo Items and Item Notes
        $isIndentedLine = ($lines[$i] -match '^\s{2,}') -or ($lines[$i] -match '^\t')

        # 12.1 KOT Item Notes / Choices / Modifiers / Addons (in BOLD, indented under item)
        $isNoteLine = $isKOT -and (
            ($trimmed -match '^[-*\u2022\u2022]\s+' -and -not ($trimmed -match '^[-*\u2022\u2022]?\s*\d+\s*[xX]\s+')) -or
            ($trimmed -match '(?i)^[-*\u2022\u2022]?\s*(?:choice|option|note|modifier|addon|customization|extra|instruction)\s*:\s*') -or
            ($isIndentedLine -and ($trimmed -match '^[-*\u2022\u2022]\s*' -or $trimmed -match '(?i)^(?:choice|option|note|modifier|addon|customization|extra|instruction)\s*:') -and -not ($trimmed -match '^\d+\s*[xX]\s+'))
        )

        if ($isNoteLine) {
            $noteText = $trimmed
            if ($noteText -match '^[\u2022*\u2022]\s*(.+)$') {
                $noteText = "- " + $matches[1].Trim()
            } elseif ($noteText -match '(?i)^note\s*:\s*(.+)$') {
                $noteText = "- " + $matches[1].Trim()
            } elseif ($noteText -notmatch '^-\s+' -and -not ($noteText -match '(?i)^(?:choice|option|modifier|addon|customization|extra|instruction)\s*:')) {
                $noteText = "- " + $noteText
            }

            $indentX = 16
            $availW = $contentWidth - $indentX
            $noteMeasured = $e.Graphics.MeasureString($noteText, $fontKOTNote, [int]$availW, $formatLeft)
            $rowHeight = [Math]::Max($fontKOTNote.GetHeight($e.Graphics) + 2, $noteMeasured.Height)
            $rect = New-Object System.Drawing.RectangleF([float]($margin + $indentX), [float]$y, [float]$availW, [float]$rowHeight)
            $e.Graphics.DrawString($noteText, $fontKOTNote, $brush, $rect, $formatLeft)
            $y += $rowHeight
            continue
        }

        # 12.2 KOT Combo Sub-Items (Indented items underneath a combo name)
        $isComboSub = $isKOT -and (
            $isIndentedLine -or
            ($lines[$i] -match '^\s{2,}\d+\s*[xX]\s+') -or
            ($lines[$i] -match '^\t\d+\s*[xX]\s+')
        ) -and ($trimmed -match '^\d+\s*[xX]\s+' -or $trimmed -match '^[-*\u2022\u2022]?\s*\d+\s*[xX]\s+')

        if ($isComboSub) {
            $subText = $trimmed -replace '^[-*\u2022\u2022]\s*', ''
            $indentX = 16
            $lineHeight = $fontKOTItem.GetHeight($e.Graphics) + 5
            if ($subText -match '^(\d+\s*[xX])\s+(.+)$') {
                $qtyText = $matches[1].Trim()
                $nameText = $matches[2].Trim()
                $qtyGap = 10
                $qtyMeasuredW = [Math]::Ceiling($e.Graphics.MeasureString($qtyText, $fontKOTItem, [int]120, $formatLeft).Width)
                $nameX = $margin + $indentX + $qtyMeasuredW + $qtyGap
                $nameAvailW = [Math]::Max(40, $contentWidth - ($indentX + $qtyMeasuredW + $qtyGap))
                $nameMeasured = $e.Graphics.MeasureString($nameText, $fontKOTItem, [int]$nameAvailW, $formatLeft)
                $rowHeight = [Math]::Max($lineHeight, $nameMeasured.Height + 5)
                $e.Graphics.DrawString($qtyText, $fontKOTItem, $brush, [float]($margin + $indentX), [float]$y, $formatLeft)
                $nameRect = New-Object System.Drawing.RectangleF([float]$nameX, [float]$y, [float]$nameAvailW, [float]$rowHeight)
                $e.Graphics.DrawString($nameText, $fontKOTItem, $brush, $nameRect, $formatLeft)
                $y += $rowHeight
            } else {
                $availW = $contentWidth - $indentX
                $subMeasured = $e.Graphics.MeasureString($subText, $fontKOTItem, [int]$availW, $formatLeft)
                $rowHeight = [Math]::Max($lineHeight, $subMeasured.Height + 5)
                $rect = New-Object System.Drawing.RectangleF([float]($margin + $indentX), [float]$y, [float]$availW, [float]$rowHeight)
                $e.Graphics.DrawString($subText, $fontKOTItem, $brush, $rect, $formatLeft)
                $y += $rowHeight
            }
            continue
        }

        # 12.3 Main KOT Items (e.g. "1x Combo123", "2x Butter Paneer Masala", "1x Bhel")
        if ($isKOT -and $trimmed -match '^(\d+\s*[xX])\s+(.+)$') {
            $qtyText = $matches[1].Trim()
            $nameText = $matches[2].Trim()
            $qtyGap = 12
            $lineHeight = $fontKOTItem.GetHeight($e.Graphics) + 5
            $qtyMeasuredW = [Math]::Ceiling($e.Graphics.MeasureString($qtyText, $fontKOTItem, [int]120, $formatLeft).Width)
            $nameX = $margin + $qtyMeasuredW + $qtyGap
            $nameAvailW = [Math]::Max(50, $contentWidth - ($qtyMeasuredW + $qtyGap))
            $nameMeasured = $e.Graphics.MeasureString($nameText, $fontKOTItem, [int]$nameAvailW, $formatLeft)
            $rowHeight = [Math]::Max($lineHeight, $nameMeasured.Height + 5)
            $e.Graphics.DrawString($qtyText, $fontKOTItem, $brush, [float]$margin, [float]$y, $formatLeft)
            $nameRect = New-Object System.Drawing.RectangleF([float]$nameX, [float]$y, [float]$nameAvailW, [float]$rowHeight)
            $e.Graphics.DrawString($nameText, $fontKOTItem, $brush, $nameRect, $formatLeft)
            $y += $rowHeight
            continue
        }

        # 13. Key-Value Metadata lines: "Date: ...", "Bill: ...", "Zone: ...", "Cashier: ...", "Name: ...", "Total Qty: ...", "Table: ..."
        if ($trimmed -match '^([A-Za-z0-9\/\s\-]+:)(.*)$') {
            $label = $matches[1].Trim() + " "
            $val   = $matches[2].Trim()

            if ($label -match '(?i)^(?:Table|Zone|Zone\/Table):') {
                if ($hasPrintedTable) {
                    continue
                }
                $cleanTbl = if ($fullTableDisplay) { $fullTableDisplay } else { Clean-TableString $val $scanZone $scanTable }
                if ($cleanTbl) {
                    if ($cleanTbl -match '(?i)^(?:Take\s*Away|Takeaway|Delivery|Parcel|Pickup)$') {
                        if ($isKOT) {
                            if (-not $seenOrderTypeHeader) {
                                $otFont = if ($cleanTbl -match '(?i)^parcel$') { $fontKOTToken } else { $fontKOTHeader }
                                $otMeasured = $e.Graphics.MeasureString($cleanTbl, $otFont, [int]$contentWidth, $formatCenter)
                                $lineHeight = [Math]::Max($otFont.GetHeight($e.Graphics) + 2, $otMeasured.Height)
                                $rect = New-Object System.Drawing.RectangleF([float]$margin, [float]$y, [float]$contentWidth, [float]$lineHeight)
                                $e.Graphics.DrawString($cleanTbl, $otFont, $brush, $rect, $formatCenter)
                                $y += $lineHeight + 2
                                $seenOrderTypeHeader = $true
                            }
                        } else {
                            $label = "Order Type: "
                            $val = $cleanTbl
                            $lineHeight = $fontLabelSmall.GetHeight($e.Graphics) + 2
                            $labelSize = $e.Graphics.MeasureString($label, $fontLabelSmall, [int]1000, $formatLeft)
                            $e.Graphics.DrawString($label, $fontLabelSmall, $brush, [float]$margin, [float]$y, $formatLeft)
                            $valX = $margin + $labelSize.Width
                            $availValWidth = [Math]::Max(50, [int]($contentWidth - $labelSize.Width))
                            $vMeasure = $e.Graphics.MeasureString($val, $fontValueSmall, [int]$availValWidth, $formatLeft)
                            $rowHeight = [Math]::Max($lineHeight, $vMeasure.Height)
                            $valRect = New-Object System.Drawing.RectangleF([float]$valX, [float]$y, [float]$availValWidth, [float]$rowHeight)
                            $e.Graphics.DrawString($val, $fontValueSmall, $brush, $valRect, $formatLeft)
                            $y += $rowHeight
                        }
                        $hasPrintedTable = $true
                        continue
                    }
                    $label = "Table: "
                    $val = $cleanTbl
                    $hasPrintedTable = $true
                }
            }

            # Skip 0% GST lines
            if ($label -match '(?i)^(CGST|SGST|IGST|GST)') {
                $isZeroPercent = ($label -match '(?i)\b0+(\.0+)?\s*%') -or ($val -match '(?i)\b0+(\.0+)?\s*%')
                $isZeroAmount = ($val -match '^([A-Za-z.\s]*\s*)?0+(\.0+)?$')
                if ($isZeroPercent -or ($label -notmatch '\d' -and $isZeroAmount)) {
                    continue
                }
            }
            
            $kvLabelFont = if ($isKOT) { $fontKOTMetaLabel } else { $fontLabelSmall }
            $kvValueFont = if ($isKOT -and $label -match '(?i)^Table:\s*$') { $fontKOTMetaLabel } elseif ($isKOT) { $fontKOTMetaValue } else { $fontValueSmall }
            $lineHeight = $kvLabelFont.GetHeight($e.Graphics) + 2
            $labelSize = $e.Graphics.MeasureString($label, $kvLabelFont, [int]1000, $formatLeft)
            
            # Draw Bold Label
            $e.Graphics.DrawString($label, $kvLabelFont, $brush, [float]$margin, [float]$y, $formatLeft)
            
            # Draw Regular Value with proper alignment and wrapping
            $valX = $margin + $labelSize.Width
            $availValWidth = [Math]::Max(50, [int]($contentWidth - $labelSize.Width))
            $vMeasure = $e.Graphics.MeasureString($val, $kvValueFont, [int]$availValWidth, $formatLeft)
            $rowHeight = [Math]::Max($lineHeight, $vMeasure.Height)
            $valRect = New-Object System.Drawing.RectangleF([float]$valX, [float]$y, [float]$availValWidth, [float]$rowHeight)
            $e.Graphics.DrawString($val, $kvValueFont, $brush, $valRect, $formatLeft)
            
            $y += $rowHeight
            continue
        }

        # 14. Default line
        $defFont = if ($isKOT) { $fontKOTItem } else { $fontValue }
        $defMeasured = $e.Graphics.MeasureString($trimmed, $defFont, [int]$contentWidth, $formatLeft)
        $lineHeight = [Math]::Max($defFont.GetHeight($e.Graphics) + 2, $defMeasured.Height)
        $rect = New-Object System.Drawing.RectangleF([float]$margin, [float]$y, [float]$contentWidth, [float]$lineHeight)
        $fmt = if ($trimmed -match '^(KITCHEN\s*ORDER|KOT\s*#|Token\s*#)' -or $trimmed -match '^[-=\s*]*Token') { $formatCenter } else { $formatLeft }
        $e.Graphics.DrawString($trimmed, $defFont, $brush, $rect, $fmt)
        $y += $lineHeight
    }
    if ($lines.Count -gt 0 -and -not $prevNonContent -and $y -gt $prevY) {
        $printState.Drawn++
    }
    if ($printState.Drawn -eq 0) {
        # Never eject a blank page from GDI+ if nothing printable was drawn
        $e.Cancel = $true
    }
    $e.HasMorePages = $false
    } catch {
        $printState.Error = $_.Exception.Message
        $e.Cancel = $true
        $e.HasMorePages = $false
    }
})

    try {
        $printDoc.Print()
        if ($printState.Error) {
            throw "PrintPage render error: $($printState.Error)"
        }
        if ($printState.Drawn -eq 0) {
            throw "Aborted blank print (0 printable lines rendered)"
        }
        if (-not $SilentDaemon) { Write-Host "Print successful" }
    } catch {
        if (-not $Retried -and $_.Exception.Message -notmatch 'Skipped blank print') {
            # Cached printer may have been renamed/reconnected; refresh cache and retry once
            Refresh-PrinterCache -Force
            return (Invoke-ReceiptPrint -FilePath $FilePath -PrinterName $PrinterName -FontFamily $FontFamily -FontSize $FontSize -RestaurantName $RestaurantName -InstagramHandle $InstagramHandle -CustomerAddress $CustomerAddress -BillSlogan $BillSlogan -LogoPath $LogoPath -PaperSize $PaperSize -AutoCut:$AutoCut -IsKOT:$IsKOT -SilentDaemon:$SilentDaemon -Retried)
        }
        if ($SilentDaemon) {
            throw "Print error: $_"
        }
        Write-Error "Print error: $_"
        exit 1
    } finally {
        $printDoc.Dispose()
    }

    # Auto paper-cut strictly when -AutoCut is explicitly requested AND printable content was rendered
    $shouldCut = $AutoCut -and $resolvedPrinter -and ($printState.Drawn -gt 0) -and (-not $printState.Error)
    if ($shouldCut) {
        try {
            Ensure-RawPrinterHelper
            # GS V 0 (0x1D, 0x56, 0x00) - Cut at current position with ZERO extra paper feed
            [byte[]]$cutBytes = @(0x1D, 0x56, 0x00)
            [void][RawPrinterHelper]::SendBytesToPrinter($resolvedPrinter, $cutBytes)
        } catch {
            if (-not $SilentDaemon) { Write-Warning "Paper cut warning: $_" }
        }
    }

    if (-not $SilentDaemon) { Write-Host "Success" }
    return $true
}

if ($Daemon) {
    try {
        [Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
        [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
    } catch {}

    # Pre-warm caches & RawPrinterHelper ONCE at daemon startup (0ms on every subsequent KOT & Bill!)
    Refresh-PrinterCache -Force
    [void](Get-CachedFontSet -FamilyName "Poppins")
    Ensure-RawPrinterHelper

    [Console]::Out.WriteLine('{"ready":true}')
    [Console]::Out.Flush()

    while ($true) {
        $inLine = [Console]::In.ReadLine()
        if ($null -eq $inLine) { break }
        $inLine = $inLine.Trim([char]0xFEFF, ' ', "`t", "`r", "`n")
        if (-not $inLine) { continue }
        $reqId = 0
        try {
            $req = $inLine | ConvertFrom-Json
            if ($req.ping) {
                [Console]::Out.WriteLine('{"pong":true}')
                [Console]::Out.Flush()
                continue
            }
            if ($req.shutdown) { break }
            if ($null -ne $req.id) { $reqId = [int]$req.id }
            $fFam = if ($req.fontFamily) { [string]$req.fontFamily } else { "Poppins" }
            $fSz  = if ($req.fontSize)   { [float]$req.fontSize }   else { 10.5 }
            $ok = Invoke-ReceiptPrint `
                -FilePath ([string]$req.filePath) `
                -PrinterName ([string]$req.printerName) `
                -FontFamily $fFam `
                -FontSize $fSz `
                -RestaurantName ([string]$req.restaurantName) `
                -InstagramHandle ([string]$req.instagramHandle) `
                -CustomerAddress ([string]$req.customerAddress) `
                -BillSlogan ([string]$req.billSlogan) `
                -LogoPath ([string]$req.logoPath) `
                -PaperSize ([string]$req.paperSize) `
                -AutoCut ([bool]$req.autoCut) `
                -IsKOT ([bool]$req.isKOT) `
                -SilentDaemon
            $resp = @{ id = $reqId; ok = [bool]$ok } | ConvertTo-Json -Compress
            [Console]::Out.WriteLine($resp)
            [Console]::Out.Flush()
        } catch {
            $errMsg = if ($_.Exception) { [string]$_.Exception.Message } else { [string]$_ }
            $resp = @{ id = $reqId; ok = $false; error = $errMsg } | ConvertTo-Json -Compress
            [Console]::Out.WriteLine($resp)
            [Console]::Out.Flush()
        }
    }
    exit 0
}

[void](Invoke-ReceiptPrint `
    -FilePath $FilePath `
    -PrinterName $PrinterName `
    -FontFamily $FontFamily `
    -FontSize $FontSize `
    -RestaurantName $RestaurantName `
    -InstagramHandle $InstagramHandle `
    -CustomerAddress $CustomerAddress `
    -BillSlogan $BillSlogan `
    -LogoPath $LogoPath `
    -PaperSize $PaperSize `
    -AutoCut:([bool]$AutoCut) `
    -IsKOT:([bool]$IsKOT))


