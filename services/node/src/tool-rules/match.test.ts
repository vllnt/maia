import type { ToolRule } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import { matchToolRules } from "./match.js";

const command = (text: string) => ({ command: text, kind: "command" as const });
const files = (...paths: string[]) => ({ kind: "file_change" as const, paths });
const deny = (prefix: string): ToolRule => ({
  action: "deny",
  kind: "command",
  prefix,
});
const allow = (prefix: string): ToolRule => ({
  action: "allow",
  kind: "command",
  prefix,
});
const path = (action: ToolRule["action"], glob: string): ToolRule => ({
  action,
  kind: "file_change",
  path: glob,
});
const ROOT = "/work/repo";

describe("command rules", () => {
  it("match a prefix word by word, never inside a word", () => {
    const rules = [deny("git push --force")];
    expect(
      matchToolRules(rules, command("git  push --force origin main"), ROOT),
    ).toMatchObject({
      action: "deny",
      number: 1,
    });
    expect(
      matchToolRules(rules, command("git push --force-with-lease"), ROOT),
    ).toBeUndefined();
  });

  it("take the first rule that matches", () => {
    const subject = command("git push --force");
    expect(
      matchToolRules(
        [allow("git push"), deny("git push --force")],
        subject,
        ROOT,
      ),
    ).toMatchObject({
      action: "allow",
      number: 1,
    });
    expect(
      matchToolRules(
        [deny("git push --force"), allow("git push")],
        subject,
        ROOT,
      ),
    ).toMatchObject({
      action: "deny",
      number: 1,
    });
  });

  it("deny any part of a compound command and allow only when every part is allowed", () => {
    const rules = [deny("git push --force"), allow("pnpm test"), allow("cd")];
    expect(
      matchToolRules(rules, command("cd app && git push --force"), ROOT),
    ).toMatchObject({
      action: "deny",
      number: 1,
    });
    expect(
      matchToolRules(rules, command("pnpm test; rm -rf build"), ROOT),
    ).toBeUndefined();
    expect(
      matchToolRules(rules, command("cd app && pnpm test"), ROOT),
    ).toMatchObject({
      action: "allow",
      number: 3,
    });
  });

  it("never allow a command whose substitution or redirection hides what runs", () => {
    const rules = [allow("echo")];
    expect(
      matchToolRules(rules, command("echo $(rm -rf x)"), ROOT),
    ).toBeUndefined();
    expect(matchToolRules(rules, command("echo `id`"), ROOT)).toBeUndefined();
    expect(
      matchToolRules(rules, command("echo hi > ~/.profile"), ROOT),
    ).toBeUndefined();
    expect(matchToolRules(rules, command("echo hi"), ROOT)).toMatchObject({
      action: "allow",
    });
  });

  it("leave a request to a person behind an ask rule, or when nothing matches", () => {
    const rules: ToolRule[] = [
      { action: "ask", kind: "command", prefix: "pnpm publish" },
      allow("pnpm"),
    ];
    expect(
      matchToolRules(rules, command("pnpm publish"), ROOT),
    ).toBeUndefined();
    expect(
      matchToolRules(rules, command("curl https://example.com"), ROOT),
    ).toBeUndefined();
    expect(
      matchToolRules([path("allow", "**")], command("pnpm test"), ROOT),
    ).toBeUndefined();
  });
});

describe("file change rules", () => {
  it("match globs relative to the worktree root", () => {
    const rules = [path("allow", "src/**/*.ts")];
    expect(
      matchToolRules(rules, files("/work/repo/src/a/b.ts"), ROOT),
    ).toMatchObject({
      action: "allow",
    });
    expect(matchToolRules(rules, files("src/index.ts"), ROOT)).toMatchObject({
      action: "allow",
    });
    expect(
      matchToolRules(rules, files("/work/repo/src/a/b.js"), ROOT),
    ).toBeUndefined();
  });

  it("reach outside the worktree only through a literal '..'", () => {
    expect(
      matchToolRules([path("allow", "**")], files("/etc/hosts"), ROOT),
    ).toBeUndefined();
    expect(
      matchToolRules([path("allow", "*/x")], files("/work/x"), ROOT),
    ).toBeUndefined();
    expect(
      matchToolRules([path("deny", "../**")], files("/work/other/x"), ROOT),
    ).toMatchObject({
      action: "deny",
    });
  });

  it("deny when any written path is denied, and allow only when all are allowed", () => {
    const rules = [path("deny", "**/.env"), path("allow", "**")];
    expect(
      matchToolRules(
        rules,
        files("/work/repo/a.ts", "/work/repo/app/.env"),
        ROOT,
      ),
    ).toMatchObject({
      action: "deny",
      number: 1,
    });
    expect(
      matchToolRules(rules, files("/work/repo/a.ts", "/tmp/b"), ROOT),
    ).toBeUndefined();
  });
});
