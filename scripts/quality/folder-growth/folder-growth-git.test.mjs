import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { runIsolatedGit } from "../../lib/process.mjs";
import { checkShrinkOnly } from "../shrink-only.mjs";

import { checkFolderGrowth } from "./folder-growth.mjs";
import {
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

void test("a long file that moves, shrinks or keeps its lines passes", () => {
  assert.deepEqual(
    findingsAfter(
      (root, write) => {
        mkdirSync(join(root, "apps/area/part"), { recursive: true });
        runIsolatedGit({
          arguments: ["mv", "apps/area/moved.ts", "apps/area/part/moved.ts"],
          cwd: root,
        });
        write("apps/area/doc.md", lines(950));
        write("apps/area/grown.ts", lines(400));
        write("apps/area/held.ts", `${lines(449)}// edit\n`);
        write("apps/area/shrunk.ts", lines(449));
      },
      {
        "apps/area/doc.md": lines(900),
        "apps/area/grown.ts": lines(353),
        "apps/area/held.ts": lines(450),
        "apps/area/moved.ts": lines(450),
        "apps/area/shrunk.ts": lines(450),
      },
    ),
    [],
  );
});

void test("a code file that grows past 400 lines fails and says from where", () => {
  const findings = findingsAfter(
    (_root, write) => {
      write("apps/area/edge.ts", lines(401));
      write("apps/area/spec.test.ts", lines(403));
    },
    {
      "apps/area/edge.ts": lines(400),
      "apps/area/spec.test.ts": lines(353),
    },
  );
  assert.equal(findings.length, 2, findings.join("\n"));
  assert.match(
    findings[0] ?? "",
    /^apps\/area\/edge\.ts: grew from 400 to 401 lines, over the limit of 400; a code file over the limit may not gain lines, so split it into files of 400 lines or fewer \(docs\/contributing\/development\.mdx#folders-and-files-stay-small\)\. Code files end in /,
  );
  assert.match(
    findings[1] ?? "",
    /^apps\/area\/spec\.test\.ts: grew from 353 to 403 lines, over the limit of 400;/,
  );
});

void test("a code file already over 400 lines may not gain a line", () => {
  const findings = findingsAfter(
    (_root, write) => {
      write("apps/area/long.ts", lines(451));
      write("apps/area/other.ts", lines(449));
    },
    {
      "apps/area/long.ts": lines(450),
      "apps/area/other.ts": lines(450),
    },
  );
  assert.equal(findings.length, 1, findings.join("\n"));
  assert.match(
    findings[0] ?? "",
    /^apps\/area\/long\.ts: grew from 450 to 451 lines, over the limit of 400;/,
  );
});

void test("a renamed code file that gains lines past 400 fails", () => {
  const findings = findingsAfter(
    (root, write) => {
      mkdirSync(join(root, "apps/area/part"), { recursive: true });
      runIsolatedGit({
        arguments: ["mv", "apps/area/moved.ts", "apps/area/part/moved.ts"],
        cwd: root,
      });
      write("apps/area/part/moved.ts", lines(455));
    },
    { "apps/area/moved.ts": lines(450) },
  );
  assert.equal(findings.length, 1, findings.join("\n"));
  assert.match(
    findings[0] ?? "",
    /^apps\/area\/part\/moved\.ts: grew from 450 to 455 lines, over the limit of 400;/,
  );
});

void test("a code file that git shows no lines for still counts its lines when it grows", () => {
  const findings = findingsAfter(
    (_root, write) => {
      write("apps/area/attribute.ts", lines(460));
      write("apps/area/nul.ts", `\0${lines(460)}`);
    },
    {
      ".gitattributes": "apps/area/attribute.ts -diff\n",
      "apps/area/attribute.ts": lines(450),
      "apps/area/nul.ts": `\0${lines(450)}`,
    },
  );
  assert.equal(findings.length, 2, findings.join("\n"));
  assert.match(
    findings[0] ?? "",
    /^apps\/area\/attribute\.ts: grew from 450 to 460 lines/,
  );
  assert.match(
    findings[1] ?? "",
    /^apps\/area\/nul\.ts: grew from 450 to 460 lines/,
  );
});

void test("a new code file that git shows no lines for still counts its lines", () => {
  const findings = findingsAfter((_root, write) => {
    write(".gitattributes", "apps/area/attribute.ts -diff\n");
    write("apps/area/attribute.ts", lines(450));
    write("apps/area/nul.ts", `\0${lines(450)}`);
  });
  assert.equal(findings.length, 2, findings.join("\n"));
  assert.match(
    findings[0] ?? "",
    /^apps\/area\/attribute\.ts: a new code file of 450 lines/,
  );
  assert.match(
    findings[1] ?? "",
    /^apps\/area\/nul\.ts: a new code file of 450 lines/,
  );
});

void test("a long file renamed from a file that is no code file is a new code file", () => {
  const findings = findingsAfter(
    (root) => {
      mkdirSync(join(root, "apps/area"), { recursive: true });
      runIsolatedGit({
        arguments: ["mv", "docs/big.md", "apps/area/big.ts"],
        cwd: root,
      });
    },
    { "docs/big.md": lines(450) },
  );
  assert.equal(findings.length, 1, findings.join("\n"));
  assert.match(
    findings[0] ?? "",
    /^apps\/area\/big\.ts: a new code file of 450 lines/,
  );
});

void test("a symlink that becomes a long regular file is a new code file", () => {
  inRepository((root, write) => {
    mkdirSync(join(root, "apps/area"), { recursive: true });
    symlinkSync("target", join(root, "apps/area/link.ts"));
    commit(root);
    runIsolatedGit({ arguments: ["branch", "linked"], cwd: root });
    rmSync(join(root, "apps/area/link.ts"));
    write("apps/area/link.ts", lines(450));
    commit(root);
    const findings = checkFolderGrowth(root, "linked");
    assert.equal(findings.length, 1, findings.join("\n"));
    assert.match(
      findings[0] ?? "",
      /^apps\/area\/link\.ts: a new code file of 450 lines/,
    );
  });
});

void test("a code file that a sparse checkout leaves out is a finding, and the folder findings stay", () => {
  inRepository(
    (root, write) => {
      write(`${area}/file10.ts`, code);
      write("apps/area/hidden.ts", lines(450));
      commit(root);
      // The file stays in the index, as in a sparse checkout, and leaves the disk.
      runIsolatedGit({
        arguments: ["update-index", "--skip-worktree", "apps/area/hidden.ts"],
        cwd: root,
      });
      rmSync(join(root, "apps/area/hidden.ts"));
      const findings = checkFolderGrowth(root, "base");
      assert.equal(findings.length, 2, findings.join("\n"));
      assert.match(
        findings[0] ?? "",
        /^scripts\/area: 11 direct files, over the limit of 10;/,
      );
      assert.match(
        findings[1] ?? "",
        /^apps\/area\/hidden\.ts: git lists this code file as changed, but the working tree has no readable file to count its lines;/,
      );
    },
    filesIn(area, 10),
  );
});

void test("a file in conflict counts once in its folder", () => {
  inRepository(
    (root, write) => {
      branchFrom(root, "one", "base");
      write(`${area}/file0.ts`, "const one = 1;\n");
      commit(root);
      branchFrom(root, "two", "base");
      write(`${area}/file0.ts`, "const two = 2;\n");
      commit(root);
      // The index keeps the three versions of the file, as a merge conflict does.
      runIsolatedGit({
        arguments: ["read-tree", "-m", "base", "two", "one"],
        cwd: root,
      });
      assert.deepEqual(checkFolderGrowth(root, "base"), []);
    },
    filesIn(area, 10),
  );
});

void test("a folder over the limit at the base may not gain a file, and may shrink", () => {
  const before = filesIn(area, 12);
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

void test("a folder that a split shrank to 10 may not go back over 10", () => {
  inRepository(
    (root, write) => {
      removeFiles(root, [`${area}/file0.ts`, `${area}/file1.ts`]);
      commit(root);
      write(`${area}/file12.ts`, code);
      commit(root);
      // The older base held 12 files, and 11 stays within that count.
      assert.deepEqual(checkFolderGrowth(root, "base"), []);
      // The base that holds the split has 10 files, and 11 is over it.
      const findings = checkFolderGrowth(root, "HEAD~1");
      assert.equal(findings.length, 1, findings.join("\n"));
      assert.match(
        findings[0] ?? "",
        /^scripts\/area: 11 direct files, over the limit of 10; move files into a scoped subfolder/,
      );
    },
    filesIn(area, 12),
  );
});

void test("a folder at 10 or fewer that goes to 11 fails, whatever it held before", () => {
  const findings = findingsAfter(
    (_root, write) => {
      write(`${area}/file9.ts`, code);
      write(`${area}/file10.ts`, code);
    },
    filesIn(area, 9),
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
    filesIn(area, 9),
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

void test("shrink-only reports a folder that grew and a folder over its limit", () => {
  inRepository(
    (root, write) => {
      writeAll(write, {
        ...filesIn("scripts/other", 12),
        [`${area}/file12.ts`]: code,
      });
      commit(root);
      assert.deepEqual(
        checkShrinkOnly(root, "base").map((finding) => finding.split(";")[0]),
        [
          `${area}: grew from 12 to 13 direct files and is over the limit of 10, so it may not gain files`,
          "scripts/other: 12 direct files, over the limit of 10",
        ],
      );
    },
    filesIn(area, 12),
  );
});
