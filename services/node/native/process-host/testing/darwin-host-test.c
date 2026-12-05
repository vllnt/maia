/*
 * Drives internals of the macOS host with no real target, one check per
 * argument. `cleanup-deadline`: a host whose deadline passed with a pipe still
 * open ends the Node's stream with a terminal frame before its cleanup frame,
 * and adds none when one was sent. `terminal-*`: the output the host reads
 * before it reports an exit is the output the terminal holds, not the input
 * the target never read. `drain-*`: a read or a write that a signal keeps
 * interrupting ends the stream with a failure, never an exit, while a shorter
 * run of interruptions changes nothing. `flush-interrupted`: a flush gives up
 * after that run and keeps its frames queued.
 *
 * A nonblocking read of waiting bytes never fails with EINTR, so the host
 * reads and writes through a scripted call that fails a set number of times.
 */
#include <errno.h>
#include <fcntl.h>
#include <sys/ioctl.h>
#include <sys/wait.h>
#include <termios.h>
#include <unistd.h>

static int interrupted_reads;
static int interrupted_writes;

static ssize_t scripted_read(int descriptor, void *bytes, size_t length) {
  if (interrupted_reads > 0) {
    interrupted_reads -= 1;
    errno = EINTR;
    return -1;
  }
  return read(descriptor, bytes, length);
}

static ssize_t scripted_write(int descriptor, const void *bytes,
                              size_t length) {
  if (interrupted_writes > 0) {
    interrupted_writes -= 1;
    errno = EINTR;
    return -1;
  }
  return write(descriptor, bytes, length);
}

#define read scripted_read
#define write scripted_write
#define main maia_host_main
#include "../common.c"
#include "../darwin.c"
#undef main
#undef write
#undef read

#define MAIA_TEST_OUTPUT_BYTES 1024U
#define MAIA_TEST_CHUNK_BYTES 256U
#define MAIA_TEST_QUEUE_BYTES (64U * 1024U)
#define MAIA_FAILED_DIAGNOSTIC_OFFSET (MAIA_FRAME_HEADER_BYTES + 6U)

static bool queued_types(const maia_outbound_queue *queue,
                         const uint16_t *types, size_t count) {
  const maia_outbound_frame *frame = queue->head;
  for (size_t index = 0U; index < count; index += 1U) {
    if (frame == NULL || frame->type != types[index]) {
      return false;
    }
    frame = frame->next;
  }
  return frame == NULL;
}

static int run_deadline(bool terminal_sent, const uint16_t *types,
                        size_t count) {
  int pipe_descriptors[2] = {-1, -1};
  maia_host *host = calloc(1U, sizeof(*host));
  if (host == NULL || pipe(pipe_descriptors) != 0) {
    free(host);
    return 1;
  }
  host->anchor_group = getpgrp();
  host->terminal_master = -1;
  host->target_stdin = -1;
  host->target_stdout = pipe_descriptors[0];
  host->target_stderr = -1;
  host->phase = MAIA_PHASE_TERMINATING;
  host->terminal_sent = terminal_sent;
  maia_evaluate_cleanup(host, 1U);
  int result = 0;
  if (!queued_types(&host->outbound, types, count) || !host->cleanup_sent ||
      host->target_stdout >= 0) {
    result = 2;
  } else if (!terminal_sent &&
             memcmp(host->outbound.head->bytes + MAIA_FAILED_DIAGNOSTIC_OFFSET,
                    "cleanup_deadline_exceeded", 25U) != 0) {
    result = 3;
  }
  maia_queue_destroy(&host->outbound);
  (void)close(pipe_descriptors[1]);
  free(host);
  return result;
}

