#include "protocol.h"

#include <stdlib.h>
#include <string.h>

#if defined(_WIN32)
#define WIN32_LEAN_AND_MEAN
#include <bcrypt.h>
#include <windows.h>
#else
#if defined(__APPLE__)
#include <CommonCrypto/CommonDigest.h>
#else
#include "sha256.h"
#endif
#include <errno.h>
#include <fcntl.h>
#include <sys/ioctl.h>
#include <unistd.h>
#endif

static const uint8_t maia_magic[8] = {'M', 'A', 'I', 'A', 'P', 'H', '0', '3'};
static const uint8_t maia_receipt_domain[] = "maia.process-host/v3/prepared\0";

uint16_t maia_read_u16(const uint8_t *bytes) {
  return (uint16_t)(((uint16_t)bytes[0] << 8U) | (uint16_t)bytes[1]);
}

uint32_t maia_read_u32(const uint8_t *bytes) {
  return ((uint32_t)bytes[0] << 24U) | ((uint32_t)bytes[1] << 16U) |
         ((uint32_t)bytes[2] << 8U) | (uint32_t)bytes[3];
}

uint64_t maia_read_u64(const uint8_t *bytes) {
  uint64_t value = 0U;
  for (size_t index = 0U; index < 8U; index += 1U) {
    value = (value << 8U) | (uint64_t)bytes[index];
  }
  return value;
}

void maia_write_u16(uint8_t *bytes, uint16_t value) {
  bytes[0] = (uint8_t)(value >> 8U);
  bytes[1] = (uint8_t)value;
}

void maia_write_u32(uint8_t *bytes, uint32_t value) {
  bytes[0] = (uint8_t)(value >> 24U);
  bytes[1] = (uint8_t)(value >> 16U);
  bytes[2] = (uint8_t)(value >> 8U);
  bytes[3] = (uint8_t)value;
}

void maia_write_u64(uint8_t *bytes, uint64_t value) {
  for (size_t index = 0U; index < 8U; index += 1U) {
    bytes[7U - index] = (uint8_t)value;
    value >>= 8U;
  }
}

int maia_parser_append(maia_frame_parser *parser, const uint8_t *bytes,
                       size_t length) {
  if (length > sizeof(parser->bytes) - parser->length) {
    return -1;
  }
  if (length > 0U) {
    memcpy(parser->bytes + parser->length, bytes, length);
    parser->length += length;
  }
  return 0;
}

#if !defined(_WIN32)
int maia_set_nonblocking(int descriptor) {
  const int flags = fcntl(descriptor, F_GETFL);
  return flags < 0 ? -1 : fcntl(descriptor, F_SETFL, flags | O_NONBLOCK);
}

int maia_queue_cancel_unwritten_type_or_close(maia_outbound_queue *queue,
                                              uint16_t type,
                                              int descriptor) {
  const int cancelled = maia_queue_cancel_unwritten_type(queue, type);
  if (cancelled != 1) {
    (void)close(descriptor);
  }
  return cancelled;
}

int maia_parser_read(maia_frame_parser *parser, int descriptor, bool *eof) {
  *eof = false;
  if (parser->length == sizeof(parser->bytes)) {
    return -1;
  }
  const ssize_t result = read(descriptor, parser->bytes + parser->length,
                              sizeof(parser->bytes) - parser->length);
  if (result > 0) {
    parser->length += (size_t)result;
    return 1;
  }
  if (result == 0) {
    *eof = true;
    return 0;
  }
  return errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR ? 0 : -1;
}
#endif

static bool maia_node_message_type(uint16_t type) {
  return type == MAIA_MESSAGE_LAUNCH || type == MAIA_MESSAGE_START ||
         type == MAIA_MESSAGE_STDIN_DATA || type == MAIA_MESSAGE_STDIN_CLOSE ||
         type == MAIA_MESSAGE_TERMINATE ||
         type == MAIA_MESSAGE_TERMINAL_CLOSE ||
         type == MAIA_MESSAGE_TERMINAL_RESIZE ||
         type == MAIA_MESSAGE_TERMINAL_SIGNAL ||
         type == MAIA_MESSAGE_TERMINAL_WRITE || type == MAIA_MESSAGE_LEASE;
}

/*
 * ATTACH and ATTACH_REPLAY are never Node messages: only the Linux helper's
 * accept path reads them.
 */
