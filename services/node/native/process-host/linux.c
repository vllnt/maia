#define _GNU_SOURCE
#include "protocol.h"

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/landlock.h>
#include <linux/magic.h>
#include <linux/sched.h>
#include <linux/seccomp.h>
#include <stddef.h>
#include <poll.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/random.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/statfs.h>
#include <sys/syscall.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

/*
 * Maia's Linux process host: one helper supervises one target tree under hard
 * containment. The tree lives in its own cgroup v2 directory, a sibling of the
 * helper's cgroup inside the delegated subtree Maia Node runs in. The kernel
 * enforces the memory and process-count limits, the helper enforces CPU and
 * wall time, `cgroup.kill` stops the whole tree, and an unpopulated, removed
 * cgroup is the cleanup proof.
 *
 * The cgroup files belong to the user the target runs as, so the target is
 * confined before it runs: no new privileges; a Landlock domain that denies
 * every write under /sys (its limits, cgroup.procs, sibling cgroups) and any
 * signal or abstract socket outside its own tree, or for a target that runs
 * its own filesystem sandbox the signal and socket scoping alone; and a
 * seccomp filter that
 * refuses clone3 (CLONE_INTO_CGROUP would place a child in another cgroup)
 * and resource or scheduling changes to any other process (prlimit would let
 * it kill the helper). The helper is not dumpable, so the target cannot open
 * its control pipes or read its memory, and it holds cgroup.kill open, so a
 * chmod cannot take away its kill switch.
 *
 * This bounds the tree, not the user: a target still reads what the user can
 * read and writes outside /sys. See docs/maia-swarm/external-executors.md.
 */

#define MAIA_HELPER_ARTIFACT_FD 3
#define MAIA_TARGET_ARTIFACT_FD 4
#define MAIA_POLL_MILLISECONDS 100
#define MAIA_SAMPLE_MILLISECONDS 1000ULL
#define MAIA_CLEANUP_MILLISECONDS 3000ULL
#define MAIA_REAPER_DRAIN_MILLISECONDS 5000ULL
#define MAIA_CGROUP_ROOT "/sys/fs/cgroup"
#define MAIA_CLEANUP_PROOF_UNKNOWN 1U
#define MAIA_CLEANUP_PROOF_LINUX_CGROUP_EMPTY 3U
#define MAIA_METRIC_NOT_EXPOSED 1U
#define MAIA_SNAPSHOT_BYTES 168U
#define MAIA_START_GATE_BYTE 'S'
#define MAIA_CPU_CHECK_MILLISECONDS 100ULL
/*
 * The process limit counts processes, as on macOS; pids.max counts every
 * thread, so the kernel bound allows this many tasks per allowed process. A
 * Node.js worker starts with about a dozen threads.
 */
#define MAIA_TASKS_PER_PROCESS 64ULL
#define MAIA_MAX_TREE_TASKS 8192ULL
#define MAIA_CONTAINMENT_CHECK_MILLISECONDS 1000ULL
#define MAIA_MAX_CGROUP_DEPTH 8
/* Signal scoping (kernel 6.12) keeps a target from signalling its supervisors. */
#define MAIA_LANDLOCK_SCOPED_ABI 6L
/* The user's private group (D-111); see maia_private_group_from. */
typedef struct {
  bool known;
  gid_t gid;
} maia_private_group;

/*
 * Landlock's ruleset attribute grows by appending fields, and the kernel reads
 * the size it is given. Defining the ABI 6 layout here keeps the build
 * independent of the kernel headers installed (CI runners ship older ones);
 * the runtime ABI check above still refuses kernels without scoping.
 */
typedef struct {
  __u64 handled_access_fs;
  __u64 handled_access_net;
  __u64 scoped;
} maia_landlock_ruleset_attr;
#define MAIA_LANDLOCK_SCOPE_ABSTRACT_UNIX_SOCKET (1ULL << 0U)
#define MAIA_LANDLOCK_SCOPE_SIGNAL (1ULL << 1U)

#if defined(__x86_64__)
#define MAIA_LINUX_TARGET MAIA_TARGET_LINUX_X64
#elif defined(__aarch64__)
#define MAIA_LINUX_TARGET MAIA_TARGET_LINUX_ARM64
#endif

typedef enum {
  MAIA_PHASE_AWAIT_LAUNCH,
  MAIA_PHASE_PREPARED,
  MAIA_PHASE_RUNNING,
  MAIA_PHASE_TERMINATING,
  MAIA_PHASE_FINISHING
} maia_phase;

typedef struct {
  uint64_t values[9];
  uint64_t available;
} maia_metrics;

typedef struct {
  maia_frame_parser parser;
  maia_outbound_queue outbound;
  maia_launch launch;
  maia_phase phase;
  uint8_t nonce[MAIA_NONCE_BYTES];
  bool nonce_set;
  uint32_t control_messages;
  int parent_cgroup;
  int tree_cgroup;
  /* Kept open and re-read in place: the loop reads both every 100 ms. */
  int tree_cpu_stat;
  int tree_events;
  /*
   * Opened before START and read through pread: a target can chmod cgroup
   * files it owns, but not take away a descriptor the helper holds.
   */
  int tree_kill;
  int tree_memory_max;
  int tree_pids_max;
  int tree_procs;
  /* Close-on-exec: a byte means the child failed before exec. */
  int target_exec_status;
  /* The approved target as prepared; START refuses a changed file. */
  struct stat target_identity;
  /* Read once at prepare: the child checks a script after Landlock. */
  maia_private_group private_group;
  bool tree_created;
  /* The tree's path inside cgroupfs, as /proc/<pid>/cgroup reports it. */
  char tree_path[MAIA_MAX_PATH_BYTES + 64U];
  int landlock_ruleset;
  /* The limits as the kernel reported them back after the helper set them. */
  uint64_t applied_memory_max;
  uint64_t applied_pids_max;
  uint64_t next_cpu_check_milliseconds;
  uint64_t next_containment_check_milliseconds;
  char tree_name[48];
  bool tree_removed;
  int reaper_pipe;
  pid_t target;
  int start_gate;
  int target_stdin;
  int target_stdout;
  int target_stderr;
  uint8_t *pending_input;
  size_t pending_input_offset;
  size_t pending_input_length;
  bool input_close_requested;
  bool target_reaped;
  bool target_exit_reported;
  bool terminal_sent;
  bool cleanup_sent;
  bool containment_lost;
  /* The target closed its input; later input frames are discarded. */
  bool input_dropped;
  bool kill_requested;
  int target_status;
  uint64_t helper_started_milliseconds;
  uint64_t target_started_milliseconds;
  uint64_t next_sample_milliseconds;
  uint64_t cleanup_deadline_milliseconds;
  const char *prepare_diagnostic;
} maia_host;

static uint64_t maia_monotonic_nanoseconds(void) {
  struct timespec value;
  if (clock_gettime(CLOCK_MONOTONIC, &value) != 0) {
    return 0U;
  }
  return (uint64_t)value.tv_sec * 1000000000ULL + (uint64_t)value.tv_nsec;
}

static uint64_t maia_monotonic_milliseconds(void) {
  return maia_monotonic_nanoseconds() / 1000000ULL;
}

static uint64_t maia_next_sample_deadline(uint64_t previous, uint64_t now) {
  const uint64_t next = previous + MAIA_SAMPLE_MILLISECONDS;
  if (next > now) {
    return next;
  }
  const uint64_t missed = (now - next) / MAIA_SAMPLE_MILLISECONDS + 1ULL;
  return next + missed * MAIA_SAMPLE_MILLISECONDS;
}

static void maia_close_descriptor(int *descriptor) {
  if (*descriptor >= 0) {
    (void)close(*descriptor);
    *descriptor = -1;
  }
}

static int maia_make_pipe(int descriptors[2]) {
  return pipe2(descriptors, O_CLOEXEC);
}

static bool maia_same_file(const struct stat *left, const struct stat *right) {
  return S_ISREG(left->st_mode) && S_ISREG(right->st_mode) &&
         left->st_dev == right->st_dev && left->st_ino == right->st_ino &&
         left->st_size == right->st_size && left->st_uid == right->st_uid;
}

/*
 * The user's private group (D-111), the rule the Node's private-group.ts
 * applies: the group file lists the user's primary gid once, under the
 * user's name, with no member but the user, and no other passwd entry has
 * it as primary group. Fields split on ':' and lines on '\n' alone, and an
 * id must be plain digits, so a malformed line never matches.
 */
#define MAIA_ACCOUNT_FILE_BYTES (4U * 1024U * 1024U)

typedef struct {
  const char *start;
  size_t length;
} maia_text;

static maia_text maia_account_field(maia_text line, unsigned int index) {
  const char *cursor = line.start;
  const char *end = line.start + line.length;
  for (unsigned int skipped = 0U; skipped < index; skipped += 1U) {
    const char *colon = memchr(cursor, ':', (size_t)(end - cursor));
    if (colon == NULL) {
      return (maia_text){.start = end, .length = 0U};
    }
    cursor = colon + 1;
  }
  const char *colon = memchr(cursor, ':', (size_t)(end - cursor));
  return (maia_text){.start = cursor,
                     .length = (size_t)((colon == NULL ? end : colon) - cursor)};
}

static bool maia_account_id_is(maia_text field, unsigned long long id) {
  if (field.length == 0U) {
    return false;
  }
  unsigned long long value = 0U;
  for (size_t index = 0U; index < field.length; index += 1U) {
    const char digit = field.start[index];
    if (digit < '0' || digit > '9') {
      return false;
    }
    if (value > (ULLONG_MAX - 9U) / 10U) {
      return false;
    }
    value = value * 10U + (unsigned long long)(digit - '0');
  }
  return value == id;
}

static bool maia_account_text_is(maia_text field, maia_text text) {
  return field.length == text.length &&
         memcmp(field.start, text.start, text.length) == 0;
}

/* The next non-empty line of `file` at or after `*offset`. */
static bool maia_account_line(maia_text file, size_t *offset, maia_text *line) {
  while (*offset < file.length) {
    const char *start = file.start + *offset;
    const char *newline = memchr(start, '\n', file.length - *offset);
    const size_t length =
        newline == NULL ? file.length - *offset : (size_t)(newline - start);
    *offset += length + 1U;
    if (length > 0U) {
      *line = (maia_text){.start = start, .length = length};
      return true;
    }
  }
  return false;
}

/* The user's name: the first passwd entry whose uid is `uid`. */
static bool maia_account_user(maia_text passwd, uid_t uid, maia_text *user) {
  size_t offset = 0U;
  maia_text line;
  while (maia_account_line(passwd, &offset, &line)) {
    if (maia_account_id_is(maia_account_field(line, 2U), uid)) {
      *user = maia_account_field(line, 0U);
      return user->length > 0U;
    }
  }
  return false;
}

static maia_private_group maia_private_group_from(maia_text passwd,
                                                  maia_text group,
                                                  maia_text user, gid_t gid) {
  const maia_private_group none = {.known = false, .gid = 0};
  if (user.length == 0U) {
    return none;
  }
  size_t offset = 0U;
  size_t count = 0U;
  bool matches = true;
  maia_text line;
  while (maia_account_line(group, &offset, &line)) {
    if (!maia_account_id_is(maia_account_field(line, 2U), gid)) {
      continue;
    }
    const maia_text members = maia_account_field(line, 3U);
    count += 1U;
    if (!maia_account_text_is(maia_account_field(line, 0U), user) ||
        (members.length != 0U && !maia_account_text_is(members, user))) {
      matches = false;
    }
  }
  if (count != 1U || !matches) {
    return none;
  }
  offset = 0U;
  while (maia_account_line(passwd, &offset, &line)) {
    if (maia_account_id_is(maia_account_field(line, 3U), gid) &&
        !maia_account_text_is(maia_account_field(line, 0U), user)) {
      return none;
    }
  }
  return (maia_private_group){.known = true, .gid = gid};
}

