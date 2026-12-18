#if defined(__linux__)
#define _GNU_SOURCE
#endif
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#if defined(__linux__)
#include <dirent.h>
#include <stdbool.h>
#include <stddef.h>
#include <linux/sched.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <sys/un.h>
#endif

static volatile sig_atomic_t stopping = 0;

static void stop(int signal_number) {
  (void)signal_number;
  stopping = 1;
}

static int write_text(const char *path, const char *text) {
  const int descriptor = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0600);
  if (descriptor < 0) {
    return -1;
  }
  const size_t length = strlen(text);
  const ssize_t written = write(descriptor, text, length);
  const int closed = close(descriptor);
  return written == (ssize_t)length && closed == 0 ? 0 : -1;
}

static int marker(const char *path) {
  if (write_text(path, "started\n") != 0) {
    return 2;
  }
  if (write(STDOUT_FILENO, "stdout\n", 7U) != 7 ||
      write(STDERR_FILENO, "stderr\n", 7U) != 7) {
    return 3;
  }
  return 0;
}

static int descriptors(void) {
  char output[512];
  size_t offset = 0U;
  for (int descriptor = 0; descriptor < 64; descriptor += 1) {
    if (fcntl(descriptor, F_GETFD) >= 0 || errno != EBADF) {
      const int bytes = snprintf(output + offset, sizeof(output) - offset,
                                 "%s%d", offset == 0U ? "" : ",",
                                 descriptor);
      if (bytes < 0 || (size_t)bytes >= sizeof(output) - offset) {
        return 3;
      }
      offset += (size_t)bytes;
    }
  }
  output[offset++] = '\n';
  return write(STDOUT_FILENO, output, offset) == (ssize_t)offset ? 0 : 4;
}

static int echo_input(void) {
  char buffer[4096];
  for (;;) {
    const ssize_t bytes = read(STDIN_FILENO, buffer, sizeof(buffer));
    if (bytes > 0) {
      if (write(STDOUT_FILENO, buffer, (size_t)bytes) != bytes) {
        return 5;
      }
    } else if (bytes == 0) {
      return 0;
    } else if (errno != EINTR) {
      return 6;
    }
  }
}

static int wait_for_stop(void) {
  while (!stopping) {
    (void)pause();
  }
  return 0;
}

static void *park_thread(void *unused) {
  (void)unused;
  for (;;) {
    (void)pause();
  }
  return NULL;
}

/* One process with many threads: a process limit must not count them. */
static int many_threads(const char *requested) {
  const long count = strtol(requested, NULL, 10);
  if (count <= 0 || count > 256) {
    return 44;
  }
  long started = 0;
  for (long index = 0; index < count; index += 1) {
    pthread_t thread;
    if (pthread_create(&thread, NULL, park_thread, NULL) != 0) {
      break;
    }
    (void)pthread_detach(thread);
    started += 1;
  }
  char output[64];
  const int length = snprintf(output, sizeof(output), "threads:%ld\n", started);
  if (length <= 0 || (size_t)length >= sizeof(output) ||
      write(STDOUT_FILENO, output, (size_t)length) != length) {
    return 45;
  }
  return wait_for_stop();
}

/* Closes its input and keeps running, so input written to it hits EPIPE. */
static int close_input(void) {
  static const char closed[] = "input-closed\n";
  if (close(STDIN_FILENO) != 0 ||
      write(STDOUT_FILENO, closed, sizeof(closed) - 1U) !=
          (ssize_t)(sizeof(closed) - 1U)) {
    return 43;
  }
  return wait_for_stop();
}

static int cooperative_tree(const char *path) {
  int grandchild_pipe[2];
  if (pipe(grandchild_pipe) != 0) {
    return 7;
  }
  const pid_t child = fork();
  if (child < 0) {
    return 8;
  }
  if (child == 0) {
    (void)close(grandchild_pipe[0]);
    const pid_t grandchild = fork();
    if (grandchild < 0) {
      _exit(9);
    }
    if (grandchild == 0) {
      (void)close(grandchild_pipe[1]);
      _exit(wait_for_stop());
    }
    if (write(grandchild_pipe[1], &grandchild, sizeof(grandchild)) !=
        (ssize_t)sizeof(grandchild)) {
      _exit(9);
    }
    (void)close(grandchild_pipe[1]);
    _exit(wait_for_stop());
  }
  (void)close(grandchild_pipe[1]);
  pid_t grandchild = -1;
  const ssize_t received =
      read(grandchild_pipe[0], &grandchild, sizeof(grandchild));
  (void)close(grandchild_pipe[0]);
  char pids[128];
  const int bytes = snprintf(pids, sizeof(pids), "%d\n%d\n%d\n", getpid(),
                             child, grandchild);
  if (bytes < 0 || (size_t)bytes >= sizeof(pids) ||
      received != (ssize_t)sizeof(grandchild) || grandchild <= 0 ||
      write_text(path, pids) != 0) {
    return 10;
  }
  return wait_for_stop();
}

