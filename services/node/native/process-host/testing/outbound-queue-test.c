#include "../protocol.h"

#include <errno.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

#define MAIA_MAX_STARTED_PAYLOAD_BYTES 146U

static int maia_close_test_descriptors(int read_descriptor,
                                       int write_descriptor) {
  if (read_descriptor >= 0) {
    (void)close(read_descriptor);
  }
  if (write_descriptor >= 0) {
    (void)close(write_descriptor);
  }
  return 1;
}

static int maia_partial_head_test(void) {
  maia_outbound_queue queue;
  maia_frame_parser parser;
  uint8_t nonce[MAIA_NONCE_BYTES];
  uint8_t payload[MAIA_MAX_STARTED_PAYLOAD_BYTES];
  int descriptors[2] = {-1, -1};
  memset(&queue, 0, sizeof(queue));
  memset(&parser, 0, sizeof(parser));
  memset(nonce, 0xA5, sizeof(nonce));
  memset(payload, 0x5A, sizeof(payload));
  if (maia_queue_frame(&queue, MAIA_MESSAGE_STARTED, nonce, payload,
                       (uint32_t)sizeof(payload), false, 0U) != 0 ||
      pipe(descriptors) != 0) {
    maia_queue_destroy(&queue);
    return maia_close_test_descriptors(descriptors[0], descriptors[1]);
  }

  const size_t encoded_length = MAIA_FRAME_HEADER_BYTES + sizeof(payload);
  const int output_descriptor = descriptors[1];
  size_t remaining = 0U;
  const uint8_t *bytes = maia_queue_head(&queue, &remaining);
  if (bytes == NULL || remaining != encoded_length ||
      queue.control_bytes != encoded_length || queue.head == NULL ||
      queue.head->type != MAIA_MESSAGE_STARTED || queue.head->offset != 0U ||
      write(output_descriptor, bytes, 1U) != 1 ||
      maia_queue_advance(&queue, 1U) != 0 ||
      maia_queue_cancel_unwritten_type_or_close(
          &queue, MAIA_MESSAGE_STARTED, output_descriptor) != -1) {
    maia_queue_destroy(&queue);
    return maia_close_test_descriptors(descriptors[0], descriptors[1]);
  }
  descriptors[1] = -1;

  errno = 0;
  if (write(output_descriptor, payload, 1U) >= 0 || errno != EBADF) {
    maia_queue_destroy(&queue);
    return maia_close_test_descriptors(descriptors[0], descriptors[1]);
  }

  bytes = maia_queue_head(&queue, &remaining);
  if (bytes == NULL || remaining != encoded_length - 1U ||
      queue.control_bytes != encoded_length || queue.head == NULL ||
      queue.head->offset != 1U) {
    maia_queue_destroy(&queue);
    return maia_close_test_descriptors(descriptors[0], descriptors[1]);
  }

  uint8_t observed[2];
  const ssize_t first_read = read(descriptors[0], observed, sizeof(observed));
  const ssize_t second_read = read(descriptors[0], observed + 1U, 1U);
  if (first_read != 1 || second_read != 0 ||
      maia_parser_append(&parser, observed, 1U) != 0) {
    maia_queue_destroy(&queue);
    return maia_close_test_descriptors(descriptors[0], descriptors[1]);
  }
  maia_frame frame;
  if (maia_parser_next(&parser, &frame) != 0) {
    maia_queue_destroy(&queue);
    return maia_close_test_descriptors(descriptors[0], descriptors[1]);
  }

  maia_queue_destroy(&queue);
  if (queue.head != NULL || queue.tail != NULL || queue.control_bytes != 0U ||
      queue.data_bytes != 0U || queue.data_chunks != 0U) {
    return maia_close_test_descriptors(descriptors[0], descriptors[1]);
  }
  (void)close(descriptors[0]);
  return 0;
}

#define MAIA_TEST_OUTPUT_BYTES MAIA_MAX_PENDING_OUTPUT_BYTES

static int maia_test_failed(const char *what) {
  (void)fprintf(stderr, "outbound queue test failed: %s\n", what);
  return 1;
}

static int maia_test_data(maia_outbound_queue *queue, uint16_t type,
                          uint32_t length) {
  uint8_t nonce[MAIA_NONCE_BYTES] = {0};
  uint8_t payload[MAIA_MAX_DATA_BYTES];
  memset(payload, (int)(queue->next_index % 251U), length);
  return maia_queue_frame(queue, type, nonce, payload, length, true,
                          MAIA_TEST_OUTPUT_BYTES);
}

