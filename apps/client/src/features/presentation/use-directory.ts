import {
  type Dispatch,
  type SetStateAction,
  useEffect,
  useMemo,
  useState,
} from "react";

import {
  type DirectorySelection,
  type DirectoryState,
  makeDirectoryView,
} from "@maiaos/client-core/presentation";
import { Effect, Fiber } from "effect";

import { createPlatformPresentationLayer } from "../../platform/presentation";

import { fault, type Mount, type Snapshot } from "./lifecycle";
const publish = (mount: Mount, state: DirectoryState) => {
  if (mount.active)
    mount.emit((prior) =>
      prior?.mount === mount && prior.state.generation > state.generation
        ? prior
        : { mount, state },
    );
};
const open = (mount: Mount) =>
  Effect.gen(function* () {
    mount.view = yield* makeDirectoryView((state) => {
      publish(mount, state);
    });
    yield* mount.view.load();
    yield* Effect.never;
  }).pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        publish(mount, {
          generation: 0,
          reason: error.reason,
          status: "error",
        });
      }),
    ),
    Effect.provide(createPlatformPresentationLayer()),
    Effect.scoped,
  );
const mountDirectory = (
  binding: object,
  setCurrent: Dispatch<SetStateAction<Mount | undefined>>,
  emit: Mount["emit"],
) => {
  const mount: Mount = { active: true, binding, emit };
  setCurrent(mount);
  const fiber = Effect.runFork(open(mount));
  return () => {
    mount.active = false;
    Effect.runFork(Fiber.interrupt(fiber));
  };
};
const controls = (owned?: Snapshot) => ({
  fault: () => {
    fault(owned);
  },
  load: (cursor?: string) => {
    const mount = owned?.mount;
    if (mount?.active && mount.view) mount.view.run(mount.view.load(cursor));
  },
  select: (expected: DirectorySelection, selected: (id: string) => void) => {
    const mount = owned?.mount;
    if (mount?.active && mount.view)
      mount.view.run(mount.view.select(expected, selected));
  },
  state: owned?.state,
});
export const useDirectory = () => {
  const [epoch, setEpoch] = useState(0);
  const binding = useMemo(() => ({ epoch }), [epoch]);
  const [current, setCurrent] = useState<Mount>();
  const [snapshot, setSnapshot] = useState<Snapshot>();
  useEffect(() => mountDirectory(binding, setCurrent, setSnapshot), [binding]);
  const owned =
    snapshot?.mount.binding === binding && snapshot.mount === current
      ? snapshot
      : undefined;
  return {
    ...controls(owned),
    epoch,
    recover: () => {
      setEpoch((value) => value + 1);
    },
  };
};
