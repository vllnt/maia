import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";

import { parse } from "yaml";

import { suite, suiteRun } from "./canary.mjs";
import {
  canaryPath,
  canaryStepNames,
  leftOut,
  leftOutEnvironment,
  leftOutJobs,
  stagedStep,
} from "./canary-path.mjs";

/** @typedef {Readonly<{ environment: Readonly<Record<string, string>>; id: string; script: string }>} WorkflowStep */

/** @param {unknown} value @returns {Record<string, unknown>} */
const recordOf = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? /** @type {Record<string, unknown>} */ (value)
    : {};

const releaseJobs = recordOf(
  recordOf(
    parse(
      readFileSync(
        fileURLToPath(
          new URL("../../../../.github/workflows/publish.yml", import.meta.url),
        ),
        "utf8",
      ),
    ),
  ).jobs,
);

/** @param {Readonly<{ job: string; step: string }>} mirrored */
const idOf = ({ job, step }) => `${job}: ${step}`;

/**
 * The steps that run a script in every job the path does not leave out, in
 * the order the workflow lists them: `<job>: <step>`, script and variables.
 * @type {ReadonlyArray<WorkflowStep>}
 */
const workflowSteps = Object.keys(releaseJobs)
  .filter((job) => !Object.hasOwn(leftOutJobs, job))
  .flatMap((job) => {
    const { steps } = recordOf(releaseJobs[job]);
    assert.ok(Array.isArray(steps), job);
    return steps
      .map(recordOf)
      .filter(({ run }) => typeof run === "string")
      .map(({ env, name, run }) => ({
        environment: Object.fromEntries(
          Object.entries(recordOf(env)).map(([variable, value]) => [
            variable,
            String(value),
          ]),
        ),
        id: idOf({ job, step: String(name) }),
        script: String(run),
      }));
  });

/** A script on one line: continuations joined and blanks collapsed. @param {string} script */
const flat = (script) =>
  script.replaceAll("\\\n", " ").replaceAll(/\s+/gu, " ").trim();

/** @param {ReadonlyArray<WorkflowStep>} steps @param {Readonly<{ job: string; step: string }>} mirrored */
const stepOf = (steps, mirrored) => {
  const [only, ...others] = steps.filter(({ id }) => id === idOf(mirrored));
  assert.ok(only !== undefined && others.length === 0, idOf(mirrored));
  return only;
};

/**
 * Each timed step whose mirrored workflow step runs another script than the
 * path says it runs, named with that workflow step.
 * @param {ReadonlyArray<WorkflowStep>} steps
 */
const differences = (steps) =>
  canaryPath.flatMap(({ mirrors, name, script }) =>
    mirrors
      .filter(
        (mirrored) =>
          flat(stepOf(steps, mirrored).script) !==
          flat(mirrored.script ?? script),
      )
      .map((mirrored) => `${name} (${idOf(mirrored)})`),
  );

void test("every step that runs a script in the release workflow's jobs that build, pack and test the tarballs is timed by the local-canary path or left out with its reason, once, and every other job is left out with its reason", () => {
  const timed = canaryPath.flatMap(({ mirrors }) => mirrors.map(idOf));
  const named = [...timed, ...Object.keys(leftOut)];
  assert.deepEqual(
    named.toSorted(),
    workflowSteps.map(({ id }) => id).toSorted(),
  );
  assert.equal(new Set(named).size, named.length);
  Object.entries({ ...leftOut, ...leftOutJobs }).forEach(([name, reason]) => {
    assert.ok(reason.trim().length > 0, name);
  });
  Object.keys(leftOutJobs).forEach((job) => {
    assert.ok(Object.hasOwn(releaseJobs, job), job);
  });
});

void test("the local-canary path runs its steps in the workflow's order", () => {
  const order = canaryPath.map(({ mirrors: [first] }) =>
    workflowSteps.indexOf(
      stepOf(workflowSteps, first ?? { job: "", step: "" }),
    ),
  );
  assert.deepEqual(
    order,
    order.toSorted((left, right) => left - right),
  );
});

void test("each workflow step a timed step stands for runs the whole script the path says it runs: the step's own, or the one it names where its own differs", () => {
  assert.deepEqual(differences(workflowSteps), []);
});

void test("a mirrored workflow step that gains a flag or a command fails the comparison, which names the timed step and the workflow step", () => {
  canaryPath.forEach(({ mirrors, name }) => {
    mirrors.forEach((mirrored) => {
      [" --verbose", "\necho done"].forEach((gained) => {
        const changed = workflowSteps.map((step) =>
          step.id === idOf(mirrored)
            ? { ...step, script: `${step.script}${gained}` }
            : step,
        );
        assert.deepEqual(differences(changed), [`${name} (${idOf(mirrored)})`]);
      });
    });
  });
});

