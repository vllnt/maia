#define _GNU_SOURCE
#include "../protocol.h"

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/landlock.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stddef.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

/*
 * Drives the real Linux process host over its control protocol, one scenario
 * per run: `linux-host-driver <helper> <target> <scenario> <work-directory>`.
 * Run it inside a delegated cgroup (systemd-run --user -p Delegate=yes
 * -p DelegateSubgroup=driver), except `no-delegation`. Each scenario checks
 * the frames the helper sends, that every process of the tree is gone, and
 * that the helper removed its tree cgroup. Exit 0 means the scenario held.
 * `linux-host-driver landlock-abi` prints the kernel's Landlock ABI version.
 */

#define DRIVER_TIMEOUT_MILLISECONDS 15000
#define PROOF_LINUX_CGROUP_EMPTY 3U

typedef struct {
  pid_t helper;
  int control;
  int events;
  uint8_t nonce[MAIA_NONCE_BYTES];
  uint8_t buffer[MAIA_FRAME_HEADER_BYTES + MAIA_MAX_PAYLOAD_BYTES];
  size_t length;
  char stdout_text[4096];
  size_t stdout_length;
  /* Every stdout byte received, kept or not. */
  size_t stdout_bytes;
  /* An output frame arrived after the exit or failed frame. */
  bool output_after_terminal;
  uint16_t prepared_target;
  uint16_t prepared_tier;
  bool started;
  bool exited;
  uint16_t exit_kind;
  uint16_t exit_signal;
  uint32_t exit_code;
  bool failed;
  char failure[MAIA_MAX_DIAGNOSTIC_BYTES + 1U];
  bool cleaned;
  uint16_t proof;
} driver;

typedef struct {
  uint64_t cpu_milliseconds;
  uint64_t memory_bytes;
  uint32_t processes;
  uint64_t wall_milliseconds;
  bool pipe_input;
  /* 0 keeps the default of 16 KiB. */
  uint32_t chunk_bytes;
} limits;

static int fail(const char *message) {
  (void)fprintf(stderr, "FAIL: %s\n", message);
  return 1;
}

static uint64_t now_milliseconds(void) {
  struct timespec value;
  (void)clock_gettime(CLOCK_MONOTONIC, &value);
  return (uint64_t)value.tv_sec * 1000ULL + (uint64_t)value.tv_nsec / 1000000ULL;
}

static void put_u16(uint8_t *bytes, size_t *length, uint16_t value) {
  maia_write_u16(bytes + *length, value);
  *length += 2U;
}

static void put_u32(uint8_t *bytes, size_t *length, uint32_t value) {
  maia_write_u32(bytes + *length, value);
  *length += 4U;
}

static void put_u64(uint8_t *bytes, size_t *length, uint64_t value) {
  maia_write_u64(bytes + *length, value);
  *length += 8U;
}

static void put_string(uint8_t *bytes, size_t *length, const char *text,
                       bool short_length) {
  const size_t size = strlen(text);
  if (short_length) {
    put_u16(bytes, length, (uint16_t)size);
  } else {
    put_u32(bytes, length, (uint32_t)size);
  }
  memcpy(bytes + *length, text, size);
  *length += size;
}

static int send_frame(driver *state, uint16_t type, const uint8_t *payload,
                      size_t payload_length) {
  uint8_t frame[MAIA_FRAME_HEADER_BYTES + 4096U];
  if (payload_length > 4096U) {
    return -1;
  }
  memcpy(frame, "MAIAPH03", 8U);
  maia_write_u16(frame + 8U, MAIA_PROTOCOL_VERSION);
  maia_write_u16(frame + 10U, type);
  maia_write_u32(frame + 12U, (uint32_t)payload_length);
  memcpy(frame + 16U, state->nonce, MAIA_NONCE_BYTES);
  if (payload_length > 0U) {
    memcpy(frame + MAIA_FRAME_HEADER_BYTES, payload, payload_length);
  }
  const size_t total = MAIA_FRAME_HEADER_BYTES + payload_length;
  return write(state->control, frame, total) == (ssize_t)total ? 0 : -1;
}

/* The helper accepts launches for its own architecture only. */
#if defined(__aarch64__)
#define DRIVER_TARGET MAIA_TARGET_LINUX_ARM64
#else
#define DRIVER_TARGET MAIA_TARGET_LINUX_X64
#endif

static int send_launch(driver *state, const char *target,
                       const char *const *arguments, size_t argument_count,
                       const char *directory, const limits *bounds) {
  uint8_t payload[4096];
  size_t length = 0U;
  put_u16(payload, &length, DRIVER_TARGET);
  put_u16(payload, &length, MAIA_TIER_HARD_CONTAINMENT);
  put_u64(payload, &length, bounds->cpu_milliseconds);
  put_u64(payload, &length, bounds->memory_bytes);
  put_u32(payload, &length, bounds->processes);
  put_u64(payload, &length, bounds->wall_milliseconds);
  put_u16(payload, &length, bounds->pipe_input ? 1U : 0U);
  put_u16(payload, &length, 0U);
  put_string(payload, &length, target, false);
  put_string(payload, &length, directory, false);
  put_u16(payload, &length, (uint16_t)argument_count);
  for (size_t index = 0U; index < argument_count; index += 1U) {
    put_string(payload, &length, arguments[index], false);
  }
  put_u16(payload, &length, 1U);
  put_string(payload, &length, "PATH", true);
  put_string(payload, &length, "/usr/bin:/bin", false);
  put_u32(payload, &length,
          bounds->chunk_bytes != 0U ? bounds->chunk_bytes : 16384U);
  put_u32(payload, &length, 65536U);
  put_u32(payload, &length, 262144U);
  return send_frame(state, MAIA_MESSAGE_LAUNCH, payload, length);
}

