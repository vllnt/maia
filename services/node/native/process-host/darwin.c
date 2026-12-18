#include "protocol.h"

#include <errno.h>
#include <fcntl.h>
#include <libproc.h>
#include <mach-o/dyld.h>
#include <poll.h>
#include <signal.h>
#include <spawn.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/proc_info.h>
#include <sys/proc.h>
#include <sys/ioctl.h>
#include <sys/resource.h>
#include <sys/spawn.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <termios.h>
#include <time.h>
#include <unistd.h>
#include <util.h>

#define MAIA_HELPER_ARTIFACT_FD 3
#define MAIA_TARGET_ARTIFACT_FD 4
#define MAIA_POLL_MILLISECONDS 100
#define MAIA_SAMPLE_MILLISECONDS 1000ULL
#define MAIA_TERM_GRACE_MILLISECONDS 1000ULL
#define MAIA_CLEANUP_MILLISECONDS 3000ULL
#define MAIA_SAMPLED_FD_CAPACITY 1025U

typedef enum {
  MAIA_PHASE_AWAIT_LAUNCH,
  MAIA_PHASE_PREPARED,
  MAIA_PHASE_STARTING,
  MAIA_PHASE_RUNNING,
  MAIA_PHASE_TERMINATING,
  MAIA_PHASE_FINISHING
} maia_phase;

typedef struct {
  pid_t pid;
  uint64_t start_seconds;
  uint64_t start_microseconds;
  bool active;
} maia_member;

typedef struct {
  uint64_t cpu_nanoseconds;
  uint64_t memory_bytes;
  uint64_t rss_bytes;
  uint64_t peak_rss_bytes;
  uint64_t process_count;
  uint64_t file_descriptor_count;
  uint64_t io_read_bytes;
  uint64_t io_write_bytes;
  bool complete;
} maia_metrics;

typedef struct {
  maia_frame_parser parser;
  maia_outbound_queue outbound;
  maia_launch launch;
  maia_phase phase;
  uint8_t nonce[MAIA_NONCE_BYTES];
  bool nonce_set;
  uint32_t control_messages;
  pid_t anchor_group;
  pid_t target;
  int terminal_master;
  int target_stdin;
  int target_stdout;
  int target_stderr;
  uint8_t *pending_input;
  size_t pending_input_offset;
  size_t pending_input_length;
  /* A stdin chunk waits in the parser for room in the pending input. */
  bool input_held;
  bool input_close_requested;
  /* The target closed its input; later input frames are discarded. */
  bool input_dropped;
  bool target_exit_observed;
  bool terminal_sent;
  bool cleanup_sent;
  bool containment_lost;
  bool terminal_close_pending;
  bool terminal_write_pending;
  int target_status;
  uint64_t helper_started_milliseconds;
  uint64_t target_started_milliseconds;
  uint64_t next_sample_milliseconds;
  uint64_t kill_deadline_milliseconds;
  uint64_t cleanup_deadline_milliseconds;
  uint64_t target_peak_rss_bytes;
  uint64_t host_peak_rss_bytes;
  maia_member members[MAIA_MAX_PROCESSES];
  size_t member_count;
  uint16_t selected_tier;
  uint32_t terminal_native_operation_sequence;
  uint32_t terminal_pending_native_operation_sequence;
  uint32_t terminal_input_sequence;
  uint16_t terminal_input_id_length;
  char terminal_input_id[128];
  uint32_t terminal_input_byte_length;
  uint8_t terminal_input_sha256[MAIA_NONCE_BYTES];
  bool kill_sent;
  /* The Node that started this host; another parent means the Node died. */
  pid_t parent;
  bool parent_lost;
  /*
   * Sticky: the member table filled up or a live member's children could
   * not be listed, so some descendant may be untracked.
   */
  bool members_untracked;
  /* The target exited: its output at that moment is still being queued. */
  bool exit_draining;
  /* The drain reads the terminal master, not the target's pipe, and waits for the Node until the deadline. */
  bool exit_terminal;
  uint64_t exit_deadline_milliseconds;
  /* The Terminal reports only a hangup while its output waits: poll it again when the queue has room. */
  bool terminal_hangup;
  size_t exit_stdout_remaining;
  size_t exit_stderr_remaining;
  maia_output_stall output_stall;
  const char *prepare_diagnostic;
  bool has_attachment;
  uint8_t attachment_credential[MAIA_INVOCATION_ATTACHMENT_BYTES];
} maia_host;

typedef struct {
  const uint8_t *bytes;
  size_t length;
  size_t offset;
} maia_terminal_reader;

static bool maia_known_descendant_tier(const maia_host *host) {
  return host->selected_tier == MAIA_TIER_COOPERATIVE_MULTI_PGID ||
         host->selected_tier == MAIA_TIER_COOPERATIVE_PI_RPC_CONVERSATION ||
         host->selected_tier == MAIA_TIER_LOCAL_USER_INTERACTIVE_TERMINAL;
}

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

/* Time the machine was awake: a laptop's sleep never counts as a stalled reader. */
static uint64_t maia_awake_milliseconds(void) {
  struct timespec value;
  if (clock_gettime(CLOCK_UPTIME_RAW, &value) != 0) {
    return maia_monotonic_milliseconds();
  }
  return (uint64_t)value.tv_sec * 1000ULL + (uint64_t)value.tv_nsec / 1000000ULL;
}

/* A Terminal's exit drain waits this long for the Node to read, as on Linux. */
#define MAIA_TERMINAL_DRAIN_MILLISECONDS 1000ULL

