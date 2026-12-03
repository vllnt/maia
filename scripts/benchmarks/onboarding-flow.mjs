/**
 * The onboarding budget (ONB-K): what a person does on the documented CLI
 * path from nothing to a Session that answers, counted from the quick start
 * itself, so a later onboarding slice proves itself by lowering a number.
 *
 * The flow is the quick start's numbered steps (`## 1. `), up to and
 * including the step that runs `maia session create --text`, which sends the
 * first message; the answer then arrives with no further command. The parse
 * fails, naming the line, on any change of format that would hide a step
 * from the count: an unnumbered `## ` heading among the steps, an unlabeled
 * fence, a fence of another language than `sh` (commands) or `text`
 * (output), a command in a `text` fence, and a question without its marker.
 *
 * - `commands`: every command a person types, `cd` included. A line joined
 *   by `&&`, `||`, `;` or a `|` pipe holds one command per part, a `\`
 *   continuation is one line, and a `#` comment is none.
 * - `prompts`: the questions a person answers. The steps quote each one as
 *   the terminal shows it, with the CLI's `[y/N]` marker; the live drive
 *   counts the markers the CLI prints and must find the same number.
 * - `copiedValues`: each placeholder a person fills with a value an earlier
 *   command printed. A placeholder is either copied (`COPIED`) or the
 *   person's own (`OWN`); any other fails the count until a change lists it
 *   in one of them.
 * - `terminals`: one, plus one for each command that keeps its terminal
 *   (`HOLDS_TERMINAL`), such as the Node in the foreground.
 *
 * @typedef {Readonly<{ commands: ReadonlyArray<string>; step: number; typed: string }>} FlowLine one typed line and the commands it holds
 * @typedef {Readonly<{ lines: ReadonlyArray<FlowLine>; prompts: ReadonlyArray<string> }>} Flow
 * @typedef {Readonly<{ commands: number; copiedValues: number; prompts: number; terminals: number }>} Counts
 * @typedef {Readonly<{ ci: "unmeasured"; cpus: number; documentedP95Seconds: number | null; marginPercent: number; substitutedP95Seconds: number | null }>} FirstAnswer
 * @typedef {Readonly<{ counts: Counts; firstAnswer: FirstAnswer; flow: string; schema: string }>} Budget
 */

export const BUDGET_SCHEMA = "maia.onboarding-budget/v1";
export const FLOW_DOCUMENT = "docs/getting-started/quick-start.mdx";
export const BUDGET_FILE = "scripts/benchmarks/onboarding-budget.json";

/** @type {ReadonlyArray<keyof Counts>} */
export const COUNT_NAMES = ["commands", "prompts", "copiedValues", "terminals"];

/** The marker the CLI prints after each question it asks a person. */
export const PROMPT_MARKER = "[y/N]";

/** The command that sends the first message, where the flow ends. */
const LAST_COMMAND = /^maia session create\b.*\s--text\b/u;

/**
 * Placeholders a person fills from an earlier command's output, with the
 * pattern that finds the value there.
 * @type {Readonly<Record<string, RegExp>>}
 */
