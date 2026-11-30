#ifndef MAIA_PROCESS_HOST_PROTOCOL_H
#define MAIA_PROCESS_HOST_PROTOCOL_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define MAIA_PROTOCOL_VERSION 3U
#define MAIA_INVOCATION_ATTACHMENT_HELPER_FD 5
#define MAIA_INVOCATION_ATTACHMENT_TARGET_FD 3
#define MAIA_FRAME_HEADER_BYTES 48U
#define MAIA_NONCE_BYTES 32U
#define MAIA_INVOCATION_ATTACHMENT_BYTES 32U
#define MAIA_MAX_PAYLOAD_BYTES (256U * 1024U)
#define MAIA_MAX_LEGACY_DATA_BYTES (16U * 1024U)
#define MAIA_MAX_DATA_BYTES (32U * 1024U)
#define MAIA_MAX_DIAGNOSTIC_BYTES 1024U
#define MAIA_MAX_ARGUMENTS 128U
#define MAIA_MAX_ARGUMENT_BYTES (64U * 1024U)
#define MAIA_MAX_ARGUMENT_ITEM_BYTES (16U * 1024U)
#define MAIA_MAX_ENVIRONMENT_ENTRIES 64U
#define MAIA_MAX_ENVIRONMENT_BYTES (64U * 1024U)
#define MAIA_MAX_ENVIRONMENT_KEY_BYTES 256U
#define MAIA_MAX_PATH_BYTES 4096U
#define MAIA_MAX_PENDING_INPUT_BYTES (64U * 1024U)
#define MAIA_MAX_PENDING_OUTPUT_BYTES (256U * 1024U)
#define MAIA_MAX_PENDING_OUTPUT_CHUNKS 256U
/*
 * What a helper under a lease keeps of the output a Node already took, for the
 * Node that attaches next: a reader that last read before an update goes on
 * from its cursor after it. The bounds are the kept output's own, so output no
 * Node has taken never costs a kept chunk. What a reader falls behind by is
 * what the old Node takes after the reader's last read; with no Node attached
 * only the pending budget fills and the program waits. During an update the
 * old Node runs on through the install, whose limit is 10 minutes. 4,096
 * chunks are 13 minutes of a program that writes 5 chunks a second (a line
 * every 200 ms), which covers that. 1 MiB is 256 bytes for each of those
 * chunks.
 */
#define MAIA_MAX_KEPT_OUTPUT_BYTES (1024U * 1024U)
#define MAIA_MAX_KEPT_OUTPUT_CHUNKS 4096U
/*
 * The host stops reading a full output queue, so the target's own pipe holds
 * its output back. A queue that makes no write progress for this long means the
 * Node does not read: the host reports a failure and ends the tree. One value
 * for every platform; a test build shortens it with a compile flag, and no
 * environment variable changes it.
 */
#ifdef MAIA_TEST_OUTPUT_STALL_MILLISECONDS
#define MAIA_OUTPUT_STALL_MILLISECONDS MAIA_TEST_OUTPUT_STALL_MILLISECONDS
#else
#define MAIA_OUTPUT_STALL_MILLISECONDS 30000ULL
#endif
#define MAIA_MAX_CONTROL_MESSAGES 4096U
#define MAIA_MAX_CONTROL_QUEUE_BYTES (64U * 1024U)
#define MAIA_MAX_PROCESSES 1024U
#define MAIA_MAX_MEMORY_BYTES (64ULL * 1024ULL * 1024ULL * 1024ULL)
#define MAIA_MAX_CPU_MILLISECONDS (30ULL * 24ULL * 60ULL * 60ULL * 1000ULL)
#define MAIA_MAX_WALL_MILLISECONDS (7ULL * 24ULL * 60ULL * 60ULL * 1000ULL)

