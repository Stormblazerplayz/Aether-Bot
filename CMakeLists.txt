cmake_minimum_required(VERSION 3.24)
project(Aether VERSION 1.0.0 LANGUAGES CXX RC)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
# Static C runtime: Aether.exe needs no Visual C++ redistributable.
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
add_compile_definitions(UNICODE _UNICODE NOMINMAX WIN32_LEAN_AND_MEAN)
if(MSVC)
  add_compile_options($<$<COMPILE_LANGUAGE:CXX>:/W4> $<$<COMPILE_LANGUAGE:CXX>:/utf-8>
                      $<$<COMPILE_LANGUAGE:CXX>:/permissive->)
endif()

# Tide, the model engine that runs Aether's own model (engine/).
add_subdirectory(engine)

add_library(aether_core STATIC
  src/app.cpp src/claude_cli.cpp src/claude_plan.cpp src/connectors.cpp src/http.cpp src/json.cpp
  src/local_engine.cpp src/local_models.cpp src/gguf_types.cpp src/history.cpp src/messages.cpp src/ollama.cpp
  src/search.cpp src/store.cpp src/turn.cpp src/upstream.cpp src/util.cpp src/vault.cpp src/vibe.cpp src/loopback.cpp src/tools.cpp src/tools_win.cpp src/work.cpp src/hearing.cpp src/hearing_win.cpp src/brief.cpp src/status.cpp src/agent.cpp src/corrections.cpp src/corrections_store.cpp src/pc.cpp src/mcp.cpp src/notes_server.cpp src/soundlib.cpp src/notes_scan.cpp src/eta.cpp src/permissions.cpp src/plan_out.cpp)
target_include_directories(aether_core PUBLIC src)
target_link_libraries(aether_core PUBLIC tide_engine ws2_32 winhttp bcrypt crypt32 ole32 oleaut32 windowscodecs uuid user32 gdi32 dwmapi shell32 advapi32)

# Aether is two halves (see src/core_api.h): Aether.core.dll (everything: server, tools, models, the page) and
# Aether.exe, a small host that owns the window and the browser view. An update swaps the core while the window stays.
set(AETHER_CORE_EMBEDDED
  ${CMAKE_CURRENT_SOURCE_DIR}/web/index.html
  ${CMAKE_CURRENT_SOURCE_DIR}/web/styles.css
  ${CMAKE_CURRENT_SOURCE_DIR}/web/app.js
  ${CMAKE_CURRENT_SOURCE_DIR}/web/lib.js
  ${CMAKE_CURRENT_SOURCE_DIR}/web/orb.js
  ${CMAKE_CURRENT_SOURCE_DIR}/web/look.js
  ${CMAKE_CURRENT_SOURCE_DIR}/presets/lightning.txt
  ${CMAKE_CURRENT_SOURCE_DIR}/presets/sound-pack.bin)
# Rebuild the resources whenever an embedded file changes.
set_source_files_properties(res/core.rc PROPERTIES OBJECT_DEPENDS "${AETHER_CORE_EMBEDDED}")
set_source_files_properties(res/aether.rc PROPERTIES OBJECT_DEPENDS
  "${CMAKE_CURRENT_SOURCE_DIR}/third_party/WebView2Loader.dll;${CMAKE_CURRENT_SOURCE_DIR}/res/aether.ico")

add_library(AetherCore SHARED src/core_api.cpp res/core.rc)
set_target_properties(AetherCore PROPERTIES OUTPUT_NAME "Aether.core" PREFIX "")
target_include_directories(AetherCore PRIVATE res)
target_link_libraries(AetherCore PRIVATE aether_core)
# A name for this build of the core (tests build two cores with different ids). Default: the build date in whats_new.h.
set(AETHER_CORE_ID "" CACHE STRING "Build id the core reports (default: kBuild from src/whats_new.h)")
if(AETHER_CORE_ID)
  target_compile_definitions(AetherCore PRIVATE AETHER_CORE_ID="${AETHER_CORE_ID}")
endif()
option(AETHER_TEST_FAIL_START "Build a core that refuses to start (to test that the host rolls back)" OFF)
if(AETHER_TEST_FAIL_START)
  target_compile_definitions(AetherCore PRIVATE AETHER_TEST_FAIL_START=1)
endif()
if(MINGW)
  target_link_options(AetherCore PRIVATE -static -static-libgcc -static-libstdc++)
endif()

# The host needs only the small helpers, not the core.
add_library(aether_host_util STATIC src/json.cpp src/util.cpp)
target_include_directories(aether_host_util PUBLIC src)

add_executable(Aether WIN32 src/main.cpp src/window.cpp res/aether.rc res/app.manifest)
target_include_directories(Aether PRIVATE res)
target_link_libraries(Aether PRIVATE aether_host_util ole32 shell32 dwmapi user32 gdi32 advapi32 bcrypt)
add_dependencies(Aether AetherCore)
if(MINGW)
  target_link_options(Aether PRIVATE -municode -static -static-libgcc -static-libstdc++)  # wWinMain
endif()

add_executable(aether_tests tests/cpp/test_main.cpp)
target_link_libraries(aether_tests PRIVATE aether_core)