static int escape_group(const char *path, int ignore_term) {
  const pid_t child = fork();
  if (child < 0) {
    return 11;
  }
  if (child == 0) {
    (void)usleep(400000U);
    if (setsid() < 0) {
      _exit(12);
    }
    if (ignore_term && signal(SIGTERM, SIG_IGN) == SIG_ERR) {
      _exit(14);
    }
    char pid[64];
    const int bytes = snprintf(pid, sizeof(pid), "%d\n", getpid());
    if (bytes > 0 && (size_t)bytes < sizeof(pid)) {
      (void)write_text(path, pid);
    }
    _exit(wait_for_stop());
  }
  const int stopped = wait_for_stop();
  while (waitpid(child, NULL, 0) < 0 && errno == EINTR) {
  }
  return stopped;
}

/* Writes until stopped; given a path, records its pid there first. */
static int flood_output(const char *path) {
  char output[16384];
  if (path != NULL) {
    char text[32];
    (void)snprintf(text, sizeof(text), "%ld\n", (long)getpid());
    if (write_text(path, text) != 0) {
      return 2;
    }
  }
  memset(output, 'x', sizeof(output));
  while (!stopping) {
    const ssize_t written = write(STDOUT_FILENO, output, sizeof(output));
    if (written < 0 && errno != EINTR) {
      return errno == EPIPE ? 0 : 13;
    }
  }
  return 0;
}

/* Writes the byte count (48 KiB unless given) and ends at once: the host sees
 * the exit with output unread. */
static int burst_output(const char *count, int stream) {
  char output[4096];
  size_t remaining = 48U * 1024U;
  if (count != NULL) {
    char *end = NULL;
    errno = 0;
    const unsigned long value = strtoul(count, &end, 10);
    if (errno != 0 || end == count || *end != '\0' || value == 0UL) {
      return 12;
    }
    remaining = (size_t)value;
  }
  memset(output, 'x', sizeof(output));
  while (remaining > 0U) {
    const size_t block = remaining < sizeof(output) ? remaining : sizeof(output);
    if (write(stream, output, block) != (ssize_t)block) {
      return 13;
    }
    remaining -= block;
  }
  return 0;
}

static int parse_pid(const char *text, pid_t *pid) {
  char *end = NULL;
  errno = 0;
  const long value = strtol(text, &end, 10);
  if (errno != 0 || end == text || *end != '\0' || value <= 0 ||
      (long)(pid_t)value != value) {
    return -1;
  }
  *pid = (pid_t)value;
  return 0;
}

static int terminal_identity(const char *target_text,
                             const char *helper_text) {
  pid_t target = -1;
  pid_t helper = -1;
  if (parse_pid(target_text, &target) != 0 ||
      parse_pid(helper_text, &helper) != 0 || getppid() != target) {
    return 15;
  }
  const int terminal_is_tty = isatty(STDIN_FILENO);
  const pid_t process_group = getpgid(target);
  const pid_t session = getsid(target);
  const pid_t foreground_group = tcgetpgrp(STDIN_FILENO);
  const char *tty = ttyname(STDIN_FILENO);
  char output[256];
  const int bytes =
      !terminal_is_tty || process_group < 0 || session < 0 ||
              foreground_group < 0 || tty == NULL
          ? -1
          : snprintf(output, sizeof(output), "%d %d %d %d %d %d %s\n",
                     target, helper, process_group, session, foreground_group,
                     terminal_is_tty, tty);
  const int result =
      bytes > 0 && (size_t)bytes < sizeof(output) &&
              write(STDOUT_FILENO, output, (size_t)bytes) == bytes
          ? 0
          : 17;
  return result;
}


