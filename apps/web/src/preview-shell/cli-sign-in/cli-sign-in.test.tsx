import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { DetectedCli } from "../settings";
import { SectionView } from "../settings/sections";
import { SETTINGS_DATA } from "../testing/settings-access";

import { type CliSignIn, CliSignInContext, type CliSignInState } from ".";

const ROWS: readonly DetectedCli[] = [
  {
    executorId: "codex-cli",
    kind: "beta",
    name: "Codex CLI",
    readiness: "signed-out",
    signIn: {
      command: "maia login codex --device-code",
      kind: "device-code",
      name: "codex-2",
    },
    version: "0.172.0",
  },
  {
    executorId: "claude-code",
    kind: "alpha",
    name: "Claude Code",
    readiness: "signed-out",
    signIn: { command: "maia login claude", kind: "terminal" },
    version: "2.1.0",
  },
];

const page = (
  <SectionView
    data={{ ...SETTINGS_DATA, clis: ROWS, connections: [] }}
    id="clis"
  />
);

const withHook = (state: CliSignInState) => {
  const hook = (): CliSignIn => ({
    reset: () => {
      // A static render never resets.
    },
    start: () => {
      // A static render never starts.
    },
    state,
  });
  return renderToStaticMarkup(
    <CliSignInContext value={hook}>{page}</CliSignInContext>,
  );
};

describe("a CLI row's sign-in", () => {
  it("names the terminal commands where the page may not start a sign-in", () => {
    const html = renderToStaticMarkup(page);
    expect(html).toContain("maia login codex --device-code");
    expect(html).toContain("maia login claude");
    expect(html).not.toContain(">Sign in<");
  });

  it("offers Codex a sign-in here and keeps Claude Code at the terminal", () => {
    const html = withHook({ status: "idle" });
    expect(html).toContain(">Sign in<");
    expect(html).toContain("maia login claude");
  });

  it("shows the code and the address the Node gave, and the account that takes the sign-in", () => {
    const html = withHook({
      status: "done",
      value: {
        account: "codex-2",
        expiresAt: "2026-12-06T03:15:00.000Z",
        receiptId: "receipt_login",
        userCode: "ABCD-12345",
        verificationUrl: "https://auth.example.com/device",
      },
    });
    expect(html).toContain('href="https://auth.example.com/device"');
    expect(html).toContain("ABCD-12345");
    expect(html).toContain("before 03:15 UTC");
    expect(html).toContain("Account codex-2 takes the sign-in");
  });

  it("says why the Node refused", () => {
    expect(
      withHook({ status: "failed", text: "The Node refused the request." }),
    ).toContain("The Node refused the request.");
  });
});