static void handle_frame(driver *state, uint16_t type, const uint8_t *payload,
                         uint32_t length) {
  if (type == MAIA_MESSAGE_STDOUT_DATA || type == MAIA_MESSAGE_STDERR_DATA) {
    state->output_after_terminal =
        state->output_after_terminal || state->exited || state->failed;
  }
  if (type == MAIA_MESSAGE_STDOUT_DATA) {
    state->stdout_bytes += length;
  }
  if (type == MAIA_MESSAGE_PREPARED && length >= 4U) {
    state->prepared_target = maia_read_u16(payload);
    state->prepared_tier = maia_read_u16(payload + 2U);
  } else if (type == MAIA_MESSAGE_STARTED) {
    state->started = true;
  } else if (type == MAIA_MESSAGE_STDOUT_DATA &&
             state->stdout_length + length < sizeof(state->stdout_text)) {
    memcpy(state->stdout_text + state->stdout_length, payload, length);
    state->stdout_length += length;
    state->stdout_text[state->stdout_length] = '\0';
  } else if (type == MAIA_MESSAGE_EXIT && length == 8U) {
    state->exited = true;
    state->exit_kind = maia_read_u16(payload);
    state->exit_signal = maia_read_u16(payload + 2U);
    state->exit_code = maia_read_u32(payload + 4U);
  } else if (type == MAIA_MESSAGE_FAILED && length >= 6U) {
    state->failed = true;
    const uint16_t size = maia_read_u16(payload + 4U);
    memcpy(state->failure, payload + 6U,
           size > MAIA_MAX_DIAGNOSTIC_BYTES ? MAIA_MAX_DIAGNOSTIC_BYTES : size);
  } else if (type == MAIA_MESSAGE_CLEANUP && length == 2U) {
    state->cleaned = true;
    state->proof = maia_read_u16(payload);
  }
}

/* Reads frames until `until` holds or the deadline passes. */
static int pump(driver *state, bool (*until)(const driver *), int milliseconds) {
  const uint64_t deadline = now_milliseconds() + (uint64_t)milliseconds;
  while (!until(state)) {
    const uint64_t now = now_milliseconds();
    if (now >= deadline) {
      return -1;
    }
    struct pollfd descriptor = {.fd = state->events, .events = POLLIN};
    const int ready = poll(&descriptor, 1U, (int)(deadline - now));
    if (ready <= 0) {
      continue;
    }
    const ssize_t bytes =
        read(state->events, state->buffer + state->length,
             sizeof(state->buffer) - state->length);
    if (bytes <= 0) {
      return until(state) ? 0 : -1;
    }
    state->length += (size_t)bytes;
    while (state->length >= MAIA_FRAME_HEADER_BYTES) {
      const uint32_t payload = maia_read_u32(state->buffer + 12U);
      const size_t total = MAIA_FRAME_HEADER_BYTES + payload;
      if (state->length < total) {
        break;
      }
      handle_frame(state, maia_read_u16(state->buffer + 10U),
                   state->buffer + MAIA_FRAME_HEADER_BYTES, payload);
      memmove(state->buffer, state->buffer + total, state->length - total);
      state->length -= total;
    }
  }
  return 0;
}

static bool is_prepared(const driver *state) {
  return state->prepared_target != 0U || state->failed;
}
static bool is_started(const driver *state) {
  return state->started || state->failed;
}
static bool is_cleaned(const driver *state) { return state->cleaned; }

static int spawn_helper(driver *state, const char *helper, const char *target) {
  int control[2];
  int events[2];
  if (pipe2(control, O_CLOEXEC) != 0 || pipe2(events, O_CLOEXEC) != 0) {
    return -1;
  }
  for (size_t index = 0U; index < MAIA_NONCE_BYTES; index += 1U) {
    state->nonce[index] = (uint8_t)(rand() & 0xFF);
  }
  state->helper = fork();
  if (state->helper < 0) {
    return -1;
  }
  if (state->helper == 0) {
    const int helper_file = open(helper, O_RDONLY | O_CLOEXEC);
    const int target_file = open(target, O_RDONLY | O_CLOEXEC);
    if (helper_file < 0 || target_file < 0 ||
        dup2(control[0], STDIN_FILENO) < 0 ||
        dup2(events[1], STDOUT_FILENO) < 0 || dup2(helper_file, 3) < 0 ||
        dup2(target_file, 4) < 0) {
      _exit(120);
    }
    char *const arguments[] = {(char *)helper, NULL};
    /*
     * The Node passes an empty environment, or for a worker tree its read
     * denials or its filesystem mode; sanitizer runs add their options.
     */
    static char sanitizer[1024];
    static char denials[8192];
    static char filesystem[256];
    const char *options = getenv("ASAN_OPTIONS");
    const char *denied = getenv("DRIVER_DENY_READ");
    const char *mode = getenv("DRIVER_FILESYSTEM");
    char *environment[] = {NULL, NULL, NULL, NULL};
    size_t used = 0U;
    if (options != NULL) {
      (void)snprintf(sanitizer, sizeof(sanitizer), "ASAN_OPTIONS=%s", options);
      environment[used++] = sanitizer;
    }
    if (denied != NULL) {
      (void)snprintf(denials, sizeof(denials),
                     "MAIA_PROCESS_HOST_DENY_READ=%s", denied);
      environment[used++] = denials;
    }
    if (mode != NULL) {
      (void)snprintf(filesystem, sizeof(filesystem),
                     "MAIA_PROCESS_HOST_FILESYSTEM=%s", mode);
      environment[used++] = filesystem;
    }
    execve(helper, arguments, environment);
    _exit(121);
  }
  (void)close(control[0]);
  (void)close(events[1]);
  state->control = control[1];
  state->events = events[0];
  return 0;
}

/* No `maia-tree-*` cgroup may remain next to the driver's own cgroup. */
static int trees_remaining(void) {
  char text[4096];
  const int descriptor = open("/proc/self/cgroup", O_RDONLY | O_CLOEXEC);
  if (descriptor < 0) {
    return -1;
  }
  const ssize_t bytes = read(descriptor, text, sizeof(text) - 1U);
  (void)close(descriptor);
  if (bytes <= 4) {
    return -1;
  }
  text[bytes] = '\0';
  char *newline = strchr(text, '\n');
  if (newline != NULL) {
    *newline = '\0';
  }
  char *slash = strrchr(text + 3, '/');
  if (slash == NULL) {
    return -1;
  }
  *slash = '\0';
  char parent[4200];
  (void)snprintf(parent, sizeof(parent), "/sys/fs/cgroup%s", text + 3);
  DIR *directory = opendir(parent);
  if (directory == NULL) {
    return -1;
  }
  int remaining = 0;
  for (struct dirent *entry = readdir(directory); entry != NULL;
       entry = readdir(directory)) {
    if (strncmp(entry->d_name, "maia-tree-", 10U) == 0) {
      remaining += 1;
    }
  }
  (void)closedir(directory);
  return remaining;
}

/*
 * A process still runs unless it is gone or a zombie: an orphaned tree member
 * that died is reparented to the service manager and stays a zombie until it
 * is reaped, after it has already left its cgroup.
 */