#define MAIA_MESSAGE_LAUNCH 0x0001U
#define MAIA_MESSAGE_START 0x0002U
#define MAIA_MESSAGE_STDIN_DATA 0x0003U
#define MAIA_MESSAGE_STDIN_CLOSE 0x0004U
#define MAIA_MESSAGE_TERMINATE 0x0005U
#define MAIA_MESSAGE_TERMINAL_CLOSE 0x0006U
#define MAIA_MESSAGE_TERMINAL_RESIZE 0x0007U
#define MAIA_MESSAGE_TERMINAL_SIGNAL 0x0008U
#define MAIA_MESSAGE_TERMINAL_WRITE 0x0009U
/* Linux only: arms the lease (u32 lease_ms, 32-byte token) before START. */
#define MAIA_MESSAGE_LEASE 0x000AU
/* First frame of a reconnect: the launch nonce header plus the lease token. */
#define MAIA_MESSAGE_ATTACH 0x000BU
/*
 * Same frame as ATTACH, asking for the replay of the output a Node may not have
 * read. A helper that does not know it closes the connection without an
 * answer, as it does for any frame it refuses, and the Node attaches again
 * with ATTACH.
 */
#define MAIA_MESSAGE_ATTACH_REPLAY 0x000CU
#define MAIA_MESSAGE_PREPARED 0x8001U
#define MAIA_MESSAGE_STARTED 0x8002U
#define MAIA_MESSAGE_STDOUT_DATA 0x8003U
#define MAIA_MESSAGE_STDERR_DATA 0x8004U
#define MAIA_MESSAGE_SNAPSHOT 0x8005U
#define MAIA_MESSAGE_EXIT 0x8006U
#define MAIA_MESSAGE_FAILED 0x8007U
#define MAIA_MESSAGE_CLEANUP 0x8008U
#define MAIA_MESSAGE_TERMINAL_ACKNOWLEDGED 0x8009U
/* Answers a valid ATTACH: u64 stdout bytes and u64 stderr bytes already sent. */
#define MAIA_MESSAGE_ATTACHED 0x800AU
/*
 * Answers a valid ATTACH_REPLAY: the two counters of ATTACHED, a u64 index of
 * the first data frame that follows on this connection, and one flags byte.
 * The replay and then the queue follow, whole frames in the order they were
 * queued.
 */
#define MAIA_MESSAGE_ATTACHED_REPLAY 0x800BU

/*
 * The lease: how long a helper keeps its tree after the control connection
 * closes, waiting for a reconnect with the token. The Node picks the length
 * (recommended default 10 minutes); the helper enforces these bounds.
 */
#define MAIA_LEASE_TOKEN_BYTES 32U
#define MAIA_LEASE_PAYLOAD_BYTES (4U + MAIA_LEASE_TOKEN_BYTES)
#define MAIA_LEASE_MIN_MILLISECONDS 1000U
#define MAIA_LEASE_MAX_MILLISECONDS 3600000U
#define MAIA_ATTACH_PAYLOAD_BYTES MAIA_LEASE_TOKEN_BYTES
#define MAIA_ATTACH_FRAME_BYTES                                                \
  (MAIA_FRAME_HEADER_BYTES + MAIA_ATTACH_PAYLOAD_BYTES)
#define MAIA_ATTACHED_PAYLOAD_BYTES 16U
#define MAIA_ATTACHED_REPLAY_PAYLOAD_BYTES 25U
/*
 * Set in the flags of ATTACHED_REPLAY when the frame indexes are the cursors
 * every Node numbered the output with. Clear once an ATTACH without replay was
 * taken: that Node numbered by bytes, so the indexes mean nothing to the next.
 */
#define MAIA_ATTACHED_REPLAY_STABLE 1U
/* A reconnecting peer has this long to send its whole ATTACH frame. */
#define MAIA_ATTACH_HANDSHAKE_MILLISECONDS 1000ULL
/* The abstract socket name: this prefix plus 64 hex digits of sha256(token). */
#define MAIA_LEASE_SOCKET_PREFIX "maia-process-host/"