static int check_cleanup_deadline(void) {
  /* A group of its own keeps the host from listing, or killing, its parent. */
  if (setpgid(0, 0) != 0) {
    return 1;
  }
  const uint16_t failed_then_cleanup[] = {MAIA_MESSAGE_FAILED,
                                          MAIA_MESSAGE_CLEANUP};
  const uint16_t cleanup_only[] = {MAIA_MESSAGE_CLEANUP};
  const int without_terminal = run_deadline(false, failed_then_cleanup, 2U);
  if (without_terminal != 0) {
    return 10 + without_terminal;
  }
  const int with_terminal = run_deadline(true, cleanup_only, 1U);
  return with_terminal == 0 ? 0 : 20 + with_terminal;
}

/* What the Node reads: the output bytes, and how the stream ends. */
typedef struct {
  size_t output_bytes;
  size_t exits;
  size_t failures;
  uint16_t last;
  char diagnostic[MAIA_MAX_DIAGNOSTIC_BYTES + 1U];
} stream_summary;

/* Sums what the host flushed, false on a frame it should not have sent. */
static bool summarize_stream(int descriptor, stream_summary *summary) {
  uint8_t bytes[4096];
  const ssize_t length = read(descriptor, bytes, sizeof(bytes));
  size_t offset = 0U;
  memset(summary, 0, sizeof(*summary));
  if (length < 0) {
    return errno == EAGAIN;
  }
  while (offset + MAIA_FRAME_HEADER_BYTES <= (size_t)length) {
    const uint16_t type = maia_read_u16(bytes + offset + 10U);
    const uint32_t payload = maia_read_u32(bytes + offset + 12U);
    const uint8_t *body = bytes + offset + MAIA_FRAME_HEADER_BYTES;
    if (offset + MAIA_FRAME_HEADER_BYTES + payload > (size_t)length) {
      return false;
    }
    if (type == MAIA_MESSAGE_STDOUT_DATA || type == MAIA_MESSAGE_STDERR_DATA) {
      summary->output_bytes += payload;
    } else if (type == MAIA_MESSAGE_EXIT) {
      summary->exits += 1U;
    } else if (type == MAIA_MESSAGE_FAILED && payload >= 6U &&
               6U + (size_t)maia_read_u16(body + 4U) <= payload &&
               maia_read_u16(body + 4U) <= MAIA_MAX_DIAGNOSTIC_BYTES) {
      memcpy(summary->diagnostic, body + 6U, maia_read_u16(body + 4U));
      summary->failures += 1U;
    } else {
      return false;
    }
    summary->last = type;
    offset += MAIA_FRAME_HEADER_BYTES + payload;
  }
  return offset == (size_t)length;
}

typedef struct {
  const char *name;
  /* Where the target's output sits: a terminal master, else a pipe. */
  bool terminal;
  size_t output;
  /* Terminal only: bytes the Node sent that the slave never read. */
  size_t input;
  bool close_slave;
  /* A queue that holds one chunk, so a chunk still pending blocks the next. */
  bool one_chunk_queue;
  /* The Node did not ask for the end: a full queue pauses the drain, which resumes as the Node reads. */
  bool running;
  /* Pipe only: the output sits in the target's stderr pipe, not its stdout pipe. */
  bool on_stderr;
  /* The source closes after the first turn, as a hangup or an input error closes it. */
  bool close_source;
  int interrupted_reads;
  int interrupted_writes;
  /* The diagnostic of the failure that ends the stream, NULL for an exit. */
  const char *failure;
  /* The output bytes that reach the Node before the stream ends. */
  size_t delivered;
} drain_case;

