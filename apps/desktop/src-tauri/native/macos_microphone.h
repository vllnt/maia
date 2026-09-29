#pragma once

enum {
  MAIA_MICROPHONE_DENIED = 0,
  MAIA_MICROPHONE_AUTHORIZED = 1,
  MAIA_MICROPHONE_UNAVAILABLE = -1
};

int maia_macos_request_microphone(void);