#define MAIA_TARGET_DARWIN_ARM64 1U
#define MAIA_TARGET_LINUX_ARM64 2U
#define MAIA_TARGET_LINUX_X64 3U
#define MAIA_TARGET_WIN32_X64 4U
#define MAIA_TIER_HARD_CONTAINMENT 1U
#define MAIA_TIER_VOUCHED_RUNTIME 2U
#define MAIA_TIER_COOPERATIVE_MULTI_PGID 3U
#define MAIA_TIER_LOCAL_USER_INTERACTIVE_TERMINAL 4U
#define MAIA_TIER_COOPERATIVE_PI_RPC_CONVERSATION 5U

#define MAIA_CAP_TARGET_CPU_LIMIT (1ULL << 0U)
#define MAIA_CAP_TARGET_MEMORY_LIMIT (1ULL << 1U)
#define MAIA_CAP_TARGET_PROCESS_LIMIT (1ULL << 2U)
#define MAIA_CAP_TARGET_WALL_LIMIT (1ULL << 3U)
#define MAIA_CAP_TARGET_CPU_METRIC (1ULL << 4U)
#define MAIA_CAP_TARGET_MEMORY_METRIC (1ULL << 5U)
#define MAIA_CAP_TARGET_RSS_METRIC (1ULL << 6U)
#define MAIA_CAP_TARGET_PEAK_RSS_METRIC (1ULL << 7U)
#define MAIA_CAP_TARGET_PROCESS_METRIC (1ULL << 8U)
#define MAIA_CAP_TARGET_FD_METRIC (1ULL << 9U)
#define MAIA_CAP_TARGET_IO_READ_METRIC (1ULL << 10U)
#define MAIA_CAP_TARGET_IO_WRITE_METRIC (1ULL << 11U)
#define MAIA_CAP_TARGET_WALL_METRIC (1ULL << 12U)
#define MAIA_CAP_SURVIVOR_CLEANUP (1ULL << 13U)
#define MAIA_CAP_HOST_CPU_METRIC (1ULL << 14U)
#define MAIA_CAP_HOST_MEMORY_METRIC (1ULL << 15U)
#define MAIA_CAP_HOST_RSS_METRIC (1ULL << 16U)
#define MAIA_CAP_HOST_PEAK_RSS_METRIC (1ULL << 17U)
#define MAIA_CAP_HOST_PROCESS_METRIC (1ULL << 18U)
#define MAIA_CAP_HOST_FD_METRIC (1ULL << 19U)
#define MAIA_CAP_HOST_IO_READ_METRIC (1ULL << 20U)
#define MAIA_CAP_HOST_IO_WRITE_METRIC (1ULL << 21U)
#define MAIA_CAP_HOST_WALL_METRIC (1ULL << 22U)

#define MAIA_DARWIN_CAPABILITY_BITMAP                                          \
  (MAIA_CAP_TARGET_WALL_LIMIT | MAIA_CAP_TARGET_CPU_METRIC |                   \
   MAIA_CAP_TARGET_MEMORY_METRIC | MAIA_CAP_TARGET_RSS_METRIC |                \
   MAIA_CAP_TARGET_PEAK_RSS_METRIC | MAIA_CAP_TARGET_PROCESS_METRIC |          \
   MAIA_CAP_TARGET_FD_METRIC | MAIA_CAP_TARGET_IO_READ_METRIC |                \
   MAIA_CAP_TARGET_IO_WRITE_METRIC | MAIA_CAP_TARGET_WALL_METRIC |             \
   MAIA_CAP_HOST_CPU_METRIC | MAIA_CAP_HOST_MEMORY_METRIC |                    \
   MAIA_CAP_HOST_RSS_METRIC | MAIA_CAP_HOST_PEAK_RSS_METRIC |                  \
   MAIA_CAP_HOST_PROCESS_METRIC | MAIA_CAP_HOST_FD_METRIC |                    \
   MAIA_CAP_HOST_IO_READ_METRIC | MAIA_CAP_HOST_IO_WRITE_METRIC |              \
   MAIA_CAP_HOST_WALL_METRIC)

