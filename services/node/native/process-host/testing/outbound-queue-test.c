#include "../protocol.h"

#include <errno.h>
#include <stdbool.h>
#include <stdint.h>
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

int main(void) {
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
