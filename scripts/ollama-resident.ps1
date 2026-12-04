[CmdletBinding()]
param(
    [string]$Model = 'qwen3.5:9b',
    [int]$Port = 11434,
    [int]$ContextLength = 16384
)

$ErrorActionPreference = 'Stop'
$base = "http://127.0.0.1:$Port"
$listeners = @(Get-NetTCPConnection -LocalPort $Port -State Listen | Select-Object -ExpandProperty OwningProcess -Unique)
if ($listeners.Count -ne 1) { throw "Expected one Ollama listener on port $Port" }
$server = Get-Process -Id $listeners[0]
if ($server.ProcessName -ne 'ollama') { throw "Port $Port belongs to $($server.ProcessName)" }

$models = @((Invoke-RestMethod "$base/api/ps" -DisableKeepAlive -TimeoutSec 8).models)
$entry = $models | Where-Object name -eq $Model | Select-Object -First 1
if ($entry) {
    $runners = @(Get-CimInstance Win32_Process -Filter "ParentProcessId = $($server.Id)" |
        Where-Object Name -in 'llama-server.exe', 'ollama_llama_server.exe', 'ollama.exe')
    if ($runners.Count -gt 0 -and $entry.context_length -eq $ContextLength -and ([datetimeoffset]$entry.expires_at).Year -ge 2100) { return }
    if ($entry.runner -ne 'llamacpp' -or $models.Count -gt 1) { return }
}
# Leave active clients and other loaded models alone. A dead worker can remain
# in /api/ps indefinitely even after the operating system has released its VRAM.
if (!$entry -and $models.Count -gt 0) { return }
$active = @(Get-NetTCPConnection -LocalPort $Port -State Established -ErrorAction SilentlyContinue)
if ($active.Count -gt 0) { return }

function Invoke-ModelAction([int]$KeepAlive) {
    $body = @{ model = $Model; stream = $false; keep_alive = $KeepAlive
        options = @{ num_ctx = $ContextLength } } | ConvertTo-Json -Compress
    Invoke-RestMethod -Method Post -Uri "$base/api/generate" -Body $body -ContentType 'application/json' -DisableKeepAlive -TimeoutSec 180
}

$logPath = Join-Path $PSScriptRoot 'resident-recovery.log'
if ($entry -and $runners.Count -eq 0) {
    $result = Invoke-ModelAction 0
    if (!$result.done -or $result.done_reason -ne 'unload') { throw "Ollama failed to clear its stale entry for $Model" }
    Add-Content -LiteralPath $logPath -Value "$(Get-Date -Format o) cleared stale worker for $Model"
}
$result = Invoke-ModelAction -1
if (!$result.done) { throw "Ollama failed to preload $Model" }
Add-Content -LiteralPath $logPath -Value "$(Get-Date -Format o) pinned $Model with context $ContextLength"