/* Reads a whole regular account file smaller than MAIA_ACCOUNT_FILE_BYTES. */
static char *maia_read_account_file(const char *path, size_t *length) {
  const int file = open(path, O_RDONLY | O_CLOEXEC);
  struct stat metadata;
  if (file < 0) {
    return NULL;
  }
  if (fstat(file, &metadata) != 0 || !S_ISREG(metadata.st_mode)) {
    (void)close(file);
    return NULL;
  }
  char *bytes = malloc(MAIA_ACCOUNT_FILE_BYTES);
  size_t used = 0U;
  while (bytes != NULL && used < MAIA_ACCOUNT_FILE_BYTES) {
    const ssize_t count = read(file, bytes + used, MAIA_ACCOUNT_FILE_BYTES - used);
    if (count < 0 && errno == EINTR) {
      continue;
    }
    if (count < 0) {
      free(bytes);
      bytes = NULL;
    } else if (count == 0) {
      break;
    } else {
      used += (size_t)count;
    }
  }
  if (bytes != NULL && used == MAIA_ACCOUNT_FILE_BYTES) {
    free(bytes);
    bytes = NULL;
  }
  (void)close(file);
  *length = used;
  return bytes;
}

/* This user's private group from the local account files; none on error. */
static maia_private_group maia_read_private_group(void) {
  maia_private_group group = {.known = false, .gid = 0};
  size_t passwd_length = 0U;
  size_t group_length = 0U;
  char *passwd = maia_read_account_file("/etc/passwd", &passwd_length);
  char *groups = maia_read_account_file("/etc/group", &group_length);
  maia_text user;
  if (passwd != NULL && groups != NULL &&
      maia_account_user((maia_text){.start = passwd, .length = passwd_length},
                        getuid(), &user)) {
    group = maia_private_group_from(
        (maia_text){.start = passwd, .length = passwd_length},
        (maia_text){.start = groups, .length = group_length}, user, getgid());
  }
  free(passwd);
  free(groups);
  return group;
}

/*
 * private-group.ts ownershipProblem: the owner is this user or root, and
 * nobody else may write, the user's private group aside.
 */
static bool maia_user_writes_only(const struct stat *metadata, uid_t uid,
                                  const maia_private_group *group) {
  if (metadata->st_uid != uid && metadata->st_uid != 0) {
    return false;
  }
  if ((metadata->st_mode & 0002) != 0) {
    return false;
  }
  if ((metadata->st_mode & 0020) == 0) {
    return true;
  }
  return group->known && metadata->st_gid == group->gid;
}

/* The approved target: the file the Node opened is the file at the path. */
static int maia_validate_target_artifact(const maia_launch *launch,
                                         const maia_private_group *group) {
  struct stat descriptor_metadata;
  struct stat path_metadata;
  if (fstat(MAIA_TARGET_ARTIFACT_FD, &descriptor_metadata) != 0 ||
      lstat(launch->executable, &path_metadata) != 0 ||
      !maia_same_file(&descriptor_metadata, &path_metadata) ||
      descriptor_metadata.st_nlink < 1 ||
      (descriptor_metadata.st_uid != 0 && descriptor_metadata.st_nlink != 1) ||
      !maia_user_writes_only(&descriptor_metadata, getuid(), group) ||
      (descriptor_metadata.st_mode & 0100) == 0) {
    return -1;
  }
  return 0;
}

/* The helper the Node verified (fd 3) is the program now running. */
static int maia_validate_self_artifact(void) {
  struct stat descriptor_metadata;
  struct stat path_metadata;
  if (fstat(MAIA_HELPER_ARTIFACT_FD, &descriptor_metadata) != 0 ||
      stat("/proc/self/exe", &path_metadata) != 0 ||
      !maia_same_file(&descriptor_metadata, &path_metadata)) {
    return -1;
  }
  return 0;
}

static int maia_queue_control(maia_host *host, uint16_t type,
                              const uint8_t *payload, uint32_t length) {
  return maia_queue_frame(&host->outbound, type, host->nonce, payload, length,
                          false, host->launch.maximum_pending_output_bytes);
}

static int maia_queue_data(maia_host *host, uint16_t type,
                           const uint8_t *payload, uint32_t length) {
  return maia_queue_frame(&host->outbound, type, host->nonce, payload, length,
                          true, host->launch.maximum_pending_output_bytes);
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
  host->terminal_sent = true;
  return maia_queue_control(host, MAIA_MESSAGE_FAILED, payload,
                            (uint32_t)(6U + length));
}

static int maia_queue_cleanup(maia_host *host, bool clean) {
  uint8_t payload[2];
  maia_write_u16(payload, clean ? MAIA_CLEANUP_PROOF_LINUX_CGROUP_EMPTY
                                : MAIA_CLEANUP_PROOF_UNKNOWN);
  host->cleanup_sent = true;
  host->phase = MAIA_PHASE_FINISHING;
  return maia_queue_control(host, MAIA_MESSAGE_CLEANUP, payload,
                            sizeof(payload));
}

static uint16_t maia_exit_signal(int signal_number) {
  switch (signal_number) {
  case SIGABRT:
    return 1U;
  case SIGHUP:
    return 2U;
  case SIGINT:
    return 3U;
  case SIGKILL:
    return 4U;
  case SIGQUIT:
    return 5U;
  case SIGTERM:
    return 6U;
  default:
    return UINT16_MAX;
  }
}

static int maia_queue_exit(maia_host *host) {
  uint8_t payload[8];
  if (WIFEXITED(host->target_status)) {
    maia_write_u16(payload, 1U);
    maia_write_u16(payload + 2U, 0U);
    maia_write_u32(payload + 4U, (uint32_t)WEXITSTATUS(host->target_status));
  } else {
    maia_write_u16(payload, 0U);
    maia_write_u16(payload + 2U,
                   maia_exit_signal(WTERMSIG(host->target_status)));
    maia_write_u32(payload + 4U, 0U);
  }
  host->terminal_sent = true;
  host->target_exit_reported = true;
  return maia_queue_control(host, MAIA_MESSAGE_EXIT, payload, sizeof(payload));
}

/* --- cgroup v2 ------------------------------------------------------------ */

static int maia_read_text_at(int directory, const char *name, char *buffer,
                             size_t capacity) {
  const int descriptor = openat(directory, name, O_RDONLY | O_CLOEXEC);
  if (descriptor < 0) {
    return -1;
  }
  size_t length = 0U;
  for (;;) {
    const ssize_t bytes =
        read(descriptor, buffer + length, capacity - 1U - length);
    if (bytes > 0) {
      length += (size_t)bytes;
      if (length == capacity - 1U) {
        break;
      }
      continue;
    }
    if (bytes < 0 && errno == EINTR) {
      continue;
    }
    if (bytes < 0) {
      (void)close(descriptor);
      return -1;
    }
    break;
  }
  (void)close(descriptor);
  buffer[length] = '\0';
  return 0;
}

static int maia_write_text_at(int directory, const char *name,
                              const char *text) {
  const int descriptor = openat(directory, name, O_WRONLY | O_CLOEXEC);
  if (descriptor < 0) {
    return -1;
  }
  const size_t length = strlen(text);
  ssize_t bytes = 0;
  do {
    bytes = write(descriptor, text, length);
  } while (bytes < 0 && errno == EINTR);
  const int closed = close(descriptor);
  return bytes == (ssize_t)length && closed == 0 ? 0 : -1;
}

static int maia_write_u64_at(int directory, const char *name, uint64_t value) {
  char text[32];
  const int length = snprintf(text, sizeof(text), "%llu",
                              (unsigned long long)value);
  return length <= 0 || (size_t)length >= sizeof(text)
             ? -1
             : maia_write_text_at(directory, name, text);
}

static int maia_read_u64_at(int directory, const char *name, uint64_t *value) {
  char text[64];
  if (maia_read_text_at(directory, name, text, sizeof(text)) != 0) {
    return -1;
  }
  char *end = NULL;
  errno = 0;
  const unsigned long long parsed = strtoull(text, &end, 10);
  if (errno != 0 || end == text || (*end != '\n' && *end != '\0')) {
    return -1;
  }
  *value = (uint64_t)parsed;
  return 0;
}

/* Reads a whole kernfs file through a descriptor kept open, from offset 0. */
static int maia_pread_text(int descriptor, char *buffer, size_t capacity) {
  size_t length = 0U;
  while (length < capacity - 1U) {
    const ssize_t bytes = pread(descriptor, buffer + length,
                                capacity - 1U - length, (off_t)length);
    if (bytes > 0) {
      length += (size_t)bytes;
      continue;
    }
    if (bytes < 0 && errno == EINTR) {
      continue;
    }
    if (bytes < 0) {
      return -1;
    }
    break;
  }
  buffer[length] = '\0';
  return 0;
}

/* Finds `key value` in a flat-keyed file such as cpu.stat or cgroup.events. */
static int maia_parse_keyed_u64(char *text, const char *key, uint64_t *value) {
  const size_t key_length = strlen(key);
  for (char *line = text; line != NULL && *line != '\0';) {
    char *next = strchr(line, '\n');
    if (next != NULL) {
      *next = '\0';
      next += 1;
    }
    if (strncmp(line, key, key_length) == 0 && line[key_length] == ' ') {
      char *end = NULL;
      errno = 0;
      const unsigned long long parsed =
          strtoull(line + key_length + 1U, &end, 10);
      if (errno != 0 || end == line + key_length + 1U || *end != '\0') {
        return -1;
      }
      *value = (uint64_t)parsed;
      return 0;
    }
    line = next;
  }
  return -1;
}

static int maia_read_keyed_u64_fd(int descriptor, const char *key,
                                  uint64_t *value) {
  char text[4096];
  return descriptor < 0 || maia_pread_text(descriptor, text, sizeof(text)) != 0
             ? -1
             : maia_parse_keyed_u64(text, key, value);
}

static int maia_read_u64_fd(int descriptor, uint64_t *value) {
  char text[64];
  if (descriptor < 0 || maia_pread_text(descriptor, text, sizeof(text)) != 0) {
    return -1;
  }
  char *end = NULL;
  errno = 0;
  const unsigned long long parsed = strtoull(text, &end, 10);
  if (errno != 0 || end == text || (*end != '\n' && *end != '\0')) {
    return -1;
  }
  *value = (uint64_t)parsed;
  return 0;
}

static bool maia_words_contain(const char *words, const char *word) {
  const size_t length = strlen(word);
  for (const char *cursor = words; *cursor != '\0';) {
    while (*cursor == ' ' || *cursor == '\n') {
      cursor += 1;
    }
    const char *end = cursor;
    while (*end != '\0' && *end != ' ' && *end != '\n') {
      end += 1;
    }
    if ((size_t)(end - cursor) == length &&
        strncmp(cursor, word, length) == 0) {
      return true;
    }
    cursor = end;
  }
  return false;
}

static void maia_restore_mode(int directory, const char *name, mode_t mode) {
  /* Best effort: a failure surfaces as the create or rmdir that follows. */
  const int restored = name == NULL ? fchmod(directory, mode)
                                    : fchmodat(directory, name, mode, 0);
  (void)restored;
}

/*
 * The helper's own cgroup; its parent is the delegated subtree for targets.
 * The parent must belong to this user: a Node running elsewhere (a login
 * session, or as root in a system slice) gets no tree.
 */
