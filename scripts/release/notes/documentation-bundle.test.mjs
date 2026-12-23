import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../../lib/process.mjs";

import {
  checkDocumentationBundle,
  writeDocumentationBundle,
} from "./documentation-bundle.mjs";
import {
  buildReferenceAssets,
  CHANGELOG_NAME,
  DOCS_BUNDLE_NAME,
  REFERENCE_INDEX_NAME,
} from "./reference-assets.mjs";

const script = join(
  dirname(fileURLToPath(import.meta.url)),
  "documentation-bundle.mjs",
);
const sha = "0123456789abcdef0123456789abcdef01234567";
const version = "0.1.0-canary.7";
const tag = `v${version}`;
const logo = Buffer.from("ff0089500a0d", "hex");

/** @param {string} directory @param {Record<string, string | Buffer>} files */
const writeFiles = (directory, files) => {
  Object.entries(files).forEach(([name, content]) => {
    mkdirSync(dirname(join(directory, name)), { recursive: true });
    writeFileSync(join(directory, name), content);
  });
};

/** @param {string} cwd @param {string[]} arguments_ */
const git = (cwd, arguments_) =>
  runIsolatedGit({ arguments: arguments_, cwd }).trim();

/**
 * A repository whose tag holds the docs and the changelog, and whose branch
 * has moved on: its working tree and its tip hold other bytes than the tag.
 * @param {string} work
 */
const taggedRepository = (work) => {
  const repo = join(work, "repo");
  mkdirSync(repo);
  initializeFixtureRepository(repo);
  writeFiles(repo, {
    [CHANGELOG_NAME]: "tagged changelog\n",
    ["docs/assets/logo.bin"]: logo,
    ["docs/guide/page.mdx"]: "tagged page\n",
    ["docs/index.mdx"]: "tagged index\n",
    ["README.md"]: "not in the bundle\n",
  });
  git(repo, ["add", "--all"]);
  git(repo, ["commit", "--quiet", "--message", "chore(release): tagged"]);
  git(repo, ["tag", tag]);
  writeFiles(repo, {
    [CHANGELOG_NAME]: "later changelog\n",
    ["docs/index.mdx"]: "later index\n",
  });
  git(repo, ["commit", "--quiet", "--all", "--message", "docs: later"]);
  writeFiles(repo, { ["docs/index.mdx"]: "uncommitted index\n" });
  return repo;
};

/** The three references the build wrote, as the release job downloads them. @param {string} directory */
const writeReferences = (directory) => {
  mkdirSync(directory);
  buildReferenceAssets({
    sha,
    sources: { cliHelp: {}, configSchema: {}, sdkApi: {} },
    version,
  }).forEach((text, name) => {
    writeFileSync(join(directory, name), text);
  });
};

/** @param {(work: string, repo: string) => void} body */
const withRepository = (body) => {
  const work = mkdtempSync(join(tmpdir(), "maia-docs-bundle-"));
  try {
    body(work, taggedRepository(work));
  } finally {
    rmSync(work, { force: true, recursive: true });
  }
};

/** @param {string} directory @param {string} [release] */
const options = (directory, release = version) => [
  "--directory",
  directory,
  "--sha",
  sha,
  "--version",
  release,
];

/** @param {string} repo @param {string} directory @param {string} [release] */
const write = (repo, directory, release = version) => {
  writeDocumentationBundle({ args: options(directory, release), root: repo });
};

/** @param {string[]} arguments_ */
const tar = (...arguments_) => {
  const result = spawnSync("tar", arguments_, { encoding: "buffer" });
  assert.equal(result.status, 0, String(result.stderr));
  return result.stdout;
};

void test("the bundle holds the docs tree of the tag, and nothing from the working tree or the tip", () => {
  withRepository((work, repo) => {
    const directory = join(work, "out");
    writeReferences(directory);
    write(repo, directory);
    const bundle = join(directory, DOCS_BUNDLE_NAME);
    assert.deepEqual(tar("-tf", bundle).toString().trim().split("\n").sort(), [
      "docs/",
      "docs/assets/",
      "docs/assets/logo.bin",
      "docs/guide/",
      "docs/guide/page.mdx",
      "docs/index.mdx",
    ]);
    assert.equal(
      tar("-xOf", bundle, "docs/index.mdx").toString(),
      "tagged index\n",
    );
    assert.deepEqual(tar("-xOf", bundle, "docs/assets/logo.bin"), logo);
  });
});

