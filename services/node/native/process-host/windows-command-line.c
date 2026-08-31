#include "windows-command-line.h"

#include <stdbool.h>
#include <stdlib.h>
#include <string.h>

#define MAIA_WINDOWS_MAX_COMMAND_UNITS 32766U
#define MAIA_WINDOWS_MAX_ENVIRONMENT_UNITS 32767U
#define MAIA_WINDOWS_MAX_PATH_UNITS 32766U

typedef struct {
  uint16_t *units;
  size_t capacity;
  size_t length;
} maia_windows_builder;

static int maia_builder_initialize(maia_windows_builder *builder,
                                   size_t capacity) {
  memset(builder, 0, sizeof(*builder));
  builder->units = calloc(capacity + 1U, sizeof(*builder->units));
  if (builder->units == NULL) {
    return -1;
  }
  builder->capacity = capacity;
  return 0;
}

static int maia_builder_unit(maia_windows_builder *builder, uint16_t unit) {
  if (builder->length >= builder->capacity) {
    return -1;
  }
  builder->units[builder->length++] = unit;
  return 0;
}

static int maia_builder_units(maia_windows_builder *builder, uint16_t unit,
                              size_t count) {
  if (count > builder->capacity - builder->length) {
    return -1;
  }
  for (size_t index = 0U; index < count; index += 1U) {
    builder->units[builder->length++] = unit;
  }
  return 0;
}

static int maia_utf8_code_point(const uint8_t *bytes, size_t length,
                                size_t *offset, uint32_t *code_point) {
  if (*offset >= length) {
    return -1;
  }
  const uint8_t first = bytes[*offset];
  size_t continuation = 0U;
  uint32_t value = 0U;
  uint32_t minimum = 0U;
  if (first == 0U) {
    return -1;
  }
  if (first < 0x80U) {
    continuation = 0U;
    value = first;
  } else if (first >= 0xC2U && first <= 0xDFU) {
    continuation = 1U;
    value = first & 0x1FU;
    minimum = 0x80U;
  } else if (first >= 0xE0U && first <= 0xEFU) {
    continuation = 2U;
    value = first & 0x0FU;
    minimum = 0x800U;
  } else if (first >= 0xF0U && first <= 0xF4U) {
    continuation = 3U;
    value = first & 0x07U;
    minimum = 0x10000U;
  } else {
    return -1;
  }
  if (*offset + continuation >= length) {
    return -1;
  }
  for (size_t part = 1U; part <= continuation; part += 1U) {
    const uint8_t next = bytes[*offset + part];
    if ((next & 0xC0U) != 0x80U) {
      return -1;
    }
    value = (value << 6U) | (uint32_t)(next & 0x3FU);
  }
  if (value < minimum || value > 0x10FFFFU ||
      (value >= 0xD800U && value <= 0xDFFFU)) {
    return -1;
  }
  *offset += continuation + 1U;
  *code_point = value;
  return 0;
}

static int maia_builder_utf8(maia_windows_builder *builder, const char *value) {
  const uint8_t *bytes = (const uint8_t *)value;
  const size_t length = strlen(value);
  for (size_t offset = 0U; offset < length;) {
    uint32_t code_point = 0U;
    if (maia_utf8_code_point(bytes, length, &offset, &code_point) != 0) {
      return -1;
    }
    if (code_point <= 0xFFFFU) {
      if (maia_builder_unit(builder, (uint16_t)code_point) != 0) {
        return -1;
      }
    } else {
      const uint32_t surrogate = code_point - 0x10000U;
      if (maia_builder_unit(builder,
                            (uint16_t)(0xD800U + (surrogate >> 10U))) != 0 ||
          maia_builder_unit(builder,
                            (uint16_t)(0xDC00U + (surrogate & 0x3FFU))) != 0) {
        return -1;
      }
    }
  }
  return 0;
}

static int maia_windows_utf8(const char *value, size_t capacity,
                             maia_windows_text *output) {
  maia_windows_builder builder;
  if (maia_builder_initialize(&builder, capacity) != 0 ||
      maia_builder_utf8(&builder, value) != 0) {
    free(builder.units);
    return -1;
  }
  output->units = builder.units;
  output->length = builder.length;
  return 0;
}

static bool maia_argument_requires_quotes(const maia_windows_text *argument) {
  if (argument->length == 0U) {
    return true;
  }
  for (size_t index = 0U; index < argument->length; index += 1U) {
    const uint16_t unit = argument->units[index];
    if (unit == (uint16_t)' ' || unit == (uint16_t)'\t' ||
        unit == (uint16_t)'"') {
      return true;
    }
  }
  return false;
}