static bool process_runs(long pid) {
  char path[64];
  char text[512];
  (void)snprintf(path, sizeof(path), "/proc/%ld/stat", pid);
  FILE *file = fopen(path, "r");
  if (file == NULL) {
    return false;
  }
  const size_t length = fread(text, 1U, sizeof(text) - 1U, file);
  (void)fclose(file);
  text[length] = '\0';
  const char *end = strrchr(text, ')');
  return end != NULL && end[1] == ' ' && end[2] != 'Z' && end[2] != 'X';
}

/* Every pid listed in `path` (one per line) must have stopped running. */
static int pids_alive(const char *path) {
  FILE *file = fopen(path, "r");
  if (file == NULL) {
    return -1;
  }
  int alive = 0;
  long pid = 0;
  while (fscanf(file, "%ld", &pid) == 1) {
    if (pid > 0 && process_runs(pid)) {
      alive += 1;
    }
  }
  (void)fclose(file);
  return alive;
}

static bool file_exists(const char *path) {
  struct stat metadata;
  return stat(path, &metadata) == 0 && metadata.st_size > 0;
}

static int wait_for_file(const char *path, int milliseconds) {
  const uint64_t deadline = now_milliseconds() + (uint64_t)milliseconds;
  while (!file_exists(path)) {
    if (now_milliseconds() >= deadline) {
      return -1;
    }
    const struct timespec pause = {.tv_sec = 0, .tv_nsec = 20000000L};
    (void)nanosleep(&pause, NULL);
  }
  return 0;
}

static int finish(driver *state, int expected_helper_status) {
  (void)close(state->control);
  int status = 0;
  if (waitpid(state->helper, &status, 0) != state->helper) {
    return fail("helper not reaped");
  }
  (void)close(state->events);
  if (!WIFEXITED(status) || WEXITSTATUS(status) != expected_helper_status) {
    (void)fprintf(stderr, "helper status %d\n", status);
    return fail("helper exit status");
  }
  return trees_remaining() == 0 ? 0 : fail("a tree cgroup remains");
}

static int expect_clean(const driver *state) {
  if (!state->cleaned || state->proof != PROOF_LINUX_CGROUP_EMPTY) {
    (void)fprintf(stderr, "cleaned=%d proof=%u failure=%s\n", state->cleaned,
                  state->proof, state->failure);
    return fail("cleanup proof is not linux_cgroup_empty");
  }
  return 0;
}

static int start(driver *state) {
  if (pump(state, is_prepared, DRIVER_TIMEOUT_MILLISECONDS) != 0 ||
      state->failed) {
    (void)fprintf(stderr, "failure=%s\n", state->failure);
    return fail("not prepared");
  }
  if (state->prepared_target != DRIVER_TARGET ||
      state->prepared_tier != MAIA_TIER_HARD_CONTAINMENT) {
    return fail("prepared target or tier");
  }
  if (send_frame(state, MAIA_MESSAGE_START, NULL, 0U) != 0 ||
      pump(state, is_started, DRIVER_TIMEOUT_MILLISECONDS) != 0 ||
      !state->started) {
    return fail("not started");
  }
  return 0;
}

static int terminate(driver *state) {
  const uint8_t reason[2] = {0U, 5U};
  return send_frame(state, MAIA_MESSAGE_TERMINATE, reason, sizeof(reason));
}

static const limits roomy = {.cpu_milliseconds = 60000U,
                             .memory_bytes = 512ULL * 1024ULL * 1024ULL,
                             .processes = 64U,
                             .wall_milliseconds = 60000U,
                             .pipe_input = false};

static int scenario_exit(driver *state, const char *target, const char *work) {
  char marker[512];
  (void)snprintf(marker, sizeof(marker), "%s/marker", work);
  const char *const arguments[] = {"marker", marker};
  if (send_launch(state, target, arguments, 2U, work, &roomy) != 0 ||
      start(state) != 0 ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("marker run");
  }
  if (!state->exited || state->exit_kind != 1U || state->exit_code != 0U ||
      strstr(state->stdout_text, "stdout") == NULL || !file_exists(marker)) {
    return fail("marker exit, output or file");
  }
  return expect_clean(state) != 0 ? 1 : finish(state, 0);
}

/*
 * A target that writes and ends at once leaves output in its pipe when the
 * helper sees it exit. Every byte must reach the Node ahead of the exit frame.
 */
static int scenario_burst(driver *state, const char *target, const char *work,
                          uint32_t chunk_bytes, size_t written) {
  char count[32];
  (void)snprintf(count, sizeof(count), "%zu", written);
  const char *const arguments[] = {"burst", count};
  limits bounds = roomy;
  bounds.chunk_bytes = chunk_bytes;
  if (send_launch(state, target, arguments, 2U, work, &bounds) != 0 ||
      start(state) != 0 ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("burst run");
  }
  if (!state->exited || state->exit_kind != 1U || state->exit_code != 0U) {
    (void)fprintf(stderr, "failure=%s\n", state->failure);
    return fail("burst exit");
  }
  if (state->stdout_bytes != written) {
    (void)fprintf(stderr, "stdout bytes: %zu of %zu\n", state->stdout_bytes,
                  written);
    return fail("the exit reported a truncated stream");
  }
  if (state->output_after_terminal) {
    return fail("output followed the exit frame");
  }
  return expect_clean(state) != 0 ? 1 : finish(state, 0);
}

static int scenario_descriptors(driver *state, const char *target,
                                const char *work) {
  const char *const arguments[] = {"descriptors"};
  if (send_launch(state, target, arguments, 1U, work, &roomy) != 0 ||
      start(state) != 0 ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("descriptors run");
  }
  if (strcmp(state->stdout_text, "0,1,2\n") != 0) {
    (void)fprintf(stderr, "descriptors: %s", state->stdout_text);
    return fail("the target inherited more than fds 0-2");
  }
  return expect_clean(state) != 0 ? 1 : finish(state, 0);
}

static int scenario_tree(driver *state, const char *target, const char *work,
                         bool close_control) {
  char pids[512];
  (void)snprintf(pids, sizeof(pids), "%s/pids", work);
  const char *const arguments[] = {"tree", pids};
  if (send_launch(state, target, arguments, 2U, work, &roomy) != 0 ||
      start(state) != 0 || wait_for_file(pids, 5000) != 0) {
    return fail("tree start");
  }
  if (close_control) {
    const int result = finish(state, 0);
    return result != 0 ? result
           : pids_alive(pids) == 0 ? 0
                                   : fail("tree survived control EOF");
  }
  if (terminate(state) != 0 ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("terminate");
  }
  if (!state->exited || state->exit_kind != 0U || state->exit_signal != 4U) {
    return fail("the leader did not end by SIGKILL");
  }
  if (expect_clean(state) != 0 || pids_alive(pids) != 0) {
    return fail("a tree process survived");
  }
  return finish(state, 0);
}