void test("the changelog is the tag's copy, and the index lists all five files", () => {
  withRepository((work, repo) => {
    const directory = join(work, "out");
    writeReferences(directory);
    write(repo, directory);
    assert.equal(
      readFileSync(join(directory, CHANGELOG_NAME), "utf8"),
      "tagged changelog\n",
    );
    const index = /** @type {{ assets: Array<{ name: string }> }} */ (
      JSON.parse(readFileSync(join(directory, REFERENCE_INDEX_NAME), "utf8"))
    );
    assert.deepEqual(
      index.assets.map(({ name }) => name),
      [
        "cli-help.json",
        "config-schema.json",
        "sdk-api.json",
        DOCS_BUNDLE_NAME,
        CHANGELOG_NAME,
      ],
    );
    checkDocumentationBundle({ args: options(directory) });
  });
});

// Settings a runner could carry, which change the bytes of `git archive`.
const runnerSettings = {
  ["GIT_CONFIG_COUNT"]: "2",
  ["GIT_CONFIG_KEY_0"]: "core.autocrlf",
  ["GIT_CONFIG_KEY_1"]: "tar.umask",
  ["GIT_CONFIG_VALUE_0"]: "true",
  ["GIT_CONFIG_VALUE_1"]: "0",
};

/** @param {() => void} body */
const underRunnerSettings = (body) => {
  Object.assign(process.env, runnerSettings);
  try {
    body();
  } finally {
    Object.keys(runnerSettings).forEach((name) => {
      Reflect.deleteProperty(process.env, name);
    });
  }
};

void test("the same tag gives the same bytes in another directory and under other Git settings", () => {
  withRepository((work, repo) => {
    const first = join(work, "one");
    const second = join(work, "two");
    writeReferences(first);
    writeReferences(second);
    write(repo, first);
    underRunnerSettings(() => {
      write(repo, second);
    });
    [DOCS_BUNDLE_NAME, CHANGELOG_NAME, REFERENCE_INDEX_NAME].forEach((name) => {
      assert.deepEqual(
        readFileSync(join(second, name)),
        readFileSync(join(first, name)),
        name,
      );
    });
  });
});

void test("it refuses a version with no tag and a tag with no docs", () => {
  withRepository((work, repo) => {
    const directory = join(work, "out");
    writeReferences(directory);
    assert.throws(() => {
      write(repo, directory, "0.1.0-canary.8");
    }, /v0\.1\.0-canary\.8/u);
    git(repo, ["rm", "--quiet", "-rf", "docs"]);
    git(repo, ["commit", "--quiet", "--message", "docs: remove"]);
    git(repo, ["tag", "v0.1.0-canary.10"]);
    assert.throws(() => {
      write(repo, directory, "0.1.0-canary.10");
    }, /pathspec 'docs'/u);
  });
});

void test("it refuses a reference that is missing and options that are incomplete", () => {
  withRepository((work, repo) => {
    const directory = join(work, "out");
    writeReferences(directory);
    rmSync(join(directory, "sdk-api.json"));
    assert.throws(() => {
      write(repo, directory);
    }, /sdk-api\.json is missing/u);
    assert.throws(() => {
      writeDocumentationBundle({
        args: ["--directory", directory],
        root: repo,
      });
    }, /Expected --directory, --sha and --version/u);
  });
});

/** @param {string} cwd @param {string[]} arguments_ */
const run = (cwd, arguments_) =>
  spawnSync(process.execPath, [script, ...arguments_], {
    cwd,
    encoding: "utf8",
  });

void test("the command writes in the checkout it runs in, then checks what it wrote", () => {
  withRepository((work, repo) => {
    const directory = join(work, "out");
    writeReferences(directory);
    const written = run(repo, ["write", ...options(directory)]);
    assert.equal(written.status, 0, written.stderr);
    const passed = run(repo, ["check", ...options(directory)]);
    assert.equal(passed.status, 0, passed.stderr);
    writeFileSync(join(directory, CHANGELOG_NAME), "edited\n");
    const failed = run(repo, ["check", ...options(directory)]);
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /CHANGELOG\.md differs from its entry/u);
    assert.equal(run(repo, ["unknown"]).status, 1);
  });
});