static const drain_case drain_cases[] = {
    /* The target exited while another process holds the slave open. */
    {.name = "terminal-output-held-slave",
     .terminal = true,
     .output = MAIA_TEST_OUTPUT_BYTES,
     .delivered = MAIA_TEST_OUTPUT_BYTES},
    /* The Node's input sits unread and the target wrote nothing. */
    {.name = "terminal-unread-input", .terminal = true, .input = 3U},
    /* Every process closed the slave and nothing is pending. */
    {.name = "terminal-closed-slave", .terminal = true, .close_slave = true},
    /* Seven interruptions end before the eighth attempt that reads. */
    {.name = "drain-read-interrupted-7",
     .output = MAIA_TEST_OUTPUT_BYTES,
     .interrupted_reads = 7,
     .delivered = MAIA_TEST_OUTPUT_BYTES},
    /* Eight interruptions leave the output unread: the stream cannot end. */
    {.name = "drain-read-interrupted-8",
     .output = MAIA_TEST_OUTPUT_BYTES,
     .interrupted_reads = 8,
     .failure = "output_incomplete"},
    /* One flush gives up and the drain's second flush delivers the chunk. */
    {.name = "drain-write-interrupted-8",
     .output = MAIA_TEST_OUTPUT_BYTES,
     .one_chunk_queue = true,
     .interrupted_writes = 8,
     .delivered = MAIA_TEST_OUTPUT_BYTES},
    /* Both give up: the pending chunk is all the Node gets before a failure. */
    {.name = "drain-write-interrupted-16",
     .output = MAIA_TEST_OUTPUT_BYTES,
     .one_chunk_queue = true,
     .interrupted_writes = 16,
     .failure = "output_incomplete",
     .delivered = MAIA_TEST_CHUNK_BYTES},
    /* A full queue pauses a drain nobody ended; every byte arrives, then the exit. */
    {.name = "drain-paused-resumes",
     .output = MAIA_TEST_OUTPUT_BYTES,
     .one_chunk_queue = true,
     .running = true,
     .delivered = MAIA_TEST_OUTPUT_BYTES},
    {.name = "terminal-drain-paused-resumes",
     .terminal = true,
     .output = MAIA_TEST_OUTPUT_BYTES,
     .one_chunk_queue = true,
     .running = true,
     .delivered = MAIA_TEST_OUTPUT_BYTES},
    /* The stderr leg drains like the stdout leg. */
    {.name = "drain-stderr-paused-resumes",
     .output = MAIA_TEST_OUTPUT_BYTES,
     .on_stderr = true,
     .one_chunk_queue = true,
     .running = true,
     .delivered = MAIA_TEST_OUTPUT_BYTES},
    /* A source that closes with bytes unread never ends in an exit. */
    {.name = "terminal-closed-mid-drain",
     .terminal = true,
     .output = MAIA_TEST_OUTPUT_BYTES,
     .one_chunk_queue = true,
     .running = true,
     .interrupted_writes = 16,
     .close_source = true,
     .failure = "output_incomplete",
     .delivered = MAIA_TEST_CHUNK_BYTES},
    {.name = "pipe-closed-mid-drain",
     .output = MAIA_TEST_OUTPUT_BYTES,
     .one_chunk_queue = true,
     .running = true,
     .interrupted_writes = 16,
     .close_source = true,
     .failure = "output_incomplete",
     .delivered = MAIA_TEST_CHUNK_BYTES},
};

/* A raw terminal that holds `output` bytes for the master and `input` bytes. */
static int open_terminal_source(const drain_case *check, maia_host *host,
                                int *master, int *slave) {
  struct termios modes;
  uint8_t bytes[MAIA_TEST_OUTPUT_BYTES];
  memset(bytes, 'x', sizeof(bytes));
  if (openpty(master, slave, NULL, NULL, NULL) != 0 ||
      tcgetattr(*slave, &modes) != 0) {
    return -1;
  }
  /* A raw slave echoes nothing, so unread input makes no output. */
  cfmakeraw(&modes);
  if (tcsetattr(*slave, TCSANOW, &modes) != 0 ||
      maia_set_nonblocking(*master) != 0 || maia_set_nonblocking(*slave) != 0 ||
      (check->output > 0U &&
       write(*slave, bytes, check->output) != (ssize_t)check->output) ||
      (check->input > 0U &&
       write(*master, bytes, check->input) != (ssize_t)check->input)) {
    return -1;
  }
  if (check->close_slave) {
    (void)close(*slave);
    *slave = -1;
  }
  host->terminal_master = *master;
  host->launch.interactive_terminal = true;
  return 0;
}

