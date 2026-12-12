import { parse } from "yaml";

/**
 * Which workflow jobs a pull request from a fork can start on a runner that
 * GitHub does not host. The check evaluates a job's `if` with three values:
 * the check knows what a fork's event fixes (its event name, the fork as the
 * head repository), everything else (variables, outputs, inputs) stays
 * unknown, and a job runs unless its condition is false for certain. So an
 * unreadable condition counts as one that runs: the check fails closed.
 */

/** Events a fork's pull request starts, directly or through another run. */
const forkEvents = new Set([
  "pull_request",
  "pull_request_review",
  "pull_request_review_comment",
  "pull_request_target",
  "workflow_run",
]);

/** A runner label GitHub hosts; anything else may be a machine of ours. */
const hostedLabel = /^(?:macos|ubuntu|windows)-[\w.-]+$/u;

const unknown = Symbol("unknown");

/** @typedef {string | number | boolean | symbol} Value */
/** @typedef {Readonly<{ kind: string; text: string }>} Token */
/** @typedef {{ at: number; context: Readonly<Record<string, Value>>; tokens: ReadonlyArray<Token> }} Cursor */

/** The base repository and a fork, as the expressions compare them. */
const base = "base-owner/base-name";
const fork = "fork-owner/base-name";

/**
 * What a fork's event fixes. A fork's pull request runs against a public
 * repository, so the repository counts as public.
 * @param {string} event @returns {Readonly<Record<string, Value>>}
 */
const forkContext = (event) => ({
  ["github.event.pull_request.head.repo.fork"]: true,
  ["github.event.pull_request.head.repo.full_name"]: fork,
  ["github.event.repository.private"]: false,
  ["github.event.workflow_run.head_repository.fork"]: true,
  ["github.event.workflow_run.head_repository.full_name"]: fork,
  ["github.event_name"]: event,
  ["github.repository"]: base,
});

const tokenPattern =
  /(?<space>\s+)|(?<string>'(?:[^']|'')*')|(?<number>-?\d+(?:\.\d+)?)|(?<operator>&&|\|\||==|!=|<=|>=|[!<>(),])|(?<name>[A-Za-z_][\w.*-]*(?:\[[^\]]*\][\w.*-]*)*)|(?<other>.)/gsu;

/** The tokens of an expression; none when a character fits no token. @param {string} text */
const tokenize = (text) => {
  const tokens = [...text.matchAll(tokenPattern)].flatMap((match) => {
    const [kind = "", value = ""] =
      Object.entries(match.groups ?? {}).find(
        ([, part]) => part !== undefined,
      ) ?? [];
    return kind === "space" ? [] : [{ kind, text: value }];
  });
  return tokens.some(({ kind }) => kind === "other") ? undefined : tokens;
};

/** @param {Value} value */
const truth = (value) => {
  if (value === unknown) return unknown;
  return value !== false && value !== 0 && value !== "";
};

/**
 * `true` for `||`, `false` for `&&`. As in GitHub's expressions, the result
 * is the first decisive operand, or else the last one; so `a && 'x' || 'y'`
 * yields a label. An unknown operand before the decisive one leaves its
 * truth known but not its value, and an unknown one with no decisive one
 * leaves both unknown.
 * @param {ReadonlyArray<Value>} values @param {boolean} decisive
 */
const combine = (values, decisive) => {
  const truths = values.map((value) => truth(value));
  const at = truths.indexOf(decisive);
  const before = at === -1 ? truths : truths.slice(0, at);
  if (before.includes(unknown)) return at === -1 ? unknown : decisive;
  return values[at === -1 ? values.length - 1 : at] ?? unknown;
};

/** @param {Value} left @param {Value} right */
const equal = (left, right) => {
  if (left === unknown || right === unknown) return unknown;
  return typeof left === "string" && typeof right === "string"
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
};

/** Status functions with a fixed answer for a run nobody cancelled. */
const functions = new Map([
  ["always", true],
  ["cancelled", false],
]);

const literals = new Map([
  ["false", false],
  ["true", true],
]);

/** @param {Cursor} cursor */
const peek = (cursor) => cursor.tokens[cursor.at]?.text;

/** @param {Cursor} cursor */
const take = (cursor) => {
  const token = cursor.tokens[cursor.at];
  if (token === undefined) throw new Error("unexpected end");
  cursor.at += 1;
  return token;
};

