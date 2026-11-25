"use client";

import { Alert, AlertDescription, Skeleton } from "@vllnt/ui";

import {
  recordsOf,
  releaseDisplay,
  type UpdateFailure,
  type UpdaterReading,
  type UpdatesView,
  useUpdatesScope,
} from "../updater";

import { PauseActions } from "./actions";
import { Available } from "./available";
import { NodeGroup } from "./node-group";
import { Policy } from "./policy";
import { Restarting } from "./restarting";
import { Version } from "./version";

/** What a failed read says, in the Node's own words when it gave any. */
export const failureText = (failure: UpdateFailure): string =>
  failure.kind === "unreachable"
    ? "The Node did not answer. Check that it is running, then reload this page."
    : failure.text;

/** The title of a failed read: a refusal of this session names the session. */
export const failureTitle = (failure: UpdateFailure): string =>
  failure.kind === "denied"
    ? "Updates are not available to this session"
    : "Updates are not available";

const Failed = ({ failure }: { readonly failure: UpdateFailure }) => (
  <Alert data-testid="updates-unavailable" role="alert" variant="destructive">
    <AlertDescription className="font-semibold">
      {failureTitle(failure)}
    </AlertDescription>
    <AlertDescription className="whitespace-pre-wrap break-words">
      {failureText(failure)}
    </AlertDescription>
  </Alert>
);

const Loading = () => (
  <div
    aria-busy="true"
    aria-label="Loading updates"
    className="space-y-3"
    role="status"
  >
    <Skeleton className="h-10 w-full" />
    <Skeleton className="h-10 w-full" />
  </div>
);

/**
 * What the updater says when it lists no Node: the check's lines and the
 * policy, which belong to the machine's updater, then the pause, which applies;
 * a rollback has no target.
 */
const NoRecord = ({
  onChanged,
  reading,
}: {
  readonly onChanged: () => void;
  readonly reading: UpdaterReading;
}) => {
  const { paused, reason } = reading.show;
  const release = releaseDisplay({
    check: reading.check,
    pause: { paused, ...(reason === undefined ? {} : { reason }) },
    policy: reading.policy,
  });
  return (
    <div className="space-y-3">
      <p className="text-muted-foreground">
        The updater lists no Node on this machine.
      </p>
      <Version facts={release.version} />
      <Available display={release.available} />
      <Policy display={release.policy} onChanged={onChanged} />
      <PauseActions onChanged={onChanged} paused={paused} />
    </div>
  );
};

/**
 * What the Updates page shows for a view of the updater: a loading mark, the
 * "Node restarting" notice, the failure in the Node's words, or one group
 * per Node the updater lists.
 */
export const UpdatesBody = ({
  onChanged,
  view,
}: {
  readonly onChanged: () => void;
  readonly view: UpdatesView;
}) => {
  switch (view.status) {
    case "loading":
      return <Loading />;
    case "restarting":
      return <Restarting />;
    case "failed":
      return <Failed failure={view.failure} />;
    case "ready": {
      const nodes = recordsOf(view.show);
      return nodes.length === 0 ? (
        <NoRecord onChanged={onChanged} reading={view} />
      ) : (
        <div className="space-y-8">
          {nodes.map((node) => (
            <NodeGroup
              key={node.name}
              node={node}
              onChanged={onChanged}
              release={releaseDisplay({
                check: view.check,
                pause: {
                  paused: node.paused,
                  ...(node.pauseReason === undefined
                    ? {}
                    : { reason: node.pauseReason }),
                },
                policy: view.policy,
                record: node,
              })}
            />
          ))}
        </div>
      );
    }
  }
};

/** The body bound to the followed updater state. */
export const FollowedBody = () => {
  const { refresh, view } = useUpdatesScope();
  return <UpdatesBody onChanged={refresh} view={view} />;
};