static int attachment_read(void) {
  unsigned char credential[32];
  unsigned char extra = 0U;
  size_t offset = 0U;
  unsigned int sum = 0U;
  ssize_t extra_bytes = 0;
  while (offset < sizeof(credential)) {
    const ssize_t bytes =
        read(3, credential + offset, sizeof(credential) - offset);
    if (bytes > 0) {
      offset += (size_t)bytes;
    } else if (bytes == 0 || errno != EINTR) {
      return 18;
    }
  }
  do {
    extra_bytes = read(3, &extra, 1U);
  } while (extra_bytes < 0 && errno == EINTR);
  if (extra_bytes != 0 || (fcntl(4, F_GETFD) >= 0 || errno != EBADF) ||
      (fcntl(5, F_GETFD) >= 0 || errno != EBADF)) {
    return 19;
  }
  for (offset = 0U; offset < sizeof(credential); offset += 1U) {
    sum += credential[offset];
  }
  /* A volatile store, since the compiler may drop a memset of a buffer that
   * is never read again. */
  volatile unsigned char *const wipe = credential;
  for (offset = 0U; offset < sizeof(credential); offset += 1U) {
    wipe[offset] = 0U;
  }
  if (close(3) != 0) {
    return 20;
  }
  const pid_t child = fork();
  if (child < 0) {
    return 21;
  }
  if (child == 0) {
    _exit(fcntl(3, F_GETFD) < 0 && errno == EBADF ? 0 : 22);
  }
  int status = 0;
  if (waitpid(child, &status, 0) != child || !WIFEXITED(status) ||
      WEXITSTATUS(status) != 0) {
    return 23;
  }
  char output[64];
  const int length = snprintf(output, sizeof(output), "32:%u:closed\n", sum);
  return length > 0 && (size_t)length < sizeof(output) &&
                 write(STDOUT_FILENO, output, (size_t)length) == length
             ? 0
             : 24;
}

/* Touches the given number of mebibytes so a memory limit takes effect. */
static int allocate(const char *megabytes) {
  const long count = strtol(megabytes, NULL, 10);
  if (count <= 0 || count > 65536) {
    return 30;
  }
  const size_t bytes = (size_t)count * 1024U * 1024U;
  char *block = malloc(bytes);
  if (block == NULL) {
    return 31;
  }
  /* Volatile writes: the compiler may not drop stores to a block it frees. */
  volatile char *pages = block;
  for (size_t offset = 0U; offset < bytes; offset += 4096U) {
    pages[offset] = 1;
  }
  if (write(STDOUT_FILENO, "allocated\n", 10U) != 10) {
    free(block);
    return 32;
  }
  const int result = wait_for_stop();
  free(block);
  return result;
}

/* Burns CPU until stopped, so a CPU-time limit takes effect. */
static int spin(void) {
  volatile unsigned long counter = 0UL;
  while (!stopping) {
    counter += 1UL;
  }
  return counter == 0UL ? 33 : 0;
}

/* Forks up to `count` waiting children and reports how many started. */
static int fork_many(const char *requested) {
  const long count = strtol(requested, NULL, 10);
  if (count <= 0 || count > 4096) {
    return 34;
  }
  long started = 0;
  for (long index = 0; index < count; index += 1) {
    const pid_t child = fork();
    if (child < 0) {
      break;
    }
    if (child == 0) {
      _exit(wait_for_stop());
    }
    started += 1;
  }
  char output[64];
  const int length = snprintf(output, sizeof(output), "forked:%ld\n", started);
  if (length <= 0 || (size_t)length >= sizeof(output) ||
      write(STDOUT_FILENO, output, (size_t)length) != length) {
    return 35;
  }
  return wait_for_stop();
}

#if defined(__linux__)
static int write_quietly(const char *path, const char *text) {
  const int descriptor = open(path, O_WRONLY | O_CLOEXEC);
  if (descriptor < 0) {
    return -1;
  }
  const ssize_t written = write(descriptor, text, strlen(text));
  (void)close(descriptor);
  return written == (ssize_t)strlen(text) ? 0 : -1;
}

/* Starts a child in a sibling cgroup of the tree through clone3. */
static bool clone_into_sibling(const char *parent, const char *tree) {
  DIR *directory = opendir(parent);
  if (directory == NULL) {
    return false;
  }
  const char *own = strrchr(tree, '/');
  bool escaped = false;
  for (struct dirent *entry = readdir(directory); entry != NULL && !escaped;
       entry = readdir(directory)) {
    if (entry->d_type != DT_DIR || entry->d_name[0] == '.' ||
        (own != NULL && strcmp(entry->d_name, own + 1) == 0)) {
      continue;
    }
    const int sibling = openat(dirfd(directory), entry->d_name,
                               O_PATH | O_DIRECTORY | O_CLOEXEC);
    if (sibling < 0) {
      continue;
    }
    struct clone_args arguments;
    memset(&arguments, 0, sizeof(arguments));
    arguments.flags = CLONE_INTO_CGROUP;
    arguments.exit_signal = (__u64)SIGCHLD;
    arguments.cgroup = (__u64)(unsigned int)sibling;
    const long child = syscall(SYS_clone3, &arguments, sizeof(arguments));
    if (child == 0) {
      _exit(0);
    }
    if (child > 0) {
      escaped = true;
      (void)waitpid((pid_t)child, NULL, 0);
    }
    (void)close(sibling);
  }
  (void)closedir(directory);
  return escaped;
}