/** @param {Cursor} cursor @param {string} text */
const expect = (cursor, text) => {
  if (take(cursor).text !== text) throw new Error(`expected ${text}`);
};

/**
 * Operands joined by one operator, as a list.
 * @param {Cursor} cursor @param {string} operator @param {(cursor: Cursor) => Value} operand
 * @returns {ReadonlyArray<Value>}
 */
const chain = (cursor, operator, operand) => {
  const first = operand(cursor);
  if (peek(cursor) !== operator) return [first];
  take(cursor);
  return [first, ...chain(cursor, operator, operand)];
};

/** @param {Cursor} cursor @returns {Value} */
const disjunction = (cursor) => {
  const values = chain(cursor, "||", conjunction);
  return values.length === 1 ? (values[0] ?? unknown) : combine(values, true);
};

/** @param {Cursor} cursor @returns {Value} */
const conjunction = (cursor) => {
  const values = chain(cursor, "&&", negation);
  return values.length === 1 ? (values[0] ?? unknown) : combine(values, false);
};

/** @param {Cursor} cursor @returns {Value} */
const negation = (cursor) => {
  if (peek(cursor) !== "!") return comparison(cursor);
  take(cursor);
  const value = truth(negation(cursor));
  return value === unknown ? unknown : !value;
};

/** @param {Cursor} cursor @returns {Value} */
const comparison = (cursor) => {
  const left = primary(cursor);
  const operator = peek(cursor) ?? "";
  if (operator === "==" || operator === "!=") {
    take(cursor);
    const same = equal(left, primary(cursor));
    return operator === "==" || same === unknown ? same : !same;
  }
  if (["<", "<=", ">", ">="].includes(operator)) {
    take(cursor);
    primary(cursor);
    return unknown;
  }
  return left;
};

/** A call's arguments, read and dropped. @param {Cursor} cursor */
const callArguments = (cursor) => {
  if (peek(cursor) === ")") {
    take(cursor);
    return;
  }
  disjunction(cursor);
  if (peek(cursor) === ",") take(cursor);
  else if (peek(cursor) !== ")") throw new Error("bad arguments");
  callArguments(cursor);
};

/** @param {Cursor} cursor @returns {Value} */
const primary = (cursor) => {
  const token = take(cursor);
  if (token.text === "(") {
    const value = disjunction(cursor);
    expect(cursor, ")");
    return value;
  }
  if (token.kind === "string") {
    return token.text.slice(1, -1).replaceAll("''", "'");
  }
  if (token.kind === "number") return Number(token.text);
  if (token.kind !== "name") throw new Error("unexpected token");
  if (peek(cursor) === "(") {
    take(cursor);
    callArguments(cursor);
    return functions.get(token.text.toLowerCase()) ?? unknown;
  }
  return literals.get(token.text) ?? cursor.context[token.text] ?? unknown;
};

/**
 * The value of a condition for a fork's event: true, false or unknown.
 * @param {string} condition @param {Readonly<Record<string, Value>>} context
 * @returns {Value}
 */
export const evaluateCondition = (condition, context) => {
  const text = condition.trim().replace(/^\$\{\{([\s\S]*)\}\}$/u, "$1");
  const tokens = tokenize(text);
  if (tokens === undefined) return unknown;
  const cursor = { at: 0, context, tokens };
  try {
    const value = disjunction(cursor);
    return cursor.at === tokens.length ? value : unknown;
  } catch {
    return unknown;
  }
};

/** Whether a condition is false for certain. @param {Value} value */
export const isCertainlyFalse = (value) => truth(value) === false;

/** @param {unknown} value @returns {Readonly<Record<string, unknown>>} */
const record = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? /** @type {Record<string, unknown>} */ (value)
    : {};

/** @param {unknown} on @returns {ReadonlyArray<string>} */
const eventsOf = (on) => {
  if (typeof on === "string") return [on];
  return Array.isArray(on) ? on.map(String) : Object.keys(record(on));
};

/** The one matrix value a runner may read: `${{ matrix.<key> }}`. */
const matrixRunner = /^\$\{\{\s*matrix\.([\w-]+)\s*\}\}$/u;

/**
 * The labels a `${{ matrix.<key> }}` runner takes: the key's value in each
 * entry of a matrix that is a literal `include` list and nothing else, or
 * none when an entry lacks it or the matrix is anything else.
 * @param {Readonly<Record<string, unknown>>} job @param {string} key
 * @returns {ReadonlyArray<unknown>}
 */
