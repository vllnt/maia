import type { HarnessChangePreview } from "@maiaos/sdk";
import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../connection";
import { failedWith, fakePage, type Sent } from "../../testing/fake-page";

import { confirmCliChange, previewCliChange } from "./commands";
import { cliChangeReceipt, cliChangeReview } from "./reviews";

const methodOf = (sent: Sent): string =>
  String(Reflect.get(Reflect.get(JSON.parse(sent.body), "payload"), "method"));
const parametersOf = (sent: readonly Sent[]): unknown => {
  const first = sent[0];
  if (first === undefined) throw new Error("The page sent nothing.");
  return Reflect.get(
    Reflect.get(JSON.parse(first.body), "payload"),
    "parameters",
  );
};

/** Runs a program against a Node that refuses everything, so the test reads what the page asked. */
const run = async <TValue>(
  program: Effect.Effect<TValue, { readonly text: string }, Connection>,
) => {
  const page = fakePage((sent) =>
    failedWith(sent, { code: "storage_conflict", message: "Stop here." }),
  );
  const failure = await Effect.runPromise(
    program.pipe(
      Effect.flip,
      Effect.provide(Layer.succeed(Connection, makeConnection(page.platform))),
    ),
  );
  return { failure, sent: page.sent };
};

const READY: HarnessChangePreview = {
  actorId: "actor_operator",
  commandId: "command_install",
  executor: "codex-cli",
  expiresAt: "2026-12-06T03:01:00.000Z",
  inputDigest: `sha256:${"c".repeat(64)}`,
  issuedAt: "2026-12-06T03:00:00.000Z",
  method: "harness.install.preview",
  plan: {
    command: "<installer> @openai/codex@0.172.0",
    package: "@openai/codex",
    prefix: "/home/user/.local",
    publishedAt: "2026-11-24T10:00:00.000Z",
    version: "0.172.0",
  },
  proof: "p".repeat(43),
  state: "ready",
};

describe("CLI install and update requests", () => {
  it("asks the install preview for a missing CLI and the update preview for an installed one", async () => {
    const install = await run(
      previewCliChange({ change: "install", executorId: "codex-cli" }),
    );
    expect(install.sent.map(methodOf)).toEqual(["harness.install.preview"]);
    expect(parametersOf(install.sent)).toMatchObject({ executor: "codex-cli" });
    expect(install.failure.text).toBe("Stop here.");
    const update = await run(
      previewCliChange({ change: "update", executorId: "claude-code" }),
    );
    expect(update.sent.map(methodOf)).toEqual(["harness.update.preview"]);
  });

  it("asks nothing for a CLI Maia does not install", async () => {
    const { failure, sent } = await run(
      previewCliChange({ change: "install", executorId: "gateway" }),
    );
    expect(sent).toEqual([]);
    expect(failure.text).toBe("Maia runs only Claude Code and Codex accounts.");
  });

  it("confirms the previewed plan as the same command, with its digest and proof", async () => {
    const { sent } = await run(confirmCliChange(READY));
    expect(sent.map(methodOf)).toEqual(["harness.install.confirm"]);
    expect(parametersOf(sent)).toEqual({
      commandId: "command_install",
      executor: "codex-cli",
      inputDigest: `sha256:${"c".repeat(64)}`,
      proof: "p".repeat(43),
    });
  });

  it("confirms nothing when the Node offered no plan", async () => {
    const { failure, sent } = await run(
      confirmCliChange({
        actorId: "actor_operator",
        commandId: "command_install",
        executor: "codex-cli",
        method: "harness.install.preview",
        reason: "already-installed",
        state: "blocked",
      }),
    );
    expect(sent).toEqual([]);
    expect(failure.text).toContain("nothing to confirm");
  });
});

describe("CLI install words", () => {
  it("names the exact release, its date and the folder before the person confirms", () => {
    const review = cliChangeReview(READY);
    expect(review.title).toBe("Install Codex CLI 0.172.0?");
    expect(review.confirm).toBe("Install");
    expect(review.description).toContain(
      "installs Codex CLI 0.172.0, released 2026-11-24",
    );
    expect(review.description).toContain("/home/user/.local");
    expect(review.blocked).toBeUndefined();
  });

  it("says why the Node offers nothing, with its hint, and blocks the confirmation", () => {
    const review = cliChangeReview({
      actorId: "actor_operator",
      commandId: "command_update",
      executor: "claude-code",
      hint: "claude update",
      method: "harness.update.preview",
      reason: "installed-another-way",
      state: "blocked",
    });
    expect(review.blocked).toBe(
      "Claude Code was installed another way: update it the way it was installed. claude update",
    );
  });

  it("quotes the receipt, and says when a retry found it done", () => {
    const confirmed = {
      delivery: "new",
      executor: "codex-cli",
      installed: { binary: "/home/user/.local/bin/codex", version: "0.172.0" },
      receipt: { receiptId: "receipt_install" },
    } as const;
    expect(cliChangeReceipt(confirmed)).toBe(
      "Installed: Codex CLI 0.172.0, approved for Sessions. Receipt receipt_install.",
    );
    expect(cliChangeReceipt({ ...confirmed, delivery: "duplicate" })).toMatch(
      /^Already done:/u,
    );
  });
});