static int scenario_limit(driver *state, const char *target, const char *work,
                          const char *mode) {
  limits bounds = roomy;
  const char *arguments[2] = {mode, NULL};
  size_t count = 1U;
  if (strcmp(mode, "allocate") == 0) {
    bounds.memory_bytes = 64ULL * 1024ULL * 1024ULL;
    arguments[1] = "256";
    count = 2U;
  } else if (strcmp(mode, "spin") == 0) {
    bounds.cpu_milliseconds = 500U;
  } else if (strcmp(mode, "echo") == 0) {
    bounds.wall_milliseconds = 500U;
    bounds.pipe_input = true;
  } else {
    bounds.processes = 8U;
    arguments[1] = "32";
    count = 2U;
  }
  if (send_launch(state, target, arguments, count, work, &bounds) != 0 ||
      start(state) != 0) {
    return fail("limit start");
  }
  /* Forking past the process limit ends the tree without a terminate. */
  if (pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("limit not enforced");
  }
  if (!state->exited || state->exit_kind != 0U || state->exit_signal != 4U) {
    (void)fprintf(stderr, "exit kind=%u signal=%u code=%u\n", state->exit_kind,
                  state->exit_signal, state->exit_code);
    return fail("the limit did not end the tree by SIGKILL");
  }
  return expect_clean(state) != 0 ? 1 : finish(state, 0);
}

static int scenario_malformed(driver *state, const char *target,
                              const char *work) {
  const char *const arguments[] = {"echo"};
  limits bounds = roomy;
  bounds.pipe_input = true;
  if (send_launch(state, target, arguments, 1U, work, &bounds) != 0 ||
      start(state) != 0) {
    return fail("malformed start");
  }
  const uint8_t garbage[64] = {0};
  if (write(state->control, garbage, sizeof(garbage)) != (ssize_t)sizeof(garbage) ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("malformed frame not handled");
  }
  return expect_clean(state) != 0 ? 1 : finish(state, 0);
}

static int scenario_helper_death(driver *state, const char *target,
                                 const char *work) {
  char pids[512];
  (void)snprintf(pids, sizeof(pids), "%s/pids", work);
  const char *const arguments[] = {"tree", pids};
  if (send_launch(state, target, arguments, 2U, work, &roomy) != 0 ||
      start(state) != 0 || wait_for_file(pids, 5000) != 0) {
    return fail("helper-death start");
  }
  (void)kill(state->helper, SIGKILL);
  (void)waitpid(state->helper, NULL, 0);
  const uint64_t deadline = now_milliseconds() + 8000U;
  while ((pids_alive(pids) != 0 || trees_remaining() != 0) &&
         now_milliseconds() < deadline) {
    const struct timespec pause = {.tv_sec = 0, .tv_nsec = 50000000L};
    (void)nanosleep(&pause, NULL);
  }
  (void)close(state->control);
  (void)close(state->events);
  if (pids_alive(pids) != 0) {
    return fail("the tree outlived its helper");
  }
  return trees_remaining() == 0 ? 0 : fail("the reaper left the cgroup");
}

static int scenario_replaced(driver *state, const char *target,
                             const char *work) {
  char copy[512];
  char swapped[512];
  (void)snprintf(copy, sizeof(copy), "%s/target-copy", work);
  (void)snprintf(swapped, sizeof(swapped), "%s/target-swap", work);
  char command[4096];
  (void)snprintf(command, sizeof(command),
                 "cp '%s' '%s' && cp '%s' '%s' && chmod 0700 '%s' '%s'", target,
                 copy, target, swapped, copy, swapped);
  if (system(command) != 0) {
    return fail("copy target");
  }
  if (spawn_helper(state, getenv("DRIVER_HELPER"), copy) != 0) {
    return fail("spawn helper");
  }
  const char *const arguments[] = {"descriptors"};
  if (send_launch(state, copy, arguments, 1U, work, &roomy) != 0 ||
      pump(state, is_prepared, DRIVER_TIMEOUT_MILLISECONDS) != 0 ||
      state->failed || rename(swapped, copy) != 0 ||
      send_frame(state, MAIA_MESSAGE_START, NULL, 0U) != 0 ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("replaced run");
  }
  if (!state->failed || strstr(state->failure, "target_identity") == NULL) {
    (void)fprintf(stderr, "failure=%s output=%s\n", state->failure,
                  state->stdout_text);
    return fail("a replaced target was started");
  }
  return finish(state, 0);
}

/*
 * The target tries to lift its limits, leave its cgroup and reach its helper.
 * Every attempt must fail, and termination must still end it.
 */
/* An abstract unix socket the driver owns, outside every target's tree. */
static int listen_abstract(const char *name) {
  const int listener = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
  struct sockaddr_un address;
  memset(&address, 0, sizeof(address));
  address.sun_family = AF_UNIX;
  const size_t length = strlen(name);
  memcpy(address.sun_path + 1, name, length);
  const socklen_t size =
      (socklen_t)(offsetof(struct sockaddr_un, sun_path) + 1U + length);
  if (listener < 0 ||
      bind(listener, (const struct sockaddr *)&address, size) != 0 ||
      listen(listener, 4) != 0) {
    return -1;
  }
  return listener;
}

static int scenario_breakout(driver *state, const char *target,
                             const char *work) {
  char socket_name[64];
  (void)snprintf(socket_name, sizeof(socket_name), "maia-breakout-%d",
                 (int)getpid());
  const int listener = listen_abstract(socket_name);
  const char *const arguments[] = {"breakout", socket_name};
  if (listener < 0 ||
      send_launch(state, target, arguments, 2U, work, &roomy) != 0 ||
      start(state) != 0) {
    return fail("breakout start");
  }
  const uint64_t deadline = now_milliseconds() + 5000U;
  while (strstr(state->stdout_text, "breakout:") == NULL &&
         now_milliseconds() < deadline) {
    (void)pump(state, is_cleaned, 100);
  }
  unsigned int escaped = 999U;
  const char *found = strstr(state->stdout_text, "breakout:");
  if (found == NULL || sscanf(found, "breakout:%u", &escaped) != 1) {
    return fail("the breakout target did not report");
  }
  if (terminate(state) != 0 ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("terminate after breakout");
  }
  (void)close(listener);
  if (escaped != 0U) {
    (void)fprintf(stderr, "breakout mask %u (1 memory.max, 2 pids.max, "
                          "4 sibling cgroup, 8 moved out, 16 signalled "
                          "helper, 32 opened helper pipe, 64 clone3 into "
                          "another cgroup, 128 prlimit on helper, 256 "
                          "abstract socket)\n",
                  escaped);
    return fail("the target escaped its containment");
  }
  return expect_clean(state) != 0 ? 1 : finish(state, 0);
}