#define MAIA_WINDOWS_CAPABILITY_BITMAP                                         \
  (MAIA_CAP_TARGET_CPU_LIMIT | MAIA_CAP_TARGET_MEMORY_LIMIT |                  \
   MAIA_CAP_TARGET_PROCESS_LIMIT | MAIA_CAP_TARGET_WALL_LIMIT |                \
   MAIA_CAP_TARGET_CPU_METRIC | MAIA_CAP_TARGET_MEMORY_METRIC |                \
   MAIA_CAP_TARGET_PROCESS_METRIC | MAIA_CAP_TARGET_IO_READ_METRIC |           \
   MAIA_CAP_TARGET_IO_WRITE_METRIC | MAIA_CAP_TARGET_WALL_METRIC |             \
   MAIA_CAP_SURVIVOR_CLEANUP | MAIA_CAP_HOST_CPU_METRIC |                      \
   MAIA_CAP_HOST_MEMORY_METRIC | MAIA_CAP_HOST_RSS_METRIC |                    \
   MAIA_CAP_HOST_PEAK_RSS_METRIC | MAIA_CAP_HOST_PROCESS_METRIC |              \
   MAIA_CAP_HOST_FD_METRIC | MAIA_CAP_HOST_IO_READ_METRIC |                    \
   MAIA_CAP_HOST_IO_WRITE_METRIC | MAIA_CAP_HOST_WALL_METRIC)

/* cgroup v2 enforces every target limit; the helper's own metrics come from procfs. */
#define MAIA_LINUX_CAPABILITY_BITMAP                                           \
  (MAIA_CAP_TARGET_CPU_LIMIT | MAIA_CAP_TARGET_MEMORY_LIMIT |                  \
   MAIA_CAP_TARGET_PROCESS_LIMIT | MAIA_CAP_TARGET_WALL_LIMIT |                \
   MAIA_CAP_TARGET_CPU_METRIC | MAIA_CAP_TARGET_MEMORY_METRIC |                \
   MAIA_CAP_TARGET_PROCESS_METRIC | MAIA_CAP_TARGET_WALL_METRIC |              \
   MAIA_CAP_SURVIVOR_CLEANUP | MAIA_CAP_HOST_CPU_METRIC |                      \
   MAIA_CAP_HOST_MEMORY_METRIC | MAIA_CAP_HOST_RSS_METRIC |                    \
   MAIA_CAP_HOST_PEAK_RSS_METRIC | MAIA_CAP_HOST_PROCESS_METRIC |              \
   MAIA_CAP_HOST_FD_METRIC | MAIA_CAP_HOST_IO_READ_METRIC |                    \
   MAIA_CAP_HOST_IO_WRITE_METRIC | MAIA_CAP_HOST_WALL_METRIC)

/*
 * A person's Terminal on Linux (tier 4): the tree cgroup still counts and ends
 * it, but it runs with the person's authority, so only the wall limit holds.
 */
#define MAIA_LINUX_TERMINAL_CAPABILITY_BITMAP                                  \
  (MAIA_LINUX_CAPABILITY_BITMAP &                                              \
   ~(MAIA_CAP_TARGET_CPU_LIMIT | MAIA_CAP_TARGET_MEMORY_LIMIT |                \
     MAIA_CAP_TARGET_PROCESS_LIMIT | MAIA_CAP_SURVIVOR_CLEANUP))

typedef struct {
  uint16_t type;
  uint32_t payload_length;
  uint8_t nonce[MAIA_NONCE_BYTES];
  const uint8_t *payload;
} maia_frame;

typedef struct {
  uint8_t bytes[MAIA_FRAME_HEADER_BYTES + MAIA_MAX_PAYLOAD_BYTES];
  size_t length;
} maia_frame_parser;

