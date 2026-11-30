/** A `sha256:` content hash of a skill folder; a made-up value. */
export const SKILL_HASH = `sha256:${"5c".repeat(32)}`;

/**
 * A synthetic `maia.migration/v1` set-up with every class: two projects (one
 * without a folder), an agent with one memory entry, a routine that agent
 * runs, a skill, two session pointers (one a transcript file) and a host.
 * No name belongs to a real set-up; the documentation page shows the same file.
 */
export const MIGRATION = {
  agents: [
    {
      executor: "codex-cli",
      instructions: "Review each pull request for correctness.",
      memory: [
        {
          createdAt: "2026-10-01T09:00:00Z",
          sourceId: "note-1",
          text: "The team merges on green checks.",
        },
      ],
      name: "Reviewer",
      project: "project-orchard",
      sourceId: "agent-reviewer",
    },
  ],
  hosts: [
    {
      name: "build-1",
      reach: {
        address: "ops@build-1.example.com",
        credential: { secret: "build-login" },
        transport: "ssh",
      },
      role: "worker",
      sourceId: "host-build",
    },
  ],
  origin: "studio-laptop",
  projects: [
    {
      credential: { secret: "orchard-repo" },
      defaultBranch: "main",
      name: "Orchard",
      path: "/srv/orchard",
      remote: "git@git.example.com:studio/orchard.git",
      sourceId: "project-orchard",
    },
    {
      name: "Lantern",
      remote: "https://git.example.com/studio/lantern.git",
      sourceId: "project-lantern",
    },
  ],
  routines: [
    {
      agent: "agent-reviewer",
      enabled: true,
      name: "morning-digest",
      project: "project-orchard",
      prompt: "Summarise the pull requests merged yesterday.",
      schedule: { expression: "30 7 * * 1-5", timezone: "Europe/Paris" },
      sourceId: "routine-digest",
    },
  ],
  schema: "maia.migration/v1",
  sessions: [
    {
      endedAt: "2026-10-02T11:30:00Z",
      project: "project-orchard",
      sourceId: "session-41",
      startedAt: "2026-10-02T10:00:00Z",
      title: "Fix the flaky build",
      transcript: { executor: "codex-cli", nativeId: "thread-41" },
    },
    {
      sourceId: "session-42",
      title: "Draft the roadmap",
      transcript: { location: "exports/session-42.jsonl" },
    },
  ],
  skills: [
    {
      contentHash: SKILL_HASH,
      name: "release-notes",
      source: {
        path: "release-notes",
        repository: "https://git.example.com/studio/skills.git",
        revision: "v3",
      },
      sourceId: "skill-release-notes",
    },
  ],
} as const;