const matrixLabels = (job, key) => {
  const matrix = record(record(job.strategy).matrix);
  const { include } = matrix;
  if (Object.keys(matrix).join(",") !== "include" || !Array.isArray(include)) {
    return [];
  }
  return include.map((entry) => record(entry)[key]);
};

/**
 * Whether a job runs on a runner GitHub hosts for a fork's event: one hosted
 * label, written out, the value of an expression for that event, or every
 * label of the job's literal matrix.
 * @param {Readonly<Record<string, unknown>>} job @param {Readonly<Record<string, Value>>} context
 */
const isHosted = (job, context) => {
  const runsOn = job["runs-on"];
  const labels = Array.isArray(runsOn) ? runsOn : [runsOn];
  const [label] = labels;
  if (labels.length !== 1 || typeof label !== "string") return false;
  const key = matrixRunner.exec(label)?.[1];
  if (key !== undefined) {
    const values = matrixLabels(job, key);
    return (
      values.length > 0 &&
      values.every(
        (value) => typeof value === "string" && hostedLabel.test(value),
      )
    );
  }
  const value = /^\s*\$\{\{[\s\S]*\}\}\s*$/u.test(label)
    ? evaluateCondition(label, context)
    : label;
  return typeof value === "string" && hostedLabel.test(value);
};

/** A condition that reads a status function decides on its own whether skipped needs stop it. */
const readsStatus = (/** @type {string} */ condition) =>
  /\b(?:always|cancelled|failure)\s*\(/u.test(condition);

/** @param {unknown} needs @returns {ReadonlyArray<string>} */
const needsOf = (needs) => {
  if (typeof needs === "string") return [needs];
  return Array.isArray(needs) ? needs.map(String) : [];
};

/**
 * Whether each job may start for one fork event, given its condition and
 * the jobs it needs. A needed job that certainly does not start reports
 * `skipped` to the condition; a needed job the file does not define counts
 * as one that starts.
 * @param {Readonly<Record<string, unknown>>} jobs @param {string} event
 */
const startable = (jobs, event) => {
  const context = forkContext(event);
  /** @type {Map<string, boolean>} */
  const known = new Map();
  /** @param {string} name @param {ReadonlySet<string>} seen @returns {boolean} */
  const mayRun = (name, seen) => {
    const cached = known.get(name);
    if (cached !== undefined) return cached;
    const job = record(jobs[name]);
    const condition = typeof job.if === "string" ? job.if : "";
    const next = new Set([...seen, name]);
    const skipped = needsOf(job.needs).filter(
      (need) => need in jobs && !seen.has(need) && !mayRun(need, next),
    );
    /** @type {Record<string, Value>} */
    const results = Object.fromEntries(
      skipped.map((need) => [`needs.${need}.result`, "skipped"]),
    );
    const own =
      condition === "" ||
      !isCertainlyFalse(
        evaluateCondition(condition, { ...context, ...results }),
      );
    const runs = own && (readsStatus(condition) || skipped.length === 0);
    known.set(name, runs);
    return runs;
  };
  return mayRun;
};

/** @param {Readonly<Record<string, unknown>>} job */
const describeRunner = (job) => {
  if (job.uses !== undefined) {
    return `the workflow it calls (${String(job.uses)})`;
  }
  const runsOn = job["runs-on"];
  return typeof runsOn === "string" ? runsOn : JSON.stringify(runsOn ?? "none");
};

/**
 * @typedef {Readonly<{ event: string; job: string; runner: string; workflow: string }>} ForkJob
 */

/**
 * The jobs of one workflow file that a fork's event can start on a runner
 * GitHub does not host. A job that calls another workflow counts too: this
 * check reads no called workflow.
 * @param {string} workflow the file's path @param {string} source its YAML
 * @returns {ReadonlyArray<ForkJob>}
 */
export const forkJobs = (workflow, source) => {
  const document = record(parse(source));
  const jobs = record(document.jobs);
  return eventsOf(document.on)
    .filter((event) => forkEvents.has(event))
    .flatMap((event) => {
      const mayRun = startable(jobs, event);
      const context = forkContext(event);
      return Object.keys(jobs)
        .filter((name) => {
          const job = record(jobs[name]);
          const ours = job.uses !== undefined || !isHosted(job, context);
          return ours && mayRun(name, new Set());
        })
        .map((name) => ({
          event,
          job: name,
          runner: describeRunner(record(jobs[name])),
          workflow,
        }));
    });
};
