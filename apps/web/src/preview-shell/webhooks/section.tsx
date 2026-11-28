"use client";

import { useId, useState } from "react";

import { cn, Input } from "@vllnt/ui";

import {
  type ChangeFlow,
  CliOnly,
  FlowDialog,
  FlowOutcome,
} from "../node-flow";
import {
  ActionButton,
  Block,
  INPUT,
  Item,
  ItemList,
  META_TEXT,
  MUTED,
  PRIMARY,
  ROW_TEXT,
  SECONDARY,
} from "../settings";

import {
  cliLineOf,
  draftProblemOf,
  EMPTY_DRAFT,
  HOOK_KINDS,
  toggledEvent,
  type WebhookAsk,
  type WebhookDraft,
  type WebhookRow,
  type WebhooksRead,
} from "./model";

const NOTE = cn("px-4 py-2.5", META_TEXT, MUTED);

/** One webhook: where it posts, on which events, its last failure, and Remove when the page can ask. */
const Row = ({
  disabled,
  onRemove,
  row: { events, lastErrorClass, url },
}: {
  readonly disabled: boolean;
  readonly onRemove?: () => void;
  readonly row: WebhookRow;
}) => (
  <Item className="flex flex-wrap items-center gap-x-3 gap-y-2">
    <div className="min-w-[12rem] flex-1">
      <p className={cn("[overflow-wrap:anywhere]", ROW_TEXT, PRIMARY)}>{url}</p>
      <p className={cn("mt-0.5", META_TEXT, SECONDARY)}>
        {events.join(" · ")}
        {lastErrorClass === undefined
          ? null
          : ` · last failure: ${lastErrorClass}`}
      </p>
    </div>
    {onRemove === undefined ? null : (
      <ActionButton
        disabled={disabled}
        label={`Remove the webhook to ${url}`}
        onClick={onRemove}
      >
        Remove
      </ActionButton>
    )}
  </Item>
);

/** The webhooks the Node lists, each with Remove when `onRemove` is there and the page read its revision. */
const WebhookList = ({
  disabled,
  onRemove,
  rows,
}: {
  readonly disabled: boolean;
  readonly onRemove?: (row: WebhookRow & { readonly revision: string }) => void;
  readonly rows: readonly WebhookRow[];
}) => (
  <ItemList>
    {rows.length === 0 ? (
      <Item>
        <p className={cn(ROW_TEXT, MUTED)}>No webhooks on this Node.</p>
      </Item>
    ) : null}
    {rows.map((row) => {
      const { id, revision } = row;
      return (
        <Row
          disabled={disabled}
          key={id}
          {...(onRemove === undefined || revision === undefined
            ? {}
            : {
                onRemove: () => {
                  onRemove({ ...row, revision });
                },
              })}
          row={row}
        />
      );
    })}
  </ItemList>
);

/** A checkbox per event, in the Node's order. */
const EventPicker = ({
  draft,
  onDraft,
}: {
  readonly draft: WebhookDraft;
  readonly onDraft: (draft: WebhookDraft) => void;
}) => (
  <fieldset>
    <legend className={cn(META_TEXT, SECONDARY)}>Events</legend>
    <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
      {HOOK_KINDS.map((kind) => (
        <label
          className={cn(
            "inline-flex items-center gap-x-1.5",
            META_TEXT,
            PRIMARY,
          )}
          key={kind}
        >
          <input
            checked={draft.events.includes(kind)}
            onChange={() => {
              onDraft(toggledEvent(draft, kind));
            }}
            type="checkbox"
          />
          {kind}
        </label>
      ))}
    </div>
  </fieldset>
);

/** One labelled text field of the form. */
const TextField = ({
  label,
  onChange,
  placeholder,
  value,
}: {
  readonly label: string;
  readonly onChange: (value: string) => void;
  readonly placeholder: string;
  readonly value: string;
}) => {
  const id = useId();
  return (
    <div className="flex flex-col gap-y-1">
      <label className={cn(META_TEXT, SECONDARY)} htmlFor={id}>
        {label}
      </label>
      <Input
        className={INPUT}
        id={id}
        onChange={(event) => {
          onChange(event.target.value);
        }}
        placeholder={placeholder}
        spellCheck={false}
        value={value}
      />
    </div>
  );
};

