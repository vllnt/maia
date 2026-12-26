import assert from "node:assert/strict";
import { mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { runIsolatedGit } from "../../lib/process.mjs";
import { checkShrinkOnly } from "../shrink/shrink-only.mjs";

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
} from "./testing/fixture.mjs";

const area = "scripts/area";

/**
 * A file of `count` lines that end in CRLF.
 * @param {number} count
 */
const crlf = (count) => lines(count).replaceAll("\n", "\r\n");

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

void test("a base file that git cannot read is a finding about the read, not a new file", () => {
  inRepository(
    (root, write) => {
      write("apps/area/long.ts", lines(451));
      commit(root);
      // The object leaves the clone, as in a partial clone that has not fetched it.
      const id = runIsolatedGit({
        arguments: ["rev-parse", "base:apps/area/long.ts"],
        cwd: root,
      }).trim();
      rmSync(join(root, ".git/objects", id.slice(0, 2), id.slice(2)));
      const findings = checkFolderGrowth(root, "base");
      assert.equal(findings.length, 1, findings.join("\n"));
      assert.match(
        findings[0] ?? "",
        /^apps\/area\/long\.ts: git could not read this code file at the merge base to compare its lines;/,
      );
    },
    { "apps/area/long.ts": lines(450) },
  );
});

void test("line ends and a last line without one count the same in a file and at the base", () => {
  const findings = findingsAfter(
    (_root, write) => {
      write("apps/area/crlf.ts", crlf(450));
      write("apps/area/cut.ts", lines(450).slice(0, -1));
      write("apps/area/ended.ts", lines(450));
      write("apps/area/grown.ts", lines(451));
    },
    {
      "apps/area/crlf.ts": lines(450),
      "apps/area/cut.ts": lines(450),
      "apps/area/ended.ts": lines(450).slice(0, -1),
      "apps/area/grown.ts": crlf(450),
    },
  );
  assert.equal(findings.length, 1, findings.join("\n"));
  assert.match(
    findings[0] ?? "",
    /^apps\/area\/grown\.ts: grew from 450 to 451 lines/,
  );
});

void test("a bare carriage return ends a line, in a new file and at the base", () => {
  const findings = findingsAfter(
    (_root, write) => {
      write("apps/area/grown.ts", "const line = 1;\r".repeat(451));
      write("apps/area/new.ts", "const line = 1;\r".repeat(450));
    },
    { "apps/area/grown.ts": "const line = 1;\r".repeat(450) },
  );
  assert.equal(findings.length, 2, findings.join("\n"));
  assert.match(
    findings[0] ?? "",
    /^apps\/area\/grown\.ts: grew from 450 to 451 lines/,
  );
  assert.match(
    findings[1] ?? "",
    /^apps\/area\/new\.ts: a new code file of 450 lines/,
  );
});

void test("two changes that each grow a file within 400 lines fail as one range, as in a merge group", () => {
  const shared = `// top\n${lines(393)}// end\n`;
  inRepository(
    (root, write) => {
      branchFrom(root, "one", "base");
      write("apps/area/shared.ts", `// one\n// one\n// one\n${shared}`);
      commit(root);
      assert.deepEqual(checkFolderGrowth(root, "base"), []);
      branchFrom(root, "two", "base");
      write("apps/area/shared.ts", `${shared}// two\n// two\n// two\n`);
      commit(root);
      assert.deepEqual(checkFolderGrowth(root, "base"), []);
      // The merge group holds both changes on top of the base it names.
      mergeBranch(root, "one");
      const findings = checkShrinkOnly(root, "base");
      assert.equal(findings.length, 1, findings.join("\n"));
      assert.match(
        findings[0] ?? "",
        /^apps\/area\/shared\.ts: grew from 395 to 401 lines, over the limit of 400;/,
      );
    },
    { "apps/area/shared.ts": shared },
  );
});