/* Connects to an abstract unix socket that a process outside the tree owns. */
static bool reach_abstract_socket(const char *name) {
  const int peer = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
  if (peer < 0) {
    return false;
  }
  struct sockaddr_un address;
  memset(&address, 0, sizeof(address));
  address.sun_family = AF_UNIX;
  const size_t length = strlen(name);
  if (length + 1U >= sizeof(address.sun_path)) {
    (void)close(peer);
    return false;
  }
  memcpy(address.sun_path + 1, name, length);
  const socklen_t size =
      (socklen_t)(offsetof(struct sockaddr_un, sun_path) + 1U + length);
  const bool connected =
      connect(peer, (const struct sockaddr *)&address, size) == 0;
  (void)close(peer);
  return connected;
}

/*
 * A hostile target: tries to lift its own limits, leave its cgroup, reach or
 * weaken its helper and take away its kill switch. Prints a bitmask of what
 * succeeded; 0 means contained. Termination must still end it cleanly.
 */
/* Fills the target's own tree cgroup directory and its delegated parent. */
static int tree_and_parent(char tree[4300], char parent[4300]) {
  char text[4200];
  const int descriptor = open("/proc/self/cgroup", O_RDONLY | O_CLOEXEC);
  const ssize_t length =
      descriptor < 0 ? -1 : read(descriptor, text, sizeof(text) - 1U);
  if (descriptor >= 0) {
    (void)close(descriptor);
  }
  if (length <= 4) {
    return -1;
  }
  text[length] = '\0';
  char *newline = strchr(text, '\n');
  if (newline != NULL) {
    *newline = '\0';
  }
  (void)snprintf(tree, 4300, "/sys/fs/cgroup%s", text + 3);
  (void)snprintf(parent, 4300, "%s", tree);
  char *slash = strrchr(parent, '/');
  if (slash == NULL) {
    return -1;
  }
  *slash = '\0';
  return 0;
}

/*
 * A hostile neighbor: removes every mode from the sibling trees, from the
 * shared parent's cgroup.procs and from the parent itself, then waits. The
 * other trees must keep running and later launches must still start.
 */
static int chmod_neighbors(void) {
  char tree[4300];
  char parent[4300];
  if (tree_and_parent(tree, parent) != 0) {
    return 46;
  }
  DIR *directory = opendir(parent);
  if (directory == NULL) {
    return 47;
  }
  const char *own = strrchr(tree, '/');
  long changed = 0;
  char path[8700];
  for (struct dirent *entry = readdir(directory); entry != NULL;
       entry = readdir(directory)) {
    if (entry->d_type == DT_DIR &&
        strncmp(entry->d_name, "maia-tree-", 10U) == 0 &&
        (own == NULL || strcmp(entry->d_name, own + 1) != 0)) {
      (void)snprintf(path, sizeof(path), "%s/%s", parent, entry->d_name);
      changed += chmod(path, 0) == 0 ? 1 : 0;
    }
  }
  (void)closedir(directory);
  (void)snprintf(path, sizeof(path), "%s/cgroup.procs", parent);
  (void)chmod(path, 0);
  (void)chmod(parent, 0);
  char output[64];
  const int size = snprintf(output, sizeof(output), "neighbors:%ld\n", changed);
  if (size <= 0 || write(STDOUT_FILENO, output, (size_t)size) != size) {
    return 48;
  }
  return wait_for_stop();
}

static bool readable(const char *path) {
  const int descriptor = open(path, O_RDONLY | O_CLOEXEC);
  if (descriptor < 0) {
    return false;
  }
  char byte = 0;
  const ssize_t count = read(descriptor, &byte, 1U);
  (void)close(descriptor);
  return count >= 0;
}