// A runner sets these two itself; the path sets them for the one step that refuses to run without them.
const runnerOnly = new Set(["CI", "GITHUB_ACTIONS"]);

/**
 * The variables that count in a comparison, each with its value, as one text.
 * @param {Readonly<Record<string, string>>} variables @param {(variable: string) => boolean} skipped
 */
const kept = (variables, skipped) =>
  Object.entries(variables)
    .filter(([variable]) => !skipped(variable))
    .map(([variable, value]) => `${variable}=${value}`)
    .toSorted()
    .join("\n");

/**
 * Each timed step whose mirrored workflow step sets other variables, or
 * another value for one, than the path says it sets, named with that workflow
 * step. The comparison skips a variable the path leaves out with its reason.
 * @param {ReadonlyArray<WorkflowStep>} steps
 */
const variableDifferences = (steps) =>
  canaryPath.flatMap(({ environment = {}, mirrors, name }) => {
    const set = kept(environment, (variable) => runnerOnly.has(variable));
    return mirrors
      .filter(
        (mirrored) =>
          kept(stepOf(steps, mirrored).environment, (variable) =>
            Object.hasOwn(leftOutEnvironment, variable),
          ) !== set,
      )
      .map((mirrored) => `${name} (${idOf(mirrored)})`);
  });

void test("a timed step sets the variables its workflow steps set, each to the value the workflow gives it, and one it does not set is left out with its reason", () => {
  assert.deepEqual(variableDifferences(workflowSteps), []);
  const all = new Set(
    workflowSteps.flatMap(({ environment }) => Object.keys(environment)),
  );
  Object.entries(leftOutEnvironment).forEach(([name, reason]) => {
    assert.ok(all.has(name), name);
    assert.ok(reason.trim().length > 0, name);
  });
});

void test("a mirrored workflow step that changes the value of a variable, drops one or gains one fails the comparison, which names the timed step and the workflow step", () => {
  canaryPath.forEach(({ mirrors, name }) => {
    mirrors.forEach((mirrored) => {
      const { environment } = stepOf(workflowSteps, mirrored);
      const compared = Object.keys(environment).filter(
        (variable) => !Object.hasOwn(leftOutEnvironment, variable),
      );
      const changes = [
        { ...environment, ["MAIA_GAINED"]: "1" },
        ...compared.map((variable) => ({
          ...environment,
          [variable]: `${environment[variable] ?? ""}0`,
        })),
        ...compared.map((variable) =>
          Object.fromEntries(
            Object.entries(environment).filter(([name_]) => name_ !== variable),
          ),
        ),
      ];
      changes.forEach((changed) => {
        const steps = workflowSteps.map((step) =>
          step.id === idOf(mirrored) ? { ...step, environment: changed } : step,
        );
        assert.deepEqual(variableDifferences(steps), [
          `${name} (${idOf(mirrored)})`,
        ]);
      });
    });
  });
});

void test("the release workflow's switch that compiles every test hook out is the value the path sets: another value there fails the comparison", () => {
  const build = {
    job: "build",
    step: "Build the public packages and the web app",
  };
  assert.equal(
    stepOf(workflowSteps, build).environment.MAIA_RELEASE_BUILD,
    "1",
  );
  const steps = workflowSteps.map((step) =>
    step.id === idOf(build)
      ? {
          ...step,
          environment: { ...step.environment, ["MAIA_RELEASE_BUILD"]: "0" },
        }
      : step,
  );
  assert.deepEqual(variableDifferences(steps), [
    `public packages built (${idOf(build)})`,
  ]);
});

/** @param {string} path a file of the repository, from its root */
const sourceOf = (path) =>
  readFileSync(
    fileURLToPath(new URL(`../../../../${path}`, import.meta.url)),
    "utf8",
  );

/**
 * The daily job as the rules below read it: the workflow, the package scripts
 * and the variables the command hands the upgrade suite.
 * @typedef {Readonly<{ scripts: Record<string, unknown>; suiteVariables: ReadonlyArray<string>; workflow: Record<string, unknown> }>} DailyJob
 */