/* Writes the head frame out whole, as a Node that reads everything would. */
static int maia_test_write_head(maia_outbound_queue *queue) {
  size_t length = 0U;
  return maia_queue_head(queue, &length) == NULL
             ? -1
             : maia_queue_advance(queue, length);
}

/*
 * The kept frames stay inside the kept output's bounds, and with the frames
 * still to write inside those and the launch's pending output bounds together
 * (a replay puts the kept frames back in the queue).
 */
static const char *maia_test_bounds(const maia_outbound_queue *queue) {
  if (queue->replay_bytes > MAIA_MAX_KEPT_OUTPUT_BYTES ||
      queue->replay_chunks > MAIA_MAX_KEPT_OUTPUT_CHUNKS) {
    return "the kept output exceeds its bounds";
  }
  if (queue->replay_bytes + queue->data_bytes >
          MAIA_MAX_KEPT_OUTPUT_BYTES + MAIA_TEST_OUTPUT_BYTES ||
      queue->replay_chunks + queue->data_chunks >
          MAIA_MAX_KEPT_OUTPUT_CHUNKS + MAIA_MAX_PENDING_OUTPUT_CHUNKS) {
    return "the queue holds more than the kept and the pending bounds allow";
  }
  return NULL;
}

/*
 * The totals are those of the frames, inside the bounds, the kept frames are
 * the older ones, and every index counts up by one in queue order.
 */
static const char *maia_test_invariant(const maia_outbound_queue *queue) {
  size_t bytes = 0U;
  size_t chunks = 0U;
  uint64_t expected = 0U;
  bool first = true;
  for (const maia_outbound_frame *frame = queue->replay_head; frame != NULL;
       frame = frame->next) {
    bytes += frame->data_bytes;
    chunks += 1U;
    if (!frame->data || !frame->sent || frame->offset != 0U ||
        (!first && frame->index != expected)) {
      return "a kept frame is not a whole, counted data frame in order";
    }
    first = false;
    expected = frame->index + 1U;
  }
  if (bytes != queue->replay_bytes || chunks != queue->replay_chunks) {
    return "the kept totals differ from the kept frames";
  }
  size_t unsent_bytes = 0U;
  size_t unsent_chunks = 0U;
  for (const maia_outbound_frame *frame = queue->head; frame != NULL;
       frame = frame->next) {
    if (!frame->data) {
      continue;
    }
    unsent_bytes += frame->data_bytes;
    unsent_chunks += 1U;
    if (!first && frame->index != expected) {
      return "an unsent frame does not follow the one before it";
    }
    first = false;
    expected = frame->index + 1U;
  }
  if (unsent_bytes != queue->data_bytes || unsent_chunks != queue->data_chunks) {
    return "the unsent totals differ from the unsent frames";
  }
  if (!first && expected != queue->next_index) {
    return "the frames do not end at the next index";
  }
  return maia_test_bounds(queue);
}

/* Queues a frame and writes it whole: a chunk the Node took. */
static int maia_test_taken(maia_outbound_queue *queue, uint32_t length) {
  return maia_test_data(queue, MAIA_MESSAGE_STDOUT_DATA, length) != 0 ||
                 maia_test_write_head(queue) != 0
             ? -1
             : 0;
}

