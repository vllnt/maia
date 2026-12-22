import { describe, expect, it } from "vitest";

import {
  renderCheckDatabaseScript,
  serviceDefinition,
} from "../../host/index.js";

import { databaseRefusal } from "./database-check.js";
import { BACKUP_ONE, NONCE } from "./testing/install-root.js";

const migrated = (lines = "state=p\n"): string =>
  `${lines}restore=unsafe\nreason=migrated\nmarked=80\nlive=81\n`;

describe("the check before a manual rollback", () => {
  const WORKING = "/home/u/.maia/profiles/dev";
  const FOLDER = `${WORKING}/state/maia/state/p/migration-backups/`;

  it("renders a script that only reads: it stops, writes, moves and removes nothing", () => {
    const script = renderCheckDatabaseScript({
      nonce: NONCE,
      root: "/home/u/.maia",
      runtime: "/home/u/.maia/runtime/node-0123456789ab/bin/node",
      service: serviceDefinition({
        home: "/home/u",
        profile: "dev",
        releaseId: "0.0.0-0123456789ab",
        root: "/home/u/.maia",
        runtimeId: "node-0123456789ab",
      }),
    });

    expect(script).not.toMatch(
      /systemctl|\b(?:rm|mv|cp|ln|mkdir|chmod|touch|sync)\b|>>|cat >/u,
    );
    expect(script).toContain("s/^version=//p");
    expect(script).toContain('"$live" -le "$marked"');
    expect(script).not.toContain('"$live" -eq');
  });

  it("allows a rollback the host found nothing in the way of", () => {
    expect(
      databaseRefusal("state=p\nrestore=none\n", "0.0.0-old", WORKING),
    ).toBeUndefined();
  });

  it("names both schemas, the previous release, the folder and the backup the host named", () => {
    const refusal = databaseRefusal(
      migrated(`state=p\nbackup=${BACKUP_ONE}\n`),
      "0.0.0-old",
      WORKING,
    );

    expect(refusal?.code).toBe("step_failed");
    expect(refusal?.message).toBe(
      "The database is at schema 81, and the previous release 0.0.0-old last ran it at schema 80, so it would not start. The rollback did not run and nothing was changed.",
    );
    expect(refusal?.remedy).toContain("never restores the database");
    expect(refusal?.remedy).toContain(
      `The backup of this update is ${FOLDER}${BACKUP_ONE}.`,
    );
    expect(refusal?.remedy).toContain("'maia node update rollback <node>'");
  });

  it("names the folder alone when the host named no backup", () => {
    const refusal = databaseRefusal(migrated(), "0.0.0-old", WORKING);

    expect(refusal?.remedy).toContain(
      `The migration backups are in ${FOLDER}.`,
    );
    expect(refusal?.remedy).not.toContain("The backup of this update");
  });

  it.each([
    [
      "a state name that is a path",
      migrated(`state=../../etc\nbackup=${BACKUP_ONE}\n`),
      "../",
    ],
    [
      "a backup name outside the pattern",
      migrated("state=p\nbackup=$(rm -rf ~).sqlite\n"),
      "rm -rf",
    ],
    [
      "a backup of another shape",
      migrated(`state=p\nbackup=${BACKUP_ONE}.evil\n`),
      ".evil",
    ],
  ])("never prints %s", (_label, stdout, hostile) => {
    const refusal = databaseRefusal(stdout, "0.0.0-old", WORKING);
    const text = `${refusal?.message ?? ""} ${refusal?.remedy ?? ""}`;

    expect(text).not.toContain(hostile);
    expect(text).not.toContain("The backup of this update");
    expect(text).toContain("never restores the database");
  });

  it("gives the generic sentence for a version outside the pattern or a reason Maia does not know", () => {
    const generic =
      "Maia cannot show that the previous release 0.0.0-old opens this database: the host's answer was not one Maia knows. The rollback did not run and nothing was changed.";

    expect(
      databaseRefusal(
        "restore=unsafe\nreason=migrated\nmarked=8; id\nlive=81\n",
        "0.0.0-old",
        WORKING,
      )?.message,
    ).toBe(generic);
    expect(
      databaseRefusal(
        "restore=unsafe\nreason=$(whoami)\n",
        "0.0.0-old",
        WORKING,
      )?.message,
    ).toBe(generic);
    expect(databaseRefusal("", "0.0.0-old", WORKING)?.message).toBe(generic);
  });

  it.each([
    ["many_databases", "more than one profile database exists"],
    [
      "no_marker",
      "the restore point the last install left is missing or incomplete",
    ],
    [
      "no_version",
      "the schema version of the database, now or at the restore point, did not answer",
    ],
  ])("says why for %s", (reason, sentence) => {
    const refusal = databaseRefusal(
      `restore=unsafe\nreason=${reason}\n`,
      "0.0.0-old",
      WORKING,
    );

    expect(refusal?.message).toBe(
      `Maia cannot show that the previous release 0.0.0-old opens this database: ${sentence}. The rollback did not run and nothing was changed.`,
    );
  });
});