int maia_attach_valid(const uint8_t frame[MAIA_ATTACH_FRAME_BYTES],
                      const uint8_t nonce[MAIA_NONCE_BYTES],
                      const uint8_t token[MAIA_LEASE_TOKEN_BYTES]) {
  uint32_t difference = 0U;
  const uint16_t type = maia_read_u16(frame + 10U);
  for (size_t index = 0U; index < sizeof(maia_magic); index += 1U) {
    difference |= (uint32_t)(frame[index] ^ maia_magic[index]);
  }
  difference |= (uint32_t)maia_read_u16(frame + 8U) ^ MAIA_PROTOCOL_VERSION;
  difference |= type == MAIA_MESSAGE_ATTACH || type == MAIA_MESSAGE_ATTACH_REPLAY
                    ? 0U
                    : 1U;
  difference |= maia_read_u32(frame + 12U) ^ MAIA_ATTACH_PAYLOAD_BYTES;
  for (size_t index = 0U; index < MAIA_NONCE_BYTES; index += 1U) {
    difference |= (uint32_t)(frame[16U + index] ^ nonce[index]);
  }
  for (size_t index = 0U; index < MAIA_LEASE_TOKEN_BYTES; index += 1U) {
    difference |=
        (uint32_t)(frame[MAIA_FRAME_HEADER_BYTES + index] ^ token[index]);
  }
  return difference == 0U ? (int)type : 0;
}

int maia_parser_next(maia_frame_parser *parser, maia_frame *frame) {
  if (parser->length < MAIA_FRAME_HEADER_BYTES) {
    return 0;
  }
  if (memcmp(parser->bytes, maia_magic, sizeof(maia_magic)) != 0 ||
      maia_read_u16(parser->bytes + 8U) != MAIA_PROTOCOL_VERSION) {
    return -1;
  }
  const uint16_t type = maia_read_u16(parser->bytes + 10U);
  const uint32_t length = maia_read_u32(parser->bytes + 12U);
  if (!maia_node_message_type(type) || length > MAIA_MAX_PAYLOAD_BYTES) {
    return -1;
  }
  const size_t frame_length = MAIA_FRAME_HEADER_BYTES + (size_t)length;
  if (parser->length < frame_length) {
    return 0;
  }
  frame->type = type;
  frame->payload_length = length;
  memcpy(frame->nonce, parser->bytes + 16U, MAIA_NONCE_BYTES);
  frame->payload = parser->bytes + MAIA_FRAME_HEADER_BYTES;
  return 1;
}

void maia_parser_consume(maia_frame_parser *parser, const maia_frame *frame) {
  const size_t consumed =
      MAIA_FRAME_HEADER_BYTES + (size_t)frame->payload_length;
  parser->length -= consumed;
  if (parser->length > 0U) {
    memmove(parser->bytes, parser->bytes + consumed, parser->length);
  }
}

static void maia_queue_drop_kept_head(maia_outbound_queue *queue) {
  maia_outbound_frame *frame = queue->replay_head;
  queue->replay_head = frame->next;
  if (queue->replay_head == NULL) {
    queue->replay_tail = NULL;
  }
  queue->replay_bytes -= frame->data_bytes;
  queue->replay_chunks -= 1U;
  free(frame->bytes);
  free(frame);
}

int maia_queue_frame(maia_outbound_queue *queue, uint16_t type,
                     const uint8_t nonce[MAIA_NONCE_BYTES],
                     const uint8_t *payload, uint32_t payload_length, bool data,
                     uint32_t maximum_data_bytes) {
  if (payload_length > MAIA_MAX_PAYLOAD_BYTES ||
      (data &&
       (payload_length == 0U || payload_length > MAIA_MAX_DATA_BYTES)) ||
      (data && (queue->data_chunks >= MAIA_MAX_PENDING_OUTPUT_CHUNKS ||
                queue->data_bytes + payload_length > maximum_data_bytes)) ||
      (!data &&
       queue->control_bytes + MAIA_FRAME_HEADER_BYTES + payload_length >
           MAIA_MAX_CONTROL_QUEUE_BYTES)) {
    return -1;
  }
  const size_t length = MAIA_FRAME_HEADER_BYTES + (size_t)payload_length;
  maia_outbound_frame *frame = calloc(1U, sizeof(*frame));
  if (frame == NULL) {
    return -1;
  }
  frame->bytes = malloc(length);
  if (frame->bytes == NULL) {
    free(frame);
    return -1;
  }
  memcpy(frame->bytes, maia_magic, sizeof(maia_magic));
  maia_write_u16(frame->bytes + 8U, MAIA_PROTOCOL_VERSION);
  maia_write_u16(frame->bytes + 10U, type);
  maia_write_u32(frame->bytes + 12U, payload_length);
  memcpy(frame->bytes + 16U, nonce, MAIA_NONCE_BYTES);
  if (payload_length > 0U) {
    memcpy(frame->bytes + MAIA_FRAME_HEADER_BYTES, payload, payload_length);
  }
  frame->length = length;
  frame->type = type;
  frame->data = data;
  frame->data_bytes = data ? payload_length : 0U;
  if (data) {
    frame->index = queue->next_index;
    queue->next_index += 1U;
    /* Output the Node has taken yields to output it has not. */
    while (queue->replay_head != NULL &&
           (queue->replay_bytes + queue->data_bytes + payload_length >
                maximum_data_bytes ||
            queue->replay_chunks + queue->data_chunks + 1U >
                MAIA_MAX_PENDING_OUTPUT_CHUNKS)) {
      maia_queue_drop_kept_head(queue);
    }
  }
  if (queue->tail == NULL) {
    queue->head = frame;
  } else {
    queue->tail->next = frame;
  }
  queue->tail = frame;
  if (data) {
    queue->data_bytes += payload_length;
    queue->data_chunks += 1U;
  } else {
    queue->control_bytes += length;
  }
  return 0;
}

