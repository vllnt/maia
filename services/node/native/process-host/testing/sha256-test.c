#include "../sha256.h"

#include <stdio.h>
#include <string.h>

/* FIPS 180-4 test vectors, plus inputs that cross block boundaries. */
static int check(const char *label, const char *input, size_t repeat,
                 const char *expected) {
  maia_sha256_context context;
  uint8_t digest[32];
  char hex[65];
  maia_sha256_init(&context);
  for (size_t index = 0U; index < repeat; index += 1U) {
    maia_sha256_update(&context, (const uint8_t *)input, strlen(input));
  }
  maia_sha256_final(&context, digest);
  for (size_t index = 0U; index < 32U; index += 1U) {
    (void)snprintf(hex + index * 2U, 3U, "%02x", digest[index]);
  }
  if (strcmp(hex, expected) != 0) {
    (void)fprintf(stderr, "%s: %s != %s\n", label, hex, expected);
    return 1;
  }
  return 0;
}

int main(void) {
  int failures = 0;
  failures += check("empty", "", 1U,
                    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  failures += check("abc", "abc", 1U,
                    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  failures += check(
      "two blocks", "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq", 1U,
      "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
  failures += check("million a", "a", 1000000U,
                    "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0");
  return failures == 0 ? 0 : 1;
}
