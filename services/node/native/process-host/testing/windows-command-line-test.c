#include "../protocol.h"
#include "../windows-command-line.h"

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define MAIA_FIXTURE_PAYLOAD_BYTES 2048U

typedef struct {
  uint8_t bytes[MAIA_FIXTURE_PAYLOAD_BYTES];
  size_t length;
} maia_fixture_writer;

static int maia_fixture_append(maia_fixture_writer *writer, const void *bytes,
                               size_t length) {
  if (length > sizeof(writer->bytes) - writer->length) {
    return -1;
  }
  memcpy(writer->bytes + writer->length, bytes, length);
  writer->length += length;
  return 0;
}

static int maia_fixture_u16(maia_fixture_writer *writer, uint16_t value) {
  uint8_t bytes[2];
  maia_write_u16(bytes, value);
  return maia_fixture_append(writer, bytes, sizeof(bytes));
}

static int maia_fixture_u32(maia_fixture_writer *writer, uint32_t value) {
  uint8_t bytes[4];
  maia_write_u32(bytes, value);
  return maia_fixture_append(writer, bytes, sizeof(bytes));
}

static int maia_fixture_u64(maia_fixture_writer *writer, uint64_t value) {
  uint8_t bytes[8];
  maia_write_u64(bytes, value);
  return maia_fixture_append(writer, bytes, sizeof(bytes));
}

static int maia_fixture_string(maia_fixture_writer *writer, const char *value,
                               bool short_length) {
  const size_t length = strlen(value);
  if ((short_length && length > UINT16_MAX) || length > UINT32_MAX ||
      (short_length ? maia_fixture_u16(writer, (uint16_t)length)
                    : maia_fixture_u32(writer, (uint32_t)length)) != 0) {
    return -1;
  }
  return maia_fixture_append(writer, value, length);
}

static int maia_fixture_launch(maia_fixture_writer *writer,
                               const char *executable,
                               const char *working_directory,
                               bool duplicate_environment, uint16_t target,
                               uint16_t tier) {
  memset(writer, 0, sizeof(*writer));
  return maia_fixture_u16(writer, target) != 0 ||
                 maia_fixture_u16(writer, tier) != 0 ||
                 maia_fixture_u64(writer, 10000U) != 0 ||
                 maia_fixture_u64(writer, 128U * 1024U * 1024U) != 0 ||
                 maia_fixture_u32(writer, 4U) != 0 ||
                 maia_fixture_u64(writer, 10000U) != 0 ||
                 maia_fixture_u16(writer, 1U) != 0 ||
                 maia_fixture_u16(writer, 0U) != 0 ||
                 maia_fixture_string(writer, executable, false) != 0 ||
                 maia_fixture_string(writer, working_directory, false) != 0 ||
                 maia_fixture_u16(writer, 2U) != 0 ||
                 maia_fixture_string(writer, "a b", false) != 0 ||
                 maia_fixture_string(writer, "", false) != 0 ||
                 maia_fixture_u16(writer, 2U) != 0 ||
                 maia_fixture_string(writer, "Path", true) != 0 ||
                 maia_fixture_string(writer, "C:\\Windows", false) != 0 ||
                 maia_fixture_string(writer,
                                     duplicate_environment ? "PATH" : "TEMP",
                                     true) != 0 ||
                 maia_fixture_string(writer, "C:\\Temp", false) != 0 ||
                 maia_fixture_u32(writer, 16U * 1024U) != 0 ||
                 maia_fixture_u32(writer, 64U * 1024U) != 0 ||
                 maia_fixture_u32(writer, 256U * 1024U) != 0
             ? -1
             : 0;
}

static int maia_expect_ascii(const maia_windows_text *text,
                             const char *expected) {
  const size_t length = strlen(expected);
  if (text->length != length) {
    return -1;
  }
  for (size_t index = 0U; index < length; index += 1U) {
    if (text->units[index] != (uint16_t)(unsigned char)expected[index]) {
      return -1;
    }
  }
  return text->units[length] == 0U ? 0 : -1;
}

static int maia_test_unicode_path(void) {
  maia_windows_text text = {0};
  const char input[] = "C:\\Maia\\A\xF0\x9F\x98\x80\xC3\xA9.exe";
  const uint16_t expected[] = {'C', ':',  '\\', 'M',     'a',     'i',
                               'a', '\\', 'A',  0xD83DU, 0xDE00U, 0x00E9U,
                               '.', 'e',  'x',  'e'};
  if (maia_windows_path(input, &text) != 0 ||
      text.length != sizeof(expected) / sizeof(expected[0]) ||
      memcmp(text.units, expected, sizeof(expected)) != 0 ||
      text.units[text.length] != 0U) {
    maia_windows_text_destroy(&text);
    return -1;
  }
  maia_windows_text_destroy(&text);
  return 0;
}

