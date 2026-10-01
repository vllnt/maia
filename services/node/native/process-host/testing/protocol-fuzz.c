#include "../protocol.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/*
 * Mutation fuzzing of the parsers that read untrusted control bytes: frame
 * headers (maia_parser_*) and launch payloads (maia_parse_launch). Build it
 * with -fsanitize=address,undefined so any out-of-bounds access, undefined
 * behaviour or leak fails the run. The generator is seeded, so a failing
 * seed reproduces exactly.
 */

typedef struct {
  uint64_t state;
} maia_random;

static uint64_t maia_next(maia_random *random) {
  uint64_t value = random->state;
  value ^= value << 13U;
  value ^= value >> 7U;
  value ^= value << 17U;
  random->state = value;
  return value;
}

typedef struct {
  uint8_t bytes[8192];
  size_t length;
} maia_buffer;

static void put_u16(maia_buffer *buffer, uint16_t value) {
  maia_write_u16(buffer->bytes + buffer->length, value);
  buffer->length += 2U;
}

static void put_u32(maia_buffer *buffer, uint32_t value) {
  maia_write_u32(buffer->bytes + buffer->length, value);
  buffer->length += 4U;
}

static void put_u64(maia_buffer *buffer, uint64_t value) {
  maia_write_u64(buffer->bytes + buffer->length, value);
  buffer->length += 8U;
}

static void put_string(maia_buffer *buffer, const char *text, bool short_length) {
  const size_t length = strlen(text);
  if (short_length) {
    put_u16(buffer, (uint16_t)length);
  } else {
    put_u32(buffer, (uint32_t)length);
  }
  memcpy(buffer->bytes + buffer->length, text, length);
  buffer->length += length;
}

/* A launch payload the Linux helper accepts. */
static void valid_launch(maia_buffer *buffer) {
  buffer->length = 0U;
  put_u16(buffer, MAIA_TARGET_LINUX_X64);
  put_u16(buffer, MAIA_TIER_HARD_CONTAINMENT);
  put_u64(buffer, 60000U);
  put_u64(buffer, 512U * 1024U * 1024U);
  put_u32(buffer, 64U);
  put_u64(buffer, 60000U);
  put_u16(buffer, 1U);
  put_u16(buffer, 0U);
  put_string(buffer, "/usr/bin/true", false);
  put_string(buffer, "/tmp", false);
  put_u16(buffer, 2U);
  put_string(buffer, "--flag", false);
  put_string(buffer, "value", false);
  put_u16(buffer, 2U);
  put_string(buffer, "PATH", true);
  put_string(buffer, "/usr/bin:/bin", false);
  put_string(buffer, "HOME", true);
  put_string(buffer, "/tmp", false);
  put_u32(buffer, 16384U);
  put_u32(buffer, 65536U);
  put_u32(buffer, 262144U);
}

static void mutate(maia_random *random, maia_buffer *buffer) {
  const uint64_t operations = 1U + maia_next(random) % 8U;
  for (uint64_t operation = 0U; operation < operations; operation += 1U) {
    const uint64_t choice = maia_next(random) % 4U;
    if (buffer->length == 0U) {
      buffer->bytes[0] = (uint8_t)maia_next(random);
      buffer->length = 1U;
      continue;
    }
    const size_t at = (size_t)(maia_next(random) % buffer->length);
    if (choice == 0U) {
      buffer->bytes[at] = (uint8_t)maia_next(random);
    } else if (choice == 1U) {
      buffer->bytes[at] ^= (uint8_t)(1U << (maia_next(random) % 8U));
    } else if (choice == 2U) {
      buffer->length = at;
    } else if (buffer->length < sizeof(buffer->bytes) - 64U) {
      const size_t extra = (size_t)(maia_next(random) % 64U);
      for (size_t index = 0U; index < extra; index += 1U) {
        buffer->bytes[buffer->length + index] = (uint8_t)maia_next(random);
      }
      buffer->length += extra;
    }
  }
}

static int fuzz_launch(maia_random *random) {
  maia_buffer buffer;
  valid_launch(&buffer);
  maia_launch launch;
  if (maia_parse_launch(buffer.bytes, buffer.length, MAIA_TARGET_LINUX_X64,
                        MAIA_TIER_HARD_CONTAINMENT, &launch) != 0) {
    (void)fprintf(stderr, "the valid launch payload was refused\n");
    return 1;
  }
  maia_launch_destroy(&launch);
  mutate(random, &buffer);
  if (maia_parse_launch(buffer.bytes, buffer.length, MAIA_TARGET_LINUX_X64,
                        MAIA_TIER_HARD_CONTAINMENT, &launch) == 0) {
    maia_launch_destroy(&launch);
  }
  return 0;
}

static void fuzz_frames(maia_random *random, maia_frame_parser *parser) {
  maia_buffer buffer;
  buffer.length = 0U;
  static const uint8_t magic[8] = {'M', 'A', 'I', 'A', 'P', 'H', '0', '3'};
  memcpy(buffer.bytes, magic, sizeof(magic));
  buffer.length = sizeof(magic);
  put_u16(&buffer, MAIA_PROTOCOL_VERSION);
  put_u16(&buffer, MAIA_MESSAGE_STDIN_DATA);
  put_u32(&buffer, 16U);
  for (size_t index = 0U; index < MAIA_NONCE_BYTES + 16U; index += 1U) {
    buffer.bytes[buffer.length + index] = (uint8_t)maia_next(random);
  }
  buffer.length += MAIA_NONCE_BYTES + 16U;
  mutate(random, &buffer);
  parser->length = 0U;
  size_t offset = 0U;
  while (offset < buffer.length) {
    const size_t chunk =
        1U + (size_t)(maia_next(random) % (buffer.length - offset));
    if (maia_parser_append(parser, buffer.bytes + offset, chunk) != 0) {
      return;
    }
    offset += chunk;
    maia_frame frame;
    for (;;) {
      const int parsed = maia_parser_next(parser, &frame);
      if (parsed <= 0) {
        if (parsed < 0) {
          return;
        }
        break;
      }
      maia_parser_consume(parser, &frame);
    }
  }
}

int main(int argument_count, char **arguments) {
  const unsigned long iterations =
      argument_count > 1 ? strtoul(arguments[1], NULL, 10) : 200000UL;
  const unsigned long long seed =
      argument_count > 2 ? strtoull(arguments[2], NULL, 10) : 0x4d414941ULL;
  maia_random random = {.state = seed == 0U ? 1U : seed};
  maia_frame_parser *parser = calloc(1U, sizeof(*parser));
  if (parser == NULL) {
    return 2;
  }
  for (unsigned long iteration = 0UL; iteration < iterations; iteration += 1UL) {
    if (fuzz_launch(&random) != 0) {
      free(parser);
      return 1;
    }
    fuzz_frames(&random, parser);
  }
  free(parser);
  (void)printf("fuzzed %lu launch payloads and frame streams (seed %llu)\n",
               iterations, seed);
  return 0;
}