typedef struct maia_outbound_frame {
  uint8_t *bytes;
  size_t length;
  size_t offset;
  size_t data_bytes;
  /* Position of a data frame in queue order, both streams together. */
  uint64_t index;
  uint16_t type;
  bool data;
  /* Written whole once already: a replayed frame the counters have taken. */
  bool sent;
  struct maia_outbound_frame *next;
} maia_outbound_frame;

typedef struct {
  maia_outbound_frame *head;
  maia_outbound_frame *tail;
  size_t control_bytes;
  size_t data_bytes;
  size_t data_chunks;
  uint64_t written_bytes;
  /* Data bytes of each stream whose frames were written whole to a Node. */
  uint64_t stdout_sent_bytes;
  uint64_t stderr_sent_bytes;
  /* Index the next data frame takes. */
  uint64_t next_index;
  /*
   * Data frames written whole stay here while `retain` is set, oldest first,
   * so a Node that attaches later can read what the last one may have missed.
   * They have bounds of their own (MAIA_MAX_KEPT_OUTPUT_BYTES and
   * MAIA_MAX_KEPT_OUTPUT_CHUNKS): the oldest go first when a frame written
   * whole passes them, and an unsent frame never takes their room.
   */
  maia_outbound_frame *replay_head;
  maia_outbound_frame *replay_tail;
  size_t replay_bytes;
  size_t replay_chunks;
  bool retain;
} maia_outbound_queue;

typedef struct {
  char **arguments;
  uint16_t argument_count;
  char **environment;
  uint16_t environment_count;
  char *executable;
  char *working_directory;
  uint64_t maximum_cpu_milliseconds;
  uint64_t maximum_memory_bytes;
  uint32_t maximum_process_count;
  uint64_t maximum_wall_milliseconds;
  uint32_t maximum_data_chunk_bytes;
  uint32_t maximum_pending_input_bytes;
  uint32_t maximum_pending_output_bytes;
  bool pipe_standard_input;
  bool invocation_attachment;
  bool interactive_terminal;
  char *terminal_id;
  uint16_t terminal_generation;
  uint32_t terminal_native_operation_sequence;
  uint16_t terminal_columns;
  uint16_t terminal_rows;
} maia_launch;

uint16_t maia_read_u16(const uint8_t *bytes);
uint32_t maia_read_u32(const uint8_t *bytes);
uint64_t maia_read_u64(const uint8_t *bytes);
void maia_write_u16(uint8_t *bytes, uint16_t value);
void maia_write_u32(uint8_t *bytes, uint32_t value);
void maia_write_u64(uint8_t *bytes, uint64_t value);

int maia_parser_append(maia_frame_parser *parser, const uint8_t *bytes,
                       size_t length);
int maia_parser_next(maia_frame_parser *parser, maia_frame *frame);
void maia_parser_consume(maia_frame_parser *parser, const maia_frame *frame);

int maia_queue_frame(maia_outbound_queue *queue, uint16_t type,
                     const uint8_t nonce[MAIA_NONCE_BYTES],
                     const uint8_t *payload, uint32_t payload_length, bool data,
                     uint32_t maximum_data_bytes);
const uint8_t *maia_queue_head(const maia_outbound_queue *queue,
                               size_t *length);
int maia_queue_advance(maia_outbound_queue *queue, size_t length);
/* Send the head frame again, whole: its partial write went to a connection now gone. */
void maia_queue_restart_head(maia_outbound_queue *queue);
/*
 * Index of the first data frame a Node attaching now is sent: the oldest kept
 * one, else the oldest unsent one, else the next frame to come.
 */
uint64_t maia_queue_replay_first(const maia_outbound_queue *queue);
/*
 * Puts the kept frames back in front of the unsent ones, so the next flush
 * sends them whole, oldest first. The totals of kept and unsent output do not
 * change.
 */
