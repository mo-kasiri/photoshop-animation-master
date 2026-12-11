# Installs Animation Master for the current Windows user.
#   .\install.ps1                  copy the panel
#   .\install.ps1 -Shortcuts       also add the keyboard-shortcut scripts (needs an administrator window)
#   .\install.ps1 -AllowUnsigned   let Photoshop load unsigned panels (needed once per PC)
#   .\install.ps1 -Uninstall       remove the panel
param([switch]$Shortcuts, [switch]$AllowUnsigned, [switch]$Uninstall)
$ErrorActionPreference = "Stop"

$target = Join-Path $env:APPDATA "Adobe\CEP\extensions\com.animationmaster.panel"
if (Test-Path $target) { Remove-Item $target -Recurse -Force }
if ($Uninstall) { Write-Host "Animation Master removed. Restart Photoshop."; return }

New-Item -ItemType Directory -Force $target | Out-Null
Copy-Item (Join-Path $PSScriptRoot "panel\*") $target -Recurse
Write-Host "Panel installed to $target"

# CSXS.9 is Photoshop 2020, CSXS.10 is Photoshop 2021.
foreach ($version in 9, 10) {
    $key = "HKCU:\Software\Adobe\CSXS.$version"
    $value = (Get-ItemProperty $key -ErrorAction SilentlyContinue).PlayerDebugMode
    if ($value -eq "1") { continue }
    if ($AllowUnsigned) {
        if (-not (Test-Path $key)) { New-Item $key -Force | Out-Null }
        Set-ItemProperty $key PlayerDebugMode "1"
        Write-Host "Unsigned panels allowed (CSXS.$version)."
    } else {
        Write-Warning "Photoshop will not load this unsigned panel yet (CSXS.$version). Run again with -AllowUnsigned. That lets Adobe apps load any unsigned panel you install."
    }
}

if ($Shortcuts) {
    $found = Get-ChildItem "$env:ProgramFiles\Adobe" -Directory -Filter "Adobe Photoshop 20*"
    foreach ($app in $found) {
        Copy-Item (Join-Path $PSScriptRoot "shortcuts\*.jsx") (Join-Path $app.FullName "Presets\Scripts") -Force
        Write-Host "Shortcut scripts added to $($app.Name)."
    }
}
Write-Host "Restart Photoshop, then open Window > Extensions > Animation Master."