/** @type {DailyJob} */
const dailyJob = {
  scripts: recordOf(
    recordOf(/** @type {unknown} */ (JSON.parse(sourceOf("package.json"))))
      .scripts,
  ),
  suiteVariables: Object.keys(
    suiteRun(
      // prettier-ignore
      { evidence: "/tmp/maia-canary-t0abc", id: "t0abc", runs: "", scratch: "/tmp/mc-t0abc", sha: "0".repeat(40), window: "" },
      { canary: "/c/release.json", previous: "/p/release.json" },
    ).environment,
  ),
  workflow: recordOf(parse(sourceOf(".github/workflows/canary-update.yml"))),
};

/** @param {Record<string, unknown>} workflow @returns {ReadonlyArray<Record<string, unknown>>} its jobs */
const jobsOf = (workflow) =>
  Object.values(recordOf(workflow.jobs)).map(recordOf);

/** @param {Record<string, unknown>} workflow @returns {ReadonlyArray<Record<string, unknown>>} the steps of its jobs, in order */
const stepsIn = (workflow) =>
  jobsOf(workflow).flatMap(({ steps }) =>
    Array.isArray(steps) ? steps.map(recordOf) : [],
  );

/** @param {Record<string, unknown>} workflow @param {RegExp} command @returns {ReadonlyArray<number>} the places of the steps that run it */
const placesOf = (workflow, command) =>
  stepsIn(workflow).flatMap(({ run }, place) =>
    command.test(String(run)) ? [place] : [],
  );

const documented = /^pnpm metrics:canary --runs \S+ --window \S+/mu;
const checked =
  /^node scripts\/metrics\/dx\/dx\.mjs check \S+ --require-measured$/mu;
const cleaned = /^\s*pnpm metrics:canary --clean \S+/mu;

/**
 * Whether a `permissions` block lists its scopes and gives each `read` or
 * `none`. A block that is absent, or one word such as `write-all`, leaves the
 * token whatever the repository's default gives it; `id-token` has no read
 * level, so a block that names that scope fails.
 * @param {unknown} permissions
 */
const readsAlone = (permissions) =>
  typeof permissions === "object" &&
  permissions !== null &&
  Object.entries(permissions).every(
    ([scope, level]) =>
      scope !== "id-token" && (level === "read" || level === "none"),
  );

/** @param {Record<string, unknown>} workflow @returns {ReadonlyArray<string>} the lines of its steps' scripts, trimmed */
const scriptLines = (workflow) =>
  stepsIn(workflow).flatMap(({ run }) =>
    typeof run === "string" ? run.split("\n").map((line) => line.trim()) : [],
  );

/** The job's whole use of sudo: the account's service manager and its lingering, each with its undoing. */
const sudoCommands = [
  'sudo loginctl disable-linger "$(id -u)" || status=1',
  'sudo loginctl enable-linger "$uid"',
  'sudo systemctl start "$unit"',
  'sudo systemctl stop "user@$(id -u).service" || status=1',
];

/**
 * The step that turns lingering on: it reads the state before, leaves an
 * account that lingers already, and sets the flag right after the change.
 */
const lingerOn =
  /(?:^| )before=\$\(loginctl show-user "\$uid" -p Linger --value 2> \/dev\/null \|\| true\) (?:echo "[^"]*" )?if \[ "\$before" = yes \]; then exit 0; fi sudo loginctl enable-linger "\$uid" echo "LINGER_ENABLED=1" >> "\$GITHUB_ENV"(?: |$)/u;
/** The undoing: lingering goes off under the flag alone. */
const lingerOff =
  /(?:^| )if \[ "\$LINGER_ENABLED" = 1 \]; then sudo loginctl disable-linger "\$\(id -u\)" \|\| status=1 fi(?: |$)/u;

/**
 * Whether the workflow leaves the account's lingering as it found it: one
 * step turns it on by the rule of `lingerOn`, a step that always runs turns
 * it off by the rule of `lingerOff`, and no other line of any script names
 * the flag or changes lingering.
 * @param {Record<string, unknown>} workflow
 */
const restoresLingering = (workflow) => {
  const steps = stepsIn(workflow);
  const touching = scriptLines(workflow).filter((line) =>
    /LINGER_ENABLED|(?:enable|disable)-linger/u.test(line),
  );
  return (
    touching.length === 4 &&
    steps.filter(({ run }) => lingerOn.test(flat(String(run)))).length === 1 &&
    steps.filter(
      (step) =>
        lingerOff.test(flat(String(step.run))) &&
        String(step.if).includes("always()"),
    ).length === 1
  );
};

/**
 * What the daily workflow of the packed canary update must keep, each rule
 * with the sentence a failure prints.
 * @type {ReadonlyArray<readonly [string, (job: DailyJob) => boolean]>}
 */
