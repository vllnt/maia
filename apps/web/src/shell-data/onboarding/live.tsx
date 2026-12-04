"use client";

import { useMemo, useRef, useState } from "react";

import type { ConnectionSystemPreviewResult } from "@maiaos/sdk";
import { Effect, Stream } from "effect";

import { runInBrowser, useStoredText } from "../../browser-store";
import type { Fault } from "../../connection";
import {
  HostProvider,
  type Loaded,
  makeConfirmLatch,
  useCommand,
  useLiveSource,
} from "../../host";
import {
  decodeSkipped,
  DoneStep,
  ExecutorsStep,
  ImportStep,
  MachinesStep,
  type MachineWait,
  nextStep,
  OnboardingView,
  progressOf,
  type ProjectRow,
  ProjectsStep,
  type ReceiptLine,
  resumeStep,
  SKIPPED_KEY,
  StepFooter,
  type StepId,
  writeDismissed,
  writeSkipped,
} from "../../preview-shell/onboarding";
import { ROUTE_BASE } from "../../preview-shell/topbar";
import { registerRepository } from "../new-project";

import {
  confirmAccounts,
  confirmImport,
  type PreparedImport,
  prepareImport,
  previewAccounts,
} from "./commands";
import { confirmOnce, previewAgain } from "./confirm-once";
import {
  makeHeldReading,
  type OnboardingReading,
  onboardingSource,
} from "./reads";
import {
  executorsOf,
  importOf,
  machinesOf,
  onboardingFactsOf,
  projectsOf,
  type Reading,
  readyMachines,
  withPending,
} from "./screens";
import { accountPlanOf } from "./view";

/** Where "Open Maia" and "Skip setup" lead: the shell's own home. */
const HOME = ROUTE_BASE;

const readingOf = (state: Loaded<OnboardingReading, Fault>): Reading =>
  state.status === "ready"
    ? { status: "ready", value: state.value }
    : { status: "loading" };

/** The Executors step's commands: the Node's account setup preview, then its confirmation. */
const useAccounts = (refresh: () => void) => {
  const preview = useCommand<ConnectionSystemPreviewResult>();
  const confirm = useCommand<readonly ReceiptLine[]>();
  const latch = useRef(makeConfirmLatch());
  return {
    confirm: confirm.state,
    onCancel: () => {
      preview.reset();
      confirm.reset();
    },
    onConfirm: () => {
      confirmOnce(
        { confirm, latch: latch.current, preview },
        confirmAccounts,
        refresh,
      );
    },
    onPreview: () => {
      previewAgain({ confirm, latch: latch.current, preview }, previewAccounts);
    },
    plan:
      preview.state.status === "done"
        ? { status: "done" as const, value: accountPlanOf(preview.state.value) }
        : preview.state,
  };
};

/** The Import step's choices and commands: groups, attestation, the Node's previews, the confirmation. */
const useImport = (reading: Reading, refresh: () => void) => {
  const [chosen, setChosen] = useState<ReadonlySet<string> | undefined>();
  const [attest, setAttest] = useState(false);
  const prepare = useCommand<PreparedImport>();
  const confirm = useCommand<readonly ReceiptLine[]>();
  const latch = useRef(makeConfirmLatch());
  const view = importOf(reading, attest);
  const all = useMemo(
    () =>
      new Set(
        view.status === "ready"
          ? view.value.groups
              .filter(({ importable }) => importable > 0)
              .map(({ key }) => key)
          : [],
      ),
    [view],
  );
  const selected = chosen ?? all;
  const discovery =
    reading.status === "ready" && reading.value.discovery.ok
      ? reading.value.discovery.value
      : undefined;
  return {
    attest,
    confirm: confirm.state,
    onAttest: setAttest,
    onCancel: () => {
      prepare.reset();
      confirm.reset();
    },
    onConfirm: () => {
      confirmOnce(
        { confirm, latch: latch.current, preview: prepare },
        ({ pending }) => confirmImport(pending),
        refresh,
      );
    },
    onPrepare: () => {
      if (discovery === undefined) return;
      previewAgain(
        { confirm, latch: latch.current, preview: prepare },
        prepareImport({ attest, discovery, keys: selected }),
        refresh,
      );
    },
    onToggle: (key: string) => {
      const next = new Set(selected);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      setChosen(next);
    },
    prepare:
      prepare.state.status === "done"
        ? { status: "done" as const, value: prepare.state.value.view }
        : prepare.state,
    selected,
    view,
  };
};

/**
 * Registers a repository optimistically: the Project shows at once as
 * pending, takes the Node's id when the Node answers, and leaves the list
 * again if the Node refuses (the refusal's words show below the form).
 */
