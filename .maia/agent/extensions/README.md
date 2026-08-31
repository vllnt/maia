# Project Maia Agent extensions

This directory is the project-owned extension layer for `maia agent`.

Each extension lives in its own file or directory and is loaded by `maia agent` only when its relative path and exact `sha256:` digest are listed in `.maia/maia.json`. Generate the digest with `maia agent extension digest <path>`.

Extension source executes in the agent process with the operating-system permissions of that process. Review it before pinning its digest. An extension cannot grant Maia operation authority or bypass server-side validation, confirmation, compare-and-set, idempotency, and receipts.

Load order is deterministic:

1. Maia's reviewed, immutable built-in Pi extensions.
2. Explicitly enabled project extensions from this directory.

Project extensions may add behavior through Pi's official extension API but cannot replace reserved Maia authorization, receipt, session, worker, or operation handlers. Only explicit Maia-owned extensions, settings, prompts, themes, and skills are loaded.
