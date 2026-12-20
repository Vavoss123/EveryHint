cmake_minimum_required(VERSION 3.24)
project(everyhint_transcriber LANGUAGES C CXX)
include(FetchContent)
# Link the C/C++ runtime statically so the helper runs on PCs without the
# Visual C++ Redistributable installed.
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)
set(WHISPER_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(WHISPER_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(WHISPER_BUILD_SERVER OFF CACHE BOOL "" FORCE)
set(GGML_CUDA OFF CACHE BOOL "" FORCE)
set(GGML_VULKAN OFF CACHE BOOL "" FORCE)
set(GGML_METAL OFF CACHE BOOL "" FORCE)
set(GGML_NATIVE OFF CACHE BOOL "" FORCE)
set(GGML_OPENMP OFF CACHE BOOL "" FORCE)
FetchContent_Declare(whisper
  GIT_REPOSITORY https://github.com/ggml-org/whisper.cpp.git
  GIT_TAG d1be6fde11ac6e0407606b4e42fe72d34add8037
  GIT_PROGRESS TRUE
  PATCH_COMMAND ${CMAKE_COMMAND} -DROOT=<SOURCE_DIR> -P ${CMAKE_CURRENT_SOURCE_DIR}/source-labels.cmake)
FetchContent_MakeAvailable(whisper)
file(READ "${CMAKE_CURRENT_SOURCE_DIR}/main.cpp" wrapper_source)
file(WRITE "${CMAKE_CURRENT_BINARY_DIR}/everyhint-main.cpp" "#line 1 \"everyhint/main.cpp\"\n${wrapper_source}")
add_executable(everyhint-transcriber "${CMAKE_CURRENT_BINARY_DIR}/everyhint-main.cpp")
target_compile_features(everyhint-transcriber PRIVATE cxx_std_17)
target_link_libraries(everyhint-transcriber PRIVATE whisper parakeet)
if(WIN32)
  target_compile_definitions(everyhint-transcriber PRIVATE NOMINMAX WIN32_LEAN_AND_MEAN)
  target_link_libraries(everyhint-transcriber PRIVATE psapi)
endif()
install(TARGETS everyhint-transcriber RUNTIME DESTINATION . COMPONENT EveryHint)
install(FILES ${whisper_SOURCE_DIR}/LICENSE DESTINATION . RENAME whisper-LICENSE COMPONENT EveryHint)
