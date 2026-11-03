/*
 * ZU0 spike driver. It reuses the real Linux host driver (and so the real
 * process host) and adds two modes:
 *
 *   spike-driver hold <helper> <target> <work>
 *       The stand-in for a Node that restarts. On first run it launches one
 *       `tree` target through the helper and hands the helper's control
 *       writer and event reader to a detached holder (the only process that
 *       would survive a restart under KillMode=process); then it only waits.
 *       On a later run (the unit restarted) it finds <work>/state and only
 *       waits. The holder drains events until <work>/stop appears, then
 *       terminates the tree.
 *   spike-driver connect <helper> <target> <work> <vendor-sandbox|maia|maia-denied>
 *       Launches `spike-target` through the helper in the named filesystem
 *       mode and prints what the target saw (see spike-target.c).
 *
 * Every other argument list is the host driver's own (see its header).
 */
#define main maia_host_driver_main
#include "../../../services/node/native/process-host/testing/linux-host-driver.c"
#undef main

static bool never(const driver *state) {
  (void)state;
  return false;
}

static int write_state(const char *work, const driver *state, pid_t holder) {
  char path[600];
  (void)snprintf(path, sizeof(path), "%s/state", work);
  FILE *file = fopen(path, "w");
  if (file == NULL) {
    return -1;
  }
  (void)fprintf(file, "driver=%d\nhelper=%d\nholder=%d\n", (int)getpid(),
                (int)state->helper, (int)holder);
  return fclose(file);
}

static void run_holder(driver *state, const char *work) {
  char stop[600];
  char log[600];
  (void)snprintf(stop, sizeof(stop), "%s/stop", work);
  (void)snprintf(log, sizeof(log), "%s/holder.log", work);
  (void)setsid();
  while (!file_exists(stop)) {
    (void)pump(state, never, 200);
    /* The helper is gone: nothing is left to hold. */
    if (!process_runs((long)state->helper)) {
      break;
    }
  }
  const bool stopping = file_exists(stop);
  if (stopping) {
    (void)terminate(state);
    (void)pump(state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS);
  }
  FILE *file = fopen(log, "w");
  if (file != NULL) {
    (void)fprintf(file,
                  "stopped=%d cleaned=%d proof=%u exited=%d failed=%d "
                  "failure=%s exit_kind=%u exit_signal=%u\n",
                  stopping, state->cleaned, state->proof, state->exited,
                  state->failed, state->failure, state->exit_kind,
                  state->exit_signal);
    (void)fclose(file);
  }
  _exit(0);
}

static int mode_hold(const char *helper, const char *target, const char *work) {
  char path[600];
  (void)snprintf(path, sizeof(path), "%s/state", work);
  if (file_exists(path)) {
    for (;;) {
      pause();
    }
  }
  static driver state;
  char pids[600];
  (void)snprintf(pids, sizeof(pids), "%s/pids", work);
  const char *const arguments[] = {"tree", pids};
  if (spawn_helper(&state, helper, target) != 0 ||
      send_launch(&state, target, arguments, 2U, work, &roomy) != 0 ||
      start(&state) != 0 || wait_for_file(pids, 5000) != 0) {
    return fail("hold: launch");
  }
  const pid_t holder = fork();
  if (holder < 0) {
    return fail("hold: fork");
  }
  if (holder == 0) {
    run_holder(&state, work);
  }
  if (write_state(work, &state, holder) != 0) {
    return fail("hold: state");
  }
  /* The driver gives up its copies: only the holder keeps both ends open. */
  (void)close(state.control);
  (void)close(state.events);
  for (;;) {
    pause();
  }
}

static int mode_connect(const char *helper, const char *target,
                        const char *work, const char *filesystem) {
  if (strcmp(filesystem, "vendor-sandbox") == 0) {
    (void)setenv("DRIVER_FILESYSTEM", "vendor-sandbox", 1);
  }
  char path_socket[600];
  char name[64];
  /* `maia-denied`: Maia's rules plus a read denial on the socket's directory, as for the runtime directory. */
  const bool denied = strcmp(filesystem, "maia-denied") == 0;
  char run[600];
  (void)snprintf(run, sizeof(run), "%s/run", work);
  if (denied) {
    (void)mkdir(run, 0700);
    (void)setenv("DRIVER_DENY_READ", run, 1);
  }
  (void)snprintf(path_socket, sizeof(path_socket), "%s/control.sock", denied ? run : work);
  (void)snprintf(name, sizeof(name), "maia-zu0-%d", (int)getpid());
  /* Created by this process, outside the target's Landlock domain. */
  const int abstract = listen_abstract(name);
  const int pathname = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
  struct sockaddr_un address;
  memset(&address, 0, sizeof(address));
  address.sun_family = AF_UNIX;
  if (strlen(path_socket) >= sizeof(address.sun_path)) {
    return fail("connect: the work directory path is too long for a socket");
  }
  (void)strcpy(address.sun_path, path_socket);
  (void)unlink(path_socket);
  if (abstract < 0 || pathname < 0 ||
      bind(pathname, (const struct sockaddr *)&address, sizeof(address)) != 0 ||
      chmod(path_socket, 0600) != 0 || listen(pathname, 4) != 0) {
    return fail("connect: listeners");
  }
  /* Deliberately inherited without CLOEXEC: the leak test (see spike-target). */
  const int leaked = dup(pathname);
  (void)leaked;
  static driver state;
  const char *const arguments[] = {"connect", path_socket, name};
  if (spawn_helper(&state, helper, target) != 0 ||
      send_launch(&state, target, arguments, 3U, work, &roomy) != 0 ||
      start(&state) != 0 ||
      pump(&state, is_cleaned, DRIVER_TIMEOUT_MILLISECONDS) != 0) {
    return fail("connect: run");
  }
  (void)printf("filesystem=%s\n%s", filesystem, state.stdout_text);
  return finish(&state, 0);
}

int main(int argument_count, char **arguments) {
  if (argument_count == 5 && strcmp(arguments[1], "hold") == 0) {
    return mode_hold(arguments[2], arguments[3], arguments[4]);
  }
  if (argument_count == 6 && strcmp(arguments[1], "connect") == 0) {
    return mode_connect(arguments[2], arguments[3], arguments[4], arguments[5]);
  }
  return maia_host_driver_main(argument_count, arguments);
}