static int maia_replay_basics_test(void) {
  maia_outbound_queue queue;
  memset(&queue, 0, sizeof(queue));

  /* Without retention a frame written whole is gone, as it always was. */
  if (maia_test_data(&queue, MAIA_MESSAGE_STDOUT_DATA, 10U) != 0 ||
      maia_test_write_head(&queue) != 0 || queue.replay_head != NULL ||
      queue.head != NULL || queue.stdout_sent_bytes != 10U) {
    maia_queue_destroy(&queue);
    return maia_test_failed("a frame was kept without retention");
  }

  /* With it the frames stay, oldest first, with their indexes and counters. */
  queue.retain = true;
  if (maia_test_data(&queue, MAIA_MESSAGE_STDOUT_DATA, 10U) != 0 ||
      maia_test_data(&queue, MAIA_MESSAGE_STDERR_DATA, 20U) != 0 ||
      maia_test_data(&queue, MAIA_MESSAGE_STDOUT_DATA, 30U) != 0 ||
      maia_queue_replay_first(&queue) != 1U) {
    maia_queue_destroy(&queue);
    return maia_test_failed("the first index is not the first unsent frame");
  }
  if (maia_test_write_head(&queue) != 0 || maia_test_write_head(&queue) != 0 ||
      queue.replay_chunks != 2U || queue.replay_bytes != 30U ||
      queue.data_chunks != 1U || queue.data_bytes != 30U ||
      queue.stdout_sent_bytes != 20U || queue.stderr_sent_bytes != 20U ||
      queue.replay_head->index != 1U || queue.replay_tail->index != 2U ||
      maia_queue_replay_first(&queue) != 1U ||
      maia_test_invariant(&queue) != NULL) {
    maia_queue_destroy(&queue);
    return maia_test_failed("whole frames did not move to the kept frames");
  }

  /* The replay puts them back ahead of the unsent ones, counted only once. */
  maia_queue_replay(&queue);
  if (queue.replay_head != NULL || queue.replay_chunks != 0U ||
      queue.data_chunks != 3U || queue.data_bytes != 60U ||
      queue.head->index != 1U || maia_test_invariant(&queue) != NULL) {
    maia_queue_destroy(&queue);
    return maia_test_failed("the replay did not go ahead of the unsent frames");
  }
  for (int written = 0; written < 3; written += 1) {
    if (maia_test_write_head(&queue) != 0) {
      maia_queue_destroy(&queue);
      return maia_test_failed("a replayed frame was not written");
    }
  }
  if (queue.replay_chunks != 3U || queue.data_chunks != 0U ||
      queue.stdout_sent_bytes != 50U || queue.stderr_sent_bytes != 20U ||
      maia_queue_replay_first(&queue) != 1U ||
      maia_test_invariant(&queue) != NULL) {
    maia_queue_destroy(&queue);
    return maia_test_failed("a replayed frame was counted twice or lost");
  }

  /* A partly written head is sent again whole and keeps its index. */
  if (maia_test_data(&queue, MAIA_MESSAGE_STDOUT_DATA, 5U) != 0 ||
      maia_queue_advance(&queue, 1U) != 0) {
    maia_queue_destroy(&queue);
    return maia_test_failed("a partial write was refused");
  }
  maia_queue_restart_head(&queue);
  if (queue.head->index != 4U || queue.replay_chunks != 3U ||
      maia_test_write_head(&queue) != 0 || queue.replay_chunks != 4U ||
      queue.replay_tail->index != 4U) {
    maia_queue_destroy(&queue);
    return maia_test_failed("a restarted frame lost its place");
  }

  /* Release drops the kept frames and the replayed ones still unsent. */
  maia_queue_replay(&queue);
  if (maia_test_write_head(&queue) != 0) {
    maia_queue_destroy(&queue);
    return maia_test_failed("a replayed frame was not written");
  }
  maia_queue_release_replay(&queue);
  if (queue.retain || queue.replay_head != NULL || queue.replay_bytes != 0U ||
      queue.head != NULL || queue.data_bytes != 0U ||
      queue.data_chunks != 0U) {
    maia_queue_destroy(&queue);
    return maia_test_failed("release left frames behind");
  }
  if (maia_test_data(&queue, MAIA_MESSAGE_STDOUT_DATA, 7U) != 0 ||
      maia_test_write_head(&queue) != 0 || queue.replay_head != NULL) {
    maia_queue_destroy(&queue);
    return maia_test_failed("a frame was kept after release");
  }

  /* Destroy frees the kept frames too (a leak check sees it). */
  queue.retain = true;
  if (maia_test_data(&queue, MAIA_MESSAGE_STDERR_DATA, 9U) != 0 ||
      maia_test_write_head(&queue) != 0 || queue.replay_chunks != 1U) {
    maia_queue_destroy(&queue);
    return maia_test_failed("a frame was not kept");
  }
  maia_queue_destroy(&queue);
  if (queue.replay_head != NULL || queue.replay_tail != NULL ||
      queue.replay_bytes != 0U || queue.replay_chunks != 0U) {
    return maia_test_failed("destroy left kept frames");
  }
  return 0;
}

/*
 * The kept output's bounds, written out: the numbers the documentation states,
 * so a changed constant fails here until both say the same.
 */
#define MAIA_TEST_KEPT_BYTES 1048576U
#define MAIA_TEST_KEPT_CHUNKS 4096U

