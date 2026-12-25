import { renderToStaticMarkup } from "react-dom/server";
import { vi } from "vitest";

import { agentId } from "../../../../testing/fixture-node.js";
import {
  type Created,
  type CreatePreview,
  emptyForm,
  type RoutineForm,
} from "../../operations/index.js";
import { CreateRoutineView, type CreateRoutineViewProps } from "../view.js";

export const AGENTS: CreateRoutineViewProps["agents"] = {
  agents: [
    { id: agentId(1), name: "Reviewer 1" },
    { id: agentId(2), name: "Reviewer 2" },
  ],
  failed: false,
};

export const CRON_FORM: RoutineForm = {
  ...emptyForm(),
  expression: "0 9 * * 1-5",
  name: "Morning digest",
  prompt: "Summarize the open issues.",
  timezone: "UTC",
};

export const EVENT_FORM: RoutineForm = {
  ...CRON_FORM,
  eventKind: "session.stopped",
  scheduleKind: "event",
};

export const CRON_PREVIEW: CreatePreview = {
  expiresAt: "2026-11-23T10:15:00.000Z",
  inputDigest: `sha256:${"a".repeat(64)}`,
  method: "routine.create.preview",
  name: "Morning digest",
  nextFires: ["2026-11-24T09:00:00.000Z", "2026-11-25T09:00:00.000Z"],
  proof: "p".repeat(43),
  routineId: `routine_${"1".repeat(32)}`,
  schedule: { expression: "0 9 * * 1-5", timezone: "UTC" },
};

export const EVENT_PREVIEW: CreatePreview = {
  ...CRON_PREVIEW,
  nextFires: [],
  schedule: { event: "session.stopped" },
};

export const CREATED: Created = {
  delivery: "new",
  method: "routine.create.confirm",
  routine: {
    id: CRON_PREVIEW.routineId,
    name: "Morning digest",
    state: "paused",
  },
};

export const view = (overrides: Partial<CreateRoutineViewProps> = {}): string =>
  renderToStaticMarkup(
    <CreateRoutineView
      agents={AGENTS}
      errors={{}}
      form={CRON_FORM}
      onAnother={vi.fn()}
      onBack={vi.fn()}
      onChange={vi.fn()}
      onConfirm={vi.fn()}
      onPreview={vi.fn()}
      onRetry={vi.fn()}
      state={{ status: "idle" }}
      {...overrides}
    />,
  );
