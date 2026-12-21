"use client";

import { memo, useEffect, useMemo } from "react";

import { Effect } from "effect";

import {
  type Fault,
  LOCAL_SHELL_NODE,
  type NodeEntry,
} from "../../../connection";
import {
  type LiveSource,
  type NodeChoice,
  useHost,
  useLiveSource,
  useSignInState,
  whenShown,
} from "../../../host";

import { type FleetUpdate, hostHealthSource, hostOfEntry } from "./health";

const LOCAL = [LOCAL_SHELL_NODE];
const localRoster = {
  onDefect: "offline" as const,
  read: Effect.succeed(LOCAL),
};
type Update = (update: FleetUpdate) => void;

const FollowHost = ({
  choice,
  entry,
  onUpdate,
}: {
  readonly choice?: NodeChoice;
  readonly entry: NodeEntry;
  readonly onUpdate: Update;
}) => {
  const source = useMemo(
    () => hostHealthSource(choice, entry),
    [choice, entry],
  );
  const { state } = useLiveSource(source);
  useEffect(() => {
    if (state.status === "ready") onUpdate(state.value);
  }, [onUpdate, state]);
  return null;
};

const FollowFleet = ({
  choice,
  onUpdate,
}: {
  readonly choice?: NodeChoice;
  readonly onUpdate: Update;
}) => {
  const source = useMemo<LiveSource<readonly NodeEntry[], Fault>>(
    () =>
      choice === undefined
        ? localRoster
        : {
            every: "30 seconds",
            onDefect: "offline" as const,
            read: Effect.andThen(whenShown, choice.list),
          },
    [choice],
  );
  const { state } = useLiveSource<readonly NodeEntry[]>(source);
  const entries = state.status === "ready" ? state.value : LOCAL;
  useEffect(() => {
    if (state.status !== "loading")
      onUpdate({ hosts: entries.map(hostOfEntry), kind: "roster" });
  }, [entries, onUpdate, state]);
  return entries.map((entry) => (
    <FollowHost
      {...(choice === undefined ? {} : { choice })}
      entry={entry}
      key={entry.key}
      onUpdate={onUpdate}
    />
  ));
};

export const LiveFleetHealth = memo(function LiveFleetHealth({
  onUpdate,
}: {
  readonly onUpdate: Update;
}) {
  const { nodes } = useHost();
  const signIn = useSignInState();
  useEffect(() => {
    if (signIn !== "signed-in") onUpdate({ kind: "reset" });
  }, [onUpdate, signIn]);
  return signIn === "signed-in" ? (
    <FollowFleet
      {...(nodes === undefined ? {} : { choice: nodes })}
      onUpdate={onUpdate}
    />
  ) : null;
});
