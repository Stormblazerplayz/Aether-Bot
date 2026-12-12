# Tide, Aether's own model engine. Builds on its own (Linux or Windows) or as part of Aether.
cmake_minimum_required(VERSION 3.20)
project(Tide LANGUAGES CXX)

if(NOT CMAKE_CXX_STANDARD)
  set(CMAKE_CXX_STANDARD 17)
  set(CMAKE_CXX_STANDARD_REQUIRED ON)
endif()
if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Release)
endif()

# AVX2 is on every x86 PC made since 2013-2015. TIDE_AVX2=OFF builds the plain C++ kernels.
option(TIDE_AVX2 "Use AVX2, FMA and F16C" ON)

add_library(tide_engine STATIC
  src/gguf.cpp src/quant.cpp src/threads.cpp src/residency.cpp src/vocab.cpp
  src/model.cpp src/sampler.cpp src/chat.cpp)
target_include_directories(tide_engine PUBLIC src)
find_package(Threads REQUIRED)
target_link_libraries(tide_engine PUBLIC Threads::Threads)
if(MSVC)
  target_compile_options(tide_engine PRIVATE /O2 /utf-8 $<$<BOOL:${TIDE_AVX2}>:/arch:AVX2>)
else()
  target_compile_options(tide_engine PRIVATE -O3 $<$<BOOL:${TIDE_AVX2}>:-mavx2 -mfma -mf16c>)
endif()

add_executable(tide tools/tide.cpp)
target_link_libraries(tide PRIVATE tide_engine)

add_executable(tide_tests tests/test_quant.cpp)
target_link_libraries(tide_tests PRIVATE tide_engine)
if(NOT MSVC)
  target_compile_options(tide_tests PRIVATE -O2 $<$<BOOL:${TIDE_AVX2}>:-mavx2 -mfma -mf16c>)
endif()