const dailyJobRules = [
  [
    "a schedule and a manual start are its triggers, so no pull request starts it",
    ({ workflow }) =>
      Object.keys(recordOf(workflow.on)).toSorted().join(",") ===
      "schedule,workflow_dispatch",
  ],
  [
    "one step runs the documented command, which the package script gives to canary.mjs",
    ({ scripts, workflow }) =>
      placesOf(workflow, documented).length === 1 &&
      scripts["metrics:canary"] === "node scripts/metrics/dx/canary/canary.mjs",
  ],
  [
    "the command hands the upgrade suite the switch of its packed-install case",
    ({ suiteVariables }) => suiteVariables.includes(suite.plan),
  ],
  [
    "a later step checks the report with --require-measured",
    ({ workflow }) =>
      placesOf(workflow, checked).some(
        (place) => place > (placesOf(workflow, documented)[0] ?? Infinity),
      ),
  ],
  [
    "a step that always runs cleans the run as --clean does",
    ({ workflow }) =>
      stepsIn(workflow).some(
        (step) =>
          cleaned.test(String(step.run)) &&
          String(step.if).includes("always()"),
      ),
  ],
  [
    "each job has a time limit",
    ({ workflow }) =>
      jobsOf(workflow).every(
        (job) => typeof job["timeout-minutes"] === "number",
      ),
  ],
  [
    "no repository secret is named",
    ({ workflow }) => !JSON.stringify(workflow).includes("secrets."),
  ],
  [
    "it uses sudo for four commands alone: the account's service manager started and stopped, its lingering turned on and off",
    ({ workflow }) =>
      scriptLines(workflow)
        .filter((line) => /\bsudo\b/u.test(line))
        .toSorted()
        .join("\n") === sudoCommands.join("\n"),
  ],
  [
    "lingering is turned on only where it was off, the flag follows the change, and a step that always runs turns it off under that flag alone",
    ({ workflow }) => restoresLingering(workflow),
  ],
  [
    "its token reads and no more: no write scope and no id-token, for the workflow and for each job",
    ({ workflow }) =>
      readsAlone(workflow.permissions) &&
      jobsOf(workflow).every(
        ({ permissions }) =>
          permissions === undefined || readsAlone(permissions),
      ),
  ],
];

/** @param {DailyJob} job @returns {ReadonlyArray<string>} the rules the job breaks */
const dailyJobProblems = (job) =>
  dailyJobRules.filter(([, holds]) => !holds(job)).map(([rule]) => rule);

/**
 * The daily job with each step that runs `command` changed.
 * @param {RegExp} command @param {(step: Record<string, unknown>) => Record<string, unknown>} change
 * @returns {DailyJob}
 */
const withStep = (command, change) => ({
  ...dailyJob,
  workflow: {
    ...dailyJob.workflow,
    jobs: Object.fromEntries(
      Object.entries(recordOf(dailyJob.workflow.jobs)).map(([name, job]) => [
        name,
        {
          ...recordOf(job),
          steps: stepsIn({ jobs: { [name]: job } }).map((step) =>
            command.test(String(step.run)) ? change(step) : step,
          ),
        },
      ]),
    ),
  },
});

void test("the daily workflow runs the documented command of the packed canary update, which sets the packed-case switch, checks the report, cleans up on every way out, has a time limit, names no secret, holds a token that reads alone and is started by no pull request", () => {
  assert.deepEqual(dailyJobProblems(dailyJob), []);
  assert.equal(suite.plan, "MAIA_NODE_CANARY_INSTALL");
});

void test("a daily workflow whose token may write or sign, that lists no scope, or one of whose jobs widens its token breaks the token's rule, and that rule alone", () => {
  const { workflow } = dailyJob;
  const token = dailyJobRules.at(-1)?.[0];
  const scopes = recordOf(workflow.permissions);
  /** @type {ReadonlyArray<unknown>} */
  const widened = [
    { ...scopes, contents: "write" },
    { ...scopes, ["id-token"]: "write" },
    undefined,
    "write-all",
  ];
  widened.forEach((permissions) => {
    // prettier-ignore
    assert.deepEqual(dailyJobProblems({ ...dailyJob, workflow: { ...workflow, permissions } }), [token]);
  });
  // prettier-ignore
  const jobs = Object.fromEntries(Object.entries(recordOf(workflow.jobs)).map(([name, job]) => [name, { ...recordOf(job), permissions: { contents: "write" } }]));
  // prettier-ignore
  assert.deepEqual(dailyJobProblems({ ...dailyJob, workflow: { ...workflow, jobs } }), [token]);
});

