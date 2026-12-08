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
    & (Join-Path $build 'Release\aether_tests.exe') | Out-Host
    if ($LASTEXITCODE) { throw 'C++ unit tests failed' }
    $nodeTests = @('test_markdown.js', 'test_icons.js', 'test_page.js', 'test_work.js', 'test_sounds.js',
        'test_orb.js', 'test_effects.js', 'test_teams.js', 'test_research.js', 'test_voice.js', 'test_companions.js', 'test_memory.js', 'test_agent.js', 'test_demos.js', 'test_share.js', 'test_skills.js', 'test_routines.js', 'test_prompts.js', 'test_jobs.js', 'test_prefs.js', 'test_palette.js', 'test_design.js', 'test_sources.js', 'test_start_stress.js')
    $nodeFiles = $nodeTests | ForEach-Object { Join-Path $root (Join-Path 'tests' $_) }
    node --test $nodeFiles | Out-Host
    if ($LASTEXITCODE) { throw 'Node tests failed' }
    # The update tests install a newer Aether, so build the same source once more, numbered 99.0.0.
    $buildNew = Join-Path $root 'build-new'
    cmake -S $root -B $buildNew -G 'Visual Studio 17 2022' -A x64 -DAETHER_VERSION_OVERRIDE=99.0.0 | Out-Host
    if ($LASTEXITCODE) { throw 'cmake configure (update tests) failed' }
    cmake --build $buildNew --config Release --target Aether --parallel | Out-Host
    if ($LASTEXITCODE) { throw 'build (update tests) failed' }
    $env:AETHER_NEW_EXE = Join-Path $buildNew 'Release\Aether.exe'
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
