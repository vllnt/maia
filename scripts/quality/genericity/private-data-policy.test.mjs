import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";

import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../../lib/process.mjs";
import { assertPublicMarkdown } from "../../release/npm-packages.mjs";

import { runGenericity } from "./genericity.mjs";
import { privateDataMatcher } from "./private-data-policy.mjs";

/**
 * Made-up values, one per class, built from plainly fake parts: none names a
 * real account, host, network or deployment.
 */
const fakeHome = ["", "home", "fixture-account", "notes"].join("/");
const fakeMacHome = ["", "Users", "fixture-account", "notes"].join("/");
const fakeWindowsHome = ["C:", "Users", "fixture-account", "notes"].join("\\");
const fakeRfc1918 = ["10", "20", "30", "40"].join(".");
const fakeClassB = ["172", "20", "1", "2"].join(".");
const fakeClassC = ["192", "168", "7", "8"].join(".");
const fakeCgnat = ["100", "100", "1", "2"].join(".");
const fakeLinkLocal = ["169", "254", "3", "4"].join(".");
const fakeUla = ["fd00", "", "1"].join(":");
const fakeIpv6LinkLocal = ["fe80", "", "1"].join(":");
const fakeZone = ["nas", "home", "arpa"].join(".");
const fakeInternal = ["db", "internal"].join(".");
/** @param {ReadonlyArray<string>} labels */
const host = (...labels) => labels.join(".");
const fakeTerm = "zeta-fixture-private";

/** Every class, with a value of it, as `[kind, value]`. */
const classes = /** @type {const} */ ([
  ["user-home path", fakeHome],
  ["private address", fakeRfc1918],
  ["private hostname", fakeZone],
  ["private hostname", `https://${fakeInternal}/`],
  ["private term", fakeTerm],
]);

/** What always passes: placeholders, documentation ranges and loopback. */
const allowed = [
  "$HOME/notes and ~/notes",
  "/home/<user>/notes, /Users/$USER/notes, C:\\Users\\%USERNAME%\\notes",
  "/home/runner/work/x and https://example.com/home/notes",
  "user@example.com",
  "192.0.2.1, 198.51.100.7 and 203.0.113.250",
  "127.0.0.1, ::1 and 2001:db8::1",
  "the ranges 10.0.0.0/8, 100.64.0.0/10 and fc00::/7",
  "version 1.10.0.0-canary and 8.8.8.8",
  "panel.example.internal, host.internal.example and <host>.home.arpa",
  "https://panel.example.internal/ and https://api.internal.example.com/v1",
  "a Node at <host>.lan, and input.local or result.local in code",
  "config.internal, obj.lan, x.corp, site.intranet and state.internal.count",
  'options.internal.ts, import { flag } from "./options.internal.js"',
  "localhost.localdomain and http://localhost.localdomain:8080/",
  "https://host.internal.example/ and ssh://git@host.internal.example:22/x",
  "file://host.example.local/tmp and reading.remote.value.local in code",
  "host: db.internal and const x = ok?config.internal:0;",
  'import x from "@acme.internal/pkg" and https://svc.internal@example.com/',
  String.raw`const link = /^harness\/[^/]+\/home\/tmp\//u;`,
  "https://example.com/a.b.internal and https://example.com/x/staging.acme.lan",
  "https://cdn.example.com/assets/internal.bundle.js",
  'internal.bundle.js, docs/internal.api.md and "./internal.options.ts"',
  "internal.state.count, app.config.internal and host: db.acme.internal",
  "obj.home.arpa._cache and const y = obj.home.arpa_x;",
  [`https://${host("svc", "internal")}`, "8080@example.com/"].join(":"),
];

const matches = privateDataMatcher({ terms: [fakeTerm] });