void test("a daily workflow that a pull request starts, that runs another command, whose command sets no switch, that skips the check or the cleanup, that has no time limit or that names a secret breaks its rule, and that rule alone", () => {
  const { scripts, suiteVariables, workflow } = dailyJob;
  const [trigger, command, switched, check, cleanup, limit, secret] =
    dailyJobRules.map(([rule]) => rule);
  /** @type {ReadonlyArray<readonly [string | undefined, DailyJob]>} */
  const broken = [
    // prettier-ignore
    [trigger, { ...dailyJob, workflow: { ...workflow, on: { ...recordOf(workflow.on), ["pull_request"]: {} } } }],
    // prettier-ignore
    [trigger, { ...dailyJob, workflow: { ...workflow, on: { ["pull_request_target"]: {}, ["workflow_dispatch"]: {} } } }],
    // prettier-ignore
    [command, { ...dailyJob, scripts: { ...scripts, ["metrics:canary"]: "node scripts/metrics/dx/dx.mjs" } }],
    // prettier-ignore
    [switched, { ...dailyJob, suiteVariables: suiteVariables.filter((name) => name !== suite.plan) }],
    // prettier-ignore
    [check, withStep(checked, (step) => ({ ...step, run: String(step.run).replace(" --require-measured", "") }))],
    [cleanup, withStep(cleaned, ({ if: _, ...step }) => step)],
    // prettier-ignore
    [limit, { ...dailyJob, workflow: { ...workflow, jobs: Object.fromEntries(Object.entries(recordOf(workflow.jobs)).map(([name, job]) => [name, { ...recordOf(job), ["timeout-minutes"]: undefined }])) } }],
    // prettier-ignore
    [secret, withStep(documented, (step) => ({ ...step, env: { ["TOKEN"]: "$" + "{{ secrets.TOKEN }}" } }))],
  ];
  broken.forEach(([rule, job]) => {
    assert.deepEqual(dailyJobProblems(job), [rule]);
  });
  // Without its command the job checks no report of a run either.
  assert.deepEqual(
    dailyJobProblems(
      withStep(documented, (step) => ({
        ...step,
        run: "pnpm metrics:compare",
      })),
    ),
    [command, check],
  );
});

void test("a daily workflow that turns lingering on where it was on already, sets the flag before the change or not at all, turns lingering off without the flag or not on every way out, or gains a use of sudo breaks its rule", () => {
  const [sudo, lingering] = dailyJobRules.slice(7, 9).map(([rule]) => rule);
  const on = /enable-linger/u;
  const off = /disable-linger/u;
  const guard = 'if [ "$before" = yes ]; then exit 0; fi\n';
  const flag = 'echo "LINGER_ENABLED=1" >> "$GITHUB_ENV"\n';
  /** @param {RegExp} command @param {(script: string) => string} change */
  const rewritten = (command, change) =>
    withStep(command, (step) => ({ ...step, run: change(String(step.run)) }));
  /** @type {ReadonlyArray<readonly [ReadonlyArray<string | undefined>, DailyJob]>} */
  const broken = [
    // An account that lingered before the run would lose its lingering.
    [[lingering], rewritten(on, (script) => script.replace(guard, ""))],
    // prettier-ignore
    [[lingering], rewritten(on, (script) => flag + script.replace(flag, ""))],
    // Lingering the job turned on would stay on.
    [[lingering], rewritten(on, (script) => script.replace(flag, ""))],
    // prettier-ignore
    [[lingering], rewritten(off, (script) => script.replace('if [ "$LINGER_ENABLED" = 1 ]; then', "if true; then"))],
    [[lingering], withStep(off, ({ if: _, ...step }) => step)],
    // prettier-ignore
    [[sudo], rewritten(documented, (script) => `sudo apt-get install -y a-package\n${script}`)],
    // prettier-ignore
    [[sudo, lingering], rewritten(documented, (script) => `sudo loginctl enable-linger "$uid"\n${script}`)],
  ];
  broken.forEach(([rules, job], place) => {
    assert.deepEqual(dailyJobProblems(job), rules, String(place));
  });
  // Each change above changed the script it names.
  broken.forEach(([, job], place) => {
    assert.notDeepEqual(job.workflow, dailyJob.workflow, String(place));
  });
});

void test("a timing file's steps are the path's, each named once, then the canary staged for the update", () => {
  assert.deepEqual(canaryStepNames, [
    ...canaryPath.map(({ name }) => name),
    stagedStep,
  ]);
  assert.equal(new Set(canaryStepNames).size, canaryStepNames.length);
});
