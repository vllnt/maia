import type { DiscoverySessionsListParameters } from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import type { Position } from "../sources/index.js";
import { nativeKey } from "../storage/index.js";

import type { Candidate } from "./candidates.js";
import { assembleScan, cursorPosition } from "./scan.js";

type Parameters = DiscoverySessionsListParameters;

const evidenceOf = (
  executor: Candidate["executor"],
  liveness: Candidate["liveness"],
): Candidate["livenessEvidence"] => {
  if (liveness !== "live") return "no-process-evidence";
  return executor === "claude-code" ? "pid-record" : "vendor-active";
};

const candidate = (
  executor: Candidate["executor"],
  nativeId: string,
  [lastActivity, liveness, observed]: readonly [
    number,
    Candidate["liveness"],
    Candidate["observed"],
  ],
): Candidate => ({
  cwd: "/work/app",
  executor,
  lastActivity,
  liveness,
  livenessEvidence: evidenceOf(executor, liveness),
  nativeId,
  observed,
  sources: [executor === "claude-code" ? "claude" : "codex"],
});

/**
 * Newest first. Liveness is the conservative check (D-078); observed is what a
 * live process shows. A stale Claude record is live but not running; a Codex
 * thread its app-server reports active is live but not observed running.
 */
const vendor = [
  candidate("claude-code", "claude_live", [600, "live", "running"]),
  candidate("claude-code", "claude_ended", [500, "ended", "not-running"]),
  candidate("claude-code", "claude_stale", [450, "live", "not-running"]),
  candidate("codex-cli", "codex_live", [400, "live", "running"]),
  candidate("codex-cli", "codex_unknown", [300, "unknown", "unknown"]),
  candidate("codex-cli", "codex_active", [250, "live", "unknown"]),
  candidate("codex-cli", "codex_adopted_live", [200, "live", "running"]),
  candidate("claude-code", "claude_adopted_ended", [
    100,
    "ended",
    "not-running",
  ]),
];

const knowledge = {
  adoptions: new Map([
    [nativeKey("claude-code", "claude_adopted_ended"), "session_claude"],
    [nativeKey("codex-cli", "codex_adopted_live"), "session_codex"],
  ]),
  maiaNativeKeys: new Set<string>(),
  projectsByCommonDirectory: new Map<string, string>(),
};

const scan = (
  parameters: Partial<Parameters>,
  truncated: readonly {
    readonly resumeAfter: Position;
    readonly source: "claude" | "codex";
  }[] = [],
  rows: readonly Candidate[] = vendor,
) =>
  Effect.runPromise(
    assembleScan(
      rows,
      {
        errors: [],
        knowledge,
        parameters: { limit: 50, sources: ["claude", "codex"], ...parameters },
        since: 0,
        truncated,
      },
      () => Effect.succeed({ orphaned: false }),
    ),
  );

const ids = (result: Awaited<ReturnType<typeof scan>>) =>
  result.items.map((item) => item.nativeId);