void test("finds each class, naming the class and line, never the value", () => {
  [
    ["user-home path", fakeHome],
    ["user-home path", fakeMacHome],
    ["user-home path", fakeWindowsHome],
    ["private address", fakeRfc1918],
    ["private address", fakeClassB],
    ["private address", fakeClassC],
    ["private address", fakeCgnat],
    ["private address", fakeLinkLocal],
    ["private address", `[${fakeUla}]:7788`],
    ["private address", `${fakeIpv6LinkLocal}%eth0`],
    ["private term", fakeTerm.toUpperCase()],
  ].forEach(([kind, value]) => {
    assert.deepEqual(
      matches(`clean line\nseen at ${String(value)} today`),
      [{ kind, line: 2 }],
      String(kind),
    );
  });
});

void test("finds a private-zone name anywhere, and other private names in a host's place", () => {
  [
    ["private hostname", `https://${fakeZone}:8443/`],
    ["private hostname", host("example", "box", "home", "arpa")],
    ["private hostname", host("NAS", "Home", "Arpa")],
    ["private hostname", host("api", "svc", "cluster", "local")],
    ["private hostname", `https://${fakeInternal}/v1/health`],
    ["private hostname", `postgres://app@${fakeInternal}:5432/app`],
    ["private hostname", `${fakeInternal}:5432`],
    [
      "private hostname",
      `https://${host("internal", "example-corp", "test")}/api`,
    ],
    ["private hostname", `${host("internal", "example-corp", "test")}:443`],
    [
      "private hostname",
      `https://${host("example", "acme-prod", "internal")}/`,
    ],
    ["private hostname", `alice@${host("printer", "lan")}`],
    ["private hostname", `git@${host("git", "corp")}:org/repo.git`],
    ["private hostname", `http://${host("wiki", "intranet")}:8080/`],
    ["private hostname", `ssh ${host("box", "localdomain")}:22`],
  ].forEach(([kind, value]) => {
    assert.deepEqual(
      matches(`clean line\nseen at ${String(value)} today`),
      [{ kind, line: 2 }],
      String(value),
    );
  });
});

void test("finds a JSON-escaped, three-label, mDNS or underscored private name", () => {
  [
    `{"url":"https:\\/\\/${fakeInternal}\\/v1"}`,
    `deployed to ${host("staging", "acme", "corp")} today`,
    `host: ${host("db", "acme", "lan")}`,
    `https://${host("alice-macbook", "local")}:7788/`,
    `ssh alice@${host("nas", "local")}`,
    `https://${host("my_db", "internal")}/v1`,
    host("my_nas", "home", "arpa"),
  ].forEach((value) => {
    assert.deepEqual(
      matches(value),
      [{ kind: "private hostname", line: 1 }],
      value,
    );
  });
});

/** A tool's JSON stdout inside a JSONL frame: its `\\/` escapes twice. */
const nested = JSON.stringify({
  stdout: JSON.stringify({ url: `https://${fakeInternal}/v1` }).replaceAll(
    "/",
    "\\/",
  ),
});

void test("finds a private name behind a \\u, nested JSON, a root dot or a non-ASCII label", () => {
  [
    String.raw`https:\u002f\u002f${fakeInternal}/v1`,
    String.raw`https:\/\u002f${fakeInternal}/v1`,
    String.raw`https:\u{2f}\u{2F}${host("api", "internal")}/v1`,
    nested,
    `${fakeInternal}.:5432`,
    `https://user.@${fakeInternal}/`,
    `https://${host("münchen", "internal")}/`,
    `https://${host("db", "café", "internal")}/`,
    host("café", "acme", "lan"),
    host("café", "home", "arpa"),
  ].forEach((value) => {
    assert.deepEqual(
      matches(value),
      [{ kind: "private hostname", line: 1 }],
      value,
    );
  });
});

void test("reads an escaped private name in a recorded replay fixture", () => {
  [`{"url":"https:\\/\\/${fakeInternal}\\/v1"}`, nested].forEach((value) => {
    assert.deepEqual(
      matches(value, "services/node/src/harness/replay/fixtures/run.jsonl"),
      [{ kind: "private hostname", line: 1 }],
      value,
    );
  });
  assert.deepEqual(matches(fakeHome.replaceAll("/", String.raw`\u002f`)), [
    { kind: "user-home path", line: 1 },
  ]);
});