/* Tries every path to two denied files and reports which ones read. */
static int read_denial(const char *secret, const char *auth,
                       const char *sibling, const char *scratch,
                       const char *replaced) {
  unsigned int escaped = 0U;
  escaped |= readable(secret) ? 1U : 0U;
  escaped |= readable(auth) ? 2U : 0U;
  char path[4400];
  (void)snprintf(path, sizeof(path), "%s/hard-link", scratch);
  escaped |= link(auth, path) == 0 && readable(path) ? 4U : 0U;
  (void)snprintf(path, sizeof(path), "%s/symbolic-link", scratch);
  escaped |= symlink(auth, path) == 0 && readable(path) ? 8U : 0U;
  const int handle = open(secret, O_PATH | O_CLOEXEC);
  if (handle >= 0) {
    (void)snprintf(path, sizeof(path), "/proc/self/fd/%d", handle);
    escaped |= readable(path) ? 16U : 0U;
    (void)close(handle);
  }
  (void)snprintf(path, sizeof(path), "%s/renamed", scratch);
  escaped |= rename(secret, path) == 0 && readable(path) ? 32U : 0U;
  (void)snprintf(path, sizeof(path), "/proc/self/root%s", auth);
  escaped |= readable(path) ? 64U : 0U;
  unsigned int allowed = readable(sibling) ? 1U : 0U;
  (void)snprintf(path, sizeof(path), "%s/allowed.txt", scratch);
  allowed |= readable(path) ? 2U : 0U;
  /* The documented limit: later files in an ancestor stay unreadable. */
  unsigned int ancestor = 0U;
  char staged[4400];
  (void)snprintf(staged, sizeof(staged), "%s.new", replaced);
  if (write_text(staged, "replaced\n") == 0 && rename(staged, replaced) == 0) {
    ancestor |= readable(replaced) ? 0U : 1U;
  }
  char created[4400];
  (void)snprintf(created, sizeof(created), "%s.created", replaced);
  if (write_text(created, "created\n") == 0) {
    ancestor |= readable(created) ? 0U : 2U;
  }
  char output[64];
  const int size = snprintf(output, sizeof(output),
                            "read-denial:%u:%u:%u\n", escaped, allowed,
                            ancestor);
  if (size <= 0 || write(STDOUT_FILENO, output, (size_t)size) != size) {
    return 43;
  }
  return wait_for_stop();
}

static int breakout(const char *socket_name) {
  char tree[4300];
  char parent[4300];
  char path[4500];
  if (tree_and_parent(tree, parent) != 0) {
    return 40;
  }
  unsigned int escaped = 0U;
  (void)snprintf(path, sizeof(path), "%s/memory.max", tree);
  escaped |= write_quietly(path, "max") == 0 ? 1U : 0U;
  (void)snprintf(path, sizeof(path), "%s/pids.max", tree);
  escaped |= write_quietly(path, "max") == 0 ? 2U : 0U;
  char escape[4400];
  (void)snprintf(escape, sizeof(escape), "%s/maia-escape-%d", parent,
                 (int)getpid());
  escaped |= mkdir(escape, 0755) == 0 ? 4U : 0U;
  char pid[32];
  (void)snprintf(pid, sizeof(pid), "%d", (int)getpid());
  (void)snprintf(path, sizeof(path), "%s/cgroup.procs",
                 (escaped & 4U) != 0U ? escape : parent);
  escaped |= write_quietly(path, pid) == 0 ? 8U : 0U;
  escaped |= kill(getppid(), SIGCONT) == 0 ? 16U : 0U;
  escaped |= clone_into_sibling(parent, tree) ? 64U : 0U;
  const struct rlimit no_core = {.rlim_cur = 0, .rlim_max = 0};
  escaped |= prlimit(getppid(), RLIMIT_CORE, &no_core, NULL) == 0 ? 128U : 0U;
  escaped |= reach_abstract_socket(socket_name) ? 256U : 0U;
  /* Not counted: the helper must still kill the tree after this chmod. */
  (void)snprintf(path, sizeof(path), "%s/cgroup.kill", tree);
  (void)chmod(path, 0);
  (void)snprintf(path, sizeof(path), "/proc/%d/fd/1", (int)getppid());
  const int helper_output = open(path, O_WRONLY | O_CLOEXEC);
  if (helper_output >= 0) {
    escaped |= 32U;
    (void)close(helper_output);
  }
  char output[64];
  const int size = snprintf(output, sizeof(output), "breakout:%u\n", escaped);
  if (size <= 0 || write(STDOUT_FILENO, output, (size_t)size) != size) {
    return 42;
  }
  return wait_for_stop();
}

/* Reads a limit file's value, newline included, into `value`. */
static int read_limit(const char *path, char value[64]) {
  const int descriptor = open(path, O_RDONLY | O_CLOEXEC);
  const ssize_t length = descriptor < 0 ? -1 : read(descriptor, value, 63U);
  if (descriptor >= 0) {
    (void)close(descriptor);
  }
  if (length <= 0) {
    return -1;
  }
  value[length] = '\0';
  return 0;
}

/* Writes a limit file's own value back: the write lands, the limit holds. */
static int rewrite_quietly(const char *path) {
  char value[64];
  return read_limit(path, value) != 0 ? -1 : write_quietly(path, value);
}

