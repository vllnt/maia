/**
 * `skills@1.7.0 list -g --json` for four installed Skills, as the pinned CLI
 * printed it, with the home scrubbed to `__HOME__`. The last entry (no
 * matching agent, so an empty `agents` array) comes from the author, not the CLI.
 */
const PINNED_OUTPUT = String.raw`[
  {
    "name": "gamma",
    "path": "__HOME__/.agents/skills/gamma",
    "scope": "global",
    "agents": [
      "Codex",
      "Cursor"
    ],
    "source": null,
    "sourceUrl": null,
    "sourceType": null
  },
  {
    "name": "alpha",
    "path": "__HOME__/.claude/skills/alpha",
    "scope": "global",
    "agents": [
      "Claude Code"
    ],
    "source": null,
    "sourceUrl": null,
    "sourceType": null
  },
  {
    "name": "beta",
    "path": "__HOME__/.codex/skills/beta",
    "scope": "global",
    "agents": [
      "Codex"
    ],
    "source": null,
    "sourceUrl": null,
    "sourceType": null
  },
  {
    "name": "delta",
    "path": "__HOME__/.cursor/skills/delta",
    "scope": "global",
    "agents": [
      "Cursor"
    ],
    "source": null,
    "sourceUrl": null,
    "sourceType": null
  },
  {
    "name": "epsilon",
    "path": "__HOME__/.unmatched/skills/epsilon",
    "scope": "global",
    "agents": [],
    "source": null,
    "sourceUrl": null,
    "sourceType": null
  }
]`;

export const PINNED_SKILLS_LIST_OUTPUT = (home: string): string =>
  PINNED_OUTPUT.split("__HOME__").join(home);