void test("passes every placeholder, documentation range and loopback", () => {
  allowed.forEach((line) => {
    assert.deepEqual(matches(line), [], line);
  });
});

void test("flags an address a URL path, a host prefix or set host bits follow", () => {
  [
    `http://${fakeClassC}/admin`,
    `curl ${fakeRfc1918}/v1/health`,
    `${fakeRfc1918}/32`,
    `${fakeCgnat}/32`,
    `${fakeRfc1918}/8`,
    `${fakeUla}/128`,
    `${fakeUla}/64`,
  ].forEach((line) => {
    assert.deepEqual(
      matches(line),
      [{ kind: "private address", line: 1 }],
      line,
    );
  });
  [
    "10.0.0.0/8",
    "172.16.0.0/12",
    "100.64.0.0/10",
    "fd00::/8",
    "fe80::/10",
  ].forEach((range) => {
    assert.deepEqual(matches(`the range ${range}`), [], range);
  });
});

void test("only the runner's own home passes, not a lookalike", () => {
  ["runner-x", "runner.x", "runnerx"].forEach((name) => {
    assert.deepEqual(
      matches(`/home/${name}/notes`),
      [{ kind: "user-home path", line: 1 }],
      name,
    );
  });
  assert.deepEqual(matches("/home/runner/work, /home/runner."), []);
});

void test("a placeholder account passes with or without a trailing slash", () => {
  ["<user>", "<name>", "<you>", "$USER", "${USER}", "you", "me"].forEach(
    (name) => {
      [
        `HOME=/home/${name} exec x`,
        `HOME=/home/${name}`,
        `/home/${name}/.local/bin`,
        `"/home/${name}"`,
        `'/home/${name}'`,
        `\`/home/${name}\``,
        `/Users/${name}/notes`,
        `C:\\Users\\${name}\\notes`,
      ].forEach((line) => {
        assert.deepEqual(matches(line), [], line);
      });
    },
  );
});

void test("a real-looking account stays flagged, even one a placeholder starts", () => {
  ["alice", "alice/x", "youth", "you-x", "you.x", "meg", "me2/x"].forEach(
    (name) => {
      assert.deepEqual(
        matches(`/home/${name}`),
        [{ kind: "user-home path", line: 1 }],
        name,
      );
    },
  );
});

void test("test files and test folders skip home paths and addresses alone", () => {
  const text = classes.map(([, value]) => value).join("\n");
  const hostnamesAndTerm = [
    { kind: "private hostname", line: 3 },
    { kind: "private hostname", line: 4 },
    { kind: "private term", line: 5 },
  ];
  [
    "apps/cli/src/x.test.ts",
    "scripts/hooks/run.test.mjs",
    "apps/web/src/x.spec.tsx",
    "services/node/src/testing/facts.ts",
    "scripts/quality/fixtures/case.json",
    "services/node/src/harness/replay/fixtures/run.jsonl",
    "docs/testing/guide.mdx",
  ].forEach((path) => {
    assert.deepEqual(matches(text, path), hostnamesAndTerm, path);
  });
  [
    "docs/guide.mdx",
    "docs/notes-test.md",
    "docs/latest.md",
    "src/contest.ts",
  ].forEach((path) => {
    assert.equal(matches(text, path).length, 5, path);
  });
});

void test("a reviewed file skips its one reviewed class alone", () => {
  const text = `${fakeHome}\n${fakeRfc1918}\n${fakeZone}\n${fakeTerm}`;
  assert.deepEqual(
    matches(text, "apps/desktop/src-tauri/src/node/node_setup.rs"),
    [
      { kind: "private address", line: 2 },
      { kind: "private hostname", line: 3 },
      { kind: "private term", line: 4 },
    ],
  );
  assert.deepEqual(matches(text, "apps/cli/src/reach/commands.ts"), [
    { kind: "user-home path", line: 1 },
    { kind: "private hostname", line: 3 },
    { kind: "private term", line: 4 },
  ]);
});

