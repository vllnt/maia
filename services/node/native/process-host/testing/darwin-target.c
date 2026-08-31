#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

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
  (void)write(STDOUT_FILENO, "stdout\n", 7U);
  (void)write(STDERR_FILENO, "stderr\n", 7U);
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
    (void)write(grandchild_pipe[1], &grandchild, sizeof(grandchild));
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

static int flood_output(void) {
  char output[16384];
  memset(output, 'x', sizeof(output));
  while (!stopping) {
    const ssize_t written = write(STDOUT_FILENO, output, sizeof(output));
    if (written < 0 && errno != EINTR) {
      return errno == EPIPE ? 0 : 13;
    }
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
  memset(credential, 0, sizeof(credential));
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


int main(int argument_count, char **arguments) {
  if (signal(SIGTERM, stop) == SIG_ERR || argument_count < 2) {
    return 64;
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
  if (strcmp(arguments[1], "tree") == 0 && argument_count == 3) {
    return cooperative_tree(arguments[2]);
  }
  if (strcmp(arguments[1], "escape") == 0 && argument_count == 3) {
    return escape_group(arguments[2], 0);
  }
  if (strcmp(arguments[1], "escape-stubborn") == 0 && argument_count == 3) {
    return escape_group(arguments[2], 1);
  }
  if (strcmp(arguments[1], "flood") == 0) {
    return flood_output();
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
