import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { layer } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import { expect } from "vitest";

import { cli } from "../../testing/service-command-cli.js";
import {
  fakeServiceManager,
  SERVICE_LABEL,
  SERVICE_TEMPORARY,
  serviceWorld,
} from "../../testing/user-service.js";

layer(NodeFileSystem.layer)("maia-node service", (it) => {
  it.effect(
    "tells a person what a preview would do and how to confirm it",
    () =>
      Effect.gen(function* () {
        const made = yield* serviceWorld({ temporaryDirectory: "/tmp/own" });
        const manager = fakeServiceManager();
        const pinned = `${made.request.layout.binDirectory}:${made.toolDirectory}:`;
        const preview = yield* cli(made, manager, ["service", "install"]);
        expect(preview.exitCode).toBe(0);
        expect(preview.stdout).toContain("Preview, nothing was changed.");
        expect(preview.stdout).toContain(
          `\n  codex       ${made.toolDirectory}\n  claude      not found; Sessions cannot use it. Install it, then run this install again\n  PATH        ${pinned}`,
        );
        expect(preview.stdout).toContain(
          `\n  TMPDIR      ${SERVICE_TEMPORARY}\n  This shell's TMPDIR is /tmp/own: a Node started by hand from it publishes elsewhere`,
        );
        const [, digest = ""] =
          /--confirm-digest ([0-9a-f]{64})\n$/u.exec(preview.stdout) ?? [];
        const applied = yield* cli(made, manager, [
          "service",
          "install",
          "--confirm-digest",
          digest,
        ]);
        expect(applied).toMatchObject({ exitCode: 0, stderr: "" });
        expect(applied.stdout).toContain(
          "Installed the background service of profile default (dev.maia.node.default) and handed it to the service manager to start now and at each login. Check that the Node runs with 'maia-node service show --profile default'; its log is ",
        );
        const shown = yield* cli(made, manager, ["service", "show"]);
        expect(shown.stdout).toContain(
          "installed, loaded, running (pid 4242).",
        );
        expect(shown.stdout).toContain(`\n  PATH        ${pinned}`);
        expect(shown.stdout).toMatch(
          /\n {2}descriptor {2}absent at \S+\/connection\.json\n$/u,
        );
        expect(shown.stdout).not.toMatch(/ready|session/iu);
        expect(preview.stdout).not.toContain("Applying restarts the Node");
        const stopping = yield* cli(made, manager, ["service", "remove"]);
        expect(stopping.stdout).toContain(
          "\n  Applying stops the Node: a turn that a Session of this profile is running is cut off and its result is unknown. When the Node next starts that turn continues as the same turn, with a note to its agent, before any message queued behind it, unless a Run dispatched the turn (the Run owns the retry). The Session waits for a person when the turn was steered or someone asked to interrupt or cancel it, a message sent behind it was cancelled or rejected, the Session changed after the cut, the turn was waiting on a person's answer that the Node cancelled, the Session is past its hourly resume cap, or the Node refuses the resume. In each case the turn ends as cut, and a message queued behind it still runs as written.\nApply it with '--yes'",
        );
        const removed = yield* cli(made, manager, [
          "service",
          "remove",
          "--yes",
        ]);
        expect(removed.stdout).toContain(
          "The Node's state, its log and the installed versions stay.",
        );
      }),
  );

  it.effect(
    "says which definition an install replaces, and calls a file Maia did not write foreign",
    () =>
      Effect.gen(function* () {
        const made = yield* serviceWorld();
        const manager = fakeServiceManager();
        const fileSystem = yield* FileSystem.FileSystem;
        const folder = join(made.request.userHome, "Library/LaunchAgents");
        const path = join(folder, `${SERVICE_LABEL}.plist`);
        yield* fileSystem.makeDirectory(folder, { recursive: true });
        yield* fileSystem.writeFileString(
          path,
          "<!-- Managed by Maia (maia.user-service/v1) -->\nedited by hand\n",
        );
        const preview = yield* cli(made, manager, ["service", "install"]);
        expect(preview.stdout).toContain(
          `\n  Replaces the definition at ${path}, which differs from the one this install writes.\nApply it with '--yes'`,
        );
        yield* fileSystem.writeFileString(path, "<plist/>\n");
        const shown = yield* cli(made, manager, ["service", "show"]);
        expect(shown.stdout).toContain(
          "Background service of profile default: foreign (Maia did not write the definition at the path), not loaded, not running.",
        );
        expect(shown.stdout).not.toContain("\n  PATH ");
      }),
  );
});