/* A pipe whose writer exited after leaving `output` bytes. */
static int open_pipe_source(const drain_case *check, maia_host *host,
                            int source[2]) {
  uint8_t bytes[MAIA_TEST_OUTPUT_BYTES];
  memset(bytes, 'x', sizeof(bytes));
  if (pipe(source) != 0 || maia_set_nonblocking(source[0]) != 0 ||
      write(source[1], bytes, check->output) != (ssize_t)check->output) {
    return -1;
  }
  (void)close(source[1]);
  source[1] = -1;
  host->terminal_master = -1;
  if (check->on_stderr) {
    host->target_stderr = source[0];
  } else {
    host->target_stdout = source[0];
  }
  return 0;
}

/* The host sees its target exit and reports it, as its loop does. */
static int observe_exit(maia_host *host, bool running) {
  siginfo_t status;
  const pid_t target = fork();
  if (target < 0) {
    return -1;
  }
  if (target == 0) {
    _exit(0);
  }
  /* Waits for the exit without reaping it, which the host does. */
  if (waitid(P_PID, (id_t)target, &status, WEXITED | WNOWAIT) != 0) {
    return -1;
  }
  host->target = target;
  host->phase = running ? MAIA_PHASE_RUNNING : MAIA_PHASE_TERMINATING;
  maia_observe_target_exit(host);
  return host->target_exit_observed ? 0 : -1;
}

static bool stream_matches(const stream_summary *summary,
                           const drain_case *check) {
  if (summary->output_bytes != check->delivered) {
    return false;
  }
  if (check->failure == NULL) {
    return summary->exits == 1U && summary->failures == 0U &&
           summary->last == MAIA_MESSAGE_EXIT;
  }
  return summary->exits == 0U && summary->failures == 1U &&
         summary->last == MAIA_MESSAGE_FAILED &&
         strncmp(summary->diagnostic, check->failure, strlen(check->failure)) ==
             0;
}

/*
 * The target exits with its output waiting. The Node must read that output and
 * then exactly one end: an exit, or the failure that says why it has none.
 */
static int run_drain(const drain_case *check) {
  int result = 1;
  int master = -1;
  int slave = -1;
  int source[2] = {-1, -1};
  int flushed[2] = {-1, -1};
  stream_summary summary;
  maia_host *host = calloc(1U, sizeof(*host));
  if (host == NULL || pipe(flushed) != 0 ||
      maia_set_nonblocking(flushed[0]) != 0 ||
      dup2(flushed[1], STDOUT_FILENO) != STDOUT_FILENO) {
    goto done;
  }
  host->target_stdin = -1;
  host->target_stdout = -1;
  host->target_stderr = -1;
  host->terminal_master = -1;
  host->launch.maximum_data_chunk_bytes = MAIA_TEST_CHUNK_BYTES;
  host->launch.maximum_pending_output_bytes =
      check->one_chunk_queue ? MAIA_TEST_CHUNK_BYTES : MAIA_TEST_QUEUE_BYTES;
  if ((check->terminal ? open_terminal_source(check, host, &master, &slave)
                       : open_pipe_source(check, host, source)) != 0) {
    goto done;
  }
  interrupted_reads = check->interrupted_reads;
  interrupted_writes = check->interrupted_writes;
  result = observe_exit(host, check->running) == 0 ? 0 : 2;
  interrupted_reads = 0;
  interrupted_writes = 0;
  if (result != 0) {
    goto done;
  }
  /* The Node reads between the host's turns: the drain resumes until it ends. */
  host->target = -1;
  if (check->close_source) {
    maia_close_descriptor(check->terminal ? &host->terminal_master
                                          : &host->target_stdout);
    master = check->terminal ? -1 : master;
    source[0] = check->terminal ? source[0] : -1;
  }
  for (int turn = 0; turn < 64 && host->exit_draining; turn += 1) {
    (void)maia_queue_flush(&host->outbound, STDOUT_FILENO);
    maia_advance_exit_drain(host);
  }
  if (host->exit_draining) {
    result = 6;
    goto done;
  }
  if (maia_queue_flush(&host->outbound, STDOUT_FILENO) != 1) {
    result = 3;
  } else if (!summarize_stream(flushed[0], &summary)) {
    result = 4;
  } else {
    result = stream_matches(&summary, check) ? 0 : 5;
  }
done:
  if (host != NULL) {
    maia_queue_destroy(&host->outbound);
  }
  free(host);
  for (int index = 0; index < 2; index += 1) {
    if (flushed[index] >= 0 && flushed[index] != STDOUT_FILENO) {
      (void)close(flushed[index]);
    }
    (void)close(source[index]);
  }
  (void)close(master);
  (void)close(slave);
  return result;
}

