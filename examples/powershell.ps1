# This example uses a private directory and prints a message. No UI input.
param([switch] $SimulateError)
$ErrorActionPreference = 'Stop'
$scriptFile = Join-Path $PSScriptRoot '../desktop-turn.cjs'

function Invoke-DesktopTurn {
    param([string] $Role, [scriptblock] $Action)

    $raw = node $scriptFile status
    $status = $raw | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or $status.state -ne 'free') {
        throw "Stop before take. $($status.code) $($status.state)"
    }

    $raw = node $scriptFile take $Role
    $turn = $raw | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or $turn.acquired -ne $true -or
        $turn.owner -cne $Role -or -not $turn.id) {
        throw "No confirmed turn. $($turn.code)"
    }
    try {
        # Complete the entire action here. Do not launch detached work.
        & $Action
    } finally {
        $raw = node $scriptFile release $Role $turn.id
        $end = $raw | ConvertFrom-Json
        if ($LASTEXITCODE -ne 0 -or $end.released -ne $true) {
            throw "Release unconfirmed. $($end.code)"
        }
        Write-Output 'Temporary turn released.'
    }
}

$previous = $env:DESKTOP_TURN_DIR
$folder = Join-Path ([IO.Path]::GetTempPath()) ('desktop-turn-ps-' + [guid]::NewGuid().ToString('N'))
$temporary = New-Item -ItemType Directory -Path $folder
try {
    $env:DESKTOP_TURN_DIR = $temporary.FullName
    Invoke-DesktopTurn -Role 'ps-example' -Action {
        # Recheck user priority here before a real action. This demo only prints.
        Write-Output 'Acquired a temporary turn.'
        if ($SimulateError) { throw 'Simulated action failure' }
    }
} finally {
    $env:DESKTOP_TURN_DIR = $previous
    # Only remove our empty temporary directory. Preserve evidence on failure.
    if (-not [IO.Directory]::GetFileSystemEntries($temporary.FullName).Length) {
        [IO.Directory]::Delete($temporary.FullName)
    } else {
        Write-Warning "Temporary directory retained for inspection: $($temporary.FullName)"
    }
}
