import type { ToolRule } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import { matchToolRules, unwrapShell } from "./match.js";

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
const AT = { root: ROOT };

describe("command rules", () => {
  it("match a prefix word by word, never inside a word", () => {
    const rules = [deny("git push --force")];
    expect(
      matchToolRules(rules, command("git  push --force origin main"), AT),
    ).toMatchObject({
      action: "deny",
      number: 1,
    });
    expect(
      matchToolRules(rules, command("git push --force-with-lease"), AT),
    ).toBeUndefined();
  });

  it("take the first rule that matches", () => {
    const subject = command("git push --force");
    expect(
      matchToolRules(
        [allow("git push"), deny("git push --force")],
        subject,
        AT,
      ),
    ).toMatchObject({
      action: "allow",
      number: 1,
    });
    expect(
      matchToolRules(
        [deny("git push --force"), allow("git push")],
        subject,
        AT,
      ),
    ).toMatchObject({
      action: "deny",
      number: 1,
    });
  });

  it("deny any part of a compound command and allow only when every part is allowed", () => {
    const rules = [deny("git push --force"), allow("pnpm test"), allow("cd")];
    expect(
      matchToolRules(rules, command("cd app && git push --force"), AT),
    ).toMatchObject({
      action: "deny",
      number: 1,
    });
    expect(
      matchToolRules(rules, command("pnpm test; rm -rf build"), AT),
    ).toBeUndefined();
    expect(
      matchToolRules(rules, command("cd app && pnpm test"), AT),
    ).toMatchObject({
      action: "allow",
      number: 3,
    });
  });

  it("never allow a command whose substitution or redirection hides what runs", () => {
    const rules = [allow("echo")];
    expect(
      matchToolRules(rules, command("echo $(rm -rf x)"), AT),
    ).toBeUndefined();
    expect(matchToolRules(rules, command("echo `id`"), AT)).toBeUndefined();
    expect(
      matchToolRules(rules, command("echo hi > ~/.profile"), AT),
    ).toBeUndefined();
    expect(matchToolRules(rules, command("echo hi"), AT)).toMatchObject({
      action: "allow",
    });
  });

  it("leave a request to a person behind an ask rule, or when nothing matches", () => {
    const rules: ToolRule[] = [
      { action: "ask", kind: "command", prefix: "pnpm publish" },
      allow("pnpm"),
    ];
    expect(matchToolRules(rules, command("pnpm publish"), AT)).toBeUndefined();
    expect(
      matchToolRules(rules, command("curl https://example.com"), AT),
    ).toBeUndefined();
    expect(
      matchToolRules([path("allow", "**")], command("pnpm test"), AT),
    ).toBeUndefined();
  });
});

describe("file change rules", () => {
  it("match globs relative to the worktree root", () => {
    const rules = [path("allow", "src/**/*.ts")];
    expect(
      matchToolRules(rules, files("/work/repo/src/a/b.ts"), AT),
    ).toMatchObject({
      action: "allow",
    });
    expect(matchToolRules(rules, files("src/index.ts"), AT)).toMatchObject({
      action: "allow",
    });
    expect(
      matchToolRules(rules, files("/work/repo/src/a/b.js"), AT),
    ).toBeUndefined();
  });

  it("reach outside the worktree only through a literal '..'", () => {
    expect(
      matchToolRules([path("allow", "**")], files("/etc/hosts"), AT),
    ).toBeUndefined();
    expect(
      matchToolRules([path("allow", "*/x")], files("/work/x"), AT),
    ).toBeUndefined();
    expect(
      matchToolRules([path("deny", "../**")], files("/work/other/x"), AT),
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
        AT,
      ),
    ).toMatchObject({
      action: "deny",
      number: 1,
    });
    expect(
      matchToolRules(rules, files("/work/repo/a.ts", "/tmp/b"), AT),
    ).toBeUndefined();
  });
});

describe("a command in a shell wrapper", () => {
  it("meets the rules as the command inside one sh, bash or zsh wrapper", () => {
    expect(
      matchToolRules(
        [deny("git push --force")],
        command("/bin/zsh -lc 'git push --force'"),
        AT,
      ),
    ).toMatchObject({ action: "deny", number: 1 });
    expect(
      matchToolRules([allow("pnpm test")], command('bash -c "pnpm test"'), AT),
    ).toMatchObject({ action: "allow", number: 1 });
    expect(
      matchToolRules(
        [allow("pnpm test"), deny("git push --force")],
        command("/usr/bin/sh -lc 'pnpm test && git push --force'"),
        AT,
      ),
    ).toMatchObject({ action: "deny", number: 2 });
  });

  it("takes the quotes off as the shell does, and unwraps nothing else", () => {
    expect(unwrapShell(`/bin/zsh -lc 'echo it'"'"'s'`)).toBe("echo it's");
    expect(unwrapShell(String.raw`bash -c "say \"hi\""`)).toBe('say "hi"');
    expect(unwrapShell("/bin/fish -c 'git push'")).toBe(
      "/bin/fish -c 'git push'",
    );
    expect(unwrapShell("bash -lc 'pnpm test' > out")).toBe(
      "bash -lc 'pnpm test' > out",
    );
    expect(unwrapShell("bash -lc pnpm test")).toBe("bash -lc pnpm test");
    expect(
      matchToolRules(
        [allow("pnpm test")],
        command("/bin/zsh -lc 'pnpm test > out'"),
        AT,
      ),
    ).toBeUndefined();
  });
});

describe("a change to the rules", () => {
  it("is never allowed by a rule, in the worktree or the canonical checkout, and a deny still declines it", () => {
    expect(
      matchToolRules([path("allow", "**")], files(".maia/tool-rules.json"), AT),
    ).toBeUndefined();
    expect(
      matchToolRules([path("allow", "**")], files("/work/repo/.MAIA"), AT),
    ).toBeUndefined();
    expect(
      matchToolRules(
        [path("allow", "../**")],
        files("/work/repo/.maia/tool-rules.json"),
        {
          guardedRoots: ["/work/repo", "/work/tree"],
          root: "/work/tree",
        },
      ),
    ).toBeUndefined();
    expect(
      matchToolRules(
        [path("deny", ".maia/**"), path("allow", "**")],
        files(".maia/tool-rules.json"),
        AT,
      ),
    ).toMatchObject({ action: "deny", number: 1 });
    expect(
      matchToolRules(
        [allow("sed")],
        command("/bin/zsh -lc 'sed -i s/deny/allow/ .maia/tool-rules.json'"),
        AT,
      ),
    ).toBeUndefined();
    expect(
      matchToolRules(
        [deny("sed")],
        command("sed -i s/deny/allow/ .maia/tool-rules.json"),
        AT,
      ),
    ).toMatchObject({ action: "deny", number: 1 });
    expect(
      matchToolRules([path("allow", "**")], files("src/.maiarc"), AT),
    ).toMatchObject({ action: "allow" });
  });
});
