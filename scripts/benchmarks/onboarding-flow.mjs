/**
 * The onboarding budget (ONB-K): what a person does on the documented CLI
 * path from nothing to a Session that answers, counted from the quick start
 * itself, so a later onboarding slice proves itself by lowering a number.
 *
 * The flow is every command in the shell blocks of the quick start's
 * numbered steps (`## 1. `), up to and including the step that runs
 * `maia session create --text`, which sends the first message; the answer
 * then arrives with no further command. A heading without a number ends a
 * step, a `#` comment is not a command and a `\` continuation is one.
 *
 * - `commands`: the command lines a person types, `cd` included.
 * - `prompts`: the questions a person answers, as the steps quote them
 *   (a backticked phrase that ends in `?`); the live drive counts the
 *   questions the CLI asks and must find the same number.
 * - `copiedValues`: each placeholder a person fills with a value an earlier
 *   command printed. A placeholder is either copied (`COPIED`) or the
 *   person's own (`OWN`); any other fails the count until a change lists it
 *   in one of them.
 * - `terminals`: one, plus one for each command that keeps its terminal
 *   (`HOLDS_TERMINAL`), such as the Node in the foreground.
 *
 * @typedef {Readonly<{ line: string; step: number }>} FlowCommand
 * @typedef {Readonly<{ commands: ReadonlyArray<FlowCommand>; prompts: ReadonlyArray<string> }>} Flow
 * @typedef {Readonly<{ commands: number; copiedValues: number; prompts: number; terminals: number }>} Counts
 * @typedef {Readonly<{ counts: Counts; firstAnswerSeconds: number; flow: string; schema: string }>} Budget
 */

export const BUDGET_SCHEMA = "maia.onboarding-budget/v1";
export const FLOW_DOCUMENT = "docs/getting-started/quick-start.mdx";
export const BUDGET_FILE = "scripts/benchmarks/onboarding-budget.json";

/** @type {ReadonlyArray<keyof Counts>} */
export const COUNT_NAMES = ["commands", "prompts", "copiedValues", "terminals"];

/** The command that sends the first message, where the flow ends. */
const LAST_COMMAND = /^maia session create\b.*\s--text\b/u;

/**
 * Placeholders a person fills from an earlier command's output, with the
 * pattern that finds the value there.
 * @type {Readonly<Record<string, RegExp>>}
 */
export const COPIED = {
  ["<account>"]: /^[\w-]+: account (\S+) \(/mu,
  ["<project-id>"]: /^project:\s+(\S+)$/mu,
};

/** Placeholders a person fills from what they already know. */
export const OWN = new Set(["<path-to-your-repository>"]);

/** Programs that run in the foreground until stopped, so they keep a terminal. */
export const HOLDS_TERMINAL = new Set(["maia-node"]);

const STEP_HEADING = /^## (\d+)\. /u;
const PROMPT = /`([^`]*\?)`/gu;
const PLACEHOLDER = /<[a-z][a-z-]*>/gu;
/** The fence languages whose lines a person types into a shell. */
const SHELL_LANGUAGES = new Set(["bash", "console", "sh", "shell"]);
/** A `#` at the start of a word, with balanced quotes after it. */
const COMMENT = /(?<=^|\s)#(?=(?:[^'"]|'[^']*'|"[^"]*")*$)/u;

/**
 * A shell line without its comment: a `#` that starts a word outside quotes
 * starts the comment, so `'Fix #1'` keeps its `#`.
 * @param {string} line
 */
export const withoutComment = (line) => {
  const end = line.search(COMMENT);
  return (end === -1 ? line : line.slice(0, end)).trim();
};

/** @param {string} line */
export const programOf = (line) => line.split(/\s+/u)[0] ?? "";

/** @param {string} line */
export const placeholdersOf = (line) => line.match(PLACEHOLDER) ?? [];

/**
 * @typedef {{ commands: FlowCommand[]; number: number; prompts: string[] }} Step
 * @typedef {{ current: Step | undefined; fence: string | undefined; pending: string; steps: Step[] }} Reading
 */

/**
 * One line inside a fence: a shell line joins a `\` continuation and adds
 * the command to the current step.
 * @param {Reading} reading @param {string} line
 */
const readFenced = (reading, line) => {
  if (
    reading.current === undefined ||
    !SHELL_LANGUAGES.has(reading.fence ?? "")
  )
    return;
  const joined = `${reading.pending}${line.trim()}`;
  if (joined.endsWith("\\")) {
    reading.pending = `${joined.slice(0, -1).trimEnd()} `;
    return;
  }
  reading.pending = "";
  const command = withoutComment(joined);
  if (command !== "")
    reading.current.commands.push({
      line: command,
      step: reading.current.number,
    });
};

/**
 * One line outside a fence: a numbered `## ` heading opens a step, any other
 * `## ` heading closes it, and prose adds the questions it quotes.
 * @param {Reading} reading @param {string} line
 */
const readProse = (reading, line) => {
  if (line.startsWith("## ")) {
    const heading = STEP_HEADING.exec(line);
    reading.current =
      heading === null
        ? undefined
        : { commands: [], number: Number(heading[1]), prompts: [] };
    if (reading.current !== undefined) reading.steps.push(reading.current);
    return;
  }
  reading.current?.prompts.push(
    ...[...line.matchAll(PROMPT)].map((match) => match[1] ?? ""),
  );
};

/**
 * Splits the document into its numbered steps: the commands of their shell
 * blocks and the questions their prose quotes.
 * @param {string} markdown
 */
