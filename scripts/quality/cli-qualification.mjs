import console from "node:console";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

import ts from "typescript";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";
import { runRepositoryGit } from "../lib/process.mjs";

import { commandOf, readTreeUsages } from "./cli-grammar.mjs";

/**
 * CLI qualification (B7, DoD P1-31): every leaf that the bot recipe, the quick
 * start and the cutover use has a CLI test, and its help is current. The
 * listed leaves are data in `apps/cli/qualified-leaves.json`, each with what
 * uses it. A finding reads `file: [rule] maia <leaf>: message`, names the fix,
 * and any finding exits 1. The rules:
 *
 * - `malformed`: the list is not `{ "leaves": [{ "leaf", "usedBy" }] }`.
 * - `floor`: the list is shorter than `MINIMUM_LEAVES`, so a leaf left it.
 * - `required-leaf`: the list lacks a leaf that the roadmap row names
 *   (`REQUIRED_LEAVES`), which no other rule would then check.
 * - `duplicate`: the list names a leaf twice.
 * - `unknown-leaf`: a listed leaf is not a leaf of the command tree, so a
 *   rename or removal left the list stale.
 * - `no-test`: no CLI test runs the leaf. A test file runs a leaf when it
 *   calls the CLI (a call to `makeTestCli`, `runTestCli`, `makeCli`, `runCli`,
 *   a helper or a harness method that calls one of them, or the built
 *   executable) with an argument list whose command path is the whole leaf.
 *   The check parses the file as TypeScript, so a comment, a `skip` or `todo`
 *   test, a `--help` probe, a data list that no call passes to the CLI and a
 *   longer or different leaf do not count. Which assertions the test makes is
 *   for review.
 * - `help-test`: the CLI test that compares each listed leaf's `--help --json`
 *   with its record in `maia help --json` (the source of `cli-help.json`) no
 *   longer reads the list or no longer runs both help calls.
 *
 * The check reads the usages from the command tree's feature fragments as
 * source, as `cli-grammar.mjs` does, so it runs before any build. `--log` prints
 * the qualification log: the commit, and for each leaf what uses it and the
 * tests that run it. Its pass at the recorded commit is the B7 qualification.
 */

export const LEAVES_FILE = "apps/cli/qualified-leaves.json";
export const HELP_TEST = "apps/cli/src/command-tree/command-tree.test.ts";

/**
 * The leaves the roadmap row of B7 names: start, send, read, queue, interrupt,
 * resume, archive and diff. Dropping one from the list needs this line edited
 * too, so the review sees it.
 */
export const REQUIRED_LEAVES = [
  "session start",
  "session turn send",
  "session history read",
  "session turn queue",
  "session turn interrupt",
  "session resume",
  "session archive",
  "session diff",
];

/** The listed leaves on 24 November. A change that adds a leaf may raise it; one that lowers it says why. */
export const MINIMUM_LEAVES = 46;

const TEST_ROOT = "apps/cli/src";
const CLI_BINARY = "bin/maia.mjs";
/** The calls that run the CLI in a test; a function that calls one of them runs it too. */
const RUNNERS = ["makeTestCli", "runTestCli", "makeCli", "runCli"];
/** The calls that register a test; code that no live test reaches does not run. */
const TESTS = new Set(["test", "it"]);
/** A call or an options object that carries one of these does not run its test. */
const DISABLED = new Set(["skip", "todo"]);

/** @typedef {Readonly<{ leaf: string; usedBy: ReadonlyArray<string> }>} QualifiedLeaf */
/** @typedef {Readonly<{ path: string; runs: ReadonlySet<string> }>} CliTest */
/** @typedef {ReadonlyArray<string>} Words */
/** @typedef {Readonly<{ body: ts.Node; calls: ReadonlySet<string>; name: string; variable: boolean }>} Body */

/** @param {string} message */
const malformed = (message) => ({
  findings: [`${LEAVES_FILE}: [malformed] ${message}`],
  list: /** @type {ReadonlyArray<QualifiedLeaf>} */ ([]),
});

/**
 * @param {unknown} entry
 * @returns {entry is QualifiedLeaf}
 */
const isQualifiedLeaf = (entry) =>
  typeof entry === "object" &&
  entry !== null &&
  "leaf" in entry &&
  typeof entry.leaf === "string" &&
  "usedBy" in entry &&
  Array.isArray(entry.usedBy) &&
  entry.usedBy.length > 0 &&
  entry.usedBy.every((/** @type {unknown} */ use) => typeof use === "string");

