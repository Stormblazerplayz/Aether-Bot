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
              'aether_gguf_tests', 'aether_plan_tests', 'aether_tools_tests', 'aether_work_tests', 'aether_hearing_tests', 'aether_brief_tests', 'aether_mcp_tests', 'aether_sound_tests'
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
$target = Join-Path $root 'Aether.exe'
if (Test-Path $target) {
    $running = Get-Process Aether -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $target }
    if ($running) { throw "Aether is open. Close it, then build again. (The new exe is at $built.)" }
    Copy-Item $target (Join-Path $build 'Aether.previous.exe') -Force
}
Copy-Item $built $target -Force
Start-Sleep -Seconds 3   # antivirus may remove a brand-new exe
if (-not (Test-Path $target)) { throw "$target disappeared after copying (antivirus?). The build is at $built." }
"built $target ($([math]::Round((Get-Item $target).Length / 1KB)) KB)"
