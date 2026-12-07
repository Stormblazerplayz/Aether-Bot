cmake_minimum_required(VERSION 3.24)
project(Aether VERSION 1.0.0 LANGUAGES CXX RC)

# One version for everything: the VERSION above. A release build can override it:
#   cmake -DAETHER_VERSION_OVERRIDE=1.2.3 ...
# The number reaches the app (config.h), Aether.exe's file properties and the update check.
set(AETHER_VERSION_OVERRIDE "" CACHE STRING "Release builds: the version to build, like 1.2.3")
if(AETHER_VERSION_OVERRIDE)
  set(AETHER_VERSION "${AETHER_VERSION_OVERRIDE}")
else()
  set(AETHER_VERSION "${PROJECT_VERSION}")
endif()
if(AETHER_VERSION MATCHES "^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)$")
  set(AETHER_VERSION_MAJOR ${CMAKE_MATCH_1})
  set(AETHER_VERSION_MINOR ${CMAKE_MATCH_2})
  set(AETHER_VERSION_PATCH ${CMAKE_MATCH_3})
else()
  message(FATAL_ERROR "The version must look like 1.2.3, not '${AETHER_VERSION}'.")
endif()
set(AETHER_GENERATED_DIR ${CMAKE_CURRENT_BINARY_DIR}/generated)
configure_file(res/aether_version.h.in ${AETHER_GENERATED_DIR}/aether_version.h @ONLY)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
# Static C runtime: Aether.exe needs no Visual C++ redistributable.
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
add_compile_definitions(UNICODE _UNICODE NOMINMAX WIN32_LEAN_AND_MEAN)
if(MSVC)
  add_compile_options($<$<COMPILE_LANGUAGE:CXX>:/W4> $<$<COMPILE_LANGUAGE:CXX>:/utf-8>
                      $<$<COMPILE_LANGUAGE:CXX>:/permissive->)
endif()

add_library(aether_core STATIC
  src/app.cpp src/command.cpp src/console.cpp src/fallback.cpp src/history.cpp src/http.cpp src/json.cpp src/local_ai.cpp src/messages.cpp
  src/notify.cpp src/prefs.cpp src/proactive.cpp src/prompts.cpp src/reminders.cpp src/routines.cpp src/settings.cpp src/sha256.cpp src/skills.cpp src/store.cpp src/team.cpp
  src/todos.cpp src/tools.cpp src/turn.cpp src/updater.cpp src/upstream.cpp src/util.cpp src/vault.cpp src/web.cpp src/web_text.cpp src/work.cpp)
target_include_directories(aether_core PUBLIC src ${AETHER_GENERATED_DIR})
target_link_libraries(aether_core PUBLIC ws2_32 winhttp bcrypt crypt32)

set(AETHER_EMBEDDED
  ${CMAKE_CURRENT_SOURCE_DIR}/web/index.html
  ${CMAKE_CURRENT_SOURCE_DIR}/web/styles.css
  ${CMAKE_CURRENT_SOURCE_DIR}/web/app.js
  ${CMAKE_CURRENT_SOURCE_DIR}/web/lib.js
  ${CMAKE_CURRENT_SOURCE_DIR}/web/icons.js
  ${CMAKE_CURRENT_SOURCE_DIR}/web/sounds.js
  ${CMAKE_CURRENT_SOURCE_DIR}/web/orb.js
  ${CMAKE_CURRENT_SOURCE_DIR}/web/work.js
  ${CMAKE_CURRENT_SOURCE_DIR}/web/effects.js
  ${CMAKE_CURRENT_SOURCE_DIR}/web/effects.css
  ${CMAKE_CURRENT_SOURCE_DIR}/web/teams.js
  ${CMAKE_CURRENT_SOURCE_DIR}/web/teams.css
  ${CMAKE_CURRENT_SOURCE_DIR}/web/research.js
  ${CMAKE_CURRENT_SOURCE_DIR}/web/voice.js
  ${CMAKE_CURRENT_SOURCE_DIR}/web/companions.js
  ${CMAKE_CURRENT_SOURCE_DIR}/web/memory.js
  ${CMAKE_CURRENT_SOURCE_DIR}/web/agent.js
  ${CMAKE_CURRENT_SOURCE_DIR}/web/demos.js
  ${CMAKE_CURRENT_SOURCE_DIR}/web/share.js
  ${CMAKE_CURRENT_SOURCE_DIR}/web/skills.js
  ${CMAKE_CURRENT_SOURCE_DIR}/web/routines.js
  ${CMAKE_CURRENT_SOURCE_DIR}/web/prompts.js
  ${CMAKE_CURRENT_SOURCE_DIR}/web/jobs.js
  ${CMAKE_CURRENT_SOURCE_DIR}/web/prefs.js
  ${CMAKE_CURRENT_SOURCE_DIR}/web/palette.js
  ${CMAKE_CURRENT_SOURCE_DIR}/presets/lightning.txt
  ${CMAKE_CURRENT_SOURCE_DIR}/third_party/WebView2Loader.dll
  ${CMAKE_CURRENT_SOURCE_DIR}/res/aether.ico
  ${AETHER_GENERATED_DIR}/aether_version.h)
# Rebuild the resources whenever an embedded file (or the version) changes.
set_source_files_properties(res/aether.rc PROPERTIES OBJECT_DEPENDS "${AETHER_EMBEDDED}")

add_executable(Aether WIN32 src/main.cpp src/window.cpp res/aether.rc res/app.manifest)
target_include_directories(Aether PRIVATE res ${AETHER_GENERATED_DIR})
target_link_libraries(Aether PRIVATE aether_core ole32 shell32 dwmapi)

add_executable(aether_tests
  tests/cpp/test_main.cpp tests/cpp/test_work.cpp tests/cpp/test_settings.cpp tests/cpp/test_notify.cpp
  tests/cpp/test_reminders.cpp tests/cpp/test_tools.cpp tests/cpp/test_command.cpp tests/cpp/test_console.cpp
  tests/cpp/test_engine.cpp tests/cpp/test_team.cpp tests/cpp/test_skills.cpp tests/cpp/test_routines.cpp tests/cpp/test_prompts.cpp
  tests/cpp/test_fallback.cpp tests/cpp/test_prefs.cpp tests/cpp/test_web.cpp tests/cpp/test_web_forms.cpp
  tests/cpp/test_history.cpp tests/cpp/test_threads.cpp)
target_link_libraries(aether_tests PRIVATE aether_core)
