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
#include <sys/ioctl.h>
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
 * `terminal-*` scenarios run a real shell in the helper's PTY (tier 4) and
 * ignore <target>.
 */

#define DRIVER_TIMEOUT_MILLISECONDS 15000
#define PROOF_LINUX_CGROUP_EMPTY 3U
#define PROOF_KNOWN_DESCENDANTS_ABSENT 5U
#define DRIVER_SHELL "/usr/bin/bash"
#define DRIVER_TERMINAL_ID "terminal_driver"
#define DRIVER_TERMINAL_GENERATION 7U
#define DRIVER_TERMINAL_SEQUENCE 40U
/* The data frames whose size and hash the driver keeps, by index. */
#define DRIVER_FRAME_RECORDS 2048U

typedef struct {
  pid_t helper;
  int control;
  int events;
  uint8_t nonce[MAIA_NONCE_BYTES];
  /* The lease token a scenario hands the helper, and what ATTACHED reported. */
  uint8_t token[MAIA_LEASE_TOKEN_BYTES];
  bool attached;
  uint64_t attached_stdout;
  uint64_t attached_stderr;
  /* What `pump` waits for in the lease scenarios: stdout bytes received. */
  size_t awaited_bytes;
  uint8_t buffer[MAIA_FRAME_HEADER_BYTES + MAIA_MAX_PAYLOAD_BYTES];
  size_t length;
  char stdout_text[4096];
  size_t stdout_length;
  /* Every stdout byte received, kept or not. */
  size_t stdout_bytes;
  /* Every stderr byte received. */
  size_t stderr_bytes;
  /* Every 'x' among them: the terminal burst scenarios write only that byte. */
  size_t stdout_marked;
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
  uint64_t cleaned_at;
  uint16_t proof;
  uint64_t prepared_capabilities;
  /* STARTED named this Terminal and its native operation sequence. */
  bool started_terminal;
  /* Each TERMINAL_ACKNOWLEDGED operation, in order, and the close's proof. */
  uint16_t acknowledged[32];
  /* The Terminal sequence each acknowledgement returned, and whether it named this Terminal. */
  uint32_t acknowledged_sequence[32];
  bool acknowledged_identity_wrong;
  /* A frame other than the cleanup followed a failure: the Node rejects that order. */
  bool order_violation;
  size_t acknowledged_count;
  bool acknowledged_after_cleanup;
  uint16_t close_proof;
  /* The last native operation sequence and input sequence sent. */
  uint32_t terminal_sequence;
  uint32_t input_sequence;
  /* Frames held back by `begin_batch` until `end_batch`. */
  uint8_t batch[2048];
  size_t batch_length;
  bool batching;
  /* What `pump` waits for in the terminal scenarios. */
  size_t awaited_acknowledgements;
  const char *awaited_text;
  size_t awaited_marked;
  /*
   * The last ATTACHED_REPLAY: the index of the first frame the helper sends and
   * whether the indexes are stable, with any flag bit this driver does not know.
   */
  bool attached_replay;
  bool replay_stable;
  bool replay_unknown_flags;
  uint64_t replay_first;
  /*
   * Each data frame by its index (both streams, in the order the helper queued
   * them), as its size and a hash of its bytes, for the first frames: one seen
   * again, as a replay sends it, must be the same frame.
   */
  uint64_t next_frame;
  uint32_t frame_size[DRIVER_FRAME_RECORDS];
  uint32_t frame_hash[DRIVER_FRAME_RECORDS];
  bool frame_known[DRIVER_FRAME_RECORDS];
  bool frame_changed;
  /* Data frames and bytes received since the last ATTACHED or ATTACHED_REPLAY. */
  size_t attached_frames;
  size_t attached_frame_bytes;
  /*
   * With `track_lines`, the numbered 16 byte lines of the `numbered` target:
   * the number the next must have, the last one read, and how many broke the
   * count. A new attach starts counting again at its first whole line.
   */
  bool track_lines;
  bool line_synced;
  bool line_known;
  uint8_t line[16];
  size_t line_fill;
  uint64_t line_next;
  uint64_t line_last;
  uint64_t lines_broken;
  uint64_t awaited_line;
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
  if (state->batching) {
    if (state->batch_length + total > sizeof(state->batch)) {
      return -1;
    }
    memcpy(state->batch + state->batch_length, frame, total);
    state->batch_length += total;
    return 0;
  }
  return write(state->control, frame, total) == (ssize_t)total ? 0 : -1;
}

/*
 * Frames sent between `begin_batch` and `end_batch` reach the helper in one
 * write, so it reads and handles them together, in order, in one pass.
 */
static void begin_batch(driver *state) {
  state->batching = true;
  state->batch_length = 0U;
}

static int end_batch(driver *state) {
  state->batching = false;
  const size_t total = state->batch_length;
  state->batch_length = 0U;
  return write(state->control, state->batch, total) == (ssize_t)total ? 0 : -1;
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

/* Keeps what a data frame is under its index, or finds it changed. */
static void record_frame(driver *state, const uint8_t *payload, uint32_t length) {
  uint32_t hash = 2166136261U;
  for (uint32_t index = 0U; index < length; index += 1U) {
    hash = (hash ^ payload[index]) * 16777619U;
  }
  const uint64_t frame = state->next_frame;
  state->next_frame += 1U;
  state->attached_frames += 1U;
  state->attached_frame_bytes += length;
  if (frame >= DRIVER_FRAME_RECORDS) {
    return;
  }
  if (state->frame_known[frame]) {
    state->frame_changed = state->frame_changed ||
                           state->frame_size[frame] != length ||
                           state->frame_hash[frame] != hash;
  }
  state->frame_known[frame] = true;
  state->frame_size[frame] = length;
  state->frame_hash[frame] = hash;
}

/* Checks the `numbered` target's lines: whole, and one more than the last. */
static void track_numbered_lines(driver *state, const uint8_t *payload,
                                 uint32_t length) {
  for (uint32_t index = 0U; index < length; index += 1U) {
    if (!state->line_synced) {
      /* A frame may begin inside a line: the first whole one starts after it. */
      state->line_synced = payload[index] == '\n';
      state->line_fill = 0U;
      continue;
    }
    state->line[state->line_fill] = payload[index];
    state->line_fill += 1U;
    if (state->line_fill < sizeof(state->line)) {
      continue;
    }
    state->line_fill = 0U;
    uint64_t number = 0U;
    bool whole = state->line[15] == '\n';
    for (size_t digit = 0U; digit < 15U; digit += 1U) {
      whole = whole && state->line[digit] >= '0' && state->line[digit] <= '9';
      number = number * 10U + (uint64_t)(state->line[digit] - '0');
    }
    if (!whole || (state->line_known && number != state->line_next)) {
      state->lines_broken += 1U;
    }
    state->line_known = whole;
    state->line_next = number + 1U;
    state->line_last = number;
  }
}

static void handle_frame(driver *state, uint16_t type, const uint8_t *payload,
                         uint32_t length) {
  /* The Node's lifecycle accepts only the cleanup after a failure. */
  state->order_violation = state->order_violation ||
                           (state->failed && type != MAIA_MESSAGE_CLEANUP);
  if (type == MAIA_MESSAGE_STDOUT_DATA || type == MAIA_MESSAGE_STDERR_DATA) {
    state->output_after_terminal =
        state->output_after_terminal || state->exited || state->failed;
    record_frame(state, payload, length);
  }
  if (type == MAIA_MESSAGE_STDOUT_DATA && state->track_lines) {
    track_numbered_lines(state, payload, length);
  }
  if (type == MAIA_MESSAGE_STDERR_DATA) {
    state->stderr_bytes += length;
  }
  if (type == MAIA_MESSAGE_STDOUT_DATA) {
    state->stdout_bytes += length;
    for (uint32_t index = 0U; index < length; index += 1U) {
      state->stdout_marked += payload[index] == 'x' ? 1U : 0U;
    }
  }
  if ((type == MAIA_MESSAGE_ATTACHED && length == MAIA_ATTACHED_PAYLOAD_BYTES) ||
      (type == MAIA_MESSAGE_ATTACHED_REPLAY &&
       length == MAIA_ATTACHED_REPLAY_PAYLOAD_BYTES)) {
    state->attached = true;
    state->attached_stdout = maia_read_u64(payload);
    state->attached_stderr = maia_read_u64(payload + 8U);
    state->attached_frames = 0U;
    state->attached_frame_bytes = 0U;
    state->line_synced = false;
    state->line_known = false;
    state->attached_replay = type == MAIA_MESSAGE_ATTACHED_REPLAY;
    if (state->attached_replay) {
      const uint8_t flags = payload[24U];
      state->replay_first = maia_read_u64(payload + 16U);
      state->replay_stable = (flags & MAIA_ATTACHED_REPLAY_STABLE) != 0U;
      state->replay_unknown_flags =
          (flags & (uint8_t)~MAIA_ATTACHED_REPLAY_STABLE) != 0U;
      state->next_frame =
          state->replay_stable ? state->replay_first : state->next_frame;
    }
  } else if (type == MAIA_MESSAGE_PREPARED && length >= 12U) {
    state->prepared_target = maia_read_u16(payload);
    state->prepared_tier = maia_read_u16(payload + 2U);
    state->prepared_capabilities = maia_read_u64(payload + 4U);
  } else if (type == MAIA_MESSAGE_STARTED) {
    state->started = true;
    const size_t id_length = strlen(DRIVER_TERMINAL_ID);
    state->started_terminal =
        length == 10U + 2U + id_length + 6U && maia_read_u16(payload + 8U) == 1U &&
        maia_read_u16(payload + 10U) == id_length &&
        memcmp(payload + 12U, DRIVER_TERMINAL_ID, id_length) == 0 &&
        maia_read_u16(payload + 12U + id_length) == DRIVER_TERMINAL_GENERATION &&
        maia_read_u32(payload + 14U + id_length) == DRIVER_TERMINAL_SEQUENCE;
  } else if (type == MAIA_MESSAGE_TERMINAL_ACKNOWLEDGED && length >= 2U &&
             state->acknowledged_count <
                 sizeof(state->acknowledged) / sizeof(state->acknowledged[0])) {
    const size_t header = 2U + (size_t)maia_read_u16(payload) + 6U;
    if (length >= header + 2U) {
      const uint16_t operation = maia_read_u16(payload + header);
      const size_t id_length = strlen(DRIVER_TERMINAL_ID);
      state->acknowledged_identity_wrong =
          state->acknowledged_identity_wrong ||
          maia_read_u16(payload) != id_length ||
          memcmp(payload + 2U, DRIVER_TERMINAL_ID, id_length) != 0 ||
          maia_read_u16(payload + 2U + id_length) != DRIVER_TERMINAL_GENERATION;
      state->acknowledged_sequence[state->acknowledged_count] =
          maia_read_u32(payload + 4U + id_length);
      state->acknowledged[state->acknowledged_count++] = operation;
      state->acknowledged_after_cleanup =
          state->acknowledged_after_cleanup || state->cleaned;
      if (operation == 4U && length == header + 4U) {
        state->close_proof = maia_read_u16(payload + header + 2U);
      }
    }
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
    state->cleaned_at = now_milliseconds();
    state->proof = maia_read_u16(payload);
  }
}

/* Handles every whole frame the buffer holds. */
static void consume_frames(driver *state) {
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
    consume_frames(state);
  }
  return 0;
}

/* Reads a little at a time for `milliseconds`: a Node that reads, but slowly. */
static void slow_pump(driver *state, int milliseconds) {
  const uint64_t deadline = now_milliseconds() + (uint64_t)milliseconds;
  while (now_milliseconds() < deadline) {
    struct pollfd descriptor = {.fd = state->events, .events = POLLIN};
    if (poll(&descriptor, 1U, 100) <= 0) {
      continue;
    }
    const size_t room = sizeof(state->buffer) - state->length;
    const ssize_t bytes =
        read(state->events, state->buffer + state->length,
             room < 2048U ? room : 2048U);
    if (bytes <= 0) {
      return;
    }
    state->length += (size_t)bytes;
    consume_frames(state);
    (void)usleep(200U * 1000U);
  }
}

static bool is_prepared(const driver *state) {
  return state->prepared_target != 0U || state->failed;
}
static bool is_started(const driver *state) {
  return state->started || state->failed;
}
static bool is_cleaned(const driver *state) { return state->cleaned; }
static bool has_marked(const driver *state) {
  return state->stdout_marked >= state->awaited_marked || state->failed;
}