/**
 * @param {string} text
 * @returns {Readonly<{ findings: ReadonlyArray<string>; list: ReadonlyArray<QualifiedLeaf> }>}
 */
export const parseQualifiedLeaves = (text) => {
  /** @type {unknown} */
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return malformed("the file is not JSON");
  }
  const leaves =
    typeof parsed === "object" && parsed !== null && "leaves" in parsed
      ? parsed.leaves
      : undefined;
  if (!Array.isArray(leaves)) return malformed('expected { "leaves": [...] }');
  /** @type {ReadonlyArray<unknown>} */
  const entries = leaves;
  return entries.every(isQualifiedLeaf)
    ? { findings: [], list: entries }
    : malformed(
        'each entry needs a "leaf" string and a non-empty "usedBy" list of strings',
      );
};

/** @param {ts.Node} node @returns {ts.Node} */
const unwrap = (node) =>
  ts.isParenthesizedExpression(node) ||
  ts.isAsExpression(node) ||
  ts.isSatisfiesExpression(node) ||
  ts.isNonNullExpression(node)
    ? unwrap(node.expression)
    : node;

/** The name a call goes by: `run`, `output.run` and `makeTestCli(x)(argv)` go by run, run and makeTestCli. @param {ts.Node} expression @returns {string | undefined} */
const calleeName = (expression) => {
  const node = unwrap(expression);
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  return ts.isCallExpression(node) ? calleeName(node.expression) : undefined;
};

/** @param {ts.Node} node @param {(node: ts.Node) => void} visit */
const walk = (node, visit) => {
  visit(node);
  ts.forEachChild(node, (child) => {
    walk(child, visit);
  });
};

/** @param {ts.Node | undefined} name */
const nameText = (name) =>
  name !== undefined && (ts.isIdentifier(name) || ts.isStringLiteralLike(name))
    ? name.text
    : undefined;

/** Whether a call is `test.skip(...)`, `test.todo(...)` or hands its test a `skip` or `todo` option other than `false`. @param {ts.CallExpression} call */
const isDisabled = (call) => {
  const callee = unwrap(call.expression);
  return (
    (ts.isPropertyAccessExpression(callee) && DISABLED.has(callee.name.text)) ||
    call.arguments.some(
      (argument) =>
        ts.isObjectLiteralExpression(argument) &&
        argument.properties.some(
          (property) =>
            !ts.isSpreadAssignment(property) &&
            DISABLED.has(nameText(property.name) ?? "") &&
            !(
              ts.isPropertyAssignment(property) &&
              property.initializer.kind === ts.SyntaxKind.FalseKeyword
            ),
        ),
    )
  );
};

/** The body that a declaration names: a constant's value, a function's or a method's body. @param {ts.Node} node */
const bodyOf = (node) => {
  if (ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node))
    return node.initializer;
  return ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)
    ? node.body
    : undefined;
};

/** The name of a declaration that names a body. @param {ts.Node} node */
const declaredName = (node) =>
  bodyOf(node) === undefined
    ? undefined
    : nameText(/** @type {ts.NamedDeclaration} */ (node).name);

/**
 * Each constant, function, method and harness property of a file that names a
 * body, with the names that body calls.
 * @param {ts.SourceFile} file
 */
const bodiesOf = (file) => {
  /** @type {Array<Body>} */
  const found = [];
  walk(file, (node) => {
    const body = bodyOf(node);
    const name = declaredName(node);
    if (body === undefined || name === undefined) return;
    /** @type {Set<string>} */
    const calls = new Set();
    walk(body, (child) => {
      if (ts.isCallExpression(child))
        calls.add(calleeName(child.expression) ?? "");
    });
    found.push({ body, calls, name, variable: ts.isVariableDeclaration(node) });
  });
  return found;
};

/**
 * Every name that runs the CLI in a file: the runners, and each function,
 * constant or harness method whose body calls one, to a fixed point.
 * @param {ReadonlyArray<Body>} bodies
 * @param {ReadonlySet<string>} names
 * @returns {ReadonlySet<string>}
 */
const runnersOf = (bodies, names = new Set(RUNNERS)) => {
  const next = new Set([
    ...names,
    ...bodies
      .filter(({ calls }) => [...calls].some((call) => names.has(call)))
      .map(({ name }) => name),
  ]);
  return next.size === names.size ? names : runnersOf(bodies, next);
};

/**
 * The constants of a file that hold a list. A name declared twice holds none,
 * since the check cannot tell which declaration a use means.
 * @param {ReadonlyArray<Body>} bodies
 */