const useRegister = (reading: Reading, refresh: () => void) => {
  const register = useCommand<ReceiptLine>();
  const [sent, setSent] = useState<readonly ProjectRow[]>([]);
  const drop = (path: string) => {
    setSent((rows) => rows.filter((row) => row.path !== path));
  };
  return {
    onRegister: (input: { readonly name: string; readonly path: string }) => {
      setSent((rows) => [
        ...rows.filter(({ path }) => path !== input.path),
        {
          id: `pending:${input.path}`,
          name: input.name,
          path: input.path,
          pending: true,
        },
      ]);
      register.run(
        registerRepository(input).pipe(
          Effect.tapError(() =>
            Effect.sync(() => {
              drop(input.path);
            }),
          ),
          Effect.tap(({ project }) =>
            Effect.sync(() => {
              setSent((rows) =>
                rows.map((row) =>
                  row.path === input.path
                    ? { id: project.id, name: project.name, path: input.path }
                    : row,
                ),
              );
            }),
          ),
          Effect.map((result): ReceiptLine => ({
            id: result.receipt.receiptId,
            text: `Project ${result.project.name} registered`,
          })),
        ),
        refresh,
      );
    },
    register: register.state,
    view: withPending(projectsOf(reading), sent),
  };
};

type Baseline = ReadonlySet<string> | undefined;

/**
 * Waits for a ready machine the page did not see when the person started
 * waiting: `baseline` holds the machines ready then, and the page reads
 * faster while it holds a set.
 */
const useMachineWait = (
  reading: Reading,
  baseline: Baseline,
  setBaseline: (next: Baseline) => void,
) => {
  const [host, setHost] = useState("");
  const ready = readyMachines(reading);
  const arrived =
    baseline === undefined
      ? undefined
      : [...ready].find((name) => !baseline.has(name));
  const wait: MachineWait =
    baseline === undefined
      ? { status: "idle" }
      : arrived === undefined
        ? { status: "waiting" }
        : { name: arrived, status: "arrived" };
  return {
    host,
    onHost: setHost,
    onStopWaiting: () => {
      setBaseline(undefined);
    },
    onWait: () => {
      setBaseline(ready);
    },
    wait,
  };
};

/** The steps this browser skipped: the stored ones, then what this page skips on top. */
const useSkipped = () => {
  const stored = useStoredText(SKIPPED_KEY);
  const [chosen, setChosen] = useState<ReadonlySet<StepId> | undefined>();
  const skipped = chosen ?? decodeSkipped(stored);
  return {
    skip: (id: StepId) => {
      const next = new Set(skipped).add(id);
      setChosen(next);
      runInBrowser(writeSkipped(next));
    },
    skipped,
  };
};

/** The onboarding's reads, each part a busy Node turned away kept from the reading the page showed. */
const useOnboardingReads = (fast: boolean, wake: Stream.Stream<unknown>) => {
  const held = useMemo(() => makeHeldReading(), []);
  const source = useMemo(
    () => onboardingSource({ fast, held, wake }),
    [fast, held, wake],
  );
  return useLiveSource(source);
};

const Onboarding = () => {
  const wake = useMemo(() => Stream.fromEventListener(window, "focus"), []);
  const [baseline, setBaseline] = useState<Baseline>();
  const fast = baseline !== undefined;
  const { refresh, state } = useOnboardingReads(fast, wake);
  const reading = readingOf(state);
  const { skip: skipStep, skipped } = useSkipped();
  const [current, setCurrent] = useState<StepId | undefined>();
  const facts = onboardingFactsOf(reading);
  const progress = progressOf(facts, skipped);
  const step =
    current ??
    (reading.status === "ready" ? resumeStep(progress) : "executors");
  const accounts = useAccounts(refresh);
  const imports = useImport(reading, refresh);
  const projects = useRegister(reading, refresh);
  const machines = useMachineWait(reading, baseline, setBaseline);
  const go = (id: StepId) => {
    setCurrent(id);
  };
  const skip = (id: StepId) => {
    skipStep(id);
    go(nextStep(id));
  };
  const footer = (id: StepId) => ({
    onContinue: () => {
      go(nextStep(id));
    },
    onSkip:
      progress[id] === "complete"
        ? undefined
        : () => {
            skip(id);
          },
  });
  return (
    <OnboardingView
      current={step}
      homeHref={HOME}
      onDismiss={() => {
        runInBrowser(writeDismissed(true));
      }}
      onStep={go}
      progress={progress}
    >
      {step === "executors" ? (
        <ExecutorsStep {...accounts} view={executorsOf(reading)} />
      ) : null}
      {step === "import" ? <ImportStep {...imports} /> : null}
      {step === "projects" ? (
        <ProjectsStep {...projects} onFound={refresh} />
      ) : null}
      {step === "machines" ? (
        <MachinesStep {...machines} view={machinesOf(reading)} />
      ) : null}
      {step === "done" ? (
        <DoneStep
          facts={facts}
          homeHref={HOME}
          onStep={go}
          progress={progress}
        />
      ) : (
        <StepFooter {...footer(step)} />
      )}
    </OnboardingView>
  );
};

/** The onboarding over the page's connection to its Node; the server render shows the frame's fallback. */
export const OnboardingLive = () => (
  <HostProvider fallback={null}>
    <Onboarding />
  </HostProvider>
);