static int maia_replay_eviction_test(void) {
  maia_outbound_queue queue;
  memset(&queue, 0, sizeof(queue));
  queue.retain = true;
  const uint32_t length = MAIA_MAX_DATA_BYTES;
  const size_t whole = MAIA_TEST_KEPT_BYTES / length;
  for (size_t sent = 0U; sent < whole; sent += 1U) {
    if (maia_test_taken(&queue, length) != 0) {
      maia_queue_destroy(&queue);
      return maia_test_failed("the tail did not fill");
    }
  }
  /* Exactly the byte bound: every chunk the Node took is still kept. */
  if (queue.replay_bytes != MAIA_TEST_KEPT_BYTES ||
      queue.replay_chunks != whole || queue.replay_head->index != 0U ||
      maia_queue_replay_first(&queue) != 0U) {
    maia_queue_destroy(&queue);
    return maia_test_failed("the kept output at its byte bound lost a chunk");
  }
  /* One byte past it costs the oldest chunk, and only that one. */
  if (maia_test_taken(&queue, 1U) != 0 || queue.replay_chunks != whole ||
      queue.replay_bytes != MAIA_TEST_KEPT_BYTES - length + 1U ||
      queue.replay_head->index != 1U ||
      maia_queue_replay_first(&queue) != 1U ||
      queue.replay_tail->index != whole ||
      maia_test_invariant(&queue) != NULL) {
    maia_queue_destroy(&queue);
    return maia_test_failed("a byte past the bound did not cost one chunk");
  }

  /* Unsent output ends at the pending bound, and costs no kept chunk. */
  const size_t pending = MAIA_TEST_OUTPUT_BYTES / length;
  while (maia_test_data(&queue, MAIA_MESSAGE_STDOUT_DATA, length) == 0) {
    if (maia_test_invariant(&queue) != NULL) {
      maia_queue_destroy(&queue);
      return maia_test_failed("the bounds were exceeded while it filled");
    }
  }
  if (queue.replay_chunks != whole || queue.replay_head->index != 1U ||
      queue.data_chunks != pending ||
      queue.data_bytes != MAIA_TEST_OUTPUT_BYTES ||
      maia_queue_data_room(&queue, MAIA_TEST_OUTPUT_BYTES) != 0U) {
    maia_queue_destroy(&queue);
    return maia_test_failed("the unsent output did not end at its own bound");
  }
  maia_queue_destroy(&queue);

  /* Many small frames end at the chunk bound instead: all of them at it. */
  memset(&queue, 0, sizeof(queue));
  queue.retain = true;
  for (size_t step = 0U; step < MAIA_TEST_KEPT_CHUNKS; step += 1U) {
    if (maia_test_taken(&queue, 1U) != 0) {
      maia_queue_destroy(&queue);
      return maia_test_failed("a small frame was not kept");
    }
  }
  if (queue.replay_chunks != MAIA_TEST_KEPT_CHUNKS ||
      queue.replay_head->index != 0U ||
      maia_test_invariant(&queue) != NULL) {
    maia_queue_destroy(&queue);
    return maia_test_failed("the kept output at its chunk bound lost a chunk");
  }
  /* One chunk past it costs the oldest, then each next one the next oldest. */
  if (maia_test_taken(&queue, 1U) != 0 ||
      queue.replay_chunks != MAIA_TEST_KEPT_CHUNKS ||
      queue.replay_head->index != 1U) {
    maia_queue_destroy(&queue);
    return maia_test_failed("a chunk past the bound did not cost one chunk");
  }
  for (size_t step = 0U; step < 39U; step += 1U) {
    if (maia_test_taken(&queue, 1U) != 0 ||
        maia_test_invariant(&queue) != NULL) {
      maia_queue_destroy(&queue);
      return maia_test_failed("small frames passed the chunk bound");
    }
  }
  if (queue.replay_chunks != MAIA_TEST_KEPT_CHUNKS ||
      queue.replay_head->index != 40U ||
      queue.replay_tail->index != MAIA_TEST_KEPT_CHUNKS + 39U) {
    maia_queue_destroy(&queue);
    return maia_test_failed("the kept frames are not the newest chunks");
  }
  maia_queue_destroy(&queue);
  return 0;
}

/*
 * A Node took 100 chunks nobody has read from it yet and stopped, and the
 * program wrote on with no Node attached until the helper held it back: the
 * next Node still gets the 100, by their indexes, ahead of the unsent ones.
 * Output no Node has taken never costs a chunk a reader may still ask for.
 */