export const COPIED = {
  ["<account>"]: /^[\w-]+: account (\S+) \(/mu,
  ["<project-id>"]: /^project: Project .+ \((\S+)\) registered, receipt /mu,
};

/** Placeholders a person fills from what they already know. */
export const OWN = new Set(["<path-to-your-repository>"]);

/** Programs that run in the foreground until stopped, so they keep a terminal. */
export const HOLDS_TERMINAL = new Set(["maia-node"]);

const STEP_HEADING = /^## (\d+)\. /u;
const QUOTED = /`([^`]*)`/gu;
const PLACEHOLDER = /<[a-z][a-z-]*>/gu;
/** Fence languages whose lines a person types into a shell. */
const SHELL_LANGUAGES = new Set(["bash", "sh", "shell"]);
/** The fence language of output a person reads. */
const OUTPUT_LANGUAGE = "text";
/** Programs whose line in a `text` fence would be a command hidden as output. */
const COMMAND_PROGRAMS = new Set([
  "cd",
  "git",
  "maia",
  "maia-node",
  "npm",
  "pnpm",
]);
/** Balanced quotes from here to the end of the line: the position is outside quotes. */
const OUTSIDE_QUOTES = String.raw`(?=(?:[^'"]|'[^']*'|"[^"]*")*$)`;
/** A `#` at the start of a word, outside quotes. */
const COMMENT = new RegExp(String.raw`(?<=^|\s)#${OUTSIDE_QUOTES}`, "u");
/** `&&`, `||`, `;` and `|` outside quotes, where one command ends and the next starts. */
const SEPARATOR = new RegExp(
  String.raw`\s*(?:&&|\|\||;|\|)\s*${OUTSIDE_QUOTES}`,
  "u",
);

/**
 * A shell line without its comment: a `#` that starts a word outside quotes
 * starts the comment, so `'Fix #1'` keeps its `#`.
 * @param {string} line
 */
export const withoutComment = (line) => {
  const end = line.search(COMMENT);
  return (end === -1 ? line : line.slice(0, end)).trim();
};

/** The commands one typed line holds. @param {string} line */
export const commandsOf = (line) =>
  line
    .split(SEPARATOR)
    .map((part) => part.trim())
    .filter((part) => part !== "");

/** @param {string} line */
export const programOf = (line) => line.split(/\s+/u)[0] ?? "";

/** @param {string} line */
export const placeholdersOf = (line) => line.match(PLACEHOLDER) ?? [];

/**
 * @typedef {{ lines: FlowLine[]; number: number; problems: string[]; prompts: string[] }} Step
 * @typedef {{ current: Step | undefined; fence: string | undefined; pending: string; row: number; steps: Step[]; unnumbered: Array<{ after: number; row: number }> }} Reading
 */

/**
 * One shell line: joins a `\` continuation and adds the line's commands.
 * @param {Step} step @param {Reading} reading @param {string} line
 */
const readShell = (step, reading, line) => {
  const joined = `${reading.pending}${line.trim()}`;
  if (joined.endsWith("\\")) {
    reading.pending = `${joined.slice(0, -1).trimEnd()} `;
    return;
  }
  reading.pending = "";
  const typed = withoutComment(joined);
  if (typed !== "")
    step.lines.push({ commands: commandsOf(typed), step: step.number, typed });
};

/**
 * One line inside a fence of a step: a shell line holds commands, an output
 * line must not, and any other fence is a problem the fence's start reported.
 * @param {Reading} reading @param {string} line
 */
const readFenced = (reading, line) => {
  const step = reading.current;
  if (step === undefined) return;
  if (SHELL_LANGUAGES.has(reading.fence ?? "")) {
    readShell(step, reading, line);
    return;
  }
  if (
    reading.fence === OUTPUT_LANGUAGE &&
    COMMAND_PROGRAMS.has(programOf(line.trim()))
  )
    step.problems.push(
      `line ${String(reading.row)}: a text fence holds the command '${line.trim()}'; a command goes in an sh fence`,
    );
};

/**
 * A fence that opens inside a step: an unlabeled fence, or one of a language
 * that is neither shell nor output, adds a problem.
 * @param {Reading} reading @param {string} language
 */
const openFence = (reading, language) => {
  reading.fence = language;
  const step = reading.current;
  if (
    step === undefined ||
    SHELL_LANGUAGES.has(language) ||
    language === OUTPUT_LANGUAGE
  )
    return;
  step.problems.push(
    language === ""
      ? `line ${String(reading.row)}: an unlabeled fence; label it sh for commands or text for output`
      : `line ${String(reading.row)}: a ${language} fence in a step; use sh for commands or text for output`,
  );
};

/**
 * The questions one prose line quotes: each with the CLI's marker; a quoted
 * question without the marker adds a problem.
 * @param {Step} step @param {number} row @param {string} line
 */
const readQuestions = (step, row, line) => {
  [...line.matchAll(QUOTED)]
    .map((match) => match[1] ?? "")
    .forEach((quoted) => {
      if (quoted.includes(PROMPT_MARKER)) step.prompts.push(quoted);
      else if (quoted.trimEnd().endsWith("?"))
        step.problems.push(
          `line ${String(row)}: the question '${quoted}' lacks its ${PROMPT_MARKER} marker; quote it as the terminal shows it`,
        );
    });
};

/**
 * One line outside a fence: a numbered `## ` heading opens a step, any other
 * `## ` heading closes it, and the reading keeps its row; prose adds its
 * questions.
 * @param {Reading} reading @param {string} line
 */
const readProse = (reading, line) => {
  if (line.startsWith("## ")) {
    const heading = STEP_HEADING.exec(line);
    if (heading === null && reading.steps.length > 0)
      reading.unnumbered.push({
        after: reading.steps.length,
        row: reading.row,
      });
    reading.current =
      heading === null
        ? undefined
        : { lines: [], number: Number(heading[1]), problems: [], prompts: [] };
    if (reading.current !== undefined) reading.steps.push(reading.current);
    return;
  }
  if (reading.current !== undefined)
    readQuestions(reading.current, reading.row, line);
};

/**
 * Reads the document line by line into its numbered steps.
 * @param {string} markdown
 * @returns {Reading}
 */
const read = (markdown) => {
  /** @type {Reading} */
  const reading = {
    current: undefined,
    fence: undefined,
    pending: "",
    row: 0,
    steps: [],
    unnumbered: [],
  };
  markdown.split("\n").forEach((line, index) => {
    reading.row = index + 1;
    if (line.trimStart().startsWith("```")) {
      if (reading.fence === undefined)
        openFence(reading, line.trim().slice(3).split(/\s+/u)[0] ?? "");
      else reading.fence = undefined;
      return;
    }
    if (reading.fence === undefined) readProse(reading, line);
    else readFenced(reading, line);
  });
  return reading;
};

/**
 * The documented flow: the steps up to and including the one that sends the
 * first message. Any problem in those steps fails the parse, naming each.
 * @param {string} markdown
 * @returns {Flow}
 */
export const parseFlow = (markdown) => {
  const { steps, unnumbered } = read(markdown);
  const last = steps.findIndex(({ lines }) =>
    lines.some(({ commands }) =>
      commands.some((command) => LAST_COMMAND.test(command)),
    ),
  );
  if (last === -1)
    throw new Error(
      `${FLOW_DOCUMENT}: no step runs 'maia session create' with --text, so the flow has no end`,
    );
  const included = steps.slice(0, last + 1);
  const problems = [
    ...unnumbered
      .filter(({ after }) => after <= last)
      .map(
        ({ row }) =>
          `line ${String(row)}: an unnumbered heading among the steps; number it or move it after step ${String(steps[last]?.number)}`,
      ),
    ...included.flatMap((step) => step.problems),
  ];
  if (problems.length > 0)
    throw new Error(`${FLOW_DOCUMENT}: ${problems.join("; ")}`);
  return {
    lines: included.flatMap((step) => step.lines),
    prompts: included.flatMap((step) => step.prompts),
  };
};

/**
 * The four counts of a flow. A placeholder that is neither copied nor the
 * person's own fails, naming it.
 * @param {Flow} flow
 * @returns {Counts}
 */
export const countFlow = ({ lines, prompts }) => {
  const commands = lines.flatMap((line) => line.commands);
  const placeholders = commands.flatMap((command) => placeholdersOf(command));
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
      commands.filter((command) => HOLDS_TERMINAL.has(programOf(command)))
        .length,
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

/** @param {unknown} value */
const isSecondsOrNull = (value) =>
  value === null || (typeof value === "number" && value > 0);

const FIRST_ANSWER_KEYS = [
  "ci",
  "cpus",
  "documentedP95Seconds",
  "marginPercent",
  "substitutedP95Seconds",
];

/**
 * Each check of the time block, with the line it adds when it fails: a p95
 * of documented runs and one of substituted runs, each in seconds or null
 * when no run of that kind exists, the CPUs they ran on, the margin a later
 * p95 on the same CPU count may pass them by, and the CI state,
 * `unmeasured` until a CI job runs the drive (ONB-K2).
 * @param {Record<string, unknown>} block
 * @returns {ReadonlyArray<[boolean, string]>}
 */
const timeChecks = (block) => {
  const { ci, cpus, marginPercent } = block;
  return [
    [
      ci === "unmeasured",
      "ci: not unmeasured; no CI job runs the drive yet (ONB-K2)",
    ],
    [
      Number.isInteger(cpus) && Number(cpus) > 0,
      "cpus: not a whole number above 0",
    ],
    ...["documentedP95Seconds", "substitutedP95Seconds"].map(
      (key) =>
        /** @type {[boolean, string]} */ ([
          isSecondsOrNull(block[key]),
          `${key}: not seconds above 0 or null`,
        ]),
    ),
    [
      Number.isInteger(marginPercent) &&
        Number(marginPercent) >= 0 &&
        Number(marginPercent) <= 100,
      "marginPercent: not a whole number from 0 to 100",
    ],
  ];
};

/** @param {unknown} block */
const firstAnswerProblems = (block) =>
  isRecord(block)
    ? [
        ...keyProblems(block, FIRST_ANSWER_KEYS, "firstAnswer."),
        ...timeChecks(block)
          .filter(([ok]) => !ok)
          .map(([, line]) => `firstAnswer.${line}`),
      ]
    : ["firstAnswer: not an object"];

/**
 * The strict schema of the budget file: every key known, every count a whole
 * number, no comment or note field. Returns one line per problem.
 * @param {unknown} budget
 * @returns {string[]}
 */
export const budgetProblems = (budget) => {
  if (!isRecord(budget)) return ["the budget is not a JSON object"];
  const { counts, firstAnswer, flow, schema } = budget;
  return [
    ...keyProblems(budget, ["schema", "flow", "counts", "firstAnswer"], ""),
    ...(schema === BUDGET_SCHEMA ? [] : [`schema: not ${BUDGET_SCHEMA}`]),
    ...(flow === FLOW_DOCUMENT ? [] : [`flow: not ${FLOW_DOCUMENT}`]),
    ...(isRecord(counts) ? countProblems(counts) : ["counts: not an object"]),
    ...firstAnswerProblems(firstAnswer),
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
 * The counts never grow against the base revision's budget. The time block
 * is a measurement, not a count: a reviewed change measures it again.
 * @param {Budget} budget @param {Budget} base
 * @returns {string[]}
 */
export const grownFrom = (budget, base) =>
  COUNT_NAMES.filter((name) => budget.counts[name] > base.counts[name]).map(
    (name) =>
      `counts.${name}: grew from ${String(base.counts[name])} to ${String(budget.counts[name])}; the budget never grows`,
  );
