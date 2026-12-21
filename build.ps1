# Builds Aether.exe (Release) and copies it to the project root.
# -Test also runs the C++ unit tests, the Node tests and the API tests against the new exe.
param([switch]$Test)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$build = Join-Path $root 'build'

if (-not (Test-Path (Join-Path $build 'CMakeCache.txt'))) {
    cmake -S $root -B $build -G 'Visual Studio 17 2022' -A x64 | Out-Host
    if ($LASTEXITCODE) { throw 'cmake configure failed' }
}
cmake --build $build --config Release --parallel | Out-Host
if ($LASTEXITCODE) { throw 'build failed' }

if ($Test) {
    # Every C++ test program, so none is built and then never run.
    $suites = 'aether_tests', 'aether_local_tests', 'aether_model_tests', 'aether_history_tests', 'aether_vibe_tests',
              'aether_gguf_tests', 'aether_plan_tests', 'aether_tools_tests', 'aether_work_tests', 'aether_hearing_tests', 'aether_brief_tests', 'aether_mcp_tests', 'aether_sound_tests', 'aether_corrections_tests', 'aether_corrections_store_tests', 'aether_eta_tests', 'aether_permissions_tests', 'aether_plan_out_tests'
    foreach ($suite in $suites) {
        "== $suite" | Out-Host
        & (Join-Path $build "Release\$suite.exe") | Out-Host
        if ($LASTEXITCODE) { throw "C++ tests failed: $suite" }
    }
    node (Join-Path $root 'tests\mcp_http_check.js') (Join-Path $build 'Release\aether_mcp_tests.exe') | Out-Host
    if ($LASTEXITCODE) { throw 'Connector web tests failed' }
    node --test (Join-Path $root 'tests\test_markdown.js') | Out-Host
    if ($LASTEXITCODE) { throw 'Node tests failed' }
    $env:AETHER_EXE = Join-Path $build 'Release\Aether.exe'
    python -m unittest discover -s (Join-Path $root 'tests') -t $root -v | Out-Host
    if ($LASTEXITCODE) { throw 'API tests failed' }
}

$built = Join-Path $build 'Release\Aether.exe'
$builtCore = Join-Path $build 'Release\Aether.core.dll'
$target = Join-Path $root 'Aether.exe'
$targetCore = Join-Path $root 'Aether.core.dll'
foreach ($f in $built, $builtCore) { if (-not (Test-Path $f)) { throw "$f was not built" } }

# Aether is a small host (Aether.exe: the window) and a core (Aether.core.dll: everything else).
# If the host is open and already split like that, a new core is swapped in while the window stays: no new window.
$dataDir = if ($env:AETHER_HOME) { $env:AETHER_HOME } else { Join-Path $env:LOCALAPPDATA 'Aether' }
$running = $null
if (Test-Path $target) { $running = Get-Process Aether -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $target } }
if ($running) {
    $statePath = Join-Path $dataDir 'host-state.json'
    $state = $null
    if (Test-Path $statePath) { try { $state = Get-Content $statePath -Raw | ConvertFrom-Json } catch { $state = $null } }
    $isSplit = $state -and ($running | Where-Object { $_.Id -eq $state.pid })
    if (-not $isSplit) {
        throw "Aether is open, and this open copy is the older kind that cannot swap its core. Close it once, then build again. (The new files are in $($build)\Release.)"
    }
    $hostChanged = (Get-FileHash $built).Hash -ne (Get-FileHash $target).Hash
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $coreDir = Join-Path $dataDir 'core'
    New-Item -ItemType Directory -Force $coreDir | Out-Null
    $name = "aether-core-$stamp.dll"
    Copy-Item $builtCore (Join-Path $coreDir "$name.part") -Force
    Move-Item (Join-Path $coreDir "$name.part") (Join-Path $coreDir $name) -Force
    Set-Content -Path (Join-Path $coreDir 'pending.txt') -Value $name -NoNewline   # the host picks this up within a second
    "new core staged as $name: the open Aether swaps to it by itself, in the same window."
    # The project's own copy is updated too (the running one only holds the exe, not this dll), so the next start matches.
    try { Copy-Item $builtCore $targetCore -Force } catch { "(Could not copy over $targetCore: the open Aether is using it. The new core is staged and will run; the copy is made on the next build.)" }
    if ($hostChanged) { "The window part (Aether.exe) changed too. Its new copy is at $built; it takes effect the next time you close and open Aether." }
    return
}
if (Test-Path $target) { Copy-Item $target (Join-Path $build 'Aether.previous.exe') -Force }
Copy-Item $built $target -Force
Copy-Item $builtCore $targetCore -Force
Start-Sleep -Seconds 3   # antivirus may remove a brand-new exe
if (-not (Test-Path $target)) { throw "$target disappeared after copying (antivirus?). The build is at $built." }
if (-not (Test-Path $targetCore)) { throw "$targetCore disappeared after copying (antivirus?). The build is at $builtCore." }
"built $target ($([math]::Round((Get-Item $target).Length / 1KB)) KB) and $targetCore ($([math]::Round((Get-Item $targetCore).Length / 1KB)) KB)"
