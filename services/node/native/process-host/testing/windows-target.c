#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#endif

#define WIN32_LEAN_AND_MEAN
#include <windows.h>

#include <io.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <wchar.h>

#define MAIA_CHILD_SURVIVAL_MILLISECONDS 750U
#define MAIA_IO_BUFFER_BYTES 4096U

static int maia_write_all(HANDLE handle, const uint8_t *bytes, size_t length) {
  size_t offset = 0U;
  while (offset < length) {
    const size_t remaining = length - offset;
    const DWORD requested =
        remaining > UINT32_MAX ? UINT32_MAX : (DWORD)remaining;
    DWORD written = 0U;
    if (!WriteFile(handle, bytes + offset, requested, &written, NULL) ||
        written == 0U) {
      return -1;
    }
    offset += (size_t)written;
  }
  return 0;
}

static int maia_echo(void) {
  static const uint8_t warning[] = "windows-target-stderr\n";
  HANDLE input = GetStdHandle(STD_INPUT_HANDLE);
  HANDLE output = GetStdHandle(STD_OUTPUT_HANDLE);
  HANDLE error = GetStdHandle(STD_ERROR_HANDLE);
  if (maia_write_all(error, warning, sizeof(warning) - 1U) != 0) {
    return 20;
  }
  uint8_t buffer[MAIA_IO_BUFFER_BYTES];
  for (;;) {
    DWORD bytes = 0U;
    if (!ReadFile(input, buffer, (DWORD)sizeof(buffer), &bytes, NULL)) {
      return GetLastError() == ERROR_BROKEN_PIPE ? 0 : 21;
    }
    if (bytes == 0U) {
      return 0;
    }
    if (maia_write_all(output, buffer, bytes) != 0) {
      return 22;
    }
  }
}

static int maia_write_sentinel(const wchar_t *path) {
  HANDLE file = CreateFileW(path, GENERIC_WRITE, 0U, NULL, CREATE_NEW,
                            FILE_ATTRIBUTE_NORMAL, NULL);
  if (file == INVALID_HANDLE_VALUE) {
    return 30;
  }
  static const uint8_t content[] = "escaped\n";
  const int result =
      maia_write_all(file, content, sizeof(content) - 1U) == 0 ? 0 : 31;
  (void)CloseHandle(file);
  return result;
}

static int maia_child(const wchar_t *sentinel) {
  Sleep(MAIA_CHILD_SURVIVAL_MILLISECONDS);
  return maia_write_sentinel(sentinel);
}

static int maia_tree(const wchar_t *self, const wchar_t *sentinel,
                     bool wait_for_helper_death) {
  wchar_t command[32767];
  const int length = swprintf_s(command, sizeof(command) / sizeof(command[0]),
                                L"\"%ls\" child \"%ls\"", self, sentinel);
  if (length <= 0) {
    return 40;
  }
  STARTUPINFOW startup;
  PROCESS_INFORMATION process;
  ZeroMemory(&startup, sizeof(startup));
  ZeroMemory(&process, sizeof(process));
  startup.cb = (DWORD)sizeof(startup);
  if (!CreateProcessW(self, command, NULL, NULL, FALSE, CREATE_NO_WINDOW, NULL,
                      NULL, &startup, &process)) {
    return 41;
  }
  (void)CloseHandle(process.hThread);
  (void)CloseHandle(process.hProcess);
  if (wait_for_helper_death) {
    static const uint8_t ready[] = "child-started\n";
    if (maia_write_all(GetStdHandle(STD_OUTPUT_HANDLE), ready,
                       sizeof(ready) - 1U) != 0) {
      return 42;
    }
    Sleep(INFINITE);
  }
  return 23;
}

static int maia_breakaway(const wchar_t *self, const wchar_t *sentinel) {
  wchar_t command[32767];
  const int length = swprintf_s(command, sizeof(command) / sizeof(command[0]),
                                L"\"%ls\" child \"%ls\"", self, sentinel);
  if (length <= 0) {
    return 80;
  }
  STARTUPINFOW startup;
  PROCESS_INFORMATION process;
  ZeroMemory(&startup, sizeof(startup));
  ZeroMemory(&process, sizeof(process));
  startup.cb = (DWORD)sizeof(startup);
  if (!CreateProcessW(self, command, NULL, NULL, FALSE,
                      CREATE_NO_WINDOW | CREATE_BREAKAWAY_FROM_JOB, NULL, NULL,
                      &startup, &process)) {
    return 0;
  }
  (void)TerminateProcess(process.hProcess, 81U);
  (void)WaitForSingleObject(process.hProcess, 1000U);
  (void)CloseHandle(process.hThread);
  (void)CloseHandle(process.hProcess);
  return 81;
}

static int maia_cpu(void) {
  volatile uint64_t value = 1U;
  for (;;) {
    value = value * 6364136223846793005ULL + 1442695040888963407ULL;
    if (value == 0U) {
      return 50;
    }
  }
}

static int maia_memory(void) {
  const SIZE_T allocation_bytes = 4U * 1024U * 1024U;
  for (;;) {
    uint8_t *allocation = VirtualAlloc(
        NULL, allocation_bytes, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
    if (allocation == NULL) {
      return 60;
    }
    for (SIZE_T offset = 0U; offset < allocation_bytes; offset += 4096U) {
      allocation[offset] = (uint8_t)offset;
    }
  }
}

static int maia_sleep(void) {
  Sleep(INFINITE);
  return 0;
}

static int maia_handles(void) { return _get_osfhandle(3) == -1 ? 0 : 70; }

int wmain(int argument_count, wchar_t **arguments) {
  if (argument_count < 2) {
    return 64;
  }
  if (wcscmp(arguments[1], L"echo") == 0) {
    return maia_echo();
  }
  if (wcscmp(arguments[1], L"tree") == 0 && argument_count == 3) {
    return maia_tree(arguments[0], arguments[2], false);
  }
  if (wcscmp(arguments[1], L"tree-wait") == 0 && argument_count == 3) {
    return maia_tree(arguments[0], arguments[2], true);
  }
  if (wcscmp(arguments[1], L"child") == 0 && argument_count == 3) {
    return maia_child(arguments[2]);
  }
  if (wcscmp(arguments[1], L"breakaway") == 0 && argument_count == 3) {
    return maia_breakaway(arguments[0], arguments[2]);
  }
  if (wcscmp(arguments[1], L"cpu") == 0) {
    return maia_cpu();
  }
  if (wcscmp(arguments[1], L"memory") == 0) {
    return maia_memory();
  }
  if (wcscmp(arguments[1], L"sleep") == 0) {
    return maia_sleep();
  }
  if (wcscmp(arguments[1], L"handles") == 0) {
    return maia_handles();
  }
  return 65;
}