static int maia_open_parent_cgroup(char *parent_path, size_t capacity) {
  struct statfs filesystem;
  if (statfs(MAIA_CGROUP_ROOT, &filesystem) != 0 ||
      filesystem.f_type != CGROUP2_SUPER_MAGIC) {
    return -1;
  }
  char text[MAIA_MAX_PATH_BYTES + 8U];
  if (maia_read_text_at(AT_FDCWD, "/proc/self/cgroup", text, sizeof(text)) !=
          0 ||
      strncmp(text, "0::/", 4U) != 0) {
    return -1;
  }
  char *path = text + 3;
  char *newline = strchr(path, '\n');
  if (newline == NULL || newline[1] != '\0') {
    return -1;
  }
  *newline = '\0';
  char *slash = strrchr(path, '/');
  if (slash == NULL || slash == path) {
    return -1;
  }
  *slash = '\0';
  char full[sizeof(MAIA_CGROUP_ROOT) + MAIA_MAX_PATH_BYTES + 8U];
  const int length = snprintf(full, sizeof(full), "%s%s", MAIA_CGROUP_ROOT,
                              path);
  const size_t path_length = strlen(path);
  if (length <= 0 || (size_t)length >= sizeof(full) ||
      path_length >= capacity) {
    return -1;
  }
  memcpy(parent_path, path, path_length + 1U);
  int parent = open(full, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
  if (parent < 0 && errno == EACCES) {
    /* A worker removed the parent's modes; its owner can restore them. */
    maia_restore_mode(AT_FDCWD, full, 0755);
    parent = open(full, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
  }
  struct stat metadata;
  if (parent >= 0 &&
      (fstat(parent, &metadata) != 0 || metadata.st_uid != geteuid())) {
    (void)close(parent);
    return -1;
  }
  return parent;
}

/* Whether the kernel can move memory to swap (then swap needs a limit too). */
static bool maia_swap_active(void) {
  char text[512];
  if (maia_read_text_at(AT_FDCWD, "/proc/swaps", text, sizeof(text)) != 0) {
    return true;
  }
  const char *newline = strchr(text, '\n');
  return newline != NULL && newline[1] != '\0';
}

/* Enables the controllers the limits need in the delegated parent. */
static int maia_enable_controllers(int parent) {
  char available[256];
  char enabled[256];
  if (maia_read_text_at(parent, "cgroup.controllers", available,
                        sizeof(available)) != 0 ||
      !maia_words_contain(available, "cpu") ||
      !maia_words_contain(available, "memory") ||
      !maia_words_contain(available, "pids") ||
      maia_read_text_at(parent, "cgroup.subtree_control", enabled,
                        sizeof(enabled)) != 0) {
    return -1;
  }
  if (maia_words_contain(enabled, "cpu") &&
      maia_words_contain(enabled, "memory") &&
      maia_words_contain(enabled, "pids")) {
    return 0;
  }
  return maia_write_text_at(parent, "cgroup.subtree_control",
                            "+cpu +memory +pids");
}

/* Removes empty descendant cgroups, deepest first. */
static void maia_remove_cgroup_children(int directory, int depth) {
  if (depth >= MAIA_MAX_CGROUP_DEPTH) {
    return;
  }
  const int listing = dup(directory);
  DIR *entries = listing < 0 ? NULL : fdopendir(listing);
  if (entries == NULL) {
    if (listing >= 0) {
      (void)close(listing);
    }
    return;
  }
  for (struct dirent *entry = readdir(entries); entry != NULL;
       entry = readdir(entries)) {
    if (entry->d_type != DT_DIR || entry->d_name[0] == '.') {
      continue;
    }
    const int child =
        openat(directory, entry->d_name, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    if (child >= 0) {
      maia_remove_cgroup_children(child, depth + 1);
      (void)close(child);
    }
    (void)unlinkat(directory, entry->d_name, AT_REMOVEDIR);
  }
  (void)closedir(entries);
}

static void maia_close_tree_descriptors(maia_host *host) {
  maia_close_descriptor(&host->tree_cpu_stat);
  maia_close_descriptor(&host->tree_events);
  maia_close_descriptor(&host->tree_kill);
  maia_close_descriptor(&host->tree_memory_max);
  maia_close_descriptor(&host->tree_pids_max);
  maia_close_descriptor(&host->tree_procs);
  maia_close_descriptor(&host->tree_cgroup);
}

/* Undoes a tree whose setup failed, so no empty cgroup stays behind. */
static int maia_abandon_tree(maia_host *host, const char *diagnostic) {
  maia_close_tree_descriptors(host);
  if (host->tree_created &&
      unlinkat(host->parent_cgroup, host->tree_name, AT_REMOVEDIR) == 0) {
    host->tree_created = false;
  }
  host->prepare_diagnostic = diagnostic;
  return -1;
}

static int maia_name_tree(maia_host *host) {
  uint8_t random[8];
  if (getrandom(random, sizeof(random), 0U) != (ssize_t)sizeof(random)) {
    return -1;
  }
  char suffix[17];
  static const char hex[] = "0123456789abcdef";
  for (size_t index = 0U; index < sizeof(random); index += 1U) {
    suffix[index * 2U] = hex[random[index] >> 4U];
    suffix[index * 2U + 1U] = hex[random[index] & 0x0FU];
  }
  suffix[16] = '\0';
  (void)snprintf(host->tree_name, sizeof(host->tree_name), "maia-tree-%s",
                 suffix);
  return 0;
}

/*
 * A worker owns the delegated parent's files like the Node does, and Landlock
 * does not mediate chmod. Restore the modes systemd delegates with, so a
 * worker that changed them cannot stop later launches or cleanups.
 */
static void maia_repair_parent(int parent) {
  maia_restore_mode(parent, NULL, 0755);
  static const char *const files[] = {"cgroup.procs", "cgroup.subtree_control",
                                      "cgroup.threads"};
  for (size_t index = 0U; index < sizeof(files) / sizeof(files[0]);
       index += 1U) {
    maia_restore_mode(parent, files[index], 0644);
  }
}

static int maia_create_tree_cgroup(maia_host *host) {
  char parent_path[MAIA_MAX_PATH_BYTES + 8U];
  host->parent_cgroup =
      maia_open_parent_cgroup(parent_path, sizeof(parent_path));
  if (host->parent_cgroup < 0 ||
      maia_enable_controllers(host->parent_cgroup) != 0) {
    host->prepare_diagnostic = "cgroup_delegation_unavailable";
    return -1;
  }
  if (maia_name_tree(host) != 0) {
    host->prepare_diagnostic = "random_unavailable";
    return -1;
  }
  (void)snprintf(host->tree_path, sizeof(host->tree_path), "%s/%s",
                 parent_path, host->tree_name);
  maia_repair_parent(host->parent_cgroup);
  if (mkdirat(host->parent_cgroup, host->tree_name, 0755) != 0) {
    host->prepare_diagnostic = "cgroup_create_failed";
    return -1;
  }
  host->tree_created = true;
  host->tree_cgroup = openat(host->parent_cgroup, host->tree_name,
                             O_RDONLY | O_DIRECTORY | O_CLOEXEC);
  if (host->tree_cgroup < 0) {
    return maia_abandon_tree(host, "cgroup_open_failed");
  }
  host->tree_kill =
      openat(host->tree_cgroup, "cgroup.kill", O_WRONLY | O_CLOEXEC);
  if (host->tree_kill < 0) {
    return maia_abandon_tree(host, "cgroup_kill_unavailable");
  }
  const uint64_t tasks =
      (uint64_t)host->launch.maximum_process_count * MAIA_TASKS_PER_PROCESS;
  if (maia_write_u64_at(host->tree_cgroup, "memory.max",
                        host->launch.maximum_memory_bytes) != 0 ||
      maia_write_u64_at(host->tree_cgroup, "pids.max",
                        tasks < MAIA_MAX_TREE_TASKS ? tasks
                                                    : MAIA_MAX_TREE_TASKS) != 0 ||
      maia_write_text_at(host->tree_cgroup, "memory.oom.group", "1") != 0) {
    return maia_abandon_tree(host, "cgroup_limits_unavailable");
  }
  /* Swap would let the tree exceed its memory limit unseen. */
  if (maia_write_text_at(host->tree_cgroup, "memory.swap.max", "0") != 0 &&
      (errno != ENOENT || maia_swap_active())) {
    return maia_abandon_tree(host, "memory_swap_limit_unavailable");
  }
  /* Under contention the Node and the helpers win over worker trees. */
  (void)maia_write_text_at(host->tree_cgroup, "cpu.weight", "50");
  host->tree_cpu_stat =
      openat(host->tree_cgroup, "cpu.stat", O_RDONLY | O_CLOEXEC);
  host->tree_events =
      openat(host->tree_cgroup, "cgroup.events", O_RDONLY | O_CLOEXEC);
  host->tree_memory_max =
      openat(host->tree_cgroup, "memory.max", O_RDONLY | O_CLOEXEC);
  host->tree_pids_max =
      openat(host->tree_cgroup, "pids.max", O_RDONLY | O_CLOEXEC);
  host->tree_procs =
      openat(host->tree_cgroup, "cgroup.procs", O_RDONLY | O_CLOEXEC);
  if (host->tree_cpu_stat < 0 || host->tree_events < 0 ||
      host->tree_memory_max < 0 || host->tree_pids_max < 0 ||
      host->tree_procs < 0) {
    return maia_abandon_tree(host, "cgroup_accounting_unavailable");
  }
  /* The kernel rounds memory.max to pages; later checks compare to this. */
  if (maia_read_u64_fd(host->tree_memory_max, &host->applied_memory_max) !=
          0 ||
      maia_read_u64_fd(host->tree_pids_max, &host->applied_pids_max) != 0) {
    return maia_abandon_tree(host, "cgroup_limits_unavailable");
  }
  return 0;
}

static int maia_tree_populated(const maia_host *host, bool *populated) {
  if (!host->tree_created || host->tree_removed) {
    *populated = false;
    return 0;
  }
  uint64_t value = 0U;
  if (maia_read_keyed_u64_fd(host->tree_events, "populated", &value) != 0) {
    return -1;
  }
  *populated = value != 0U;
  return 0;
}

static int maia_write_kill(int kill_descriptor) {
  ssize_t bytes = 0;
  do {
    bytes = pwrite(kill_descriptor, "1", 1U, 0);
  } while (bytes < 0 && errno == EINTR);
  return bytes == 1 ? 0 : -1;
}

/*
 * Counts the tree's processes (cgroup.procs lists thread-group leaders, not
 * threads), stopping once `stop_after` is reached.
 */
static int maia_count_tree_processes(const maia_host *host,
                                     uint64_t stop_after, uint64_t *count) {
  if (host->tree_procs < 0) {
    return -1;
  }
  char buffer[4096];
  uint64_t processes = 0U;
  off_t offset = 0;
  ssize_t bytes = 0;
  while (processes < stop_after &&
         (bytes = pread(host->tree_procs, buffer, sizeof(buffer), offset)) !=
             0) {
    if (bytes < 0 && errno == EINTR) {
      continue;
    }
    if (bytes < 0) {
      return -1;
    }
    offset += (off_t)bytes;
    for (ssize_t index = 0; index < bytes; index += 1) {
      processes += buffer[index] == '\n' ? 1U : 0U;
    }
  }
  *count = processes;
  return 0;
}

static void maia_kill_tree(maia_host *host) {
  if (host->tree_kill >= 0 && maia_write_kill(host->tree_kill) != 0) {
    host->containment_lost = true;
  }
  host->kill_requested = true;
}

/*
 * Confinement keeps the tree from changing its limits or leaving its cgroup,
 * except a tree that runs its own filesystem sandbox, which Landlock does not
 * keep out of /sys; this check proves the limits and the leader's cgroup
 * still hold. The leader stays a child of the helper
 * until the helper reaps it, so its /proc entry cannot belong to another
 * process.
 */
static bool maia_containment_holds(const maia_host *host) {
  uint64_t memory_max = 0U;
  uint64_t pids_max = 0U;
  if (maia_read_u64_fd(host->tree_memory_max, &memory_max) != 0 ||
      maia_read_u64_fd(host->tree_pids_max, &pids_max) != 0 ||
      memory_max != host->applied_memory_max ||
      pids_max != host->applied_pids_max) {
    return false;
  }
  if (host->target <= 0 || host->target_reaped) {
    return true;
  }
  char path[64];
  char membership[MAIA_MAX_PATH_BYTES + 80U];
  char expected[MAIA_MAX_PATH_BYTES + 80U];
  (void)snprintf(path, sizeof(path), "/proc/%d/cgroup", (int)host->target);
  (void)snprintf(expected, sizeof(expected), "0::%s\n", host->tree_path);
  if (maia_read_text_at(AT_FDCWD, path, membership, sizeof(membership)) != 0) {
    return errno == ENOENT || errno == ESRCH;
  }
  /* An exited, unreaped leader reports no cgroup line. */
  return membership[0] == '\0' || strcmp(membership, expected) == 0;
}

static int maia_remove_tree(maia_host *host) {
  if (!host->tree_created || host->tree_removed) {
    return 0;
  }
  if (host->tree_cgroup >= 0) {
    maia_remove_cgroup_children(host->tree_cgroup, 0);
  }
  maia_restore_mode(host->parent_cgroup, NULL, 0755);
  if (unlinkat(host->parent_cgroup, host->tree_name, AT_REMOVEDIR) != 0) {
    return -1;
  }
  maia_close_tree_descriptors(host);
  host->tree_removed = true;
  return 0;
}

/*
 * A separate process outlives a helper that dies: when the helper's end of
 * the pipe closes, it kills the tree cgroup, waits for it to empty and
 * removes it. It holds no other descriptor, so it never keeps the Node's
 * control pipes open.
 */
/* Closes every descriptor from 3 up except the `keep` list (sorted here). */
static int maia_close_except(int *keep, size_t count) {
  for (size_t outer = 1U; outer < count; outer += 1U) {
    for (size_t inner = outer; inner > 0U && keep[inner - 1U] > keep[inner];
         inner -= 1U) {
      const int swap = keep[inner];
      keep[inner] = keep[inner - 1U];
      keep[inner - 1U] = swap;
    }
  }
  unsigned int next = 3U;
  int result = 0;
  for (size_t index = 0U; index < count; index += 1U) {
    const unsigned int kept = (unsigned int)keep[index];
    if (kept > next && close_range(next, kept - 1U, 0) != 0) {
      result = -1;
    }
    if (kept >= next) {
      next = kept + 1U;
    }
  }
  return close_range(next, ~0U, 0) != 0 ? -1 : result;
}

typedef struct {
  int pipe_read;
  int parent;
  int tree;
  int kill;
  int events;
  const char *name;
} maia_reaper_plan;

static _Noreturn void maia_run_reaper(const maia_reaper_plan *plan) {
  const int null_descriptor = open("/dev/null", O_RDWR | O_CLOEXEC);
  if (null_descriptor < 0 || dup2(null_descriptor, STDIN_FILENO) < 0 ||
      dup2(null_descriptor, STDOUT_FILENO) < 0 ||
      dup2(null_descriptor, STDERR_FILENO) < 0) {
    _exit(0);
  }
  int keep[5] = {plan->pipe_read, plan->parent, plan->tree, plan->kill,
                 plan->events};
  (void)maia_close_except(keep, 5U);
  uint8_t byte = 0U;
  ssize_t bytes = 0;
  do {
    bytes = read(plan->pipe_read, &byte, sizeof(byte));
  } while (bytes < 0 && errno == EINTR);
  if (faccessat(plan->parent, plan->name, F_OK, 0) != 0) {
    _exit(0);
  }
  (void)maia_write_kill(plan->kill);
  const uint64_t deadline =
      maia_monotonic_milliseconds() + MAIA_REAPER_DRAIN_MILLISECONDS;
  while (maia_monotonic_milliseconds() < deadline) {
    uint64_t populated = 1U;
    if (maia_read_keyed_u64_fd(plan->events, "populated", &populated) == 0 &&
        populated == 0U) {
      break;
    }
    const struct timespec pause = {.tv_sec = 0, .tv_nsec = 50000000L};
    (void)nanosleep(&pause, NULL);
  }
  maia_remove_cgroup_children(plan->tree, 0);
  (void)close(plan->tree);
  maia_restore_mode(plan->parent, NULL, 0755);
  (void)unlinkat(plan->parent, plan->name, AT_REMOVEDIR);
  _exit(0);
}

static int maia_start_reaper(maia_host *host) {
  int descriptors[2] = {-1, -1};
  if (maia_make_pipe(descriptors) != 0) {
    return -1;
  }
  const pid_t reaper = fork();
  if (reaper < 0) {
    maia_close_descriptor(&descriptors[0]);
    maia_close_descriptor(&descriptors[1]);
    return -1;
  }
  if (reaper == 0) {
    (void)close(descriptors[1]);
    const maia_reaper_plan plan = {
        .pipe_read = descriptors[0],
        .parent = host->parent_cgroup,
        .tree = host->tree_cgroup,
        .kill = host->tree_kill,
        .events = host->tree_events,
        .name = host->tree_name,
    };
    maia_run_reaper(&plan);
  }
  maia_close_descriptor(&descriptors[0]);
  host->reaper_pipe = descriptors[1];
  return 0;
}

/* --- confinement --------------------------------------------------------- */

/*
 * cgroupfs mounted anywhere but /sys would escape the Landlock rule that
 * keeps targets out of their limits, so such a host gets no launch.
 */
static int maia_cgroupfs_only_under_sys(void) {
  FILE *mounts = fopen("/proc/self/mountinfo", "re");
  if (mounts == NULL) {
    return -1;
  }
  char line[4096];
  int result = 0;
  while (result == 0 && fgets(line, sizeof(line), mounts) != NULL) {
    const char *separator = strstr(line, " - ");
    if (separator == NULL) {
      continue;
    }
    const char *type = separator + 3;
    if (strncmp(type, "cgroup2 ", 8U) != 0 &&
        strncmp(type, "cgroup ", 7U) != 0) {
      continue;
    }
    /* Field 5 is the mount point. */
    const char *field = line;
    for (int index = 0; index < 4 && field != NULL; index += 1) {
      field = strchr(field, ' ');
      field = field == NULL ? NULL : field + 1;
    }
    if (field == NULL || strncmp(field, "/sys/", 5U) != 0) {
      result = -1;
    }
  }
  (void)fclose(mounts);
  return result;
}


static __u64 maia_landlock_write_rights(long abi) {
  __u64 rights = LANDLOCK_ACCESS_FS_WRITE_FILE | LANDLOCK_ACCESS_FS_REMOVE_DIR |
                 LANDLOCK_ACCESS_FS_REMOVE_FILE |
                 LANDLOCK_ACCESS_FS_MAKE_CHAR | LANDLOCK_ACCESS_FS_MAKE_DIR |
                 LANDLOCK_ACCESS_FS_MAKE_REG | LANDLOCK_ACCESS_FS_MAKE_SOCK |
                 LANDLOCK_ACCESS_FS_MAKE_FIFO | LANDLOCK_ACCESS_FS_MAKE_BLOCK |
                 LANDLOCK_ACCESS_FS_MAKE_SYM;
  if (abi >= 2L) {
    rights |= LANDLOCK_ACCESS_FS_REFER;
  }
  if (abi >= 3L) {
    rights |= LANDLOCK_ACCESS_FS_TRUNCATE;
  }
  return rights;
}

static int maia_grant_top_level_writes(int ruleset, __u64 rights) {
  DIR *root = opendir("/");
  if (root == NULL) {
    return -1;
  }
  int result = 0;
  for (struct dirent *entry = readdir(root); entry != NULL;
       entry = readdir(root)) {
    if (entry->d_name[0] == '.' && (entry->d_name[1] == '\0' ||
                                    (entry->d_name[1] == '.' &&
                                     entry->d_name[2] == '\0'))) {
      continue;
    }
    if (strcmp(entry->d_name, "sys") == 0) {
      continue;
    }
    /* A top-level symlink (merged /usr) is covered by its target's rule. */
    const int directory = openat(dirfd(root), entry->d_name,
                                 O_PATH | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (directory < 0) {
      continue;
    }
    const struct landlock_path_beneath_attr rule = {
        .allowed_access = rights,
        .parent_fd = directory,
    };
    if (syscall(SYS_landlock_add_rule, ruleset, LANDLOCK_RULE_PATH_BENEATH,
                &rule, 0U) != 0) {
      result = -1;
    }
    (void)close(directory);
  }
  (void)closedir(root);
  return result;
}

/* --- read denials -------------------------------------------------------- */

/*
 * A Claude Code worker must not read the Node's runtime directory
 * (its connection descriptor and the operator's bearer) or the Maia auth
 * file. The Node names them, one absolute path per line, in the helper's
 * only environment variable. Landlock grants by inclusion, so the helper
 * grants file reads beneath every entry of every ancestor of a denied path
 * except the denied path itself and the ancestors, which it walks into.
 * Listing a directory stays allowed (names are not secrets); a file created
 * later directly inside an ancestor gets no grant and stays unreadable.
 */
#define MAIA_READ_DENIALS_VARIABLE "MAIA_PROCESS_HOST_DENY_READ"
#define MAIA_MAX_READ_DENIALS 8U
#define MAIA_MAX_READ_DENIAL_DEPTH 64U

typedef struct {
  char paths[MAIA_MAX_READ_DENIALS][PATH_MAX];
  size_t count;
} maia_read_denials;

/*
 * The real location of a path whose leaf may not exist yet: the deepest
 * existing ancestor resolved without symbolic links, then the missing rest.
 */
static int maia_resolve_denial(const char *path, char *resolved) {
  char prefix[PATH_MAX];
  char suffix[PATH_MAX] = "";
  if (strlen(path) >= sizeof(prefix)) {
    return -1;
  }
  (void)strcpy(prefix, path);
  for (;;) {
    char real[PATH_MAX];
    if (realpath(prefix, real) != NULL) {
      const int written = snprintf(resolved, PATH_MAX, "%s%s",
                                   strcmp(real, "/") == 0 ? "" : real, suffix);
      return written > 0 && (size_t)written < PATH_MAX ? 0 : -1;
    }
    char *slash = strrchr(prefix, '/');
    if (errno != ENOENT || slash == NULL || slash == prefix) {
      return -1;
    }
    char rest[PATH_MAX];
    const int written = snprintf(rest, sizeof(rest), "%s%s", slash, suffix);
    if (written < 0 || (size_t)written >= sizeof(rest)) {
      return -1;
    }
    (void)strcpy(suffix, rest);
    *slash = '\0';
  }
}

/* Normalized: absolute, no empty, `.` or `..` component, no trailing slash. */
static bool maia_normalized_path(const char *path) {
  if (path[0] != '/' || path[1] == '\0') {
    return false;
  }
  for (const char *component = path + 1; component != NULL;) {
    const char *slash = strchr(component, '/');
    const size_t length =
        slash == NULL ? strlen(component) : (size_t)(slash - component);
    if (length == 0U || (length == 1U && component[0] == '.') ||
        (length == 2U && component[0] == '.' && component[1] == '.')) {
      return false;
    }
    component = slash == NULL ? NULL : slash + 1;
  }
  return true;
}

/*
 * Landlock rules attach to inodes that exist now, so every file created or
 * replaced later directly in an ancestor of a denied path is unreadable to
 * the worker. Under a shared sticky directory such as /tmp that would break
 * every program, so such a denial fails the launch: the runtime directory
 * belongs under $XDG_RUNTIME_DIR on Linux.
 */
static bool maia_has_shared_ancestor(const char *path) {
  char ancestor[PATH_MAX];
  (void)snprintf(ancestor, sizeof(ancestor), "%s", path);
  for (char *slash = strrchr(ancestor, '/'); slash != NULL && slash != ancestor;
       slash = strrchr(ancestor, '/')) {
    *slash = '\0';
    struct stat metadata;
    if (lstat(ancestor, &metadata) == 0 && (metadata.st_mode & S_ISVTX) != 0) {
      return true;
    }
  }
  return false;
}

/* Absent: no denial. Present: 1 to 8 absolute lines, or the launch fails. */
static int maia_parse_read_denials(maia_read_denials *denials) {
  denials->count = 0U;
  const char *value = getenv(MAIA_READ_DENIALS_VARIABLE);
  if (value == NULL) {
    return 0;
  }
  const char *line = value;
  while (*line != '\0' || line == value) {
    const char *end = strchr(line, '\n');
    const size_t length = end == NULL ? strlen(line) : (size_t)(end - line);
    char path[PATH_MAX];
    if (denials->count == MAIA_MAX_READ_DENIALS || length < 2U ||
        length >= sizeof(path) || line[0] != '/') {
      return -1;
    }
    memcpy(path, line, length);
    path[length] = '\0';
    if (!maia_normalized_path(path) ||
        maia_resolve_denial(path, denials->paths[denials->count]) != 0 ||
        strcmp(denials->paths[denials->count], "/") == 0) {
      return -1;
    }
    denials->count += 1U;
    if (end == NULL) {
      break;
    }
    line = end + 1;
  }
  return denials->count > 0U ? 0 : -1;
}

static bool maia_is_denied(const char *path,
                           const maia_read_denials *denials) {
  for (size_t index = 0U; index < denials->count; index += 1U) {
    if (strcmp(denials->paths[index], path) == 0) {
      return true;
    }
  }
  return false;
}

/* Whether a denied path lies strictly beneath `path`. */
static bool maia_leads_to_denial(const char *path,
                                 const maia_read_denials *denials) {
  const size_t length = strlen(path);
  for (size_t index = 0U; index < denials->count; index += 1U) {
    if (strncmp(denials->paths[index], path, length) == 0 &&
        denials->paths[index][length] == '/') {
      return true;
    }
  }
  return false;
}

static int maia_grant_read(int ruleset, int directory, const char *name) {
  const int entry = openat(directory, name, O_PATH | O_NOFOLLOW | O_CLOEXEC);
  if (entry < 0) {
    /* Gone, or unreachable to this user: a worker cannot read it either. */
    return 0;
  }
  const struct landlock_path_beneath_attr rule = {
      .allowed_access = LANDLOCK_ACCESS_FS_READ_FILE,
      .parent_fd = entry,
  };
  const long added = syscall(SYS_landlock_add_rule, ruleset,
                             LANDLOCK_RULE_PATH_BENEATH, &rule, 0U);
  (void)close(entry);
  return added == 0 ? 0 : -1;
}

/* Grants reads beneath each entry of `path` that is neither denied nor on the way to a denial. */
static int maia_grant_reads_except(int ruleset, const char *path,
                                   const maia_read_denials *denials,
                                   unsigned int depth) {
  if (depth > MAIA_MAX_READ_DENIAL_DEPTH) {
    return -1;
  }
  /* An ancestor that is a symbolic link or cannot be listed fails closed. */
  const int descriptor =
      open(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  DIR *directory = descriptor < 0 ? NULL : fdopendir(descriptor);
  if (directory == NULL) {
    if (descriptor >= 0) {
      (void)close(descriptor);
    }
    return -1;
  }
  int result = 0;
  for (struct dirent *entry = readdir(directory);
       result == 0 && entry != NULL; entry = readdir(directory)) {
    if (strcmp(entry->d_name, ".") == 0 || strcmp(entry->d_name, "..") == 0) {
      continue;
    }
    char child[PATH_MAX];
    const int written = snprintf(child, sizeof(child), "%s/%s",
                                 strcmp(path, "/") == 0 ? "" : path,
                                 entry->d_name);
    if (written < 0 || (size_t)written >= sizeof(child)) {
      result = -1;
      break;
    }
    struct stat metadata;
    if (maia_is_denied(child, denials) ||
        fstatat(dirfd(directory), entry->d_name, &metadata,
                AT_SYMLINK_NOFOLLOW) != 0 ||
        S_ISLNK(metadata.st_mode)) {
      /* A link's target keeps the rule of its own location. */
      continue;
    }
    if (maia_leads_to_denial(child, denials)) {
      result = S_ISDIR(metadata.st_mode)
                   ? maia_grant_reads_except(ruleset, child, denials,
                                             depth + 1U)
                   : -1;
      continue;
    }
    result = maia_grant_read(ruleset, dirfd(directory), entry->d_name);
  }
  (void)closedir(directory);
  return result;
}

/*
 * A target that runs its own filesystem sandbox: Codex confines the commands
 * it runs with bubblewrap, which makes the root mount a slave in a new mount
 * namespace, and Landlock refuses any mount change inside a domain that
 * handles a filesystem right. The Node names such a tree in the helper's
 * second variable, whose one value is `vendor-sandbox`; its domain then
 * handles no filesystem right and keeps the signal and abstract socket
 * scoping. It cannot be combined with read denials.
 */
#define MAIA_FILESYSTEM_MODE_VARIABLE "MAIA_PROCESS_HOST_FILESYSTEM"
#define MAIA_FILESYSTEM_VENDOR_SANDBOX "vendor-sandbox"

/* 0: Maia's rules, 1: the target's own sandbox, -1: an unknown value. */
static int maia_filesystem_mode(void) {
  const char *value = getenv(MAIA_FILESYSTEM_MODE_VARIABLE);
  if (value == NULL) {
    return 0;
  }
  return strcmp(value, MAIA_FILESYSTEM_VENDOR_SANDBOX) == 0 ? 1 : -1;
}

/*
 * The Landlock domain every target enters: writes everywhere except under
 * /sys, no signal to a process outside the domain, and, when the Node names
 * read denials, no file read beneath them. A target with its own filesystem
 * sandbox gets only the scoping. Without the scoped ABI there is no hard
 * containment, so the launch fails closed.
 */
static int maia_build_landlock_ruleset(maia_host *host) {
  const long abi = syscall(SYS_landlock_create_ruleset, NULL, 0U,
                           LANDLOCK_CREATE_RULESET_VERSION);
  if (abi < MAIA_LANDLOCK_SCOPED_ABI) {
    host->prepare_diagnostic = "landlock_unavailable";
    return -1;
  }
  if (maia_cgroupfs_only_under_sys() != 0) {
    host->prepare_diagnostic = "cgroupfs_outside_sys";
    return -1;
  }
  const int mode = maia_filesystem_mode();
  const __u64 rights = mode == 1 ? 0ULL : maia_landlock_write_rights(abi);
  static maia_read_denials denials;
  if (maia_parse_read_denials(&denials) != 0) {
    host->prepare_diagnostic = "read_denial_invalid";
    return -1;
  }
  if (mode < 0 || (mode == 1 && denials.count > 0U)) {
    host->prepare_diagnostic = "filesystem_mode_invalid";
    return -1;
  }
  for (size_t index = 0U; index < denials.count; index += 1U) {
    if (maia_has_shared_ancestor(denials.paths[index])) {
      host->prepare_diagnostic = "read_denial_shared_ancestor";
      return -1;
    }
  }
  maia_landlock_ruleset_attr attributes;
  memset(&attributes, 0, sizeof(attributes));
  attributes.handled_access_fs =
      rights | (denials.count > 0U ? LANDLOCK_ACCESS_FS_READ_FILE : 0ULL);
  attributes.scoped =
      MAIA_LANDLOCK_SCOPE_SIGNAL | MAIA_LANDLOCK_SCOPE_ABSTRACT_UNIX_SOCKET;
  const long ruleset = syscall(SYS_landlock_create_ruleset, &attributes,
                               sizeof(attributes), 0U);
  if (ruleset < 0) {
    host->prepare_diagnostic = "landlock_unavailable";
    return -1;
  }
  host->landlock_ruleset = (int)ruleset;
  if (mode == 1) {
    return 0;
  }
  if (maia_grant_top_level_writes(host->landlock_ruleset, rights) != 0) {
    host->prepare_diagnostic = "landlock_rules_failed";
    return -1;
  }
  if (denials.count > 0U &&
      maia_grant_reads_except(host->landlock_ruleset, "/", &denials, 0U) !=
          0) {
    host->prepare_diagnostic = "read_denial_failed";
    return -1;
  }
  return 0;
}

#if __BYTE_ORDER__ != __ORDER_LITTLE_ENDIAN__
#error "the seccomp filter reads the low word of each argument"
#endif
#if defined(__x86_64__)
#define MAIA_AUDIT_ARCH AUDIT_ARCH_X86_64
#elif defined(__aarch64__)
#define MAIA_AUDIT_ARCH AUDIT_ARCH_AARCH64
#endif
#define MAIA_ARGUMENT(index)                                                   \
  ((__u32)(offsetof(struct seccomp_data, args) + (index) * sizeof(__u64)))
#define MAIA_DENY(errno_value) (SECCOMP_RET_ERRNO | (errno_value))
/* The syscall only acts on the caller itself (argument 0 is pid 0). */
#define MAIA_SELF_ONLY(number)                                                 \
  BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (number), 0, 4),                         \
      BPF_STMT(BPF_LD | BPF_W | BPF_ABS, MAIA_ARGUMENT(0)),                    \
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 0, 0, 1),                            \
      BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),                            \
      BPF_STMT(BPF_RET | BPF_K, MAIA_DENY(EPERM))
/* `which` names a single process and `who` is the caller (0). */
#define MAIA_SELF_PROCESS(number, process_kind)                                \
  BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (number), 0, 6),                         \
      BPF_STMT(BPF_LD | BPF_W | BPF_ABS, MAIA_ARGUMENT(0)),                    \
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (process_kind), 0, 3),               \
      BPF_STMT(BPF_LD | BPF_W | BPF_ABS, MAIA_ARGUMENT(1)),                    \
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 0, 0, 1),                            \
      BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),                            \
      BPF_STMT(BPF_RET | BPF_K, MAIA_DENY(EPERM))

