import type { Missing } from "./model";

/**
 * What these screens cannot show yet, in a person's words; the comment on
 * each names the runtime ask and the operation that would give it
 * (`skills-instructions-gaps.md`). A part of a screen that needs one shows
 * its words instead of a value; nothing here is sample data.
 */
export const MISSING = {
  // SK-2: skills.add, skills.update and skills.outdated
  addSkill: {
    proposed: ["skills.add", "skills.update", "skills.outdated"],
    text: "Add a Skill from the registry or a repository path, and check for updates.",
  },
  // SK-12: agentSpec.skills through agents.change
  agentSkills: {
    text: "Which Skills an Agent enables or turns off.",
  },
  // SK-8: session.skills.list
  composerSkills: {
    proposed: ["session.skills.list"],
    text: "No Skills reach this Session yet.",
  },
  // SK-5: config.drift.show
  drift: {
    proposed: ["config.drift.show"],
    text: "Whether each CLI's own files match the set.",
  },
  // SK-3: config.resolve
  effective: {
    proposed: ["config.resolve"],
    text: "The bundle a Session of one executor receives.",
  },
  // SK-9: a browser fan-out over your other Nodes
  fanOut: {
    text: "The same set on your other machines.",
  },
  // SK-4: config.apply.preview and config.apply.confirm
  nativeSync: {
    proposed: ["config.apply.preview", "config.apply.confirm"],
    text: "Writes Maia's files into each CLI's own folders on this machine.",
  },
  // SK-2: skills.list {scope: project}
  projectSkills: {
    proposed: ["skills.list"],
    text: "The Skills the repository pins in skills-lock.json.",
  },
  // execution.file.read: execution.file.read for a browser
  repoFiles: {
    ops: ["execution.file.read"],
    text: "The text of the repository's AGENTS.md and CLAUDE.md.",
  },
  // SK-9: skills.sync.set.build
  setApply: {
    proposed: ["skills.sync.set.build"],
    text: "Applying a new set needs one built from a Git commit on the Node.",
  },
  // SK-1: instructions.show {scope: user}
  userInstructions: {
    proposed: ["instructions.show"],
    text: "Your own instructions and rules, kept in ~/.maia/intent on your home Node.",
  },
  // SK-2: skills.list {scope: user}
  userSkills: {
    proposed: ["skills.list"],
    text: "Your own Skills, pinned in ~/.maia/intent/skills-lock.json.",
  },
  // SK-1: instructions.show {scope: container}
  workspaceInstructions: {
    proposed: ["instructions.show"],
    text: "Instructions and rules for every Project of this Workspace, kept by the Node.",
  },
} as const satisfies Readonly<Record<string, Missing>>;