static void maia_queue_remove_head(maia_outbound_queue *queue) {
  maia_outbound_frame *frame = queue->head;
  queue->head = frame->next;
  if (queue->head == NULL) {
    queue->tail = NULL;
  }
  if (frame->data) {
    queue->data_bytes -= frame->data_bytes;
    queue->data_chunks -= 1U;
  } else {
    queue->control_bytes -= frame->length;
  }
  free(frame->bytes);
  free(frame);
}

/* A data frame written whole moves to the kept frames, to be sent again. */
static void maia_queue_keep_head(maia_outbound_queue *queue) {
  maia_outbound_frame *frame = queue->head;
  queue->head = frame->next;
  if (queue->head == NULL) {
    queue->tail = NULL;
  }
  queue->data_bytes -= frame->data_bytes;
  queue->data_chunks -= 1U;
  frame->next = NULL;
  frame->offset = 0U;
  if (queue->replay_tail == NULL) {
    queue->replay_head = frame;
  } else {
    queue->replay_tail->next = frame;
  }
  queue->replay_tail = frame;
  queue->replay_bytes += frame->data_bytes;
  queue->replay_chunks += 1U;
}

const uint8_t *maia_queue_head(const maia_outbound_queue *queue,
                               size_t *length) {
  if (queue->head == NULL) {
    *length = 0U;
    return NULL;
  }
  *length = queue->head->length - queue->head->offset;
  return queue->head->bytes + queue->head->offset;
}

int maia_queue_advance(maia_outbound_queue *queue, size_t length) {
  if (queue->head == NULL || length == 0U ||
      length > queue->head->length - queue->head->offset) {
    return -1;
  }
  queue->head->offset += length;
  queue->written_bytes += length;
  if (queue->head->offset == queue->head->length) {
    maia_outbound_frame *frame = queue->head;
    if (!frame->sent) {
      if (frame->type == MAIA_MESSAGE_STDOUT_DATA) {
        queue->stdout_sent_bytes += frame->data_bytes;
      } else if (frame->type == MAIA_MESSAGE_STDERR_DATA) {
        queue->stderr_sent_bytes += frame->data_bytes;
      }
      frame->sent = true;
    }
    if (queue->retain && frame->data) {
      maia_queue_keep_head(queue);
    } else {
      maia_queue_remove_head(queue);
    }
  }
  return 0;
}

void maia_queue_restart_head(maia_outbound_queue *queue) {
  if (queue->head != NULL) {
    queue->head->offset = 0U;
  }
}

uint64_t maia_queue_replay_first(const maia_outbound_queue *queue) {
  if (queue->replay_head != NULL) {
    return queue->replay_head->index;
  }
  for (const maia_outbound_frame *frame = queue->head; frame != NULL;
       frame = frame->next) {
    if (frame->data) {
      return frame->index;
    }
  }
  return queue->next_index;
}

void maia_queue_replay(maia_outbound_queue *queue) {
  if (queue->replay_head == NULL) {
    return;
  }
  queue->replay_tail->next = queue->head;
  if (queue->tail == NULL) {
    queue->tail = queue->replay_tail;
  }
  queue->head = queue->replay_head;
  queue->data_bytes += queue->replay_bytes;
  queue->data_chunks += queue->replay_chunks;
  queue->replay_head = NULL;
  queue->replay_tail = NULL;
  queue->replay_bytes = 0U;
  queue->replay_chunks = 0U;
}

void maia_queue_release_replay(maia_outbound_queue *queue) {
  queue->retain = false;
  while (queue->replay_head != NULL) {
    maia_queue_drop_kept_head(queue);
  }
  while (queue->head != NULL && queue->head->sent &&
         queue->head->offset == 0U) {
    maia_queue_remove_head(queue);
  }
}

int maia_queue_cancel_unwritten_type(maia_outbound_queue *queue,
                                     uint16_t type) {
  maia_outbound_frame *previous = NULL;
  maia_outbound_frame *frame = queue->head;
  while (frame != NULL && frame->type != type) {
    previous = frame;
    frame = frame->next;
  }
  if (frame == NULL) {
    return 0;
  }
  if (frame->offset != 0U) {
    return -1;
  }
  if (previous == NULL) {
    queue->head = frame->next;
  } else {
    previous->next = frame->next;
  }
  if (queue->tail == frame) {
    queue->tail = previous;
  }
  if (frame->data) {
    queue->data_bytes -= frame->data_bytes;
    queue->data_chunks -= 1U;
  } else {
    queue->control_bytes -= frame->length;
  }
  free(frame->bytes);
  free(frame);
  return 1;
}

