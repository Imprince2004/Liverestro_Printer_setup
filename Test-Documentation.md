# LiveRestro Printer Setup — Automated Testing & Regression Protection

## Overview

`Printer-Auto-Test.ps1` is a centralized PowerShell QA and regression-protection script for the LiveRestro Printer Setup project. It verifies dependencies, enforces SHA256 file integrity against an approved baseline, builds `PrinterBridgeSetup.exe` in an isolated directory, runs Node.js & PowerShell regression tests, and checks printer availability without modifying any production files or sending unsolicited print jobs.

## Quick Start

Run the full automated suite with a single command:

```powershell
.\Printer-Auto-Test.ps1
```

## Supported Modes

| Command | Description |
| :--- | :--- |
| `.\Printer-Auto-Test.ps1` | Runs the full suite (`-Full` is default). |
| `.\Printer-Auto-Test.ps1 -Full` | Runs environment checks, baseline integrity, config validation, isolated build, EXE startup test, regression tests, and hardware checks. |
| `.\Printer-Auto-Test.ps1 -Regression` | Runs integrity, config, syntax, and Node.js regression tests without rebuilding the EXE. |
| `.\Printer-Auto-Test.ps1 -Build` | Runs an isolated build in `Testing\BuildOutput\` and tests EXE startup. |
| `.\Printer-Auto-Test.ps1 -InitializeBaseline` | Creates or updates `Testing\Baseline\baseline-hashes.json`. Prompts for explicit `YES` confirmation if a baseline already exists. |

## Directory Structure

All test artifacts, baselines, and isolated builds are kept inside `Testing\` so production files remain untouched:

- `Testing\Baseline\baseline-hashes.json` — Approved SHA256 file hashes.
- `Testing\Baseline\history.json` — Historical test run results.
- `Testing\BuildOutput\` — Isolated build output directory.
- `Testing\Printer-Test-Report.html` — Visual HTML test report.
- `Testing\Printer-Test-Log.txt` — Detailed timestamped execution log.

## Safety & Old-Version Protection

- **Never overwrites** `PrinterBridgeSetup.exe` or any source/config files.
- **Never sends** physical test print jobs to connected printers (`SKIPPED - SAFETY PROTECTION`).
- **Marks build `NOT APPROVED`** if any critical test fails.
