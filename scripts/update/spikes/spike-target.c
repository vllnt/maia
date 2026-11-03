/*
 * ZU0 spike target: `spike-target connect <pathname-socket> <abstract-name>`.
 * Run through the real helper, it reports what a contained process can reach:
 *   path=<errno|ok>      connect() to a mode-0600 pathname unix socket (same uid)
 *   abstract=<errno|ok>  connect() to an abstract unix socket owned by a process
 *                        outside the target's Landlock domain
 *   fds=<n> sockets=<n>  open descriptors above 2 and how many are sockets
 * Run directly (no helper) it is the uncontained control.
 */
#define _GNU_SOURCE
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>

static const char *attempt(const struct sockaddr_un *address, socklen_t size,
                           char *text, size_t capacity) {
  const int peer = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
  if (peer < 0) {
    (void)snprintf(text, capacity, "socket-%d", errno);
    return text;
  }
  if (connect(peer, (const struct sockaddr *)address, size) == 0) {
    (void)snprintf(text, capacity, "ok");
  } else {
    (void)snprintf(text, capacity, "errno-%d(%s)", errno, strerror(errno));
  }
  (void)close(peer);
  return text;
}

int main(int count, char **arguments) {
  if (count != 4 || strcmp(arguments[1], "connect") != 0) {
    return 2;
  }
  struct sockaddr_un path;
  memset(&path, 0, sizeof(path));
  path.sun_family = AF_UNIX;
  (void)snprintf(path.sun_path, sizeof(path.sun_path), "%s", arguments[2]);
  struct sockaddr_un abstract;
  memset(&abstract, 0, sizeof(abstract));
  abstract.sun_family = AF_UNIX;
  const size_t length = strlen(arguments[3]);
  memcpy(abstract.sun_path + 1, arguments[3], length);
  char first[96];
  char second[96];
  int fds = 0;
  int sockets = 0;
  bool counted = false;
  DIR *directory = opendir("/proc/self/fd");
  if (directory != NULL) {
    for (;;) {
      errno = 0;
      struct dirent *entry = readdir(directory);
      if (entry == NULL) {
        // readdir leaves errno at zero at the end of the directory and sets it when the walk fails.
        counted = errno == 0;
        break;
      }
      const int number = (int)strtol(entry->d_name, NULL, 10);
      struct stat metadata;
      if (number > 2 && number != dirfd(directory)) {
        if (fstat(number, &metadata) != 0) {
          // An uninspectable descriptor makes the count unknown, not smaller.
          counted = false;
          break;
        }
        fds += 1;
        sockets += S_ISSOCK(metadata.st_mode) ? 1 : 0;
      }
    }
    (void)closedir(directory);
  }
  char counts[48];
  if (counted) {
    (void)snprintf(counts, sizeof(counts), "fds=%d sockets=%d", fds, sockets);
  } else {
    (void)snprintf(counts, sizeof(counts), "fds=unknown sockets=unknown");
  }
  (void)printf("path=%s\nabstract=%s\n%s\n",
               attempt(&path, sizeof(path), first, sizeof(first)),
               attempt(&abstract,
                       (socklen_t)(offsetof(struct sockaddr_un, sun_path) + 1U +
                                   length),
                       second, sizeof(second)),
               counts);
  return 0;
}
