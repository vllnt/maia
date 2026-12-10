"use client";

import { memo, useEffect, useMemo, useState } from "react";

import { Effect } from "effect";

import { type Fault, FAULT_MESSAGES, type NodeEntry } from "../../connection";
import {
  type LiveSource,
  type Loaded,
  type NodeChoice,
  shownAgain,
  useHost,
  useLiveSource,
  whenShown,
} from "../../host";
import { routeOfSegments } from "../../preview-shell";
import { PREVIEW_PATH } from "../../preview-shell/frame";
import { useReplace, useShellSegments } from "../../preview-shell/navigation";
import type { NodeSwitchView } from "../../preview-shell/node-switch";
import { PLACED_EXECUTORS, readPlacement } from "../machines";

import { landingOn } from "./programs";
import { optionOf, placementLinesOf } from "./view";

/** The host's Node list: every 30 seconds while on screen, at once when the page shows again. */
const listSourceOf = (
  list: NodeChoice["list"],
): LiveSource<readonly NodeEntry[], Fault> => ({
  every: "30 seconds",
  onDefect: "offline",
  read: Effect.andThen(whenShown, list),
  wake: shownAgain,
});

/** What the current Node says of one more Session of each executor (`session.placement.show`). */
const PLACEMENT_SOURCE: LiveSource<readonly string[], Fault> = {
  every: "30 seconds",
  onDefect: "offline",
  read: Effect.andThen(
    whenShown,
    Effect.forEach(PLACED_EXECUTORS, readPlacement, {
      concurrency: "unbounded",
    }).pipe(Effect.map(placementLinesOf)),
  ),
  wake: shownAgain,
};

type Lines = Loaded<readonly string[], Fault>;

/** Reads the placement while New Session is open, and forgets it when it closes. */
const PlacementLive = ({
  onPlacement,
}: {
  readonly onPlacement: (lines?: Lines) => void;
}) => {
  const { state } = useLiveSource(PLACEMENT_SOURCE);
  useEffect(() => {
    onPlacement(state);
  }, [onPlacement, state]);
  useEffect(
    () => () => {
      onPlacement();
    },
    [onPlacement],
  );
  return null;
};

const placementPartsOf = (lines?: Lines) => {
  if (lines?.status === "ready") return { placement: lines.value };
  if (lines?.status === "failed")
    return { placementFailure: FAULT_MESSAGES[lines.fault] };
  return {};
};

const listPartsOf = (list: Loaded<readonly NodeEntry[], Fault>) => {
  if (list.status === "ready") return { nodes: list.value.map(optionOf) };
  if (list.status === "failed")
    return { listFailure: FAULT_MESSAGES[list.fault] };
  return {};
};

type PairState = { readonly failure?: string; readonly pending: boolean };

/**
 * Where the host pairs: the pairing form's state and actions. A pairing
 * or a removal lands on the Workspace of the Node the shell opens next.
 */
const usePairing = (
  pairing: NodeChoice["pairing"],
): NodeSwitchView["pairing"] => {
  const replace = useReplace();
  const { runtime } = useHost();
  const [state, setState] = useState<PairState>({ pending: false });
  if (pairing === undefined) return undefined;
  const land = (next: PairState) =>
    Effect.sync(() => {
      setState(next);
      if (next.failure === undefined) replace(PREVIEW_PATH);
    });
  return {
    ...state,
    onPair: (input) => {
      setState({ pending: true });
      runtime.runFork(
        pairing.pair(input).pipe(
          Effect.matchEffect({
            onFailure: ({ message }) =>
              land({ failure: message, pending: false }),
            onSuccess: () => land({ pending: false }),
          }),
        ),
      );
    },
    onRemove: () => {
      runtime.runFork(Effect.andThen(pairing.unpair, land({ pending: false })));
    },
  };
};

const ChoiceLive = ({
  choice,
  onNodes,
}: {
  readonly choice: NodeChoice;
  readonly onNodes: (view?: NodeSwitchView) => void;
}) => {
  const replace = useReplace();
  const { runtime } = useHost();
  const route = routeOfSegments(useShellSegments());
  const listSource = useMemo(() => listSourceOf(choice.list), [choice.list]);
  const { state: list } = useLiveSource(listSource);
  const [placement, setPlacement] = useState<Lines>();
  const pairing = usePairing(choice.pairing);
  const listed = list.status === "ready" ? list.value : undefined;
  const view: NodeSwitchView = {
    ...(pairing === undefined ? {} : { pairing }),
    current: { ...optionOf(choice.current), live: choice.current.live },
    ...listPartsOf(list),
    onSelect: (key, landing) => {
      runtime.runFork(
        Effect.andThen(landingOn(choice, { key, landing }, listed), (found) =>
          Effect.sync(() => {
            if (found === undefined) return;
            choice.select(found.entry);
            replace(found.path);
          }),
        ),
      );
    },
    ...placementPartsOf(placement),
  };
  // Each render builds a new view; the parent's `memo` keeps its renders from rendering this again.
  useEffect(() => {
    onNodes(view);
  });
  return route?.kind === "new" ? (
    <PlacementLive onPlacement={setPlacement} />
  ) : null;
};

/**
 * Lends the frame the host's Node switch (`NodeSwitchView`) through
 * `onNodes`: the Node list, the current Node's placement while New Session
 * is open, and the pick of another Node, which opens that Node's first
 * Workspace. Nothing where the host reaches one Node.
 */
export const LiveNodes = memo(function LiveNodes({
  onNodes,
}: {
  readonly onNodes: (view?: NodeSwitchView) => void;
}) {
  const { nodes } = useHost();
  useEffect(() => {
    if (nodes === undefined) onNodes();
  }, [nodes, onNodes]);
  return nodes === undefined ? null : (
    <ChoiceLive choice={nodes} onNodes={onNodes} />
  );
});