/** The fields of a new webhook: its address, the secret's variable, private addresses and the events. */
const DraftFields = ({
  draft,
  onDraft,
}: {
  readonly draft: WebhookDraft;
  readonly onDraft: (draft: WebhookDraft) => void;
}) => (
  <>
    <TextField
      label="Address"
      onChange={(url) => {
        onDraft({ ...draft, url });
      }}
      placeholder="https://example.com/maia"
      value={draft.url}
    />
    <TextField
      label="Signing secret's environment variable on the Node"
      onChange={(secretEnvironment) => {
        onDraft({ ...draft, secretEnv: secretEnvironment });
      }}
      placeholder="WEBHOOK_SECRET"
      value={draft.secretEnv}
    />
    <label
      className={cn("inline-flex items-center gap-x-1.5", META_TEXT, PRIMARY)}
    >
      <input
        checked={draft.allowPrivate}
        onChange={() => {
          onDraft({ ...draft, allowPrivate: !draft.allowPrivate });
        }}
        type="checkbox"
      />
      <span>Allow a private network address</span>
    </label>
    <EventPicker draft={draft} onDraft={onDraft} />
  </>
);

/** A new webhook: the person fills it in and the Node previews it before anything changes. */
const AddForm = ({
  busy,
  onAsk,
}: {
  readonly busy: boolean;
  readonly onAsk: (ask: WebhookAsk) => void;
}) => {
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const problem = draftProblemOf(draft);
  return (
    <form
      className="space-y-3 px-4 py-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (problem !== undefined || busy) return;
        onAsk({
          draft,
          kind: "add",
          onDone: () => {
            setDraft(EMPTY_DRAFT);
          },
        });
      }}
    >
      <DraftFields draft={draft} onDraft={setDraft} />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <ActionButton disabled={problem !== undefined || busy} primary submit>
          Add webhook
        </ActionButton>
        {problem === undefined ? null : (
          <span className={cn(META_TEXT, MUTED)}>{problem}</span>
        )}
      </div>
    </form>
  );
};

/** What the last change left to say, and the CLI line that makes it when the Node refused the browser. */
const Outcome = ({
  asked,
  change,
}: {
  readonly asked?: WebhookAsk;
  readonly change: ChangeFlow<WebhookAsk>;
}) => (
  <>
    <FlowOutcome className="px-4 pb-2.5" state={change.state} />
    {change.state.step === "failed" ? (
      <CliOnly
        className={NOTE}
        command={cliLineOf(asked)}
        missing="The browser could not make this change."
      />
    ) : null}
    <FlowDialog controls={change} label="Change the webhooks" />
  </>
);

/** The section over a change flow: Remove on each row, the add form, and the Node's answer. */
const Changeable = ({
  change,
  rows,
}: {
  readonly change: ChangeFlow<WebhookAsk>;
  readonly rows: readonly WebhookRow[];
}) => {
  const [asked, setAsked] = useState<WebhookAsk>();
  const busy =
    change.state.step === "previewing" || change.state.step === "confirming";
  const ask = (next: WebhookAsk) => {
    setAsked(next);
    change.ask(next);
  };
  return (
    <>
      <Block count={rows.length} title="Webhooks">
        <WebhookList
          disabled={busy}
          onRemove={({ id, revision }) => {
            ask({ kind: "remove", revision, webhookId: id });
          }}
          rows={rows}
        />
        <Outcome {...(asked === undefined ? {} : { asked })} change={change} />
      </Block>
      <Block title="Add a webhook">
        <AddForm busy={busy} onAsk={ask} />
      </Block>
    </>
  );
};

/**
 * Settings › Webhooks: the webhooks the Node lists, Remove on each and a form
 * that adds one (`webhooks.change.preview`, the person's confirmation, then
 * `webhooks.change.confirm` and its receipt). Without a change flow, before
 * the page connects, it lists them and names the CLI line instead.
 */
export const WebhooksSection = ({
  change,
  read,
}: {
  readonly change?: ChangeFlow<WebhookAsk>;
  readonly read: WebhooksRead;
}) => {
  if (read.status === "loading")
    return (
      <Block title="Webhooks">
        <p className={NOTE}>Reading the webhooks…</p>
      </Block>
    );
  if (read.status === "failed")
    return (
      <Block title="Webhooks">
        <CliOnly
          className={NOTE}
          command="maia webhooks list"
          missing={read.text}
        />
      </Block>
    );
  if (change !== undefined)
    return <Changeable change={change} rows={read.rows} />;
  return (
    <Block count={read.rows.length} title="Webhooks">
      <WebhookList disabled rows={read.rows} />
      <CliOnly
        className={NOTE}
        command={cliLineOf()}
        missing="This page adds and removes webhooks once it connects to the Node."
      />
    </Block>
  );
};
