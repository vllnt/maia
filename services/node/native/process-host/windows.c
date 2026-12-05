#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#endif
#ifndef PSAPI_VERSION
#define PSAPI_VERSION 1
#endif

#define WIN32_LEAN_AND_MEAN
#include <windows.h>

#include "protocol.h"
#include "windows-command-line.h"

#include <jobapi2.h>
#include <processthreadsapi.h>
#include <psapi.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define MAIA_POLL_MILLISECONDS 10U
#define MAIA_SAMPLE_MILLISECONDS 1000ULL
#define MAIA_CLEANUP_MILLISECONDS 2000ULL
#define MAIA_THREAD_SHUTDOWN_MILLISECONDS 2000U
#define MAIA_TERMINATED_EXIT_CODE 137U
#define MAIA_SNAPSHOT_BYTES 168U
#define MAIA_WINDOWS_PATH_UNITS 32768U

_Static_assert(sizeof(WCHAR) == sizeof(uint16_t),
               "Windows UTF-16 units must be 16 bits");

typedef enum {
  MAIA_PHASE_AWAIT_LAUNCH,
  MAIA_PHASE_PREPARED,
  MAIA_PHASE_RUNNING,
  MAIA_PHASE_TERMINATING,
  MAIA_PHASE_FINISHING
} maia_phase;

typedef struct {
  uint64_t available;
  uint64_t cpu_milliseconds;
  uint64_t memory_bytes;
  uint64_t rss_bytes;
  uint64_t peak_rss_bytes;
  uint64_t process_count;
  uint64_t handle_count;
  uint64_t io_read_bytes;
  uint64_t io_write_bytes;
  uint64_t wall_milliseconds;
} maia_metrics;

typedef struct {
  maia_frame_parser parser;
  maia_outbound_queue outbound;
  maia_launch launch;
  maia_phase phase;
  uint8_t nonce[MAIA_NONCE_BYTES];
  bool nonce_set;
  uint32_t control_messages;
  HANDLE control_input;
  HANDLE control_output;
  HANDLE output_event;
  HANDLE output_thread;
  CRITICAL_SECTION output_lock;
  bool output_lock_initialized;
  volatile LONG output_stop;
  volatile LONG output_eof;
  volatile LONG output_failed;
  HANDLE job;
  HANDLE helper_artifact;
  HANDLE target_process;
  HANDLE target_thread;
  HANDLE target_artifact;
  HANDLE working_directory;
  HANDLE target_stdin;
  HANDLE target_stdout;
  HANDLE target_stderr;
  HANDLE input_event;
  HANDLE input_thread;
  CRITICAL_SECTION input_lock;
  bool input_lock_initialized;
  volatile LONG input_stop;
  uint8_t *pending_input;
  size_t pending_input_length;
  size_t input_in_flight;
  /* A stdin chunk waits in the parser for room in the pending input. */
  bool input_held;
  bool input_close_requested;
  bool input_broken;
  bool target_exit_observed;
  bool terminal_sent;
  bool cleanup_sent;
  bool containment_lost;
  bool output_saturated;
  bool termination_requested;
  DWORD target_exit_code;
  uint64_t helper_started_milliseconds;
  uint64_t target_started_milliseconds;
  uint64_t next_sample_milliseconds;
  uint64_t cleanup_deadline_milliseconds;
  const char *prepare_diagnostic;
  uint16_t prepare_failure_code;
} maia_host;

static uint64_t maia_monotonic_milliseconds(void) {
  return (uint64_t)GetTickCount64();
}

static uint64_t maia_monotonic_nanoseconds(void) {
  LARGE_INTEGER frequency;
  LARGE_INTEGER value;
  if (!QueryPerformanceFrequency(&frequency) || frequency.QuadPart <= 0 ||
      !QueryPerformanceCounter(&value) || value.QuadPart < 0) {
    return maia_monotonic_milliseconds() * 1000000ULL;
  }
  const uint64_t ticks = (uint64_t)value.QuadPart;
  const uint64_t units = (uint64_t)frequency.QuadPart;
  return (ticks / units) * 1000000000ULL +
         ((ticks % units) * 1000000000ULL) / units;
}

static uint64_t maia_next_sample_deadline(uint64_t previous, uint64_t now) {
  uint64_t next = previous + MAIA_SAMPLE_MILLISECONDS;
  if (next > now) {
    return next;
  }
  const uint64_t missed = (now - next) / MAIA_SAMPLE_MILLISECONDS + 1ULL;
  return next + missed * MAIA_SAMPLE_MILLISECONDS;
}

static void maia_close_handle(HANDLE *handle) {
  if (*handle != NULL && *handle != INVALID_HANDLE_VALUE) {
    (void)CloseHandle(*handle);
  }
  *handle = NULL;
}

static bool maia_atomic_true(volatile LONG *value) {
  return InterlockedCompareExchange(value, 0L, 0L) != 0L;
}

static void maia_atomic_set(volatile LONG *value) {
  (void)InterlockedExchange(value, 1L);
}

static bool maia_handle_is_pipe(HANDLE handle) {
  return handle != NULL && handle != INVALID_HANDLE_VALUE &&
         GetFileType(handle) == FILE_TYPE_PIPE;
}

