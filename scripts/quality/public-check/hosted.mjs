import process from "node:process";

import { runCommand } from "../../lib/process.mjs";

import { forkJobs } from "./workflow-forks.mjs";

/**
 * The hosted settings a public repository needs, read through
 * `gh api --method GET` alone: this module never writes. A setting the API
 * will not show for a private repository is "unverifiable while private",
 * which fails: the check never guesses a setting.
 *
 * Pre-flip mode (`--pre-flip`) is for the run before the flip. It lists
 * the settings GitHub offers to public repositories alone (secret
 * scanning, push protection, fork pull request approval) as "after the
 * flip" instead of failing them, and it needs the API to report the
 * repository as private. A public repository, or one whose visibility the
 * API does not show, gets the normal run.
 */

/** @typedef {Readonly<{ body: unknown; status: number }>} ApiAnswer */
/** @typedef {(path: string) => ApiAnswer} ReadApi */
/** @typedef {Readonly<{ fix: string; problem: string; where: string }>} Finding */
/** @typedef {Readonly<{ isPrivate: boolean; path: string; where: string }>} Target */

/** @param {string} text @returns {unknown} */
const parseBody = (text) => {
  try {
    /** @type {unknown} */
    const body = JSON.parse(text);
    return body;
  } catch {
    return;
  }
};

/**
 * Reads one API path with `gh api --method GET --include`: the status line
 * comes back with the body, so a refusal stands apart from a setting.
 * @param {string} command the `gh` to run
 * @returns {ReadApi}
 */
export const githubApi = (command) => (path) => {
  const run = runCommand({
    arguments: ["api", "--method", "GET", "--include", path],
    command,
    cwd: process.cwd(),
    maximumBufferBytes: 16 * 1024 * 1024,
  });
  const status = /^HTTP\/[\d.]+ (\d{3})/u.exec(run.stdout);
  const start = run.stdout.search(/\r?\n\r?\n/u);
  return {
    body: start === -1 ? undefined : parseBody(run.stdout.slice(start).trim()),
    status: status === null ? 0 : Number(status[1]),
  };
};

/** @param {unknown} value @param {ReadonlyArray<string>} keys @returns {unknown} */
const at = (value, keys) =>
  keys.reduce(
    (current, key) =>
      typeof current === "object" && current !== null
        ? Reflect.get(current, key)
        : undefined,
    value,
  );

/**
 * A setting the API did not show.
 * @param {Target} target
 * @param {Readonly<{ fix: string; status: number; what: string }>} setting
 * @returns {Finding}
 */
const unshown = ({ isPrivate, where }, { fix, status, what }) => {
  const refused = isPrivate && status >= 400 && status < 500;
  return {
    fix,
    problem: `${what}: ${refused ? "unverifiable while private" : `the API answered ${String(status)}`}`,
    where,
  };
};

/** @param {unknown} settings @param {Target} target @returns {ReadonlyArray<Finding>} */
const scanningFindings = (settings, target) =>
  [
    ["secret_scanning", "secret scanning"],
    ["secret_scanning_push_protection", "push protection"],
  ].flatMap(([key = "", label = ""]) => {
    const state = at(settings, ["security_and_analysis", key, "status"]);
    if (state === "enabled") return [];
    const fix = `the owner turns on ${label} in the repository's security settings`;
    if (state === undefined) {
      return [unshown(target, { fix, status: 403, what: label })];
    }
    return [
      { fix, problem: `${label} is ${String(state)}`, where: target.where },
    ];
  });

/**
 * @param {unknown} settings @param {Target} target @param {(text: string) => boolean} matchesTerm
 * @returns {ReadonlyArray<Finding>}
 */
const textFindings = (settings, { where }, matchesTerm) => {
  const description = at(settings, ["description"]);
  const topics = at(settings, ["topics"]);
  const list = Array.isArray(topics) ? topics.map(String) : [];
  return [
    ...(typeof description === "string" && matchesTerm(description)
      ? [
          {
            fix: "the owner rewrites the description in generic words",
            problem: "the description names a private term or third party",
            where: `${where} description`,
          },
        ]
      : []),
    ...list.flatMap((topic, index) =>
      matchesTerm(topic)
        ? [
            {
              fix: "the owner removes the topic or puts a generic one",
              problem: "the topic names a private term or third party",
              where: `${where} topic ${String(index + 1)} of ${String(list.length)}`,
            },
          ]
        : [],
    ),
  ];
};

