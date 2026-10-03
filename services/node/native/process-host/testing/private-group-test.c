/*
 * The Linux host's private-group rule against the same cases as
 * src/runtime/process/resource/launch/private-group.test.ts (D-111).
 * Includes linux.c to reach its static functions.
 * `private-group-test host` prints 1 when this user's primary group is its
 * private group, for the lifecycle scenario that runs a 0775 target.
 */
#define main maia_linux_host_main
#include "../linux.c"
#undef main

typedef struct {
  const char *name;
  const char *passwd;
  const char *group;
  const char *user;
  bool private_group;
} group_case;

#define PASSWD "root:x:0:0::/root:/bin/sh\nu:x:1000:1000::/home/u:/bin/bash\n"
#define GROUP "root:x:0:\nsudo:x:27:u\nu:x:1000:\n"

static const group_case group_cases[] = {
    {"a group named after the user, no other member", PASSWD, GROUP, "u", true},
    {"the user listed as its own member", PASSWD, "u:x:1000:u\n", "u", true},
    {"another member", PASSWD, "u:x:1000:v\n", "u", false},
    {"the user and another member", PASSWD, "u:x:1000:u,v\n", "u", false},
    {"a second group with the same gid", PASSWD, "u:x:1000:\nshared:x:1000:\n",
     "u", false},
    {"a primary group with another name", PASSWD, "staff:x:1000:\n", "u", false},
    {"a gid the group file lacks", PASSWD, "root:x:0:\n", "u", false},
    {"another user with the same primary group",
     PASSWD "v:x:1001:1000::/home/v:/bin/sh\n", GROUP, "u", false},
    {"no user name", PASSWD, GROUP, "", false},
    {"a gid field with a space", PASSWD, "u:x: 1000:\n", "u", false},
    {"a member list ending in a comma", PASSWD, "u:x:1000:u,\n", "u", false},
    {"a CRLF line end", PASSWD, "u:x:1000:\r\n", "u", false},
    {"a gid with a leading zero", PASSWD, "u:x:01000:\n", "u", true},
    {"a commented duplicate", PASSWD, GROUP "#u:x:1000:\n", "u", false},
    {"a commented passwd entry with the same primary gid",
     PASSWD "#v:x:1001:1000::/home/v:/bin/sh\n", GROUP, "u", false},
    {"a numeric user name compared as text",
     "1e3:x:1000:1000::/home/u:/bin/sh\n", "1000:x:1000:\n", "1e3", false},
};

typedef struct {
  uid_t uid;
  gid_t gid;
  mode_t mode;
  bool known;
  bool accepted;
} ownership_case;

/* The user is uid 1000 with private gid 1000 unless `known` is false. */
static const ownership_case ownership_cases[] = {
    {1000, 1000, 0755, true, true},  {1000, 1000, 0775, true, true},
    {1000, 1000, 04775, true, true}, {0, 1000, 0775, true, true},
    {0, 27, 0755, true, true},       {1000, 27, 0775, true, false},
    {1000, 1000, 0775, false, false}, {1000, 1000, 0777, true, false},
    {1000, 1000, 0757, true, false}, {1001, 1000, 0755, true, false},
};

static maia_text text_of(const char *value) {
  return (maia_text){.start = value, .length = strlen(value)};
}

static int check_groups(void) {
  int failures = 0;
  for (size_t index = 0U; index < sizeof(group_cases) / sizeof(group_cases[0]);
       index += 1U) {
    const group_case *item = &group_cases[index];
    const maia_private_group found =
        maia_private_group_from(text_of(item->passwd), text_of(item->group),
                                text_of(item->user), 1000U);
    if (found.known != item->private_group ||
        (found.known && found.gid != 1000U)) {
      (void)fprintf(stderr, "FAIL group: %s\n", item->name);
      failures += 1;
    }
  }
  maia_text user;
  if (!maia_account_user(text_of(PASSWD), 1000U, &user) ||
      !maia_account_text_is(user, text_of("u")) ||
      maia_account_user(text_of(PASSWD), 1001U, &user)) {
    (void)fprintf(stderr, "FAIL user lookup\n");
    failures += 1;
  }
  return failures;
}

static int check_ownership(void) {
  int failures = 0;
  for (size_t index = 0U;
       index < sizeof(ownership_cases) / sizeof(ownership_cases[0]);
       index += 1U) {
    const ownership_case *item = &ownership_cases[index];
    struct stat metadata;
    memset(&metadata, 0, sizeof(metadata));
    metadata.st_uid = item->uid;
    metadata.st_gid = item->gid;
    metadata.st_mode = S_IFREG | item->mode;
    const maia_private_group group = {.known = item->known, .gid = 1000U};
    if (maia_user_writes_only(&metadata, 1000U, &group) != item->accepted) {
      (void)fprintf(stderr, "FAIL ownership: uid %u gid %u mode %o\n",
                    (unsigned int)item->uid, (unsigned int)item->gid,
                    (unsigned int)item->mode);
      failures += 1;
    }
  }
  return failures;
}

/* Real files: a test cannot join a private group, so it names the file's own. */
static int check_real_files(void) {
  char directory[] = "/tmp/maia-private-group-XXXXXX";
  if (mkdtemp(directory) == NULL) {
    return 1;
  }
  char path[256];
  (void)snprintf(path, sizeof(path), "%s/codex.js", directory);
  const struct {
    mode_t mode;
    bool own_group;
    bool accepted;
  } cases[] = {{0755, false, true}, {0775, false, false}, {0775, true, true},
               {0777, true, false}, {0757, true, false}};
  int failures = 0;
  for (size_t index = 0U; index < sizeof(cases) / sizeof(cases[0]);
       index += 1U) {
    const int file = open(path, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0700);
    struct stat metadata;
    if (file < 0 || fchmod(file, cases[index].mode) != 0 ||
        fstat(file, &metadata) != 0) {
      failures += 1;
    } else {
      const maia_private_group group = {.known = cases[index].own_group,
                                        .gid = metadata.st_gid};
      if (maia_user_writes_only(&metadata, getuid(), &group) !=
          cases[index].accepted) {
        (void)fprintf(stderr, "FAIL real file mode %o\n",
                      (unsigned int)cases[index].mode);
        failures += 1;
      }
    }
    if (file >= 0) {
      (void)close(file);
    }
  }
  (void)unlink(path);
  (void)rmdir(directory);
  return failures;
}

int main(int argument_count, char **arguments) {
  if (argument_count == 2 && strcmp(arguments[1], "host") == 0) {
    const maia_private_group group = maia_read_private_group();
    (void)printf("%d\n", group.known && group.gid == getgid() ? 1 : 0);
    return 0;
  }
  const int failures = check_groups() + check_ownership() + check_real_files();
  (void)printf("private-group: %d failures\n", failures);
  return failures == 0 ? 0 : 1;
}