static int maia_replay_lag_test(void) {
  maia_outbound_queue queue;
  memset(&queue, 0, sizeof(queue));
  queue.retain = true;
  for (int taken = 0; taken < 100; taken += 1) {
    if (maia_test_taken(&queue, 8U) != 0) {
      maia_queue_destroy(&queue);
      return maia_test_failed("a taken chunk was not kept");
    }
  }
  size_t unsent = 0U;
  while (maia_queue_data_room(&queue, MAIA_TEST_OUTPUT_BYTES) > 0U) {
    if (maia_test_data(&queue, MAIA_MESSAGE_STDOUT_DATA, 8U) != 0) {
      maia_queue_destroy(&queue);
      return maia_test_failed("a chunk was refused while the queue had room");
    }
    unsent += 1U;
  }
  if (unsent != MAIA_MAX_PENDING_OUTPUT_CHUNKS ||
      maia_test_data(&queue, MAIA_MESSAGE_STDOUT_DATA, 8U) == 0 ||
      queue.replay_chunks != 100U || maia_queue_replay_first(&queue) != 0U ||
      maia_test_invariant(&queue) != NULL) {
    (void)fprintf(stderr, "kept=%zu first=%llu unsent=%zu\n",
                  queue.replay_chunks,
                  (unsigned long long)maia_queue_replay_first(&queue), unsent);
    maia_queue_destroy(&queue);
    return maia_test_failed("unsent output evicted chunks the Node had taken");
  }
  maia_queue_replay(&queue);
  for (uint64_t index = 0U; index < 100U + unsent; index += 1U) {
    if (queue.head == NULL || queue.head->index != index ||
        maia_test_write_head(&queue) != 0) {
      maia_queue_destroy(&queue);
      return maia_test_failed("the replay is not every chunk once, in order");
    }
  }
  if (queue.head != NULL || queue.stdout_sent_bytes != (100U + unsent) * 8U) {
    maia_queue_destroy(&queue);
    return maia_test_failed("a replayed chunk was counted twice or left over");
  }
  maia_queue_destroy(&queue);
  return 0;
}

/* The Terminals one Node runs at most, each with a helper and a queue of its own. */
#define MAIA_TEST_SESSIONS 16U

/* The bytes and frames the queue has allocated, kept and still to write. */
static void maia_test_held(const maia_outbound_queue *queue, size_t *bytes,
                           size_t *frames) {
  for (const maia_outbound_frame *frame = queue->replay_head; frame != NULL;
       frame = frame->next) {
    *bytes += frame->length;
    *frames += 1U;
  }
  for (const maia_outbound_frame *frame = queue->head; frame != NULL;
       frame = frame->next) {
    *bytes += frame->length;
    *frames += 1U;
  }
}

/*
 * 16 Sessions that each write far more than a helper keeps, in chunks of every
 * size, to a Node that takes it all and then to none: what the helpers hold
 * together never passes 16 times the kept and the pending bounds, after any
 * step, and every helper ends with both full.
 */