# The agent's pure parts: message layout, streaming safety, tool calls, search parsing.
add_executable(aether_local_tests tests/cpp/test_local.cpp)
target_link_libraries(aether_local_tests PRIVATE aether_core)

# The models on this PC: GGUF files and Ollama names, their ids and the requests sent to Ollama.
add_executable(aether_model_tests tests/cpp/test_models.cpp)
target_link_libraries(aether_model_tests PRIVATE aether_core)

# The history cut: the newest messages that fit, starting with the person's.
add_executable(aether_history_tests tests/cpp/test_history.cpp)
target_link_libraries(aether_history_tests PRIVATE aether_core)

# Vibe to music: the loudness meter that makes the blue dot swell with the sound this PC plays.
add_executable(aether_vibe_tests tests/cpp/test_vibe.cpp)
target_link_libraries(aether_vibe_tests PRIVATE aether_core)

# The GGUF header reader: which number formats and model type a file uses, from an in-memory file.
add_executable(aether_gguf_tests tests/cpp/test_gguf_types.cpp)
target_link_libraries(aether_gguf_tests PRIVATE aether_core)

# The Claude plan route (Claude Code on this PC): the prompt, the command line and the lines it prints.
add_executable(aether_plan_tests tests/cpp/test_claude_plan.cpp)
target_link_libraries(aether_plan_tests PRIVATE aether_core)

# The tools: calculator, the work-folder fence, fetchable addresses, switches, notes, to-dos, files.
add_executable(aether_tools_tests tests/cpp/test_tools.cpp)
target_link_libraries(aether_tools_tests PRIVATE aether_core)

# Work mode: saved state, timer, restart, step prompts, the repeat check.
add_executable(aether_work_tests tests/cpp/test_work.cpp)
target_link_libraries(aether_work_tests PRIVATE aether_core)

# Status file for Nimbus: the text, the write rules and the busy flag.
add_executable(aether_status_tests tests/cpp/test_status.cpp)
target_link_libraries(aether_status_tests PRIVATE aether_core)

# The agent board: threads, permissions, pending requests, due steps and the saved form.
add_executable(aether_agent_tests tests/cpp/test_agent.cpp)
target_link_libraries(aether_agent_tests PRIVATE aether_core)

# The corrections memory: cleaning text, statuses, the rules sent with each answer, and the saved files and pictures.
add_executable(aether_corrections_tests tests/cpp/test_corrections.cpp)
target_link_libraries(aether_corrections_tests PRIVATE aether_core)
add_executable(aether_corrections_store_tests tests/cpp/test_corrections_store.cpp)
target_link_libraries(aether_corrections_store_tests PRIVATE aether_core)

# The ETA line and the default permissions: pure rules, tested on their own.
add_executable(aether_eta_tests tests/cpp/test_eta.cpp)
target_link_libraries(aether_eta_tests PRIVATE aether_core)
add_executable(aether_permissions_tests tests/cpp/test_permissions.cpp)
target_link_libraries(aether_permissions_tests PRIVATE aether_core)
# The Claude plan used up: which choice applies, where a request starts, and which models are API models.
add_executable(aether_plan_out_tests tests/cpp/test_plan_out.cpp)
target_link_libraries(aether_plan_out_tests PRIVATE aether_core)

# About you: the cleaned profile, the system prompt lines, the greeting and the saved settings file.
add_executable(aether_profile_tests tests/cpp/test_profile.cpp)
target_link_libraries(aether_profile_tests PRIVATE aether_core)

# Morning brief: the day it is due, one a day, the saved settings, the text of the brief.
add_executable(aether_brief_tests tests/cpp/test_brief.cpp)
target_link_libraries(aether_brief_tests PRIVATE aether_core)
add_executable(aether_notes_scan_tests tests/cpp/test_notes_scan.cpp)
target_link_libraries(aether_notes_scan_tests PRIVATE aether_core)

# Hearing: resampling, the WAV clip, the speech gate, the hearing model's request and answer.
add_executable(aether_hearing_tests tests/cpp/test_hearing.cpp)
target_link_libraries(aether_hearing_tests PRIVATE aether_core)

# Connectors (MCP): names, reading replies, the client and hub with stand-in servers, and a real child program.
add_executable(aether_fake_mcp tests/cpp/fake_mcp.cpp)
target_link_libraries(aether_fake_mcp PRIVATE aether_core)
add_executable(aether_sound_tests tests/cpp/test_sounds.cpp)
target_link_libraries(aether_sound_tests PRIVATE aether_core)
add_executable(aether_mcp_tests tests/cpp/test_mcp.cpp)
target_link_libraries(aether_mcp_tests PRIVATE aether_core)
add_dependencies(aether_mcp_tests aether_fake_mcp)

# Reads the window's handle from outside the process (tests/core_swap_check.py).
add_executable(aether_hwnd_probe tests/cpp/hwnd_probe.cpp)
target_link_libraries(aether_hwnd_probe PRIVATE user32)
if(MINGW)
  target_link_options(aether_hwnd_probe PRIVATE -static -static-libgcc -static-libstdc++)
endif()