describe("scan filters", () => {
  it("lists adopted sessions of both vendors with the Maia Session that holds them", async () => {
    const result = await scan({ adopted: "only" });
    expect(ids(result)).toEqual(["codex_adopted_live", "claude_adopted_ended"]);
    expect(result.items.map((item) => item.adoptedSessionId)).toEqual([
      "session_codex",
      "session_claude",
    ]);
  });

  it("lists sessions no Maia Session holds", async () => {
    const result = await scan({ adopted: "none" });
    expect(ids(result)).toEqual([
      "claude_live",
      "claude_ended",
      "claude_stale",
      "codex_live",
      "codex_unknown",
      "codex_active",
    ]);
    expect(
      result.items.every((item) => item.adoptedSessionId === undefined),
    ).toBe(true);
  });

  it("lists sessions a process shows running and leaves stale, active-only and unknown ones out", async () => {
    const result = await scan({ observed: "running" });
    expect(ids(result)).toEqual([
      "claude_live",
      "codex_live",
      "codex_adopted_live",
    ]);
    expect(result.summary.total).toBe(3);
  });

  it("combines running with not adopted, the hygiene check", async () => {
    const result = await scan({ adopted: "none", observed: "running" });
    expect(ids(result)).toEqual(["claude_live", "codex_live"]);
    const adoptedRunning = await scan({ adopted: "only", observed: "running" });
    expect(ids(adoptedRunning)).toEqual(["codex_adopted_live"]);
  });

  it("filters before it pages, so a page holds only matches and the cursor follows them", async () => {
    const first = await scan({
      adopted: "none",
      limit: 2,
      observed: "running",
    });
    expect(ids(first)).toEqual(["claude_live", "codex_live"]);
    expect(first.nextCursor).toBeUndefined();
    const live = await scan({ limit: 2, observed: "running" });
    expect(ids(live)).toEqual(["claude_live", "codex_live"]);
    const second = await scan({
      cursor: live.nextCursor,
      limit: 2,
      observed: "running",
    });
    expect(ids(second)).toEqual(["codex_adopted_live"]);
    expect(second.nextCursor).toBeUndefined();
  });

  it("projects the observed status beside liveness", async () => {
    const result = await scan({});
    const stale = result.items.find((item) => item.nativeId === "claude_stale");
    expect(stale).toMatchObject({ liveness: "live", observed: "not-running" });
    const active = result.items.find(
      (item) => item.nativeId === "codex_active",
    );
    expect(active).toMatchObject({ liveness: "live", observed: "unknown" });
  });

  it("keeps what comes up to the resume position and continues after it", async () => {
    const resumeAfter = {
      key: nativeKey("codex-cli", "codex_unknown"),
      time: 300,
    };
    const result = await scan({ limit: 50 }, [
      { resumeAfter, source: "codex" },
    ]);
    expect(ids(result)).toEqual([
      "claude_live",
      "claude_ended",
      "claude_stale",
      "codex_live",
      "codex_unknown",
    ]);
    expect(result.summary.total).toBe(5);
    expect(cursorPosition(result.nextCursor)).toEqual(resumeAfter);
    const filtered = await scan({ observed: "running" }, [
      { resumeAfter, source: "codex" },
    ]);
    expect(ids(filtered)).toEqual(["claude_live", "codex_live"]);
    expect(cursorPosition(filtered.nextCursor)).toEqual(resumeAfter);
  });

  it("still answers with a cursor when the truncated read held nothing to show", async () => {
    const resumeAfter = { key: "x", time: 700 };
    const result = await scan({ adopted: "only" }, [
      { resumeAfter, source: "claude" },
    ]);
    expect(result.items).toEqual([]);
    expect(cursorPosition(result.nextCursor)).toEqual(resumeAfter);
  });

  it("ends the walk when a listing ran out of reads before the window", async () => {
    const endOfOrder = { key: "", time: 0 };
    const first = await scan({}, [
      { resumeAfter: endOfOrder, source: "claude" },
    ]);
    expect(first.nextCursor).toBeUndefined();
    expect(first.truncatedSources).toEqual(["claude"]);
  });

  it("never returns a cursor at or before the one it was given", async () => {
    const resumeAfter = {
      key: nativeKey("claude-code", "claude_ended"),
      time: 600,
    };
    const cursor = Buffer.from(
      JSON.stringify([resumeAfter.time, resumeAfter.key]),
    ).toString("base64url");
    const result = await scan({ cursor }, [{ resumeAfter, source: "claude" }]);
    expect(result.nextCursor).toBeUndefined();
    expect(result.truncatedSources).toEqual(["claude"]);
  });

  it("stops at the earliest resume position of the truncated stores", async () => {
    const claude = { key: nativeKey("claude-code", "claude_stale"), time: 450 };
    const result = await scan({}, [
      { resumeAfter: claude, source: "claude" },
      {
        resumeAfter: {
          key: nativeKey("codex-cli", "codex_unknown"),
          time: 300,
        },
        source: "codex",
      },
    ]);
    expect(ids(result)).toEqual([
      "claude_live",
      "claude_ended",
      "claude_stale",
    ]);
    expect(cursorPosition(result.nextCursor)).toEqual(claude);
    expect(result.truncatedSources).toEqual(["claude", "codex"]);
  });

  it("continues after the resume position: the sessions that follow it come next", async () => {
    const first = await scan({ limit: 50 }, [
      {
        resumeAfter: {
          key: nativeKey("codex-cli", "codex_unknown"),
          time: 300,
        },
        source: "codex",
      },
    ]);
    const next = await scan({ cursor: first.nextCursor, limit: 50 });
    expect(ids(next)).toEqual([
      "codex_active",
      "codex_adopted_live",
      "claude_adopted_ended",
    ]);
  });

  it("splits sessions that share one time by key, and loses none", async () => {
    const tied = ["a", "b", "c"].map((id) =>
      candidate("claude-code", id, [700, "ended", "not-running"]),
    );
    const resumeAfter = { key: nativeKey("claude-code", "b"), time: 700 };
    const first = await scan({}, [{ resumeAfter, source: "claude" }], tied);
    expect(ids(first)).toEqual(["a", "b"]);
    expect(cursorPosition(first.nextCursor)).toEqual(resumeAfter);
    const next = await scan({ cursor: first.nextCursor }, [], tied);
    expect(ids(next)).toEqual(["c"]);
  });

  it("names the stores whose listing stopped at a bound, and none otherwise", async () => {
    const complete = await scan({});
    const stopped = await scan({}, [
      { resumeAfter: { key: "", time: 0 }, source: "codex" },
    ]);
    expect(complete.truncatedSources).toEqual([]);
    expect(stopped.truncatedSources).toEqual(["codex"]);
  });
});
