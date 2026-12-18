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
  src/search.cpp src/store.cpp src/turn.cpp src/upstream.cpp src/util.cpp src/vault.cpp src/vibe.cpp src/loopback.cpp src/tools.cpp src/tools_win.cpp src/work.cpp src/hearing.cpp src/hearing_win.cpp src/brief.cpp src/status.cpp src/agent.cpp src/pc.cpp src/mcp.cpp src/notes_server.cpp src/soundlib.cpp src/notes_scan.cpp)
target_include_directories(aether_core PUBLIC src)
target_link_libraries(aether_core PUBLIC tide_engine ws2_32 winhttp bcrypt crypt32 ole32 oleaut32 windowscodecs uuid user32 gdi32 dwmapi shell32 advapi32)

set(AETHER_EMBEDDED
  ${CMAKE_CURRENT_SOURCE_DIR}/web/index.html
  ${CMAKE_CURRENT_SOURCE_DIR}/web/styles.css
  ${CMAKE_CURRENT_SOURCE_DIR}/web/app.js
  ${CMAKE_CURRENT_SOURCE_DIR}/web/lib.js
  ${CMAKE_CURRENT_SOURCE_DIR}/web/orb.js
  ${CMAKE_CURRENT_SOURCE_DIR}/web/look.js
  ${CMAKE_CURRENT_SOURCE_DIR}/presets/lightning.txt
  ${CMAKE_CURRENT_SOURCE_DIR}/presets/sound-pack.bin
  ${CMAKE_CURRENT_SOURCE_DIR}/third_party/WebView2Loader.dll
  ${CMAKE_CURRENT_SOURCE_DIR}/res/aether.ico)
# Rebuild the resources whenever an embedded file changes.
set_source_files_properties(res/aether.rc PROPERTIES OBJECT_DEPENDS "${AETHER_EMBEDDED}")

add_executable(Aether WIN32 src/main.cpp src/window.cpp res/aether.rc res/app.manifest)
target_include_directories(Aether PRIVATE res)
target_link_libraries(Aether PRIVATE aether_core ole32 shell32 dwmapi)
if(MINGW)
  target_link_options(Aether PRIVATE -municode)  # wWinMain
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
