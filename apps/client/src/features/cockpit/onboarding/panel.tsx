import { type ReactNode, useEffect, useState } from "react";

import {
  type CockpitState,
  firstSessionReady,
  MAX_ADOPTION_BATCH,
  MAX_REGISTRATION_BATCH,
} from "@maiaos/client-core/cockpit";
import type { NodeView } from "@maiaos/client-core/node-registry";
import { View } from "@tamagui/core";
import { Effect } from "effect";

import { Button, ScrollSurface } from "../../../ui/atoms";
import { space } from "../../../ui/theme";

import { AccountsSection, NodeSection, Note, Section } from "./accounts";
import {
  type ImportActions,
  ImportSection,
  type ImportSelection,
} from "./discovery";
import { toggled } from "./labels";
import type { OnboardingControls } from "./use-onboarding";

const emptySelection: ImportSelection = {
  repositories: new Set(),
  sessions: new Map(),
};

/** Adds or removes a session choice; a full batch takes no more. */
const toggledSession = (
  sessions: ReadonlyMap<string, boolean>,
  key: string,
  attest: boolean,
): ReadonlyMap<string, boolean> => {
  const next = new Map(sessions);
  if (!next.delete(key) && next.size < MAX_ADOPTION_BATCH)
    next.set(key, attest);
  return next;
};

/** The person's picks and the steps they start; the service decides. */
function useImport(run: OnboardingControls["run"]) {
  const [selection, setSelection] = useState(emptySelection);
  const clearIfRan = (ran: boolean) => {
    if (ran) setSelection(emptySelection);
  };
  const actions: ImportActions = {
    confirmAdoptions: () => {
      run((onboarding) => onboarding.confirmAdoptions);
    },
    previewAdoptions: () => {
      const choices = [...selection.sessions].map(([key, attestEnded]) => ({
        attestEnded,
        key,
      }));
      run((onboarding) => onboarding.previewAdoptions(choices), clearIfRan);
    },
    register: () => {
      const keys = [...selection.repositories];
      run((onboarding) => onboarding.register(keys), clearIfRan);
    },
    scan: (includeContent) => {
      run((onboarding) => onboarding.scan(includeContent));
    },
    toggleRepository: (key) => {
      setSelection((prior) => ({
        ...prior,
        repositories: toggled(prior.repositories, key, MAX_REGISTRATION_BATCH),
      }));
    },
    toggleSession: (key, attest) => {
      setSelection((prior) => ({
        ...prior,
        sessions: toggledSession(prior.sessions, key, attest),
      }));
    },
  };
  return { actions, selection };
}

/** One scrolling column of sections, clear of the dock below. */
const COLUMN = {
  gap: space.space6,
  maxWidth: 640,
  paddingBottom: space.space12,
};

function FirstSession({
  cockpit,
  onNewSession,
}: {
  readonly cockpit: CockpitState;
  readonly onNewSession: () => void;
}) {
  const ready = firstSessionReady(cockpit.index);
  return (
    <Section title="First Session">
      {ready ? undefined : <Note>Add a Project first.</Note>}
      <View alignItems="flex-start">
        <Button disabled={!ready} onPress={onNewSession} variant="primary">
          New Session
        </Button>
      </View>
    </Section>
  );
}

/**
 * First-run onboarding: this computer and the first Session, then accounts
 * and imports. It renders the client-core onboarding service and starts its
 * steps; it decides nothing. `layout` places the two parts in a page
 * template: the steps scroll, the summary and its action stay in view.
 */
export function OnboardingPanel({
  cockpit,
  controls,
  layout,
  node,
  onNewSession,
}: {
  readonly cockpit: CockpitState;
  readonly controls: OnboardingControls;
  readonly layout: (steps: ReactNode, summary: ReactNode) => ReactNode;
  readonly node?: NodeView;
  readonly onNewSession: () => void;
}) {
  const { run, state } = controls;
  const picks = useImport(run);
  useEffect(() => {
    if (state?.accounts.status === "idle")
      run((onboarding) =>
        Effect.andThen(onboarding.refreshAccounts, onboarding.scan(false)),
      );
  }, [run, state?.accounts.status]);
  if (state === undefined) return null;
  return layout(
    <ScrollSurface contentContainerStyle={COLUMN} flex={1}>
      <AccountsSection
        onRefresh={() => {
          run((onboarding) => Effect.as(onboarding.refreshAccounts, true));
        }}
        state={state}
      />
      <ImportSection
        actions={picks.actions}
        selection={picks.selection}
        state={state}
      />
    </ScrollSurface>,
    <View gap="$space6">
      <NodeSection
        cockpit={cockpit}
        {...(node === undefined ? {} : { node })}
      />
      <FirstSession cockpit={cockpit} onNewSession={onNewSession} />
    </View>,
  );
}