static int maia_replay_sessions_test(void) {
  static maia_outbound_queue queues[MAIA_TEST_SESSIONS];
  const size_t frame_limit =
      MAIA_MAX_KEPT_OUTPUT_CHUNKS + MAIA_MAX_PENDING_OUTPUT_CHUNKS;
  const size_t byte_limit = MAIA_MAX_KEPT_OUTPUT_BYTES + MAIA_TEST_OUTPUT_BYTES +
                            frame_limit * MAIA_FRAME_HEADER_BYTES;
  const char *broken = NULL;
  uint32_t state = 20261127U;
  memset(queues, 0, sizeof(queues));
  for (size_t session = 0U; session < MAIA_TEST_SESSIONS; session += 1U) {
    queues[session].retain = true;
  }
  for (int round = 0; round < 6000 && broken == NULL; round += 1) {
    size_t bytes = 0U;
    size_t frames = 0U;
    /* The frames are walked every 64th round and at the end, the totals always. */
    const bool walked = round % 64 == 63 || round == 5999;
    for (size_t session = 0U; session < MAIA_TEST_SESSIONS; session += 1U) {
      maia_outbound_queue *queue = &queues[session];
      state = state * 1664525U + 1013904223U;
      /* Small chunks for the first 5,000 rounds, then chunks of every size. */
      const uint32_t length =
          round < 5000 ? 1U + ((state >> 8U) % 64U)
                       : 1U + ((state >> 8U) % MAIA_MAX_DATA_BYTES);
      /* The Node takes everything until round 5,600, then nothing. */
      const int queued =
          maia_test_data(queue, MAIA_MESSAGE_STDOUT_DATA, length);
      if (round < 5600 && (queued != 0 || maia_test_write_head(queue) != 0)) {
        broken = "an attached helper refused a chunk";
      }
      const size_t held = queue->replay_chunks + queue->data_chunks;
      size_t walked_bytes = 0U;
      size_t walked_frames = 0U;
      if (walked) {
        maia_test_held(queue, &walked_bytes, &walked_frames);
      }
      bytes += queue->replay_bytes + queue->data_bytes +
               held * MAIA_FRAME_HEADER_BYTES;
      frames += held;
      if (broken == NULL) {
        broken = walked ? maia_test_invariant(queue) : maia_test_bounds(queue);
      }
      if (broken == NULL && walked &&
          (walked_frames != held ||
           walked_bytes != queue->replay_bytes + queue->data_bytes +
                               held * MAIA_FRAME_HEADER_BYTES)) {
        broken = "a helper's totals differ from the frames it holds";
      }
    }
    if (broken == NULL && (bytes > MAIA_TEST_SESSIONS * byte_limit ||
                           frames > MAIA_TEST_SESSIONS * frame_limit)) {
      broken = "the helpers hold more than their bounds together";
    }
  }
  for (size_t session = 0U; session < MAIA_TEST_SESSIONS; session += 1U) {
    const maia_outbound_queue *queue = &queues[session];
    if (broken == NULL &&
        (queue->replay_bytes + MAIA_MAX_DATA_BYTES <=
             MAIA_MAX_KEPT_OUTPUT_BYTES ||
         maia_queue_data_room(queue, MAIA_TEST_OUTPUT_BYTES) >=
             MAIA_MAX_DATA_BYTES)) {
      broken = "a helper did not fill what it may hold";
    }
    maia_queue_destroy(&queues[session]);
  }
  return broken == NULL ? 0 : maia_test_failed(broken);
}

/*
 * A fixed, mixed flood: frames of every size queued and written whole or in
 * part, a replay or a release now and then. The bounds hold after every step.
 */
static int maia_replay_flood_test(void) {
  maia_outbound_queue queue;
  memset(&queue, 0, sizeof(queue));
  queue.retain = true;
  uint32_t state = 20260101U;
  uint64_t accepted = 0U;
  uint64_t counted = 0U;
  for (int step = 0; step < 40000; step += 1) {
    state = state * 1664525U + 1013904223U;
    const uint32_t choice = (state >> 16U) % 100U;
    if (choice < 45U) {
      const uint32_t length = 1U + ((state >> 4U) % MAIA_MAX_DATA_BYTES);
      const uint16_t type = (state & 1U) != 0U ? MAIA_MESSAGE_STDOUT_DATA
                                               : MAIA_MESSAGE_STDERR_DATA;
      if (maia_test_data(&queue, type, length) == 0) {
        accepted += 1U;
      }
    } else if (choice < 85U) {
      if (queue.head != NULL && queue.head->data && !queue.head->sent &&
          queue.head->offset == 0U) {
        counted += queue.head->data_bytes;
      }
      (void)maia_test_write_head(&queue);
    } else if (choice < 93U) {
      size_t length = 0U;
      if (maia_queue_head(&queue, &length) != NULL && length > 1U) {
        (void)maia_queue_advance(&queue, 1U);
        maia_queue_restart_head(&queue);
      }
    } else if (choice < 99U) {
      if (queue.retain) {
        maia_queue_restart_head(&queue);
        maia_queue_replay(&queue);
      }
    } else {
      maia_queue_restart_head(&queue);
      maia_queue_release_replay(&queue);
      queue.retain = true;
    }
    const char *broken = maia_test_invariant(&queue);
    if (broken != NULL) {
      maia_queue_destroy(&queue);
      return maia_test_failed(broken);
    }
  }
  if (accepted == 0U || counted != queue.stdout_sent_bytes +
                                       queue.stderr_sent_bytes) {
    maia_queue_destroy(&queue);
    return maia_test_failed("the sent counters do not match the frames sent");
  }
  maia_queue_destroy(&queue);
  return 0;
}

int main(void) {
  return maia_partial_head_test() != 0 || maia_replay_basics_test() != 0 ||
                 maia_replay_eviction_test() != 0 ||
                 maia_replay_lag_test() != 0 ||
                 maia_replay_sessions_test() != 0 ||
                 maia_replay_flood_test() != 0
             ? 1
             : 0;
}