#if !defined(_WIN32)
/*
 * A read or a write that signals keep interrupting ends after this many
 * attempts, so the host loop never waits on one call. A write that gives up
 * leaves its frame queued, as a descriptor that is not ready does.
 */
#define MAIA_INTERRUPT_ATTEMPTS 8

int maia_queue_flush(maia_outbound_queue *queue, int descriptor) {
  int interrupted = 0;
  while (queue->head != NULL) {
    size_t length = 0U;
    const uint8_t *bytes = maia_queue_head(queue, &length);
    const ssize_t result = write(descriptor, bytes, length);
    if (result > 0) {
      if (maia_queue_advance(queue, (size_t)result) != 0) {
        return -1;
      }
      interrupted = 0;
      continue;
    }
    if (result < 0 && errno == EINTR) {
      interrupted += 1;
      if (interrupted >= MAIA_INTERRUPT_ATTEMPTS) {
        return 0;
      }
      continue;
    }
    return result < 0 && (errno == EAGAIN || errno == EWOULDBLOCK) ? 0 : -1;
  }
  return 1;
}

int maia_pending_output(int descriptor, bool terminal, size_t *bytes) {
  int available = 0;
  *bytes = 0U;
  if (descriptor < 0) {
    return 0;
  }
  /*
   * On macOS, FIONREAD on a terminal master counts the input its slave has
   * not read.
   */
  if (ioctl(descriptor, terminal ? TIOCOUTQ : FIONREAD, &available) != 0 ||
      available < 0) {
    return -1;
  }
  *bytes = (size_t)available;
  return 0;
}

maia_drain_result maia_drain_step(maia_outbound_queue *queue,
                                  const uint8_t nonce[MAIA_NONCE_BYTES],
                                  const maia_launch *launch, int descriptor,
                                  uint16_t type, size_t *remaining) {
  /* A descriptor that closed with bytes still to read is a truncated stream. */
  if (descriptor < 0 && *remaining > 0U) {
    return MAIA_DRAIN_INCOMPLETE;
  }
  while (*remaining > 0U) {
    uint8_t buffer[MAIA_MAX_DATA_BYTES];
    size_t capacity = launch->maximum_data_chunk_bytes;
    capacity = capacity > sizeof(buffer) ? sizeof(buffer) : capacity;
    capacity = *remaining < capacity ? *remaining : capacity;
    const size_t room =
        maia_queue_data_room(queue, launch->maximum_pending_output_bytes);
    if (room == 0U) {
      return MAIA_DRAIN_BLOCKED;
    }
    capacity = room < capacity ? room : capacity;
    ssize_t bytes = -1;
    for (int attempt = 0; attempt < MAIA_INTERRUPT_ATTEMPTS; attempt += 1) {
      bytes = read(descriptor, buffer, capacity);
      if (bytes >= 0 || errno != EINTR) {
        break;
      }
    }
    if (bytes <= 0 ||
        maia_queue_frame(queue, type, nonce, buffer, (uint32_t)bytes, true,
                         launch->maximum_pending_output_bytes) != 0) {
      return MAIA_DRAIN_INCOMPLETE;
    }
    *remaining -= (size_t)bytes;
  }
  return MAIA_DRAIN_COMPLETE;
}
#endif

void maia_queue_destroy(maia_outbound_queue *queue) {
  while (queue->head != NULL) {
    maia_queue_remove_head(queue);
  }
  while (queue->replay_head != NULL) {
    maia_queue_drop_kept_head(queue);
  }
}

bool maia_queue_empty(const maia_outbound_queue *queue) {
  return queue->head == NULL;
}

size_t maia_queue_data_room(const maia_outbound_queue *queue,
                            uint32_t maximum_data_bytes) {
  if (queue->data_chunks >= MAIA_MAX_PENDING_OUTPUT_CHUNKS ||
      queue->data_bytes >= maximum_data_bytes) {
    return 0U;
  }
  return maximum_data_bytes - queue->data_bytes;
}

bool maia_output_stalled(maia_output_stall *stall,
                         const maia_outbound_queue *queue, bool blocked,
                         uint64_t now_milliseconds) {
  const bool progressed = queue->written_bytes != stall->written_bytes;
  stall->written_bytes = queue->written_bytes;
  if (!blocked) {
    stall->since_milliseconds = 0U;
    return false;
  }
  if (progressed || stall->since_milliseconds == 0U) {
    stall->since_milliseconds = now_milliseconds;
    return false;
  }
  return now_milliseconds - stall->since_milliseconds >=
         MAIA_OUTPUT_STALL_MILLISECONDS;
}

typedef struct {
  const uint8_t *bytes;
  size_t length;
  size_t offset;
} maia_payload_reader;

static int maia_reader_bytes(maia_payload_reader *reader, size_t length,
                             const uint8_t **value) {
  if (length > reader->length - reader->offset) {
    return -1;
  }
  *value = reader->bytes + reader->offset;
  reader->offset += length;
  return 0;
}

