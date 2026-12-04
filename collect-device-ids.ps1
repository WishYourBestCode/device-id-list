#requires -Version 5.1
<#
.SYNOPSIS
    Collect this Windows computer's name, BIOS serial number, and physical MAC addresses.
.DESCRIPTION
    Prints JSON that can be pasted into Device ID List. It reads system information
    without changing settings. Physical adapters are not filtered by connection status.
    Clipboard contents change only when -CopyToClipboard is supplied.
.EXAMPLE
    .\collect-device-ids.ps1
.EXAMPLE
    .\collect-device-ids.ps1 -CopyToClipboard
#>
[CmdletBinding()]
param(
    [switch]$CopyToClipboard
)

$ErrorActionPreference = 'Stop'

try {
    $bios = Get-CimInstance -ClassName Win32_BIOS -ErrorAction Stop |
        Select-Object -First 1
    $serial = [string]$bios.SerialNumber

    $macAddresses = @(
        Get-NetAdapter -Physical -ErrorAction Stop |
            ForEach-Object {
                if (-not [string]::IsNullOrWhiteSpace($_.MacAddress)) {
                    $_.MacAddress.ToUpperInvariant().Replace('-', ':')
                }
            } |
            Sort-Object -Unique
    )

    $device = [ordered]@{
        Device = [string]$env:COMPUTERNAME
        Serial = $serial
        MAC = $macAddresses
    }
    $json = $device | ConvertTo-Json -Depth 3
}
catch {
    throw "Could not collect device IDs. Run this script on Windows with access to Get-CimInstance and Get-NetAdapter. Details: $($_.Exception.Message)"
}

if ($CopyToClipboard) {
    try {
        Set-Clipboard -Value $json -ErrorAction Stop
    }
    catch {
        Write-Output $json
        throw "Device IDs were collected and printed, but could not be copied to the clipboard. Details: $($_.Exception.Message)"
    }
}

Write-Output $json
