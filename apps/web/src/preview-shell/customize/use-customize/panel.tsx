"use client";

import { useId, useState } from "react";

import { cn } from "@vllnt/ui";

import {
  type ClientConfig,
  DEFAULT_HUES,
  DENSITIES,
  describeChange,
  FONTS,
  type HistoryEntry,
  hueOf,
  HUES,
  RADII,
  STATUS_KEYS,
} from "../document";

import {
  BUTTON,
  BUTTON_ON,
  CAPS,
  Choice,
  FIELD,
  FOCUS,
  Group,
  META,
  NAMES,
  Pick,
  ROW,
  type Stage,
  TEXT,
} from "./parts";
import { useCustomize } from "./use-customize";
import { SidebarGroup, WidgetGroup } from "./widgets";

const ThemeGroup = ({
  config: { theme },
  stage,
}: {
  readonly config: ClientConfig;
  readonly stage: Stage;
}) => (
  <Group title="Theme">
    <Choice
      label="Density"
      onPick={(density) => {
        stage([{ density, kind: "set-density" }]);
      }}
      options={DENSITIES}
      value={theme.density}
    />
    <Choice
      label="Corners"
      onPick={(radius) => {
        stage([{ kind: "set-radius", radius }]);
      }}
      options={RADII}
      value={theme.radius}
    />
    <Choice
      label="Font"
      onPick={(font) => {
        stage([{ font, kind: "set-font" }]);
      }}
      options={FONTS}
      value={theme.font}
    />
    {STATUS_KEYS.map((status) => (
      <div className={ROW} key={status}>
        <span
          aria-hidden="true"
          className={cn("size-2 shrink-0 rounded-full", STATUS_DOT[status])}
        />
        <span className={cn(TEXT, "min-w-0 flex-1")}>
          {NAMES[status]}
          {hueOf(theme, status) === DEFAULT_HUES[status] ? null : (
            <span className={cn(META, "ml-2")}>changed</span>
          )}
        </span>
        <Pick
          label={`${NAMES[status]} colour`}
          onPick={(hue) => {
            stage([{ hue, kind: "set-status-hue", status }]);
          }}
          options={HUES}
          value={hueOf(theme, status)}
        />
      </div>
    ))}
  </Group>
);

/** The shell's own status variables: a dot here shows what the shell shows. */
const STATUS_DOT = {
  done: "bg-[oklch(var(--status-done))]",
  failed: "bg-[oklch(var(--status-failed))]",
  needsYou: "bg-[oklch(var(--status-needs-you))]",
  running: "bg-[oklch(var(--status-ring))]",
  unread: "bg-[oklch(var(--status-unread))]",
} as const;

const EXAMPLES = [
  "make the sidebar denser",
  "blue for running Sessions",
  "add a list of my failed Sessions",
] as const;

/** The requests a person can try with one press. */
const Examples = ({ onAsk }: { readonly onAsk: (request: string) => void }) => (
  <>
    {EXAMPLES.map((example, at) => (
      <span key={example}>
        {at === 0 ? null : ", "}
        <button
          className={cn("underline underline-offset-2", FOCUS)}
          onClick={() => {
            onAsk(example);
          }}
          type="button"
        >
          {example}
        </button>
      </span>
    ))}
  </>
);

/** Why the last request changed nothing. */
const Refusal = ({ text }: { readonly text: string }) => (
  <p
    className={cn(
      META,
      "rounded-[var(--shell-rail-row-radius)] border border-[oklch(var(--status-failed))] px-3 py-2 text-[oklch(var(--shell-text-primary))]",
    )}
    role="alert"
  >
    {text}
  </p>
);

/** Ask in words: the proposer answers with typed changes, which preview like any other. */
const AskGroup = ({
  busy,
  onAsk,
  refusal,
}: {
  readonly busy: boolean;
  readonly onAsk: (request: string) => void;
  readonly refusal?: string;
}) => {
  const [request, setRequest] = useState("");
  const hintId = useId();
  return (
    <section className="flex flex-col gap-y-1.5">
      <h3 className={CAPS}>Ask</h3>
      <form
        className="flex gap-x-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (request.trim() === "") return;
          onAsk(request);
          setRequest("");
        }}
      >
        <input
          aria-describedby={hintId}
          aria-label="Describe a change"
          className={cn(FIELD, "flex-1")}
          maxLength={500}
          onChange={(event) => {
            setRequest(event.target.value);
          }}
          placeholder="Describe a change"
          type="text"
          value={request}
        />
        <button className={cn(BUTTON, BUTTON_ON)} disabled={busy} type="submit">
          Preview
        </button>
      </form>
      <p className={META} id={hintId}>
        Try: <Examples onAsk={onAsk} />. You keep or discard the preview.
      </p>
      {refusal === undefined ? null : <Refusal text={refusal} />}
    </section>
  );
};

const entryLine = ({ by, changes, request }: HistoryEntry): string =>
  `${by === "assistant" ? "Asked" : "You"}: ${request ?? changes.map(describeChange).join("; ")}`;

const HistoryGroup = ({
  history,
  isDefault,
  onReset,
  onUndo,
}: {
  readonly history: readonly HistoryEntry[];
  readonly isDefault: boolean;
  readonly onReset: () => void;
  readonly onUndo: () => void;
}) => (
  <Group title="History">
    {history.length === 0 ? (
      <p className={cn(ROW, META)}>No kept change yet.</p>
    ) : (
      <ol className="divide-y divide-[oklch(var(--shell-divider))]">
        {[...history.entries()]
          .slice(-5)
          .reverse()
          .map(([at, entry]) => (
            <li className={cn(ROW, META)} key={at}>
              <span className="min-w-0 flex-1 truncate">
                {entryLine(entry)}
              </span>
            </li>
          ))}
      </ol>
    )}
    <div className={cn(ROW, "justify-end")}>
      <button
        className={BUTTON}
        disabled={history.length === 0}
        onClick={onUndo}
        type="button"
      >
        Undo last change
      </button>
      <button
        className={BUTTON}
        disabled={isDefault}
        onClick={onReset}
        type="button"
      >
        Reset to default
      </button>
    </div>
  </Group>
);

/**
 * The Customise controls: ask in words, or set the theme, the sidebar and the
 * widgets by hand. Every control stages a typed change, so the shell behind
 * shows it at once and the preview bar offers Keep or Discard; nothing here
 * saves by itself.
 */
export const CustomizePanel = () => {
  const { config, state, store } = useCustomize();
  const stage: Stage = (changes) => {
    store?.stage(changes);
  };
  return (
    <div
      className="flex flex-col gap-y-4 font-[family-name:var(--shell-font-sans)] text-[oklch(var(--shell-text-primary))]"
      data-customize-panel=""
    >
      <AskGroup
        busy={state.busy}
        onAsk={(request) => {
          store?.propose(request);
        }}
        {...(state.refusal === undefined ? {} : { refusal: state.refusal })}
      />
      <ThemeGroup config={config} stage={stage} />
      <SidebarGroup config={config} stage={stage} />
      <WidgetGroup config={config} stage={stage} />
      <HistoryGroup
        history={state.saved.history}
        isDefault={
          state.saved.history.length === 0 && state.draft === undefined
        }
        onReset={() => {
          stage([{ kind: "reset" }]);
        }}
        onUndo={() => {
          store?.undo();
        }}
      />
    </div>
  );
};