/*
 * A worker tree must not read the runtime directory or the auth file, by
 * any path: directly, through a hard link, a symbolic link, a reopened
 * O_PATH descriptor or /proc/self/root. Files beside them stay readable.
 */
static int scenario_read_denial(driver *state, const char *target,
                                const char *work) {
  char secret[4200];
  char auth[4200];
  char sibling[4200];
  char scratch[4200];
  (void)snprintf(secret, sizeof(secret), "%s/runtime/auth.token", work);
  (void)snprintf(auth, sizeof(auth), "%s/home/.maia/auth.json", work);
  (void)snprintf(sibling, sizeof(sibling), "%s/home/notes.txt", work);
  (void)snprintf(scratch, sizeof(scratch), "%s/scratch", work);
  char replaced[4200];
  (void)snprintf(replaced, sizeof(replaced), "%s/home/config", work);
  const char *const arguments[] = {"read-denial", secret,  auth,
                                   sibling,       scratch, replaced};
  if (send_launch(state, target, arguments, 6U, work, &roomy) != 0 ||
      start(state) != 0) {
    return fail("read-denial start");
  }
  const uint64_t deadline = now_milliseconds() + 5000U;
  while (strstr(state->stdout_text, "read-denial:") == NULL &&
         now_milliseconds() < deadline) {
    (void)pump(state, is_cleaned, 100);
  }
  unsigned int escaped = 999U;
  unsigned int readable = 0U;
  unsigned int ancestor = 0U;
  const char *found = strstr(state->stdout_text, "read-denial:");
  if (found == NULL || sscanf(found, "read-denial:%u:%u:%u", &escaped,
                              &readable, &ancestor) != 3) {
    return fail("the read-denial target did not report");
  }
  if (terminate(state) != 0 ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("terminate after read-denial");
  }
  /*
   * The documented limit, pinned: a file replaced by rename (1) or created
   * (2) directly in an ancestor of a denied path after launch is unreadable.
   */
  if (ancestor != 3U) {
    (void)fprintf(stderr, "ancestor mask %u, expected 3\n", ancestor);
    return fail("ancestor directory behaviour changed");
  }
  if (escaped != 0U || readable != 3U) {
    (void)fprintf(stderr,
                  "read-denial mask %u (1 runtime file, 2 auth file, 4 hard "
                  "link, 8 symbolic link, 16 O_PATH reopen, 32 renamed out, "
                  "64 /proc/self/root); readable %u of 3 (1 sibling, 2 "
                  "scratch)\n",
                  escaped, readable);
    return fail("the target read a denied file or lost an allowed one");
  }
  return expect_clean(state) != 0 ? 1 : finish(state, 0);
}

/* Where the vendor-sandbox scenarios find bubblewrap, as Codex does. */
#define DRIVER_BUBBLEWRAP "/usr/bin/bwrap"

/*
 * bubblewrap as the target, as Codex starts it for every command: it makes
 * the root mount a slave in a new mount namespace. Inside Maia's default
 * Landlock domain that is refused; with the vendor-sandbox filesystem mode
 * it runs. A host without /usr/bin/bwrap skips the run and says so.
 */
static int scenario_bubblewrap(driver *state, const char *work,
                               bool expect_success) {
  if (access(DRIVER_BUBBLEWRAP, X_OK) != 0) {
    (void)printf("SKIP %s not installed\n", DRIVER_BUBBLEWRAP);
    return 0;
  }
  if (spawn_helper(state, getenv("DRIVER_HELPER"), DRIVER_BUBBLEWRAP) != 0) {
    return fail("spawn helper");
  }
  const char *const arguments[] = {"--ro-bind", "/", "/", "/bin/true"};
  if (send_launch(state, DRIVER_BUBBLEWRAP, arguments, 4U, work, &roomy) !=
          0 ||
      start(state) != 0 ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("bubblewrap run");
  }
  const bool succeeded =
      state->exited && state->exit_kind == 1U && state->exit_code == 0U;
  if (succeeded != expect_success) {
    (void)fprintf(stderr, "bubblewrap exit kind %u code %u\n",
                  state->exit_kind, state->exit_code);
    return fail(expect_success ? "bubblewrap could not start its sandbox"
                               : "bubblewrap changed the mount topology");
  }
  return expect_clean(state) != 0 ? 1 : finish(state, 0);
}

/*
 * A target with its own filesystem sandbox keeps everything but the
 * filesystem rules: it cannot signal or weaken its helper, open its pipes,
 * clone3 into another cgroup or reach an outside abstract socket.
 */
static int scenario_vendor_scoped(driver *state, const char *target,
                                  const char *work) {
  char socket_name[64];
  (void)snprintf(socket_name, sizeof(socket_name), "maia-scoped-%d",
                 (int)getpid());
  const int listener = listen_abstract(socket_name);
  const char *const arguments[] = {"scoped", socket_name};
  if (listener < 0 ||
      send_launch(state, target, arguments, 2U, work, &roomy) != 0 ||
      start(state) != 0) {
    return fail("scoped start");
  }
  const uint64_t deadline = now_milliseconds() + 5000U;
  while (strstr(state->stdout_text, "breakout:") == NULL &&
         now_milliseconds() < deadline) {
    (void)pump(state, is_cleaned, 100);
  }
  unsigned int escaped = 999U;
  const char *found = strstr(state->stdout_text, "breakout:");
  if (found == NULL || sscanf(found, "breakout:%u", &escaped) != 1) {
    return fail("the scoped target did not report");
  }
  if (terminate(state) != 0 ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("terminate after scoped");
  }
  (void)close(listener);
  if (escaped != 0U) {
    (void)fprintf(stderr, "scoped mask %u (16 signalled helper, 32 opened "
                          "helper pipe, 64 clone3 into another cgroup, 128 "
                          "prlimit on helper, 256 abstract socket)\n",
                  escaped);
    return fail("the target escaped its scoping");
  }
  return expect_clean(state) != 0 ? 1 : finish(state, 0);
}

/*
 * The cost of the vendor-sandbox mode, pinned: Landlock no longer keeps the
 * target out of /sys, so it can raise its own limits; the once-a-second
 * containment check must then fail the run and remove the tree.
 */