/*
 * Kernel interfaces Landlock does not mediate. clone3 answers ENOSYS, as in
 * Docker's default profile, so libc falls back to clone, which cannot name a
 * cgroup. Resource limits, scheduling policy and priority stay changeable for
 * the caller only: on the helper, the reaper or the Node they would let a
 * target kill or starve its supervisors. The cost: a library that changes
 * one of its own threads by thread id (pthread_setschedparam, per-thread
 * niceness) gets EPERM. CPU affinity stays open: libraries pin their own
 * threads by thread id, and a pinned helper still gets its fair share.
 */
static struct sock_filter maia_target_filter[] = {
    BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, arch)),
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, MAIA_AUDIT_ARCH, 1, 0),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_KILL_PROCESS),
    BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, nr)),
#if defined(__x86_64__)
    BPF_JUMP(BPF_JMP | BPF_JGE | BPF_K, __X32_SYSCALL_BIT, 0, 1),
    BPF_STMT(BPF_RET | BPF_K, MAIA_DENY(ENOSYS)),
#endif
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_clone3, 0, 1),
    BPF_STMT(BPF_RET | BPF_K, MAIA_DENY(ENOSYS)),
    MAIA_SELF_ONLY(SYS_prlimit64),
    MAIA_SELF_ONLY(SYS_sched_setattr),
    MAIA_SELF_ONLY(SYS_sched_setscheduler),
    MAIA_SELF_ONLY(SYS_sched_setparam),
    MAIA_SELF_PROCESS(SYS_setpriority, PRIO_PROCESS),
    /* IOPRIO_WHO_PROCESS */
    MAIA_SELF_PROCESS(SYS_ioprio_set, 1),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),
};