static int maia_reader_u16(maia_payload_reader *reader, uint16_t *value) {
  const uint8_t *bytes = NULL;
  if (maia_reader_bytes(reader, 2U, &bytes) != 0) {
    return -1;
  }
  *value = maia_read_u16(bytes);
  return 0;
}

static int maia_reader_u32(maia_payload_reader *reader, uint32_t *value) {
  const uint8_t *bytes = NULL;
  if (maia_reader_bytes(reader, 4U, &bytes) != 0) {
    return -1;
  }
  *value = maia_read_u32(bytes);
  return 0;
}

static int maia_reader_u64(maia_payload_reader *reader, uint64_t *value) {
  const uint8_t *bytes = NULL;
  if (maia_reader_bytes(reader, 8U, &bytes) != 0) {
    return -1;
  }
  *value = maia_read_u64(bytes);
  return 0;
}

static bool maia_utf8_valid(const uint8_t *bytes, size_t length) {
  for (size_t index = 0U; index < length;) {
    const uint8_t first = bytes[index];
    if (first == 0U) {
      return false;
    }
    if (first < 0x80U) {
      index += 1U;
      continue;
    }
    size_t continuation = 0U;
    uint32_t value = 0U;
    uint32_t minimum = 0U;
    if (first >= 0xC2U && first <= 0xDFU) {
      continuation = 1U;
      value = first & 0x1FU;
      minimum = 0x80U;
    } else if (first >= 0xE0U && first <= 0xEFU) {
      continuation = 2U;
      value = first & 0x0FU;
      minimum = 0x800U;
    } else if (first >= 0xF0U && first <= 0xF4U) {
      continuation = 3U;
      value = first & 0x07U;
      minimum = 0x10000U;
    } else {
      return false;
    }
    if (index + continuation >= length) {
      return false;
    }
    for (size_t part = 1U; part <= continuation; part += 1U) {
      const uint8_t next = bytes[index + part];
      if ((next & 0xC0U) != 0x80U) {
        return false;
      }
      value = (value << 6U) | (uint32_t)(next & 0x3FU);
    }
    if (value < minimum || value > 0x10FFFFU ||
        (value >= 0xD800U && value <= 0xDFFFU)) {
      return false;
    }
    index += continuation + 1U;
  }
  return true;
}

static int maia_reader_string(maia_payload_reader *reader, bool short_length,
                              size_t maximum, bool allow_empty, char **value,
                              size_t *encoded_length) {
  uint32_t length = 0U;
  if (short_length) {
    uint16_t short_value = 0U;
    if (maia_reader_u16(reader, &short_value) != 0) {
      return -1;
    }
    length = short_value;
  } else if (maia_reader_u32(reader, &length) != 0) {
    return -1;
  }
  const uint8_t *bytes = NULL;
  if (length > maximum || (!allow_empty && length == 0U) ||
      maia_reader_bytes(reader, length, &bytes) != 0 ||
      !maia_utf8_valid(bytes, length)) {
    return -1;
  }
  char *copy = malloc((size_t)length + 1U);
  if (copy == NULL) {
    return -1;
  }
  memcpy(copy, bytes, length);
  copy[length] = '\0';
  *value = copy;
  if (encoded_length != NULL) {
    *encoded_length = length;
  }
  return 0;
}

static bool maia_environment_key_valid(const char *key) {
  if (!((key[0] >= 'A' && key[0] <= 'Z') || (key[0] >= 'a' && key[0] <= 'z') ||
        key[0] == '_')) {
    return false;
  }
  for (size_t index = 1U; key[index] != '\0'; index += 1U) {
    const char value = key[index];
    if (!((value >= 'A' && value <= 'Z') || (value >= 'a' && value <= 'z') ||
          (value >= '0' && value <= '9') || value == '_')) {
      return false;
    }
  }
  return true;
}

static int maia_read_arguments(maia_payload_reader *reader,
                               maia_launch *launch) {
  if (maia_reader_u16(reader, &launch->argument_count) != 0 ||
      launch->argument_count > MAIA_MAX_ARGUMENTS) {
    return -1;
  }
  launch->arguments =
      calloc((size_t)launch->argument_count + 2U, sizeof(*launch->arguments));
  if (launch->arguments == NULL) {
    return -1;
  }
  size_t total = 0U;
  for (uint16_t index = 0U; index < launch->argument_count; index += 1U) {
    size_t length = 0U;
    if (maia_reader_string(reader, false, MAIA_MAX_ARGUMENT_ITEM_BYTES, true,
                           &launch->arguments[index + 1U], &length) != 0 ||
        total + length > MAIA_MAX_ARGUMENT_BYTES) {
      return -1;
    }
    total += length;
  }
  return 0;
}

