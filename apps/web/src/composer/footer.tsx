import type { Session } from "@maiaos/sdk";

import { choiceFor, type HarnessOption } from "./harness-options";
import { HarnessSelector } from "./harness-selector";
import { SendControls } from "./send-controls";
import type { SendMode } from "./send-mode";

/**
 * The harnesses the selector offers: none, so it names the Session's own.
 * `harness.installed.list` would list them, but the paired surface may not
 * call it yet (`projections.paired: false`), so the page does not ask.
 */
const NO_OPTIONS: readonly HarnessOption[] = [];

/** The line under the field: the harness the Session runs on, then the send controls. */
export const Footer = ({
  blocked,
  mode,
  onMode,
  onSubmit,
  running,
  session,
}: {
  readonly blocked: boolean;
  readonly mode: SendMode;
  readonly onMode: (mode: SendMode) => void;
  readonly onSubmit: () => void;
  readonly running: boolean;
  readonly session: Session;
}) => (
  <div className="flex items-center justify-between gap-2">
    <HarnessSelector
      choice={choiceFor(session, NO_OPTIONS)}
      options={NO_OPTIONS}
    />
    <SendControls
      blocked={blocked}
      mode={mode}
      onMode={onMode}
      onSubmit={onSubmit}
      running={running}
    />
  </div>
);