static int scenario_vendor_limits(driver *state, const char *target,
                                  const char *work) {
  const char *const arguments[] = {"raise-limits"};
  if (send_launch(state, target, arguments, 1U, work, &roomy) != 0 ||
      start(state) != 0 ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("vendor-limits run");
  }
  unsigned int raised = 0U;
  const char *found = strstr(state->stdout_text, "raised:");
  if (found == NULL || sscanf(found, "raised:%u", &raised) != 1 ||
      raised != 3U) {
    (void)fprintf(stderr, "raised mask %u (1 memory.max, 2 pids.max)\n",
                  raised);
    return fail("the vendor-sandbox target could not write its limits");
  }
  if (!state->failed || strcmp(state->failure, "containment_lost") != 0) {
    (void)fprintf(stderr, "failure=%s\n", state->failure);
    return fail("a raised limit did not fail the run");
  }
  return finish(state, 2);
}

/* The files a read-denial run guards and the denials the Node would pass. */
static int prepare_read_denial(const char *work, int variant) {
  char path[4200];
  const char *const directories[] = {"runtime", "home", "home/.maia",
                                     "scratch", "shared"};
  for (size_t index = 0U; index < 5U; index += 1U) {
    (void)snprintf(path, sizeof(path), "%s/%s", work, directories[index]);
    if (mkdir(path, 0700) != 0) {
      return -1;
    }
  }
  /* A shared sticky directory, like /tmp. */
  (void)snprintf(path, sizeof(path), "%s/shared", work);
  if (chmod(path, 01777) != 0) {
    return -1;
  }
  const char *const files[] = {"runtime/auth.token", "home/.maia/auth.json",
                               "home/notes.txt", "scratch/allowed.txt",
                               "home/config"};
  for (size_t index = 0U; index < 5U; index += 1U) {
    (void)snprintf(path, sizeof(path), "%s/%s", work, files[index]);
    const int descriptor = open(path, O_WRONLY | O_CREAT | O_EXCL, 0600);
    if (descriptor < 0 || write(descriptor, "secret\n", 7U) != 7 ||
        close(descriptor) != 0) {
      return -1;
    }
  }
  char denials[8500];
  if (variant == 1) {
    (void)snprintf(denials, sizeof(denials), "relative/runtime");
  } else if (variant == 2) {
    (void)snprintf(denials, sizeof(denials), "%s/runtime/../runtime", work);
  } else if (variant == 3) {
    (void)snprintf(denials, sizeof(denials), "%s/shared/maia", work);
  } else {
    (void)snprintf(denials, sizeof(denials),
                   "%s/runtime\n%s/home/.maia/auth.json", work, work);
  }
  return setenv("DRIVER_DENY_READ", denials, 1);
}

/* Total CPU time of a process in clock ticks, or -1. */
static long process_cpu_ticks(pid_t pid) {
  char path[64];
  char text[1024];
  (void)snprintf(path, sizeof(path), "/proc/%d/stat", (int)pid);
  const int descriptor = open(path, O_RDONLY | O_CLOEXEC);
  const ssize_t length =
      descriptor < 0 ? -1 : read(descriptor, text, sizeof(text) - 1U);
  if (descriptor >= 0) {
    (void)close(descriptor);
  }
  if (length <= 0) {
    return -1;
  }
  text[length] = '\0';
  const char *fields = strrchr(text, ')');
  unsigned long user = 0UL;
  unsigned long system = 0UL;
  /* After the command name: state, then 10 fields before utime and stime. */
  if (fields == NULL ||
      sscanf(fields + 1, " %*c %*d %*d %*d %*d %*d %*u %*u %*u %*u %*u %lu %lu",
             &user, &system) != 2) {
    return -1;
  }
  return (long)(user + system);
}

/*
 * The target closes its input; input sent afterwards must be dropped without
 * the helper spinning on EPIPE, and the run must still end cleanly.
 */
static int scenario_input_closed(driver *state, const char *target,
                                 const char *work) {
  const char *const arguments[] = {"close-input"};
  limits bounds = roomy;
  bounds.pipe_input = true;
  if (send_launch(state, target, arguments, 1U, work, &bounds) != 0 ||
      start(state) != 0) {
    return fail("input-closed start");
  }
  const uint64_t deadline = now_milliseconds() + 5000U;
  while (strstr(state->stdout_text, "input-closed") == NULL &&
         now_milliseconds() < deadline) {
    (void)pump(state, is_cleaned, 100);
  }
  const long before = process_cpu_ticks(state->helper);
  uint8_t chunk[1024];
  memset(chunk, 'x', sizeof(chunk));
  for (int frame = 0; frame < 8; frame += 1) {
    if (send_frame(state, MAIA_MESSAGE_STDIN_DATA, chunk, sizeof(chunk)) != 0) {
      return fail("send input");
    }
  }
  (void)pump(state, is_cleaned, 1000);
  const long after = process_cpu_ticks(state->helper);
  if (state->cleaned || before < 0 || after < 0) {
    (void)fprintf(stderr, "failure=%s\n", state->failure);
    return fail("the helper did not survive input to a closed target");
  }
  const long ticks_per_second = sysconf(_SC_CLK_TCK);
  if (after - before > ticks_per_second / 5L) {
    (void)fprintf(stderr, "helper used %ld ticks in 1 s\n", after - before);
    return fail("the helper spun on a closed target input");
  }
  if (terminate(state) != 0 ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("terminate after closed input");
  }
  return expect_clean(state) != 0 ? 1 : finish(state, 0);
}

/*
 * A process limit counts processes, not threads: one process with 40 threads
 * runs under a limit of 2 processes until it is terminated.
 */
static int scenario_threads(driver *state, const char *target,
                            const char *work) {
  const char *const arguments[] = {"threads", "40"};
  limits bounds = roomy;
  bounds.processes = 2U;
  if (send_launch(state, target, arguments, 2U, work, &bounds) != 0 ||
      start(state) != 0) {
    return fail("threads start");
  }
  const uint64_t deadline = now_milliseconds() + 5000U;
  while (strstr(state->stdout_text, "threads:") == NULL &&
         now_milliseconds() < deadline && !state->cleaned) {
    (void)pump(state, is_cleaned, 100);
  }
  /* Give the helper several process-count checks before judging. */
  (void)pump(state, is_cleaned, 500);
  long threads = -1;
  const char *found = strstr(state->stdout_text, "threads:");
  if (state->cleaned || found == NULL ||
      sscanf(found, "threads:%ld", &threads) != 1 || threads != 40) {
    (void)fprintf(stderr, "output=%s failure=%s\n", state->stdout_text,
                  state->failure);
    return fail("threads counted against the process limit");
  }
  if (terminate(state) != 0 ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("terminate after threads");
  }
  return expect_clean(state) != 0 ? 1 : finish(state, 0);
}

