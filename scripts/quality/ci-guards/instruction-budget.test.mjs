import assert from "node:assert/strict";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { repositoryRoot } from "../../dev/environment.mjs";
import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../../lib/process.mjs";

import {
  budgetsPath,
  checkGuidePairs,
  checkInstructionBudgets,
  guidesCommand,
  repositoryBudgets,
  writeGuidePairs,
} from "./instruction-budget.mjs";

/** @param {number} count */
const lines = (count) => "rule\n".repeat(count);

/** @param {string} root @param {Readonly<Record<string, string>>} files */
const write = (root, files) => {
  Object.entries(files).forEach(([path, content]) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  });
};

/**
 * A scratch Git repository holding `files`, untracked: the check reads
 * tracked and untracked files alike.
 * @param {Readonly<Record<string, string>>} files
 * @param {(root: string) => void} run
 */
const withFiles = (files, run) => {
  const root = mkdtempSync(join(tmpdir(), "maia-instruction-budget-"));
  try {
    initializeFixtureRepository(root);
    write(root, files);
    run(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

const files = {
  "AGENTS.md": lines(10),
  "apps/cli/AGENTS.md": lines(4),
  "apps/web/README.md": "no instruction file here\n",
};
const table = { "AGENTS.md": 10, "apps/cli/AGENTS.md": 4 };

void test("files at their budgets pass", () => {
  withFiles(files, (root) => {
    assert.deepEqual(checkInstructionBudgets({ root, table }), []);
  });
});

void test("a file that grows past its budget fails and says to shorten it", () => {
  withFiles({ ...files, "apps/cli/AGENTS.md": lines(5) }, (root) => {
    assert.deepEqual(checkInstructionBudgets({ root, table }), [
      "apps/cli/AGENTS.md: 5 lines, over its budget of 4; shorten it and move detail to the docs page it points at",
    ]);
  });
});

void test("a file that shrinks fails until its budget is lowered", () => {
  withFiles({ ...files, "AGENTS.md": lines(8) }, (root) => {
    assert.deepEqual(checkInstructionBudgets({ root, table }), [
      `AGENTS.md: 8 lines, under its budget of 10; lower its budget to 8 in ${budgetsPath} (budgets only go down)`,
    ]);
  });
});

void test("every AGENTS.md at any depth needs a budget, and a budget needs its file", () => {
  withFiles(
    {
      ...files,
      "apps/cli/src/AGENTS.md": lines(2),
      "scripts/AGENTS.md": lines(3),
    },
    (root) => {
      assert.deepEqual(
        checkInstructionBudgets({
          root,
          table: {
            ...table,
            "packages/sdk/AGENTS.md": 2,
            "scripts/AGENTS.md": 3,
          },
        }),
        [
          `apps/cli/src/AGENTS.md: has no line budget; add "apps/cli/src/AGENTS.md": 2 to ${budgetsPath}`,
          `packages/sdk/AGENTS.md: has a line budget but no file; remove its entry from ${budgetsPath}`,
        ],
      );
    },
  );
});

void test("a budget above the base's fails unless a trailer accepts the raise", () => {
  withFiles({ ...files, "AGENTS.md": lines(12) }, (root) => {
    const raised = { ...table, "AGENTS.md": 12 };
    const base = table;
    assert.deepEqual(checkInstructionBudgets({ base, root, table: raised }), [
      'AGENTS.md: its budget rose from 10 to 12; budgets only go down, so shorten it, or accept the raise with an "Instruction-Budget-Accepted: AGENTS.md: <reason>" trailer in a commit and in the last paragraph of the pull request description',
    ]);
    assert.deepEqual(
      checkInstructionBudgets({
        accepted: ["AGENTS.md"],
        base,
        root,
        table: raised,
      }),
      [],
    );
  });
});

/** @param {string} root @param {string} message */
const commitAll = (root, message) => {
  runIsolatedGit({ arguments: ["add", "--all"], cwd: root });
  runIsolatedGit({
    arguments: ["commit", "--quiet", "--allow-empty", "-m", message],
    cwd: root,
  });
};

/**
 * A committed fixture with the budgets on branch `base`, then `change`
 * applied and committed with `message`.
 * @param {(root: string) => void} change @param {string} message
 * @param {(root: string) => void} run
 */
const withChange = (change, message, run) => {
  withFiles(
    { ...files, [budgetsPath]: `${JSON.stringify(table)}\n` },
    (root) => {
      commitAll(root, "chore: add budgets");
      runIsolatedGit({ arguments: ["branch", "base"], cwd: root });
      change(root);
      commitAll(root, message);
      run(root);
    },
  );
};

const grow = (/** @type {string} */ root) => {
  write(root, {
    "AGENTS.md": lines(12),
    [budgetsPath]: `${JSON.stringify({ ...table, "AGENTS.md": 12 })}\n`,
  });
};
const comparison = { base: "base", required: true };

void test("the repository input reads the base's budgets and an accepting trailer since it", () => {
  withChange(grow, "docs: grow AGENTS.md", (root) => {
    assert.equal(
      checkInstructionBudgets(repositoryBudgets(root, comparison)).length,
      1,
    );
    commitAll(
      root,
      "docs: accept it\n\nInstruction-Budget-Accepted: AGENTS.md: one rule needs it",
    );
    assert.deepEqual(
      checkInstructionBudgets(repositoryBudgets(root, comparison)),
      [],
    );
  });
});

void test("a trailer without a colon and a reason accepts nothing", () => {
  ["", ":", ":   "].forEach((reason) => {
    withChange(
      grow,
      `docs: grow\n\nInstruction-Budget-Accepted: AGENTS.md${reason}`,
      (root) => {
        assert.equal(
          checkInstructionBudgets(repositoryBudgets(root, comparison)).length,
          1,
          `"AGENTS.md${reason}"`,
        );
      },
    );
  });
});

void test("an accepted raise fails closed in a shallow clone, whose history could leak old trailers", () => {
  withChange(
    grow,
    "docs: grow\n\nInstruction-Budget-Accepted: AGENTS.md: one rule needs it",
    (root) => {
      const shallow = join(root, "shallow");
      runIsolatedGit({
        arguments: ["clone", "--quiet", "--depth=2", `file://${root}`, shallow],
        cwd: root,
      });
      assert.match(
        checkInstructionBudgets(
          repositoryBudgets(shallow, { base: "HEAD~1", required: true }),
        ).join("\n"),
        /shallow checkout; fetch the full history/u,
      );
    },
  );
});

void test("a renamed AGENTS.md is compared with its base path's budget", () => {
  withChange(
    (root) => {
      mkdirSync(join(root, "apps/cli2"));
      runIsolatedGit({
        arguments: ["mv", "apps/cli/AGENTS.md", "apps/cli2/AGENTS.md"],
        cwd: root,
      });
      write(root, {
        "apps/cli2/AGENTS.md": lines(5),
        [budgetsPath]: `${JSON.stringify({ "AGENTS.md": 10, "apps/cli2/AGENTS.md": 5 })}\n`,
      });
    },
    "docs: move and grow",
    (root) => {
      assert.deepEqual(
        checkInstructionBudgets(
          repositoryBudgets(root, { base: "base", required: true }),
        ).map((finding) => finding.split(";")[0]),
        ["apps/cli2/AGENTS.md: its budget rose from 4 to 5"],
      );
    },
  );
});

void test("a base that CI requires and the clone lacks fails; a local run skips it", () => {
  withFiles(
    { ...files, [budgetsPath]: `${JSON.stringify(table)}\n` },
    (root) => {
      commitAll(root, "chore: add budgets");
      assert.deepEqual(
        checkInstructionBudgets(
          repositoryBudgets(root, { base: "missing", required: true }),
        ),
        [`${budgetsPath}: the base missing is not in this clone; fetch it`],
      );
      assert.deepEqual(
        checkInstructionBudgets(
          repositoryBudgets(root, { base: "missing", required: false }),
        ),
        [],
      );
    },
  );
});

void test("every AGENTS.md in the repository is at its budget", () => {
  assert.deepEqual(
    checkInstructionBudgets(
      repositoryBudgets(undefined, { base: "HEAD", required: true }),
    ),
    [],
  );
});

/** Each guide with its exact copy beside it. */
const paired = {
  "AGENTS.md": lines(10),
  "apps/cli/AGENTS.md": lines(4),
  "apps/cli/CLAUDE.md": lines(4),
  "CLAUDE.md": lines(10),
};

void test("a guide with its exact CLAUDE.md copy passes", () => {
  withFiles(paired, (root) => {
    assert.deepEqual(checkGuidePairs(root), []);
  });
});

void test("a missing, drifted or extra CLAUDE.md fails and names the fix", () => {
  const { ["apps/cli/CLAUDE.md"]: _missing, ...unpaired } = paired;
  const planted = {
    ...unpaired,
    "CLAUDE.md": `${lines(10)}an edit made in the copy\n`,
    "packages/sdk/CLAUDE.md": lines(2),
  };
  withFiles(planted, (root) => {
    assert.deepEqual(checkGuidePairs(root), [
      `CLAUDE.md: differs from AGENTS.md; edit AGENTS.md alone, then run ${guidesCommand}`,
      `apps/cli/CLAUDE.md: missing; it is the copy of apps/cli/AGENTS.md, so run ${guidesCommand}`,
      `packages/sdk/CLAUDE.md: has no AGENTS.md beside it; move its rules into packages/sdk/AGENTS.md and run ${guidesCommand}, or remove it`,
    ]);
  });
});

void test("an extension's guide needs its copy like any other scope", () => {
  const guide = "extensions/maia/board/AGENTS.md";
  withFiles({ ...paired, [guide]: lines(3) }, (root) => {
    assert.deepEqual(checkGuidePairs(root), [
      `extensions/maia/board/CLAUDE.md: missing; it is the copy of ${guide}, so run ${guidesCommand}`,
    ]);
    writeGuidePairs(root);
    assert.deepEqual(checkGuidePairs(root), []);
  });
});

void test("a symlinked CLAUDE.md fails, and the writer replaces the link, never its target", () => {
  const { ["apps/cli/CLAUDE.md"]: _copy, ...unlinked } = paired;
  withFiles(unlinked, (root) => {
    symlinkSync("AGENTS.md", join(root, "apps/cli/CLAUDE.md"));
    assert.deepEqual(checkGuidePairs(root), [
      `apps/cli/CLAUDE.md: is not a regular file; it is the copy of apps/cli/AGENTS.md, so run ${guidesCommand}`,
    ]);
  });
  withFiles({ ...unlinked, "apps/cli/README.md": "readme\n" }, (root) => {
    symlinkSync("README.md", join(root, "apps/cli/CLAUDE.md"));
    assert.deepEqual(writeGuidePairs(root), ["apps/cli/CLAUDE.md"]);
    assert.equal(
      readFileSync(join(root, "apps/cli/README.md"), "utf8"),
      "readme\n",
    );
    assert.ok(lstatSync(join(root, "apps/cli/CLAUDE.md")).isFile());
    assert.deepEqual(checkGuidePairs(root), []);
  });
});

void test("a CLAUDE.md that Git ignores fails, though its bytes match", () => {
  withFiles({ ...paired, ".gitignore": "apps/cli/CLAUDE.md\n" }, (root) => {
    assert.deepEqual(checkGuidePairs(root), [
      `apps/cli/CLAUDE.md: Git ignores it; remove the ignore rule so the copy of apps/cli/AGENTS.md is committed`,
    ]);
  });
});

void test("the writer makes each copy exact and leaves an extra CLAUDE.md for a person", () => {
  const planted = {
    "AGENTS.md": lines(10),
    "apps/cli/AGENTS.md": lines(4),
    "CLAUDE.md": lines(3),
    "packages/sdk/CLAUDE.md": lines(2),
  };
  withFiles(planted, (root) => {
    assert.deepEqual(writeGuidePairs(root), [
      "CLAUDE.md",
      "apps/cli/CLAUDE.md",
    ]);
    assert.deepEqual(writeGuidePairs(root), []);
    assert.equal(
      readFileSync(join(root, "apps/cli/CLAUDE.md"), "utf8"),
      lines(4),
    );
    assert.deepEqual(checkGuidePairs(root), [
      `packages/sdk/CLAUDE.md: has no AGENTS.md beside it; move its rules into packages/sdk/AGENTS.md and run ${guidesCommand}, or remove it`,
    ]);
  });
});

void test("every AGENTS.md in the repository has its exact CLAUDE.md copy", () => {
  assert.deepEqual(checkGuidePairs(repositoryRoot), []);
});