const listsOf = (bodies) => {
  /** @type {Map<string, ts.ArrayLiteralExpression | undefined>} */
  const lists = new Map();
  bodies
    .filter(({ variable }) => variable)
    .forEach(({ body, name }) => {
      const value = unwrap(body);
      lists.set(
        name,
        ts.isArrayLiteralExpression(value) && !lists.has(name)
          ? value
          : undefined,
      );
    });
  return lists;
};

/** The list that a node is: a literal, or a constant that holds one. @param {ReadonlyMap<string, ts.ArrayLiteralExpression | undefined>} lists @param {ts.Node} node */
const listOf = (lists, node) => {
  const value = unwrap(node);
  if (ts.isArrayLiteralExpression(value)) return value;
  return ts.isIdentifier(value) ? lists.get(value.text) : undefined;
};

/** The lists that a call takes, literal or held by a constant. @param {ReadonlyMap<string, ts.ArrayLiteralExpression | undefined>} lists @param {ts.CallExpression} call */
const argumentLists = (lists, call) =>
  call.arguments.flatMap((argument) => listOf(lists, argument) ?? []);

/**
 * The words of a list, where `""` stands for what is not a literal. A spread
 * of a constant list expands.
 * @param {ReadonlyMap<string, ts.ArrayLiteralExpression | undefined>} lists
 * @param {ts.ArrayLiteralExpression} list
 * @param {ReadonlySet<ts.Node>} seen
 * @returns {Words}
 */
const wordsOf = (lists, list, seen = new Set([list])) =>
  list.elements.flatMap((element) => {
    if (!ts.isSpreadElement(element)) {
      const value = unwrap(element);
      return [ts.isStringLiteralLike(value) ? value.text : ""];
    }
    const inner = listOf(lists, element.expression);
    return inner === undefined || seen.has(inner)
      ? [""]
      : wordsOf(lists, inner, new Set([...seen, inner]));
  });

/**
 * The constants that name the built executable: a string in their value holds
 * its path.
 * @param {ReadonlyArray<Body>} bodies
 */
const executablesOf = (bodies) =>
  new Set(
    bodies
      .filter(({ body, variable }) => {
        /** @type {boolean} */
        let holds = false;
        walk(body, (child) => {
          holds ||=
            variable &&
            ts.isStringLiteralLike(child) &&
            child.text.includes(CLI_BINARY);
        });
        return holds;
      })
      .map(({ name }) => name),
  );

/** @param {string} source */
const parse = (source) =>
  ts.createSourceFile(
    "cli.test.ts",
    source,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TS,
  );

/**
 * The names that live tests call, and the helpers those call in turn: code
 * under one of these names runs when its file runs.
 * @param {ts.SourceFile} file
 * @param {ReadonlyArray<Body>} bodies
 * @param {ReadonlySet<string>} names
 * @returns {ReadonlySet<string>}
 */
const liveNamesOf = (file, bodies, names = calledByTests(file)) => {
  const next = new Set([
    ...names,
    ...bodies
      .filter(({ name }) => names.has(name))
      .flatMap(({ calls }) => [...calls]),
  ]);
  return next.size === names.size ? names : liveNamesOf(file, bodies, next);
};

/** The names that calls inside a test that is not skipped go by. @param {ts.SourceFile} file */
const calledByTests = (file) => {
  /** @type {Set<string>} */
  const called = new Set();
  /** @param {ts.Node} node @param {boolean} inTest */
  const visit = (node, inTest) => {
    const call = ts.isCallExpression(node);
    if (call && isDisabled(node)) return;
    const name = call ? (calleeName(node.expression) ?? "") : "";
    if (call && inTest) called.add(name);
    ts.forEachChild(node, (child) => {
      visit(child, inTest || TESTS.has(name));
    });
  };
  visit(file, false);
  return called;
};

/** What a test file says about itself: the lists it holds, the names that run the CLI or the built executable, and the names that live tests reach. @param {ts.SourceFile} file */
const factsOf = (file) => {
  const bodies = bodiesOf(file);
  return {
    executables: executablesOf(bodies),
    lists: listsOf(bodies),
    liveNames: liveNamesOf(file, bodies),
    runners: runnersOf(bodies),
  };
};

/**
 * The argument lists that a test file passes to the CLI from live code, each
 * as its words, and the string literals that its code holds outside a skipped
 * test. A comment is not code, so it adds neither.
 * @param {string} source
 * @returns {Readonly<{ invocations: ReadonlyArray<Words>; strings: ReadonlyArray<string> }>}
 */