/* --- target ------------------------------------------------------------- */

/* Any write to the file since prepare moves its modification times. */
static bool maia_same_target(const struct stat *then) {
  struct stat now;
  return fstat(MAIA_TARGET_ARTIFACT_FD, &now) == 0 &&
         now.st_size == then->st_size &&
         now.st_mtim.tv_sec == then->st_mtim.tv_sec &&
         now.st_mtim.tv_nsec == then->st_mtim.tv_nsec &&
         now.st_ctim.tv_sec == then->st_ctim.tv_sec &&
         now.st_ctim.tv_nsec == then->st_ctim.tv_nsec;
}


typedef struct {
  int gate;
  int input;
  int output;
  int error;
  int working_directory;
  int landlock_ruleset;
  int exec_status;
  pid_t parent;
  const maia_launch *launch;
  const struct stat *identity;
  const maia_private_group *private_group;
} maia_child_plan;

/* Tells the helper which step failed before exec, then exits. */
static _Noreturn void maia_child_failed(const maia_child_plan *plan,
                                        uint8_t step, int code) {
  ssize_t bytes = 0;
  do {
    bytes = write(plan->exec_status, &step, sizeof(step));
  } while (bytes < 0 && errno == EINTR);
  _exit(code);
}

/* Runs in the new process, already inside the tree cgroup, until execve. */
static _Noreturn void maia_run_child(const maia_child_plan *plan) {
  if (prctl(PR_SET_PDEATHSIG, SIGKILL) != 0 || getppid() != plan->parent ||
      setsid() < 0) {
    _exit(126);
  }
  struct sigaction defaults;
  memset(&defaults, 0, sizeof(defaults));
  defaults.sa_handler = SIG_DFL;
  (void)sigemptyset(&defaults.sa_mask);
  const int signals[] = {SIGHUP, SIGINT, SIGPIPE, SIGQUIT, SIGTERM, SIGTTOU};
  for (size_t index = 0U; index < sizeof(signals) / sizeof(signals[0]);
       index += 1U) {
    (void)sigaction(signals[index], &defaults, NULL);
  }
  sigset_t empty;
  (void)sigemptyset(&empty);
  (void)sigprocmask(SIG_SETMASK, &empty, NULL);
  uint8_t gate = 0U;
  ssize_t bytes = 0;
  do {
    bytes = read(plan->gate, &gate, sizeof(gate));
  } while (bytes < 0 && errno == EINTR);
  if (bytes != 1 || gate != (uint8_t)MAIA_START_GATE_BYTE) {
    _exit(125);
  }
  struct sock_fprog filter = {
      .len = (unsigned short)(sizeof(maia_target_filter) /
                              sizeof(maia_target_filter[0])),
      .filter = maia_target_filter,
  };
  /* Core dumps would be written by a handler outside the tree. */
  const struct rlimit none = {.rlim_cur = 0, .rlim_max = 0};
  int keep[2] = {plan->exec_status, MAIA_TARGET_ARTIFACT_FD};
  if (dup2(plan->input, STDIN_FILENO) < 0 ||
      dup2(plan->output, STDOUT_FILENO) < 0 ||
      dup2(plan->error, STDERR_FILENO) < 0 ||
      fchdir(plan->working_directory) != 0 ||
      setrlimit(RLIMIT_CORE, &none) != 0 ||
      prctl(PR_SET_NO_NEW_PRIVS, 1L, 0L, 0L, 0L) != 0 ||
      syscall(SYS_landlock_restrict_self, plan->landlock_ruleset, 0U) != 0 ||
      syscall(SYS_seccomp, SECCOMP_SET_MODE_FILTER, 0U, &filter) != 0 ||
      maia_close_except(keep, 2U) != 0) {
    maia_child_failed(plan, 1U, 124);
  }
  /*
   * fd 4 is the approved file, close-on-exec. Running it through the
   * descriptor leaves no window to swap the path between check and launch.
   * A script fails with ENOENT because its interpreter needs a path; that
   * path runs after one more identity check.
   */
  /* START checked the file; this narrows the window to the exec itself. */
  if (!maia_same_target(plan->identity)) {
    maia_child_failed(plan, 3U, 124);
  }
  execveat(MAIA_TARGET_ARTIFACT_FD, "", plan->launch->arguments,
           plan->launch->environment, AT_EMPTY_PATH);
  if (errno == ENOENT &&
      maia_validate_target_artifact(plan->launch, plan->private_group) == 0) {
    execve(plan->launch->executable, plan->launch->arguments,
           plan->launch->environment);
  }
  maia_child_failed(plan, 2U, 127);
}