static int maia_builder_argument(maia_windows_builder *builder,
                                 const char *value) {
  maia_windows_text argument = {0};
  if (maia_windows_utf8(value, MAIA_WINDOWS_MAX_COMMAND_UNITS, &argument) !=
      0) {
    return -1;
  }
  const bool quoted = maia_argument_requires_quotes(&argument);
  if (quoted && maia_builder_unit(builder, (uint16_t)'"') != 0) {
    maia_windows_text_destroy(&argument);
    return -1;
  }
  size_t backslashes = 0U;
  for (size_t index = 0U; index < argument.length; index += 1U) {
    const uint16_t unit = argument.units[index];
    if (unit == (uint16_t)'\\') {
      backslashes += 1U;
      continue;
    }
    if (unit == (uint16_t)'"') {
      if (maia_builder_units(builder, (uint16_t)'\\', backslashes * 2U + 1U) !=
              0 ||
          maia_builder_unit(builder, unit) != 0) {
        maia_windows_text_destroy(&argument);
        return -1;
      }
    } else if (maia_builder_units(builder, (uint16_t)'\\', backslashes) != 0 ||
               maia_builder_unit(builder, unit) != 0) {
      maia_windows_text_destroy(&argument);
      return -1;
    }
    backslashes = 0U;
  }
  const size_t trailing = quoted ? backslashes * 2U : backslashes;
  const int result =
      maia_builder_units(builder, (uint16_t)'\\', trailing) != 0 ||
              (quoted && maia_builder_unit(builder, (uint16_t)'"') != 0)
          ? -1
          : 0;
  maia_windows_text_destroy(&argument);
  return result;
}

int maia_windows_command_line(const maia_launch *launch,
                              maia_windows_text *output) {
  memset(output, 0, sizeof(*output));
  maia_windows_builder builder;
  if (launch->arguments == NULL || launch->arguments[0] == NULL ||
      maia_builder_initialize(&builder, MAIA_WINDOWS_MAX_COMMAND_UNITS) != 0) {
    return -1;
  }
  for (size_t index = 0U; index < (size_t)launch->argument_count + 1U;
       index += 1U) {
    if ((index > 0U && maia_builder_unit(&builder, (uint16_t)' ') != 0) ||
        maia_builder_argument(&builder, launch->arguments[index]) != 0) {
      free(builder.units);
      return -1;
    }
  }
  output->units = builder.units;
  output->length = builder.length;
  return 0;
}

static unsigned char maia_ascii_upper(unsigned char value) {
  return value >= (unsigned char)'a' && value <= (unsigned char)'z'
             ? (unsigned char)(value - (unsigned char)'a' + (unsigned char)'A')
             : value;
}

static int maia_environment_compare(const void *left_pointer,
                                    const void *right_pointer) {
  const char *left = *(const char *const *)left_pointer;
  const char *right = *(const char *const *)right_pointer;
  for (size_t index = 0U;; index += 1U) {
    const unsigned char left_value =
        maia_ascii_upper((unsigned char)left[index]);
    const unsigned char right_value =
        maia_ascii_upper((unsigned char)right[index]);
    if (left_value != right_value || left_value == 0U) {
      return (int)left_value - (int)right_value;
    }
  }
}

int maia_windows_environment_block(const maia_launch *launch,
                                   maia_windows_text *output) {
  memset(output, 0, sizeof(*output));
  maia_windows_builder builder;
  char **entries = NULL;
  if (maia_builder_initialize(&builder, MAIA_WINDOWS_MAX_ENVIRONMENT_UNITS) !=
      0) {
    return -1;
  }
  if (launch->environment_count > 0U) {
    entries = malloc((size_t)launch->environment_count * sizeof(*entries));
    if (entries == NULL) {
      free(builder.units);
      return -1;
    }
    memcpy(entries, launch->environment,
           (size_t)launch->environment_count * sizeof(*entries));
    qsort(entries, launch->environment_count, sizeof(*entries),
          maia_environment_compare);
  }
  for (uint16_t index = 0U; index < launch->environment_count; index += 1U) {
    if (maia_builder_utf8(&builder, entries[index]) != 0 ||
        maia_builder_unit(&builder, 0U) != 0) {
      free(entries);
      free(builder.units);
      return -1;
    }
  }
  free(entries);
  if (maia_builder_unit(&builder, 0U) != 0 ||
      (launch->environment_count == 0U &&
       maia_builder_unit(&builder, 0U) != 0)) {
    free(builder.units);
    return -1;
  }
  output->units = builder.units;
  output->length = builder.length;
  return 0;
}

int maia_windows_path(const char *path, maia_windows_text *output) {
  memset(output, 0, sizeof(*output));
  return maia_windows_utf8(path, MAIA_WINDOWS_MAX_PATH_UNITS, output);
}

void maia_windows_text_destroy(maia_windows_text *text) {
  free(text->units);
  memset(text, 0, sizeof(*text));
}
