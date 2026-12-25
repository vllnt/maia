import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { runIsolatedGit } from "../../lib/process.mjs";
import { checkShrinkOnly } from "../shrink-only.mjs";

import {
  baselinePath,
  checkFolderGrowth,
  writeBaseline,
} from "./folder-growth.mjs";
import {
  baselineIn,
  baselineOf,
  branchFrom,
  code,
  commit,
  filesIn,
  findingsAfter,
  inRepository,
  lines,
  mergeBranch,
  removeFiles,
  writeAll,
} from "./testing/fixture.mjs";

const area = "scripts/area";

void test("an 11th file in a folder fails and names the fix", () => {
  const findings = findingsAfter(
    (_root, write) => {
      write(`${area}/file10.ts`, code);
    },
    filesIn(area, 10),
  );
  assert.equal(findings.length, 1, findings.join("\n"));
  assert.match(
    findings[0] ?? "",
    /^scripts\/area: 11 direct files, over the limit of 10; move files into a scoped subfolder \(docs\/contributing\/development\.mdx#folders-and-files-stay-small\)\. Counted: /,
  );
});

void test("a tenth file, and files in a scoped subfolder, pass", () => {
  assert.deepEqual(
    findingsAfter(
      (_root, write) => {
        write(`${area}/file9.ts`, code);
        write(`${area}/sub/file0.ts`, code);
        write("docs/area/note.md", code);
      },
      filesIn(area, 9),
    ),
    [],
  );
});

void test("a new code file of 401 lines fails, and 400 lines pass", () => {
  const findings = findingsAfter((_root, write) => {
    write("apps/area/long.ts", lines(401));
    write("apps/area/edge.ts", lines(400));
    write("apps/area/long.md", lines(500));
  });
  assert.equal(findings.length, 1, findings.join("\n"));
  assert.match(
    findings[0] ?? "",
    /^apps\/area\/long\.ts: a new code file of 401 lines, over the limit of 400; split it into files of 400 lines or fewer \(/,
  );
});

void test("a long file that moves, and one that changes, are not new files", () => {
  assert.deepEqual(
    findingsAfter(
      (root, write) => {
        mkdirSync(join(root, "apps/area/part"), { recursive: true });
        runIsolatedGit({
          arguments: ["mv", "apps/area/moved.ts", "apps/area/part/moved.ts"],
          cwd: root,
        });
        write("apps/area/edited.ts", `${lines(450)}// edit\n`);
      },
      {
        "apps/area/edited.ts": lines(450),
        "apps/area/moved.ts": lines(450),
      },
    ),
    [],
  );
});

void test("a folder over the limit at the base may not gain a file, and may shrink with no baseline change", () => {
  const before = {
    ...filesIn(area, 12),
    ...baselineOf({ [area]: 12 }),
  };
  assert.deepEqual(
    findingsAfter((_root, write) => {
      write(`${area}/sub/file0.ts`, code);
    }, before),
    [],
  );
  const grew = findingsAfter((_root, write) => {
    write(`${area}/file12.ts`, code);
  }, before);
  assert.equal(grew.length, 1, grew.join("\n"));
  assert.match(
    grew[0] ?? "",
    /^scripts\/area: grew from 12 to 13 direct files and is over the limit of 10, so it may not gain files; move files into a scoped subfolder/,
  );
  assert.deepEqual(
    findingsAfter((root) => {
      removeFiles(root, [`${area}/file0.ts`]);
    }, before),
    [],
  );
});

void test("a folder shrunk to 10 at the base may not gain a file, though a stale baseline line names 12", () => {
  const findings = findingsAfter(
    (_root, write) => {
      write(`${area}/file10.ts`, code);
    },
    { ...filesIn(area, 10), ...baselineOf({ [area]: 12 }) },
  );
  assert.equal(findings.length, 1, findings.join("\n"));
  assert.match(
    findings[0] ?? "",
    /^scripts\/area: 11 direct files, over the limit of 10; move files into a scoped subfolder/,
  );
});

void test("a folder at 10 or fewer that goes to 11 fails, though a stale baseline line names it", () => {
  const findings = findingsAfter(
    (_root, write) => {
      write(`${area}/file9.ts`, code);
      write(`${area}/file10.ts`, code);
    },
    { ...filesIn(area, 9), ...baselineOf({ [area]: 12 }) },
  );
  assert.equal(findings.length, 1, findings.join("\n"));
  assert.match(
    findings[0] ?? "",
    /^scripts\/area: 11 direct files, over the limit of 10;/,
  );
});

void test("two changes that each add one file to a folder of nine fail as one range, as in a merge group", () => {
  inRepository(
    (root, write) => {
      branchFrom(root, "one", "base");
      write(`${area}/file9.ts`, code);
      commit(root);
      assert.deepEqual(checkFolderGrowth(root, "base"), []);
      branchFrom(root, "two", "base");
      write(`${area}/file10.ts`, code);
      commit(root);
      assert.deepEqual(checkFolderGrowth(root, "base"), []);
      // The merge group holds both changes on top of the base it names.
      mergeBranch(root, "one");
      const findings = checkShrinkOnly(root, "base");
      assert.equal(findings.length, 1, findings.join("\n"));
      assert.match(
        findings[0] ?? "",
        /^scripts\/area: 11 direct files, over the limit of 10;/,
      );
    },
    { ...filesIn(area, 9), ...baselineOf({}) },
  );
});

void test("git that cannot list the files fails closed", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-folder-growth-"));
  try {
    const findings = checkFolderGrowth(root, "base");
    assert.equal(findings.length, 1, findings.join("\n"));
    assert.match(
      findings[0] ?? "",
      /^Folder growth: git could not list the files/,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("shrink-only reports a folder that grew, a folder over its limit and a baseline line that rose", () => {
  inRepository(
    (root, write) => {
      writeAll(write, {
        ...filesIn("scripts/other", 12),
        ...baselineOf({ [area]: 13 }),
        [`${area}/file12.ts`]: code,
      });
      commit(root);
      assert.deepEqual(
        checkShrinkOnly(root, "base").map((finding) => finding.split(";")[0]),
        [
          `${baselinePath}: "folders › ${area}" grew from 12 to 13`,
          `${area}: grew from 12 to 13 direct files and is over the limit of 10, so it may not gain files`,
          "scripts/other: 12 direct files, over the limit of 10",
        ],
      );
    },
    { ...filesIn(area, 12), ...baselineOf({ [area]: 12 }) },
  );
});

void test("writing the baseline lowers a line and removes one, and keeps the others", () => {
  const before = {
    ...filesIn("scripts/left", 12),
    ...filesIn("scripts/middle", 14),
    ...filesIn("scripts/right", 11),
    ...baselineOf({
      "scripts/left": 12,
      "scripts/middle": 14,
      "scripts/right": 11,
    }),
  };
  inRepository((root) => {
    removeFiles(root, [
      ...["file0", "file1", "file2"].map((name) => `scripts/left/${name}.ts`),
      "scripts/middle/file0.ts",
    ]);
    commit(root);
    writeBaseline(root);
    assert.deepEqual(baselineIn(root), {
      folders: { "scripts/middle": 13, "scripts/right": 11 },
      schemaVersion: 1,
    });
    commit(root);
    assert.deepEqual(checkFolderGrowth(root, "base"), []);
  }, before);
});

void test("writing the baseline refuses a folder that grew and a new folder over the limit", () => {
  const before = {
    ...filesIn("scripts/grown", 12),
    ...baselineOf({ "scripts/grown": 12 }),
  };
  inRepository((root, write) => {
    writeAll(write, {
      ...filesIn("scripts/fresh", 11),
      "scripts/grown/file12.ts": code,
    });
    commit(root);
    const baseline = baselineIn(root);
    assert.throws(
      () => writeBaseline(root),
      /Refusing to write; a baseline only lowers a line or removes one:\nscripts\/fresh: 11 direct files[^]*\nscripts\/grown: grew from 12 to 13 direct files/,
    );
    assert.deepEqual(baselineIn(root), baseline);
  }, before);
});
