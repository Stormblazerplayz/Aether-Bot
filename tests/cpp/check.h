// The check macro shared by every unit test file. The counters live in test_main.cpp, and main() prints the totals.
#pragma once

#include <cstdio>

extern int g_checks;
extern int g_failed;

#define CHECK(cond)                                                         \
    do {                                                                    \
        ++g_checks;                                                         \
        if (!(cond)) {                                                      \
            ++g_failed;                                                     \
            std::printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond);     \
        }                                                                   \
    } while (0)
