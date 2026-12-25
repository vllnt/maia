// Test-only fixture app for the ignored live dictation test in
// src/voice/dictation_live_fixture.rs. It feeds one audio file through the real
// dictation shim, built with MAIA_DICTATION_FIXTURE, and prints timings.
// Never part of the product build.
#import <Foundation/Foundation.h>

#include "../macos_dictation.h"

static double maia_fixture_started;
static double maia_fixture_first_partial = -1;
static double maia_fixture_ended = -1;
static int maia_fixture_partials = 0;
static dispatch_semaphore_t maia_fixture_done;

static double maia_fixture_ms(void) {
  return [[NSProcessInfo processInfo] systemUptime] * 1000.0 -
         maia_fixture_started;
}

static void maia_fixture_event(void *context, int kind, int code, double level,
                               const char *text) {
  (void)context;
  (void)level;
  double at = maia_fixture_ms();
  if (kind == MAIA_DICTATION_PARTIAL) {
    maia_fixture_partials += 1;
    if (maia_fixture_first_partial < 0) {
      maia_fixture_first_partial = at;
    }
  } else if (kind == MAIA_DICTATION_ENDED_SILENCE) {
    maia_fixture_ended = at;
  } else if (kind == MAIA_DICTATION_FINAL) {
    printf("first_partial_ms=%.0f\n", maia_fixture_first_partial);
    printf("final_after_end_ms=%.0f\n", at - maia_fixture_ended);
    printf("partials=%d\n", maia_fixture_partials);
    printf("final=%s\n", text == NULL ? "" : text);
    dispatch_semaphore_signal(maia_fixture_done);
  } else if (kind == MAIA_DICTATION_ERROR || kind == MAIA_DICTATION_CANCELLED) {
    printf("error=%d kind=%d\n", code, kind);
    dispatch_semaphore_signal(maia_fixture_done);
  }
  fflush(stdout);
}

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    if (argc != 3) {
      fprintf(stderr, "usage: maia-dictation-fixture <locale> <audio>\n");
      return 64;
    }
    maia_fixture_done = dispatch_semaphore_create(0);
    maia_fixture_started = [[NSProcessInfo processInfo] systemUptime] * 1000.0;
    if (!maia_dictation_start_file(argv[1], argv[2], NULL,
                                   maia_fixture_event)) {
      printf("error=busy\n");
      return 2;
    }
    if (dispatch_semaphore_wait(maia_fixture_done,
                                dispatch_time(DISPATCH_TIME_NOW,
                                              60 * NSEC_PER_SEC)) != 0) {
      maia_dictation_cancel();
      printf("error=timeout\n");
      return 3;
    }
  }
  return 0;
}