/** @param {ApiAnswer} approval @param {Target} target @returns {ReadonlyArray<Finding>} */
const approvalFindings = (approval, target) => {
  const fix =
    "the owner sets Actions approval for fork pull requests to every outside contributor";
  if (approval.status !== 200) {
    return [
      unshown(target, {
        fix,
        status: approval.status,
        what: "fork pull request approval",
      }),
    ];
  }
  const policy = at(approval.body, ["approval_policy"]);
  if (policy === "all_external_contributors") return [];
  return [
    {
      fix,
      problem: `fork pull requests need approval for ${String(policy)} alone`,
      where: target.where,
    },
  ];
};

/**
 * @param {ReadonlyArray<Readonly<{ path: string; source: string }>>} workflows
 * @returns {ReadonlyArray<Finding>}
 */
const workflowFindings = (workflows) =>
  workflows
    .flatMap(({ path, source }) => forkJobs(path, source))
    .map(({ event, job, runner, workflow }) => ({
      fix: "guard the job with github.event.pull_request.head.repo.full_name == github.repository, or run it on a GitHub-hosted runner",
      problem: `a ${event} event from a fork can start job "${job}" on ${runner}, which GitHub does not host`,
      where: workflow,
    }));

/**
 * @param {ApiAnswer} settings @param {Target} target @param {(text: string) => boolean} matchesTerm
 * @returns {ReadonlyArray<Finding>}
 */
const settingsFindings = (settings, target, matchesTerm) => {
  if (settings.status !== 200) {
    return [
      unshown(target, {
        fix: "sign gh in with a token that reads the repository (gh auth status)",
        status: settings.status,
        what: "repository settings",
      }),
    ];
  }
  return textFindings(settings.body, target, matchesTerm);
};

/**
 * The findings on settings GitHub offers to public repositories alone.
 * @param {ReadApi} api @param {ApiAnswer} settings @param {Target} target
 * @returns {ReadonlyArray<Finding>}
 */
const publicOnlyFindings = (api, settings, target) => [
  ...(settings.status === 200 ? scanningFindings(settings.body, target) : []),
  ...approvalFindings(
    api(`${target.path}/actions/permissions/fork-pr-contributor-approval`),
    target,
  ),
];

/**
 * @param {Readonly<{
 *   api: ReadApi;
 *   matchesTerm: (text: string) => boolean;
 *   preFlip?: boolean | undefined;
 *   repository: string;
 *   workflows: ReadonlyArray<Readonly<{ path: string; source: string }>>;
 * }>} input
 * @returns {Readonly<{
 *   afterFlip: ReadonlyArray<Finding>;
 *   counts: Readonly<Record<string, number>>;
 *   findings: ReadonlyArray<Finding>;
 * }>}
 */
export const checkHosted = (input) => {
  const { api, matchesTerm, preFlip = false, repository, workflows } = input;
  const settings = api(`repos/${repository}`);
  const visibility = at(settings.body, ["private"]);
  /** @type {Target} */
  const target = {
    isPrivate: visibility !== false,
    path: `repos/${repository}`,
    where: `repository ${repository}`,
  };
  const publicOnly = publicOnlyFindings(api, settings, target);
  const lenient = preFlip && settings.status === 200 && visibility === true;
  const afterFlip = lenient ? publicOnly : [];
  const forks = workflowFindings(workflows);
  return {
    afterFlip,
    counts: {
      forkJobs: forks.length,
      workflows: workflows.length,
      ...(lenient ? { afterFlip: afterFlip.length } : {}),
    },
    findings: [
      ...settingsFindings(settings, target, matchesTerm),
      ...(lenient ? [] : publicOnly),
      ...forks,
    ],
  };
};