/** @param {import("node:test").TestContext} context */
const temporaryDirectory = (context) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "maia-policy-")));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  return root;
};

/**
 * A fixture repository with one commit holding `tracked`.
 * @param {import("node:test").TestContext} context
 * @param {Readonly<Record<string, string>>} tracked
 */
const fixtureRepository = (context, tracked) => {
  const root = temporaryDirectory(context);
  initializeFixtureRepository(root);
  Object.entries(tracked).forEach(([name, content]) => {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), content);
  });
  runIsolatedGit({ arguments: ["add", "--all"], cwd: root });
  runIsolatedGit({
    arguments: ["commit", "--quiet", "--message", "chore: fixture"],
    cwd: root,
  });
  return root;
};

const environment = { ["MAIA_GEN_DENYLIST"]: fakeTerm };

void test("the genericity scan finds each class in a tracked file", (context) => {
  classes.forEach(([kind, value]) => {
    const root = fixtureRepository(context, {
      "docs/guide.md": `# Guide\n\nsee ${value}\n`,
    });
    const { lines, status } = runGenericity({}, { environment, root });
    assert.equal(status, "failed", kind);
    assert.equal(
      lines[0],
      kind === "private term"
        ? "docs/guide.md:3"
        : `docs/guide.md:3 holds a ${kind}`,
    );
    assert.ok(lines.every((line) => !line.includes(value)));
  });
});

void test("the genericity scan finds each class in a generated, untracked file", (context) => {
  const root = fixtureRepository(context, { "README.md": "clean\n" });
  classes.forEach(([kind, value]) => {
    const generated = "dist/generated/notes.md";
    mkdirSync(join(root, "dist/generated"), { recursive: true });
    writeFileSync(join(root, generated), `generated\n${value}\n`);
    const { lines, status } = runGenericity(
      { paths: [generated] },
      { environment, root },
    );
    assert.equal(status, "failed", kind);
    assert.match(lines[0] ?? "", /^dist\/generated\/notes\.md:2\b/u);
    assert.ok(lines.every((line) => !line.includes(value)));
  });
});

void test("the genericity scan passes the placeholders in a tracked file", (context) => {
  const root = fixtureRepository(context, {
    "docs/guide.md": `${allowed.join("\n")}\n`,
  });
  assert.equal(runGenericity({}, { environment, root }).status, "clean");
});

void test("without a term list, a home path, address or hostname still fails the scan", (context) => {
  const root = fixtureRepository(context, {
    "docs/guide.md": `${fakeHome}\n${fakeTerm}\nhttps://${fakeInternal}/\n`,
  });
  const unset = runGenericity({}, { environment: {}, root });
  assert.equal(unset.status, "failed");
  assert.equal(unset.lines[0], "docs/guide.md:1 holds a user-home path");
  assert.equal(unset.lines[1], "docs/guide.md:3 holds a private hostname");
  const clean = fixtureRepository(context, { "docs/guide.md": "clean\n" });
  assert.equal(
    runGenericity({}, { environment: {}, root: clean }).status,
    "unverified",
  );
});

void test("an unreadable term list still fails on a home path, address or hostname", (context) => {
  const root = fixtureRepository(context, {
    "docs/guide.md": `${fakeHome}\n${fakeRfc1918}\n${fakeZone}\n`,
  });
  const missing = {
    ["MAIA_GEN_DENYLIST_FILE"]: join(root, "no-such-list.txt"),
  };
  const broken = runGenericity({}, { environment: missing, root });
  assert.equal(broken.status, "failed");
  assert.deepEqual(broken.lines.slice(0, 3), [
    "docs/guide.md:1 holds a user-home path",
    "docs/guide.md:2 holds a private address",
    "docs/guide.md:3 holds a private hostname",
  ]);
  const clean = fixtureRepository(context, { "docs/guide.md": "clean\n" });
  assert.match(
    runGenericity({}, { environment: missing, root: clean }).lines[0] ?? "",
    /^GEN unverified: MAIA_GEN_DENYLIST_FILE names no readable text file$/u,
  );
});