static bool maia_environment_key_matches(const char *entry, const char *key,
                                         size_t key_length, uint16_t target) {
  const char *separator = strchr(entry, '=');
  if (separator == NULL || (size_t)(separator - entry) != key_length) {
    return false;
  }
  if (target != MAIA_TARGET_WIN32_X64) {
    return memcmp(entry, key, key_length) == 0;
  }
  for (size_t index = 0U; index < key_length; index += 1U) {
    unsigned char left = (unsigned char)entry[index];
    unsigned char right = (unsigned char)key[index];
    if (left >= (unsigned char)'a' && left <= (unsigned char)'z') {
      left = (unsigned char)(left - (unsigned char)'a' + (unsigned char)'A');
    }
    if (right >= (unsigned char)'a' && right <= (unsigned char)'z') {
      right = (unsigned char)(right - (unsigned char)'a' + (unsigned char)'A');
    }
    if (left != right) {
      return false;
    }
  }
  return true;
}

static int maia_read_environment(maia_payload_reader *reader, uint16_t target,
                                 maia_launch *launch) {
  if (maia_reader_u16(reader, &launch->environment_count) != 0 ||
      launch->environment_count > MAIA_MAX_ENVIRONMENT_ENTRIES) {
    return -1;
  }
  launch->environment = calloc((size_t)launch->environment_count + 1U,
                               sizeof(*launch->environment));
  if (launch->environment == NULL) {
    return -1;
  }
  size_t total = 0U;
  for (uint16_t index = 0U; index < launch->environment_count; index += 1U) {
    char *key = NULL;
    char *value = NULL;
    size_t key_length = 0U;
    size_t value_length = 0U;
    if (maia_reader_string(reader, true, MAIA_MAX_ENVIRONMENT_KEY_BYTES, false,
                           &key, &key_length) != 0 ||
        maia_reader_string(reader, false, MAIA_MAX_ENVIRONMENT_BYTES, true,
                           &value, &value_length) != 0 ||
        !maia_environment_key_valid(key) ||
        total + key_length + value_length > MAIA_MAX_ENVIRONMENT_BYTES) {
      free(key);
      free(value);
      return -1;
    }
    for (uint16_t prior = 0U; prior < index; prior += 1U) {
      if (maia_environment_key_matches(launch->environment[prior], key,
                                       key_length, target)) {
        free(key);
        free(value);
        return -1;
      }
    }
    char *entry = malloc(key_length + value_length + 2U);
    if (entry == NULL) {
      free(key);
      free(value);
      return -1;
    }
    memcpy(entry, key, key_length);
    entry[key_length] = '=';
    memcpy(entry + key_length + 1U, value, value_length + 1U);
    launch->environment[index] = entry;
    total += key_length + value_length;
    free(key);
    free(value);
  }
  return 0;
}

static bool maia_posix_absolute_path(const char *path) {
  return path[0] == '/';
}

static bool maia_windows_absolute_path(const char *path) {
  const size_t length = strlen(path);
  const bool drive = length >= 3U &&
                     ((path[0] >= 'A' && path[0] <= 'Z') ||
                      (path[0] >= 'a' && path[0] <= 'z')) &&
                     path[1] == ':' && (path[2] == '\\' || path[2] == '/');
  bool unc = false;
  if (length >= 3U && (path[0] == '\\' || path[0] == '/') &&
      path[1] == path[0] && path[2] != '\0' && path[2] != '?' &&
      path[2] != '.') {
    size_t index = 2U;
    while (path[index] != '\0' && path[index] != '\\' && path[index] != '/') {
      index += 1U;
    }
    if (index > 2U && path[index] != '\0') {
      const size_t share = index + 1U;
      index = share;
      while (path[index] != '\0' && path[index] != '\\' && path[index] != '/') {
        index += 1U;
      }
      unc = index > share;
    }
  }
  return drive || unc;
}

static bool maia_launch_path_valid(const char *path, uint16_t target) {
  return target == MAIA_TARGET_WIN32_X64 ? maia_windows_absolute_path(path)
                                         : maia_posix_absolute_path(path);
}

static char *maia_string_copy(const char *value) {
  const size_t length = strlen(value);
  char *copy = malloc(length + 1U);
  if (copy != NULL) {
    memcpy(copy, value, length + 1U);
  }
  return copy;
}

