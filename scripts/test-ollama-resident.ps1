$ErrorActionPreference = 'Stop'
$target = Join-Path $PSScriptRoot 'ollama-resident.ps1'
function Get-NetTCPConnection($LocalPort,$State,$ErrorAction) {
    if ($State -eq 'Listen') { [pscustomobject]@{OwningProcess=77} } elseif ($busy) { 1 }
}
function Get-Process($Id) { [pscustomobject]@{Id=77; ProcessName='ollama'} }
function Get-CimInstance($ClassName,$Filter) { if ($running) { [pscustomobject]@{Name='llama-server.exe'} } }
function Invoke-RestMethod($Uri,$Method,$Body,$ContentType,[switch]$DisableKeepAlive,$TimeoutSec) {
    if ($Method -ne 'Post') { return @{models=$models} }
    $value = ($Body | ConvertFrom-Json).keep_alive
    $actions.Add($value)
    @{done=$true;done_reason=if ($value -eq 0) {'unload'} else {'load'}}
}
function Add-Content($LiteralPath,$Value) {}
$resident = @{name='qwen3.5:9b';expires_at='2319-03-15T15:00:00Z';runner='llamacpp';context_length=16384}
$oldContext = @{name='qwen3.5:9b';expires_at='2319-03-15T15:00:00Z';runner='llamacpp';context_length=8192}
$other = @{name='another';expires_at='2319-03-15T15:00:00Z';runner='llamacpp'}
foreach ($case in @(
    @{name='healthy';rows=@($resident);running=$true;busy=$false;expected=''},
    @{name='cold';rows=@();running=$false;busy=$false;expected='-1'},
    @{name='different context';rows=@($oldContext);running=$true;busy=$false;expected='-1'},
    @{name='different context with active client';rows=@($oldContext);running=$true;busy=$true;expected=''},
    @{name='crashed';rows=@($resident);running=$false;busy=$false;expected='0,-1'},
    @{name='active client';rows=@($resident);running=$false;busy=$true;expected=''},
    @{name='different model';rows=@($other);running=$false;busy=$false;expected=''},
    @{name='multiple models';rows=@($resident,$other);running=$false;busy=$false;expected=''}
)) {
    $models=$case.rows; $running=$case.running; $busy=$case.busy
    $actions=New-Object 'Collections.Generic.List[int]'
    & $target
    if (($actions -join ',') -ne $case.expected) { throw "$($case.name) failed" }
    Write-Output "$($case.name) passed"
}
