/**
 * "100% e2e" as a number: flows passed / flows registered (`e2e/flows/flows.ts`),
 * per host and viewport, from Playwright's JSON report.
 *
 *   pnpm --filter @maiaos/web flows:report <report.json> [desktop=<report.json>] …
 *
 * A bare path is the browser run; `<host>=<path>` names another host's run.
 * The web config writes `.artifacts/playwright/web-report.json`. A flow
 * passes at a viewport when one of its tests ran there and none of them
 * failed. A flow that did not run there (skipped, fixme, untagged, or on a
 * host with no report) counts as failed. The exit code is 1 while a
 * reported host misses a flow.
 */

import { readFileSync } from "node:fs";

import {
  type Flow,
  FLOWS,
  type Host,
  type Viewport,
} from "../../e2e/flows/flows.ts";

type JsonTest = { readonly projectName: string; readonly status: string };
type JsonSpec = {
  readonly tags?: readonly string[];
  readonly tests: readonly JsonTest[];
};
type JsonSuite = {
  readonly specs?: readonly JsonSpec[];
  readonly suites?: readonly JsonSuite[];
};
/** Flow id → viewport → the statuses of its tests that ran there. */
type Results = ReadonlyMap<string, ReadonlyMap<string, readonly string[]>>;

const HOSTS: readonly Host[] = ["browser", "desktop", "mobile"];
const VIEWPORTS: readonly Viewport[] = [
  "desktop",
  "tablet-landscape",
  "tablet",
  "mobile",
];
const PASSED = new Set(["expected", "flaky"]);
const FLOW_TAG = /^@?flow:/u;

const specsOf = (suite: JsonSuite): readonly JsonSpec[] => [
  ...(suite.specs ?? []),
  ...(suite.suites ?? []).flatMap(specsOf),
];

const resultsOf = (path: string): Results => {
  const report = JSON.parse(readFileSync(path, "utf8")) as JsonSuite;
  const results = new Map<string, Map<string, string[]>>();
  specsOf(report).forEach(({ tags = [], tests }) => {
    // The JSON reporter drops a tag's leading "@".
    const flows = tags
      .filter((tag) => FLOW_TAG.test(tag))
      .map((tag) => tag.replace(FLOW_TAG, ""));
    tests
      .filter(({ status }) => status !== "skipped")
      .forEach(({ projectName, status }) => {
        flows.forEach((flow) => {
          const byViewport = results.get(flow) ?? new Map<string, string[]>();
          byViewport.set(projectName, [
            ...(byViewport.get(projectName) ?? []),
            status,
          ]);
          results.set(flow, byViewport);
        });
      });
  });
  return results;
};

const reportsOf = (inputs: readonly string[]): ReadonlyMap<Host, string> => {
  if (inputs.length === 0)
    throw new Error(
      "Usage: flows:report <report.json> [desktop=<report.json>] [mobile=<report.json>]",
    );
  return new Map(
    inputs.map((input): [Host, string] => {
      const [host = "", path] = input.split("=", 2);
      if (path === undefined) return ["browser", input];
      const known = HOSTS.find((name) => name === host);
      if (known === undefined)
        throw new Error(`Unknown host ${host}: use ${HOSTS.join(", ")}.`);
      return [known, path];
    }),
  );
};

/** The flows of `registered` that did not pass at `viewport`. */
const failedAt = (
  registered: readonly Flow[],
  viewport: Viewport,
  results: Results,
) =>
  registered.filter(({ id }) => {
    const statuses = results.get(id)?.get(viewport) ?? [];
    return (
      statuses.length === 0 || !statuses.every((status) => PASSED.has(status))
    );
  });

/** The report's lines for one host, and whether a reported run missed a flow. */
const hostLines = (host: Host, path?: string) => {
  const results: Results = path === undefined ? new Map() : resultsOf(path);
  const hosted = FLOWS.filter(({ hosts }) => hosts.includes(host));
  const rows = VIEWPORTS.flatMap((viewport) => {
    const registered = hosted.filter(({ viewports }) =>
      viewports.includes(viewport),
    );
    if (registered.length === 0) return [];
    const failed = failedAt(registered, viewport, results);
    const passed = registered.length - failed.length;
    const percent = Math.floor((passed / registered.length) * 100);
    const line = `  ${viewport.padEnd(16)} ${String(passed).padStart(3)} / ${String(registered.length)} flows passed (${String(percent)}%)`;
    if (path === undefined || failed.length === 0)
      return [{ line, missed: false }];
    const ids = failed.map(({ id }) => id).join(", ");
    return [
      { line, missed: true },
      { line: `    failed: ${ids}`, missed: true },
    ];
  });
  const heading = `${host}${path === undefined ? " (no report: nothing ran)" : ` (${path})`}`;
  return {
    lines: ["", heading, ...rows.map(({ line }) => line)],
    missed: rows.some(({ missed }) => missed),
  };
};

if (import.meta.main) {
  const reports = reportsOf(process.argv.slice(2));
  const hosts = HOSTS.map((host) => hostLines(host, reports.get(host)));
  process.stdout.write(`${hosts.flatMap(({ lines }) => lines).join("\n")}\n`);
  if (hosts.some(({ missed }) => missed)) process.exitCode = 1;
}