int maia_parse_launch(const uint8_t *payload, size_t payload_length,
                      uint16_t expected_target, uint16_t expected_tier,
                      maia_launch *launch) {
  memset(launch, 0, sizeof(*launch));
  maia_payload_reader reader = {payload, payload_length, 0U};
  uint16_t target = 0U;
  uint16_t tier = 0U;
  uint16_t standard_input = 0U;
  uint16_t invocation_attachment = 0U;
  if (maia_reader_u16(&reader, &target) != 0 ||
      maia_reader_u16(&reader, &tier) != 0 ||
      maia_reader_u64(&reader, &launch->maximum_cpu_milliseconds) != 0 ||
      maia_reader_u64(&reader, &launch->maximum_memory_bytes) != 0 ||
      maia_reader_u32(&reader, &launch->maximum_process_count) != 0 ||
      maia_reader_u64(&reader, &launch->maximum_wall_milliseconds) != 0 ||
      maia_reader_u16(&reader, &standard_input) != 0 ||
      maia_reader_u16(&reader, &invocation_attachment) != 0 ||
      target != expected_target || tier != expected_tier ||
      standard_input > 1U || invocation_attachment > 1U ||
      launch->maximum_cpu_milliseconds == 0U ||
      launch->maximum_cpu_milliseconds > MAIA_MAX_CPU_MILLISECONDS ||
      launch->maximum_memory_bytes == 0U ||
      launch->maximum_memory_bytes > MAIA_MAX_MEMORY_BYTES ||
      launch->maximum_process_count == 0U ||
      launch->maximum_process_count > MAIA_MAX_PROCESSES ||
      launch->maximum_wall_milliseconds == 0U ||
      launch->maximum_wall_milliseconds > MAIA_MAX_WALL_MILLISECONDS) {
    goto invalid;
  }
  launch->pipe_standard_input = standard_input == 1U;
  launch->invocation_attachment = invocation_attachment == 1U;
  if (launch->invocation_attachment && expected_target != MAIA_TARGET_DARWIN_ARM64) {
    goto invalid;
  }
  if (maia_reader_string(&reader, false, MAIA_MAX_PATH_BYTES, false,
                         &launch->executable, NULL) != 0 ||
      maia_reader_string(&reader, false, MAIA_MAX_PATH_BYTES, false,
                         &launch->working_directory, NULL) != 0 ||
      !maia_launch_path_valid(launch->executable, target) ||
      !maia_launch_path_valid(launch->working_directory, target) ||
      maia_read_arguments(&reader, launch) != 0 ||
      maia_read_environment(&reader, target, launch) != 0 ||
      maia_reader_u32(&reader, &launch->maximum_data_chunk_bytes) != 0 ||
      maia_reader_u32(&reader, &launch->maximum_pending_input_bytes) != 0 ||
      maia_reader_u32(&reader, &launch->maximum_pending_output_bytes) != 0 ||
      launch->maximum_data_chunk_bytes == 0U ||
      launch->maximum_data_chunk_bytes >
          (tier == MAIA_TIER_LOCAL_USER_INTERACTIVE_TERMINAL
               ? MAIA_MAX_DATA_BYTES
               : MAIA_MAX_LEGACY_DATA_BYTES) ||
      launch->maximum_pending_input_bytes == 0U ||
      launch->maximum_pending_input_bytes > MAIA_MAX_PENDING_INPUT_BYTES ||
      launch->maximum_pending_output_bytes == 0U ||
      launch->maximum_pending_output_bytes > MAIA_MAX_PENDING_OUTPUT_BYTES) {
    goto invalid;
  }
  if (tier == MAIA_TIER_LOCAL_USER_INTERACTIVE_TERMINAL) {
    launch->interactive_terminal = true;
    if (!launch->pipe_standard_input ||
        maia_reader_string(&reader, true, 128U, false, &launch->terminal_id,
                           NULL) != 0 ||
        maia_reader_u16(&reader, &launch->terminal_generation) != 0 ||
        maia_reader_u32(
            &reader, &launch->terminal_native_operation_sequence) != 0 ||
        maia_reader_u16(&reader, &launch->terminal_columns) != 0 ||
        maia_reader_u16(&reader, &launch->terminal_rows) != 0 ||
        launch->terminal_generation == 0U ||
        launch->terminal_native_operation_sequence == 0U ||
        launch->terminal_native_operation_sequence > INT32_MAX ||
        launch->terminal_columns < 2U || launch->terminal_columns > 500U ||
        launch->terminal_rows < 2U || launch->terminal_rows > 300U) {
      goto invalid;
    }
  }
  if (reader.offset != reader.length) {
    goto invalid;
  }
  launch->arguments[0] = maia_string_copy(launch->executable);
  if (launch->arguments[0] == NULL) {
    goto invalid;
  }
  return 0;

invalid:
  maia_launch_destroy(launch);
  return -1;
}

void maia_launch_destroy(maia_launch *launch) {
  if (launch->arguments != NULL) {
    for (size_t index = 0U; index < (size_t)launch->argument_count + 1U;
         index += 1U) {
      free(launch->arguments[index]);
    }
  }
  if (launch->environment != NULL) {
    for (size_t index = 0U; index < launch->environment_count; index += 1U) {
      free(launch->environment[index]);
    }
  }
  free(launch->arguments);
  free(launch->environment);
  free(launch->executable);
  free(launch->terminal_id);
  free(launch->working_directory);
  memset(launch, 0, sizeof(*launch));
}