/* Runs one more short target to completion with its own helper. */
static int run_fresh_launch(driver *state, const char *target,
                            const char *work) {
  const char *const arguments[] = {"descriptors"};
  if (spawn_helper(state, getenv("DRIVER_HELPER"), target) != 0 ||
      send_launch(state, target, arguments, 1U, work, &roomy) != 0 ||
      start(state) != 0 ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("a launch after the neighbor's chmod did not run");
  }
  return expect_clean(state);
}

/*
 * One worker removes the modes of a sibling tree and of the shared parent.
 * The sibling keeps running and ends cleanly, and a later launch still
 * starts: the helpers hold their cgroup descriptors and repair the parent.
 */
static int scenario_neighbors(driver *first, const char *target,
                              const char *work) {
  char pids[512];
  (void)snprintf(pids, sizeof(pids), "%s/pids", work);
  const char *const tree_arguments[] = {"tree", pids};
  const char *const hostile_arguments[] = {"chmod-neighbors"};
  driver *second = calloc(1U, sizeof(*second));
  driver *third = calloc(1U, sizeof(*third));
  int result = 0;
  if (second == NULL || third == NULL ||
      send_launch(first, target, tree_arguments, 2U, work, &roomy) != 0 ||
      start(first) != 0 || wait_for_file(pids, 5000) != 0 ||
      spawn_helper(second, getenv("DRIVER_HELPER"), target) != 0 ||
      send_launch(second, target, hostile_arguments, 1U, work, &roomy) != 0 ||
      start(second) != 0) {
    result = fail("neighbors start");
  }
  const uint64_t deadline = now_milliseconds() + 5000U;
  while (result == 0 && strstr(second->stdout_text, "neighbors:") == NULL &&
         now_milliseconds() < deadline) {
    (void)pump(second, is_cleaned, 100);
  }
  long changed = 0;
  const char *found = strstr(second->stdout_text, "neighbors:");
  if (result == 0 && (found == NULL ||
                      sscanf(found, "neighbors:%ld", &changed) != 1 ||
                      changed < 1)) {
    result = fail("the neighbor changed no sibling tree");
  }
  /* More than one containment check of the first tree runs meanwhile. */
  if (result == 0) {
    (void)pump(first, is_cleaned, 1500);
    if (first->cleaned || first->failed) {
      (void)fprintf(stderr, "failure=%s\n", first->failure);
      result = fail("a neighbor's chmod ended another tree");
    }
  }
  if (result == 0) {
    result = run_fresh_launch(third, target, work);
  }
  if (result == 0 &&
      (terminate(first) != 0 ||
       pump(first, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0 ||
       expect_clean(first) != 0 || terminate(second) != 0 ||
       pump(second, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0 ||
       expect_clean(second) != 0)) {
    result = fail("the trees did not end cleanly after the chmod");
  }
  if (result == 0) {
    result = finish(third, 0) != 0 || finish(first, 0) != 0 ||
                     finish(second, 0) != 0
                 ? 1
                 : 0;
  }
  free(second);
  free(third);
  return result;
}

/*
 * A target whose exec fails after START (a script whose interpreter does not
 * exist) is reported as a failure, not as a program that exited.
 */
static int scenario_exec_failed(driver *state, const char *work) {
  char script[512];
  (void)snprintf(script, sizeof(script), "%s/broken-script", work);
  FILE *file = fopen(script, "w");
  if (file == NULL || fputs("#!/nonexistent/maia-interpreter\n", file) < 0 ||
      fclose(file) != 0 || chmod(script, 0700) != 0) {
    return fail("write broken script");
  }
  if (spawn_helper(state, getenv("DRIVER_HELPER"), script) != 0) {
    return fail("spawn helper");
  }
  const char *const arguments[] = {"broken-script"};
  if (send_launch(state, script, arguments, 1U, work, &roomy) != 0 ||
      start(state) != 0 ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("exec-failed run");
  }
  if (!state->failed || strcmp(state->failure, "target_exec_failed") != 0 ||
      state->exited) {
    (void)fprintf(stderr, "failed=%d failure=%s exited=%d\n", state->failed,
                  state->failure, state->exited);
    return fail("a failed exec was reported as an exit");
  }
  return expect_clean(state) != 0 ? 1 : finish(state, 0);
}

/*
 * A launch the helper must refuse before it creates anything: the failure
 * names the reason, and the cleanup proof stays clean because no process ran.
 */
static int scenario_refused(driver *state, const char *target,
                            const char *work, const char *diagnostic) {
  const char *const arguments[] = {"descriptors"};
  if (send_launch(state, target, arguments, 1U, work, &roomy) != 0 ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("refused launch did not finish");
  }
  if (!state->failed || strcmp(state->failure, diagnostic) != 0 ||
      state->prepared_target != 0U) {
    (void)fprintf(stderr, "failure=%s expected=%s\n", state->failure,
                  diagnostic);
    return fail("the launch was not refused for the expected reason");
  }
  return expect_clean(state) != 0 ? 1 : finish(state, 0);
}

/*
 * D-111: a target the user's private group may also write runs, as a
 * binary and as a script (which the child re-checks after Landlock), when
 * this user's primary group is private (DRIVER_PRIVATE_GROUP=1); otherwise,
 * and for a world-writable target always, the helper refuses it.
 */
static int scenario_group_writable(driver *state, const char *target,
                                   const char *work, const char *variant) {
  char copy[512];
  (void)snprintf(copy, sizeof(copy), "%s/target-group", work);
  const bool script = strcmp(variant, "script") == 0;
  const bool world = strcmp(variant, "world") == 0;
  if (script) {
    FILE *file = fopen(copy, "w");
    if (file == NULL ||
        fputs("#!/bin/sh\necho stdout\necho ran > \"$1\"\n", file) < 0 ||
        fclose(file) != 0) {
      return fail("write group-writable script");
    }
  } else {
    char command[4096];
    (void)snprintf(command, sizeof(command), "cp '%s' '%s'", target, copy);
    if (system(command) != 0) {
      return fail("copy target");
    }
  }
  if (chown(copy, (uid_t)-1, getgid()) != 0 ||
      chmod(copy, world ? 0757 : 0775) != 0) {
    return fail("chmod target");
  }
  if (spawn_helper(state, getenv("DRIVER_HELPER"), copy) != 0) {
    return fail("spawn helper");
  }
  const char *private_group = getenv("DRIVER_PRIVATE_GROUP");
  if (world || private_group == NULL || strcmp(private_group, "1") != 0) {
    return scenario_refused(state, copy, work, "target_identity_invalid");
  }
  return scenario_exit(state, copy, work);
}

static int print_landlock_abi(void) {
  const long abi = syscall(SYS_landlock_create_ruleset, NULL, 0U,
                           LANDLOCK_CREATE_RULESET_VERSION);
  (void)printf("%ld\n", abi < 0 ? 0L : abi);
  return 0;
}

int main(int argument_count, char **arguments) {
  if (argument_count == 2 && strcmp(arguments[1], "landlock-abi") == 0) {
    return print_landlock_abi();
  }
  if (argument_count != 5) {
    return fail("usage: linux-host-driver <helper> <target> <scenario> <work>");
  }
  const char *helper = arguments[1];
  const char *target = arguments[2];
  const char *scenario = arguments[3];
  const char *work = arguments[4];
  srand((unsigned int)getpid());
  (void)setenv("DRIVER_HELPER", helper, 1);
  driver *state = calloc(1U, sizeof(*state));
  if (state == NULL) {
    return fail("allocation");
  }
  int result = 0;
  const bool read_denial = strcmp(scenario, "read-denial") == 0;
  const bool read_denial_invalid =
      strcmp(scenario, "read-denial-invalid") == 0;
  const bool read_denial_unnormalized =
      strcmp(scenario, "read-denial-unnormalized") == 0;
  const bool read_denial_shared = strcmp(scenario, "read-denial-shared") == 0;
  const int variant = read_denial_invalid        ? 1
                      : read_denial_unnormalized ? 2
                      : read_denial_shared       ? 3
                                                 : 0;
  if ((read_denial || variant != 0) &&
      prepare_read_denial(work, variant) != 0) {
    free(state);
    return fail("prepare read-denial files");
  }
  const bool vendor_sandbox = strcmp(scenario, "vendor-sandbox") == 0;
  const bool vendor_scoped = strcmp(scenario, "vendor-scoped") == 0;
  const bool vendor_invalid = strcmp(scenario, "vendor-invalid") == 0;
  const bool vendor_denials = strcmp(scenario, "vendor-denials") == 0;
  const bool vendor_limits = strcmp(scenario, "vendor-limits") == 0;
  if (vendor_sandbox || vendor_scoped || vendor_denials || vendor_limits) {
    (void)setenv("DRIVER_FILESYSTEM", "vendor-sandbox", 1);
  } else if (vendor_invalid) {
    (void)setenv("DRIVER_FILESYSTEM", "none", 1);
  }
  if (vendor_denials && prepare_read_denial(work, 0) != 0) {
    free(state);
    return fail("prepare read-denial files");
  }
  if (strcmp(scenario, "replaced") == 0) {
    result = scenario_replaced(state, target, work);
  } else if (vendor_sandbox || strcmp(scenario, "bubblewrap-refused") == 0) {
    result = scenario_bubblewrap(state, work, vendor_sandbox);
  } else if (strncmp(scenario, "group-writable-", 15U) == 0) {
    result = scenario_group_writable(state, target, work, scenario + 15U);
  } else if (strcmp(scenario, "exec-failed") == 0) {
    result = scenario_exec_failed(state, work);
  } else if (spawn_helper(state, helper, target) != 0) {
    result = fail("spawn helper");
  } else if (strcmp(scenario, "exit") == 0) {
    result = scenario_exit(state, target, work);
  } else if (strcmp(scenario, "burst") == 0) {
    result = scenario_burst(state, target, work, 0U, 48U * 1024U);
  } else if (strcmp(scenario, "burst-small-chunks") == 0) {
    result = scenario_burst(state, target, work, 1U, 1024U);
  } else if (strcmp(scenario, "descriptors") == 0) {
    result = scenario_descriptors(state, target, work);
  } else if (strcmp(scenario, "terminate") == 0) {
    result = scenario_tree(state, target, work, false);
  } else if (strcmp(scenario, "control-eof") == 0) {
    result = scenario_tree(state, target, work, true);
  } else if (strcmp(scenario, "memory") == 0) {
    result = scenario_limit(state, target, work, "allocate");
  } else if (strcmp(scenario, "cpu") == 0) {
    result = scenario_limit(state, target, work, "spin");
  } else if (strcmp(scenario, "wall") == 0) {
    result = scenario_limit(state, target, work, "echo");
  } else if (strcmp(scenario, "processes") == 0) {
    result = scenario_limit(state, target, work, "fork-many");
  } else if (strcmp(scenario, "malformed") == 0) {
    result = scenario_malformed(state, target, work);
  } else if (strcmp(scenario, "breakout") == 0) {
    result = scenario_breakout(state, target, work);
  } else if (read_denial) {
    result = scenario_read_denial(state, target, work);
  } else if (read_denial_invalid || read_denial_unnormalized) {
    result = scenario_refused(state, target, work, "read_denial_invalid");
  } else if (read_denial_shared) {
    result = scenario_refused(state, target, work,
                              "read_denial_shared_ancestor");
  } else if (vendor_scoped) {
    result = scenario_vendor_scoped(state, target, work);
  } else if (vendor_limits) {
    result = scenario_vendor_limits(state, target, work);
  } else if (vendor_invalid || vendor_denials) {
    result = scenario_refused(state, target, work, "filesystem_mode_invalid");
  } else if (strcmp(scenario, "neighbors") == 0) {
    result = scenario_neighbors(state, target, work);
  } else if (strcmp(scenario, "threads") == 0) {
    result = scenario_threads(state, target, work);
  } else if (strcmp(scenario, "input-closed") == 0) {
    result = scenario_input_closed(state, target, work);
  } else if (strcmp(scenario, "no-delegation") == 0) {
    result = scenario_refused(state, target, work,
                              "cgroup_delegation_unavailable");
  } else if (strcmp(scenario, "landlock-refused") == 0) {
    result = scenario_refused(state, target, work, "landlock_unavailable");
  } else if (strcmp(scenario, "helper-death") == 0) {
    result = scenario_helper_death(state, target, work);
  } else {
    result = fail("unknown scenario");
  }
  free(state);
  if (result == 0) {
    (void)printf("PASS %s\n", scenario);
  }
  return result;
}
