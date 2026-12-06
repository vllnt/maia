import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { MAIA_WORKER_SKILL } from "../worker-skill/index.js";

import {
  classifyMaiaSkillCopy,
  MAIA_SKILLS,
  type MaiaSkill,
  maiaSkillOf,
} from "./catalog.js";

const sha256 = (text: string): string =>
  `sha256:${createHash("sha256").update(text).digest("hex")}`;

const skill = (name: MaiaSkill["name"]): MaiaSkill => maiaSkillOf(name);

describe("the Maia skills the Node embeds", () => {
  it("number each skill's version by its place among its releases", () => {
    MAIA_SKILLS.forEach((entry) => {
      expect(entry.version).toBe(entry.releases.length);
      expect(entry.releases[entry.version - 1]).toBe(`sha256:${entry.digest}`);
    });
  });

  it("give the worker Skill the Node injects into Sessions", () => {
    const worker = skill("maia-worker");
    expect(MAIA_WORKER_SKILL.markdown).toBe(worker.markdown);
    expect(MAIA_WORKER_SKILL.digest).toBe(worker.digest);
  });

  it("read a copy as installed, outdated or edited by its digest", () => {
    const worker = skill("maia-worker");
    const current = `sha256:${worker.digest}`;
    const first = worker.releases[0] ?? "";
    expect(classifyMaiaSkillCopy(worker, current)).toEqual({
      state: "installed",
      version: worker.version,
    });
    expect(classifyMaiaSkillCopy(worker, first)).toEqual({
      state: "outdated",
      version: 1,
    });
    expect(
      classifyMaiaSkillCopy(worker, sha256(`${worker.markdown}\n`)),
    ).toEqual({ state: "edited" });
    expect(
      classifyMaiaSkillCopy(skill("maia-orchestration"), current),
      "another skill's release is an edit of this one",
    ).toEqual({ state: "edited" });
  });

  it("number a revert to an earlier text as a new version", () => {
    const worker = skill("maia-worker");
    const current = `sha256:${worker.digest}`;
    const earlier = worker.releases[0] ?? "";
    const reverted: MaiaSkill = {
      ...worker,
      releases: [current, earlier, current],
      version: 3,
    };
    expect(classifyMaiaSkillCopy(reverted, current)).toEqual({
      state: "installed",
      version: 3,
    });
    expect(classifyMaiaSkillCopy(reverted, earlier)).toEqual({
      state: "outdated",
      version: 2,
    });
  });

  it("read a copy with CRLF line ends or a byte order mark as edited", () => {
    const worker = skill("maia-worker");
    [
      worker.markdown.replaceAll("\n", "\r\n"),
      `\uFEFF${worker.markdown}`,
    ].forEach((text) => {
      expect(classifyMaiaSkillCopy(worker, sha256(text))).toEqual({
        state: "edited",
      });
    });
  });

  it("know the worker Skill the Node embedded before this catalog", () => {
    expect(skill("maia-worker").releases).toContain(
      "sha256:e4590c27967040b830da599fe8b64dc404e0c93fe8f511dd0dfee78f5530919f",
    );
  });
});