int maia_prepared_receipt(const uint8_t nonce[MAIA_NONCE_BYTES],
                          const uint8_t *payload, size_t payload_length,
                          uint8_t output[MAIA_NONCE_BYTES]) {
  if (payload_length > MAIA_MAX_PAYLOAD_BYTES) {
    return -1;
  }
#if defined(_WIN32)
  BCRYPT_ALG_HANDLE algorithm = NULL;
  BCRYPT_HASH_HANDLE hash = NULL;
  DWORD object_length = 0U;
  DWORD result_length = 0U;
  uint8_t *object = NULL;
  NTSTATUS status = BCryptOpenAlgorithmProvider(
      &algorithm, BCRYPT_SHA256_ALGORITHM, NULL, 0U);
  if (status >= 0) {
    status = BCryptGetProperty(algorithm, BCRYPT_OBJECT_LENGTH,
                               (PUCHAR)&object_length, sizeof(object_length),
                               &result_length, 0U);
  }
  if (status >= 0 && result_length == sizeof(object_length)) {
    object = malloc((size_t)object_length);
    status = object == NULL ? (NTSTATUS)-1
                            : BCryptCreateHash(algorithm, &hash, object,
                                               object_length, NULL, 0U, 0U);
  }
  if (status >= 0) {
    status = BCryptHashData(hash, (PUCHAR)(void *)maia_receipt_domain,
                            (ULONG)(sizeof(maia_receipt_domain) - 1U), 0U);
  }
  if (status >= 0) {
    status = BCryptHashData(hash, (PUCHAR)(void *)nonce, MAIA_NONCE_BYTES, 0U);
  }
  if (status >= 0) {
    status = BCryptHashData(hash, (PUCHAR)(void *)payload,
                            (ULONG)payload_length, 0U);
  }
  if (status >= 0) {
    status = BCryptFinishHash(hash, output, MAIA_NONCE_BYTES, 0U);
  }
  if (hash != NULL) {
    (void)BCryptDestroyHash(hash);
  }
  if (algorithm != NULL) {
    (void)BCryptCloseAlgorithmProvider(algorithm, 0U);
  }
  free(object);
  return status >= 0 ? 0 : -1;
#elif !defined(__APPLE__)
  maia_sha256_context context;
  maia_sha256_init(&context);
  maia_sha256_update(&context, maia_receipt_domain,
                     sizeof(maia_receipt_domain) - 1U);
  maia_sha256_update(&context, nonce, MAIA_NONCE_BYTES);
  maia_sha256_update(&context, payload, payload_length);
  maia_sha256_final(&context, output);
  return 0;
#else
  CC_SHA256_CTX context;
  if (CC_SHA256_Init(&context) != 1 ||
      CC_SHA256_Update(&context, maia_receipt_domain,
                       (CC_LONG)(sizeof(maia_receipt_domain) - 1U)) != 1 ||
      CC_SHA256_Update(&context, nonce, MAIA_NONCE_BYTES) != 1 ||
      CC_SHA256_Update(&context, payload, (CC_LONG)payload_length) != 1 ||
      CC_SHA256_Final(output, &context) != 1) {
    return -1;
  }
  return 0;
#endif
}

int maia_sha256(const uint8_t *bytes, size_t length,
                uint8_t output[MAIA_NONCE_BYTES]) {
#if defined(_WIN32)
  BCRYPT_ALG_HANDLE algorithm = NULL;
  BCRYPT_HASH_HANDLE hash = NULL;
  DWORD object_length = 0U;
  DWORD result_length = 0U;
  uint8_t *object = NULL;
  NTSTATUS status = BCryptOpenAlgorithmProvider(
      &algorithm, BCRYPT_SHA256_ALGORITHM, NULL, 0U);
  if (status >= 0) {
    status = BCryptGetProperty(algorithm, BCRYPT_OBJECT_LENGTH,
                               (PUCHAR)&object_length, sizeof(object_length),
                               &result_length, 0U);
  }
  if (status >= 0 && result_length == sizeof(object_length)) {
    object = malloc((size_t)object_length);
    status = object == NULL ? (NTSTATUS)-1
                            : BCryptCreateHash(algorithm, &hash, object,
                                               object_length, NULL, 0U, 0U);
  }
  if (status >= 0 && length > (size_t)ULONG_MAX) {
    status = (NTSTATUS)-1;
  }
  if (status >= 0) {
    status = BCryptHashData(hash, (PUCHAR)(void *)bytes, (ULONG)length, 0U);
  }
  if (status >= 0) {
    status = BCryptFinishHash(hash, output, MAIA_NONCE_BYTES, 0U);
  }
  if (hash != NULL) {
    (void)BCryptDestroyHash(hash);
  }
  if (algorithm != NULL) {
    (void)BCryptCloseAlgorithmProvider(algorithm, 0U);
  }
  free(object);
  return status >= 0 ? 0 : -1;
#elif !defined(__APPLE__)
  maia_sha256_context context;
  maia_sha256_init(&context);
  maia_sha256_update(&context, bytes, length);
  maia_sha256_final(&context, output);
  return 0;
#else
  if (length > (size_t)UINT32_MAX) {
    return -1;
  }
  return CC_SHA256(bytes, (CC_LONG)length, output) == NULL ? -1 : 0;
#endif
}