static pid_t maia_clone_into_tree(const maia_host *host) {
  struct clone_args arguments;
  memset(&arguments, 0, sizeof(arguments));
  arguments.flags = CLONE_INTO_CGROUP;
  arguments.exit_signal = (__u64)SIGCHLD;
  arguments.cgroup = (__u64)(unsigned int)host->tree_cgroup;
  return (pid_t)syscall(SYS_clone3, &arguments, sizeof(arguments));
}

static void maia_close_target_pipes(maia_host *host) {
  maia_close_descriptor(&host->start_gate);
  maia_close_descriptor(&host->target_stdin);
  maia_close_descriptor(&host->target_stdout);
  maia_close_descriptor(&host->target_stderr);
}

static int maia_spawn_target(maia_host *host) {
  int gate_pipe[2] = {-1, -1};
  int input_pipe[2] = {-1, -1};
  int output_pipe[2] = {-1, -1};
  int error_pipe[2] = {-1, -1};
  int status_pipe[2] = {-1, -1};
  int null_input = -1;
  int working_directory = -1;
  /* Only a group-writable target needs the account files. */
  struct stat target_mode;
  if (fstat(MAIA_TARGET_ARTIFACT_FD, &target_mode) == 0 &&
      (target_mode.st_mode & 0020) != 0) {
    host->private_group = maia_read_private_group();
  }
  if (maia_validate_target_artifact(&host->launch, &host->private_group) != 0 ||
      fstat(MAIA_TARGET_ARTIFACT_FD, &host->target_identity) != 0) {
    host->prepare_diagnostic = "target_identity_invalid";
    goto failed;
  }
  if (maia_make_pipe(gate_pipe) != 0 || maia_make_pipe(output_pipe) != 0 ||
      maia_make_pipe(error_pipe) != 0 || maia_make_pipe(status_pipe) != 0) {
    host->prepare_diagnostic = "output_pipe_failed";
    goto failed;
  }
  if (host->launch.pipe_standard_input) {
    if (maia_make_pipe(input_pipe) != 0) {
      host->prepare_diagnostic = "input_pipe_failed";
      goto failed;
    }
  } else {
    null_input = open("/dev/null", O_RDONLY | O_CLOEXEC);
    if (null_input < 0) {
      host->prepare_diagnostic = "null_input_failed";
      goto failed;
    }
  }
  working_directory = open(host->launch.working_directory,
                           O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  if (working_directory < 0) {
    host->prepare_diagnostic = "working_directory_invalid";
    goto failed;
  }
  const maia_child_plan plan = {
      .gate = gate_pipe[0],
      .input = host->launch.pipe_standard_input ? input_pipe[0] : null_input,
      .output = output_pipe[1],
      .error = error_pipe[1],
      .working_directory = working_directory,
      .landlock_ruleset = host->landlock_ruleset,
      .exec_status = status_pipe[1],
      .identity = &host->target_identity,
      .private_group = &host->private_group,
      .parent = getpid(),
      .launch = &host->launch,
  };
  const pid_t child = maia_clone_into_tree(host);
  if (child < 0) {
    host->prepare_diagnostic = "clone_into_cgroup_failed";
    goto failed;
  }
  if (child == 0) {
    maia_run_child(&plan);
  }
  host->target = child;
  host->start_gate = gate_pipe[1];
  gate_pipe[1] = -1;
  host->target_stdin = input_pipe[1];
  input_pipe[1] = -1;
  host->target_stdout = output_pipe[0];
  output_pipe[0] = -1;
  host->target_stderr = error_pipe[0];
  error_pipe[0] = -1;
  host->target_exec_status = status_pipe[0];
  status_pipe[0] = -1;
  for (size_t index = 0U; index < 2U; index += 1U) {
    maia_close_descriptor(&gate_pipe[index]);
    maia_close_descriptor(&input_pipe[index]);
    maia_close_descriptor(&output_pipe[index]);
    maia_close_descriptor(&error_pipe[index]);
    maia_close_descriptor(&status_pipe[index]);
  }
  maia_close_descriptor(&null_input);
  maia_close_descriptor(&working_directory);
  if (maia_set_nonblocking(host->target_stdout) != 0 ||
      maia_set_nonblocking(host->target_stderr) != 0 ||
      maia_set_nonblocking(host->target_exec_status) != 0 ||
      (host->target_stdin >= 0 &&
       maia_set_nonblocking(host->target_stdin) != 0)) {
    host->prepare_diagnostic = "target_pipe_setup_failed";
    return -1;
  }
  return 0;

failed:
  for (size_t index = 0U; index < 2U; index += 1U) {
    maia_close_descriptor(&gate_pipe[index]);
    maia_close_descriptor(&input_pipe[index]);
    maia_close_descriptor(&output_pipe[index]);
    maia_close_descriptor(&error_pipe[index]);
    maia_close_descriptor(&status_pipe[index]);
  }
  maia_close_descriptor(&null_input);
  maia_close_descriptor(&working_directory);
  return -1;
}

/* --- metrics ------------------------------------------------------------- */

enum {
  MAIA_METRIC_CPU,
  MAIA_METRIC_MEMORY,
  MAIA_METRIC_RSS,
  MAIA_METRIC_PEAK_RSS,
  MAIA_METRIC_PROCESSES,
  MAIA_METRIC_DESCRIPTORS,
  MAIA_METRIC_IO_READ,
  MAIA_METRIC_IO_WRITE,
  MAIA_METRIC_WALL
};

static void maia_metric_set(maia_metrics *metrics, int index, uint64_t value) {
  metrics->values[index] = value;
  metrics->available |= 1ULL << (unsigned)index;
}

static maia_metrics maia_target_metrics(const maia_host *host, uint64_t now) {
  maia_metrics metrics;
  memset(&metrics, 0, sizeof(metrics));
  uint64_t value = 0U;
  if (host->tree_cgroup >= 0) {
    if (maia_read_keyed_u64_fd(host->tree_cpu_stat, "usage_usec", &value) ==
        0) {
      maia_metric_set(&metrics, MAIA_METRIC_CPU, value / 1000ULL);
    }
    if (maia_read_u64_at(host->tree_cgroup, "memory.current", &value) == 0) {
      maia_metric_set(&metrics, MAIA_METRIC_MEMORY, value);
    }
    if (maia_count_tree_processes(host, UINT64_MAX, &value) == 0) {
      maia_metric_set(&metrics, MAIA_METRIC_PROCESSES, value);
    }
  }
  maia_metric_set(&metrics, MAIA_METRIC_WALL,
                  now - host->target_started_milliseconds);
  return metrics;
}

static int maia_count_descriptors(uint64_t *count) {
  DIR *directory = opendir("/proc/self/fd");
  if (directory == NULL) {
    return -1;
  }
  uint64_t entries = 0U;
  for (struct dirent *entry = readdir(directory); entry != NULL;
       entry = readdir(directory)) {
    if (entry->d_name[0] != '.') {
      entries += 1U;
    }
  }
  (void)closedir(directory);
  /* The directory stream itself held one descriptor while counting. */
  *count = entries > 0U ? entries - 1U : 0U;
  return 0;
}

static int maia_status_kilobytes(const char *key, uint64_t *bytes) {
  char text[4096];
  if (maia_read_text_at(AT_FDCWD, "/proc/self/status", text, sizeof(text)) !=
      0) {
    return -1;
  }
  const size_t key_length = strlen(key);
  for (char *line = text; line != NULL && *line != '\0';) {
    char *next = strchr(line, '\n');
    if (next != NULL) {
      *next = '\0';
      next += 1;
    }
    if (strncmp(line, key, key_length) == 0 && line[key_length] == ':') {
      char *end = NULL;
      const unsigned long long kilobytes =
          strtoull(line + key_length + 1U, &end, 10);
      if (end == line + key_length + 1U) {
        return -1;
      }
      *bytes = (uint64_t)kilobytes * 1024ULL;
      return 0;
    }
    line = next;
  }
  return -1;
}

static int maia_io_bytes(const char *key, uint64_t *bytes) {
  char text[1024];
  if (maia_read_text_at(AT_FDCWD, "/proc/self/io", text, sizeof(text)) != 0) {
    return -1;
  }
  const size_t key_length = strlen(key);
  for (char *line = text; line != NULL && *line != '\0';) {
    char *next = strchr(line, '\n');
    if (next != NULL) {
      *next = '\0';
      next += 1;
    }
    if (strncmp(line, key, key_length) == 0 && line[key_length] == ':') {
      char *end = NULL;
      const unsigned long long value =
          strtoull(line + key_length + 1U, &end, 10);
      if (end == line + key_length + 1U) {
        return -1;
      }
      *bytes = (uint64_t)value;
      return 0;
    }
    line = next;
  }
  return -1;
}

static maia_metrics maia_host_metrics(const maia_host *host, uint64_t now) {
  maia_metrics metrics;
  memset(&metrics, 0, sizeof(metrics));
  struct rusage usage;
  if (getrusage(RUSAGE_SELF, &usage) == 0) {
    const uint64_t microseconds =
        (uint64_t)usage.ru_utime.tv_sec * 1000000ULL +
        (uint64_t)usage.ru_utime.tv_usec +
        (uint64_t)usage.ru_stime.tv_sec * 1000000ULL +
        (uint64_t)usage.ru_stime.tv_usec;
    maia_metric_set(&metrics, MAIA_METRIC_CPU, microseconds / 1000ULL);
  }
  uint64_t value = 0U;
  if (maia_status_kilobytes("VmRSS", &value) == 0) {
    maia_metric_set(&metrics, MAIA_METRIC_MEMORY, value);
    maia_metric_set(&metrics, MAIA_METRIC_RSS, value);
  }
  if (maia_status_kilobytes("VmHWM", &value) == 0) {
    maia_metric_set(&metrics, MAIA_METRIC_PEAK_RSS, value);
  }
  maia_metric_set(&metrics, MAIA_METRIC_PROCESSES, 1U);
  if (maia_count_descriptors(&value) == 0) {
    maia_metric_set(&metrics, MAIA_METRIC_DESCRIPTORS, value);
  }
  if (maia_io_bytes("read_bytes", &value) == 0) {
    maia_metric_set(&metrics, MAIA_METRIC_IO_READ, value);
  }
  if (maia_io_bytes("write_bytes", &value) == 0) {
    maia_metric_set(&metrics, MAIA_METRIC_IO_WRITE, value);
  }
  maia_metric_set(&metrics, MAIA_METRIC_WALL,
                  now - host->helper_started_milliseconds);
  return metrics;
}

static void maia_write_metrics(uint8_t *payload, const maia_metrics *metrics) {
  maia_write_u64(payload, metrics->available);
  for (size_t index = 0U; index < 9U; index += 1U) {
    maia_write_u64(payload + 8U + index * 8U,
                   (metrics->available & (1ULL << index)) != 0U
                       ? metrics->values[index]
                       : MAIA_METRIC_NOT_EXPOSED);
  }
}

static int maia_queue_snapshot(maia_host *host, uint64_t now) {
  uint8_t payload[MAIA_SNAPSHOT_BYTES];
  const maia_metrics target = maia_target_metrics(host, now);
  const maia_metrics helper = maia_host_metrics(host, now);
  maia_write_u64(payload, MAIA_LINUX_CAPABILITY_BITMAP);
  maia_write_metrics(payload + 8U, &target);
  maia_write_metrics(payload + 88U, &helper);
  return maia_queue_control(host, MAIA_MESSAGE_SNAPSHOT, payload,
                            sizeof(payload));
}

/* --- lifecycle ----------------------------------------------------------- */

static int maia_prepare(maia_host *host, const maia_frame *frame) {
  if (maia_parse_launch(frame->payload, frame->payload_length,
                        MAIA_LINUX_TARGET, MAIA_TIER_HARD_CONTAINMENT,
                        &host->launch) != 0 ||
      host->launch.interactive_terminal || host->launch.invocation_attachment) {
    host->prepare_diagnostic = "launch_invalid";
    return -1;
  }
  host->pending_input = malloc(host->launch.maximum_pending_input_bytes);
  if (host->pending_input == NULL) {
    host->prepare_diagnostic = "input_allocation_failed";
    return -1;
  }
  if (maia_build_landlock_ruleset(host) != 0 ||
      maia_create_tree_cgroup(host) != 0) {
    return -1;
  }
  if (maia_start_reaper(host) != 0) {
    host->prepare_diagnostic = "reaper_start_failed";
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
  maia_write_u16(payload, MAIA_LINUX_TARGET);
  maia_write_u16(payload + 2U, MAIA_TIER_HARD_CONTAINMENT);
  maia_write_u64(payload + 4U, MAIA_LINUX_CAPABILITY_BITMAP);
  if (maia_prepared_receipt(host->nonce, frame->payload, frame->payload_length,
                            payload + 12U) != 0 ||
      maia_queue_control(host, MAIA_MESSAGE_PREPARED, payload,
                         sizeof(payload)) != 0) {
    host->prepare_diagnostic = "prepared_receipt_failed";
    return -1;
  }
  return 0;
}

static void maia_terminate(maia_host *host) {
  if (host->phase == MAIA_PHASE_FINISHING) {
    return;
  }
  maia_close_descriptor(&host->start_gate);
  if (!host->kill_requested) {
    maia_kill_tree(host);
  }
  if (host->phase != MAIA_PHASE_TERMINATING) {
    host->phase = MAIA_PHASE_TERMINATING;
    host->cleanup_deadline_milliseconds =
        maia_monotonic_milliseconds() + MAIA_CLEANUP_MILLISECONDS;
  }
}

static int maia_queue_started(maia_host *host) {
  uint8_t payload[10];
  maia_write_u64(payload, maia_monotonic_nanoseconds());
  maia_write_u16(payload + 8U, 0U);
  return maia_queue_control(host, MAIA_MESSAGE_STARTED, payload,
                            sizeof(payload));
}

static int maia_start(maia_host *host) {
  if (maia_validate_target_artifact(&host->launch, &host->private_group) !=
          0 ||
      !maia_same_target(&host->target_identity)) {
    host->prepare_diagnostic = "target_identity_changed";
    return -1;
  }
  const uint8_t gate = (uint8_t)MAIA_START_GATE_BYTE;
  ssize_t bytes = 0;
  do {
    bytes = write(host->start_gate, &gate, sizeof(gate));
  } while (bytes < 0 && errno == EINTR);
  maia_close_descriptor(&host->start_gate);
  if (bytes != 1) {
    host->prepare_diagnostic = "target_start_failed";
    return -1;
  }
  host->target_started_milliseconds = maia_monotonic_milliseconds();
  host->next_sample_milliseconds = host->target_started_milliseconds;
  host->phase = MAIA_PHASE_RUNNING;
  return maia_queue_started(host);
}

static int maia_append_input(maia_host *host, const maia_frame *frame) {
  if (frame->payload_length == 0U ||
      frame->payload_length > host->launch.maximum_data_chunk_bytes ||
      host->pending_input_length + frame->payload_length >
          host->launch.maximum_pending_input_bytes) {
    return -1;
  }
  if (host->pending_input_offset > 0U && host->pending_input_length > 0U) {
    memmove(host->pending_input,
            host->pending_input + host->pending_input_offset,
            host->pending_input_length);
  }
  host->pending_input_offset = 0U;
  memcpy(host->pending_input + host->pending_input_length, frame->payload,
         frame->payload_length);
  host->pending_input_length += frame->payload_length;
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
  const bool terminate =
      frame->type == MAIA_MESSAGE_TERMINATE && frame->payload_length == 2U;
  switch (host->phase) {
  case MAIA_PHASE_AWAIT_LAUNCH:
    return frame->type == MAIA_MESSAGE_LAUNCH ? maia_prepare(host, frame) : -1;
  case MAIA_PHASE_PREPARED:
    if (frame->type == MAIA_MESSAGE_START && frame->payload_length == 0U) {
      return maia_start(host);
    }
    if (terminate) {
      maia_terminate(host);
      return 0;
    }
    return -1;
  case MAIA_PHASE_RUNNING:
    if (frame->type == MAIA_MESSAGE_STDIN_DATA &&
        !host->input_close_requested && host->target_stdin >= 0) {
      return maia_append_input(host, frame);
    }
    if (frame->type == MAIA_MESSAGE_STDIN_DATA && host->input_dropped &&
        !host->input_close_requested) {
      return frame->payload_length > 0U &&
                     frame->payload_length <=
                         host->launch.maximum_data_chunk_bytes
                 ? 0
                 : -1;
    }
    if (frame->type == MAIA_MESSAGE_STDIN_CLOSE &&
        frame->payload_length == 0U && !host->input_close_requested) {
      host->input_close_requested = true;
      if (host->pending_input_length == 0U) {
        maia_close_descriptor(&host->target_stdin);
      }
      return 0;
    }
    if (terminate) {
      maia_terminate(host);
      return 0;
    }
    return -1;
  case MAIA_PHASE_TERMINATING:
    return terminate ? 0 : -1;
  case MAIA_PHASE_FINISHING:
    return -1;
  }
  return -1;
}

static int maia_read_target_output(maia_host *host, int *descriptor,
                                   uint16_t message_type) {
  uint8_t buffer[MAIA_MAX_DATA_BYTES];
  const size_t capacity = host->launch.maximum_data_chunk_bytes;
  const ssize_t bytes = read(*descriptor, buffer, capacity);
  if (bytes > 0) {
    /* The exit or failure frame ended the Node's output: nothing follows it. */
    if (host->terminal_sent) {
      return 0;
    }
    if (maia_queue_data(host, message_type, buffer, (uint32_t)bytes) != 0) {
      (void)maia_queue_failure(host, 5U, 6U, "output_saturated");
      maia_terminate(host);
    }
    return 0;
  }
  if (bytes == 0) {
    maia_close_descriptor(descriptor);
    return 0;
  }
  return errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR ? 0 : -1;
}

static int maia_write_target_input(maia_host *host) {
  if (host->target_stdin < 0) {
    return host->pending_input_length == 0U ? 0 : -1;
  }
  if (host->pending_input_length > 0U) {
    const ssize_t bytes =
        write(host->target_stdin, host->pending_input + host->pending_input_offset,
              host->pending_input_length);
    if (bytes > 0) {
      host->pending_input_offset += (size_t)bytes;
      host->pending_input_length -= (size_t)bytes;
      if (host->pending_input_length == 0U) {
        host->pending_input_offset = 0U;
      }
    } else if (bytes < 0 && errno == EPIPE) {
      /* The target closed its input: drop what it will never read. */
      host->pending_input_offset = 0U;
      host->pending_input_length = 0U;
      host->input_dropped = true;
      maia_close_descriptor(&host->target_stdin);
      return 0;
    } else if (bytes < 0 && errno != EAGAIN && errno != EWOULDBLOCK &&
               errno != EINTR) {
      return -1;
    }
  }
  if (host->input_close_requested && host->pending_input_length == 0U) {
    maia_close_descriptor(&host->target_stdin);
  }
  return 0;
}

/*
 * The child writes one byte when a step before exec fails; a successful exec
 * closes the pipe. Read after the child exited, so the answer is final.
 */
static bool maia_target_exec_failed(const maia_host *host) {
  if (host->target_exec_status < 0) {
    return false;
  }
  uint8_t step = 0U;
  ssize_t bytes = 0;
  do {
    bytes = read(host->target_exec_status, &step, sizeof(step));
  } while (bytes < 0 && errno == EINTR);
  return bytes == 1;
}

/*
 * The exit frame ends the Node's output, which puts the output the target
 * wrote before it. A target that has exited wrote all of it already: queue the
 * bytes its pipes hold now. Output a descendant writes after that snapshot is
 * the cutoff: the exit frame ends the stream, and the host drops what follows.
 * A read that fails or a queue that fills reports a failure instead of an
 * exit, which keeps the Node from taking a truncated stream for a complete one.
 */
static void maia_queue_output_before_exit(maia_host *host) {
  maia_drain_result result = maia_drain_output(
      &host->outbound, host->nonce, &host->launch, host->target_stdout,
      MAIA_MESSAGE_STDOUT_DATA, STDOUT_FILENO, false);
  if (result == MAIA_DRAIN_COMPLETE) {
    result = maia_drain_output(&host->outbound, host->nonce, &host->launch,
                               host->target_stderr, MAIA_MESSAGE_STDERR_DATA,
                               STDOUT_FILENO, false);
  }
  if (result == MAIA_DRAIN_SATURATED) {
    (void)maia_queue_failure(host, 5U, 6U, "output_saturated");
  } else if (result == MAIA_DRAIN_INCOMPLETE) {
    (void)maia_queue_failure(host, 5U, 7U, "output_incomplete");
  }
}

static void maia_observe_target_exit(maia_host *host) {
  if (host->target <= 0 || host->target_reaped) {
    return;
  }
  int status = 0;
  const pid_t result = waitpid(host->target, &status, WNOHANG);
  if (result != host->target) {
    return;
  }
  host->target_reaped = true;
  host->target_status = status;
  if (host->phase == MAIA_PHASE_PREPARED) {
    /* The target died before START: report it as a launch failure. */
    if (!host->terminal_sent) {
      (void)maia_queue_failure(host, 2U, 1U, "target_exited_before_start");
    }
  } else if (!host->terminal_sent) {
    if (maia_target_exec_failed(host)) {
      (void)maia_queue_failure(host, 2U, 1U, "target_exec_failed");
    } else {
      maia_queue_output_before_exit(host);
      if (!host->terminal_sent) {
        (void)maia_queue_exit(host);
      }
    }
  }
  maia_close_descriptor(&host->target_exec_status);
  if (host->phase != MAIA_PHASE_TERMINATING) {
    maia_terminate(host);
  }
}

static void maia_lose_containment(maia_host *host) {
  host->containment_lost = true;
  if (!host->terminal_sent) {
    (void)maia_queue_failure(host, 1U, 1U, "containment_lost");
  }
  maia_terminate(host);
}



/* The limits the helper enforces itself: CPU time and the process count. */
static void maia_enforce_tree_limits(maia_host *host, uint64_t now) {
  uint64_t usage = 0U;
  if (host->tree_cgroup < 0 || now < host->next_cpu_check_milliseconds) {
    return;
  }
  host->next_cpu_check_milliseconds = now + MAIA_CPU_CHECK_MILLISECONDS;
  uint64_t processes = 0U;
  const uint64_t limit = host->launch.maximum_process_count;
  if (maia_count_tree_processes(host, limit + 1U, &processes) != 0 ||
      maia_read_keyed_u64_fd(host->tree_cpu_stat, "usage_usec", &usage) !=
          0) {
    maia_lose_containment(host);
    return;
  }
  if (processes > limit ||
      usage / 1000ULL >= host->launch.maximum_cpu_milliseconds) {
    maia_terminate(host);
  }
}

static void maia_evaluate_cleanup(maia_host *host, uint64_t now) {
  if (host->phase != MAIA_PHASE_TERMINATING || host->cleanup_sent) {
    return;
  }
  bool populated = true;
  const bool observed = maia_tree_populated(host, &populated) == 0;
  if (!observed && !host->tree_removed) {
    host->containment_lost = true;
  }
  if (observed && !populated && host->target > 0 && !host->target_reaped) {
    maia_observe_target_exit(host);
  }
  const bool settled = observed && !populated &&
                       (host->target <= 0 || host->target_reaped) &&
                       host->target_stdout < 0 && host->target_stderr < 0 &&
                       host->terminal_sent;
  if (settled) {
    const bool removed = maia_remove_tree(host) == 0;
    /* A cgroup can stay busy briefly after its last process exits. */
    if (!removed && errno == EBUSY &&
        now < host->cleanup_deadline_milliseconds) {
      return;
    }
    (void)maia_queue_cleanup(host, removed && !host->containment_lost);
    return;
  }
  if (now >= host->cleanup_deadline_milliseconds) {
    maia_kill_tree(host);
    host->containment_lost = true;
    maia_close_descriptor(&host->target_stdout);
    maia_close_descriptor(&host->target_stderr);
    if (!host->terminal_sent) {
      (void)maia_queue_failure(host, 1U, 1U, "cleanup_deadline_exceeded");
    }
    (void)maia_queue_cleanup(host, false);
  }
}

static int maia_protocol_failure(maia_host *host) {
  if (host->phase != MAIA_PHASE_FINISHING) {
    if (host->target > 0 || host->tree_cgroup >= 0) {
      maia_terminate(host);
    } else {
      host->phase = MAIA_PHASE_TERMINATING;
      host->cleanup_deadline_milliseconds =
          maia_monotonic_milliseconds() + MAIA_CLEANUP_MILLISECONDS;
    }
  }
  if (host->nonce_set && !host->terminal_sent) {
    return host->prepare_diagnostic == NULL
               ? maia_queue_failure(host, 4U, 5U, "protocol_invalid")
               : maia_queue_failure(host, 3U, 3U, host->prepare_diagnostic);
  }
  return -1;
}

static int maia_read_control(maia_host *host, bool *control_eof) {
  bool eof = false;
  if (maia_parser_read(&host->parser, STDIN_FILENO, &eof) < 0) {
    return -1;
  }
  if (eof) {
    *control_eof = true;
    if (!host->nonce_set) {
      host->phase = MAIA_PHASE_FINISHING;
    } else {
      maia_terminate(host);
    }
    return 0;
  }
  maia_frame frame;
  for (;;) {
    const int parsed = maia_parser_next(&host->parser, &frame);
    if (parsed < 0 || (parsed > 0 && maia_handle_frame(host, &frame) != 0)) {
      return maia_protocol_failure(host);
    }
    if (parsed == 0) {
      return 0;
    }
    maia_parser_consume(&host->parser, &frame);
  }
}

static void maia_poll_descriptors(maia_host *host, bool control_eof,
                                  bool output_eof, struct pollfd *descriptors,
                                  nfds_t *count) {
  *count = 0U;
  if (!control_eof && host->phase != MAIA_PHASE_FINISHING &&
      (host->phase != MAIA_PHASE_RUNNING ||
       host->pending_input_length <
           host->launch.maximum_pending_input_bytes)) {
    descriptors[(*count)++] =
        (struct pollfd){.fd = STDIN_FILENO, .events = POLLIN};
  }
  if (!output_eof && !maia_queue_empty(&host->outbound)) {
    descriptors[(*count)++] =
        (struct pollfd){.fd = STDOUT_FILENO, .events = POLLOUT};
  }
  if (host->target_stdout >= 0) {
    descriptors[(*count)++] =
        (struct pollfd){.fd = host->target_stdout, .events = POLLIN};
  }
  if (host->target_stderr >= 0) {
    descriptors[(*count)++] =
        (struct pollfd){.fd = host->target_stderr, .events = POLLIN};
  }
  if (host->target_stdin >= 0 && host->pending_input_length > 0U) {
    descriptors[(*count)++] =
        (struct pollfd){.fd = host->target_stdin, .events = POLLOUT};
  }
}

static int maia_handle_ready(maia_host *host, const struct pollfd *descriptor,
                             bool *control_eof, bool *output_eof) {
  if (descriptor->fd == STDIN_FILENO) {
    return maia_read_control(host, control_eof);
  }
  if (descriptor->fd == STDOUT_FILENO) {
    if (!*output_eof && maia_queue_flush(&host->outbound, STDOUT_FILENO) < 0) {
      *output_eof = true;
      *control_eof = true;
      maia_terminate(host);
    }
    return 0;
  }
  if (descriptor->fd == host->target_stdout) {
    return maia_read_target_output(host, &host->target_stdout,
                                   MAIA_MESSAGE_STDOUT_DATA);
  }
  if (descriptor->fd == host->target_stderr) {
    return maia_read_target_output(host, &host->target_stderr,
                                   MAIA_MESSAGE_STDERR_DATA);
  }
  if (descriptor->fd == host->target_stdin) {
    return maia_write_target_input(host);
  }
  return 0;
}

static void maia_running_checks(maia_host *host, uint64_t now) {
  if (host->phase != MAIA_PHASE_RUNNING) {
    return;
  }
  maia_enforce_tree_limits(host, now);
  if (host->phase == MAIA_PHASE_RUNNING &&
      now >= host->next_containment_check_milliseconds) {
    host->next_containment_check_milliseconds =
        now + MAIA_CONTAINMENT_CHECK_MILLISECONDS;
    if (!maia_containment_holds(host)) {
      maia_lose_containment(host);
    }
  }
  if (host->phase == MAIA_PHASE_RUNNING &&
      now >= host->next_sample_milliseconds) {
    if (maia_queue_snapshot(host, now) != 0) {
      if (!host->terminal_sent) {
        (void)maia_queue_failure(host, 5U, 6U, "snapshot_saturated");
      }
      maia_terminate(host);
    }
    host->next_sample_milliseconds =
        maia_next_sample_deadline(host->next_sample_milliseconds, now);
  }
  if (host->phase == MAIA_PHASE_RUNNING &&
      now - host->target_started_milliseconds >=
          host->launch.maximum_wall_milliseconds) {
    maia_terminate(host);
  }
}

static int maia_event_loop(maia_host *host) {
  bool control_eof = false;
  bool output_eof = false;
  for (;;) {
    struct pollfd descriptors[5];
    nfds_t count = 0U;
    maia_poll_descriptors(host, control_eof, output_eof, descriptors, &count);
    const int result = poll(descriptors, count, MAIA_POLL_MILLISECONDS);
    if (result < 0 && errno != EINTR) {
      return -1;
    }
    for (nfds_t index = 0U; index < count; index += 1U) {
      if (descriptors[index].revents != 0 &&
          maia_handle_ready(host, &descriptors[index], &control_eof,
                            &output_eof) != 0) {
        return -1;
      }
    }
    if (host->phase != MAIA_PHASE_PREPARED) {
      maia_observe_target_exit(host);
    }
    const uint64_t now = maia_monotonic_milliseconds();
    maia_running_checks(host, now);
    maia_evaluate_cleanup(host, now);
    if (host->phase == MAIA_PHASE_FINISHING &&
        (output_eof || maia_queue_empty(&host->outbound))) {
      return host->containment_lost ? 2 : 0;
    }
  }
}

static void maia_host_destroy(maia_host *host) {
  if (host->tree_cgroup >= 0 && !host->tree_removed) {
    maia_kill_tree(host);
  }
  if (host->target > 0 && !host->target_reaped) {
    (void)waitpid(host->target, NULL, WNOHANG);
  }
  maia_close_target_pipes(host);
  maia_close_descriptor(&host->target_exec_status);
  maia_close_tree_descriptors(host);
  maia_close_descriptor(&host->landlock_ruleset);
  /* Closing the pipe lets the reaper remove a tree the helper left behind. */
  maia_close_descriptor(&host->reaper_pipe);
  maia_close_descriptor(&host->parent_cgroup);
  free(host->pending_input);
  maia_launch_destroy(&host->launch);
  maia_queue_destroy(&host->outbound);
}

static int maia_prepare_helper(maia_host *host) {
  memset(host, 0, sizeof(*host));
  host->phase = MAIA_PHASE_AWAIT_LAUNCH;
  host->target = -1;
  host->parent_cgroup = -1;
  host->tree_cgroup = -1;
  host->tree_cpu_stat = -1;
  host->tree_events = -1;
  host->tree_kill = -1;
  host->tree_memory_max = -1;
  host->tree_pids_max = -1;
  host->tree_procs = -1;
  host->target_exec_status = -1;
  host->landlock_ruleset = -1;
  host->reaper_pipe = -1;
  host->start_gate = -1;
  host->target_stdin = -1;
  host->target_stdout = -1;
  host->target_stderr = -1;
  host->helper_started_milliseconds = maia_monotonic_milliseconds();
  /*
   * A dumpable helper would let any process of this user read its memory and
   * open its control pipes through /proc.
   */
  if (prctl(PR_SET_DUMPABLE, 0L, 0L, 0L, 0L) != 0) {
    return 71;
  }
  if (signal(SIGPIPE, SIG_IGN) == SIG_ERR ||
      signal(SIGTERM, SIG_IGN) == SIG_ERR ||
      signal(SIGINT, SIG_IGN) == SIG_ERR ||
      signal(SIGHUP, SIG_IGN) == SIG_ERR ||
      signal(SIGTTOU, SIG_IGN) == SIG_ERR) {
    return 71;
  }
  if (maia_set_nonblocking(STDIN_FILENO) != 0 ||
      maia_set_nonblocking(STDOUT_FILENO) != 0) {
    return 73;
  }
  if (maia_validate_self_artifact() != 0) {
    return 74;
  }
  /* stderr is ignored by the Node; /dev/null keeps fds 0-2 occupied. */
  const int null_descriptor = open("/dev/null", O_RDWR | O_CLOEXEC);
  if (null_descriptor < 0 || dup2(null_descriptor, STDERR_FILENO) < 0) {
    return 73;
  }
  if (null_descriptor != STDERR_FILENO) {
    (void)close(null_descriptor);
  }
  (void)close(MAIA_HELPER_ARTIFACT_FD);
  (void)close(MAIA_INVOCATION_ATTACHMENT_HELPER_FD);
  if (close_range(6U, ~0U, 0) != 0) {
    return 73;
  }
  const int flags = fcntl(MAIA_TARGET_ARTIFACT_FD, F_GETFD);
  if (flags < 0 ||
      fcntl(MAIA_TARGET_ARTIFACT_FD, F_SETFD, flags | FD_CLOEXEC) != 0) {
    return 75;
  }
  return 0;
}

int main(void) {
#if !defined(__linux__) || !defined(MAIA_LINUX_TARGET)
  return 78;
#else
  maia_host *host = calloc(1U, sizeof(*host));
  if (host == NULL) {
    return 70;
  }
  const int preparation = maia_prepare_helper(host);
  if (preparation != 0) {
    free(host);
    return preparation;
  }
  const int result = maia_event_loop(host);
  maia_host_destroy(host);
  free(host);
  return result;
#endif
}
