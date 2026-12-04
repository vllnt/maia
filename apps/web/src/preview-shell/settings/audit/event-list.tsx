import { cn } from "@vllnt/ui";

import { PrincipalAvatar } from "../../people";
import type { Member } from "../access";

import type { AuditEvent } from "./model";
import { nameOfId, resultView, timeText } from "./view";

import { StatusChip } from "..";
import {
  FOCUS,
  Item,
  ItemList,
  MEDIUM,
  META_TEXT,
  MUTED,
  PRIMARY,
  ROW_TEXT,
  SECONDARY,
} from "..";
const Actor = ({
  id,
  members,
}: {
  readonly id: string;
  readonly members: readonly Member[];
}) => {
  const principal = members.find(
    (member) => member.principal.id === id,
  )?.principal;
  return (
    <span className="inline-flex items-center gap-x-2">
      {principal === undefined ? null : (
        <PrincipalAvatar principal={principal} />
      )}
      <span className={cn(ROW_TEXT, PRIMARY)}>{nameOfId(members, id)}</span>
      {principal?.kind === "agent" ? (
        <span className={cn(META_TEXT, MUTED)}>Agent</span>
      ) : null}
    </span>
  );
};

const Row = ({
  event,
  members,
  now,
  onOpen,
}: {
  readonly event: AuditEvent;
  readonly members: readonly Member[];
  readonly now: number;
  readonly onOpen: (event: AuditEvent) => void;
}) => {
  const { action, actorId, at, onBehalfOfId, sentence, target } = event;
  const result = resultView(event.result);
  return (
    <Item>
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <button
          aria-haspopup="dialog"
          aria-label={`${sentence}: ${target}. Open the receipt`}
          className={cn(
            "min-w-0 break-words text-left underline-offset-2 hover:underline",
            ROW_TEXT,
            MEDIUM,
            PRIMARY,
            FOCUS,
          )}
          onClick={() => {
            onOpen(event);
          }}
          type="button"
        >
          {sentence}
        </button>
        <StatusChip tone={result.tone}>{result.label}</StatusChip>
      </div>
      <p className={cn("break-words", META_TEXT, SECONDARY)}>{target}</p>
      <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
        <Actor id={actorId} members={members} />
        {onBehalfOfId === undefined ? null : (
          <span className={cn(META_TEXT, SECONDARY)}>
            on behalf of {nameOfId(members, onBehalfOfId)}
          </span>
        )}
      </p>
      <p className={cn("mt-1 flex flex-wrap gap-x-3", META_TEXT, MUTED)}>
        <time dateTime={at}>{timeText(at, now)}</time>
        <code className="font-mono">{action}</code>
      </p>
    </Item>
  );
};

/** The events as a list, newest first: what happened and to what, who did it and for whom, when, and how it ended. A row's action opens its receipt. */
export const EventList = ({
  events,
  members,
  now,
  onOpen,
}: {
  readonly events: readonly AuditEvent[];
  readonly members: readonly Member[];
  readonly now: number;
  readonly onOpen: (event: AuditEvent) => void;
}) => (
  <ItemList>
    {events.map((event) => (
      <Row
        event={event}
        key={event.id}
        members={members}
        now={now}
        onOpen={onOpen}
      />
    ))}
  </ItemList>
);