export const readInvocations = (source) => {
  const file = parse(source);
  const { executables, lists, liveNames, runners } = factsOf(file);
  /** @type {Array<Words>} */
  const invocations = [];
  /** @type {string[]} */
  const strings = [];
  /** @param {ts.Node} node @param {boolean} live */
  const visit = (node, live) => {
    const call = ts.isCallExpression(node);
    if (call && isDisabled(node)) return;
    const name = call ? (calleeName(node.expression) ?? "") : "";
    if (call && live && runners.has(name))
      argumentLists(lists, node).forEach((list) => {
        invocations.push(wordsOf(lists, list));
      });
    if (ts.isStringLiteralLike(node)) strings.push(node.text);
    if (
      live &&
      ts.isArrayLiteralExpression(node) &&
      executables.has(nameText(node.elements[0]) ?? "")
    )
      invocations.push(wordsOf(lists, node));
    const inside =
      live || TESTS.has(name) || liveNames.has(declaredName(node) ?? "");
    ts.forEachChild(node, (child) => {
      visit(child, inside);
    });
  };
  visit(file, false);
  return { invocations, strings };
};

/**
 * The leaf an argument list runs: the longest leaf that its words spell from
 * the first word that starts one. Global options before the path and
 * arguments after it do not matter, and `node pair list` does not run
 * `node pair`. A `--help` probe runs no leaf.
 * @param {Words} words @param {ReadonlySet<string>} leaves
 * @returns {string | undefined}
 */
const leafOf = (words, leaves) => {
  /** The longest leaf that the literal words from `start` spell. @param {number} start */
  const from = (start) => {
    const literal = words.slice(start);
    const end = literal.indexOf("");
    const path = end === -1 ? literal : literal.slice(0, end);
    return path
      .map((_, last) => path.slice(0, last + 1).join(" "))
      .findLast((candidate) => leaves.has(candidate));
  };
  return words.includes("--help") || words.includes("-h")
    ? undefined
    : words.map((_, start) => from(start)).find((leaf) => leaf !== undefined);
};

/**
 * The leaves that a test file runs through the CLI.
 * @param {string} source @param {ReadonlySet<string>} leaves
 * @returns {ReadonlySet<string>}
 */
export const leavesRun = (source, leaves) =>
  new Set(
    readInvocations(source).invocations.flatMap((words) => {
      const leaf = leafOf(words, leaves);
      return leaf === undefined ? [] : [leaf];
    }),
  );

/**
 * The test files of the CLI package with the leaves each runs.
 * @param {string} root @param {ReadonlySet<string>} leaves
 * @returns {ReadonlyArray<CliTest>}
 */
export const readCliTests = (root, leaves) => {
  /** @param {string} directory @returns {ReadonlyArray<string>} */
  const walk = (directory) =>
    readdirSync(join(root, directory), { withFileTypes: true }).flatMap(
      (entry) => {
        const path = `${directory}/${entry.name}`;
        if (entry.isDirectory())
          return entry.name === "node_modules" ? [] : walk(path);
        return entry.name.endsWith(".test.ts") ? [path] : [];
      },
    );
  return walk(TEST_ROOT).map((path) => ({
    path,
    runs: leavesRun(readFileSync(join(root, path), "utf8"), leaves),
  }));
};

/**
 * Pure: the findings about the list itself, which no per-leaf check can see:
 * a leaf that left it, and a leaf that the roadmap row names and it lacks.
 * @param {ReadonlyArray<QualifiedLeaf>} list
 * @returns {ReadonlyArray<string>}
 */
export const checkListCoverage = (list) => [
  ...(list.length < MINIMUM_LEAVES
    ? [
        `${LEAVES_FILE}: [floor] the list names ${String(list.length)} leaves, fewer than the ${String(MINIMUM_LEAVES)} it did; restore the leaves that left it, or lower MINIMUM_LEAVES in scripts/quality/cli-qualification.mjs and say why`,
      ]
    : []),
  ...REQUIRED_LEAVES.filter(
    (leaf) => !list.some((entry) => entry.leaf === leaf),
  ).map(
    (leaf) =>
      `${LEAVES_FILE}: [required-leaf] maia ${leaf}: the roadmap row of B7 names it, and the list lacks it; add it with what uses it`,
  ),
];

