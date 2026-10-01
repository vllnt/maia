#ifndef MAIA_PROCESS_HOST_SHA256_H
#define MAIA_PROCESS_HOST_SHA256_H

#include <stddef.h>
#include <stdint.h>

/* SHA-256 (FIPS 180-4) for hosts without a platform digest library. */
typedef struct {
  uint32_t state[8];
  uint64_t length_bits;
  uint8_t block[64];
  size_t block_length;
} maia_sha256_context;

void maia_sha256_init(maia_sha256_context *context);
void maia_sha256_update(maia_sha256_context *context, const uint8_t *bytes,
                        size_t length);
void maia_sha256_final(maia_sha256_context *context, uint8_t output[32]);

#endif