static uint64_t maia_next_sample_deadline(uint64_t previous, uint64_t now) {
  uint64_t next = previous + MAIA_SAMPLE_MILLISECONDS;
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

static int maia_set_cloexec(int descriptor) {
  const int flags = fcntl(descriptor, F_GETFD);
  return flags < 0 ? -1 : fcntl(descriptor, F_SETFD, flags | FD_CLOEXEC);
}


static int maia_make_pipe(int descriptors[2]) {
  if (pipe(descriptors) != 0 || maia_set_cloexec(descriptors[0]) != 0 ||
      maia_set_cloexec(descriptors[1]) != 0) {
    if (descriptors[0] >= 0) {
      (void)close(descriptors[0]);
    }
    if (descriptors[1] >= 0) {
      (void)close(descriptors[1]);
    }
    return -1;
  }
  return 0;
}

static void maia_secure_wipe(void *bytes, size_t length) {
  volatile uint8_t *pointer = bytes;
  for (size_t index = 0U; index < length; index += 1U) {
    pointer[index] = 0U;
  }
}

static void maia_wipe_attachment(maia_host *host) {
  maia_secure_wipe(host->attachment_credential,
                   sizeof(host->attachment_credential));
  host->has_attachment = false;
}

static int maia_read_exact(int descriptor, uint8_t *bytes, size_t length) {
  size_t offset = 0U;
  while (offset < length) {
    const ssize_t result = read(descriptor, bytes + offset, length - offset);
    if (result > 0) {
      offset += (size_t)result;
      continue;
    }
    if (result == 0 || (result < 0 && errno != EINTR)) {
      return -1;
    }
  }
  return 0;
}

static int maia_write_exact(int descriptor, const uint8_t *bytes,
                            size_t length) {
  size_t offset = 0U;
  while (offset < length) {
    const ssize_t result = write(descriptor, bytes + offset, length - offset);
    if (result > 0) {
      offset += (size_t)result;
      continue;
    }
    if (result == 0 || (result < 0 && errno != EINTR)) {
      return -1;
    }
  }
  return 0;
}

static int maia_consume_attachment_source(maia_host *host) {
  uint8_t credential[MAIA_INVOCATION_ATTACHMENT_BYTES];
  uint8_t extra = 0U;
  ssize_t extra_bytes = 0;
  if (fcntl(MAIA_INVOCATION_ATTACHMENT_HELPER_FD, F_GETFD) < 0) {
    return -1;
  }
  if (lseek(MAIA_INVOCATION_ATTACHMENT_HELPER_FD, 0, SEEK_SET) < 0 &&
      errno != ESPIPE) {
    (void)close(MAIA_INVOCATION_ATTACHMENT_HELPER_FD);
    return -1;
  }
  if (maia_read_exact(MAIA_INVOCATION_ATTACHMENT_HELPER_FD, credential,
                      sizeof(credential)) != 0) {
    maia_secure_wipe(credential, sizeof(credential));
    (void)close(MAIA_INVOCATION_ATTACHMENT_HELPER_FD);
    return -1;
  }
  do {
    extra_bytes =
        read(MAIA_INVOCATION_ATTACHMENT_HELPER_FD, &extra, sizeof(extra));
  } while (extra_bytes < 0 && errno == EINTR);
  (void)close(MAIA_INVOCATION_ATTACHMENT_HELPER_FD);
  if (extra_bytes != 0) {
    maia_secure_wipe(credential, sizeof(credential));
    return -1;
  }
  memcpy(host->attachment_credential, credential, sizeof(credential));
  maia_secure_wipe(credential, sizeof(credential));
  host->has_attachment = true;
  return 0;
}

static int maia_add_attachment_actions(maia_host *host,
                                       posix_spawn_file_actions_t *actions,
                                       int attachment_pipe[2]) {
  if (!host->has_attachment) {
    return 0;
  }
  if (maia_make_pipe(attachment_pipe) != 0) {
    return -1;
  }
  if (posix_spawn_file_actions_adddup2(actions, attachment_pipe[0],
                                       MAIA_INVOCATION_ATTACHMENT_TARGET_FD) !=
      0) {
    maia_close_descriptor(&attachment_pipe[0]);
    maia_close_descriptor(&attachment_pipe[1]);
    return -1;
  }
  return 0;
}

static int maia_deliver_attachment(maia_host *host, int attachment_pipe[2]) {
  if (!host->has_attachment) {
    return 0;
  }
  maia_close_descriptor(&attachment_pipe[0]);
  if (maia_write_exact(attachment_pipe[1], host->attachment_credential,
                       sizeof(host->attachment_credential)) != 0) {
    maia_wipe_attachment(host);
    maia_close_descriptor(&attachment_pipe[1]);
    return -1;
  }
  maia_wipe_attachment(host);
  maia_close_descriptor(&attachment_pipe[1]);
  return 0;
}

static bool maia_same_file(const struct stat *left, const struct stat *right) {
  return S_ISREG(left->st_mode) && S_ISREG(right->st_mode) &&
         left->st_dev == right->st_dev && left->st_ino == right->st_ino &&
         left->st_size == right->st_size && left->st_uid == right->st_uid;
}

static int maia_validate_target_artifact(const maia_launch *launch) {
  struct stat descriptor_metadata;
  struct stat path_metadata;
  if (fstat(MAIA_TARGET_ARTIFACT_FD, &descriptor_metadata) != 0 ||
      lstat(launch->executable, &path_metadata) != 0 ||
      !maia_same_file(&descriptor_metadata, &path_metadata) ||
      descriptor_metadata.st_nlink < 1 ||
      (descriptor_metadata.st_uid != 0 && descriptor_metadata.st_nlink != 1) ||
      (descriptor_metadata.st_uid != 0 &&
       descriptor_metadata.st_uid != getuid()) ||
      (descriptor_metadata.st_mode & 0022) != 0 ||
      (descriptor_metadata.st_mode & 0100) == 0) {
    return -1;
  }
  return 0;
}

static int maia_validate_self_artifact(void) {
  char path[MAIA_MAX_PATH_BYTES + 1U];
  struct stat descriptor_metadata;
  struct stat path_metadata;
  uint32_t length = (uint32_t)sizeof(path);
  if (_NSGetExecutablePath(path, &length) != 0 || length > sizeof(path) ||
      fstat(MAIA_HELPER_ARTIFACT_FD, &descriptor_metadata) != 0 ||
      lstat(path, &path_metadata) != 0 ||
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
  uint8_t payload[4U + 2U + MAIA_MAX_DIAGNOSTIC_BYTES];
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
  const uint16_t proof =
      !clean ? 1U : maia_known_descendant_tier(host) ? 5U : 2U;
  maia_write_u16(payload, proof);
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
  return maia_queue_control(host, MAIA_MESSAGE_EXIT, payload, sizeof(payload));
}

static int maia_process_info(pid_t pid, struct proc_bsdinfo *info) {
  const int bytes =
      proc_pidinfo(pid, PROC_PIDTBSDINFO, 0U, info, (int)sizeof(*info));
  return bytes == (int)sizeof(*info) ? 0 : -1;
}

static bool maia_same_member(const maia_member *member,
                             const struct proc_bsdinfo *info) {
  return member->pid == (pid_t)info->pbi_pid &&
         member->start_seconds == info->pbi_start_tvsec &&
         member->start_microseconds == info->pbi_start_tvusec;
}

static bool maia_member_can_execute(const struct proc_bsdinfo *info) {
  return info->pbi_status != SZOMB;
}

static int maia_track_member(maia_host *host, pid_t pid) {
  struct proc_bsdinfo info;
  if (pid <= 0 || pid == getpid() || maia_process_info(pid, &info) != 0 ||
      !maia_member_can_execute(&info)) {
    return 0;
  }
  for (size_t index = 0U; index < host->member_count; index += 1U) {
    if (maia_same_member(&host->members[index], &info)) {
      host->members[index].active = true;
      return 0;
    }
  }
  if (host->member_count >= MAIA_MAX_PROCESSES) {
    host->containment_lost = true;
    host->members_untracked = true;
    return -1;
  }
  host->members[host->member_count] = (maia_member){
      .pid = pid,
      .start_seconds = info.pbi_start_tvsec,
      .start_microseconds = info.pbi_start_tvusec,
      .active = true,
  };
  host->member_count += 1U;
  return 0;
}

static bool maia_tracks_pid(const maia_host *host, pid_t pid) {
  for (size_t index = 0U; index < host->member_count; index += 1U) {
    if (host->members[index].pid == pid) {
      return true;
    }
  }
  return false;
}

static int maia_group_members(pid_t group, pid_t *pids, size_t capacity) {
  errno = 0;
  const int count =
      proc_listpgrppids(group, pids, (int)(capacity * sizeof(*pids)));
  return (count == 0 && errno != 0) || count >= (int)capacity ? -1 : count;
}

static size_t maia_observe_members(maia_host *host) {
  pid_t pids[MAIA_MAX_PROCESSES];
  const int count =
      maia_group_members(host->anchor_group, pids, MAIA_MAX_PROCESSES);
  size_t group_members = 0U;
  size_t active_members = 0U;
  if (count < 0) {
    host->containment_lost = true;
    return 0U;
  }
  for (int index = 0; index < count; index += 1) {
    if (pids[index] > 0 && pids[index] != getpid()) {
      group_members += 1U;
      (void)maia_track_member(host, pids[index]);
    }
  }
  for (size_t index = 0U; index < host->member_count; index += 1U) {
    maia_member *member = &host->members[index];
    struct proc_bsdinfo info;
    if (maia_process_info(member->pid, &info) != 0 ||
        !maia_same_member(member, &info) || !maia_member_can_execute(&info)) {
      member->active = false;
      continue;
    }
    member->active = true;
    active_members += 1U;
    if (host->selected_tier == MAIA_TIER_VOUCHED_RUNTIME &&
        (pid_t)info.pbi_pgid != host->anchor_group) {
      host->containment_lost = true;
    }
    pid_t children[MAIA_MAX_PROCESSES];
    errno = 0;
    const int child_count =
        proc_listchildpids(member->pid, children, (int)sizeof(children));
    if ((child_count == 0 && errno != 0) ||
        child_count >= (int)MAIA_MAX_PROCESSES) {
      struct proc_bsdinfo current;
      if (maia_process_info(member->pid, &current) == 0 &&
          maia_same_member(member, &current) &&
          maia_member_can_execute(&current)) {
        host->containment_lost = true;
        host->members_untracked = true;
      } else {
        member->active = false;
        active_members -= 1U;
      }
    } else {
      for (int child = 0; child < child_count; child += 1) {
        (void)maia_track_member(host, children[child]);
      }
    }
  }
  return maia_known_descendant_tier(host) ? active_members : group_members;
}

static bool maia_member_active(const maia_member *member) {
  struct proc_bsdinfo info;
  return maia_process_info(member->pid, &info) == 0 &&
         maia_same_member(member, &info) && maia_member_can_execute(&info);
}

static int maia_signal_member(const maia_member *member, int signal_number,
                              bool require_anchor_group, pid_t anchor_group) {
  struct proc_bsdinfo info;
  if (!member->active || maia_process_info(member->pid, &info) != 0 ||
      !maia_same_member(member, &info) || !maia_member_can_execute(&info) ||
      (require_anchor_group && (pid_t)info.pbi_pgid != anchor_group)) {
    return -1;
  }
  return kill(member->pid, signal_number);
}

static int maia_signal_target(maia_host *host, int signal_number) {
  for (size_t index = 0U; index < host->member_count; index += 1U) {
    const maia_member *member = &host->members[index];
    if (member->pid == host->target) {
      return maia_signal_member(member, signal_number, false,
                                host->anchor_group);
    }
  }
  return -1;
}

static void maia_signal_known_members(maia_host *host, int signal_number,
                                      bool require_anchor_group) {
  for (size_t offset = host->member_count; offset > 0U; offset -= 1U) {
    const maia_member *member = &host->members[offset - 1U];
    (void)maia_signal_member(member, signal_number, require_anchor_group,
                             host->anchor_group);
  }
}

static void maia_signal_running_members(maia_host *host, int signal_number) {
  (void)maia_observe_members(host);
  maia_signal_known_members(
      host, signal_number, !maia_known_descendant_tier(host));
}

static int maia_metric_for_pid(pid_t pid, maia_metrics *metrics) {
  struct rusage_info_v4 usage;
  struct proc_fdinfo descriptors[MAIA_SAMPLED_FD_CAPACITY];
  memset(&usage, 0, sizeof(usage));
  const int fd_bytes = proc_pidinfo(pid, PROC_PIDLISTFDS, 0U, descriptors,
                                    (int)sizeof(descriptors));
  if (proc_pid_rusage(pid, RUSAGE_INFO_V4, (rusage_info_t *)&usage) != 0 ||
      fd_bytes < 0 || fd_bytes >= (int)sizeof(descriptors) ||
      fd_bytes % (int)PROC_PIDLISTFD_SIZE != 0) {
    return -1;
  }
  metrics->cpu_nanoseconds += usage.ri_user_time + usage.ri_system_time;
  metrics->memory_bytes += usage.ri_phys_footprint;
  metrics->rss_bytes += usage.ri_resident_size;
  metrics->file_descriptor_count +=
      (uint64_t)fd_bytes / (uint64_t)PROC_PIDLISTFD_SIZE;
  metrics->io_read_bytes += usage.ri_diskio_bytesread;
  metrics->io_write_bytes += usage.ri_diskio_byteswritten;
  metrics->process_count += 1U;
  return 0;
}

static maia_metrics maia_target_metrics(maia_host *host) {
  maia_metrics metrics = {.complete = true};
  if (maia_known_descendant_tier(host)) {
    for (size_t index = 0U; index < host->member_count; index += 1U) {
      const maia_member *member = &host->members[index];
      if (member->active && maia_member_active(member) &&
          maia_metric_for_pid(member->pid, &metrics) != 0) {
        metrics.complete = false;
      }
    }
    host->target_peak_rss_bytes =
        metrics.rss_bytes > host->target_peak_rss_bytes
            ? metrics.rss_bytes
            : host->target_peak_rss_bytes;
    metrics.peak_rss_bytes = host->target_peak_rss_bytes;
    return metrics;
  }
  pid_t pids[MAIA_MAX_PROCESSES];
  const int count =
      maia_group_members(host->anchor_group, pids, MAIA_MAX_PROCESSES);
  if (count < 0) {
    metrics.complete = false;
    return metrics;
  }
  for (int index = 0; index < count; index += 1) {
    if (pids[index] != getpid() &&
        maia_metric_for_pid(pids[index], &metrics) != 0) {
      metrics.complete = false;
    }
  }
  host->target_peak_rss_bytes = metrics.rss_bytes > host->target_peak_rss_bytes
                                    ? metrics.rss_bytes
                                    : host->target_peak_rss_bytes;
  metrics.peak_rss_bytes = host->target_peak_rss_bytes;
  return metrics;
}

static maia_metrics maia_host_metrics(maia_host *host) {
  maia_metrics metrics = {.complete = true};
  if (maia_metric_for_pid(getpid(), &metrics) != 0) {
    metrics.complete = false;
  }
  host->host_peak_rss_bytes = metrics.rss_bytes > host->host_peak_rss_bytes
                                  ? metrics.rss_bytes
                                  : host->host_peak_rss_bytes;
  metrics.peak_rss_bytes = host->host_peak_rss_bytes;
  return metrics;
}

static void maia_write_metrics(uint8_t *payload, const maia_metrics *metrics,
                               uint64_t wall_milliseconds) {
  const uint64_t available = metrics->complete ? 0x1FFULL : 0x110ULL;
  maia_write_u64(payload, available);
  const uint64_t values[9] = {
      metrics->cpu_nanoseconds / 1000000ULL,
      metrics->memory_bytes,
      metrics->rss_bytes,
      metrics->peak_rss_bytes,
      metrics->process_count,
      metrics->file_descriptor_count,
      metrics->io_read_bytes,
      metrics->io_write_bytes,
      wall_milliseconds,
  };
  for (size_t index = 0U; index < 9U; index += 1U) {
    const bool field_available = (available & (1ULL << index)) != 0U;
    maia_write_u64(payload + 8U + index * 8U,
                   field_available ? values[index] : 4U);
  }
}

static int maia_queue_snapshot(maia_host *host, uint64_t now) {
  uint8_t payload[168];
  const maia_metrics target = maia_target_metrics(host);
  const maia_metrics helper = maia_host_metrics(host);
  maia_write_u64(payload, MAIA_DARWIN_CAPABILITY_BITMAP);
  maia_write_metrics(payload + 8U, &target,
                     now - host->target_started_milliseconds);
  maia_write_metrics(payload + 88U, &helper,
                     now - host->helper_started_milliseconds);
  /* A snapshot the Node has not started to read is stale: replace it. */
  (void)maia_queue_cancel_unwritten_type(&host->outbound,
                                         MAIA_MESSAGE_SNAPSHOT);
  return maia_queue_control(host, MAIA_MESSAGE_SNAPSHOT, payload,
                            sizeof(payload));
}

static void maia_close_target_pipes(maia_host *host) {
  maia_close_descriptor(&host->terminal_master);
  maia_close_descriptor(&host->target_stdin);
  maia_close_descriptor(&host->target_stdout);
  maia_close_descriptor(&host->target_stderr);
}

static int maia_terminal_window(const maia_launch *launch,
                                struct winsize *window) {
  if (!launch->interactive_terminal) {
    return -1;
  }
  memset(window, 0, sizeof(*window));
  window->ws_col = launch->terminal_columns;
  window->ws_row = launch->terminal_rows;
  return 0;
}

static int maia_spawn_terminal_target(maia_host *host) {
  int cwd = -1;
  int master = -1;
  int slave = -1;
  posix_spawn_file_actions_t actions;
  posix_spawnattr_t attributes;
  bool actions_initialized = false;
  bool attributes_initialized = false;
  sigset_t default_signals;
  sigset_t signal_mask;
  struct winsize window;
  cwd = open(host->launch.working_directory,
             O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  if (maia_validate_target_artifact(&host->launch) != 0 ||
      cwd < 0 ||
      maia_terminal_window(&host->launch, &window) != 0 ||
      openpty(&master, &slave, NULL, NULL, &window) != 0 ||
      maia_set_cloexec(master) != 0 || maia_set_cloexec(slave) != 0 ||
      ioctl(slave, TIOCSCTTY, 0) != 0 || tcgetsid(slave) != getpid() ||
      posix_spawn_file_actions_init(&actions) != 0) {
    host->prepare_diagnostic = "terminal_pty_failed";
    goto failed;
  }
  actions_initialized = true;
  if (posix_spawn_file_actions_adddup2(&actions, slave, STDIN_FILENO) != 0 ||
      posix_spawn_file_actions_adddup2(&actions, slave,
                                       STDOUT_FILENO) != 0 ||
      posix_spawn_file_actions_adddup2(&actions, slave,
                                       STDERR_FILENO) != 0 ||
      posix_spawn_file_actions_addinherit_np(&actions, cwd) != 0 ||
      posix_spawn_file_actions_addfchdir_np(&actions, cwd) != 0 ||
      posix_spawn_file_actions_addclose(&actions, cwd) != 0 ||
      posix_spawnattr_init(&attributes) != 0) {
    host->prepare_diagnostic = "terminal_spawn_actions_failed";
    goto failed;
  }
  attributes_initialized = true;
  sigemptyset(&default_signals);
  sigaddset(&default_signals, SIGHUP);
  sigaddset(&default_signals, SIGINT);
  sigaddset(&default_signals, SIGPIPE);
  sigaddset(&default_signals, SIGTERM);
  sigaddset(&default_signals, SIGTTOU);
  sigemptyset(&signal_mask);
  const short flags = POSIX_SPAWN_START_SUSPENDED |
                      POSIX_SPAWN_CLOEXEC_DEFAULT | POSIX_SPAWN_SETPGROUP |
                      POSIX_SPAWN_SETSIGDEF | POSIX_SPAWN_SETSIGMASK;
  if (posix_spawnattr_setflags(&attributes, flags) != 0 ||
      posix_spawnattr_setsigdefault(&attributes, &default_signals) != 0 ||
      posix_spawnattr_setsigmask(&attributes, &signal_mask) != 0 ||
      posix_spawnattr_setpgroup(&attributes, 0) != 0) {
    host->prepare_diagnostic = "terminal_spawn_attributes_failed";
    goto failed;
  }
  const int result =
      posix_spawn(&host->target, host->launch.executable, &actions, &attributes,
                  host->launch.arguments, host->launch.environment);
  if (result != 0) {
    errno = result;
    host->target = -1;
    host->prepare_diagnostic = "terminal_posix_spawn_failed";
    goto failed;
  }
  host->terminal_master = master;
  master = -1;
  if (tcsetpgrp(host->terminal_master, host->target) != 0 ||
      getsid(host->target) != getpid() ||
      getpgid(host->target) != host->target ||
      tcgetpgrp(host->terminal_master) != host->target) {
    host->prepare_diagnostic = "terminal_session_invalid";
    goto spawned_failed;
  }
  if (maia_track_member(host, host->target) != 0 ||
      !maia_tracks_pid(host, host->target) ||
      maia_set_nonblocking(host->terminal_master) != 0) {
    host->prepare_diagnostic = "terminal_pty_setup_failed";
    goto spawned_failed;
  }
  int status = 0;
  if (waitpid(host->target, &status, WUNTRACED) != host->target ||
      !WIFSTOPPED(status)) {
    host->prepare_diagnostic = "target_not_stopped";
    goto spawned_failed;
  }
  (void)posix_spawnattr_destroy(&attributes);
  (void)posix_spawn_file_actions_destroy(&actions);
  maia_close_descriptor(&cwd);
  maia_close_descriptor(&slave);
  return 0;

spawned_failed:
  (void)kill(host->target, SIGKILL);
  (void)waitpid(host->target, NULL, 0);
  host->target = -1;
  maia_close_target_pipes(host);
failed:
  if (attributes_initialized) {
    (void)posix_spawnattr_destroy(&attributes);
  }
  if (actions_initialized) {
    (void)posix_spawn_file_actions_destroy(&actions);
  }
  maia_close_descriptor(&cwd);
  maia_close_descriptor(&master);
  maia_close_descriptor(&slave);
  return -1;
}

/*
 * The libSystem entry point sandbox-exec(1) uses; the SDK header declares
 * only the deprecated sandbox_init. Flags 0 takes profile text; parameters
 * alternate key and value and end with NULL.
 */
extern int sandbox_init_with_parameters(const char *profile, uint64_t flags,
                                        const char *const parameters[],
                                        char **errorbuf);
extern void sandbox_free_error(char *errorbuf);

#define MAIA_SEATBELT_PROFILE_VARIABLE "MAIA_PROCESS_HOST_SEATBELT_PROFILE"
#define MAIA_SEATBELT_PARAMETERS_VARIABLE                                      \
  "MAIA_PROCESS_HOST_SEATBELT_PARAMETERS"
#define MAIA_MAX_SEATBELT_PARAMETERS 64U

/* Splits `KEY=/path` lines into the NULL-ended key/value list, in place. */
static bool maia_seatbelt_parameters(char *lines, const char **parameters) {
  size_t count = 0U;
  for (char *line = lines; line != NULL;) {
    char *end = strchr(line, '\n');
    if (end != NULL) {
      *end = '\0';
    }
    char *separator = strchr(line, '=');
    if (count == MAIA_MAX_SEATBELT_PARAMETERS || separator == NULL ||
        separator == line || separator[1] != '/') {
      return false;
    }
    *separator = '\0';
    parameters[count * 2U] = line;
    parameters[count * 2U + 1U] = separator + 1;
    count += 1U;
    line = end == NULL ? NULL : end + 1;
  }
  parameters[count * 2U] = NULL;
  return true;
}

/*
 * An ACP tree's Seatbelt profile (ACP-2). The helper applies it to itself
 * just before it spawns the tree, which inherits it; the helper only reads
 * and signals from then on. Without a profile nothing applies. Malformed
 * parameters or a profile the kernel refuses fail the launch.
 */
static int maia_apply_seatbelt(void) {
  const char *profile = getenv(MAIA_SEATBELT_PROFILE_VARIABLE);
  const char *value = getenv(MAIA_SEATBELT_PARAMETERS_VARIABLE);
  if (profile == NULL && value == NULL) {
    return 0;
  }
  if (profile == NULL || value == NULL || profile[0] == '\0') {
    return -1;
  }
  char *lines = strdup(value);
  if (lines == NULL) {
    return -1;
  }
  const char *parameters[MAIA_MAX_SEATBELT_PARAMETERS * 2U + 1U];
  int result = -1;
  if (maia_seatbelt_parameters(lines, parameters)) {
    char *error = NULL;
    result = sandbox_init_with_parameters(profile, 0U, parameters, &error);
    if (error != NULL) {
      sandbox_free_error(error);
    }
  }
  free(lines);
  return result == 0 ? 0 : -1;
}

static int maia_spawn_target(maia_host *host) {
  if (maia_apply_seatbelt() != 0) {
    host->prepare_diagnostic = "seatbelt_failed";
    return -1;
  }
  if (host->launch.interactive_terminal) {
    return maia_spawn_terminal_target(host);
  }
  int input_pipe[2] = {-1, -1};
  int output_pipe[2] = {-1, -1};
  int error_pipe[2] = {-1, -1};
  int attachment_pipe[2] = {-1, -1};
  int null_input = -1;
  int cwd = -1;
  posix_spawn_file_actions_t actions;
  posix_spawnattr_t attributes;
  bool actions_initialized = false;
  bool attributes_initialized = false;
  if (maia_validate_target_artifact(&host->launch) != 0) {
    host->prepare_diagnostic = "target_identity_invalid";
    goto failed;
  }
  if (maia_make_pipe(output_pipe) != 0 || maia_make_pipe(error_pipe) != 0) {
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
  cwd = open(host->launch.working_directory,
             O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  if (cwd < 0 || posix_spawn_file_actions_init(&actions) != 0) {
    host->prepare_diagnostic = "working_directory_invalid";
    goto failed;
  }
  actions_initialized = true;
  const int target_input =
      host->launch.pipe_standard_input ? input_pipe[0] : null_input;
  if (posix_spawn_file_actions_adddup2(&actions, target_input, STDIN_FILENO) !=
          0 ||
      posix_spawn_file_actions_adddup2(&actions, output_pipe[1],
                                       STDOUT_FILENO) != 0 ||
      posix_spawn_file_actions_adddup2(&actions, error_pipe[1],
                                       STDERR_FILENO) != 0 ||
      maia_add_attachment_actions(host, &actions, attachment_pipe) != 0 ||
      posix_spawn_file_actions_addfchdir_np(&actions, cwd) != 0 ||
      posix_spawnattr_init(&attributes) != 0) {
    host->prepare_diagnostic = "spawn_actions_failed";
    goto failed;
  }
  attributes_initialized = true;
  sigset_t default_signals;
  sigemptyset(&default_signals);
  sigaddset(&default_signals, SIGHUP);
  sigaddset(&default_signals, SIGINT);
  sigaddset(&default_signals, SIGTERM);
  const short flags = POSIX_SPAWN_START_SUSPENDED |
                      POSIX_SPAWN_CLOEXEC_DEFAULT | POSIX_SPAWN_SETPGROUP |
                      POSIX_SPAWN_SETSIGDEF;
  if (posix_spawnattr_setflags(&attributes, flags) != 0 ||
      posix_spawnattr_setsigdefault(&attributes, &default_signals) != 0 ||
      posix_spawnattr_setpgroup(&attributes, host->anchor_group) != 0) {
    host->prepare_diagnostic = "spawn_attributes_failed";
    goto failed;
  }
  const int result =
      posix_spawn(&host->target, host->launch.executable, &actions, &attributes,
                  host->launch.arguments, host->launch.environment);
  if (result != 0) {
    errno = result;
    host->prepare_diagnostic = "posix_spawn_failed";
    goto failed;
  }
  if (maia_deliver_attachment(host, attachment_pipe) != 0) {
    host->prepare_diagnostic = "attachment_deliver_failed";
    goto spawned_failed;
  }
  (void)close(output_pipe[1]);
  output_pipe[1] = -1;
  (void)close(error_pipe[1]);
  error_pipe[1] = -1;
  if (input_pipe[0] >= 0) {
    (void)close(input_pipe[0]);
    input_pipe[0] = -1;
  }
  host->target_stdin = input_pipe[1];
  input_pipe[1] = -1;
  host->target_stdout = output_pipe[0];
  output_pipe[0] = -1;
  host->target_stderr = error_pipe[0];
  error_pipe[0] = -1;
  if (maia_track_member(host, host->target) != 0 ||
      !maia_tracks_pid(host, host->target) ||
      maia_set_nonblocking(host->target_stdout) != 0 ||
      maia_set_nonblocking(host->target_stderr) != 0 ||
      (host->target_stdin >= 0 &&
       maia_set_nonblocking(host->target_stdin) != 0)) {
    host->prepare_diagnostic = "target_pipe_setup_failed";
    goto spawned_failed;
  }
  int status = 0;
  const pid_t waited = waitpid(host->target, &status, WUNTRACED);
  if (waited != host->target || !WIFSTOPPED(status)) {
    host->prepare_diagnostic = "target_not_stopped";
    goto spawned_failed;
  }
  if (attributes_initialized) {
    (void)posix_spawnattr_destroy(&attributes);
  }
  if (actions_initialized) {
    (void)posix_spawn_file_actions_destroy(&actions);
  }
  maia_close_descriptor(&cwd);
  maia_close_descriptor(&null_input);
  return 0;

spawned_failed:
  (void)maia_signal_target(host, SIGKILL);
  (void)waitpid(host->target, NULL, 0);
  host->target = -1;
  maia_close_target_pipes(host);
failed:
  if (attributes_initialized) {
    (void)posix_spawnattr_destroy(&attributes);
  }
  if (actions_initialized) {
    (void)posix_spawn_file_actions_destroy(&actions);
  }
  for (size_t index = 0U; index < 2U; index += 1U) {
    maia_close_descriptor(&input_pipe[index]);
    maia_close_descriptor(&output_pipe[index]);
    maia_close_descriptor(&error_pipe[index]);
    maia_close_descriptor(&attachment_pipe[index]);
  }
  maia_close_descriptor(&cwd);
  maia_close_descriptor(&null_input);
  return -1;
}

static int maia_prepare(maia_host *host, const maia_frame *frame) {
  if (frame->payload_length < 4U) {
    host->prepare_diagnostic = "launch_invalid";
    return -1;
  }
  host->selected_tier = maia_read_u16(frame->payload + 2U);
  if (host->selected_tier != MAIA_TIER_VOUCHED_RUNTIME &&
      host->selected_tier != MAIA_TIER_COOPERATIVE_MULTI_PGID &&
      host->selected_tier != MAIA_TIER_COOPERATIVE_PI_RPC_CONVERSATION &&
      host->selected_tier != MAIA_TIER_LOCAL_USER_INTERACTIVE_TERMINAL) {
    host->prepare_diagnostic = "launch_invalid";
    return -1;
  }
  if (maia_parse_launch(frame->payload, frame->payload_length,
                        MAIA_TARGET_DARWIN_ARM64, host->selected_tier,
                        &host->launch) != 0 ||
      (host->launch.invocation_attachment && host->launch.interactive_terminal)) {
    host->prepare_diagnostic = "launch_invalid";
    return -1;
  }
  if (host->launch.invocation_attachment) {
    if (maia_consume_attachment_source(host) != 0) {
      host->prepare_diagnostic = "attachment_source_invalid";
      return -1;
    }
  } else {
    (void)close(MAIA_INVOCATION_ATTACHMENT_HELPER_FD);
  }
  if (host->launch.interactive_terminal) {
    if ((getsid(0) != getpid() && setsid() != getpid()) ||
        getsid(0) != getpid() || getpgrp() != getpid()) {
      host->prepare_diagnostic = "host_session_failed";
      return -1;
    }
  } else if (setpgid(0, 0) != 0) {
    host->prepare_diagnostic = "host_group_failed";
    return -1;
  }
  host->anchor_group = getpgrp();
  host->pending_input = malloc(host->launch.maximum_pending_input_bytes);
  if (host->pending_input == NULL) {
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
  maia_write_u16(payload, MAIA_TARGET_DARWIN_ARM64);
  maia_write_u16(payload + 2U, host->selected_tier);
  maia_write_u64(payload + 4U, MAIA_DARWIN_CAPABILITY_BITMAP);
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
  const bool prepared = host->phase == MAIA_PHASE_PREPARED ||
                        host->phase == MAIA_PHASE_STARTING;
  if (prepared && host->target > 0) {
    (void)maia_signal_target(host, SIGKILL);
  } else if (host->target > 0) {
    maia_signal_running_members(host, SIGTERM);
  }
  const uint64_t now = maia_monotonic_milliseconds();
  host->phase = MAIA_PHASE_TERMINATING;
  host->kill_sent = prepared;
  host->kill_deadline_milliseconds = now + MAIA_TERM_GRACE_MILLISECONDS;
  host->cleanup_deadline_milliseconds = now + MAIA_CLEANUP_MILLISECONDS;
}

static int maia_queue_started(maia_host *host) {
  uint8_t payload[148];
  size_t length = 10U;
  maia_write_u64(payload, maia_monotonic_nanoseconds());
  maia_write_u16(payload + 8U, host->launch.interactive_terminal ? 1U : 0U);
  if (host->launch.interactive_terminal) {
    const size_t terminal_id_length = strlen(host->launch.terminal_id);
    maia_write_u16(payload + length, (uint16_t)terminal_id_length);
    length += 2U;
    memcpy(payload + length, host->launch.terminal_id, terminal_id_length);
    length += terminal_id_length;
    maia_write_u16(payload + length, host->launch.terminal_generation);
    length += 2U;
    maia_write_u32(payload + length,
                   host->launch.terminal_native_operation_sequence);
    length += 4U;
  }
  if (maia_queue_control(host, MAIA_MESSAGE_STARTED, payload,
                         (uint32_t)length) != 0) {
    return -1;
  }
  host->terminal_native_operation_sequence =
      host->launch.terminal_native_operation_sequence;
  host->phase = host->launch.interactive_terminal ? MAIA_PHASE_STARTING
                                                   : MAIA_PHASE_RUNNING;
  return 0;
}

static int maia_start(maia_host *host) {
  if (maia_validate_target_artifact(&host->launch) != 0) {
    host->prepare_diagnostic = "target_identity_changed";
    return -1;
  }
  if (host->launch.interactive_terminal) {
    return maia_queue_started(host);
  }
  if (maia_signal_target(host, SIGCONT) != 0) return -1;
  host->target_started_milliseconds = maia_monotonic_milliseconds();
  host->next_sample_milliseconds = host->target_started_milliseconds;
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

static int maia_terminal_reader_bytes(maia_terminal_reader *reader,
                                      size_t length,
                                      const uint8_t **value) {
  if (length > reader->length - reader->offset) {
    return -1;
  }
  *value = reader->bytes + reader->offset;
  reader->offset += length;
  return 0;
}

static int maia_terminal_reader_u16(maia_terminal_reader *reader,
                                    uint16_t *value) {
  const uint8_t *bytes = NULL;
  if (maia_terminal_reader_bytes(reader, 2U, &bytes) != 0) {
    return -1;
  }
  *value = maia_read_u16(bytes);
  return 0;
}

static int maia_terminal_reader_u32(maia_terminal_reader *reader,
                                    uint32_t *value) {
  const uint8_t *bytes = NULL;
  if (maia_terminal_reader_bytes(reader, 4U, &bytes) != 0) {
    return -1;
  }
  *value = maia_read_u32(bytes);
  return 0;
}

static int maia_terminal_identity(maia_host *host,
                                  maia_terminal_reader *reader,
                                  uint32_t *native_operation_sequence) {
  uint16_t terminal_id_length = 0U;
  uint16_t generation = 0U;
  const uint8_t *terminal_id = NULL;
  const size_t expected_length = strlen(host->launch.terminal_id);
  if (!host->launch.interactive_terminal || host->terminal_write_pending ||
      host->terminal_close_pending ||
      host->terminal_native_operation_sequence == 0U ||
      host->terminal_native_operation_sequence >= INT32_MAX ||
      maia_terminal_reader_u16(reader, &terminal_id_length) != 0 ||
      terminal_id_length == 0U || terminal_id_length > 128U ||
      maia_terminal_reader_bytes(reader, terminal_id_length, &terminal_id) !=
          0 ||
      maia_terminal_reader_u16(reader, &generation) != 0 ||
      maia_terminal_reader_u32(reader, native_operation_sequence) != 0 ||
      terminal_id_length != expected_length ||
      memcmp(terminal_id, host->launch.terminal_id, expected_length) != 0 ||
      generation != host->launch.terminal_generation ||
      *native_operation_sequence !=
          host->terminal_native_operation_sequence + 1U) {
    return -1;
  }
  return 0;
}

static size_t maia_terminal_acknowledgement_header(
    const maia_host *host, uint8_t *payload,
    uint32_t native_operation_sequence,
    uint16_t operation) {
  const size_t terminal_id_length = strlen(host->launch.terminal_id);
  size_t offset = 0U;
  maia_write_u16(payload + offset, (uint16_t)terminal_id_length);
  offset += 2U;
  memcpy(payload + offset, host->launch.terminal_id, terminal_id_length);
  offset += terminal_id_length;
  maia_write_u16(payload + offset, host->launch.terminal_generation);
  offset += 2U;
  maia_write_u32(payload + offset, native_operation_sequence);
  offset += 4U;
  maia_write_u16(payload + offset, operation);
  return offset + 2U;
}

static int maia_queue_terminal_resize_ack(maia_host *host,
                                          uint32_t native_operation_sequence,
                                          uint16_t columns, uint16_t rows) {
  uint8_t payload[148];
  size_t length = maia_terminal_acknowledgement_header(
      host, payload, native_operation_sequence, 2U);
  maia_write_u16(payload + length, columns);
  maia_write_u16(payload + length + 2U, rows);
  length += 4U;
  if (maia_queue_control(host, MAIA_MESSAGE_TERMINAL_ACKNOWLEDGED, payload,
                         (uint32_t)length) != 0) {
    return -1;
  }
  host->terminal_native_operation_sequence = native_operation_sequence;
  return 0;
}

static int maia_queue_terminal_signal_ack(maia_host *host,
                                          uint32_t native_operation_sequence,
                                          uint16_t signal) {
  uint8_t payload[146];
  size_t length = maia_terminal_acknowledgement_header(
      host, payload, native_operation_sequence, 3U);
  maia_write_u16(payload + length, signal);
  length += 2U;
  if (maia_queue_control(host, MAIA_MESSAGE_TERMINAL_ACKNOWLEDGED, payload,
                         (uint32_t)length) != 0) {
    return -1;
  }
  host->terminal_native_operation_sequence = native_operation_sequence;
  return 0;
}

static int maia_queue_terminal_write_ack(maia_host *host) {
  uint8_t payload[320];
  size_t length = maia_terminal_acknowledgement_header(
      host, payload, host->terminal_pending_native_operation_sequence, 1U);
  maia_write_u16(payload + length, host->terminal_input_id_length);
  length += 2U;
  memcpy(payload + length, host->terminal_input_id,
         host->terminal_input_id_length);
  length += host->terminal_input_id_length;
  maia_write_u32(payload + length, host->terminal_input_sequence);
  length += 4U;
  maia_write_u32(payload + length, host->terminal_input_byte_length);
  length += 4U;
  memcpy(payload + length, host->terminal_input_sha256, MAIA_NONCE_BYTES);
  length += MAIA_NONCE_BYTES;
  maia_write_u32(payload + length, host->terminal_input_byte_length);
  length += 4U;
  if (maia_queue_control(host, MAIA_MESSAGE_TERMINAL_ACKNOWLEDGED, payload,
                         (uint32_t)length) != 0) {
    return -1;
  }
  host->terminal_native_operation_sequence =
      host->terminal_pending_native_operation_sequence;
  host->terminal_write_pending = false;
  return 0;
}

static int maia_queue_terminal_close_ack(maia_host *host) {
  uint8_t payload[146];
  size_t length = maia_terminal_acknowledgement_header(
      host, payload, host->terminal_pending_native_operation_sequence, 4U);
  maia_write_u16(payload + length, 5U);
  length += 2U;
  if (maia_queue_control(host, MAIA_MESSAGE_TERMINAL_ACKNOWLEDGED, payload,
                         (uint32_t)length) != 0) {
    return -1;
  }
  host->terminal_native_operation_sequence =
      host->terminal_pending_native_operation_sequence;
  host->terminal_close_pending = false;
  return 0;
}

static int maia_terminal_resize(maia_host *host, const maia_frame *frame) {
  maia_terminal_reader reader = {frame->payload, frame->payload_length, 0U};
  uint32_t native_operation_sequence = 0U;
  uint16_t columns = 0U;
  uint16_t rows = 0U;
  struct winsize window;
  if (maia_terminal_identity(host, &reader, &native_operation_sequence) != 0 ||
      maia_terminal_reader_u16(&reader, &columns) != 0 ||
      maia_terminal_reader_u16(&reader, &rows) != 0 ||
      reader.offset != reader.length || columns < 2U || columns > 500U ||
      rows < 2U || rows > 300U || host->terminal_master < 0) {
    return -1;
  }
  memset(&window, 0, sizeof(window));
  window.ws_col = columns;
  window.ws_row = rows;
  if (ioctl(host->terminal_master, TIOCSWINSZ, &window) != 0) {
    return -1;
  }
  return maia_queue_terminal_resize_ack(host, native_operation_sequence, columns,
                                        rows);
}

static int maia_terminal_signal(maia_host *host, const maia_frame *frame) {
  maia_terminal_reader reader = {frame->payload, frame->payload_length, 0U};
  uint32_t native_operation_sequence = 0U;
  uint16_t signal_code = 0U;
  if (maia_terminal_identity(host, &reader, &native_operation_sequence) != 0 ||
      maia_terminal_reader_u16(&reader, &signal_code) != 0 ||
      reader.offset != reader.length || signal_code < 1U || signal_code > 3U ||
      host->terminal_master < 0) {
    return -1;
  }
  const int signal_number = signal_code == 1U   ? SIGHUP
                            : signal_code == 2U ? SIGINT
                                                : SIGTERM;
  if (ioctl(host->terminal_master, TIOCSIG, signal_number) != 0) {
    return -1;
  }
  return maia_queue_terminal_signal_ack(host, native_operation_sequence,
                                        signal_code);
}

static int maia_terminal_write(maia_host *host, const maia_frame *frame) {
  maia_terminal_reader reader = {frame->payload, frame->payload_length, 0U};
  uint32_t native_operation_sequence = 0U;
  uint16_t input_id_length = 0U;
  uint32_t input_sequence = 0U;
  uint32_t byte_length = 0U;
  const uint8_t *input_id = NULL;
  const uint8_t *sha256 = NULL;
  const uint8_t *bytes = NULL;
  uint8_t actual_sha256[MAIA_NONCE_BYTES];
  if (maia_terminal_identity(host, &reader, &native_operation_sequence) != 0 ||
      maia_terminal_reader_u16(&reader, &input_id_length) != 0 ||
      input_id_length == 0U || input_id_length > sizeof(host->terminal_input_id) ||
      maia_terminal_reader_bytes(&reader, input_id_length, &input_id) != 0 ||
      maia_terminal_reader_u32(&reader, &input_sequence) != 0 ||
      maia_terminal_reader_u32(&reader, &byte_length) != 0 ||
      maia_terminal_reader_bytes(&reader, MAIA_NONCE_BYTES, &sha256) != 0 ||
      byte_length == 0U ||
      byte_length > host->launch.maximum_data_chunk_bytes ||
      input_sequence == 0U || input_sequence > INT32_MAX ||
      input_sequence != host->terminal_input_sequence + 1U ||
      maia_terminal_reader_bytes(&reader, byte_length, &bytes) != 0 ||
      reader.offset != reader.length || host->pending_input_length != 0U ||
      host->terminal_master < 0 ||
      maia_sha256(bytes, byte_length, actual_sha256) != 0 ||
      memcmp(sha256, actual_sha256, MAIA_NONCE_BYTES) != 0) {
    return -1;
  }
  memcpy(host->pending_input, bytes, byte_length);
  host->pending_input_offset = 0U;
  host->pending_input_length = byte_length;
  host->terminal_write_pending = true;
  host->terminal_pending_native_operation_sequence = native_operation_sequence;
  host->terminal_input_sequence = input_sequence;
  host->terminal_input_id_length = input_id_length;
  memcpy(host->terminal_input_id, input_id, input_id_length);
  host->terminal_input_byte_length = byte_length;
  memcpy(host->terminal_input_sha256, sha256, MAIA_NONCE_BYTES);
  return 0;
}

static int maia_terminal_close(maia_host *host, const maia_frame *frame) {
  maia_terminal_reader reader = {frame->payload, frame->payload_length, 0U};
  uint32_t native_operation_sequence = 0U;
  if (maia_terminal_identity(host, &reader, &native_operation_sequence) != 0 ||
      reader.offset != reader.length) {
    return -1;
  }
  host->terminal_close_pending = true;
  host->terminal_pending_native_operation_sequence = native_operation_sequence;
  maia_terminate(host);
  return 0;
}

static int maia_handle_frame(maia_host *host, const maia_frame *frame) {
  host->control_messages +=
      frame->type == MAIA_MESSAGE_STDIN_DATA ||
              frame->type == MAIA_MESSAGE_TERMINAL_WRITE
          ? 0U
          : 1U;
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
  case MAIA_PHASE_STARTING:
    if (frame->type == MAIA_MESSAGE_TERMINATE && frame->payload_length == 2U) {
      maia_terminate(host);
      return 0;
    }
    return -1;
  case MAIA_PHASE_RUNNING:
    if (frame->type == MAIA_MESSAGE_STDIN_DATA &&
        !host->launch.interactive_terminal && !host->input_close_requested &&
        host->target_stdin >= 0) {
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
        !host->launch.interactive_terminal && frame->payload_length == 0U &&
        !host->input_close_requested) {
      host->input_close_requested = true;
      if (host->pending_input_length == 0U) {
        maia_close_descriptor(&host->target_stdin);
      }
      return 0;
    }
    if (frame->type == MAIA_MESSAGE_TERMINATE && frame->payload_length == 2U) {
      maia_terminate(host);
      return 0;
    }
    if (frame->type == MAIA_MESSAGE_TERMINAL_WRITE) {
      return maia_terminal_write(host, frame);
    }
    if (frame->type == MAIA_MESSAGE_TERMINAL_RESIZE) {
      return maia_terminal_resize(host, frame);
    }
    if (frame->type == MAIA_MESSAGE_TERMINAL_SIGNAL) {
      return maia_terminal_signal(host, frame);
    }
    if (frame->type == MAIA_MESSAGE_TERMINAL_CLOSE) {
      return maia_terminal_close(host, frame);
    }
    return -1;
  case MAIA_PHASE_TERMINATING:
    if (frame->type == MAIA_MESSAGE_TERMINATE && frame->payload_length == 2U) {
      return 0;
    }
    return -1;
  case MAIA_PHASE_FINISHING:
    return -1;
  }
}

/*
 * A full queue holds the target's output back: the host stops reading, the
 * pipe fills and the target's own write waits. After the exit or failure frame
 * the host reads only to discard, so nothing is held back then.
 */
static bool maia_output_blocked(const maia_host *host) {
  return !host->terminal_sent &&
         maia_queue_data_room(&host->outbound,
                              host->launch.maximum_pending_output_bytes) == 0U;
}

/* A reader pauses while the queue is full and while the exit drain owns the pipes. */
static bool maia_output_paused(const maia_host *host) {
  return host->exit_draining || maia_output_blocked(host);
}

static int maia_read_target_output(maia_host *host, int descriptor,
                                   uint16_t message_type) {
  if (maia_output_paused(host)) {
    return 0;
  }
  uint8_t buffer[MAIA_MAX_DATA_BYTES];
  size_t capacity = host->launch.maximum_data_chunk_bytes;
  if (!host->terminal_sent) {
    const size_t room = maia_queue_data_room(
        &host->outbound, host->launch.maximum_pending_output_bytes);
    capacity = room < capacity ? room : capacity;
  }
  const ssize_t bytes = read(descriptor, buffer, capacity);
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
    if (descriptor == host->terminal_master) {
      maia_close_descriptor(&host->terminal_master);
      if (host->terminal_write_pending &&
          host->phase == MAIA_PHASE_RUNNING) {
        maia_terminate(host);
      }
    } else if (descriptor == host->target_stdout) {
      maia_close_descriptor(&host->target_stdout);
    } else {
      maia_close_descriptor(&host->target_stderr);
    }
    return 0;
  }
  if (host->launch.interactive_terminal && errno == EIO) {
    maia_close_descriptor(&host->terminal_master);
    if (host->terminal_write_pending && host->phase == MAIA_PHASE_RUNNING) {
      maia_terminate(host);
    }
    return 0;
  }
  return errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR ? 0 : -1;
}

static int maia_write_target_input(maia_host *host) {
  const int descriptor = host->launch.interactive_terminal
                             ? host->terminal_master
                             : host->target_stdin;
  if (descriptor < 0) {
    return host->pending_input_length == 0U ? 0 : -1;
  }
  if (host->pending_input_length > 0U) {
    const ssize_t bytes = write(
        descriptor, host->pending_input + host->pending_input_offset,
        host->pending_input_length);
    if (bytes > 0) {
      host->pending_input_offset += (size_t)bytes;
      host->pending_input_length -= (size_t)bytes;
      if (host->pending_input_length == 0U) {
        host->pending_input_offset = 0U;
      }
    } else if (bytes < 0 && errno != EAGAIN && errno != EWOULDBLOCK &&
               errno != EINTR) {
      if (host->launch.interactive_terminal) {
        host->pending_input_offset = 0U;
        host->pending_input_length = 0U;
        /* Output that waits for the Node stays readable: only a free queue closes. */
        if (!maia_output_paused(host)) {
          maia_close_descriptor(&host->terminal_master);
        }
        /* An exited target is already ending: its drain ends the tree. */
        if (host->phase == MAIA_PHASE_RUNNING && !host->exit_draining) {
          maia_terminate(host);
        }
        return 0;
      }
      if (errno != EPIPE) {
        return -1;
      }
      /* The target closed its input: drop what it will never read. */
      host->pending_input_offset = 0U;
      host->pending_input_length = 0U;
      host->input_dropped = true;
      maia_close_descriptor(&host->target_stdin);
      return 0;
    }
  }
  if (host->input_close_requested && host->pending_input_length == 0U) {
    if (!host->launch.interactive_terminal) {
      maia_close_descriptor(&host->target_stdin);
    }
  }
  if (host->terminal_write_pending && host->pending_input_length == 0U) {
    return maia_queue_terminal_write_ack(host);
  }
  return 0;
}

/*
 * The exit frame ends the Node's output, which puts the output the target
 * wrote before it. A target that has exited wrote all of it already: the host
 * queues the bytes its pipes or its terminal hold at that moment. Output a
 * descendant writes after that snapshot is the cutoff: the exit frame ends the
 * stream, and the host drops what follows. A queue the Node does not read from
 * holds the rest back: the drain resumes as the Node reads
 * (`maia_advance_exit_drain`), and a stall ends it in a failure, never in an
 * exit that follows a truncated stream.
 */
static void maia_begin_exit_drain(maia_host *host) {
  if (host->terminal_sent || host->parent_lost) {
    return;
  }
  const bool terminal = host->terminal_master >= 0;
  if (maia_pending_output(terminal ? host->terminal_master
                                   : host->target_stdout,
                          terminal, &host->exit_stdout_remaining) != 0 ||
      maia_pending_output(host->target_stderr, false,
                          &host->exit_stderr_remaining) != 0) {
    (void)maia_queue_failure(host, 5U, 7U, "output_incomplete");
    return;
  }
  host->exit_terminal = terminal;
  host->exit_deadline_milliseconds =
      maia_monotonic_milliseconds() + MAIA_TERMINAL_DRAIN_MILLISECONDS;
  host->exit_draining = true;
}

/* A stall reports what the queue held, for the Node's log. */
static void maia_fail_output_stalled(maia_host *host, uint64_t stalled) {
  char text[96];
  const int length =
      snprintf(text, sizeof(text),
               "output_saturated queue_bytes=%zu chunks=%zu stalled_ms=%llu",
               host->outbound.data_bytes, host->outbound.data_chunks,
               (unsigned long long)stalled);
  host->exit_draining = false;
  if (!host->terminal_sent) {
    (void)maia_queue_failure(host, 5U, 6U,
                             length > 0 ? text : "output_saturated");
  }
  maia_terminate(host);
}

/* The output ends short: the Node asked for the end, a Terminal's wait ran out, or a descriptor closed with bytes unread. */
static void maia_end_drain_incomplete(maia_host *host) {
  host->exit_draining = false;
  if (!host->terminal_sent) {
    (void)maia_queue_failure(host, 5U, 7U, "output_incomplete");
  }
  maia_terminate(host);
}

/*
 * Queues what the exit snapshot still holds, as the queue has room. Once it is
 * all queued the exit frame follows it. A Node that has asked the tree to end
 * gets no wait: a full queue then ends the output incomplete, which a stop that
 * the Node asked for settles as its own. A Terminal waits for the Node until
 * its drain deadline, as on Linux.
 */
static void maia_advance_exit_drain(maia_host *host) {
  if (!host->exit_draining) {
    return;
  }
  if (host->terminal_sent) {
    host->exit_draining = false;
    return;
  }
  const int source =
      host->exit_terminal ? host->terminal_master : host->target_stdout;
  maia_drain_result result = MAIA_DRAIN_BLOCKED;
  for (;;) {
    result = maia_drain_step(&host->outbound, host->nonce, &host->launch,
                             source, MAIA_MESSAGE_STDOUT_DATA,
                             &host->exit_stdout_remaining);
    if (result == MAIA_DRAIN_COMPLETE) {
      result = maia_drain_step(&host->outbound, host->nonce, &host->launch,
                               host->target_stderr, MAIA_MESSAGE_STDERR_DATA,
                               &host->exit_stderr_remaining);
    }
    if (result != MAIA_DRAIN_BLOCKED) {
      break;
    }
    const uint64_t before = host->outbound.written_bytes;
    (void)maia_queue_flush(&host->outbound, STDOUT_FILENO);
    if (host->outbound.written_bytes == before &&
        host->phase == MAIA_PHASE_TERMINATING) {
      /* A flush that gave up after interrupted writes gets one more try. */
      (void)maia_queue_flush(&host->outbound, STDOUT_FILENO);
    }
    if (host->outbound.written_bytes == before) {
      if (host->exit_terminal
              ? maia_monotonic_milliseconds() >= host->exit_deadline_milliseconds
              : host->phase == MAIA_PHASE_TERMINATING) {
        maia_end_drain_incomplete(host);
      }
      return;
    }
  }
  if (result == MAIA_DRAIN_INCOMPLETE) {
    maia_end_drain_incomplete(host);
    return;
  }
  host->exit_draining = false;
  (void)maia_queue_exit(host);
  maia_terminate(host);
}

static void maia_observe_target_exit(maia_host *host) {
  if (host->target <= 0 || host->target_exit_observed ||
      host->phase == MAIA_PHASE_PREPARED ||
      host->phase == MAIA_PHASE_STARTING) {
    return;
  }
  int status = 0;
  const pid_t result = waitpid(host->target, &status, WNOHANG);
  if (result == host->target) {
    host->target_exit_observed = true;
    host->target_status = status;
    maia_begin_exit_drain(host);
    maia_advance_exit_drain(host);
    if (!host->exit_draining && !host->terminal_sent) {
      /* Nothing to drain (the Node is gone): the exit ends the stream. */
      (void)maia_queue_exit(host);
    }
    if (host->phase != MAIA_PHASE_TERMINATING && !host->exit_draining) {
      maia_terminate(host);
    }
  }
}

/*
 * After the Node died, a lost containment that came from a failed group
 * listing must not keep the host forever: the tree is gone once the group
 * lists no member but this host, no tracked member lives and none may have
 * gone untracked (a full table or an unlisted live member's children).
 */
static bool maia_tree_observed_empty(const maia_host *host) {
  pid_t pids[MAIA_MAX_PROCESSES];
  const int count =
      maia_group_members(host->anchor_group, pids, MAIA_MAX_PROCESSES);
  if (host->members_untracked || count < 0) {
    return false;
  }
  for (int index = 0; index < count; index += 1) {
    if (pids[index] > 0 && pids[index] != getpid()) {
      return false;
    }
  }
  for (size_t index = 0U; index < host->member_count; index += 1U) {
    if (maia_member_active(&host->members[index])) {
      return false;
    }
  }
  return true;
}

/*
 * Once the Node is gone nobody can record a cleanup Maia could not show, and
 * a restarted Node treats this host's process group as the tree. So the host
 * keeps killing every member it knows and stays alive until it observes the
 * tree ended; a host that lingers keeps the group, and so the fence, alive.
 */
static bool maia_keeps_killing(const maia_host *host, size_t members) {
  return host->parent_lost && members > 0U &&
         ((host->phase == MAIA_PHASE_TERMINATING && host->kill_sent) ||
          (host->phase == MAIA_PHASE_FINISHING && host->containment_lost));
}

static void maia_evaluate_cleanup(maia_host *host, uint64_t now) {
  size_t members = maia_observe_members(host);
  if (host->containment_lost && !host->terminal_sent) {
    (void)maia_queue_failure(host, 1U, 1U, "containment_lost");
    maia_terminate(host);
  }
  if (host->parent_lost && host->containment_lost && members == 0U &&
      maia_tree_observed_empty(host)) {
    host->containment_lost = false;
  }
  if ((host->phase == MAIA_PHASE_TERMINATING && members > 0U &&
       !host->kill_sent) ||
      maia_keeps_killing(host, members)) {
    if (now >= host->kill_deadline_milliseconds) {
      maia_signal_running_members(host, SIGKILL);
      host->kill_sent = true;
      host->kill_deadline_milliseconds = now + MAIA_TERM_GRACE_MILLISECONDS;
      members = maia_observe_members(host);
    }
  }
  if (host->phase == MAIA_PHASE_TERMINATING && members == 0U &&
      host->terminal_master < 0 && host->target_stdout < 0 &&
      host->target_stderr < 0 &&
      host->terminal_sent && !host->cleanup_sent &&
      !(host->parent_lost && host->containment_lost)) {
    if (host->terminal_close_pending && !host->containment_lost &&
        maia_known_descendant_tier(host) &&
        maia_queue_terminal_close_ack(host) != 0) {
      host->containment_lost = true;
    }
    (void)maia_queue_cleanup(host, !host->containment_lost);
  } else if (host->phase == MAIA_PHASE_TERMINATING && !host->parent_lost &&
             now >= host->cleanup_deadline_milliseconds &&
             !host->cleanup_sent) {
    host->containment_lost = true;
    maia_close_descriptor(&host->terminal_master);
    maia_close_descriptor(&host->target_stdout);
    maia_close_descriptor(&host->target_stderr);
    if (!host->terminal_sent) {
      (void)maia_queue_failure(host, 1U, 1U, "cleanup_deadline_exceeded");
    }
    (void)maia_queue_cleanup(host, false);
  }
}

static int maia_protocol_failure(maia_host *host) {
  if (host->target > 0 && host->phase != MAIA_PHASE_FINISHING) {
    maia_terminate(host);
  } else if (host->phase != MAIA_PHASE_FINISHING) {
    const uint64_t now = maia_monotonic_milliseconds();
    host->phase = MAIA_PHASE_TERMINATING;
    host->kill_sent = true;
    host->kill_deadline_milliseconds = now;
    host->cleanup_deadline_milliseconds = now + MAIA_CLEANUP_MILLISECONDS;
  }
  if (host->nonce_set && !host->terminal_sent) {
    return host->prepare_diagnostic == NULL
               ? maia_queue_failure(host, 4U, 5U, "protocol_invalid")
               : maia_queue_failure(host, 3U, 3U, host->prepare_diagnostic);
  }
  return -1;
}

/*
 * The Node sends stdin chunks without waiting for the target to read them. A
 * chunk the pending input has no room for stays in the parser, and the frames
 * after it wait behind it, until the target drains the input.
 */
static bool maia_input_waits(const maia_host *host, const maia_frame *frame) {
  return host->phase == MAIA_PHASE_RUNNING &&
         frame->type == MAIA_MESSAGE_STDIN_DATA &&
         !host->launch.interactive_terminal && !host->input_close_requested &&
         host->target_stdin >= 0 &&
         frame->payload_length <= host->launch.maximum_data_chunk_bytes &&
         host->pending_input_length + frame->payload_length >
             host->launch.maximum_pending_input_bytes;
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

static int maia_read_control(maia_host *host, bool *control_eof,
                             bool *output_eof) {
  bool eof = false;
  if (maia_parser_read(&host->parser, STDIN_FILENO, &eof) < 0) {
    return -1;
  }
  if (eof) {
    *control_eof = true;
    if (host->phase == MAIA_PHASE_STARTING) {
      const int cancelled = maia_queue_cancel_unwritten_type_or_close(
          &host->outbound, MAIA_MESSAGE_STARTED, STDOUT_FILENO);
      if (cancelled != 1) {
        *output_eof = true;
      }
    }
    if (host->target > 0 && host->phase != MAIA_PHASE_FINISHING) {
      maia_terminate(host);
    } else if (!host->nonce_set) {
      host->phase = MAIA_PHASE_FINISHING;
    }
    return 0;
  }
  return maia_handle_control_frames(host);
}

static int maia_event_loop(maia_host *host) {
  bool control_eof = false;
  bool output_eof = false;
  for (;;) {
    struct pollfd descriptors[5];
    nfds_t count = 0U;
    /* A chunk held for room in the pending input goes once the target read. */
    if (!control_eof && host->input_held &&
        maia_handle_control_frames(host) != 0) {
      return -1;
    }
    /* A full parser stops the reads, so the Node's writes wait in the pipe. */
    if (!control_eof && host->phase != MAIA_PHASE_FINISHING &&
        host->parser.length < sizeof(host->parser.bytes)) {
      descriptors[count++] =
          (struct pollfd){.fd = STDIN_FILENO, .events = POLLIN};
    }
    if (!output_eof && !maia_queue_empty(&host->outbound)) {
      descriptors[count++] =
          (struct pollfd){.fd = STDOUT_FILENO, .events = POLLOUT};
    }
    const bool paused = maia_output_paused(host);
    if (!paused) {
      host->terminal_hangup = false;
    }
    const short input_events = host->pending_input_length > 0U ? POLLOUT : 0;
    const short read_events = paused ? 0 : POLLIN;
    if (host->terminal_master >= 0 &&
        (host->phase == MAIA_PHASE_RUNNING ||
         host->phase == MAIA_PHASE_TERMINATING)) {
      if (!host->terminal_hangup && (read_events | input_events) != 0) {
        descriptors[count++] =
            (struct pollfd){.fd = host->terminal_master,
                            .events = (short)(read_events | input_events)};
      }
    } else if (host->target_stdout >= 0 && !paused) {
      descriptors[count++] =
          (struct pollfd){.fd = host->target_stdout, .events = POLLIN};
    }
    if (host->target_stderr >= 0 && !paused) {
      descriptors[count++] =
          (struct pollfd){.fd = host->target_stderr, .events = POLLIN};
    }
    if (!host->launch.interactive_terminal && host->target_stdin >= 0 &&
        host->pending_input_length > 0U) {
      descriptors[count++] =
          (struct pollfd){.fd = host->target_stdin, .events = POLLOUT};
    }
    const int result = poll(descriptors, count, MAIA_POLL_MILLISECONDS);
    const int poll_error = result < 0 ? errno : 0;
    if (!host->parent_lost && getppid() != host->parent) {
      /*
       * The Node died, even if another process still holds its pipes: take
       * no more control frames, send nothing, and end the tree.
       */
      host->parent_lost = true;
      control_eof = true;
      output_eof = true;
      count = 0U;
      if (host->target > 0 && host->phase != MAIA_PHASE_FINISHING &&
          host->phase != MAIA_PHASE_TERMINATING) {
        maia_terminate(host);
      } else if (host->target <= 0 && host->phase != MAIA_PHASE_TERMINATING) {
        host->phase = MAIA_PHASE_FINISHING;
      }
    }
    if (result < 0 && poll_error != EINTR) {
      if (!host->parent_lost) {
        return -1;
      }
      /* Nobody else ends the tree now: back off and keep watching it. */
      count = 0U;
      const struct timespec backoff = {.tv_sec = 0, .tv_nsec = 100000000L};
      (void)nanosleep(&backoff, NULL);
    }
    for (nfds_t index = 0U; index < count; index += 1U) {
      const struct pollfd descriptor = descriptors[index];
      if (descriptor.revents == 0) {
        continue;
      }
      if (descriptor.fd == STDIN_FILENO) {
        if (maia_read_control(host, &control_eof, &output_eof) != 0) {
          return -1;
        }
      } else if (descriptor.fd == STDOUT_FILENO && !output_eof) {
        if (maia_queue_flush(&host->outbound, STDOUT_FILENO) < 0) {
          output_eof = true;
          control_eof = true;
          if (host->target > 0 && host->phase != MAIA_PHASE_FINISHING) {
            maia_terminate(host);
          }
        }
      } else if (descriptor.fd == host->terminal_master) {
        if (((descriptor.revents & (POLLIN | POLLHUP)) != 0 &&
             maia_read_target_output(host, descriptor.fd,
                                     MAIA_MESSAGE_STDOUT_DATA) != 0) ||
            ((descriptor.revents & POLLOUT) != 0 &&
             host->terminal_master == descriptor.fd &&
             maia_write_target_input(host) != 0)) {
          if (!host->parent_lost) {
            return -1;
          }
          maia_close_descriptor(&host->terminal_master);
        }
        /*
         * An error with nothing to read or write would wake poll forever. While
         * the output waits for the Node the master stays open and unread: its
         * unread bytes are the stream's tail.
         */
        if (host->terminal_master == descriptor.fd &&
            (descriptor.revents & (POLLIN | POLLOUT)) == 0) {
          if (maia_output_paused(host)) {
            host->terminal_hangup = true;
          } else if ((descriptor.revents & POLLHUP) == 0) {
            maia_close_descriptor(&host->terminal_master);
          }
        }
      } else if (descriptor.fd == host->target_stdout) {
        if (maia_read_target_output(host, descriptor.fd,
                                    MAIA_MESSAGE_STDOUT_DATA) != 0) {
          if (!host->parent_lost) {
            return -1;
          }
          maia_close_descriptor(&host->target_stdout);
        }
      } else if (descriptor.fd == host->target_stderr) {
        if (maia_read_target_output(host, descriptor.fd,
                                    MAIA_MESSAGE_STDERR_DATA) != 0) {
          if (!host->parent_lost) {
            return -1;
          }
          maia_close_descriptor(&host->target_stderr);
        }
      } else if (descriptor.fd == host->target_stdin &&
                 maia_write_target_input(host) != 0) {
        if (!host->parent_lost) {
          return -1;
        }
        host->pending_input_length = 0U;
        maia_close_descriptor(&host->target_stdin);
      }
    }
    if (host->phase == MAIA_PHASE_STARTING &&
        maia_queue_empty(&host->outbound)) {
      if (maia_signal_target(host, SIGCONT) != 0) {
        (void)maia_queue_failure(host, 2U, 1U, "target_resume_failed");
        maia_terminate(host);
      } else {
        host->target_started_milliseconds = maia_monotonic_milliseconds();
        host->next_sample_milliseconds = host->target_started_milliseconds;
        host->phase = MAIA_PHASE_RUNNING;
      }
    }
    maia_observe_target_exit(host);
    maia_advance_exit_drain(host);
    const uint64_t now = maia_monotonic_milliseconds();
    /* A person's Terminal waits for the Node as long as it takes. */
    const uint64_t awake = maia_awake_milliseconds();
    if (!host->launch.interactive_terminal &&
        maia_output_stalled(&host->output_stall, &host->outbound,
                            maia_output_blocked(host), awake)) {
      maia_fail_output_stalled(host,
                               awake - host->output_stall.since_milliseconds);
    }
    if (host->phase == MAIA_PHASE_RUNNING) {
      (void)maia_observe_members(host);
      if (now >= host->next_sample_milliseconds) {
        if (maia_queue_snapshot(host, now) != 0) {
          (void)maia_queue_failure(host, 5U, 6U, "snapshot_saturated");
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
        (output_eof || maia_queue_empty(&host->outbound)) &&
        !(host->parent_lost && host->containment_lost)) {
      return host->containment_lost ? 2 : 0;
    }
  }
}

static void maia_host_destroy(maia_host *host) {
  if (host->target > 0 && !host->target_exit_observed) {
    if (host->phase == MAIA_PHASE_PREPARED) {
      (void)maia_signal_target(host, SIGKILL);
    } else {
      maia_signal_running_members(host, SIGKILL);
    }
    (void)waitpid(host->target, NULL, WNOHANG);
  }
  maia_close_target_pipes(host);
  (void)close(MAIA_INVOCATION_ATTACHMENT_HELPER_FD);
  maia_wipe_attachment(host);
  free(host->pending_input);
  maia_launch_destroy(&host->launch);
  maia_queue_destroy(&host->outbound);
}

static int maia_prepare_helper(maia_host *host) {
  memset(host, 0, sizeof(*host));
  host->phase = MAIA_PHASE_AWAIT_LAUNCH;
  host->target = -1;
  host->terminal_master = -1;
  host->target_stdin = -1;
  host->target_stdout = -1;
  host->target_stderr = -1;
  host->helper_started_milliseconds = maia_monotonic_milliseconds();
  /* Started by a parent that already died: launchd adopted it. */
  const pid_t parent = getppid();
  host->parent = parent == 1 ? 0 : parent;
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
  (void)close(STDERR_FILENO);
  (void)close(MAIA_HELPER_ARTIFACT_FD);
  const long maximum = sysconf(_SC_OPEN_MAX);
  const int close_limit = maximum > 65536L ? 65536 : (int)maximum;
  for (int descriptor = 6; descriptor >= 0 && descriptor < close_limit;
       descriptor += 1) {
    (void)close(descriptor);
  }
  return fcntl(MAIA_TARGET_ARTIFACT_FD, F_GETFD) < 0 ? 75 : 0;
}

int main(void) {
#if !defined(__APPLE__) || !defined(__aarch64__)
  return 78;
#else
  maia_host *host = calloc(1U, sizeof(*host));
  if (host == NULL) {
    free(host);
    return 70;
  }
  const int preparation = maia_prepare_helper(host);
  if (preparation != 0) {
    maia_wipe_attachment(host);
    (void)close(MAIA_INVOCATION_ATTACHMENT_HELPER_FD);
    free(host);
    return preparation;
  }
  const int result = maia_event_loop(host);
  maia_host_destroy(host);
  free(host);
  return result;
#endif
}