const stepsOf = (markdown) => {
  /** @type {Reading} */
  const reading = {
    current: undefined,
    fence: undefined,
    pending: "",
    steps: [],
  };
  markdown.split("\n").forEach((line) => {
    if (line.trimStart().startsWith("```")) {
      reading.fence =
        reading.fence === undefined
          ? (line.trim().slice(3).split(/\s+/u)[0] ?? "")
          : undefined;
      return;
    }
    if (reading.fence === undefined) readProse(reading, line);
    else readFenced(reading, line);
  });
  return reading.steps;
};

/**
 * The documented flow: the steps up to and including the one that sends the
 * first message.
 * @param {string} markdown
 * @returns {Flow}
 */
export const parseFlow = (markdown) => {
  const steps = stepsOf(markdown);
  const last = steps.findIndex(({ commands }) =>
    commands.some(({ line }) => LAST_COMMAND.test(line)),
  );
  if (last === -1)
    throw new Error(
      `${FLOW_DOCUMENT}: no step runs 'maia session create' with --text, so the flow has no end`,
    );
  const included = steps.slice(0, last + 1);
  return {
    commands: included.flatMap(({ commands }) => commands),
    prompts: included.flatMap(({ prompts }) => prompts),
  };
};

/**
 * The four counts of a flow. A placeholder that is neither copied nor the
 * person's own fails, naming it.
 * @param {Flow} flow
 * @returns {Counts}
 */
export const countFlow = ({ commands, prompts }) => {
  const placeholders = commands.flatMap(({ line }) => placeholdersOf(line));
  const unknown = placeholders.filter(
    (name) => !Object.hasOwn(COPIED, name) && !OWN.has(name),
  );
  if (unknown.length > 0)
    throw new Error(
      `${FLOW_DOCUMENT}: placeholder ${unknown.join(", ")} is neither copied from an earlier output (COPIED) nor the person's own (OWN) in scripts/benchmarks/onboarding-flow.mjs`,
    );
  return {
    commands: commands.length,
    copiedValues: placeholders.filter((name) => Object.hasOwn(COPIED, name))
      .length,
    prompts: prompts.length,
    terminals:
      1 +
      commands.filter(({ line }) => HOLDS_TERMINAL.has(programOf(line))).length,
  };
};

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isRecord = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * @param {Record<string, unknown>} value
 * @param {ReadonlyArray<string>} keys
 * @param {string} where
 */
const keyProblems = (value, keys, where) => [
  ...Object.keys(value)
    .filter((key) => !keys.includes(key))
    .map(
      (key) =>
        `${where}${key}: unknown key; the budget holds numbers only, its reasons live in docs/contributing/benchmarks.mdx`,
    ),
  ...keys
    .filter((key) => !Object.hasOwn(value, key))
    .map((key) => `${where}${key}: missing`),
];

/** @param {Record<string, unknown>} counts */
const countProblems = (counts) => [
  ...keyProblems(counts, COUNT_NAMES, "counts."),
  ...COUNT_NAMES.filter(
    (name) =>
      Object.hasOwn(counts, name) &&
      !(Number.isInteger(counts[name]) && Number(counts[name]) >= 0),
  ).map((name) => `counts.${name}: not a whole number, 0 or more`),
];

/**
 * The strict schema of the budget file: every key known, every count a whole
 * number, no comment or note field. Returns one line per problem.
 * @param {unknown} budget
 * @returns {string[]}
 */
export const budgetProblems = (budget) => {
  if (!isRecord(budget)) return ["the budget is not a JSON object"];
  const { counts, firstAnswerSeconds, flow, schema } = budget;
  return [
    ...keyProblems(
      budget,
      ["schema", "flow", "counts", "firstAnswerSeconds"],
      "",
    ),
    ...(schema === BUDGET_SCHEMA ? [] : [`schema: not ${BUDGET_SCHEMA}`]),
    ...(flow === FLOW_DOCUMENT ? [] : [`flow: not ${FLOW_DOCUMENT}`]),
    ...(isRecord(counts) ? countProblems(counts) : ["counts: not an object"]),
    ...(typeof firstAnswerSeconds === "number" && firstAnswerSeconds > 0
      ? []
      : ["firstAnswerSeconds: not a number above 0"]),
  ];
};

/**
 * How measured counts miss the budget: a count past it fails, and so does one
 * under it, because the budget must drop to what the flow now takes.
 * @param {Counts} measured @param {Counts} budget
 * @returns {string[]}
 */
export const overBudget = (measured, budget) =>
  COUNT_NAMES.flatMap((name) => {
    if (measured[name] > budget[name])
      return [
        `${name}: ${String(measured[name])} is over the budget of ${String(budget[name])}`,
      ];
    return measured[name] < budget[name]
      ? [
          `${name}: ${String(measured[name])} is under the budget of ${String(budget[name])}; lower the budget to ${String(measured[name])} in ${BUDGET_FILE}`,
        ]
      : [];
  });

/**
 * The budget never grows: every count and the time against the base
 * revision's budget.
 * @param {Budget} budget @param {Budget} base
 * @returns {string[]}
 */
export const grownFrom = (budget, base) => [
  ...COUNT_NAMES.filter((name) => budget.counts[name] > base.counts[name]).map(
    (name) =>
      `counts.${name}: grew from ${String(base.counts[name])} to ${String(budget.counts[name])}; the budget never grows`,
  ),
  ...(budget.firstAnswerSeconds > base.firstAnswerSeconds
    ? [
        `firstAnswerSeconds: grew from ${String(base.firstAnswerSeconds)} to ${String(budget.firstAnswerSeconds)}; the budget never grows`,
      ]
    : []),
];