/* Seven interruptions flush; eight leave the frame queued, and a retry sends. */
static int check_flush_interrupted(void) {
  int result = 1;
  int sink[2] = {-1, -1};
  uint8_t nonce[MAIA_NONCE_BYTES];
  uint8_t payload[16];
  uint8_t bytes[4096];
  maia_outbound_queue queue;
  memset(&queue, 0, sizeof(queue));
  memset(nonce, 0, sizeof(nonce));
  memset(payload, 'x', sizeof(payload));
  if (pipe(sink) != 0 || maia_set_nonblocking(sink[0]) != 0 ||
      maia_queue_frame(&queue, MAIA_MESSAGE_STDOUT_DATA, nonce, payload,
                       sizeof(payload), true, MAIA_TEST_QUEUE_BYTES) != 0) {
    goto done;
  }
  interrupted_writes = 7;
  if (maia_queue_flush(&queue, sink[1]) != 1 || !maia_queue_empty(&queue)) {
    result = 2;
    goto done;
  }
  if (maia_queue_frame(&queue, MAIA_MESSAGE_STDOUT_DATA, nonce, payload,
                       sizeof(payload), true, MAIA_TEST_QUEUE_BYTES) != 0) {
    goto done;
  }
  interrupted_writes = 8;
  if (maia_queue_flush(&queue, sink[1]) != 0 || maia_queue_empty(&queue)) {
    result = 3;
    goto done;
  }
  interrupted_writes = 0;
  if (maia_queue_flush(&queue, sink[1]) != 1 || !maia_queue_empty(&queue)) {
    result = 4;
    goto done;
  }
  /* Both frames arrived once each. */
  result = read(sink[0], bytes, sizeof(bytes)) ==
                   (ssize_t)(2U * (MAIA_FRAME_HEADER_BYTES + sizeof(payload)))
               ? 0
               : 5;
done:
  interrupted_writes = 0;
  maia_queue_destroy(&queue);
  (void)close(sink[0]);
  (void)close(sink[1]);
  return result;
}

#define MAIA_TEST_INPUT_CHUNK_BYTES (16U * 1024U)
#define MAIA_TEST_PENDING_INPUT_BYTES (64U * 1024U)

/* Puts one STDIN_DATA frame of `fill` bytes in the parser, as a read does. */
static void parse_input_chunk(maia_host *host, uint8_t fill) {
  uint8_t *frame = host->parser.bytes + host->parser.length;
  memcpy(frame, maia_magic, sizeof(maia_magic));
  maia_write_u16(frame + 8U, MAIA_PROTOCOL_VERSION);
  maia_write_u16(frame + 10U, MAIA_MESSAGE_STDIN_DATA);
  maia_write_u32(frame + 12U, MAIA_TEST_INPUT_CHUNK_BYTES);
  memset(frame + 16U, 0, MAIA_NONCE_BYTES);
  memset(frame + MAIA_FRAME_HEADER_BYTES, fill, MAIA_TEST_INPUT_CHUNK_BYTES);
  host->parser.length += MAIA_FRAME_HEADER_BYTES + MAIA_TEST_INPUT_CHUNK_BYTES;
}

