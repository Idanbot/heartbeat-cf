# Run in Windows PowerShell 5.1. No network, real services, or scheduled task changes.
$ErrorActionPreference = 'Stop'
$client = Join-Path $PSScriptRoot '..\src\heartbeat.ps1'
foreach ($file in @($client, (Join-Path $PSScriptRoot '..\scripts\install-windows.ps1'))) {
    $errors = $null
    $null = [System.Management.Automation.Language.Parser]::ParseFile($file, [ref]$null, [ref]$errors)
    if ($errors) { throw $errors[0] }
}
$directory = Join-Path ([IO.Path]::GetTempPath()) ("heartbeat-" + [Guid]::NewGuid())
New-Item -ItemType Directory -Path $directory | Out-Null
$configPath = Join-Path $directory 'config.json'
$config = @{
    CF_WORKER_URL = 'https://monitor.invalid/'
    HEARTBEAT_TOKEN = 'fixture'
    HEARTBEAT_DEVICE_ID = 'pc1'
    HEARTBEAT_DEVICE_NAME = 'Windows "test"'
    HEALTHCHECK_MODE = 'services'
    HEARTBEAT_SERVICES = 'cloudflared second'
}
$fixture = @{ attempts = 0; persisted = $false; stopped = "" }
function Save-Config {
    $config | ConvertTo-Json | Set-Content -LiteralPath $configPath -Encoding UTF8
}
function Get-Service {
    param($Name, $ErrorAction)
    $state = if ($Name -eq $fixture.stopped) { 'Stopped' } else { 'Running' }
    [pscustomobject]@{ Status = $state }
}
function Start-Sleep { param($Seconds) }
function Invoke-RestMethod {
    param($Uri, $Method, $ContentType, $Headers, $Body, $TimeoutSec, $MaximumRedirection)
    $fixture.attempts++
    $payload = [Text.Encoding]::UTF8.GetString($Body) | ConvertFrom-Json
    if ($Uri -ne 'https://monitor.invalid/heartbeat' -or $Method -ne 'Post' -or
        $Headers['x-heartbeat-token'] -ne 'fixture' -or $TimeoutSec -ne 15 -or
        $MaximumRedirection -ne 0 -or $payload.id -ne 'pc1' -or $payload.heartbeat -ne 1) {
        throw 'Unexpected request'
    }
    [pscustomobject]@{ ok = $true; persisted = $fixture.persisted }
}
function Assert-Payload($expected) {
    $payload = & $client -ConfigPath $configPath -ValidateOnly | ConvertFrom-Json
    if ($payload.heartbeat -ne $expected -or $payload.name -ne $config.HEARTBEAT_DEVICE_NAME) {
        throw 'Unexpected health payload'
    }
}
try {
    Save-Config
    $fixture.attempts = 0
    $fixture.stopped = ''
    Assert-Payload 1
    $fixture.stopped = 'second'
    Assert-Payload 0
    if ($fixture.attempts -ne 0) { throw 'ValidateOnly attempted delivery' }
    $fixture.stopped = ''
    $fixture.persisted = $false
    $result = & $client -ConfigPath $configPath
    if ($fixture.attempts -ne 1 -or $result -notmatch 'Heartbeat delivered') { throw 'Delivery failed' }

    $fixture.attempts = 0
    $fixture.persisted = 'bad-response'
    $failed = $false
    try { & $client -ConfigPath $configPath } catch { $failed = $_.Exception.Message -match 'delivery failed' }
    if (-not $failed -or $fixture.attempts -ne 3) { throw 'Invalid response was not retried and rejected' }

    $config.CF_WORKER_URL = 'http://monitor.invalid'
    Save-Config
    $failed = $false
    try { & $client -ConfigPath $configPath } catch { $failed = $_.Exception.Message -match 'HTTPS' }
    if (-not $failed -or $fixture.attempts -ne 3) { throw 'Insecure URL accepted' }
    Write-Output 'Windows client tests passed'
} finally {
    Remove-Item -LiteralPath $directory -Recurse -Force
}
