# Run this script as Administrator to register Print Worker with Windows Task Scheduler

$taskName = "RestaurantPrintWorker"
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$vbsPath = Join-Path $scriptDir "start-worker-silent.vbs"

# Remove existing task if already present
Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue

$action = New-ScheduledTaskAction -Execute "wscript.exe" -Argument "`"$vbsPath`"" -WorkingDirectory $scriptDir
$triggerAtLogon = New-ScheduledTaskTrigger -AtLogOn
$triggerAtStartup = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit (New-TimeSpan -Days 365)

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger @($triggerAtLogon, $triggerAtStartup) -Settings $settings -Description "Auto-start Restaurant Print Worker on Windows boot/logon"

Write-Host "✅ Successfully registered '$taskName' in Windows Task Scheduler!" -ForegroundColor Green
Write-Host "The print worker will now automatically start in the background whenever the computer starts or restarts." -ForegroundColor Cyan