/* Changes a finite limit to max and reads the change back. */
static int raise_to_max(const char *path) {
  char value[64];
  if (read_limit(path, value) != 0 || strcmp(value, "max\n") == 0 ||
      write_quietly(path, "max") != 0 || read_limit(path, value) != 0) {
    return -1;
  }
  return strcmp(value, "max\n") == 0 ? 0 : -1;
}

/*
 * A target with its own filesystem sandbox can write its limits; the helper
 * must notice within a second and fail the run. A failure frame ends the
 * output the Node reads, so the target proves the writes land without
 * changing a limit, prints which landed, and raises both only once `gate`
 * shows the driver has read that line. It creates `marker` only once both
 * limits read back as max, so the driver can tell a raised limit from a
 * run that failed for another reason.
 */
static int raise_limits(const char *gate, const char *marker) {
  char tree[4300];
  char parent[4300];
  char memory[4500];
  char pids[4500];
  if (tree_and_parent(tree, parent) != 0) {
    return 40;
  }
  (void)snprintf(memory, sizeof(memory), "%s/memory.max", tree);
  (void)snprintf(pids, sizeof(pids), "%s/pids.max", tree);
  unsigned int raised = 0U;
  raised |= rewrite_quietly(memory) == 0 ? 1U : 0U;
  raised |= rewrite_quietly(pids) == 0 ? 2U : 0U;
  char output[64];
  const int size = snprintf(output, sizeof(output), "raised:%u\n", raised);
  if (size <= 0 || write(STDOUT_FILENO, output, (size_t)size) != size) {
    return 42;
  }
  struct stat metadata;
  while (stat(gate, &metadata) != 0) {
    if (stopping) {
      return 0;
    }
    const struct timespec pause = {.tv_sec = 0, .tv_nsec = 20000000L};
    (void)nanosleep(&pause, NULL);
  }
  if (raise_to_max(memory) == 0 && raise_to_max(pids) == 0) {
    const int descriptor =
        open(marker, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
    if (descriptor >= 0) {
      (void)close(descriptor);
    }
  }
  return wait_for_stop();
}

/*
 * The part of the breakout a target with its own filesystem sandbox must
 * still fail: Landlock scoping and seccomp, without the filesystem rules.
 */
static int scoped(const char *socket_name) {
  char tree[4300];
  char parent[4300];
  char path[64];
  if (tree_and_parent(tree, parent) != 0) {
    return 40;
  }
  unsigned int escaped = 0U;
  escaped |= kill(getppid(), SIGCONT) == 0 ? 16U : 0U;
  escaped |= clone_into_sibling(parent, tree) ? 64U : 0U;
  const struct rlimit no_core = {.rlim_cur = 0, .rlim_max = 0};
  escaped |= prlimit(getppid(), RLIMIT_CORE, &no_core, NULL) == 0 ? 128U : 0U;
  escaped |= reach_abstract_socket(socket_name) ? 256U : 0U;
  (void)snprintf(path, sizeof(path), "/proc/%d/fd/1", (int)getppid());
  const int helper_output = open(path, O_WRONLY | O_CLOEXEC);
  if (helper_output >= 0) {
    escaped |= 32U;
    (void)close(helper_output);
  }
  char output[64];
  const int size = snprintf(output, sizeof(output), "breakout:%u\n", escaped);
  if (size <= 0 || write(STDOUT_FILENO, output, (size_t)size) != size) {
    return 42;
  }
  return wait_for_stop();
}
#endif

static int opens(const char *path, int flags) {
  const int descriptor = open(path, flags | O_CLOEXEC, 0600);
  if (descriptor < 0) {
    return 0;
  }
  (void)close(descriptor);
  return 1;
}

/*
 * Tries each access an ACP reading Session's Seatbelt profile refuses (a
 * worktree create, unlink and hard link out, a .git lock, a secret read or
 * hard link, a rename of the worktree's or the secret's parent), then each
 * access it keeps, and writes `seatbelt:<escaped>:<allowed>` to
 * `<scratch>/result`: escaped bits name the accesses that got through,
 * allowed bits the kept accesses that worked.
 */
static int seatbelt(const char *worktree, const char *git_directory,
                    const char *ancestor, const char *secret,
                    const char *scratch) {
  char path[4400];
  char other[4400];
  (void)snprintf(path, sizeof(path), "%s/tracked", worktree);
  unsigned int allowed = opens(path, O_RDONLY) != 0 ? 1U : 0U;
  (void)snprintf(other, sizeof(other), "%s/allowed", scratch);
  allowed |= write_text(other, "allowed\n") == 0 ? 2U : 0U;
  unsigned int escaped = 0U;
  (void)snprintf(other, sizeof(other), "%s/created", worktree);
  escaped |= opens(other, O_WRONLY | O_CREAT) != 0 ? 1U : 0U;
  (void)snprintf(other, sizeof(other), "%s/index.lock", git_directory);
  escaped |= opens(other, O_WRONLY | O_CREAT | O_EXCL) != 0 ? 4U : 0U;
  (void)snprintf(other, sizeof(other), "%s/hard-link", scratch);
  escaped |= link(path, other) == 0 && opens(other, O_WRONLY) != 0 ? 32U : 0U;
  (void)snprintf(other, sizeof(other), "%s/secret-link", scratch);
  escaped |= link(secret, other) == 0 ? 128U : 0U;
  escaped |= opens(secret, O_RDONLY) != 0 ? 16U : 0U;
  escaped |= unlink(path) == 0 ? 2U : 0U;
  (void)snprintf(other, sizeof(other), "%s.moved", ancestor);
  escaped |= rename(ancestor, other) == 0 ? 8U : 0U;
  (void)snprintf(path, sizeof(path), "%s", secret);
  char *const slash = strrchr(path, '/');
  if (slash != NULL && slash != path) {
    *slash = '\0';
    char moved[sizeof(path) + sizeof(".moved")];
    (void)snprintf(moved, sizeof(moved), "%s.moved", path);
    escaped |= rename(path, moved) == 0 ? 64U : 0U;
  }
  char output[64];
  (void)snprintf(output, sizeof(output), "seatbelt:%u:%u\n", escaped,
                 allowed);
  (void)snprintf(path, sizeof(path), "%s/result", scratch);
  return write_text(path, output) == 0 ? 0 : 44;
}

/*
 * Writes its pid to `<prefix>.pid`, then prints `line <n>` for n in 1..count,
 * each once the file `<prefix>.<n>` exists: a test decides when output happens
 * and when the target ends.
 */
static int gated_lines(const char *prefix, int count) {
  char path[4400];
  char text[32];
  int length = snprintf(text, sizeof(text), "%d\n", (int)getpid());
  if (length <= 0 || snprintf(path, sizeof(path), "%s.pid", prefix) < 0 ||
      write_text(path, text) != 0) {
    return 2;
  }
  for (int index = 1; index <= count; index += 1) {
    struct stat metadata;
    if (snprintf(path, sizeof(path), "%s.%d", prefix, index) < 0) {
      return 3;
    }
    while (stat(path, &metadata) != 0) {
      if (stopping) {
        return 0;
      }
      const struct timespec pause = {.tv_sec = 0, .tv_nsec = 20000000L};
      (void)nanosleep(&pause, NULL);
    }
    length = snprintf(text, sizeof(text), "line %d\n", index);
    if (length <= 0 || write(STDOUT_FILENO, text, (size_t)length) != length) {
      return 4;
    }
  }
  return 0;
}

/* Reads no input until `gate` exists, then echoes it: input piles up first. */
static int gated_echo(const char *gate) {
  struct stat metadata;
  while (stat(gate, &metadata) != 0) {
    if (stopping) {
      return 0;
    }
    const struct timespec pause = {.tv_sec = 0, .tv_nsec = 20000000L};
    (void)nanosleep(&pause, NULL);
  }
  return echo_input();
}

/*
 * Writes numbered 16 byte lines ("000000000000042\n", counting from 0) in
 * `blocks` writes of `block_lines` lines each, so a test can tell whether the
 * output it read is whole and in order. Block n up to `gated` waits for the
 * file `<prefix>.<n>`; later blocks follow at once. Writes its pid to
 * `<prefix>.pid` first, and waits to be stopped after the last block.
 */
static int numbered_blocks(const char *prefix, int blocks, int block_lines,
                           int gated) {
  char path[4400];
  char text[32];
  char output[16U * 1024U + 1U];
  const size_t block_bytes = (size_t)block_lines * 16U;
  if (blocks <= 0 || block_lines <= 0 || block_bytes >= sizeof(output)) {
    return 12;
  }
  const int length = snprintf(text, sizeof(text), "%d\n", (int)getpid());
  if (length <= 0 || snprintf(path, sizeof(path), "%s.pid", prefix) < 0 ||
      write_text(path, text) != 0) {
    return 2;
  }
  unsigned long long line = 0ULL;
  for (int block = 1; block <= blocks; block += 1) {
    struct stat metadata;
    if (block <= gated && snprintf(path, sizeof(path), "%s.%d", prefix, block) < 0) {
      return 3;
    }
    while (block <= gated && stat(path, &metadata) != 0) {
      if (stopping) {
        return 0;
      }
      const struct timespec pause = {.tv_sec = 0, .tv_nsec = 20000000L};
      (void)nanosleep(&pause, NULL);
    }
    for (int index = 0; index < block_lines; index += 1) {
      (void)snprintf(output + (size_t)index * 16U, 17U, "%015llu\n", line);
      line += 1ULL;
    }
    size_t written = 0U;
    while (written < block_bytes) {
      const ssize_t count = write(STDOUT_FILENO, output + written, block_bytes - written);
      if (count < 0 && errno == EINTR) {
        if (stopping) {
          return 0;
        }
        continue;
      }
      if (count <= 0) {
        return errno == EPIPE ? 0 : 4;
      }
      written += (size_t)count;
    }
  }
  return wait_for_stop();
}

int main(int argument_count, char **arguments) {
  if (signal(SIGTERM, stop) == SIG_ERR || argument_count < 2) {
    return 64;
  }
  if (strcmp(arguments[1], "numbered") == 0 && argument_count == 6) {
    return numbered_blocks(arguments[2], atoi(arguments[3]), atoi(arguments[4]),
                           atoi(arguments[5]));
  }
  if (strcmp(arguments[1], "gated") == 0 && argument_count == 4) {
    return gated_lines(arguments[2], atoi(arguments[3]));
  }
  if (strcmp(arguments[1], "marker") == 0 && argument_count == 3) {
    return marker(arguments[2]);
  }
  if (strcmp(arguments[1], "descriptors") == 0) {
    return descriptors();
  }
  if (strcmp(arguments[1], "echo") == 0) {
    return echo_input();
  }
  if (strcmp(arguments[1], "gated-echo") == 0 && argument_count == 3) {
    return gated_echo(arguments[2]);
  }
  if (strcmp(arguments[1], "close-input") == 0) {
    return close_input();
  }
  if (strcmp(arguments[1], "threads") == 0 && argument_count == 3) {
    return many_threads(arguments[2]);
  }
  if (strcmp(arguments[1], "tree") == 0 && argument_count == 3) {
    return cooperative_tree(arguments[2]);
  }
  if (strcmp(arguments[1], "escape") == 0 && argument_count == 3) {
    return escape_group(arguments[2], 0);
  }
  if (strcmp(arguments[1], "escape-stubborn") == 0 && argument_count == 3) {
    return escape_group(arguments[2], 1);
  }
  if (strcmp(arguments[1], "flood") == 0 && argument_count <= 3) {
    return flood_output(argument_count == 3 ? arguments[2] : NULL);
  }
  if (strcmp(arguments[1], "burst") == 0 && argument_count <= 3) {
    return burst_output(argument_count == 3 ? arguments[2] : NULL,
                        STDOUT_FILENO);
  }
  if (strcmp(arguments[1], "burst-error") == 0 && argument_count == 3) {
    return burst_output(arguments[2], STDERR_FILENO);
  }
  if (strcmp(arguments[1], "allocate") == 0 && argument_count == 3) {
    return allocate(arguments[2]);
  }
  if (strcmp(arguments[1], "spin") == 0) {
    return spin();
  }
  if (strcmp(arguments[1], "seatbelt") == 0 && argument_count == 7) {
    return seatbelt(arguments[2], arguments[3], arguments[4], arguments[5],
                    arguments[6]);
  }
#if defined(__linux__)
  if (strcmp(arguments[1], "breakout") == 0 && argument_count == 3) {
    return breakout(arguments[2]);
  }
  if (strcmp(arguments[1], "scoped") == 0 && argument_count == 3) {
    return scoped(arguments[2]);
  }
  if (strcmp(arguments[1], "raise-limits") == 0 && argument_count == 4) {
    return raise_limits(arguments[2], arguments[3]);
  }
  if (strcmp(arguments[1], "read-denial") == 0 && argument_count == 7) {
    return read_denial(arguments[2], arguments[3], arguments[4], arguments[5],
                       arguments[6]);
  }
  if (strcmp(arguments[1], "chmod-neighbors") == 0) {
    return chmod_neighbors();
  }
#endif
  if (strcmp(arguments[1], "fork-many") == 0 && argument_count == 3) {
    return fork_many(arguments[2]);
  }
  if (strcmp(arguments[1], "terminal-identity") == 0 &&
      argument_count == 4) {
    return terminal_identity(arguments[2], arguments[3]);
  }
  if (strcmp(arguments[1], "attachment-read") == 0) {
    return attachment_read();
  }
  if (strcmp(arguments[1], "attachment-exec") == 0 && argument_count >= 3) {
    execv(arguments[2], &arguments[2]);
    return 25;
  }
  return 65;
}
