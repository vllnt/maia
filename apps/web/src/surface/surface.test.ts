import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { MAIA_FEATURE_OPERATIONS } from "@maiaos/protocol/feature-registry";
import { describe, expect, it } from "vitest";

import {
  type Placements,
  PLACEMENTS_FILE,
  surfaceMap,
} from "../../scripts/product-copy/surface-map";

import { SURFACE_BASELINE } from "./baseline";
import { SURFACE_DESKTOP_ONLY } from "./desktop-only";
import { SURFACE_EXEMPT } from "./exempt";

/** The baseline's entry count; lower it as entries leave. A new operation's own pull request is the one change that raises it (D-391). */
const BASELINE_SIZE = 200;

const MAP = JSON.parse(readFileSync(PLACEMENTS_FILE, "utf8")) as Placements;
const PAIRED = new Map(
  MAIA_FEATURE_OPERATIONS.map(({ method, projections }) => [
    method as string,
    projections.paired,
  ]),
);
const EXEMPT = new Map<string, string>(Object.entries(SURFACE_EXEMPT));
/** The Desktop's own calls the Desktop projects (`SURFACE_DESKTOP_ONLY`): rule 3 lets them through. */
const DESKTOP_ONLY = new Set(
  MAIA_FEATURE_OPERATIONS.filter(
    ({ method, projections }) =>
      projections.desktop !== false && method in SURFACE_DESKTOP_ONLY,
  ).map(({ method }) => method as string),
);
const BASELINE = new Map<string, string>(Object.entries(SURFACE_BASELINE));

/** Copy that promises a screen later or shows sample values: plain text with no ops, so rules 2 to 4 miss it. */
const STALE_PROMISE = /later version|coming soon|preview (?:data|values)/iu;

const isLive = (method: string) => Object.hasOwn(MAP.live, method);
const isNamed = (method: string) => Object.hasOwn(MAP.named, method);
const where = (sites: Placements[keyof Placements], method: string) =>
  (sites[method] ?? []).map((file) => `src/${file}`).join(", ");

/** A paired op no screen calls, or one an empty state hides although the browser may call it. */
const hasGap = (method: string) =>
  isNamed(method) ? PAIRED.get(method) === true : !isLive(method);

