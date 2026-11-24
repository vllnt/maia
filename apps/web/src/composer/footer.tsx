import type { Session } from "@maiaos/sdk";

import type { Fault } from "../connection";
import type { Loaded } from "../host";

import { choiceFor, type HarnessOption } from "./harness-options";
import { HarnessSelector } from "./harness-selector";
import { SendControls } from "./send-controls";
import type { SendMode } from "./send-mode";

const NO_OPTIONS: readonly HarnessOption[] = [];

/** The line under the field: the harness the Session runs on, then the send controls. */
export const Footer = ({
  blocked,
  harnesses,
  mode,
  onMode,
  onSubmit,
  running,
  session,
}: {
  readonly blocked: boolean;
  readonly harnesses: Loaded<readonly HarnessOption[], Fault>;
  readonly mode: SendMode;
  readonly onMode: (mode: SendMode) => void;
  readonly onSubmit: () => void;
  readonly running: boolean;
  readonly session: Session;
}) => {
  const options = harnesses.status === "ready" ? harnesses.value : NO_OPTIONS;
  return (
    <div className="flex items-center justify-between gap-2">
      <HarnessSelector choice={choiceFor(session, options)} options={options} />
      <SendControls
        blocked={blocked}
        mode={mode}
        onMode={onMode}
        onSubmit={onSubmit}
        running={running}
      />
    </div>
  );
};
