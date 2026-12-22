"use client";

import type { ProjectPageActor } from "@maiaos/protocol";

import { useFrameData } from "../../frame";
import { listedSessionOf, SessionHoverCard } from "../../session-card";

import { authorOf } from "./model";

/**
 * Who made a change, by name, with the Session's id on hover; a Session the
 * page lists also opens its card, as in every Session list.
 */
export const Author = ({ actor }: { readonly actor: ProjectPageActor }) => {
  const data = useFrameData();
  const { sessionId } = actor;
  const session =
    sessionId === undefined || data === undefined
      ? undefined
      : listedSessionOf(data, sessionId);
  const name = authorOf(actor, session?.title);
  return (
    <span className="inline-block" data-author={sessionId} title={sessionId}>
      {session === undefined ? (
        name
      ) : (
        <SessionHoverCard session={session}>{name}</SessionHoverCard>
      )}
    </span>
  );
};