static int maia_test_command_line(void) {
  char *arguments[] = {
      "C:\\Program Files\\app.exe", "plain", "", "a b", "a\"b", "a b\\", NULL};
  maia_launch launch = {
      .argument_count = 5U,
      .arguments = arguments,
  };
  maia_windows_text text = {0};
  const char expected[] =
      "\"C:\\Program Files\\app.exe\" plain \"\" \"a b\" \"a\\\"b\" \"a "
      "b\\\\\"";
  const int result = maia_windows_command_line(&launch, &text) == 0 &&
                             maia_expect_ascii(&text, expected) == 0
                         ? 0
                         : -1;
  maia_windows_text_destroy(&text);
  return result;
}

static int maia_test_environment(void) {
  char *environment[] = {"TEMP=1", "alpha=2", "Path=3", NULL};
  maia_launch launch = {
      .environment = environment,
      .environment_count = 3U,
  };
  maia_windows_text text = {0};
  const uint16_t expected[] = {'a', 'l', 'p', 'h', 'a', '=', '2', 0,
                               'P', 'a', 't', 'h', '=', '3', 0,   'T',
                               'E', 'M', 'P', '=', '1', 0,   0};
  const int result =
      maia_windows_environment_block(&launch, &text) == 0 &&
              text.length == sizeof(expected) / sizeof(expected[0]) &&
              memcmp(text.units, expected, sizeof(expected)) == 0
          ? 0
          : -1;
  maia_windows_text_destroy(&text);
  return result;
}

static int maia_test_native_launch_parser(void) {
  static const char executable[] = "C:\\Maia\\target.exe";
  static const char directory[] = "\\\\server\\share\\work";
  maia_fixture_writer writer;
  maia_launch launch;
  if (maia_fixture_launch(&writer, executable, directory, false,
                          MAIA_TARGET_WIN32_X64,
                          MAIA_TIER_HARD_CONTAINMENT) != 0 ||
      maia_parse_launch(writer.bytes, writer.length, MAIA_TARGET_WIN32_X64,
                        MAIA_TIER_HARD_CONTAINMENT, &launch) != 0) {
    return -1;
  }
  const bool valid = launch.argument_count == 2U &&
                     launch.environment_count == 2U &&
                     launch.pipe_standard_input &&
                     strcmp(launch.executable, executable) == 0 &&
                     strcmp(launch.working_directory, directory) == 0 &&
                     strcmp(launch.arguments[0], executable) == 0 &&
                     strcmp(launch.arguments[1], "a b") == 0 &&
                     strcmp(launch.arguments[2], "") == 0 &&
                     strcmp(launch.environment[0], "Path=C:\\Windows") == 0 &&
                     strcmp(launch.environment[1], "TEMP=C:\\Temp") == 0;
  maia_launch_destroy(&launch);
  return valid ? 0 : -1;
}

static int maia_expect_native_launch_rejected(const char *executable,
                                              bool duplicate_environment,
                                              uint16_t target, uint16_t tier) {
  maia_fixture_writer writer;
  maia_launch launch;
  if (maia_fixture_launch(&writer, executable, "C:\\Maia",
                          duplicate_environment, target, tier) != 0) {
    return -1;
  }
  const int result =
      maia_parse_launch(writer.bytes, writer.length, MAIA_TARGET_WIN32_X64,
                        MAIA_TIER_HARD_CONTAINMENT, &launch);
  if (result == 0) {
    maia_launch_destroy(&launch);
    return -1;
  }
  return 0;
}

static int maia_test_native_launch_rejections(void) {
  static const char *invalid_paths[] = {"C",
                                        "C:",
                                        "\\",
                                        "\\rooted",
                                        "\\\\server",
                                        "\\\\?\\C:\\bad",
                                        "\\\\.\\pipe\\bad"};
  for (size_t index = 0U;
       index < sizeof(invalid_paths) / sizeof(invalid_paths[0]); index += 1U) {
    if (maia_expect_native_launch_rejected(invalid_paths[index], false,
                                           MAIA_TARGET_WIN32_X64,
                                           MAIA_TIER_HARD_CONTAINMENT) != 0) {
      return -1;
    }
  }
  return maia_expect_native_launch_rejected("C:\\Maia\\target.exe", true,
                                            MAIA_TARGET_WIN32_X64,
                                            MAIA_TIER_HARD_CONTAINMENT) != 0 ||
                 maia_expect_native_launch_rejected(
                     "C:\\Maia\\target.exe", false, MAIA_TARGET_DARWIN_ARM64,
                     MAIA_TIER_HARD_CONTAINMENT) != 0 ||
                 maia_expect_native_launch_rejected(
                     "C:\\Maia\\target.exe", false, MAIA_TARGET_WIN32_X64,
                     MAIA_TIER_VOUCHED_RUNTIME) != 0
             ? -1
             : 0;
}

int main(void) {
  if (maia_test_unicode_path() != 0 || maia_test_command_line() != 0 ||
      maia_test_environment() != 0 || maia_test_native_launch_parser() != 0 ||
      maia_test_native_launch_rejections() != 0) {
    (void)fputs("windows_command_line_fixture_failed\n", stderr);
    return 1;
  }
  return 0;
}