/*
 * `stdin-hold`: one read hands the host three 16 KiB chunks while 32 KiB of
 * input still waits for the target. The third has no room: the host keeps it
 * in the parser instead of failing, and takes it, whole and last, once the
 * target read the rest.
 */
static int check_stdin_hold(void) {
  int control[2] = {-1, -1};
  int target[2] = {-1, -1};
  maia_host *host = calloc(1U, sizeof(*host));
  uint8_t *pending = calloc(1U, MAIA_TEST_PENDING_INPUT_BYTES);
  int result = 0;
  /* An empty control pipe: a read finds nothing, the parser holds the frames. */
  if (host == NULL || pending == NULL || pipe(control) != 0 ||
      pipe(target) != 0 || fcntl(control[0], F_SETFL, O_NONBLOCK) != 0 ||
      dup2(control[0], STDIN_FILENO) < 0) {
    result = 1;
    goto done;
  }
  host->terminal_master = -1;
  host->target_stdin = target[1];
  host->target_stdout = -1;
  host->target_stderr = -1;
  host->phase = MAIA_PHASE_RUNNING;
  host->nonce_set = true;
  host->launch.maximum_data_chunk_bytes = MAIA_TEST_INPUT_CHUNK_BYTES;
  host->launch.maximum_pending_input_bytes = MAIA_TEST_PENDING_INPUT_BYTES;
  host->pending_input = pending;
  host->pending_input_length = MAIA_TEST_PENDING_INPUT_BYTES / 2U;
  parse_input_chunk(host, 'a');
  parse_input_chunk(host, 'b');
  parse_input_chunk(host, 'c');
  bool control_eof = false;
  bool output_eof = false;
  if (maia_read_control(host, &control_eof, &output_eof) != 0 ||
      host->terminal_sent || host->phase != MAIA_PHASE_RUNNING ||
      host->pending_input_length != MAIA_TEST_PENDING_INPUT_BYTES ||
      host->parser.length !=
          MAIA_FRAME_HEADER_BYTES + MAIA_TEST_INPUT_CHUNK_BYTES) {
    result = 2;
    goto done;
  }
  /* The target read all of it: the held chunk goes in next. */
  host->pending_input_length = 0U;
  host->pending_input_offset = 0U;
  if (maia_read_control(host, &control_eof, &output_eof) != 0 ||
      host->terminal_sent || host->parser.length != 0U ||
      host->pending_input_length != MAIA_TEST_INPUT_CHUNK_BYTES ||
      pending[0] != 'c' || pending[MAIA_TEST_INPUT_CHUNK_BYTES - 1U] != 'c') {
    result = 3;
  }
done:
  if (host != NULL) {
    maia_queue_destroy(&host->outbound);
  }
  free(pending);
  free(host);
  for (size_t index = 0U; index < 2U; index += 1U) {
    if (control[index] >= 0) {
      (void)close(control[index]);
    }
    if (target[index] >= 0) {
      (void)close(target[index]);
    }
  }
  return result;
}

int main(int argument_count, char **arguments) {
  if (argument_count != 2) {
    return 99;
  }
  if (strcmp(arguments[1], "cleanup-deadline") == 0) {
    return check_cleanup_deadline();
  }
  if (strcmp(arguments[1], "flush-interrupted") == 0) {
    return check_flush_interrupted();
  }
  if (strcmp(arguments[1], "stdin-hold") == 0) {
    return check_stdin_hold();
  }
  const size_t count = sizeof(drain_cases) / sizeof(*drain_cases);
  for (size_t index = 0U; index < count; index += 1U) {
    if (strcmp(arguments[1], drain_cases[index].name) == 0) {
      return run_drain(&drain_cases[index]);
    }
  }
  return 99;
}