/**
 * Pure: the findings of a list, the command tree's leaves and the CLI tests.
 * @param {Readonly<{ leaves: ReadonlySet<string>; list: ReadonlyArray<QualifiedLeaf>; tests: ReadonlyArray<CliTest> }>} input
 * @returns {ReadonlyArray<string>}
 */
export const checkCliQualification = ({ leaves, list, tests }) =>
  list.flatMap(({ leaf }, index) => {
    const finding = (/** @type {string} */ rule, /** @type {string} */ text) =>
      `${LEAVES_FILE}: [${rule}] maia ${leaf}: ${text}`;
    if (list.findIndex((other) => other.leaf === leaf) !== index)
      return [finding("duplicate", "listed twice; list each leaf once")];
    if (!leaves.has(leaf))
      return [
        finding(
          "unknown-leaf",
          "not a leaf of the command tree; spell the new path, or remove the leaf from the list",
        ),
      ];
    return tests.some(({ runs }) => runs.has(leaf))
      ? []
      : [
          finding(
            "no-test",
            `no CLI test under ${TEST_ROOT} runs "${leaf}" with its whole path; add one that runs it through the CLI against the scripted Node, or remove the leaf from the list`,
          ),
        ];
  });

/**
 * The help half runs in the CLI package, which can build the help pages. Its
 * test must read the list, run a leaf's `--help --json` and run `help --json`
 * for the whole tree, outside a skipped test.
 * @param {string} root
 * @returns {ReadonlyArray<string>}
 */
export const helpTestFindings = (root) => {
  const { invocations, strings } = existsSync(join(root, HELP_TEST))
    ? readInvocations(readFileSync(join(root, HELP_TEST), "utf8"))
    : { invocations: [], strings: [] };
  const steps = [
    {
      done: strings.some((text) => text.endsWith("qualified-leaves.json")),
      step: `reads ${LEAVES_FILE}`,
    },
    {
      done: invocations.some(
        (words) => words.includes("--help") && words.includes("--json"),
      ),
      step: "runs a leaf's --help --json",
    },
    {
      done: invocations.some(
        (words) =>
          words.length === 2 && words[0] === "help" && words[1] === "--json",
      ),
      step: "runs help --json",
    },
  ];
  const missing = steps.filter(({ done }) => !done).map(({ step }) => step);
  return missing.length === 0
    ? []
    : [
        `${HELP_TEST}: [help-test] the test that compares each listed leaf's --help --json with its record in maia help --json is missing, skipped, or no longer ${missing.join(" or ")}; restore it`,
      ];
};

/**
 * Every input of the check, read from the repository at `root`.
 * @param {string} root
 */
export const inspectCliQualification = (root) => {
  const { findings, list } = parseQualifiedLeaves(
    readFileSync(join(root, LEAVES_FILE), "utf8"),
  );
  const leaves = new Set(
    readTreeUsages(root).map(({ usage }) => commandOf(usage).slice(5)),
  );
  const tests = readCliTests(root, leaves);
  return {
    findings: [
      ...findings,
      ...(findings.length === 0 ? checkListCoverage(list) : []),
      ...(leaves.size === 0
        ? ["cli-qualification: no command tree usage found under apps/cli/src"]
        : checkCliQualification({ leaves, list, tests })),
      ...helpTestFindings(root),
    ],
    list,
    tests,
  };
};

/**
 * The qualification log: one line per leaf, what uses it and its tests.
 * @param {string} commit @param {ReadonlyArray<QualifiedLeaf>} list @param {ReadonlyArray<CliTest>} tests
 */
export const formatQualificationLog = (commit, list, tests) =>
  [
    `B7 CLI qualification log at ${commit}: ${String(list.length)} leaves; help is compared by ${HELP_TEST}`,
    ...list.map(
      ({ leaf, usedBy }) =>
        `maia ${leaf} (${usedBy.join(", ")}): ${tests
          .filter(({ runs }) => runs.has(leaf))
          .map(({ path }) => path.slice(TEST_ROOT.length + 1))
          .join(", ")}`,
    ),
  ].join("\n");

if (isDirectRun(import.meta.url)) {
  const { findings, list, tests } = inspectCliQualification(repositoryRoot);
  findings.forEach((message) => {
    console.error(message);
  });
  if (findings.length > 0) process.exitCode = 1;
  else if (process.argv[2] === "--log") {
    const head = runRepositoryGit({
      arguments: ["rev-parse", "HEAD"],
      cwd: repositoryRoot,
    });
    console.info(formatQualificationLog(head.stdout.trim(), list, tests));
  }
}
