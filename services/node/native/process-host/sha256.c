#include "sha256.h"

#include <string.h>

static const uint32_t maia_sha256_constants[64] = {
    0x428a2f98U, 0x71374491U, 0xb5c0fbcfU, 0xe9b5dba5U, 0x3956c25bU,
    0x59f111f1U, 0x923f82a4U, 0xab1c5ed5U, 0xd807aa98U, 0x12835b01U,
    0x243185beU, 0x550c7dc3U, 0x72be5d74U, 0x80deb1feU, 0x9bdc06a7U,
    0xc19bf174U, 0xe49b69c1U, 0xefbe4786U, 0x0fc19dc6U, 0x240ca1ccU,
    0x2de92c6fU, 0x4a7484aaU, 0x5cb0a9dcU, 0x76f988daU, 0x983e5152U,
    0xa831c66dU, 0xb00327c8U, 0xbf597fc7U, 0xc6e00bf3U, 0xd5a79147U,
    0x06ca6351U, 0x14292967U, 0x27b70a85U, 0x2e1b2138U, 0x4d2c6dfcU,
    0x53380d13U, 0x650a7354U, 0x766a0abbU, 0x81c2c92eU, 0x92722c85U,
    0xa2bfe8a1U, 0xa81a664bU, 0xc24b8b70U, 0xc76c51a3U, 0xd192e819U,
    0xd6990624U, 0xf40e3585U, 0x106aa070U, 0x19a4c116U, 0x1e376c08U,
    0x2748774cU, 0x34b0bcb5U, 0x391c0cb3U, 0x4ed8aa4aU, 0x5b9cca4fU,
    0x682e6ff3U, 0x748f82eeU, 0x78a5636fU, 0x84c87814U, 0x8cc70208U,
    0x90befffaU, 0xa4506cebU, 0xbef9a3f7U, 0xc67178f2U};

static uint32_t maia_rotate_right(uint32_t value, uint32_t count) {
  return (value >> count) | (value << (32U - count));
}

static void maia_sha256_block(maia_sha256_context *context,
                              const uint8_t block[64]) {
  uint32_t schedule[64];
  for (size_t index = 0U; index < 16U; index += 1U) {
    schedule[index] = ((uint32_t)block[index * 4U] << 24U) |
                      ((uint32_t)block[index * 4U + 1U] << 16U) |
                      ((uint32_t)block[index * 4U + 2U] << 8U) |
                      (uint32_t)block[index * 4U + 3U];
  }
  for (size_t index = 16U; index < 64U; index += 1U) {
    const uint32_t first = schedule[index - 15U];
    const uint32_t second = schedule[index - 2U];
    const uint32_t sigma0 = maia_rotate_right(first, 7U) ^
                            maia_rotate_right(first, 18U) ^ (first >> 3U);
    const uint32_t sigma1 = maia_rotate_right(second, 17U) ^
                            maia_rotate_right(second, 19U) ^ (second >> 10U);
    schedule[index] =
        schedule[index - 16U] + sigma0 + schedule[index - 7U] + sigma1;
  }
  uint32_t a = context->state[0];
  uint32_t b = context->state[1];
  uint32_t c = context->state[2];
  uint32_t d = context->state[3];
  uint32_t e = context->state[4];
  uint32_t f = context->state[5];
  uint32_t g = context->state[6];
  uint32_t h = context->state[7];
  for (size_t index = 0U; index < 64U; index += 1U) {
    const uint32_t sum1 = maia_rotate_right(e, 6U) ^ maia_rotate_right(e, 11U) ^
                          maia_rotate_right(e, 25U);
    const uint32_t choose = (e & f) ^ (~e & g);
    const uint32_t first = h + sum1 + choose + maia_sha256_constants[index] +
                           schedule[index];
    const uint32_t sum0 = maia_rotate_right(a, 2U) ^ maia_rotate_right(a, 13U) ^
                          maia_rotate_right(a, 22U);
    const uint32_t majority = (a & b) ^ (a & c) ^ (b & c);
    const uint32_t second = sum0 + majority;
    h = g;
    g = f;
    f = e;
    e = d + first;
    d = c;
    c = b;
    b = a;
    a = first + second;
  }
  context->state[0] += a;
  context->state[1] += b;
  context->state[2] += c;
  context->state[3] += d;
  context->state[4] += e;
  context->state[5] += f;
  context->state[6] += g;
  context->state[7] += h;
}

void maia_sha256_init(maia_sha256_context *context) {
  static const uint32_t initial[8] = {0x6a09e667U, 0xbb67ae85U, 0x3c6ef372U,
                                      0xa54ff53aU, 0x510e527fU, 0x9b05688cU,
                                      0x1f83d9abU, 0x5be0cd19U};
  memcpy(context->state, initial, sizeof(initial));
  context->length_bits = 0U;
  context->block_length = 0U;
}

void maia_sha256_update(maia_sha256_context *context, const uint8_t *bytes,
                        size_t length) {
  for (size_t index = 0U; index < length; index += 1U) {
    context->block[context->block_length] = bytes[index];
    context->block_length += 1U;
    context->length_bits += 8U;
    if (context->block_length == 64U) {
      maia_sha256_block(context, context->block);
      context->block_length = 0U;
    }
  }
}

void maia_sha256_final(maia_sha256_context *context, uint8_t output[32]) {
  const uint64_t length_bits = context->length_bits;
  context->block[context->block_length] = 0x80U;
  context->block_length += 1U;
  if (context->block_length > 56U) {
    memset(context->block + context->block_length, 0,
           64U - context->block_length);
    maia_sha256_block(context, context->block);
    context->block_length = 0U;
  }
  memset(context->block + context->block_length, 0,
         56U - context->block_length);
  for (size_t index = 0U; index < 8U; index += 1U) {
    context->block[63U - index] = (uint8_t)(length_bits >> (index * 8U));
  }
  maia_sha256_block(context, context->block);
  for (size_t index = 0U; index < 8U; index += 1U) {
    output[index * 4U] = (uint8_t)(context->state[index] >> 24U);
    output[index * 4U + 1U] = (uint8_t)(context->state[index] >> 16U);
    output[index * 4U + 2U] = (uint8_t)(context->state[index] >> 8U);
    output[index * 4U + 3U] = (uint8_t)context->state[index];
  }
  memset(context, 0, sizeof(*context));
}