static bool maia_handle_has_reparse_point(HANDLE handle) {
  FILE_ATTRIBUTE_TAG_INFO info;
  memset(&info, 0, sizeof(info));
  return !GetFileInformationByHandleEx(handle, FileAttributeTagInfo, &info,
                                       sizeof(info)) ||
         (info.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0U;
}

static HANDLE maia_open_retained_path(const WCHAR *path, bool directory) {
  const DWORD access =
      directory ? FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES | SYNCHRONIZE
                : FILE_READ_DATA | FILE_READ_ATTRIBUTES | SYNCHRONIZE;
  const DWORD share =
      directory ? FILE_SHARE_READ | FILE_SHARE_WRITE : FILE_SHARE_READ;
  const DWORD flags =
      directory ? FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT
                : FILE_FLAG_OPEN_REPARSE_POINT;
  HANDLE handle =
      CreateFileW(path, access, share, NULL, OPEN_EXISTING, flags, NULL);
  if (handle == INVALID_HANDLE_VALUE) {
    return NULL;
  }
  BY_HANDLE_FILE_INFORMATION basic;
  memset(&basic, 0, sizeof(basic));
  const bool valid =
      GetFileInformationByHandle(handle, &basic) &&
      !maia_handle_has_reparse_point(handle) && basic.nNumberOfLinks > 0U &&
      (directory ? (basic.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0U
                 : (basic.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) == 0U);
  if (!valid) {
    (void)CloseHandle(handle);
    return NULL;
  }
  return handle;
}

static bool maia_same_file(HANDLE left, HANDLE right) {
  FILE_ID_INFO left_id;
  FILE_ID_INFO right_id;
  memset(&left_id, 0, sizeof(left_id));
  memset(&right_id, 0, sizeof(right_id));
  return GetFileInformationByHandleEx(left, FileIdInfo, &left_id,
                                      sizeof(left_id)) &&
         GetFileInformationByHandleEx(right, FileIdInfo, &right_id,
                                      sizeof(right_id)) &&
         left_id.VolumeSerialNumber == right_id.VolumeSerialNumber &&
         memcmp(left_id.FileId.Identifier, right_id.FileId.Identifier,
                sizeof(left_id.FileId.Identifier)) == 0;
}

static HANDLE maia_retain_self_artifact(void) {
  WCHAR path[MAIA_WINDOWS_PATH_UNITS];
  const DWORD length =
      GetModuleFileNameW(NULL, path, (DWORD)MAIA_WINDOWS_PATH_UNITS);
  if (length == 0U || length >= MAIA_WINDOWS_PATH_UNITS) {
    return NULL;
  }
  return maia_open_retained_path(path, false);
}

static int maia_resolve_retained_path(HANDLE handle,
                                      WCHAR output[MAIA_WINDOWS_PATH_UNITS]) {
  const DWORD length =
      GetFinalPathNameByHandleW(handle, output, (DWORD)MAIA_WINDOWS_PATH_UNITS,
                                FILE_NAME_NORMALIZED | VOLUME_NAME_DOS);
  return length == 0U || length >= MAIA_WINDOWS_PATH_UNITS ? -1 : 0;
}

static bool maia_validate_target_process_image(const maia_host *host) {
  WCHAR path[MAIA_WINDOWS_PATH_UNITS];
  DWORD length = (DWORD)MAIA_WINDOWS_PATH_UNITS;
  if (!QueryFullProcessImageNameW(host->target_process, 0U, path, &length) ||
      length == 0U || length >= MAIA_WINDOWS_PATH_UNITS) {
    return false;
  }
  HANDLE image = maia_open_retained_path(path, false);
  if (image == NULL) {
    return false;
  }
  const bool same = maia_same_file(host->target_artifact, image);
  (void)CloseHandle(image);
  return same;
}

static bool maia_outbound_empty(maia_host *host) {
  EnterCriticalSection(&host->output_lock);
  const bool empty = maia_queue_empty(&host->outbound);
  LeaveCriticalSection(&host->output_lock);
  return empty;
}

static int maia_queue_message(maia_host *host, uint16_t type,
                              const uint8_t *payload, uint32_t length,
                              bool data) {
  EnterCriticalSection(&host->output_lock);
  const int result =
      maia_queue_frame(&host->outbound, type, host->nonce, payload, length,
                       data, host->launch.maximum_pending_output_bytes);
  LeaveCriticalSection(&host->output_lock);
  if (result == 0) {
    (void)SetEvent(host->output_event);
  }
  return result;
}

static int maia_queue_control(maia_host *host, uint16_t type,
                              const uint8_t *payload, uint32_t length) {
  return maia_queue_message(host, type, payload, length, false);
}

static int maia_queue_data(maia_host *host, uint16_t type,
                           const uint8_t *payload, uint32_t length) {
  return maia_queue_message(host, type, payload, length, true);
}

static int maia_queue_failure(maia_host *host, uint16_t phase, uint16_t code,
                              const char *diagnostic) {
  const size_t raw_length = strlen(diagnostic);
  const size_t length = raw_length > MAIA_MAX_DIAGNOSTIC_BYTES
                            ? MAIA_MAX_DIAGNOSTIC_BYTES
                            : raw_length;
  uint8_t payload[6U + MAIA_MAX_DIAGNOSTIC_BYTES];
  maia_write_u16(payload, phase);
  maia_write_u16(payload + 2U, code);
  maia_write_u16(payload + 4U, (uint16_t)length);
  memcpy(payload + 6U, diagnostic, length);
  if (maia_queue_control(host, MAIA_MESSAGE_FAILED, payload,
                         (uint32_t)(6U + length)) != 0) {
    return -1;
  }
  host->terminal_sent = true;
  return 0;
}

static int maia_queue_cleanup(maia_host *host, bool job_empty) {
  uint8_t payload[2];
  maia_write_u16(payload, job_empty ? 4U : 1U);
  if (maia_queue_control(host, MAIA_MESSAGE_CLEANUP, payload,
                         (uint32_t)sizeof(payload)) != 0) {
    return -1;
  }
  host->cleanup_sent = true;
  host->phase = MAIA_PHASE_FINISHING;
  return 0;
}

static int maia_queue_exit(maia_host *host) {
  uint8_t payload[8];
  maia_write_u16(payload, 1U);
  maia_write_u16(payload + 2U, 0U);
  maia_write_u32(payload + 4U, (uint32_t)host->target_exit_code);
  if (maia_queue_control(host, MAIA_MESSAGE_EXIT, payload,
                         (uint32_t)sizeof(payload)) != 0) {
    return -1;
  }
  host->terminal_sent = true;
  return 0;
}

static DWORD WINAPI maia_output_writer(void *context) {
  maia_host *host = context;
  for (;;) {
    size_t length = 0U;
    const uint8_t *bytes = NULL;
    EnterCriticalSection(&host->output_lock);
    bytes = maia_queue_head(&host->outbound, &length);
    const bool stop = maia_atomic_true(&host->output_stop);
    LeaveCriticalSection(&host->output_lock);
    if (bytes == NULL) {
      if (stop) {
        return 0U;
      }
      (void)WaitForSingleObject(host->output_event, INFINITE);
      continue;
    }
    DWORD written = 0U;
    if (!WriteFile(host->control_output, bytes, (DWORD)length, &written,
                   NULL) ||
        written == 0U) {
      maia_atomic_set(&host->output_eof);
      maia_atomic_set(&host->output_failed);
      return 1U;
    }
    EnterCriticalSection(&host->output_lock);
    const int advanced = maia_queue_advance(&host->outbound, (size_t)written);
    LeaveCriticalSection(&host->output_lock);
    if (advanced != 0) {
      maia_atomic_set(&host->output_failed);
      return 2U;
    }
  }
}

/*
 * The Node sends stdin chunks without waiting for the target to read them. A
 * chunk the pending input has no room for stays in the parser, and the frames
 * after it wait behind it, until the writer drains the input.
 */
static bool maia_input_waits(maia_host *host, const maia_frame *frame) {
  if (host->phase != MAIA_PHASE_RUNNING ||
      frame->type != MAIA_MESSAGE_STDIN_DATA ||
      !host->launch.pipe_standard_input || host->input_close_requested ||
      frame->payload_length > host->launch.maximum_data_chunk_bytes) {
    return false;
  }
  EnterCriticalSection(&host->input_lock);
  const bool waits = !host->input_broken && host->target_stdin != NULL &&
                     host->pending_input_length + host->input_in_flight +
                             frame->payload_length >
                         host->launch.maximum_pending_input_bytes;
  LeaveCriticalSection(&host->input_lock);
  return waits;
}

static DWORD WINAPI maia_input_writer(void *context) {
  maia_host *host = context;
  uint8_t in_flight[MAIA_MAX_DATA_BYTES];
  for (;;) {
    size_t length = 0U;
    bool close_input = false;
    EnterCriticalSection(&host->input_lock);
    if (maia_atomic_true(&host->input_stop)) {
      close_input = true;
    } else if (host->pending_input_length > 0U) {
      length = host->pending_input_length > MAIA_MAX_DATA_BYTES
                   ? MAIA_MAX_DATA_BYTES
                   : host->pending_input_length;
      memcpy(in_flight, host->pending_input, length);
      host->pending_input_length -= length;
      if (host->pending_input_length > 0U) {
        memmove(host->pending_input, host->pending_input + length,
                host->pending_input_length);
      }
      host->input_in_flight = length;
    } else if (host->input_close_requested) {
      close_input = true;
    }
    if (close_input) {
      maia_close_handle(&host->target_stdin);
    }
    LeaveCriticalSection(&host->input_lock);
    if (close_input) {
      return 0U;
    }
    if (length == 0U) {
      (void)WaitForSingleObject(host->input_event, INFINITE);
      continue;
    }
    size_t offset = 0U;
    bool failed = false;
    while (offset < length) {
      DWORD written = 0U;
      const DWORD requested = (DWORD)(length - offset);
      if (!WriteFile(host->target_stdin, in_flight + offset, requested,
                     &written, NULL) ||
          written == 0U) {
        failed = true;
        break;
      }
      offset += (size_t)written;
    }
    EnterCriticalSection(&host->input_lock);
    host->input_in_flight = 0U;
    if (failed) {
      host->input_broken = true;
      maia_close_handle(&host->target_stdin);
    }
    LeaveCriticalSection(&host->input_lock);
    if (failed) {
      return 1U;
    }
  }
}

static int maia_make_pipe(HANDLE *read_handle, HANDLE *write_handle) {
  SECURITY_ATTRIBUTES security;
  memset(&security, 0, sizeof(security));
  security.nLength = (DWORD)sizeof(security);
  security.bInheritHandle = TRUE;
  if (!CreatePipe(read_handle, write_handle, &security, 0U)) {
    *read_handle = NULL;
    *write_handle = NULL;
    return -1;
  }
  return 0;
}

static int maia_job_limits(maia_host *host) {
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits;
  memset(&limits, 0, sizeof(limits));
  limits.BasicLimitInformation.LimitFlags =
      JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_ACTIVE_PROCESS |
      JOB_OBJECT_LIMIT_JOB_MEMORY | JOB_OBJECT_LIMIT_JOB_TIME |
      JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION;
  limits.BasicLimitInformation.ActiveProcessLimit =
      host->launch.maximum_process_count;
  limits.BasicLimitInformation.PerJobUserTimeLimit.QuadPart =
      (LONGLONG)(host->launch.maximum_cpu_milliseconds * 10000ULL);
  limits.JobMemoryLimit = (SIZE_T)host->launch.maximum_memory_bytes;
  if (!SetInformationJobObject(host->job, JobObjectExtendedLimitInformation,
                               &limits, (DWORD)sizeof(limits))) {
    return -1;
  }
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION observed;
  memset(&observed, 0, sizeof(observed));
  if (!QueryInformationJobObject(host->job, JobObjectExtendedLimitInformation,
                                 &observed, (DWORD)sizeof(observed), NULL)) {
    return -1;
  }
  const DWORD required =
      JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_ACTIVE_PROCESS |
      JOB_OBJECT_LIMIT_JOB_MEMORY | JOB_OBJECT_LIMIT_JOB_TIME;
  const DWORD breakaway =
      JOB_OBJECT_LIMIT_BREAKAWAY_OK | JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK;
  return (observed.BasicLimitInformation.LimitFlags & required) == required &&
                 (observed.BasicLimitInformation.LimitFlags & breakaway) == 0U
             ? 0
             : -1;
}

static int maia_start_input_writer(maia_host *host) {
  if (!host->launch.pipe_standard_input) {
    return 0;
  }
  host->input_event = CreateEventW(NULL, FALSE, FALSE, NULL);
  if (host->input_event == NULL) {
    return -1;
  }
  host->input_thread =
      CreateThread(NULL, 0U, maia_input_writer, host, 0U, NULL);
  return host->input_thread == NULL ? -1 : 0;
}

static int maia_spawn_target(maia_host *host) {
  maia_windows_text executable = {0};
  maia_windows_text directory = {0};
  maia_windows_text command = {0};
  maia_windows_text environment = {0};
  HANDLE input_read = NULL;
  HANDLE output_write = NULL;
  HANDLE error_write = NULL;
  HANDLE null_input = NULL;
  LPPROC_THREAD_ATTRIBUTE_LIST attributes = NULL;
  bool attributes_initialized = false;
  SIZE_T attributes_size = 0U;
  WCHAR resolved_executable[MAIA_WINDOWS_PATH_UNITS];
  WCHAR resolved_directory[MAIA_WINDOWS_PATH_UNITS];
  PROCESS_INFORMATION process;
  STARTUPINFOEXW startup;
  memset(&process, 0, sizeof(process));
  memset(&startup, 0, sizeof(startup));
  startup.StartupInfo.cb = (DWORD)sizeof(startup);

  if (maia_windows_path(host->launch.executable, &executable) != 0 ||
      maia_windows_path(host->launch.working_directory, &directory) != 0 ||
      maia_windows_command_line(&host->launch, &command) != 0 ||
      maia_windows_environment_block(&host->launch, &environment) != 0) {
    host->prepare_diagnostic = "windows_text_invalid";
    goto failed;
  }
  host->target_artifact = maia_open_retained_path(
      (const WCHAR *)(const void *)executable.units, false);
  host->working_directory = maia_open_retained_path(
      (const WCHAR *)(const void *)directory.units, true);
  if (host->target_artifact == NULL || host->working_directory == NULL) {
    host->prepare_diagnostic = "target_identity_invalid";
    goto failed;
  }
  if (maia_resolve_retained_path(host->target_artifact, resolved_executable) !=
          0 ||
      maia_resolve_retained_path(host->working_directory, resolved_directory) !=
          0) {
    host->prepare_diagnostic = "target_path_resolution_failed";
    goto failed;
  }
  if (maia_make_pipe(&host->target_stdout, &output_write) != 0 ||
      maia_make_pipe(&host->target_stderr, &error_write) != 0 ||
      !SetHandleInformation(host->target_stdout, HANDLE_FLAG_INHERIT, 0U) ||
      !SetHandleInformation(host->target_stderr, HANDLE_FLAG_INHERIT, 0U)) {
    host->prepare_diagnostic = "output_pipe_failed";
    goto failed;
  }
  if (host->launch.pipe_standard_input) {
    if (maia_make_pipe(&input_read, &host->target_stdin) != 0 ||
        !SetHandleInformation(host->target_stdin, HANDLE_FLAG_INHERIT, 0U)) {
      host->prepare_diagnostic = "input_pipe_failed";
      goto failed;
    }
  } else {
    SECURITY_ATTRIBUTES security;
    memset(&security, 0, sizeof(security));
    security.nLength = (DWORD)sizeof(security);
    security.bInheritHandle = TRUE;
    null_input =
        CreateFileW(L"NUL", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE,
                    &security, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
    if (null_input == INVALID_HANDLE_VALUE) {
      null_input = NULL;
      host->prepare_diagnostic = "null_input_failed";
      goto failed;
    }
  }
  HANDLE inherited[3];
  inherited[0] = host->launch.pipe_standard_input ? input_read : null_input;
  inherited[1] = output_write;
  inherited[2] = error_write;
  (void)InitializeProcThreadAttributeList(NULL, 1U, 0U, &attributes_size);
  if (GetLastError() != ERROR_INSUFFICIENT_BUFFER || attributes_size == 0U) {
    host->prepare_diagnostic = "handle_allowlist_size_failed";
    goto failed;
  }
  attributes = malloc(attributes_size);
  if (attributes == NULL || !InitializeProcThreadAttributeList(
                                attributes, 1U, 0U, &attributes_size)) {
    host->prepare_diagnostic = "handle_allowlist_failed";
    goto failed;
  }
  attributes_initialized = true;
  if (!UpdateProcThreadAttribute(attributes, 0U,
                                 PROC_THREAD_ATTRIBUTE_HANDLE_LIST, inherited,
                                 sizeof(inherited), NULL, NULL)) {
    host->prepare_diagnostic = "handle_allowlist_failed";
    goto failed;
  }
  startup.lpAttributeList = attributes;
  startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
  startup.StartupInfo.hStdInput = inherited[0];
  startup.StartupInfo.hStdOutput = inherited[1];
  startup.StartupInfo.hStdError = inherited[2];
  host->job = CreateJobObjectW(NULL, NULL);
  if (host->job == NULL || maia_job_limits(host) != 0) {
    host->prepare_failure_code = 2U;
    host->prepare_diagnostic = "job_limits_unavailable";
    goto failed;
  }
  const DWORD creation_flags = CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT |
                               EXTENDED_STARTUPINFO_PRESENT;
  if (!CreateProcessW(resolved_executable, (WCHAR *)(void *)command.units, NULL,
                      NULL, TRUE, creation_flags, environment.units,
                      resolved_directory, &startup.StartupInfo, &process)) {
    host->prepare_diagnostic = "create_process_failed";
    goto failed;
  }
  host->target_process = process.hProcess;
  host->target_thread = process.hThread;
  process.hProcess = NULL;
  process.hThread = NULL;
  if (!AssignProcessToJobObject(host->job, host->target_process)) {
    host->prepare_diagnostic = "job_assignment_failed";
    goto spawned_failed;
  }
  BOOL in_job = FALSE;
  if (!IsProcessInJob(host->target_process, host->job, &in_job) ||
      in_job == FALSE || !maia_validate_target_process_image(host)) {
    host->prepare_diagnostic = "target_identity_changed";
    goto spawned_failed;
  }
  maia_close_handle(&input_read);
  maia_close_handle(&output_write);
  maia_close_handle(&error_write);
  maia_close_handle(&null_input);
  DeleteProcThreadAttributeList(attributes);
  attributes_initialized = false;
  free(attributes);
  maia_windows_text_destroy(&environment);
  maia_windows_text_destroy(&command);
  maia_windows_text_destroy(&directory);
  maia_windows_text_destroy(&executable);
  return maia_start_input_writer(host);

spawned_failed:
  (void)TerminateProcess(host->target_process, MAIA_TERMINATED_EXIT_CODE);
  (void)WaitForSingleObject(host->target_process,
                            MAIA_THREAD_SHUTDOWN_MILLISECONDS);
failed:
  if (attributes_initialized) {
    DeleteProcThreadAttributeList(attributes);
  }
  free(attributes);
  maia_close_handle(&process.hThread);
  maia_close_handle(&process.hProcess);
  maia_close_handle(&input_read);
  maia_close_handle(&output_write);
  maia_close_handle(&error_write);
  maia_close_handle(&null_input);
  maia_close_handle(&host->target_stdin);
  maia_close_handle(&host->target_stdout);
  maia_close_handle(&host->target_stderr);
  maia_close_handle(&host->target_thread);
  maia_close_handle(&host->target_process);
  maia_windows_text_destroy(&environment);
  maia_windows_text_destroy(&command);
  maia_windows_text_destroy(&directory);
  maia_windows_text_destroy(&executable);
  return -1;
}

static int maia_prepare(maia_host *host, const maia_frame *frame) {
  host->prepare_failure_code = 3U;
  if (maia_parse_launch(frame->payload, frame->payload_length,
                        MAIA_TARGET_WIN32_X64, MAIA_TIER_HARD_CONTAINMENT,
                        &host->launch) != 0) {
    host->prepare_diagnostic = "launch_invalid";
    return -1;
  }
  host->pending_input = malloc(host->launch.maximum_pending_input_bytes);
  if (host->pending_input == NULL) {
    host->prepare_failure_code = 6U;
    host->prepare_diagnostic = "input_allocation_failed";
    return -1;
  }
  if (maia_spawn_target(host) != 0) {
    if (host->prepare_diagnostic == NULL) {
      host->prepare_diagnostic = "target_spawn_failed";
    }
    return -1;
  }
  host->phase = MAIA_PHASE_PREPARED;
  uint8_t payload[44];
  maia_write_u16(payload, MAIA_TARGET_WIN32_X64);
  maia_write_u16(payload + 2U, MAIA_TIER_HARD_CONTAINMENT);
  maia_write_u64(payload + 4U, MAIA_WINDOWS_CAPABILITY_BITMAP);
  if (maia_prepared_receipt(host->nonce, frame->payload, frame->payload_length,
                            payload + 12U) != 0 ||
      maia_queue_control(host, MAIA_MESSAGE_PREPARED, payload,
                         (uint32_t)sizeof(payload)) != 0) {
    host->prepare_failure_code = 1U;
    host->prepare_diagnostic = "prepared_receipt_failed";
    return -1;
  }
  return 0;
}

static void maia_stop_input(maia_host *host) {
  if (host->input_thread != NULL) {
    maia_atomic_set(&host->input_stop);
    (void)SetEvent(host->input_event);
  }
}

static void maia_terminate(maia_host *host) {
  if (!host->termination_requested && host->job != NULL) {
    host->termination_requested = true;
    (void)TerminateJobObject(host->job, MAIA_TERMINATED_EXIT_CODE);
  }
  maia_stop_input(host);
  host->phase = MAIA_PHASE_TERMINATING;
  host->cleanup_deadline_milliseconds =
      maia_monotonic_milliseconds() + MAIA_CLEANUP_MILLISECONDS;
}

static int maia_start(maia_host *host) {
  BOOL in_job = FALSE;
  if (!IsProcessInJob(host->target_process, host->job, &in_job) ||
      in_job == FALSE || !maia_validate_target_process_image(host) ||
      ResumeThread(host->target_thread) == (DWORD)-1) {
    host->prepare_diagnostic = "target_start_validation_failed";
    return -1;
  }
  host->target_started_milliseconds = maia_monotonic_milliseconds();
  host->next_sample_milliseconds = host->target_started_milliseconds;
  uint8_t payload[10];
  maia_write_u64(payload, maia_monotonic_nanoseconds());
  maia_write_u16(payload + 8U, 0U);
  if (maia_queue_control(host, MAIA_MESSAGE_STARTED, payload,
                         (uint32_t)sizeof(payload)) != 0) {
    return -1;
  }
  host->phase = MAIA_PHASE_RUNNING;
  return 0;
}

static int maia_append_input(maia_host *host, const maia_frame *frame) {
  if (frame->payload_length == 0U ||
      frame->payload_length > host->launch.maximum_data_chunk_bytes) {
    return -1;
  }
  EnterCriticalSection(&host->input_lock);
  const size_t total = host->pending_input_length + host->input_in_flight;
  if (host->input_broken || host->target_stdin == NULL ||
      total + frame->payload_length >
          host->launch.maximum_pending_input_bytes) {
    LeaveCriticalSection(&host->input_lock);
    return -1;
  }
  memcpy(host->pending_input + host->pending_input_length, frame->payload,
         frame->payload_length);
  host->pending_input_length += frame->payload_length;
  LeaveCriticalSection(&host->input_lock);
  (void)SetEvent(host->input_event);
  return 0;
}

static int maia_close_input(maia_host *host) {
  EnterCriticalSection(&host->input_lock);
  if (host->input_close_requested) {
    LeaveCriticalSection(&host->input_lock);
    return -1;
  }
  host->input_close_requested = true;
  LeaveCriticalSection(&host->input_lock);
  (void)SetEvent(host->input_event);
  return 0;
}

static int maia_handle_frame(maia_host *host, const maia_frame *frame) {
  host->control_messages += frame->type == MAIA_MESSAGE_STDIN_DATA ? 0U : 1U;
  if (host->control_messages > MAIA_MAX_CONTROL_MESSAGES ||
      (host->nonce_set &&
       memcmp(host->nonce, frame->nonce, MAIA_NONCE_BYTES) != 0)) {
    return -1;
  }
  if (!host->nonce_set) {
    if (frame->type != MAIA_MESSAGE_LAUNCH) {
      return -1;
    }
    memcpy(host->nonce, frame->nonce, MAIA_NONCE_BYTES);
    host->nonce_set = true;
  }
  switch (host->phase) {
  case MAIA_PHASE_AWAIT_LAUNCH:
    return frame->type == MAIA_MESSAGE_LAUNCH ? maia_prepare(host, frame) : -1;
  case MAIA_PHASE_PREPARED:
    if (frame->type == MAIA_MESSAGE_START && frame->payload_length == 0U) {
      return maia_start(host);
    }
    if (frame->type == MAIA_MESSAGE_TERMINATE && frame->payload_length == 2U) {
      maia_terminate(host);
      return 0;
    }
    return -1;
  case MAIA_PHASE_RUNNING:
    if (frame->type == MAIA_MESSAGE_STDIN_DATA &&
        host->launch.pipe_standard_input && !host->input_close_requested) {
      return maia_append_input(host, frame);
    }
    if (frame->type == MAIA_MESSAGE_STDIN_CLOSE &&
        frame->payload_length == 0U && host->launch.pipe_standard_input) {
      return maia_close_input(host);
    }
    if (frame->type == MAIA_MESSAGE_TERMINATE && frame->payload_length == 2U) {
      maia_terminate(host);
      return 0;
    }
    return -1;
  case MAIA_PHASE_TERMINATING:
    return frame->type == MAIA_MESSAGE_TERMINATE && frame->payload_length == 2U
               ? 0
               : -1;
  case MAIA_PHASE_FINISHING:
    return -1;
  }
  return -1;
}

static int maia_protocol_failure(maia_host *host) {
  if (host->phase != MAIA_PHASE_FINISHING) {
    maia_terminate(host);
  }
  if (host->nonce_set && !host->terminal_sent) {
    if (host->prepare_diagnostic != NULL) {
      return maia_queue_failure(host, 3U, host->prepare_failure_code,
                                host->prepare_diagnostic);
    }
    return maia_queue_failure(host, 4U, 5U, "protocol_invalid");
  }
  return -1;
}

static int maia_handle_control_frames(maia_host *host) {
  maia_frame frame;
  for (;;) {
    const int parsed = maia_parser_next(&host->parser, &frame);
    host->input_held = parsed > 0 && maia_input_waits(host, &frame);
    if (parsed == 0 || host->input_held) {
      return 0;
    }
    if (parsed < 0 || maia_handle_frame(host, &frame) != 0) {
      return maia_protocol_failure(host);
    }
    maia_parser_consume(&host->parser, &frame);
  }
}

static int maia_read_control(maia_host *host, bool *control_eof) {
  DWORD available = 0U;
  if (!PeekNamedPipe(host->control_input, NULL, 0U, NULL, &available, NULL)) {
    const DWORD error = GetLastError();
    if (error == ERROR_BROKEN_PIPE || error == ERROR_HANDLE_EOF) {
      *control_eof = true;
      if (host->phase == MAIA_PHASE_AWAIT_LAUNCH) {
        host->phase = MAIA_PHASE_FINISHING;
      } else if (host->phase != MAIA_PHASE_FINISHING) {
        maia_terminate(host);
      }
      return 0;
    }
    return -1;
  }
  if (available == 0U) {
    return 0;
  }
  const size_t capacity = sizeof(host->parser.bytes) - host->parser.length;
  if (capacity == 0U) {
    return maia_protocol_failure(host);
  }
  const DWORD requested =
      available < (DWORD)capacity ? available : (DWORD)capacity;
  uint8_t buffer[MAIA_FRAME_HEADER_BYTES + MAIA_MAX_PAYLOAD_BYTES];
  DWORD bytes = 0U;
  if (!ReadFile(host->control_input, buffer, requested, &bytes, NULL) ||
      bytes == 0U ||
      maia_parser_append(&host->parser, buffer, (size_t)bytes) != 0) {
    return -1;
  }
  return maia_handle_control_frames(host);
}

static int maia_read_target_output(maia_host *host, HANDLE *pipe,
                                   uint16_t message_type) {
  if (*pipe == NULL) {
    return 0;
  }
  DWORD available = 0U;
  if (!PeekNamedPipe(*pipe, NULL, 0U, NULL, &available, NULL)) {
    const DWORD error = GetLastError();
    if (error == ERROR_BROKEN_PIPE || error == ERROR_HANDLE_EOF) {
      maia_close_handle(pipe);
      return 0;
    }
    return -1;
  }
  if (available == 0U) {
    return 0;
  }
  uint8_t buffer[MAIA_MAX_DATA_BYTES];
  const DWORD maximum = host->launch.maximum_data_chunk_bytes;
  const DWORD requested = available < maximum ? available : maximum;
  DWORD bytes = 0U;
  if (!ReadFile(*pipe, buffer, requested, &bytes, NULL)) {
    const DWORD error = GetLastError();
    if (error == ERROR_BROKEN_PIPE || error == ERROR_HANDLE_EOF) {
      maia_close_handle(pipe);
      return 0;
    }
    return -1;
  }
  if (bytes == 0U || host->output_saturated) {
    return 0;
  }
  if (maia_queue_data(host, message_type, buffer, bytes) != 0) {
    host->output_saturated = true;
    if (!host->terminal_sent) {
      (void)maia_queue_failure(host, 5U, 6U, "output_saturated");
    }
    maia_terminate(host);
  }
  return 0;
}

static uint64_t maia_filetime_units(FILETIME value) {
  ULARGE_INTEGER integer;
  integer.LowPart = value.dwLowDateTime;
  integer.HighPart = value.dwHighDateTime;
  return integer.QuadPart;
}

static maia_metrics maia_target_metrics(maia_host *host, uint64_t now) {
  maia_metrics metrics;
  memset(&metrics, 0, sizeof(metrics));
  JOBOBJECT_BASIC_AND_IO_ACCOUNTING_INFORMATION accounting;
  memset(&accounting, 0, sizeof(accounting));
  if (QueryInformationJobObject(host->job,
                                JobObjectBasicAndIoAccountingInformation,
                                &accounting, (DWORD)sizeof(accounting), NULL)) {
    const uint64_t user =
        accounting.BasicInfo.TotalUserTime.QuadPart < 0
            ? 0U
            : (uint64_t)accounting.BasicInfo.TotalUserTime.QuadPart;
    const uint64_t kernel =
        accounting.BasicInfo.TotalKernelTime.QuadPart < 0
            ? 0U
            : (uint64_t)accounting.BasicInfo.TotalKernelTime.QuadPart;
    metrics.cpu_milliseconds = (user + kernel) / 10000ULL;
    metrics.process_count = accounting.BasicInfo.ActiveProcesses;
    metrics.io_read_bytes = accounting.IoInfo.ReadTransferCount;
    metrics.io_write_bytes = accounting.IoInfo.WriteTransferCount;
    metrics.available |= 1ULL | 16ULL | 64ULL | 128ULL;
  }
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION extended;
  memset(&extended, 0, sizeof(extended));
  if (QueryInformationJobObject(host->job, JobObjectExtendedLimitInformation,
                                &extended, (DWORD)sizeof(extended), NULL)) {
    metrics.memory_bytes = (uint64_t)extended.PeakJobMemoryUsed;
    metrics.available |= 2ULL;
  }
  metrics.wall_milliseconds = now - host->target_started_milliseconds;
  metrics.available |= 256ULL;
  return metrics;
}

static maia_metrics maia_host_metrics(const maia_host *host, uint64_t now) {
  maia_metrics metrics;
  memset(&metrics, 0, sizeof(metrics));
  const HANDLE process = GetCurrentProcess();
  FILETIME creation;
  FILETIME exit;
  FILETIME kernel;
  FILETIME user;
  if (GetProcessTimes(process, &creation, &exit, &kernel, &user)) {
    metrics.cpu_milliseconds =
        (maia_filetime_units(user) + maia_filetime_units(kernel)) / 10000ULL;
    metrics.available |= 1ULL;
  }
  PROCESS_MEMORY_COUNTERS_EX memory;
  memset(&memory, 0, sizeof(memory));
  memory.cb = (DWORD)sizeof(memory);
  if (GetProcessMemoryInfo(process, (PROCESS_MEMORY_COUNTERS *)&memory,
                           (DWORD)sizeof(memory))) {
    metrics.memory_bytes = (uint64_t)memory.PrivateUsage;
    metrics.rss_bytes = (uint64_t)memory.WorkingSetSize;
    metrics.peak_rss_bytes = (uint64_t)memory.PeakWorkingSetSize;
    metrics.available |= 2ULL | 4ULL | 8ULL;
  }
  DWORD handles = 0U;
  if (GetProcessHandleCount(process, &handles)) {
    metrics.handle_count = handles;
    metrics.available |= 32ULL;
  }
  IO_COUNTERS io;
  memset(&io, 0, sizeof(io));
  if (GetProcessIoCounters(process, &io)) {
    metrics.io_read_bytes = io.ReadTransferCount;
    metrics.io_write_bytes = io.WriteTransferCount;
    metrics.available |= 64ULL | 128ULL;
  }
  metrics.process_count = 1U;
  metrics.wall_milliseconds = now - host->helper_started_milliseconds;
  metrics.available |= 16ULL | 256ULL;
  return metrics;
}

static void maia_write_metrics(uint8_t *payload, const maia_metrics *metrics) {
  maia_write_u64(payload, metrics->available);
  const uint64_t values[9] = {
      metrics->cpu_milliseconds,  metrics->memory_bytes,
      metrics->rss_bytes,         metrics->peak_rss_bytes,
      metrics->process_count,     metrics->handle_count,
      metrics->io_read_bytes,     metrics->io_write_bytes,
      metrics->wall_milliseconds,
  };
  for (size_t index = 0U; index < 9U; index += 1U) {
    maia_write_u64(payload + 8U + index * 8U,
                   (metrics->available & (1ULL << index)) != 0U ? values[index]
                                                                : 1U);
  }
}

static int maia_queue_snapshot(maia_host *host, uint64_t now) {
  uint8_t payload[MAIA_SNAPSHOT_BYTES];
  const maia_metrics target = maia_target_metrics(host, now);
  const maia_metrics helper = maia_host_metrics(host, now);
  maia_write_u64(payload, MAIA_WINDOWS_CAPABILITY_BITMAP);
  maia_write_metrics(payload + 8U, &target);
  maia_write_metrics(payload + 88U, &helper);
  return maia_queue_control(host, MAIA_MESSAGE_SNAPSHOT, payload,
                            (uint32_t)sizeof(payload));
}

static void maia_observe_target_exit(maia_host *host) {
  if (host->target_process == NULL || host->target_exit_observed ||
      WaitForSingleObject(host->target_process, 0U) != WAIT_OBJECT_0) {
    return;
  }
  DWORD code = 0U;
  if (!GetExitCodeProcess(host->target_process, &code)) {
    host->containment_lost = true;
    if (!host->terminal_sent) {
      (void)maia_queue_failure(host, 5U, 1U, "exit_status_unavailable");
    }
  } else {
    host->target_exit_code = code;
    host->target_exit_observed = true;
    if (!host->terminal_sent) {
      (void)maia_queue_exit(host);
    }
  }
  if (host->phase != MAIA_PHASE_TERMINATING) {
    maia_terminate(host);
  }
}

static bool maia_job_active_processes(maia_host *host, DWORD *active) {
  JOBOBJECT_BASIC_ACCOUNTING_INFORMATION accounting;
  memset(&accounting, 0, sizeof(accounting));
  if (host->job == NULL || !QueryInformationJobObject(
                               host->job, JobObjectBasicAccountingInformation,
                               &accounting, (DWORD)sizeof(accounting), NULL)) {
    return false;
  }
  *active = accounting.ActiveProcesses;
  return true;
}

static void maia_evaluate_cleanup(maia_host *host, uint64_t now) {
  if (host->phase != MAIA_PHASE_TERMINATING || host->cleanup_sent) {
    return;
  }
  DWORD active = 0U;
  const bool observed = maia_job_active_processes(host, &active);
  if (!observed && host->job != NULL) {
    host->containment_lost = true;
  }
  if ((host->job == NULL || (observed && active == 0U)) &&
      host->target_stdout == NULL && host->target_stderr == NULL &&
      host->terminal_sent) {
    (void)maia_queue_cleanup(host,
                             host->job != NULL && !host->containment_lost);
  } else if (now >= host->cleanup_deadline_milliseconds) {
    host->containment_lost = true;
    maia_close_handle(&host->target_stdout);
    maia_close_handle(&host->target_stderr);
    if (!host->terminal_sent) {
      (void)maia_queue_failure(host, 1U, 1U, "cleanup_deadline_exceeded");
    }
    (void)maia_queue_cleanup(host, false);
  }
}

static int maia_event_loop(maia_host *host) {
  bool control_eof = false;
  for (;;) {
    if (maia_atomic_true(&host->output_failed)) {
      control_eof = true;
      if (host->phase != MAIA_PHASE_AWAIT_LAUNCH &&
          host->phase != MAIA_PHASE_FINISHING) {
        maia_terminate(host);
      }
    }
    /* A chunk held for room in the pending input goes once the writer drains. */
    if (!control_eof && host->input_held &&
        maia_handle_control_frames(host) != 0) {
      (void)maia_protocol_failure(host);
    }
    /* A full parser stops the reads, so the Node's writes wait in the pipe. */
    if (!control_eof && host->phase != MAIA_PHASE_FINISHING &&
        host->parser.length < sizeof(host->parser.bytes)) {
      if (maia_read_control(host, &control_eof) != 0) {
        (void)maia_protocol_failure(host);
      }
    }
    if (maia_read_target_output(host, &host->target_stdout,
                                MAIA_MESSAGE_STDOUT_DATA) != 0 ||
        maia_read_target_output(host, &host->target_stderr,
                                MAIA_MESSAGE_STDERR_DATA) != 0) {
      if (!host->terminal_sent) {
        (void)maia_queue_failure(host, 5U, 1U, "target_output_failed");
      }
      maia_terminate(host);
    }
    maia_observe_target_exit(host);
    const uint64_t now = maia_monotonic_milliseconds();
    if (host->phase == MAIA_PHASE_RUNNING) {
      if (now >= host->next_sample_milliseconds) {
        if (maia_queue_snapshot(host, now) != 0) {
          if (!host->terminal_sent) {
            (void)maia_queue_failure(host, 5U, 6U, "snapshot_saturated");
          }
          maia_terminate(host);
        }
        host->next_sample_milliseconds =
            maia_next_sample_deadline(host->next_sample_milliseconds, now);
      }
      if (now - host->target_started_milliseconds >=
          host->launch.maximum_wall_milliseconds) {
        maia_terminate(host);
      }
    }
    maia_evaluate_cleanup(host, now);
    if (host->phase == MAIA_PHASE_FINISHING &&
        (control_eof || maia_atomic_true(&host->output_eof) ||
         maia_outbound_empty(host))) {
      return host->containment_lost ? 2 : 0;
    }
    if (host->phase == MAIA_PHASE_AWAIT_LAUNCH && control_eof) {
      return 0;
    }
    Sleep(MAIA_POLL_MILLISECONDS);
  }
}

static void maia_join_thread(HANDLE *thread, volatile LONG *stop,
                             HANDLE event) {
  if (*thread == NULL) {
    return;
  }
  maia_atomic_set(stop);
  if (event != NULL) {
    (void)SetEvent(event);
  }
  DWORD result =
      WaitForSingleObject(*thread, MAIA_THREAD_SHUTDOWN_MILLISECONDS);
  if (result == WAIT_TIMEOUT) {
    (void)CancelSynchronousIo(*thread);
    result = WaitForSingleObject(*thread, MAIA_THREAD_SHUTDOWN_MILLISECONDS);
  }
  if (result != WAIT_OBJECT_0) {
    (void)TerminateProcess(GetCurrentProcess(), MAIA_TERMINATED_EXIT_CODE);
    ExitProcess(MAIA_TERMINATED_EXIT_CODE);
  }
  maia_close_handle(thread);
}

static void maia_host_destroy(maia_host *host) {
  if (host->job != NULL) {
    (void)TerminateJobObject(host->job, MAIA_TERMINATED_EXIT_CODE);
  }
  maia_join_thread(&host->input_thread, &host->input_stop, host->input_event);
  maia_close_handle(&host->target_stdin);
  maia_close_handle(&host->target_stdout);
  maia_close_handle(&host->target_stderr);
  maia_close_handle(&host->target_thread);
  maia_close_handle(&host->target_process);
  maia_close_handle(&host->job);
  maia_close_handle(&host->helper_artifact);
  maia_close_handle(&host->target_artifact);
  maia_close_handle(&host->working_directory);
  maia_close_handle(&host->input_event);
  maia_join_thread(&host->output_thread, &host->output_stop,
                   host->output_event);
  maia_close_handle(&host->output_event);
  maia_close_handle(&host->control_input);
  maia_close_handle(&host->control_output);
  free(host->pending_input);
  maia_launch_destroy(&host->launch);
  maia_queue_destroy(&host->outbound);
  if (host->input_lock_initialized) {
    DeleteCriticalSection(&host->input_lock);
  }
  if (host->output_lock_initialized) {
    DeleteCriticalSection(&host->output_lock);
  }
}

static int maia_prepare_helper(maia_host *host) {
  memset(host, 0, sizeof(*host));
  host->phase = MAIA_PHASE_AWAIT_LAUNCH;
  host->helper_started_milliseconds = maia_monotonic_milliseconds();
  host->control_input = GetStdHandle(STD_INPUT_HANDLE);
  host->control_output = GetStdHandle(STD_OUTPUT_HANDLE);
  if (!maia_handle_is_pipe(host->control_input) ||
      !maia_handle_is_pipe(host->control_output)) {
    return 71;
  }
  InitializeCriticalSection(&host->output_lock);
  host->output_lock_initialized = true;
  InitializeCriticalSection(&host->input_lock);
  host->input_lock_initialized = true;
  host->output_event = CreateEventW(NULL, FALSE, FALSE, NULL);
  if (host->output_event == NULL) {
    return 72;
  }
  host->output_thread =
      CreateThread(NULL, 0U, maia_output_writer, host, 0U, NULL);
  if (host->output_thread == NULL) {
    return 73;
  }
  host->helper_artifact = maia_retain_self_artifact();
  if (host->helper_artifact == NULL) {
    return 74;
  }
  (void)SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX |
                     SEM_NOOPENFILEERRORBOX);
  HANDLE error = GetStdHandle(STD_ERROR_HANDLE);
  if (error != NULL && error != INVALID_HANDLE_VALUE &&
      error != host->control_input && error != host->control_output) {
    (void)CloseHandle(error);
    (void)SetStdHandle(STD_ERROR_HANDLE, NULL);
  }
  return 0;
}

int main(void) {
#if !defined(_WIN32) || !defined(_M_X64)
  return 78;
#else
  maia_host *host = calloc(1U, sizeof(*host));
  if (host == NULL) {
    return 70;
  }
  const int preparation = maia_prepare_helper(host);
  if (preparation != 0) {
    maia_host_destroy(host);
    free(host);
    return preparation;
  }
  const int result = maia_event_loop(host);
  maia_host_destroy(host);
  free(host);
  return result;
#endif
}