void test("packed Markdown fails on each class and passes the placeholders", () => {
  classes.forEach(([kind, value]) => {
    assert.throws(
      () => {
        assertPublicMarkdown(`# Package\n${value}\n`, "fixture", [fakeTerm]);
      },
      (error) =>
        error instanceof Error &&
        error.message === `fixture contains a ${kind} (line 2).` &&
        !error.message.includes(value),
    );
  });
  // The tarball check also refuses every e-mail address, a rule of its own.
  const placeholders = allowed.filter((line) => !line.includes("@"));
  assertPublicMarkdown(`${placeholders.join("\n")}\n`, "fixture", [fakeTerm]);
});

const policyUrl = new URL("private-data-policy.mjs", import.meta.url).href;

/**
 * Runs the scanners against a stand-in shared policy whose one pattern is a
 * canary word: each scanner flags the canary when, and because, it reads the policy
 * from the shared module.
 */
const swappedPolicyScript = `
import { mock } from "node:test";
const policy = await import(process.env.POLICY_URL);
const canary = (text) =>
  text.split("\\n").flatMap((line, index) =>
    line.includes("canary-shared-pattern")
      ? [{ kind: "user-home path", line: index + 1 }]
      : [],
  );
mock.module(process.env.POLICY_URL, {
  namedExports: { ...policy, privateDataMatcher: () => canary },
});
const base = new URL("./", process.env.POLICY_URL);
const { runGenericity } = await import(new URL("genericity.mjs", base).href);
const { outgoingProblems } = await import(
  new URL("../public-check/outgoing.mjs", base).href
);
const { assertPublicMarkdown } = await import(
  new URL("../../release/npm-packages.mjs", base).href
);
const text = "clean\\ncanary-shared-pattern\\n" + ${JSON.stringify(fakeHome)};
const genericity = runGenericity(
  { paths: [], texts: [{ label: "text", text }] },
  { environment: { MAIA_GEN_DENYLIST: "unused-term" }, root: process.cwd() },
);
const tag = [
  "object " + "0".repeat(40),
  "type commit",
  "tag v0",
  "tagger A <1+a@users.noreply.github.com> 0 +0000",
  "",
  text,
].join("\\n");
const outgoing = outgoingProblems(process.cwd(), [
  { kind: "tag", label: "tag", sha: "0".repeat(40), text: tag },
]).filter((line) => line.includes(" holds a "));
let packed = "passed";
try {
  assertPublicMarkdown(text, "packed");
} catch (error) {
  packed = error.message;
}
console.log(JSON.stringify({ genericity: genericity.lines[0], outgoing, packed }));
`;

void test("the genericity scan, the push rules and the tarball check follow the shared policy", () => {
  const run = spawnSync(
    process.execPath,
    [
      "--experimental-test-module-mocks",
      "--no-warnings",
      "--input-type=module",
      "--eval",
      swappedPolicyScript,
    ],
    {
      cwd: fileURLToPath(new URL("../../..", import.meta.url)),
      encoding: "utf8",
      env: { ...process.env, ["POLICY_URL"]: policyUrl },
    },
  );
  assert.equal(run.status, 0, run.stderr);
  // Each scanner flags the canary line and passes the real home path on line 3: each
  // scanner took its pattern from the stand-in shared policy alone.
  assert.deepEqual(JSON.parse(run.stdout), {
    genericity: "text: line 2 holds a user-home path",
    outgoing: ["tag message line 2 holds a user-home path"],
    packed: "packed contains a user-home path (line 2).",
  });
});