static int spawn_helper(driver *state, const char *helper, const char *target) {
  int control[2];
  int events[2];
  if (pipe2(control, O_CLOEXEC) != 0 || pipe2(events, O_CLOEXEC) != 0) {
    return -1;
  }
  for (size_t index = 0U; index < MAIA_NONCE_BYTES; index += 1U) {
    state->nonce[index] = (uint8_t)(rand() & 0xFF);
  }
  for (size_t index = 0U; index < MAIA_LEASE_TOKEN_BYTES; index += 1U) {
    state->token[index] = (uint8_t)(rand() & 0xFF);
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
  if (state->order_violation) {
    return fail("a frame followed a failure that the Node would reject");
  }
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

/* LEASE: arms the lease; it goes between PREPARED and START. */
static int send_lease(driver *state, uint32_t milliseconds) {
  uint8_t payload[MAIA_LEASE_PAYLOAD_BYTES];
  size_t length = 0U;
  put_u32(payload, &length, milliseconds);
  memcpy(payload + length, state->token, MAIA_LEASE_TOKEN_BYTES);
  return send_frame(state, MAIA_MESSAGE_LEASE, payload, sizeof(payload));
}

/* A lease of 0 milliseconds sends none: the helper ends the tree with its control. */
static int start_with_lease(driver *state, uint32_t lease_milliseconds) {
  if (pump(state, is_prepared, DRIVER_TIMEOUT_MILLISECONDS) != 0 ||
      state->failed) {
    (void)fprintf(stderr, "failure=%s\n", state->failure);
    return fail("not prepared");
  }
  if (state->prepared_target != DRIVER_TARGET ||
      state->prepared_tier != MAIA_TIER_HARD_CONTAINMENT) {
    return fail("prepared target or tier");
  }
  if (lease_milliseconds != 0U && send_lease(state, lease_milliseconds) != 0) {
    return fail("lease not sent");
  }
  if (send_frame(state, MAIA_MESSAGE_START, NULL, 0U) != 0 ||
      pump(state, is_started, DRIVER_TIMEOUT_MILLISECONDS) != 0 ||
      !state->started) {
    return fail("not started");
  }
  return 0;
}

static int start(driver *state) { return start_with_lease(state, 0U); }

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
 * The bytes that make a target exit while the host's exit drain is paused: the
 * host's 256 KiB queue and the Node's pipe full, and part of the target's own
 * pipe too. A quarter of one pipe past the first two sits inside the window the
 * kernel's pipe size sets, whatever that size is on this machine.
 */
static size_t held_burst_bytes(void) {
  int channel[2];
  long pipe_bytes = 65536;
  if (pipe(channel) == 0) {
    const int size = fcntl(channel[0], F_GETPIPE_SZ);
    pipe_bytes = size > 0 ? size : pipe_bytes;
    (void)close(channel[0]);
    (void)close(channel[1]);
  }
  return 262144U + (size_t)pipe_bytes + (size_t)pipe_bytes / 4U;
}

/*
 * A target that writes and ends at once leaves output in its pipe when the
 * helper sees it exit. Every byte must reach the Node ahead of the exit frame.
 */
static int scenario_burst(driver *state, const char *target, const char *work,
                          uint32_t chunk_bytes, size_t written,
                          unsigned int hold_milliseconds, bool on_stderr) {
  char count[32];
  (void)snprintf(count, sizeof(count), "%zu", written);
  const char *const arguments[] = {on_stderr ? "burst-error" : "burst", count};
  limits bounds = roomy;
  bounds.chunk_bytes = chunk_bytes;
  if (send_launch(state, target, arguments, 2U, work, &bounds) != 0 ||
      start(state) != 0) {
    return fail("burst start");
  }
  /* A Node that reads late: the output waits in the pipes and the queue. */
  if (hold_milliseconds > 0U) {
    (void)usleep(hold_milliseconds * 1000U);
  }
  if (pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("burst run");
  }
  if (!state->exited || state->exit_kind != 1U || state->exit_code != 0U) {
    (void)fprintf(stderr, "failure=%s\n", state->failure);
    return fail("burst exit");
  }
  const size_t received = on_stderr ? state->stderr_bytes : state->stdout_bytes;
  if (received != written) {
    (void)fprintf(stderr, "output bytes: %zu of %zu\n", received, written);
    return fail("the exit reported a truncated stream");
  }
  if (state->output_after_terminal) {
    return fail("output followed the exit frame");
  }
  return expect_clean(state) != 0 ? 1 : finish(state, 0);
}

/*
 * A target floods its output and the Node does not read it. The host stops
 * reading, so the target's own write waits and nothing is lost, until the
 * stall limit; then it reports `output_saturated`, ends the tree and sends the
 * cleanup. The build of these scenarios shortens the limit to 1.5 s.
 *   stall-flood: no read at all: the failure arrives, the target is dead before
 *                the driver reads anything.
 *   stall-slow: a little progress each 200 ms, over three times the limit: no
 *               failure, the target stays alive, a terminate still cleans up.
 *   terminate-blocked: a terminate while the queue is full ends at once, in
 *               `output_incomplete` (the Node asked for the end, so the host
 *               never reports a saturation), and a clean cleanup follows.
 */
static int scenario_stall(driver *state, const char *target, const char *work,
                          const char *variant) {
  char pids[512];
  (void)snprintf(pids, sizeof(pids), "%s/pids", work);
  const char *const arguments[] = {"flood", pids};
  const bool stall = strcmp(variant, "stall-flood") == 0;
  if (send_launch(state, target, arguments, 2U, work, &roomy) != 0 ||
      start(state) != 0 || wait_for_file(pids, 5000) != 0) {
    return fail("flood start");
  }
  if (stall) {
    (void)usleep(3500U * 1000U);
    if (pids_alive(pids) != 0) {
      return fail("the target outlived the stall limit");
    }
  } else if (strcmp(variant, "stall-slow") == 0) {
    slow_pump(state, 5000);
    if (state->failed || pids_alive(pids) != 1) {
      (void)fprintf(stderr, "failure=%s\n", state->failure);
      return fail("a Node that reads slowly was treated as stalled");
    }
  } else {
    (void)usleep(1000U * 1000U);
  }
  const bool blocked_end = strcmp(variant, "terminate-blocked") == 0;
  const uint64_t asked_at = now_milliseconds();
  if (!stall && terminate(state) != 0) {
    return fail("terminate");
  }
  if (blocked_end) {
    /* Still not reading: the drain finds the queue and the pipe full. */
    (void)usleep(500U * 1000U);
  }
  if (pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("the cleanup proof never arrived");
  }
  if (blocked_end &&
      (!state->failed || strcmp(state->failure, "output_incomplete") != 0 ||
       state->exited)) {
    (void)fprintf(stderr, "failure=%s exited=%d\n", state->failure,
                  state->exited);
    return fail("the blocked end did not report output_incomplete");
  }
  if (blocked_end && now_milliseconds() - asked_at > 4000U) {
    return fail("the blocked end waited for the Node");
  }
  if (stall && (!state->failed ||
                strncmp(state->failure, "output_saturated queue_bytes=", 28U) !=
                    0)) {
    (void)fprintf(stderr, "failure=%s\n", state->failure);
    return fail("the stall did not end in output_saturated");
  }
  if (state->output_after_terminal || pids_alive(pids) != 0) {
    return fail("output followed the end, or the target survived");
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

/* --- the lease: detach, reattach and refuse -------------------------------- */

static int scenario_breakout(driver *state, const char *target,
                             const char *work, bool leased);

#define LEASE_MILLISECONDS 30000U
#define ATTACHED_FRAME_BYTES                                                   \
  (MAIA_FRAME_HEADER_BYTES + MAIA_ATTACHED_PAYLOAD_BYTES)

/* The abstract name a lease listens on, from the token alone. */
static void lease_name(const uint8_t token[MAIA_LEASE_TOKEN_BYTES],
                       char name[128]) {
  static const char digits[] = "0123456789abcdef";
  uint8_t digest[MAIA_NONCE_BYTES];
  (void)maia_sha256(token, MAIA_LEASE_TOKEN_BYTES, digest);
  size_t length = strlen(MAIA_LEASE_SOCKET_PREFIX);
  memcpy(name, MAIA_LEASE_SOCKET_PREFIX, length);
  for (size_t index = 0U; index < sizeof(digest); index += 1U) {
    name[length++] = digits[digest[index] >> 4U];
    name[length++] = digits[digest[index] & 15U];
  }
  name[length] = '\0';
}

/* Connects to the helper's control socket; -1 when nothing listens. */
static int lease_connect(const uint8_t token[MAIA_LEASE_TOKEN_BYTES]) {
  char name[128];
  lease_name(token, name);
  struct sockaddr_un address;
  memset(&address, 0, sizeof(address));
  address.sun_family = AF_UNIX;
  const size_t length = strlen(name);
  memcpy(address.sun_path + 1, name, length);
  const int peer = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
  if (peer < 0) {
    return -1;
  }
  const socklen_t size =
      (socklen_t)(offsetof(struct sockaddr_un, sun_path) + 1U + length);
  if (connect(peer, (const struct sockaddr *)&address, size) != 0) {
    (void)close(peer);
    return -1;
  }
  return peer;
}

static void attach_frame(uint8_t frame[MAIA_ATTACH_FRAME_BYTES], uint16_t type,
                         const uint8_t nonce[MAIA_NONCE_BYTES],
                         const uint8_t token[MAIA_LEASE_TOKEN_BYTES]) {
  memcpy(frame, "MAIAPH03", 8U);
  maia_write_u16(frame + 8U, MAIA_PROTOCOL_VERSION);
  maia_write_u16(frame + 10U, type);
  maia_write_u32(frame + 12U, MAIA_ATTACH_PAYLOAD_BYTES);
  memcpy(frame + 16U, nonce, MAIA_NONCE_BYTES);
  memcpy(frame + MAIA_FRAME_HEADER_BYTES, token, MAIA_LEASE_TOKEN_BYTES);
}

/*
 * The helper's answer to an ATTACH attempt: 1 for an ATTACHED frame, 2 for an
 * ATTACHED_REPLAY frame, 0 when it closed the connection without one, -1 when
 * it stayed silent for `milliseconds`.
 */
static int attach_answer(int peer, int milliseconds) {
  uint8_t reply[ATTACHED_FRAME_BYTES];
  size_t received = 0U;
  const uint64_t deadline = now_milliseconds() + (uint64_t)milliseconds;
  while (received < sizeof(reply)) {
    const uint64_t now = now_milliseconds();
    if (now >= deadline) {
      return -1;
    }
    struct pollfd waiting = {.fd = peer, .events = POLLIN};
    if (poll(&waiting, 1U, (int)(deadline - now)) <= 0) {
      continue;
    }
    const ssize_t bytes = read(peer, reply + received, sizeof(reply) - received);
    if (bytes < 0 && errno == EINTR) {
      continue;
    }
    if (bytes <= 0) {
      return received == 0U ? 0 : -1;
    }
    received += (size_t)bytes;
  }
  const uint16_t answered = maia_read_u16(reply + 10U);
  if (answered == MAIA_MESSAGE_ATTACHED_REPLAY) {
    return 2;
  }
  return answered == MAIA_MESSAGE_ATTACHED ? 1 : -1;
}

/* Sends `bytes` to the control socket; the helper must close without an answer. */
static int expect_refused(const driver *state, const uint8_t *bytes,
                          size_t length) {
  const int peer = lease_connect(state->token);
  if (peer < 0) {
    return fail("the control socket is not there");
  }
  /* A helper that already closed the connection is a refusal too. */
  const ssize_t written = write(peer, bytes, length);
  (void)written;
  const int answer = attach_answer(peer, 2500);
  (void)close(peer);
  return answer == 0 ? 0 : fail("the helper answered an ATTACH it must refuse");
}

/*
 * True once the helper is detached: a detached helper keeps a connection that
 * sends nothing, waiting for its ATTACH, where any other helper closes it at
 * once.
 */
static int wait_detached(const driver *state) {
  const uint64_t deadline = now_milliseconds() + 5000U;
  while (now_milliseconds() < deadline) {
    const int peer = lease_connect(state->token);
    if (peer < 0) {
      return fail("the control socket is not there");
    }
    struct pollfd waiting = {.fd = peer, .events = POLLIN};
    const int closed = poll(&waiting, 1U, 150);
    (void)close(peer);
    if (closed == 0) {
      return 0;
    }
    const struct timespec pause = {.tv_sec = 0, .tv_nsec = 20000000L};
    (void)nanosleep(&pause, NULL);
  }
  return fail("the helper never detached");
}

/* The Node's connection ends: both pipes close and a half frame is lost. */
static void disconnect(driver *state) {
  (void)close(state->control);
  (void)close(state->events);
  state->control = -1;
  state->events = -1;
  state->length = 0U;
}

/*
 * The Node's process dies: a Unix socket closed with bytes still unread resets
 * the peer instead of ending cleanly, so wait until the helper's last frame is
 * queued here, then close without reading it.
 */
static int disconnect_reset(driver *state) {
  const uint64_t deadline = now_milliseconds() + 5000U;
  int queued = 0;
  while (now_milliseconds() < deadline) {
    if (ioctl(state->control, FIONREAD, &queued) == 0 && queued > 0) {
      disconnect(state);
      return 0;
    }
    const struct timespec pause = {.tv_sec = 0, .tv_nsec = 10000000L};
    (void)nanosleep(&pause, NULL);
  }
  return fail("the helper wrote nothing to reset the connection with");
}

static bool is_attached(const driver *state) { return state->attached; }

/*
 * A new controller: connects, sends ATTACH with the launch nonce and the token
 * (and, with `end_tree`, a TERMINATE in the same write, which the helper must
 * not read before the attach) and waits for ATTACHED.
 */
static int reattach_with(driver *state, uint16_t type, bool end_tree) {
  const int peer = lease_connect(state->token);
  if (peer < 0) {
    return fail("the control socket is not there");
  }
  state->control = peer;
  state->events = dup(peer);
  state->length = 0U;
  state->attached = false;
  begin_batch(state);
  attach_frame(state->batch, type, state->nonce, state->token);
  state->batch_length = MAIA_ATTACH_FRAME_BYTES;
  if ((end_tree && terminate(state) != 0) || end_batch(state) != 0) {
    return fail("the ATTACH was not written");
  }
  if (pump(state, is_attached, DRIVER_TIMEOUT_MILLISECONDS) != 0 ||
      !state->attached) {
    return fail("the helper refused a valid ATTACH");
  }
  return 0;
}

static int reattach(driver *state, bool end_tree) {
  return reattach_with(state, MAIA_MESSAGE_ATTACH, end_tree);
}

/* A Node of this release: asks for the replay, and takes the stable indexes. */
static int reattach_replay(driver *state) {
  if (reattach_with(state, MAIA_MESSAGE_ATTACH_REPLAY, false) != 0) {
    return 1;
  }
  return state->attached_replay && !state->replay_unknown_flags
             ? 0
             : fail("the helper did not answer ATTACH_REPLAY with ATTACHED_REPLAY");
}

static bool has_bytes(const driver *state) {
  return state->stdout_bytes >= state->awaited_bytes || state->failed;
}

static int await_bytes(driver *state, size_t bytes) {
  state->awaited_bytes = bytes;
  if (pump(state, has_bytes, DRIVER_TIMEOUT_MILLISECONDS) != 0 ||
      state->stdout_bytes < bytes) {
    (void)fprintf(stderr, "stdout bytes %zu of %zu failure=%s\n",
                  state->stdout_bytes, bytes, state->failure);
    return fail("the output did not arrive");
  }
  return 0;
}

/* `gate.<n>` lets the gated target print its next line. */
static int open_gate(const char *work, int index) {
  char path[600];
  const int length = snprintf(path, sizeof(path), "%s/gate.%d", work, index);
  if (length < 0 || (size_t)length >= sizeof(path)) {
    return -1;
  }
  const int descriptor = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0600);
  if (descriptor < 0) {
    return -1;
  }
  const ssize_t written = write(descriptor, "go\n", 3U);
  (void)close(descriptor);
  return written == 3 ? 0 : -1;
}

/*
 * Launches a target that waits for `<work>/gate.<n>` files and writes its pid
 * to `<work>/gate.pid`: `arguments` are the ones after its mode, which this
 * adds with the gate prefix.
 */
static int gated_launch(driver *state, const char *target, const char *work,
                        const char *mode, const char *const *more,
                        size_t more_count, uint32_t lease_milliseconds,
                        long *pid) {
  char prefix[600];
  char pid_file[640];
  const char *arguments[8] = {mode, prefix};
  (void)snprintf(prefix, sizeof(prefix), "%s/gate", work);
  (void)snprintf(pid_file, sizeof(pid_file), "%s.pid", prefix);
  for (size_t index = 0U; index < more_count && index + 2U < 8U; index += 1U) {
    arguments[index + 2U] = more[index];
  }
  FILE *file = NULL;
  if (send_launch(state, target, arguments, more_count + 2U, work, &roomy) != 0 ||
      start_with_lease(state, lease_milliseconds) != 0 ||
      wait_for_file(pid_file, 5000) != 0 ||
      (file = fopen(pid_file, "r")) == NULL) {
    return fail("the gated target did not start");
  }
  const int found = fscanf(file, "%ld", pid);
  (void)fclose(file);
  return found == 1 && *pid > 0 ? 0 : fail("the gated target's pid");
}

/* Launches the gated target (it prints `lines` lines as the gates open). */
static int gated_start(driver *state, const char *target, const char *work,
                       int lines, uint32_t lease_milliseconds, long *pid) {
  char count[16];
  (void)snprintf(count, sizeof(count), "%d", lines);
  const char *const more[] = {count};
  return gated_launch(state, target, work, "gated", more, 1U, lease_milliseconds,
                      pid);
}

static int expect_alive(const driver *state, long pid) {
  if (!process_runs(pid)) {
    return fail("the tree ended with its control connection");
  }
  return process_runs(state->helper) ? 0 : fail("the helper ended with its control connection");
}

/*
 * The Node's connection closes while the tree runs, a new connection with the
 * token takes over and reads what the tree kept writing. `write_failure` ends
 * the Node's reading but keeps its writing end open: the helper finds the
 * lost connection by a failed write.
 */
static int scenario_detach_reattach(driver *state, const char *target,
                                    const char *work, bool write_failure) {
  long pid = 0;
  if (gated_start(state, target, work, 3, LEASE_MILLISECONDS, &pid) != 0 ||
      open_gate(work, 1) != 0 || await_bytes(state, 7U) != 0) {
    return fail("the first line");
  }
  if (write_failure) {
    (void)close(state->events);
    state->events = -1;
    if (open_gate(work, 2) != 0 || wait_detached(state) != 0) {
      return fail("a failed write did not detach the helper");
    }
    (void)close(state->control);
    state->control = -1;
    state->length = 0U;
  } else {
    disconnect(state);
    if (wait_detached(state) != 0 || open_gate(work, 2) != 0) {
      return fail("a closed control did not detach the helper");
    }
  }
  if (expect_alive(state, pid) != 0 || reattach(state, false) != 0) {
    return 1;
  }
  /* What the first connection took whole is 7 bytes of stdout, nothing else. */
  if (state->attached_stdout != 7U || state->attached_stderr != 0U) {
    (void)fprintf(stderr, "attached stdout=%llu stderr=%llu\n",
                  (unsigned long long)state->attached_stdout,
                  (unsigned long long)state->attached_stderr);
    return fail("ATTACHED reported the wrong offsets");
  }
  if (await_bytes(state, 14U) != 0) {
    return fail("the line written while detached was lost");
  }
  /* A second connection with the right token must not displace this one. */
  uint8_t frame[MAIA_ATTACH_FRAME_BYTES];
  attach_frame(frame, MAIA_MESSAGE_ATTACH, state->nonce, state->token);
  if (expect_refused(state, frame, sizeof(frame)) != 0) {
    return 1;
  }
  if (open_gate(work, 3) != 0 ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("the attached controller was displaced");
  }
  if (strcmp(state->stdout_text, "line 1\nline 2\nline 3\n") != 0 ||
      !state->exited || state->exit_kind != 1U || state->exit_code != 0U ||
      state->output_after_terminal) {
    (void)fprintf(stderr, "output=%s\n", state->stdout_text);
    return fail("the output across the detach is wrong");
  }
  return expect_clean(state) != 0 ? 1 : finish(state, 0);
}

/* The tree ends while the helper is detached: the new controller reads the end. */
static int scenario_detach_exit(driver *state, const char *target,
                                const char *work) {
  long pid = 0;
  if (gated_start(state, target, work, 1, LEASE_MILLISECONDS, &pid) != 0) {
    return 1;
  }
  disconnect(state);
  if (wait_detached(state) != 0 || open_gate(work, 1) != 0) {
    return 1;
  }
  const uint64_t deadline = now_milliseconds() + 5000U;
  while (process_runs(pid) && now_milliseconds() < deadline) {
    const struct timespec pause = {.tv_sec = 0, .tv_nsec = 20000000L};
    (void)nanosleep(&pause, NULL);
  }
  if (process_runs(pid) || !process_runs(state->helper)) {
    return fail("the tree did not end, or the helper left, while detached");
  }
  if (reattach(state, false) != 0 || state->attached_stdout != 0U ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("the end of the tree was not kept for the new controller");
  }
  if (strcmp(state->stdout_text, "line 1\n") != 0 || !state->exited ||
      state->exit_kind != 1U || state->exit_code != 0U) {
    (void)fprintf(stderr, "output=%s\n", state->stdout_text);
    return fail("the kept output or exit is wrong");
  }
  return expect_clean(state) != 0 ? 1 : finish(state, 0);
}

/*
 * A detached helper refuses every attempt that is not a whole ATTACH frame with
 * the launch nonce and the token, keeps the tree, and still takes the right
 * controller afterwards.
 */
static int scenario_detach_refuse(driver *state, const char *target,
                                  const char *work) {
  long pid = 0;
  if (gated_start(state, target, work, 1, LEASE_MILLISECONDS, &pid) != 0) {
    return 1;
  }
  disconnect(state);
  if (wait_detached(state) != 0) {
    return 1;
  }
  uint8_t frame[MAIA_ATTACH_FRAME_BYTES];
  uint8_t bad[MAIA_ATTACH_FRAME_BYTES];
  attach_frame(frame, MAIA_MESSAGE_ATTACH, state->nonce, state->token);
  memcpy(bad, frame, sizeof(bad));
  bad[MAIA_ATTACH_FRAME_BYTES - 1U] ^= 1U;
  if (expect_refused(state, bad, sizeof(bad)) != 0) {
    return fail("a wrong token");
  }
  memcpy(bad, frame, sizeof(bad));
  bad[16] ^= 1U;
  if (expect_refused(state, bad, sizeof(bad)) != 0) {
    return fail("a wrong nonce");
  }
  memcpy(bad, frame, sizeof(bad));
  maia_write_u16(bad + 10U, MAIA_MESSAGE_START);
  if (expect_refused(state, bad, sizeof(bad)) != 0) {
    return fail("the right nonce and token in a frame that is not ATTACH");
  }
  memset(bad, 0, sizeof(bad));
  if (expect_refused(state, bad, sizeof(bad)) != 0) {
    return fail("garbage");
  }
  /* Half a frame, then silence: the handshake times out. */
  const uint64_t started = now_milliseconds();
  if (expect_refused(state, frame, sizeof(frame) / 2U) != 0 ||
      now_milliseconds() - started < 800U) {
    return fail("a half frame was not given the handshake time, or not refused");
  }
  /* A silent connection holds the one handshake: a valid ATTACH is refused meanwhile. */
  const int squatter = lease_connect(state->token);
  if (squatter < 0) {
    return fail("the control socket is not there");
  }
  const int refused = expect_refused(state, frame, sizeof(frame));
  (void)close(squatter);
  if (refused != 0) {
    return fail("a second handshake was taken while one was pending");
  }
  if (expect_alive(state, pid) != 0 || reattach(state, false) != 0 ||
      open_gate(work, 1) != 0 ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("the right controller was not taken after the refusals");
  }
  return expect_clean(state) != 0 ? 1 : finish(state, 0);
}

/*
 * The one handshake slot frees the moment its connection ends: a controller
 * that connects right behind a silent connection that just closed is taken.
 * The helper of the stall build pauses after it refuses a connection, so the
 * silent one closes and the controller connects inside the gap on every run.
 */
static int scenario_detach_squat(driver *state, const char *target,
                                 const char *work) {
  long pid = 0;
  if (gated_start(state, target, work, 1, LEASE_MILLISECONDS, &pid) != 0) {
    return 1;
  }
  disconnect(state);
  if (wait_detached(state) != 0) {
    return 1;
  }
  const int squatter = lease_connect(state->token);
  if (squatter < 0) {
    return fail("the control socket is not there");
  }
  /* Refused: the squatter holds the handshake. The pause that follows is the gap. */
  uint8_t frame[MAIA_ATTACH_FRAME_BYTES];
  attach_frame(frame, MAIA_MESSAGE_ATTACH, state->nonce, state->token);
  const int refused = expect_refused(state, frame, sizeof(frame));
  (void)close(squatter);
  if (refused != 0) {
    return fail("a second handshake was taken while one was pending");
  }
  if (reattach(state, false) != 0) {
    return fail("a handshake that ended still held the slot");
  }
  if (open_gate(work, 1) != 0 ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("the controller did not finish the tree");
  }
  return expect_clean(state) != 0 ? 1 : finish(state, 0);
}

/*
 * The Node reads nothing while a target writes more than the pipe holds, so a
 * frame is half written when the connection ends. The new controller gets a
 * frame boundary and every byte: what the first connection took whole is in
 * ATTACHED, the rest is sent again from its start.
 */
static int scenario_detach_partial(driver *state, const char *target,
                                   const char *work) {
  const size_t written = 400U * 1024U;
  char count[32];
  (void)snprintf(count, sizeof(count), "%zu", written);
  const char *const arguments[] = {"burst", count};
  if (send_launch(state, target, arguments, 2U, work, &roomy) != 0 ||
      start_with_lease(state, LEASE_MILLISECONDS) != 0) {
    return fail("partial start");
  }
  /* Output fills the control pipe and the queue; nothing reads it. */
  (void)usleep(800000U);
  const size_t read_before = state->stdout_bytes;
  disconnect(state);
  if (wait_detached(state) != 0 || reattach(state, false) != 0 ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("the output after a half written frame did not arrive");
  }
  const size_t after = state->stdout_bytes - read_before;
  if (state->failed || !state->exited || state->exit_kind != 1U ||
      state->exit_code != 0U || state->attached_stdout + after != written) {
    (void)fprintf(stderr,
                  "failure=%s attached=%llu after=%zu of %zu\n", state->failure,
                  (unsigned long long)state->attached_stdout, after, written);
    return fail("a byte was lost or repeated across the cut");
  }
  return expect_clean(state) != 0 ? 1 : finish(state, 0);
}

/*
 * Nobody reads a detached helper's output, so the full queue is the lease's
 * hold and not a stall: the stall limit (1.5 s in the build that runs this)
 * must not end the tree, and the new controller finds it running.
 */
static int scenario_detach_stall(driver *state, const char *target,
                                 const char *work) {
  char pids[512];
  (void)snprintf(pids, sizeof(pids), "%s/pids", work);
  const char *const arguments[] = {"flood", pids};
  if (send_launch(state, target, arguments, 2U, work, &roomy) != 0 ||
      start_with_lease(state, LEASE_MILLISECONDS) != 0 ||
      wait_for_file(pids, 5000) != 0) {
    return fail("flood start");
  }
  disconnect(state);
  if (wait_detached(state) != 0) {
    return 1;
  }
  (void)usleep(3500U * 1000U);
  if (pids_alive(pids) != 1 || !process_runs(state->helper)) {
    return fail("the stall limit ended a detached tree");
  }
  if (reattach(state, false) != 0 || terminate(state) != 0 ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("the flood was not taken over and ended");
  }
  if (strncmp(state->failure, "output_saturated", 16U) == 0 ||
      state->output_after_terminal || pids_alive(pids) != 0) {
    (void)fprintf(stderr, "failure=%s\n", state->failure);
    return fail("the detached wait counted as a stall");
  }
  return expect_clean(state) != 0 ? 1 : finish(state, 0);
}

/*
 * A controller that dies with a reset is a lost connection, not a protocol
 * failure. The line the helper wrote to it is gone, and the next ATTACHED says
 * so: it counts 14 bytes written while this controller read 7.
 */
static int scenario_detach_reset(driver *state, const char *target,
                                 const char *work) {
  long pid = 0;
  if (gated_start(state, target, work, 3, LEASE_MILLISECONDS, &pid) != 0) {
    return 1;
  }
  disconnect(state);
  if (wait_detached(state) != 0 || reattach(state, false) != 0 ||
      open_gate(work, 1) != 0 || await_bytes(state, 7U) != 0) {
    return fail("the first controller did not attach");
  }
  if (open_gate(work, 2) != 0 || disconnect_reset(state) != 0) {
    return 1;
  }
  if (wait_detached(state) != 0 || expect_alive(state, pid) != 0 ||
      reattach(state, false) != 0 || state->attached_stdout != 14U ||
      open_gate(work, 3) != 0 ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("a reset connection ended the tree, or was not replaced");
  }
  if (strcmp(state->stdout_text, "line 1\nline 3\n") != 0 || !state->exited ||
      state->exit_kind != 1U || state->exit_code != 0U) {
    (void)fprintf(stderr, "output=%s\n", state->stdout_text);
    return fail("the output across the reset is wrong");
  }
  return expect_clean(state) != 0 ? 1 : finish(state, 0);
}

/* Bytes that follow the ATTACH are the new controller's: none may be dropped. */
static int scenario_detach_pipelined(driver *state, const char *target,
                                     const char *work) {
  long pid = 0;
  if (gated_start(state, target, work, 1, LEASE_MILLISECONDS, &pid) != 0) {
    return 1;
  }
  disconnect(state);
  if (wait_detached(state) != 0 || reattach(state, true) != 0 ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("a frame sent with the ATTACH was lost");
  }
  if (!state->exited || state->exit_kind != 0U || state->exit_signal != 4U ||
      process_runs(pid)) {
    return fail("the terminate sent with the ATTACH did not end the tree");
  }
  return expect_clean(state) != 0 ? 1 : finish(state, 0);
}

/* The lease runs out: the tree ends, and no attempt moves the deadline. */
static int scenario_detach_expiry(driver *state, const char *target,
                                  const char *work) {
  long pid = 0;
  if (gated_start(state, target, work, 1, 1000U, &pid) != 0) {
    return 1;
  }
  const uint64_t detached_at = now_milliseconds();
  disconnect(state);
  uint8_t bad[MAIA_ATTACH_FRAME_BYTES];
  attach_frame(bad, MAIA_MESSAGE_ATTACH, state->nonce, state->token);
  bad[MAIA_ATTACH_FRAME_BYTES - 1U] ^= 1U;
  for (int attempt = 0; attempt < 2; attempt += 1) {
    const struct timespec pause = {.tv_sec = 0, .tv_nsec = 250000000L};
    (void)nanosleep(&pause, NULL);
    if (expect_refused(state, bad, sizeof(bad)) != 0) {
      return 1;
    }
  }
  const uint64_t deadline = detached_at + 6000U;
  while (process_runs(state->helper) && now_milliseconds() < deadline) {
    const struct timespec pause = {.tv_sec = 0, .tv_nsec = 20000000L};
    (void)nanosleep(&pause, NULL);
  }
  const uint64_t elapsed = now_milliseconds() - detached_at;
  if (process_runs(state->helper) || elapsed < 950U || elapsed > 4500U) {
    (void)fprintf(stderr, "the helper ran for %llu ms\n",
                  (unsigned long long)elapsed);
    return fail("the lease did not end the tree at its length");
  }
  if (process_runs(pid)) {
    return fail("the tree survived the lease");
  }
  if (lease_connect(state->token) >= 0) {
    return fail("an ATTACH reached a helper whose lease ran out");
  }
  return finish(state, 0);
}

/* A lease armed before START keeps nothing before the tree runs. */
static int scenario_detach_before_start(driver *state, const char *target,
                                        const char *work) {
  char prefix[600];
  (void)snprintf(prefix, sizeof(prefix), "%s/gate", work);
  const char *const arguments[] = {"gated", prefix, "1"};
  if (send_launch(state, target, arguments, 3U, work, &roomy) != 0 ||
      pump(state, is_prepared, DRIVER_TIMEOUT_MILLISECONDS) != 0 ||
      state->failed || send_lease(state, LEASE_MILLISECONDS) != 0) {
    return fail("lease before start");
  }
  const uint64_t closed_at = now_milliseconds();
  const int result = finish(state, 0);
  return result != 0 ? result
         : now_milliseconds() - closed_at < 10000U
             ? 0
             : fail("the helper kept a tree that never started");
}

/* Every LEASE the helper must refuse ends the launch with its diagnostic. */
static int scenario_lease_invalid(driver *state, const char *target,
                                  const char *work, const char *variant) {
  char prefix[600];
  (void)snprintf(prefix, sizeof(prefix), "%s/gate", work);
  const char *const arguments[] = {"gated", prefix, "1"};
  const char *expected = "lease_invalid";
  /* Right length of lease and token bytes, one byte too few or too many. */
  uint8_t short_payload[MAIA_LEASE_PAYLOAD_BYTES - 1U] = {0};
  uint8_t long_payload[MAIA_LEASE_PAYLOAD_BYTES + 1U] = {0};
  maia_write_u32(short_payload, LEASE_MILLISECONDS);
  maia_write_u32(long_payload, LEASE_MILLISECONDS);
  if (send_launch(state, target, arguments, 3U, work, &roomy) != 0 ||
      pump(state, is_prepared, DRIVER_TIMEOUT_MILLISECONDS) != 0 ||
      state->failed) {
    return fail("lease-invalid launch");
  }
  int sent = 0;
  if (strcmp(variant, "lease-minimum") == 0) {
    sent = send_lease(state, MAIA_LEASE_MIN_MILLISECONDS - 1U);
  } else if (strcmp(variant, "lease-maximum") == 0) {
    sent = send_lease(state, MAIA_LEASE_MAX_MILLISECONDS + 1U);
  } else if (strcmp(variant, "lease-length") == 0) {
    sent = send_frame(state, MAIA_MESSAGE_LEASE, short_payload,
                      sizeof(short_payload));
  } else if (strcmp(variant, "lease-long") == 0) {
    sent = send_frame(state, MAIA_MESSAGE_LEASE, long_payload,
                      sizeof(long_payload));
  } else if (strcmp(variant, "lease-twice") == 0) {
    sent = send_lease(state, LEASE_MILLISECONDS) != 0
               ? -1
               : send_lease(state, LEASE_MILLISECONDS);
  } else {
    /* After START the tree runs: a LEASE is out of order. */
    expected = "protocol_invalid";
    sent = send_frame(state, MAIA_MESSAGE_START, NULL, 0U) != 0 ||
                   pump(state, is_started, DRIVER_TIMEOUT_MILLISECONDS) != 0
               ? -1
               : send_lease(state, LEASE_MILLISECONDS);
  }
  if (sent != 0 || pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("lease-invalid did not end");
  }
  if (!state->failed || strcmp(state->failure, expected) != 0) {
    (void)fprintf(stderr, "failure=%s\n", state->failure);
    return fail("the helper did not refuse the LEASE with its diagnostic");
  }
  return expect_clean(state) != 0 ? 1 : finish(state, 0);
}

static void forget_output(driver *state);

/* Reads what arrives until nothing has for `quiet` milliseconds. */
static void settle(driver *state, int quiet) {
  for (;;) {
    struct pollfd descriptor = {.fd = state->events, .events = POLLIN};
    if (poll(&descriptor, 1U, quiet) <= 0) {
      return;
    }
    const ssize_t bytes =
        read(state->events, state->buffer + state->length,
             sizeof(state->buffer) - state->length);
    if (bytes <= 0) {
      return;
    }
    state->length += (size_t)bytes;
    consume_frames(state);
  }
}

static bool has_line(const driver *state) {
  return (state->line_known && state->line_last >= state->awaited_line) ||
         state->failed;
}

static int await_line(driver *state, uint64_t line) {
  state->awaited_line = line;
  if (pump(state, has_line, DRIVER_TIMEOUT_MILLISECONDS) != 0 ||
      !state->line_known || state->line_last < line) {
    (void)fprintf(stderr, "line %llu of %llu failure=%s\n",
                  (unsigned long long)state->line_last,
                  (unsigned long long)line, state->failure);
    return fail("the numbered output did not arrive");
  }
  return 0;
}

/*
 * Every controller after a Node of this release asks for the replay, and takes
 * its indexes: they stay stable until a Node attaches without asking.
 */
static int expect_stable(const driver *state) {
  return state->replay_stable
             ? 0
             : fail("the helper's indexes are not stable for a replay Node");
}

/* The first Node leaves the pipes it launched the helper on, then attaches. */
static int adopt_with_replay(driver *state) {
  disconnect(state);
  return wait_detached(state) != 0 || reattach_replay(state) != 0 ||
                 expect_stable(state) != 0
             ? 1
             : 0;
}

/*
 * A Node that read one line and died with another unread: the next Node, asking
 * for the replay, gets both lines again by their old indexes, then the line
 * written while nobody was attached. Both of its adoptions are replay ones.
 */
static int scenario_detach_replay_reset(driver *state, const char *target,
                                        const char *work) {
  long pid = 0;
  if (gated_start(state, target, work, 3, LEASE_MILLISECONDS, &pid) != 0 ||
      adopt_with_replay(state) != 0 || state->replay_first != 0U ||
      open_gate(work, 1) != 0 || await_bytes(state, 7U) != 0) {
    return fail("the first replay Node did not take the first line");
  }
  if (open_gate(work, 2) != 0 || disconnect_reset(state) != 0 ||
      wait_detached(state) != 0 || expect_alive(state, pid) != 0) {
    return fail("the second line was not written to the lost connection");
  }
  forget_output(state);
  if (reattach_replay(state) != 0 || expect_stable(state) != 0 ||
      state->replay_first != 0U || state->attached_stdout != 14U ||
      state->attached_stderr != 0U || open_gate(work, 3) != 0 ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("the replay Node did not take the output over");
  }
  if (strcmp(state->stdout_text, "line 1\nline 2\nline 3\n") != 0 ||
      state->attached_frames != 3U || state->frame_changed || !state->exited ||
      state->exit_kind != 1U || state->exit_code != 0U) {
    (void)fprintf(stderr, "output=%s frames=%zu\n", state->stdout_text,
                  state->attached_frames);
    return fail("the lines were not replayed whole, in order, by their indexes");
  }
  return expect_clean(state) != 0 ? 1 : finish(state, 0);
}

/*
 * 300 frames of one line each, every one read: more chunks than the launch
 * holds unsent (256), and the next Node gets every one of them again, the same
 * frames by the same indexes, then the line that follows.
 */
static int scenario_detach_replay_chunks(driver *state, const char *target,
                                         const char *work) {
  const int lines = 300;
  size_t total = 0U;
  long pid = 0;
  if (gated_start(state, target, work, lines + 1, LEASE_MILLISECONDS, &pid) !=
          0 ||
      adopt_with_replay(state) != 0) {
    return fail("the first replay Node did not attach");
  }
  for (int line = 1; line <= lines; line += 1) {
    char text[32];
    total += (size_t)snprintf(text, sizeof(text), "line %d\n", line);
    if (open_gate(work, line) != 0 || await_bytes(state, total) != 0) {
      return fail("a line was not read as a frame of its own");
    }
  }
  disconnect(state);
  forget_output(state);
  if (wait_detached(state) != 0 || reattach_replay(state) != 0 ||
      expect_stable(state) != 0) {
    return fail("the next replay Node did not attach");
  }
  settle(state, 500);
  const size_t length = strlen(state->stdout_text);
  if (state->replay_first != 0U || state->attached_stdout != total ||
      state->attached_frames != 300U || state->next_frame != 300U ||
      state->frame_changed || length != total ||
      strncmp(state->stdout_text, "line 1\n", 7U) != 0 ||
      strcmp(state->stdout_text + length - 9U, "line 300\n") != 0) {
    (void)fprintf(stderr, "first=%llu frames=%zu next=%llu\n",
                  (unsigned long long)state->replay_first,
                  state->attached_frames, (unsigned long long)state->next_frame);
    return fail("the replay is not all 300 frames by their indexes");
  }
  if (open_gate(work, lines + 1) != 0 ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0 ||
      state->attached_frames != 301U || state->frame_changed) {
    return fail("the line after the replay did not follow it");
  }
  return expect_clean(state) != 0 ? 1 : finish(state, 0);
}

/*
 * More numbered output than the launch holds unsent, with no Node reading:
 * the helper keeps what it wrote to the Node that never read it, holds the
 * unsent output up to the launch's bound and holds the target back for the
 * rest. The next Node gets every byte once, from the first frame, whole to the
 * last line: output no Node has taken costs none the helper kept.
 */
static int scenario_detach_replay_tail(driver *state, const char *target,
                                       const char *work) {
  const int blocks = 40;
  char count[16];
  (void)snprintf(count, sizeof(count), "%d", blocks);
  const char *const more[] = {count, "1024", count};
  long pid = 0;
  state->track_lines = true;
  if (gated_launch(state, target, work, "numbered", more, 3U, LEASE_MILLISECONDS,
                   &pid) != 0) {
    return 1;
  }
  for (int block = 1; block <= blocks; block += 1) {
    if (open_gate(work, block) != 0) {
      return fail("a gate did not open");
    }
  }
  (void)usleep(1500U * 1000U);
  if (adopt_with_replay(state) != 0) {
    return 1;
  }
  const uint64_t last_line = (uint64_t)blocks * 1024U - 1U;
  if (await_line(state, last_line) != 0) {
    return 1;
  }
  settle(state, 300);
  if (state->replay_first != 0U ||
      state->attached_frame_bytes != (size_t)blocks * 16384U ||
      state->frame_changed || state->lines_broken != 0U ||
      state->line_last != last_line) {
    (void)fprintf(stderr,
                  "first=%llu frames=%zu bytes=%zu broken=%llu last=%llu\n",
                  (unsigned long long)state->replay_first,
                  state->attached_frames, state->attached_frame_bytes,
                  (unsigned long long)state->lines_broken,
                  (unsigned long long)state->line_last);
    return fail("the output nobody read did not all arrive once, whole");
  }
  return terminate(state) != 0 ||
                 pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0 ||
                 expect_clean(state) != 0
             ? fail("the tree did not end")
             : finish(state, 0);
}

/*
 * Numbered output a Node reads in full, in blocks of 16 KiB. After 64 blocks
 * the helper keeps exactly the 1 MiB it may, and the next Node gets all of it
 * again from the first frame. After 16 more the oldest has gone: the next Node
 * is told a later first frame and gets the newest output up to the bound, to
 * within one chunk, whole from there to the last line.
 */
static int scenario_detach_replay_bound(driver *state, const char *target,
                                        const char *work) {
  /* The bound written out, as the documentation states it: 1 MiB. */
  const size_t bound = 1048576U;
  const int at_bound = 64;
  const int blocks = at_bound + 16;
  char count[16];
  (void)snprintf(count, sizeof(count), "%d", blocks);
  const char *const more[] = {count, "1024", count};
  long pid = 0;
  state->track_lines = true;
  if (gated_launch(state, target, work, "numbered", more, 3U, LEASE_MILLISECONDS,
                   &pid) != 0 ||
      adopt_with_replay(state) != 0) {
    return fail("the first replay Node did not attach");
  }
  for (int block = 1; block <= blocks; block += 1) {
    if (open_gate(work, block) != 0 ||
        await_line(state, (uint64_t)block * 1024U - 1U) != 0) {
      return fail("a block was not read");
    }
    if (block != at_bound && block != blocks) {
      continue;
    }
    settle(state, 200);
    disconnect(state);
    if (wait_detached(state) != 0 || reattach_replay(state) != 0 ||
        expect_stable(state) != 0) {
      return fail("the next replay Node did not attach");
    }
    if (await_line(state, (uint64_t)block * 1024U - 1U) != 0) {
      return 1;
    }
    settle(state, 300);
    const size_t bytes = state->attached_frame_bytes;
    const bool whole = !state->frame_changed && state->lines_broken == 0U;
    const bool kept =
        block == at_bound
            ? state->replay_first == 0U && bytes == bound
            : state->replay_first != 0U && bytes <= bound &&
                  bytes + 16384U > bound;
    if (!whole || !kept) {
      (void)fprintf(stderr,
                    "block=%d first=%llu frames=%zu bytes=%zu broken=%llu\n",
                    block, (unsigned long long)state->replay_first,
                    state->attached_frames, bytes,
                    (unsigned long long)state->lines_broken);
      return fail(block == at_bound
                      ? "the output at the bound was not all kept"
                      : "the output past the bound is not the newest, whole");
    }
  }
  return terminate(state) != 0 ||
                 pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0 ||
                 expect_clean(state) != 0
             ? fail("the tree did not end")
             : finish(state, 0);
}

/*
 * A flood nobody reads while the helper is detached, over three adoptions (one
 * lost with a reset): the numbered output is whole from each replay to its last
 * line, the first index only moves forward, and no frame changes. The helper
 * never fails the output as saturated.
 */
static int scenario_detach_replay_flood(driver *state, const char *target,
                                        const char *work) {
  const char *const more[] = {"1024", "256", "0"};
  const uint64_t last_line = 1024U * 256U - 1U;
  const uint64_t goals[] = {3000U, 40000U, last_line};
  long pid = 0;
  uint64_t first = 0U;
  state->track_lines = true;
  if (gated_launch(state, target, work, "numbered", more, 3U, LEASE_MILLISECONDS,
                   &pid) != 0 ||
      adopt_with_replay(state) != 0) {
    return fail("the flood did not start");
  }
  for (size_t round = 0U; round < 3U; round += 1U) {
    if (await_line(state, goals[round]) != 0) {
      return 1;
    }
    if (state->lines_broken != 0U || state->frame_changed ||
        state->replay_first < first || state->failed) {
      (void)fprintf(stderr, "broken=%llu first=%llu failure=%s\n",
                    (unsigned long long)state->lines_broken,
                    (unsigned long long)state->replay_first, state->failure);
      return fail("the numbered output broke across an adoption");
    }
    first = state->replay_first;
    if (round == 2U) {
      break;
    }
    if (round == 0U) {
      if (disconnect_reset(state) != 0) {
        return 1;
      }
    } else {
      disconnect(state);
    }
    if (wait_detached(state) != 0) {
      return 1;
    }
    (void)usleep(300U * 1000U);
    if (expect_alive(state, pid) != 0 || reattach_replay(state) != 0 ||
        expect_stable(state) != 0) {
      return fail("a replay Node could not take the flood over");
    }
  }
  return terminate(state) != 0 ||
                 pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0 ||
                 state->failed || expect_clean(state) != 0
             ? fail("the flood did not end cleanly")
             : finish(state, 0);
}

/*
 * A Node that attaches without asking for the replay gets today's answer and no
 * replay, and from then on the indexes are not stable: the next Node that asks
 * for the replay is told so, and gets no frame again.
 */
static int scenario_detach_replay_classic(driver *state, const char *target,
                                          const char *work) {
  long pid = 0;
  if (gated_start(state, target, work, 4, LEASE_MILLISECONDS, &pid) != 0 ||
      adopt_with_replay(state) != 0 || open_gate(work, 1) != 0 ||
      await_bytes(state, 7U) != 0 || open_gate(work, 2) != 0 ||
      disconnect_reset(state) != 0 || wait_detached(state) != 0) {
    return fail("the replay Node did not read the first line");
  }
  if (reattach(state, false) != 0 || state->attached_replay ||
      state->attached_stdout != 14U) {
    return fail("a classic ATTACH was not answered with ATTACHED");
  }
  settle(state, 400);
  if (state->attached_frames != 0U || open_gate(work, 3) != 0 ||
      await_bytes(state, 14U) != 0) {
    return fail("a classic ATTACH was sent a replay");
  }
  disconnect(state);
  if (wait_detached(state) != 0 ||
      reattach_with(state, MAIA_MESSAGE_ATTACH_REPLAY, false) != 0 ||
      !state->attached_replay || state->replay_stable ||
      state->replay_unknown_flags || state->attached_stdout != 21U) {
    return fail("a replay asked for after a classic ATTACH was not refused");
  }
  settle(state, 400);
  if (state->attached_frames != 0U || open_gate(work, 4) != 0 ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0 ||
      state->stdout_bytes != 21U || state->frame_changed) {
    return fail("the output after the classic ATTACH is wrong");
  }
  return expect_clean(state) != 0 ? 1 : finish(state, 0);
}

/*
 * What a Node of this release does against any helper: ask for the replay, and
 * on a close with no answer (a helper that does not know it) attach as before.
 * The refused attempt must not cost the tree, the lease or the next attach.
 */
static int scenario_detach_probe(driver *state, const char *target,
                                 const char *work) {
  long pid = 0;
  if (gated_start(state, target, work, 2, LEASE_MILLISECONDS, &pid) != 0 ||
      open_gate(work, 1) != 0 || await_bytes(state, 7U) != 0) {
    return fail("the first line");
  }
  disconnect(state);
  if (wait_detached(state) != 0) {
    return 1;
  }
  const int peer = lease_connect(state->token);
  uint8_t frame[MAIA_ATTACH_FRAME_BYTES];
  attach_frame(frame, MAIA_MESSAGE_ATTACH_REPLAY, state->nonce, state->token);
  if (peer < 0 || write(peer, frame, sizeof(frame)) != (ssize_t)sizeof(frame)) {
    return fail("the probe was not sent");
  }
  const int answer = attach_answer(peer, 2500);
  (void)close(peer);
  (void)fprintf(stderr, "probe: %s\n",
                answer == 0 ? "no answer" : "answered with the replay");
  if (answer != 0 && answer != 2) {
    return fail("the probe got a frame that is not ATTACHED_REPLAY");
  }
  if (answer == 2) {
    /* The probe attached and its connection is gone: the helper detaches again. */
    if (wait_detached(state) != 0) {
      return 1;
    }
  }
  if (expect_alive(state, pid) != 0 || reattach(state, false) != 0 ||
      state->attached_stdout != 7U || open_gate(work, 2) != 0 ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("the attach after the probe did not take the tree over");
  }
  return !state->exited || state->exit_code != 0U || expect_clean(state) != 0
             ? fail("the tree did not end as it would without a probe")
             : finish(state, 0);
}

static int scenario_lease(driver *state, const char *target, const char *work,
                          const char *name) {
  (void)signal(SIGPIPE, SIG_IGN);
  if (strcmp(name, "detach-reattach") == 0) {
    return scenario_detach_reattach(state, target, work, false);
  }
  if (strcmp(name, "detach-write-failure") == 0) {
    return scenario_detach_reattach(state, target, work, true);
  }
  if (strcmp(name, "detach-exit") == 0) {
    return scenario_detach_exit(state, target, work);
  }
  if (strcmp(name, "detach-refuse") == 0) {
    return scenario_detach_refuse(state, target, work);
  }
  if (strcmp(name, "detach-squat") == 0) {
    return scenario_detach_squat(state, target, work);
  }
  if (strcmp(name, "detach-partial") == 0) {
    return scenario_detach_partial(state, target, work);
  }
  if (strcmp(name, "detach-stall") == 0) {
    return scenario_detach_stall(state, target, work);
  }
  if (strcmp(name, "detach-reset") == 0) {
    return scenario_detach_reset(state, target, work);
  }
  if (strcmp(name, "detach-replay-reset") == 0) {
    return scenario_detach_replay_reset(state, target, work);
  }
  if (strcmp(name, "detach-replay-chunks") == 0) {
    return scenario_detach_replay_chunks(state, target, work);
  }
  if (strcmp(name, "detach-replay-tail") == 0) {
    return scenario_detach_replay_tail(state, target, work);
  }
  if (strcmp(name, "detach-replay-bound") == 0) {
    return scenario_detach_replay_bound(state, target, work);
  }
  if (strcmp(name, "detach-replay-flood") == 0) {
    return scenario_detach_replay_flood(state, target, work);
  }
  if (strcmp(name, "detach-replay-classic") == 0) {
    return scenario_detach_replay_classic(state, target, work);
  }
  if (strcmp(name, "detach-probe") == 0) {
    return scenario_detach_probe(state, target, work);
  }
  if (strcmp(name, "detach-pipelined") == 0) {
    return scenario_detach_pipelined(state, target, work);
  }
  if (strcmp(name, "detach-expiry") == 0) {
    return scenario_detach_expiry(state, target, work);
  }
  if (strcmp(name, "detach-before-start") == 0) {
    return scenario_detach_before_start(state, target, work);
  }
  if (strcmp(name, "detach-breakout") == 0) {
    return scenario_breakout(state, target, work, true);
  }
  if (strncmp(name, "lease-", 6U) == 0) {
    return scenario_lease_invalid(state, target, work, name);
  }
  return fail("unknown lease scenario");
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

/*
 * With `leased`, the socket the target tries to reach is the helper's own
 * control socket: a contained target must not even connect to it.
 */
static int scenario_breakout(driver *state, const char *target,
                             const char *work, bool leased) {
  char socket_name[128];
  int listener = -1;
  if (leased) {
    lease_name(state->token, socket_name);
  } else {
    (void)snprintf(socket_name, sizeof(socket_name), "maia-breakout-%d",
                   (int)getpid());
    listener = listen_abstract(socket_name);
  }
  const char *const arguments[] = {"breakout", socket_name};
  if ((!leased && listener < 0) ||
      send_launch(state, target, arguments, 2U, work, &roomy) != 0 ||
      start_with_lease(state, leased ? LEASE_MILLISECONDS : 0U) != 0) {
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
  if (listener >= 0) {
    (void)close(listener);
  }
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

/* Whether the target's whole report line has arrived. */
static bool limits_report_complete(const driver *state) {
  const char *report = strstr(state->stdout_text, "raised:");
  return report != NULL && strchr(report, '\n') != NULL;
}

/* Whether the run has ended, by any frame that ends it. */
static bool run_ended(const driver *state) {
  return state->failed || state->exited || state->cleaned;
}

static bool reported_limits(const driver *state) {
  return limits_report_complete(state) || run_ended(state);
}

/*
 * Why the driver must not open the vendor-limits gate, or NULL when it may:
 * the target raises its limits only after the gate, so a run that has
 * already ended, even in the same read as the report, failed for another
 * reason. A mask of 3 shows that both limit files took a write.
 */
static const char *limits_gate_refusal(const driver *state) {
  if (run_ended(state)) {
    return "the run ended before the target raised its limits";
  }
  unsigned int raised = 0U;
  const char *found = strstr(state->stdout_text, "raised:");
  if (!limits_report_complete(state) ||
      sscanf(found, "raised:%u", &raised) != 1 || raised != 3U) {
    (void)fprintf(stderr, "raised mask %u (1 memory.max, 2 pids.max)\n",
                  raised);
    return "the vendor-sandbox target could not write its limits";
  }
  return NULL;
}

/* Writes `<work>/<name>` into `path`; -1 when it does not fit whole. */
static int work_file(char path[600], const char *work, const char *name) {
  const int length = snprintf(path, 600U, "%s/%s", work, name);
  return length < 0 || length >= 600 ? -1 : 0;
}

/*
 * The vendor-limits gate and marker paths, or why the scenario must not
 * start: a path cut short could name the same file for both, so opening
 * the gate would create the marker, and a file left by an earlier run
 * would stand in for one this run has not made.
 */
static const char *vendor_limits_files(const char *work, char gate[600],
                                       char marker[600]) {
  struct stat metadata;
  if (work_file(gate, work, "gate.1") != 0 ||
      work_file(marker, work, "raised.1") != 0) {
    return "the vendor-limits work path is too long";
  }
  if (lstat(gate, &metadata) == 0 || lstat(marker, &metadata) == 0) {
    return "a vendor-limits gate or marker already exists";
  }
  return NULL;
}

static bool run_failed(const driver *state) {
  return state->failed || state->cleaned;
}

/*
 * The cost of the vendor-sandbox mode, pinned: Landlock no longer keeps the
 * target out of /sys, so it can raise its own limits; the once-a-second
 * containment check must then fail the run and remove the tree. The failure
 * frame ends the output, so the target raises its limits only after the
 * driver has read its whole report line and opened the gate. The helper
 * reports a failed accounting read with the same code, so the run counts
 * only when the target's marker shows both limits had changed by the time
 * the failure arrived.
 */
static int scenario_vendor_limits(driver *state, const char *target,
                                  const char *work) {
  char gate[600];
  char marker[600];
  const char *unusable = vendor_limits_files(work, gate, marker);
  if (unusable != NULL) {
    return fail(unusable);
  }
  const char *const arguments[] = {"raise-limits", gate, marker};
  if (send_launch(state, target, arguments, 3U, work, &roomy) != 0 ||
      start(state) != 0 ||
      pump(state, reported_limits, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("vendor-limits start");
  }
  const char *refusal = limits_gate_refusal(state);
  if (refusal != NULL) {
    (void)fprintf(stderr, "failure=%s\n", state->failure);
    return fail(refusal);
  }
  if (open_gate(work, 1) != 0 ||
      pump(state, run_failed, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("vendor-limits run");
  }
  const bool changed = access(marker, F_OK) == 0;
  if (pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("vendor-limits cleanup");
  }
  if (!changed) {
    return fail("the run failed before the target changed a limit");
  }
  if (!state->failed || strcmp(state->failure, "containment_lost") != 0) {
    (void)fprintf(stderr, "failure=%s\n", state->failure);
    return fail("a raised limit did not fail the run");
  }
  return finish(state, 2);
}

/* Appends one helper event frame to the driver's read buffer. */
static void queue_event(driver *state, uint16_t type, const uint8_t *payload,
                        uint32_t length) {
  uint8_t *frame = state->buffer + state->length;
  memset(frame, 0, MAIA_FRAME_HEADER_BYTES);
  maia_write_u16(frame + 10U, type);
  maia_write_u32(frame + 12U, length);
  memcpy(frame + MAIA_FRAME_HEADER_BYTES, payload, length);
  state->length += MAIA_FRAME_HEADER_BYTES + length;
}

/*
 * The vendor-limits gate on frames alone, with no helper: a report alone
 * opens it, and the same report read in one piece with a containment
 * failure and cleanup, which the helper may queue before the gate opens,
 * does not. Each case starts from a fresh driver state.
 */
static int scenario_vendor_limits_ended_early(driver *state) {
  static const char report[] = "raised:3\n";
  static const char reason[] = "containment_lost";
  uint8_t failure[6U + sizeof(reason)] = {0};
  maia_write_u16(failure + 4U, (uint16_t)(sizeof(reason) - 1U));
  memcpy(failure + 6U, reason, sizeof(reason) - 1U);
  uint8_t cleanup[2] = {0};
  maia_write_u16(cleanup, PROOF_LINUX_CGROUP_EMPTY);
  queue_event(state, MAIA_MESSAGE_STDOUT_DATA, (const uint8_t *)report,
              sizeof(report) - 1U);
  consume_frames(state);
  if (!reported_limits(state) || limits_gate_refusal(state) != NULL) {
    return fail("a whole report alone did not open the gate");
  }
  memset(state, 0, sizeof(*state));
  queue_event(state, MAIA_MESSAGE_STDOUT_DATA, (const uint8_t *)report,
              sizeof(report) - 1U);
  queue_event(state, MAIA_MESSAGE_FAILED, failure,
              (uint32_t)(6U + sizeof(reason) - 1U));
  queue_event(state, MAIA_MESSAGE_CLEANUP, cleanup, sizeof(cleanup));
  consume_frames(state);
  if (!reported_limits(state) || limits_gate_refusal(state) == NULL) {
    return fail("a run that ended before the gate opened it");
  }
  return 0;
}

/*
 * The vendor-limits paths with no helper: a work path one byte too long
 * for the gate is refused, and so is a marker an earlier run left; the
 * fresh work directory itself is accepted.
 */
static int scenario_vendor_limits_files(const char *work) {
  char gate[600];
  char marker[600];
  char long_work[601];
  memset(long_work, 'w', sizeof(long_work) - 1U);
  long_work[0] = '/';
  long_work[sizeof(long_work) - 1U] = '\0';
  if (vendor_limits_files(long_work, gate, marker) == NULL) {
    return fail("a work path too long for the gate was accepted");
  }
  if (vendor_limits_files(work, gate, marker) != NULL) {
    return fail("a fresh work directory was refused");
  }
  const int descriptor =
      open(marker, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
  if (descriptor < 0) {
    return fail("create a stale marker");
  }
  (void)close(descriptor);
  if (vendor_limits_files(work, gate, marker) == NULL) {
    return fail("a marker left by an earlier run was accepted");
  }
  return 0;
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
    const char *const siblings[] = {"checkout", "worktrees", "maia"};
    for (size_t index = 0U; index < 3U; index += 1U) {
      (void)snprintf(path, sizeof(path), "%s/shared/%s", work,
                     siblings[index]);
      if (mkdir(path, 0700) != 0) {
        return -1;
      }
    }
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
 * Input sent while the target reads nothing, more than its pipe and the
 * host's 64 KiB pending input hold, as a turn with an image is: the host holds
 * what has no room and, once the target reads, hands it every byte in order.
 */
static int scenario_input_burst(driver *state, const char *target,
                                const char *work) {
  char gate[600];
  (void)snprintf(gate, sizeof(gate), "%s/gate.1", work);
  const char *const arguments[] = {"gated-echo", gate};
  limits bounds = roomy;
  bounds.pipe_input = true;
  if (send_launch(state, target, arguments, 2U, work, &bounds) != 0 ||
      start(state) != 0) {
    return fail("input-burst start");
  }
  uint8_t chunk[4096];
  memset(chunk, 'x', sizeof(chunk));
  const size_t frames = 48U;
  for (size_t frame = 0U; frame < frames; frame += 1U) {
    if (send_frame(state, MAIA_MESSAGE_STDIN_DATA, chunk, sizeof(chunk)) != 0) {
      return fail("send input burst");
    }
  }
  if (open_gate(work, 1) != 0 ||
      send_frame(state, MAIA_MESSAGE_STDIN_CLOSE, NULL, 0U) != 0 ||
      await_bytes(state, frames * sizeof(chunk)) != 0 ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("input burst not echoed");
  }
  if (!state->exited || state->exit_kind != 1U || state->exit_code != 0U ||
      state->stdout_bytes != frames * sizeof(chunk)) {
    (void)fprintf(stderr, "stdout bytes %zu failure=%s\n", state->stdout_bytes,
                  state->failure);
    return fail("input burst exit or output");
  }
  return expect_clean(state) != 0 ? 1 : finish(state, 0);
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
      fchmod(fileno(file), 0700) != 0 || fclose(file) != 0) {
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
  /* Change the file this scenario wrote, through its descriptor, never a
   * path another process could swap in between. */
  const int copied = open(copy, O_RDONLY | O_NOFOLLOW | O_CLOEXEC);
  if (copied < 0) {
    return fail("open target copy");
  }
  if (fchown(copied, (uid_t)-1, getgid()) != 0 ||
      fchmod(copied, world ? 0757 : 0775) != 0) {
    (void)close(copied);
    return fail("chmod target");
  }
  if (close(copied) != 0) {
    return fail("close target copy");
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

/* --- a person's Terminal (tier 4) ------------------------------------- */

static int send_terminal_launch(driver *state, uint16_t tier,
                                const char *const *arguments,
                                size_t argument_count, const char *directory,
                                uint16_t columns, uint16_t rows) {
  uint8_t payload[4096];
  size_t length = 0U;
  put_u16(payload, &length, DRIVER_TARGET);
  put_u16(payload, &length, tier);
  put_u64(payload, &length, roomy.cpu_milliseconds);
  put_u64(payload, &length, roomy.memory_bytes);
  put_u32(payload, &length, roomy.processes);
  put_u64(payload, &length, roomy.wall_milliseconds);
  put_u16(payload, &length, 1U);
  put_u16(payload, &length, 0U);
  put_string(payload, &length, DRIVER_SHELL, false);
  put_string(payload, &length, directory, false);
  put_u16(payload, &length, (uint16_t)argument_count);
  for (size_t index = 0U; index < argument_count; index += 1U) {
    put_string(payload, &length, arguments[index], false);
  }
  put_u16(payload, &length, 2U);
  put_string(payload, &length, "PATH", true);
  put_string(payload, &length, "/usr/bin:/bin", false);
  /* No escape sequences: readline treats a dumb terminal plainly. */
  put_string(payload, &length, "TERM", true);
  put_string(payload, &length, "dumb", false);
  put_u32(payload, &length, 16384U);
  put_u32(payload, &length, 65536U);
  put_u32(payload, &length, 262144U);
  put_string(payload, &length, DRIVER_TERMINAL_ID, true);
  put_u16(payload, &length, DRIVER_TERMINAL_GENERATION);
  put_u32(payload, &length, DRIVER_TERMINAL_SEQUENCE);
  put_u16(payload, &length, columns);
  put_u16(payload, &length, rows);
  state->terminal_sequence = DRIVER_TERMINAL_SEQUENCE;
  return send_frame(state, MAIA_MESSAGE_LAUNCH, payload, length);
}

/* Every terminal operation names the Terminal and the next sequence. */
static size_t put_terminal_identity(driver *state, uint8_t *payload) {
  size_t length = 0U;
  put_string(payload, &length, DRIVER_TERMINAL_ID, true);
  put_u16(payload, &length, DRIVER_TERMINAL_GENERATION);
  state->terminal_sequence += 1U;
  put_u32(payload, &length, state->terminal_sequence);
  return length;
}

static int terminal_write(driver *state, const char *text) {
  uint8_t payload[2048];
  size_t length = put_terminal_identity(state, payload);
  const size_t size = strlen(text);
  put_string(payload, &length, "input_driver", true);
  state->input_sequence += 1U;
  put_u32(payload, &length, state->input_sequence);
  put_u32(payload, &length, (uint32_t)size);
  if (size > 1024U ||
      maia_sha256((const uint8_t *)text, size, payload + length) != 0) {
    return -1;
  }
  length += MAIA_NONCE_BYTES;
  memcpy(payload + length, text, size);
  length += size;
  return send_frame(state, MAIA_MESSAGE_TERMINAL_WRITE, payload, length);
}

static int terminal_resize(driver *state, uint16_t columns, uint16_t rows) {
  uint8_t payload[256];
  size_t length = put_terminal_identity(state, payload);
  put_u16(payload, &length, columns);
  put_u16(payload, &length, rows);
  return send_frame(state, MAIA_MESSAGE_TERMINAL_RESIZE, payload, length);
}

/* 1 is SIGHUP, 2 SIGINT, 3 SIGTERM. */
static int terminal_signal(driver *state, uint16_t code) {
  uint8_t payload[256];
  size_t length = put_terminal_identity(state, payload);
  put_u16(payload, &length, code);
  return send_frame(state, MAIA_MESSAGE_TERMINAL_SIGNAL, payload, length);
}

static int terminal_close(driver *state) {
  uint8_t payload[256];
  const size_t length = put_terminal_identity(state, payload);
  return send_frame(state, MAIA_MESSAGE_TERMINAL_CLOSE, payload, length);
}

static bool is_acknowledged(const driver *state) {
  return state->acknowledged_count >= state->awaited_acknowledgements ||
         state->failed || state->exited;
}

static bool shows_text(const driver *state) {
  return strstr(state->stdout_text, state->awaited_text) != NULL ||
         state->failed || state->exited;
}

/* Waits for `operation` to be acknowledged and, unless NULL, for `text`. */
static int expect_terminal(driver *state, uint16_t operation,
                           const char *text) {
  state->awaited_acknowledgements = state->acknowledged_count + 1U;
  if (pump(state, is_acknowledged, DRIVER_TIMEOUT_MILLISECONDS) != 0 ||
      state->acknowledged_count < state->awaited_acknowledgements ||
      state->acknowledged[state->acknowledged_count - 1U] != operation) {
    (void)fprintf(stderr, "operation=%u failure=%s output=%s\n", operation,
                  state->failure, state->stdout_text);
    return fail("terminal operation not acknowledged");
  }
  state->awaited_text = text;
  if (text != NULL &&
      (pump(state, shows_text, DRIVER_TIMEOUT_MILLISECONDS) != 0 ||
       strstr(state->stdout_text, text) == NULL)) {
    (void)fprintf(stderr, "awaited=%s output=%s\n", text, state->stdout_text);
    return fail("terminal output missing");
  }
  return 0;
}

static void forget_output(driver *state) {
  state->stdout_length = 0U;
  state->stdout_text[0] = '\0';
}

/* Job control works only where the shell owns its terminal. */
static int expect_controlling_terminal(const driver *state) {
  return strstr(state->stdout_text, "no job control") == NULL &&
                 strstr(state->stdout_text, "terminal process group") == NULL
             ? 0
             : fail("the shell does not own its terminal");
}

/* A lease of 0 milliseconds sends none. */
static int start_terminal_with_lease(driver *state,
                                     uint32_t lease_milliseconds) {
  if (pump(state, is_prepared, DRIVER_TIMEOUT_MILLISECONDS) != 0 ||
      state->failed) {
    (void)fprintf(stderr, "failure=%s\n", state->failure);
    return fail("terminal not prepared");
  }
  if (state->prepared_target != DRIVER_TARGET ||
      state->prepared_tier != MAIA_TIER_LOCAL_USER_INTERACTIVE_TERMINAL ||
      state->prepared_capabilities != MAIA_LINUX_TERMINAL_CAPABILITY_BITMAP) {
    return fail("prepared target, tier or capabilities");
  }
  if (lease_milliseconds != 0U && send_lease(state, lease_milliseconds) != 0) {
    return fail("lease not sent");
  }
  if (send_frame(state, MAIA_MESSAGE_START, NULL, 0U) != 0 ||
      pump(state, is_started, DRIVER_TIMEOUT_MILLISECONDS) != 0 ||
      !state->started_terminal) {
    return fail("terminal not started");
  }
  return 0;
}

static int start_terminal(driver *state) {
  return start_terminal_with_lease(state, 0U);
}

static int expect_terminal_clean(const driver *state) {
  if (!state->cleaned || state->proof != PROOF_KNOWN_DESCENDANTS_ABSENT) {
    (void)fprintf(stderr, "cleaned=%d proof=%u failure=%s\n", state->cleaned,
                  state->proof, state->failure);
    return fail("cleanup proof is not cooperative_known_descendants_absent");
  }
  return 0;
}

/*
 * Runs a foreground job that traps `trap_name`, signals it once the job
 * itself reports that it owns the terminal (its process group is the PTY's
 * foreground group, read from /proc), and expects the job to catch the signal
 * while the shell lives on. No sleep: the job's own readiness is the event.
 * The echoed command line holds `$((..))` unexpanded, so a marker found in
 * the output was printed by the job, not echoed.
 */
static int signal_foreground_job(driver *state, uint16_t code,
                                 const char *trap_name) {
  char command[640];
  (void)snprintf(
      command, sizeof(command),
      "sh -c 'trap \"echo caught-$((4+4)); exit 0\" %s; "
      "while read -r a b c d e f g h _ < /proc/self/stat && [ \"$e\" != \"$h\" ]; "
      "do :; done; echo owned-$((6*7)); while :; do sleep 1; done'\n",
      trap_name);
  forget_output(state);
  if (terminal_write(state, command) != 0 ||
      expect_terminal(state, 1U, "owned-42") != 0) {
    return fail("the foreground job did not take the terminal");
  }
  forget_output(state);
  if (terminal_signal(state, code) != 0 ||
      expect_terminal(state, 3U, "caught-8") != 0) {
    (void)fprintf(stderr, "signal=%u output=%s failure=%s\n", code,
                  state->stdout_text, state->failure);
    return fail("the signal did not reach the foreground job");
  }
  forget_output(state);
  if (terminal_write(state, "echo after-$((4+5))\n") != 0 ||
      expect_terminal(state, 1U, "after-9") != 0) {
    return fail("the shell did not survive the signal");
  }
  return 0;
}

/*
 * A write, a resize and a signal that reach the helper after it began to end
 * the Terminal (a close read in the same pass puts it there at once) are not
 * carried out or acknowledged, but must not cost the Node the close
 * acknowledgement or the cleanup proof.
 */
static int scenario_terminal_operation_after_end(driver *state,
                                                 const char *work) {
  const char *const arguments[] = {"--noprofile", "--norc", "-i"};
  if (send_terminal_launch(state, MAIA_TIER_LOCAL_USER_INTERACTIVE_TERMINAL,
                           arguments, 3U, work, 80U, 24U) != 0 ||
      start_terminal(state) != 0) {
    return 1;
  }
  begin_batch(state);
  if (terminal_close(state) != 0 || terminal_write(state, "echo late\n") != 0 ||
      terminal_resize(state, 90U, 40U) != 0 || terminal_signal(state, 3U) != 0 ||
      end_batch(state) != 0) {
    return fail("batching the late operations");
  }
  if (pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("the cleanup proof never arrived");
  }
  if (state->failed || state->acknowledged_count != 1U ||
      state->acknowledged[0] != 4U ||
      state->acknowledged_sequence[0] != DRIVER_TERMINAL_SEQUENCE + 1U ||
      state->acknowledged_identity_wrong ||
      state->close_proof != PROOF_KNOWN_DESCENDANTS_ABSENT ||
      state->acknowledged_after_cleanup) {
    (void)fprintf(stderr, "failure=%s acknowledged=%zu first=%u sequence=%u\n",
                  state->failure, state->acknowledged_count,
                  state->acknowledged[0], state->acknowledged_sequence[0]);
    return fail("a late operation was acknowledged or cost the close");
  }
  return expect_terminal_clean(state) != 0 ? 1 : finish(state, 0);
}

/*
 * A process that left the Terminal's cgroup, ignores SIGHUP and keeps the
 * PTY's slave open: the tty's hangup does not end the master, which reports
 * "nothing yet" (EAGAIN) until the drain gives up. The helper must say the
 * output is incomplete (never a clean exit) and then send only the cleanup
 * proof, since the Node's lifecycle accepts nothing else after a failure (so
 * the close is not acknowledged), inside the Node's 2 s terminate deadline
 * (its close deadline is 4 s).
 */
static int scenario_terminal_stray_slave(driver *state, const char *work) {
  /*
   * The inner shell moves itself to the cgroup above the Terminal's tree,
   * ignores SIGHUP, says so, and keeps the slave open. The leader waits to be
   * closed.
   */
  const char *const script =
      "p=$(sed 's|^0::||' /proc/self/cgroup); "
      "sh -c 'trap \"\" HUP; echo $$ > \"$0\"/cgroup.procs && echo escaped-$((6*7)); "
      "exec sleep 5' \"/sys/fs/cgroup${p%/*}/driver\" & exec sleep 30";
  const char *const arguments[] = {"--noprofile", "--norc", "-c", script};
  if (send_terminal_launch(state, MAIA_TIER_LOCAL_USER_INTERACTIVE_TERMINAL,
                           arguments, 4U, work, 80U, 24U) != 0 ||
      start_terminal(state) != 0) {
    return 1;
  }
  state->awaited_text = "escaped-42";
  if (pump(state, shows_text, DRIVER_TIMEOUT_MILLISECONDS) != 0 ||
      strstr(state->stdout_text, "escaped-42") == NULL) {
    (void)fprintf(stderr, "output=%s\n", state->stdout_text);
    return fail("the stray did not leave the tree");
  }
  const uint64_t closed_at = now_milliseconds();
  if (terminal_close(state) != 0 ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("the cleanup proof never arrived");
  }
  if (!state->failed || strcmp(state->failure, "output_incomplete") != 0 ||
      state->acknowledged_count != 0U || state->order_violation ||
      state->cleaned_at - closed_at >= 2000U) {
    (void)fprintf(stderr, "failure=%s acknowledged=%zu elapsed=%llu ms\n",
                  state->failure, state->acknowledged_count,
                  (unsigned long long)(state->cleaned_at - closed_at));
    return fail("a stray holding the slave was not reported or delayed the close");
  }
  return expect_terminal_clean(state) != 0 ? 1 : finish(state, 0);
}

/*
 * The Terminal is ending (a terminate), the operations that follow are dropped
 * without an acknowledgement but still take their sequence numbers, and a
 * close after them carries the next one: it must be accepted, acknowledged
 * with the proof, and followed by the cleanup. Without the sequence advance
 * the close would be a protocol failure that skips both.
 */
static int scenario_terminal_close_after_dropped(driver *state,
                                                 const char *work) {
  const char *const arguments[] = {"--noprofile", "--norc", "-i"};
  if (send_terminal_launch(state, MAIA_TIER_LOCAL_USER_INTERACTIVE_TERMINAL,
                           arguments, 3U, work, 80U, 24U) != 0 ||
      start_terminal(state) != 0) {
    return 1;
  }
  begin_batch(state);
  if (terminate(state) != 0 || terminal_write(state, "echo late\n") != 0 ||
      terminal_resize(state, 90U, 40U) != 0 || terminal_signal(state, 3U) != 0 ||
      terminal_close(state) != 0 || end_batch(state) != 0) {
    return fail("batching the operations after the terminate");
  }
  if (pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("the cleanup proof never arrived");
  }
  if (state->failed || state->acknowledged_count != 1U ||
      state->acknowledged[0] != 4U ||
      state->acknowledged_sequence[0] != state->terminal_sequence ||
      state->acknowledged_sequence[0] != DRIVER_TERMINAL_SEQUENCE + 4U ||
      state->acknowledged_identity_wrong ||
      state->close_proof != PROOF_KNOWN_DESCENDANTS_ABSENT ||
      state->acknowledged_after_cleanup) {
    (void)fprintf(stderr, "failure=%s acknowledged=%zu first=%u sequence=%u\n",
                  state->failure, state->acknowledged_count,
                  state->acknowledged[0], state->acknowledged_sequence[0]);
    return fail("the close after dropped operations was not acknowledged");
  }
  return expect_terminal_clean(state) != 0 ? 1 : finish(state, 0);
}

/*
 * A foreground job exits before its shell takes the terminal back: the PTY's
 * foreground group is a group that no longer exists. A terminate then has no
 * group to reach, which is acknowledged with nothing delivered, as a keyboard
 * signal would be, and the Terminal lives on. A perl job makes the state
 * deterministic: it hands the terminal to a child's group, reaps the child,
 * and waits for a file before it takes the terminal back.
 */
static int scenario_terminal_stale_group(driver *state, const char *work) {
  const char *const arguments[] = {"--noprofile", "--norc", "-i"};
  if (send_terminal_launch(state, MAIA_TIER_LOCAL_USER_INTERACTIVE_TERMINAL,
                           arguments, 3U, work, 80U, 24U) != 0 ||
      start_terminal(state) != 0) {
    return 1;
  }
  char command[1024];
  char flag[512];
  (void)snprintf(flag, sizeof(flag), "%s/go", work);
  (void)snprintf(
      command, sizeof(command),
      "perl -e 'use POSIX; $|=1; pipe(R,W); my $k=fork; "
      "if(!$k){setpgrp(0,0); close W; <R>; exit 0} setpgrp($k,$k); "
      "$SIG{TTOU}=\"IGNORE\"; POSIX::tcsetpgrp(0,$k); close W; waitpid($k,0); "
      "print \"stale-\",6*7,\"\\n\"; "
      "select(undef,undef,undef,0.05) until -e \"%s\"; "
      "POSIX::tcsetpgrp(0,getpgrp()); print \"alive-\",6*7,\"\\n\"'\n",
      flag);
  forget_output(state);
  if (terminal_write(state, command) != 0 ||
      expect_terminal(state, 1U, "stale-42") != 0) {
    return fail("the job did not leave a stale foreground group");
  }
  if (terminal_signal(state, 3U) != 0 ||
      expect_terminal(state, 3U, NULL) != 0) {
    return fail("a signal with no foreground group was not acknowledged");
  }
  FILE *file = fopen(flag, "w");
  if (file == NULL || fclose(file) != 0) {
    return fail("releasing the job");
  }
  forget_output(state);
  state->awaited_text = "alive-42";
  if (pump(state, shows_text, DRIVER_TIMEOUT_MILLISECONDS) != 0 ||
      strstr(state->stdout_text, "alive-42") == NULL) {
    (void)fprintf(stderr, "failure=%s output=%s\n", state->failure,
                  state->stdout_text);
    return fail("the Terminal did not survive the signal");
  }
  forget_output(state);
  if (terminal_write(state, "echo after-$((4+5))\n") != 0 ||
      expect_terminal(state, 1U, "after-9") != 0 || state->failed) {
    return fail("the shell did not answer after the signal");
  }
  if (terminal_close(state) != 0 ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("terminal close did not finish");
  }
  return expect_terminal_clean(state) != 0 ? 1 : finish(state, 0);
}

/*
 * The driver stops reading while a write is still pending because the shell
 * is not reading its input, and the flood fills the output queue. A Terminal
 * pauses: the host stops reading the PTY, the flood waits in the kernel, and
 * once the driver reads again every byte arrives, with no failure, in a
 * Terminal that is still alive. The pending write keeps its own wake-up while
 * the output is paused.
 */
static int scenario_terminal_output_pause(driver *state, const char *work) {
  const char *const script =
      "stty raw -echo; echo ready-$((6*7)); sleep 1; "
      "(head -c 3000000 /dev/zero | tr '\\0' x) & exec cat > /dev/null";
  const char *const arguments[] = {"--noprofile", "--norc", "-c", script};
  if (send_terminal_launch(state, MAIA_TIER_LOCAL_USER_INTERACTIVE_TERMINAL,
                           arguments, 4U, work, 80U, 24U) != 0 ||
      start_terminal(state) != 0) {
    return 1;
  }
  state->awaited_text = "ready-42";
  if (pump(state, shows_text, DRIVER_TIMEOUT_MILLISECONDS) != 0 ||
      strstr(state->stdout_text, "ready-42") == NULL) {
    return fail("the shell did not become ready");
  }
  /* Fill the line discipline's input buffer until a write stays pending. */
  char chunk[1025];
  memset(chunk, 'a', 1024U);
  chunk[1024] = '\0';
  bool pending = false;
  for (int index = 0; index < 400 && !pending; index += 1) {
    state->awaited_acknowledgements = state->acknowledged_count + 1U;
    if (terminal_write(state, chunk) != 0) {
      return fail("sending an input write");
    }
    pending = pump(state, is_acknowledged, 200) != 0;
  }
  if (!pending) {
    return fail("the input never stayed pending");
  }
  /*
   * Not reading now: the flood fills the output queue as the shell reads. The
   * pause outlasts the stall limit of the stall build (1.5 s) by a wide margin:
   * a Terminal must wait, never fail on a stall.
   */
  const long idle_before = process_cpu_ticks(state->helper);
  usleep(4000U * 1000U);
  const long idle_after = process_cpu_ticks(state->helper);
  if (idle_before < 0 || idle_after < 0 ||
      idle_after - idle_before > sysconf(_SC_CLK_TCK) / 2L) {
    (void)fprintf(stderr, "helper used %ld ticks in 4 s of pause\n",
                  idle_after - idle_before);
    return fail("the helper spun while the Terminal output was paused");
  }
  state->awaited_marked = 3000000U;
  if (pump(state, has_marked, DRIVER_TIMEOUT_MILLISECONDS) != 0 ||
      state->failed || state->stdout_marked < 3000000U) {
    (void)fprintf(stderr, "failure=%s marked=%zu\n", state->failure,
                  state->stdout_marked);
    return fail("the paused Terminal lost output or died");
  }
  return finish(state, 0);
}

#ifndef PIDFD_SIGNAL_PROCESS_GROUP
#define PIDFD_SIGNAL_PROCESS_GROUP (1U << 2)
#endif

/*
 * Whether this kernel accepts the pidfd group flag (Linux 6.9 or later):
 * 1 yes, 0 no, -1 the probe itself failed (errno names why), so the caller
 * never picks an expectation from a failure. A kernel that takes the flag
 * answers 0 for a group leader and ESRCH for a process that leads no group;
 * both mean the flag was accepted. Only EINVAL means it was refused.
 */
static int kernel_has_group_flag(void) {
  const long pidfd = syscall(SYS_pidfd_open, getpid(), 0U);
  if (pidfd < 0) {
    return -1;
  }
  const long sent = syscall(SYS_pidfd_send_signal, pidfd, 0, NULL,
                            PIDFD_SIGNAL_PROCESS_GROUP);
  const int saved = errno;
  (void)close((int)pidfd);
  errno = saved;
  if (sent == 0 || saved == ESRCH) {
    return 1;
  }
  return saved == EINVAL ? 0 : -1;
}

/*
 * A foreground job of a leader and one more member. A hangup reaches the whole
 * group when the kernel takes the group flag (Linux 6.9 or later) and the
 * helper is not the build that forces the leader-only path (the runner sets
 * DRIVER_FORCE_FALLBACK for it); otherwise it reaches the leader alone. The
 * member reports what it received itself: after the hangup an interrupt goes
 * to the whole foreground group, and the member then prints whether it had
 * taken the hangup. Both of its traps only set a flag, and its main loop
 * prints the report once the interrupt flag is set. The interrupt trap must
 * not print it: the shell can run that trap inside the hangup trap, before the
 * hangup trap's own assignment, and the member would then report a hangup it
 * did take as missed.
 */
static int scenario_terminal_signal_members(driver *state, const char *work) {
  const char *const arguments[] = {"--noprofile", "--norc", "-i"};
  const bool forced = getenv("DRIVER_FORCE_FALLBACK") != NULL;
  const int capability = forced ? 0 : kernel_has_group_flag();
  if (capability < 0) {
    (void)fprintf(stderr, "group flag probe: %s\n", strerror(errno));
    return fail("probing the kernel's group signal support");
  }
  const bool whole_group = capability == 1;
  char path[512];
  char member[512];
  (void)snprintf(path, sizeof(path), "%s/job.sh", work);
  (void)snprintf(member, sizeof(member), "%s/member.sh", work);
  FILE *file = fopen(member, "w");
  if (file == NULL ||
      fputs("h=0\n"
            "i=0\n"
            "trap 'h=1' HUP\n"
            "trap 'i=1' INT\n"
            "echo member-ready-$((6*7))\n"
            "while [ \"$i\" = 0 ]; do sleep 1; done\n"
            "echo member-int-hup=$h\n",
            file) < 0 ||
      fclose(file) != 0) {
    return fail("writing the member script");
  }
  file = fopen(path, "w");
  if (file == NULL ||
      fprintf(file,
              "trap 'echo leader-$((4+4))' HUP\n"
              "trap 'echo leader-int; exit 0' INT\n"
              "env --default-signal=INT sh %s &\n"
              "while read -r a b c d e f g h _ < /proc/self/stat && "
              "[ \"$e\" != \"$h\" ]; do :; done\n"
              "echo owned-$((6*7))\n"
              "while :; do sleep 1; done\n",
              member) < 0 ||
      fclose(file) != 0) {
    return fail("writing the job script");
  }
  if (send_terminal_launch(state, MAIA_TIER_LOCAL_USER_INTERACTIVE_TERMINAL,
                           arguments, 3U, work, 80U, 24U) != 0 ||
      start_terminal(state) != 0) {
    return 1;
  }
  char command[600];
  (void)snprintf(command, sizeof(command), "sh %s\n", path);
  forget_output(state);
  if (terminal_write(state, command) != 0 ||
      expect_terminal(state, 1U, "owned-42") != 0) {
    return fail("the job did not take the terminal");
  }
  state->awaited_text = "member-ready-42";
  if (pump(state, shows_text, DRIVER_TIMEOUT_MILLISECONDS) != 0 ||
      strstr(state->stdout_text, "member-ready-42") == NULL) {
    return fail("the second member of the job is not ready");
  }
  forget_output(state);
  if (terminal_signal(state, 1U) != 0 ||
      expect_terminal(state, 3U, "leader-8") != 0) {
    return fail("the hangup did not reach the leader");
  }
  forget_output(state);
  if (terminal_signal(state, 2U) != 0 ||
      expect_terminal(state, 3U, "member-int-hup=") != 0) {
    return fail("the interrupt did not reach the member");
  }
  const char *const report = strstr(state->stdout_text, "member-int-hup=");
  const char received = report != NULL ? report[15] : '?';
  if (received != (whole_group ? '1' : '0')) {
    (void)fprintf(stderr, "whole_group=%d forced=%d output=%s\n", whole_group,
                  forced, state->stdout_text);
    return fail(whole_group ? "the other member missed the group hangup"
                            : "the leader-only path signalled another member");
  }
  forget_output(state);
  if (terminal_write(state, "echo after-$((4+5))\n") != 0 ||
      expect_terminal(state, 1U, "after-9") != 0) {
    return fail("the shell did not survive the signals");
  }
  if (terminal_close(state) != 0 ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("terminal close did not finish");
  }
  return expect_terminal_clean(state) != 0 ? 1 : finish(state, 0);
}

/* Interrupt (through the line discipline), hangup and terminate each reach the job. */
static int scenario_terminal_signals(driver *state, const char *work) {
  const char *const arguments[] = {"--noprofile", "--norc", "-i"};
  if (send_terminal_launch(state, MAIA_TIER_LOCAL_USER_INTERACTIVE_TERMINAL,
                           arguments, 3U, work, 80U, 24U) != 0 ||
      start_terminal(state) != 0 ||
      signal_foreground_job(state, 2U, "INT") != 0 ||
      signal_foreground_job(state, 1U, "HUP") != 0 ||
      signal_foreground_job(state, 3U, "TERM") != 0) {
    return 1;
  }
  if (terminal_close(state) != 0 ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("terminal close did not finish");
  }
  return expect_terminal_clean(state) != 0 ? 1 : finish(state, 0);
}

/*
 * A shell in the PTY: writes reach it and it owns the terminal, a resize
 * reaches `stty`, SIGINT ends its foreground job but not the shell, and a
 * close ends the whole tree, acknowledged before the cleanup frame.
 */
static int scenario_terminal_shell(driver *state, const char *work) {
  const char *const arguments[] = {"--noprofile", "--norc", "-i"};
  if (send_terminal_launch(state, MAIA_TIER_LOCAL_USER_INTERACTIVE_TERMINAL,
                           arguments, 3U, work, 80U, 24U) != 0 ||
      start_terminal(state) != 0) {
    return 1;
  }
  if (terminal_write(state, "stty size; tty; echo marker-$((6*7))\n") != 0 ||
      expect_terminal(state, 1U, "marker-42") != 0) {
    return 1;
  }
  if (strstr(state->stdout_text, "24 80") == NULL ||
      strstr(state->stdout_text, "/dev/pts/") == NULL ||
      expect_controlling_terminal(state) != 0) {
    (void)fprintf(stderr, "output=%s\n", state->stdout_text);
    return fail("the shell did not run in a 80x24 PTY");
  }
  forget_output(state);
  if (terminal_resize(state, 100U, 30U) != 0 ||
      expect_terminal(state, 2U, NULL) != 0 ||
      terminal_write(state, "stty size; echo resized-$((2*3))\n") != 0 ||
      expect_terminal(state, 1U, "resized-6") != 0 ||
      strstr(state->stdout_text, "30 100") == NULL) {
    (void)fprintf(stderr, "output=%s\n", state->stdout_text);
    return fail("the resize did not reach the terminal");
  }
  if (signal_foreground_job(state, 2U, "INT") != 0) {
    return 1;
  }
  if (terminal_close(state) != 0 ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("terminal close did not finish");
  }
  if (!state->exited || state->exit_kind != 0U || state->exit_signal != 4U ||
      state->acknowledged[state->acknowledged_count - 1U] != 4U ||
      state->close_proof != PROOF_KNOWN_DESCENDANTS_ABSENT ||
      state->acknowledged_after_cleanup) {
    (void)fprintf(stderr, "exited=%d kind=%u signal=%u close_proof=%u\n",
                  state->exited, state->exit_kind, state->exit_signal,
                  state->close_proof);
    return fail("the close did not end the tree before its acknowledgement");
  }
  return expect_terminal_clean(state) != 0 ? 1 : finish(state, 0);
}

/*
 * A person's Terminal keeps running while its control connection is gone: a
 * new connection with the token reads and types into the same shell.
 */
static int scenario_terminal_detach(driver *state, const char *work) {
  const char *const arguments[] = {"--noprofile", "--norc", "-i"};
  if (send_terminal_launch(state, MAIA_TIER_LOCAL_USER_INTERACTIVE_TERMINAL,
                           arguments, 3U, work, 80U, 24U) != 0 ||
      start_terminal_with_lease(state, LEASE_MILLISECONDS) != 0) {
    return 1;
  }
  (void)signal(SIGPIPE, SIG_IGN);
  if (terminal_write(state, "VALUE=$((6*7)); echo one-$VALUE\n") != 0 ||
      expect_terminal(state, 1U, "one-42") != 0) {
    return 1;
  }
  disconnect(state);
  if (wait_detached(state) != 0 || reattach(state, false) != 0) {
    return 1;
  }
  /* The same shell: the variable it set before the cut is still there. */
  forget_output(state);
  if (terminal_write(state, "echo two-$VALUE\n") != 0 ||
      expect_terminal(state, 1U, "two-42") != 0) {
    return fail("the shell did not survive the detach");
  }
  if (terminal_close(state) != 0 ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("terminal close did not finish");
  }
  return expect_terminal_clean(state) != 0 ? 1 : finish(state, 0);
}

/*
 * A listed program in place of the shell, as the Node starts it: the login
 * shell runs its profile, then `exec` replaces it with the program and argv.
 */
static int scenario_terminal_program(driver *state, const char *work) {
  const char *const arguments[] = {"-l", "-i", "-c", "exec \"$0\" \"$@\"",
                                   "stty", "size"};
  if (send_terminal_launch(state, MAIA_TIER_LOCAL_USER_INTERACTIVE_TERMINAL,
                           arguments, 6U, work, 99U, 33U) != 0 ||
      start_terminal(state) != 0 ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("program run");
  }
  if (!state->exited || state->exit_kind != 1U || state->exit_code != 0U ||
      strstr(state->stdout_text, "33 99") == NULL ||
      expect_controlling_terminal(state) != 0) {
    (void)fprintf(stderr, "exit=%u/%u output=%s failure=%s\n",
                  state->exit_kind, state->exit_code, state->stdout_text,
                  state->failure);
    return fail("the program did not run in its 99x33 PTY");
  }
  return expect_terminal_clean(state) != 0 ? 1 : finish(state, 0);
}

/*
 * A program writes `count` bytes and exits at once. The exit frame ends the
 * Node's output, so every byte must precede it: none may be lost to the
 * kernel's PTY buffers, which FIONREAD does not count.
 */
static int scenario_terminal_exit_burst(driver *state, const char *work,
                                        unsigned int count) {
  char script[128];
  (void)snprintf(script, sizeof(script), "head -c %u /dev/zero | tr '\\0' x",
                 count);
  const char *const arguments[] = {"--noprofile", "--norc", "-c", script};
  if (send_terminal_launch(state, MAIA_TIER_LOCAL_USER_INTERACTIVE_TERMINAL,
                           arguments, 4U, work, 80U, 24U) != 0 ||
      start_terminal(state) != 0 ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("burst run");
  }
  if (!state->exited || state->exit_kind != 1U || state->exit_code != 0U ||
      state->failed || state->output_after_terminal ||
      state->stdout_bytes != count || state->stdout_marked != count) {
    (void)fprintf(stderr,
                  "expected=%u bytes=%zu marked=%zu exited=%d failure=%s\n",
                  count, state->stdout_bytes, state->stdout_marked,
                  state->exited, state->failure);
    return fail("output was lost or reordered around the exit");
  }
  return expect_terminal_clean(state) != 0 ? 1 : finish(state, 0);
}

/*
 * The Node closes its pipe while a Terminal's exit drain waits for room in a
 * full queue: the drain must end at once, not poll a dead pipe for its whole
 * deadline.
 */
static int scenario_terminal_exit_closed_pipe(driver *state, const char *work) {
  const char *const arguments[] = {
      "--noprofile", "--norc", "-c",
      "head -c 1500000 /dev/zero | tr '\\0' x"};
  if (send_terminal_launch(state, MAIA_TIER_LOCAL_USER_INTERACTIVE_TERMINAL,
                           arguments, 4U, work, 80U, 24U) != 0 ||
      start_terminal(state) != 0) {
    return 1;
  }
  /* The shell is done and the drain waits: queue and the Node's pipe are full. */
  usleep(800U * 1000U);
  const long before = process_cpu_ticks(state->helper);
  (void)close(state->events);
  state->events = -1;
  usleep(1500U * 1000U);
  const long after = process_cpu_ticks(state->helper);
  if (before < 0 || after < 0) {
    return fail("reading the helper CPU time");
  }
  if (after - before > sysconf(_SC_CLK_TCK) / 5L) {
    (void)fprintf(stderr, "helper used %ld ticks after the pipe closed\n",
                  after - before);
    return fail("the drain spun on the Node's closed pipe");
  }
  (void)close(state->control);
  int status = 0;
  if (waitpid(state->helper, &status, 0) != state->helper) {
    return fail("helper not reaped");
  }
  return trees_remaining() == 0 ? 0 : fail("a tree cgroup remains");
}

/* The Linux helper runs hard containment or a person's Terminal, no other tier. */
static int scenario_terminal_tier_refused(driver *state, const char *work) {
  const char *const arguments[] = {"--noprofile", "--norc", "-i"};
  if (send_terminal_launch(state, MAIA_TIER_COOPERATIVE_MULTI_PGID, arguments,
                           3U, work, 80U, 24U) != 0 ||
      pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("refused launch did not finish");
  }
  if (!state->failed || strcmp(state->failure, "launch_invalid") != 0 ||
      state->prepared_target != 0U) {
    (void)fprintf(stderr, "failure=%s\n", state->failure);
    return fail("a cooperative tier was not refused");
  }
  return expect_clean(state) != 0 ? 1 : finish(state, 0);
}

/*
 * The Node's link drops right after START. Whether or not STARTED was
 * written, the helper ends the Terminal's tree and leaves no cgroup behind.
 */
static int scenario_terminal_control_eof(driver *state, const char *work) {
  char pids[512];
  char script[640];
  (void)snprintf(pids, sizeof(pids), "%s/pids", work);
  (void)snprintf(script, sizeof(script), "echo $$ > %s; exec sleep 30", pids);
  const char *const arguments[] = {"--noprofile", "--norc", "-c", script};
  if (send_terminal_launch(state, MAIA_TIER_LOCAL_USER_INTERACTIVE_TERMINAL,
                           arguments, 4U, work, 80U, 24U) != 0 ||
      pump(state, is_prepared, DRIVER_TIMEOUT_MILLISECONDS) != 0 ||
      send_frame(state, MAIA_MESSAGE_START, NULL, 0U) != 0) {
    return fail("terminal start");
  }
  const int result = finish(state, 0);
  return result != 0 ? result
         : pids_alive(pids) > 0 ? fail("terminal survived control EOF")
                                : 0;
}

static int scenario_terminal(driver *state, const char *helper,
                             const char *variant, const char *work) {
  if (spawn_helper(state, helper, DRIVER_SHELL) != 0) {
    return fail("spawn helper");
  }
  if (strcmp(variant, "shell") == 0) {
    return scenario_terminal_shell(state, work);
  }
  if (strcmp(variant, "program") == 0) {
    return scenario_terminal_program(state, work);
  }
  if (strcmp(variant, "detach") == 0) {
    return scenario_terminal_detach(state, work);
  }
  if (strcmp(variant, "tier-refused") == 0) {
    return scenario_terminal_tier_refused(state, work);
  }
  if (strcmp(variant, "control-eof") == 0) {
    return scenario_terminal_control_eof(state, work);
  }
  if (strcmp(variant, "stray-slave") == 0) {
    return scenario_terminal_stray_slave(state, work);
  }
  if (strcmp(variant, "operation-after-end") == 0) {
    return scenario_terminal_operation_after_end(state, work);
  }
  if (strcmp(variant, "close-after-dropped") == 0) {
    return scenario_terminal_close_after_dropped(state, work);
  }
  if (strcmp(variant, "stale-group") == 0) {
    return scenario_terminal_stale_group(state, work);
  }
  if (strcmp(variant, "output-pause") == 0) {
    return scenario_terminal_output_pause(state, work);
  }
  if (strcmp(variant, "signal-members") == 0) {
    return scenario_terminal_signal_members(state, work);
  }
  if (strcmp(variant, "signals") == 0) {
    return scenario_terminal_signals(state, work);
  }
  if (strcmp(variant, "exit-burst") == 0) {
    return scenario_terminal_exit_burst(state, work, 8192U);
  }
  if (strcmp(variant, "exit-closed-pipe") == 0) {
    return scenario_terminal_exit_closed_pipe(state, work);
  }
  if (strcmp(variant, "exit-burst-large") == 0) {
    return scenario_terminal_exit_burst(state, work, 200000U);
  }
  return fail("unknown terminal scenario");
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
  if (strncmp(scenario, "terminal-", 9U) == 0) {
    result = scenario_terminal(state, helper, scenario + 9U, work);
  } else if (strcmp(scenario, "replaced") == 0) {
    result = scenario_replaced(state, target, work);
  } else if (vendor_sandbox || strcmp(scenario, "bubblewrap-refused") == 0) {
    result = scenario_bubblewrap(state, work, vendor_sandbox);
  } else if (strncmp(scenario, "group-writable-", 15U) == 0) {
    result = scenario_group_writable(state, target, work, scenario + 15U);
  } else if (strcmp(scenario, "exec-failed") == 0) {
    result = scenario_exec_failed(state, work);
  } else if (strcmp(scenario, "vendor-limits-ended-early") == 0) {
    result = scenario_vendor_limits_ended_early(state);
  } else if (strcmp(scenario, "vendor-limits-files") == 0) {
    result = scenario_vendor_limits_files(work);
  } else if (spawn_helper(state, helper, target) != 0) {
    result = fail("spawn helper");
  } else if (strcmp(scenario, "exit") == 0) {
    result = scenario_exit(state, target, work);
  } else if (strcmp(scenario, "burst") == 0) {
    result = scenario_burst(state, target, work, 0U, 48U * 1024U, 0U, false);
  } else if (strcmp(scenario, "burst-held") == 0) {
    /* The target exits while the exit drain is paused (see held_burst_bytes). */
    result = scenario_burst(state, target, work, 0U, held_burst_bytes(), 1500U,
                            false);
  } else if (strcmp(scenario, "burst-held-stderr") == 0) {
    /* The same pause on the stderr leg of the drain. */
    result = scenario_burst(state, target, work, 0U, held_burst_bytes(), 1500U,
                            true);
  } else if (strcmp(scenario, "burst-flood") == 0) {
    result = scenario_burst(state, target, work, 0U, 4U * 1024U * 1024U, 1500U,
                            false);
  } else if (strcmp(scenario, "terminate-blocked") == 0) {
    result = scenario_stall(state, target, work, "terminate-blocked");
  } else if (strcmp(scenario, "stall-flood") == 0 ||
             strcmp(scenario, "stall-slow") == 0) {
    result = scenario_stall(state, target, work, scenario);
  } else if (strcmp(scenario, "burst-small-chunks") == 0) {
    result = scenario_burst(state, target, work, 1U, 1024U, 0U, false);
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
  } else if (strncmp(scenario, "detach-", 7U) == 0 ||
             strncmp(scenario, "lease-", 6U) == 0) {
    result = scenario_lease(state, target, work, scenario);
  } else if (strcmp(scenario, "breakout") == 0) {
    result = scenario_breakout(state, target, work, false);
  } else if (read_denial) {
    result = scenario_read_denial(state, target, work);
  } else if (read_denial_invalid || read_denial_unnormalized) {
    result = scenario_refused(state, target, work, "read_denial_invalid");
  } else if (read_denial_shared) {
    char diagnostic[MAIA_MAX_DIAGNOSTIC_BYTES + 1U];
    (void)snprintf(diagnostic, sizeof(diagnostic),
                   "read_denial_shared_ancestor:%s/shared", work);
    char checkout[MAIA_MAX_PATH_BYTES + 1U];
    (void)snprintf(checkout, sizeof(checkout), "%s/shared/checkout", work);
    result = scenario_refused(state, target, checkout, diagnostic);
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
  } else if (strcmp(scenario, "input-burst") == 0) {
    result = scenario_input_burst(state, target, work);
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