describe("web surface placements (D-354): every user-facing op has a screen", () => {
  it(
    "rule 1: the committed map matches the sources",
    { timeout: 30_000 },
    () => {
      expect(
        surfaceMap(),
        "src/surface/placements.generated.json is stale: run `pnpm --filter @maiaos/web surface:map` and commit it.",
      ).toStrictEqual(MAP);
    },
  );

  it("rule 2: a user-facing op is called, named in an empty state, or exempt", () => {
    expect(
      [...PAIRED]
        .filter(
          ([method]) =>
            !isLive(method) &&
            !isNamed(method) &&
            !EXEMPT.has(method) &&
            !BASELINE.has(method),
        )
        .map(
          ([method, paired]) =>
            `${method} is user-facing (paired: ${String(paired)}) and no screen places it. In the pull request that adds it (D-391), register it as a known gap: in src/surface/baseline.ts add \`["${method}"]: "SP-${paired ? "W" : "R"}<n>",\` to SURFACE_GAPS, with <n> its surface-parity ask, and raise BASELINE_SIZE in src/surface/surface.test.ts by one. Or place it: ${paired ? "build the screen that calls it" : `name it in a not-offered empty state (ops: ["${method}"])`}. An operation no person uses goes to SURFACE_EXEMPT in src/surface/exempt.ts with a reason.`,
        ),
    ).toStrictEqual([]);
  });

  it("rule 3: the web calls only ops a browser may call", () => {
    expect(
      Object.keys(MAP.live)
        .filter(
          (method) => PAIRED.get(method) !== true && !DESKTOP_ONLY.has(method),
        )
        .map(
          (method) =>
            `The web calls ${method} (${where(MAP.live, method)}) but projections.paired is false, so the Node refuses it from a browser: remove the call and name it in a not-offered empty state (ops: ["${method}"]), or ask the runtime to pair it.`,
        ),
    ).toStrictEqual([]);
  });

  it("rule 4: an empty state never stands in for an op the browser may call", () => {
    expect(
      Object.keys(MAP.named)
        .filter(
          (method) => PAIRED.get(method) === true && !BASELINE.has(method),
        )
        .map(
          (method) =>
            `${where(MAP.named, method)} shows a not-offered empty state for ${method}, which is paired: build the screen and remove ${method} from its ops.`,
        ),
    ).toStrictEqual([]);
  });

  it("rule 5: a proposed op is one the registry does not have yet", () => {
    expect(
      Object.keys(MAP.proposed)
        .filter((name) => PAIRED.has(name))
        .map(
          (name) =>
            `Proposed op ${name} (${where(MAP.proposed, name)}) now exists in the registry: move it from proposed to ops and build the placement.`,
        ),
    ).toStrictEqual([]);
  });

  it("rule 6: an exemption names a registry op the web does not call", () => {
    expect(
      [...EXEMPT.keys()].flatMap((method) => {
        if (!PAIRED.has(method))
          return `SURFACE_EXEMPT names ${method}, which the registry no longer has: remove it from src/surface/exempt.ts.`;
        if (isLive(method))
          return `SURFACE_EXEMPT names ${method}, but the web calls it (${where(MAP.live, method)}): remove the exemption.`;
        if (BASELINE.has(method))
          return `${method} is in both SURFACE_EXEMPT and SURFACE_BASELINE: keep it in one.`;
        return [];
      }),
    ).toStrictEqual([]);
  });

  it("rule 7: no screen promises a later version in plain text, where rules 2 to 4 cannot see it", () => {
    const shell = fileURLToPath(new URL("../preview-shell/", import.meta.url));
    expect(
      readdirSync(shell, { recursive: true })
        .map(String)
        .filter((file) => /\.tsx?$/u.test(file) && !file.includes(".test."))
        .flatMap((file) =>
          readFileSync(join(shell, file), "utf8")
            .split("\n")
            .flatMap((line, index) =>
              STALE_PROMISE.test(line)
                ? `src/preview-shell/${file}:${String(index + 1)} says "${line.trim()}": link the screen that works, or show NotOffered with the ops it needs (ops: [...], proposed: [...]) so the surface map tracks the gap.`
                : [],
            ),
        ),
    ).toStrictEqual([]);
  });

  it("the baseline only shrinks: each entry is a gap today", () => {
    expect(
      [...BASELINE].flatMap(([method, id]) => {
        const paired = PAIRED.get(method);
        if (paired === undefined)
          return `SURFACE_BASELINE names ${method}, which the registry no longer has: remove it from src/surface/baseline.ts.`;
        if (!hasGap(method))
          return `${method} has its placement now: remove it from SURFACE_BASELINE in src/surface/baseline.ts and lower BASELINE_SIZE in src/surface/surface.test.ts.`;
        if (paired && id.startsWith("SP-R"))
          return `${method} is paired now, so its gap is web work: change its id in src/surface/baseline.ts from ${id} to the SP-W row that builds it.`;
        return [];
      }),
    ).toStrictEqual([]);
    expect(
      BASELINE.size,
      BASELINE.size > BASELINE_SIZE
        ? `SURFACE_BASELINE grew from ${BASELINE_SIZE} to ${BASELINE.size}: it grows only by a new operation's own pull request (D-391), which raises BASELINE_SIZE in src/surface/surface.test.ts by one. Otherwise place the op (rules 2 and 4 say how).`
        : `SURFACE_BASELINE shrank to ${BASELINE.size}: set BASELINE_SIZE in src/surface/surface.test.ts to ${BASELINE.size}.`,
    ).toBe(BASELINE_SIZE);
  });
});
