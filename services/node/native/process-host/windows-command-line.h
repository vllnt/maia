#ifndef MAIA_PROCESS_HOST_WINDOWS_COMMAND_LINE_H
#define MAIA_PROCESS_HOST_WINDOWS_COMMAND_LINE_H

#include "protocol.h"

#include <stddef.h>
#include <stdint.h>

typedef struct {
  uint16_t *units;
  size_t length;
} maia_windows_text;

int maia_windows_command_line(const maia_launch *launch,
                              maia_windows_text *output);
int maia_windows_environment_block(const maia_launch *launch,
                                   maia_windows_text *output);
int maia_windows_path(const char *path, maia_windows_text *output);
void maia_windows_text_destroy(maia_windows_text *text);

#endif
