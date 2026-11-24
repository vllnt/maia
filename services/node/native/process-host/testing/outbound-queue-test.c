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
 * The kept and the unsent frames together stay inside the launch's pending
 * output bounds, the kept ones are the older ones, and every index counts up
 * by one in queue order.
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
  if (queue->replay_bytes + queue->data_bytes > MAIA_TEST_OUTPUT_BYTES ||
      queue->replay_chunks + queue->data_chunks >
          MAIA_MAX_PENDING_OUTPUT_CHUNKS) {
    return "the kept and unsent output exceed the pending output bounds";
  }
  return NULL;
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

static int maia_replay_eviction_test(void) {
  maia_outbound_queue queue;
  memset(&queue, 0, sizeof(queue));
  queue.retain = true;
  const uint32_t length = MAIA_MAX_DATA_BYTES;
  const size_t whole = MAIA_TEST_OUTPUT_BYTES / length;
  for (size_t sent = 0U; sent < whole; sent += 1U) {
    if (maia_test_data(&queue, MAIA_MESSAGE_STDOUT_DATA, length) != 0 ||
        maia_test_write_head(&queue) != 0) {
      maia_queue_destroy(&queue);
      return maia_test_failed("the tail did not fill");
    }
  }
  /* The tail is full, and the next frame takes room from its oldest end. */
  if (queue.replay_chunks != whole || queue.replay_head->index != 0U ||
      maia_test_data(&queue, MAIA_MESSAGE_STDOUT_DATA, length) != 0 ||
      queue.replay_chunks != whole - 1U || queue.replay_head->index != 1U ||
      maia_queue_replay_first(&queue) != 1U ||
      maia_test_invariant(&queue) != NULL) {
    maia_queue_destroy(&queue);
    return maia_test_failed("a new frame did not evict the oldest kept one");
  }

  /* Unsent output alone still ends at the bound, with the same refusal. */
  while (maia_test_data(&queue, MAIA_MESSAGE_STDOUT_DATA, length) == 0) {
    if (maia_test_invariant(&queue) != NULL) {
      maia_queue_destroy(&queue);
      return maia_test_failed("the bounds were exceeded while it filled");
    }
  }
  if (queue.replay_chunks != 0U || queue.data_chunks != whole ||
      maia_queue_data_room(&queue, MAIA_TEST_OUTPUT_BYTES) != 0U) {
    maia_queue_destroy(&queue);
    return maia_test_failed("the unsent output did not take every byte");
  }
  maia_queue_destroy(&queue);

  /* Many small frames end at the chunk bound instead. */
  memset(&queue, 0, sizeof(queue));
  queue.retain = true;
  for (size_t step = 0U; step < MAIA_MAX_PENDING_OUTPUT_CHUNKS + 40U;
       step += 1U) {
    if (maia_test_data(&queue, MAIA_MESSAGE_STDERR_DATA, 1U) != 0 ||
        maia_test_write_head(&queue) != 0 ||
        maia_test_invariant(&queue) != NULL) {
      maia_queue_destroy(&queue);
      return maia_test_failed("small frames passed the chunk bound");
    }
  }
  if (queue.replay_chunks != MAIA_MAX_PENDING_OUTPUT_CHUNKS ||
      queue.replay_head->index != 40U) {
    maia_queue_destroy(&queue);
    return maia_test_failed("the kept frames are not the newest chunks");
  }
  maia_queue_destroy(&queue);
  return 0;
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
                 maia_replay_flood_test() != 0
             ? 1
             : 0;
}