void maia_queue_replay(maia_outbound_queue *queue);
/*
 * Drops the kept frames, and the replayed frames still unsent, and stops
 * keeping: for a Node that numbers the output by bytes and wants no replay.
 */
void maia_queue_release_replay(maia_outbound_queue *queue);
int maia_queue_cancel_unwritten_type(maia_outbound_queue *queue,
                                     uint16_t type);
void maia_queue_destroy(maia_outbound_queue *queue);
bool maia_queue_empty(const maia_outbound_queue *queue);
/* The data bytes the queue takes now: none once it holds the most chunks. */
size_t maia_queue_data_room(const maia_outbound_queue *queue,
                            uint32_t maximum_data_bytes);

/* How long a full queue has gone without a byte written to the Node. */
typedef struct {
  uint64_t since_milliseconds;
  uint64_t written_bytes;
} maia_output_stall;
/*
 * Call once a loop turn. `blocked` says the queue holds output back from the
 * target. True once the queue has stayed blocked for the stall limit with no
 * write progress; any progress, or a queue with room, restarts the count.
 */
bool maia_output_stalled(maia_output_stall *stall,
                         const maia_outbound_queue *queue, bool blocked,
                         uint64_t now_milliseconds);

#if !defined(_WIN32)
int maia_set_nonblocking(int descriptor);
int maia_parser_read(maia_frame_parser *parser, int descriptor, bool *eof);
int maia_queue_cancel_unwritten_type_or_close(maia_outbound_queue *queue,
                                              uint16_t type,
                                              int descriptor);
int maia_queue_flush(maia_outbound_queue *queue, int descriptor);

typedef enum {
  MAIA_DRAIN_COMPLETE,
  MAIA_DRAIN_BLOCKED,
  MAIA_DRAIN_INCOMPLETE,
} maia_drain_result;
/*
 * The bytes `descriptor` holds now, which an exit drain moves into the queue.
 * A macOS terminal master counts the output it holds with TIOCOUTQ
 * (`terminal`), where a pipe, and a Linux terminal master, use FIONREAD.
 */
int maia_pending_output(int descriptor, bool terminal, size_t *bytes);
/*
 * Queues up to `*remaining` of the bytes `descriptor` holds as data frames of
 * `type`, as the queue has room, and lowers `*remaining` by what it queued.
 * It reads no more than the snapshot found: output written later is for the
 * caller to cut off. COMPLETE means nothing remains, BLOCKED that the queue
 * is full (the caller flushes and calls again), INCOMPLETE that a read failed.
 */
maia_drain_result maia_drain_step(maia_outbound_queue *queue,
                                  const uint8_t nonce[MAIA_NONCE_BYTES],
                                  const maia_launch *launch, int descriptor,
                                  uint16_t type, size_t *remaining);
#endif

int maia_parse_launch(const uint8_t *payload, size_t payload_length,
                      uint16_t expected_target, uint16_t expected_tier,
                      maia_launch *launch);
void maia_launch_destroy(maia_launch *launch);
/*
 * Checks a whole ATTACH or ATTACH_REPLAY frame (`MAIA_ATTACH_FRAME_BYTES`
 * bytes) against the launch nonce and the lease token. Both compares run to the
 * end and take the same time whatever differs. Returns the frame type when the
 * frame is valid, 0 otherwise.
 */
int maia_attach_valid(const uint8_t frame[MAIA_ATTACH_FRAME_BYTES],
                      const uint8_t nonce[MAIA_NONCE_BYTES],
                      const uint8_t token[MAIA_LEASE_TOKEN_BYTES]);
int maia_prepared_receipt(const uint8_t nonce[MAIA_NONCE_BYTES],
                          const uint8_t *payload, size_t payload_length,
                          uint8_t output[MAIA_NONCE_BYTES]);
int maia_sha256(const uint8_t *bytes, size_t length,
                uint8_t output[MAIA_NONCE_BYTES]);

#endif
