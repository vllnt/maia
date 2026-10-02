import {
  type Adoption,
  type DiscoveredRow,
  type DiscoveryView,
  isConfirmableAdoption,
  MAX_ADOPTION_BATCH,
  MAX_REGISTRATION_BATCH,
  type OnboardingState,
  type ProposedProject,
  type Registration,
} from "@maiaos/client-core/cockpit";
import { Text, View } from "@tamagui/core";

import { Badge, Button } from "../../../ui/atoms";

import { Note, Section } from "./accounts";
import { CommandLine } from "./command-line";
import {
  adoptabilityText,
  adoptionStageText,
  executorLabel,
  livenessTone,
  projectCounts,
  registrationText,
  shortId,
} from "./labels";

/** Presentation selection: repositories to register, sessions to adopt. */
export type ImportSelection = {
  readonly repositories: ReadonlySet<string>;
  /** Session key to whether the person attests that it ended elsewhere. */
  readonly sessions: ReadonlyMap<string, boolean>;
};

export type ImportActions = {
  readonly confirmAdoptions: () => void;
  readonly previewAdoptions: () => void;
  readonly register: () => void;
  readonly scan: (includeContent: boolean) => void;
  readonly toggleRepository: (key: string) => void;
  readonly toggleSession: (key: string, attest: boolean) => void;
};

const SHOWN_SESSIONS = 8;

function SessionRow({
  actions,
  row,
  selection,
}: {
  readonly actions: ImportActions;
  readonly row: DiscoveredRow;
  readonly selection: ImportSelection;
}) {
  const choosable =
    row.adoptability === "ready" || row.adoptability === "attest";
  const selected = selection.sessions.has(row.key);
  return (
    <View
      alignItems="center"
      flexDirection="row"
      flexWrap="wrap"
      gap="$space2"
      paddingLeft="$space3"
    >
      <Badge tone={livenessTone(row)}>{row.liveness}</Badge>
      {row.orphaned ? <Badge tone="danger">orphaned</Badge> : undefined}
      <Text color="$foreground" fontSize="$meta" userSelect="text">
        {`${executorLabel(row.executor)} ${shortId(row.nativeId)}${row.title === undefined ? "" : ` · ${row.title}`}`}
      </Text>
      <Note>{row.adoptedSessionId ?? adoptabilityText[row.adoptability]}</Note>
      {choosable ? (
        <Button
          accessibilityLabel={`Adopt ${row.key}`}
          onPress={() => {
            actions.toggleSession(row.key, row.adoptability === "attest");
          }}
          pressed={selected}
          size="compact"
          variant={selected ? "primary" : "ghost"}
        >
          {row.adoptability === "attest"
            ? "I closed it elsewhere; adopt"
            : "Adopt"}
        </Button>
      ) : undefined}
    </View>
  );
}

function ProjectRow({
  actions,
  project,
  selection,
}: {
  readonly actions: ImportActions;
  readonly project: ProposedProject;
  readonly selection: ImportSelection;
}) {
  const registrable =
    project.kind === "repository" && project.registeredProjectId === undefined;
  const selected = selection.repositories.has(project.key);
  const hidden = project.sessions.length - SHOWN_SESSIONS;
  return (
    <View
      borderTopColor="$border"
      borderTopWidth={1}
      gap="$space1"
      paddingTop="$space2"
    >
      <View
        alignItems="center"
        flexDirection="row"
        flexWrap="wrap"
        gap="$space2"
      >
        <Text color="$foreground" fontSize="$control" fontWeight="600">
          {project.name}
        </Text>
        <Badge
          tone={
            project.registeredProjectId === undefined ? "neutral" : "positive"
          }
        >
          {project.registeredProjectId === undefined ? project.kind : "Project"}
        </Badge>
        {registrable ? (
          <Button
            accessibilityLabel={`Register ${project.name}`}
            onPress={() => {
              actions.toggleRepository(project.key);
            }}
            pressed={selected}
            size="compact"
            variant={selected ? "primary" : "ghost"}
          >
            Register as Project
          </Button>
        ) : undefined}
      </View>
      <Note>{`${project.path ?? ""}${project.branch === undefined ? "" : ` · ${project.branch}`}`}</Note>
      <Note>{projectCounts(project)}</Note>
      {project.sessions.slice(0, SHOWN_SESSIONS).map((row) => (
        <SessionRow
          actions={actions}
          key={row.key}
          row={row}
          selection={selection}
        />
      ))}
      {hidden > 0 ? (
        <Note>{`${String(hidden)} more not shown`}</Note>
      ) : undefined}
    </View>
  );
}

function Summary({ view }: { readonly view: DiscoveryView }) {
  const { bySource, excluded, total } = view.summary;
  return (
    <View gap="$space1">
      <Note>
        {`${String(total)} sessions found: Claude Code ${String(bySource.claude)} · Codex ${String(bySource.codex)}. ${String(excluded.maiaOwned + excluded.subagent)} Maia-owned or subagent sessions are counted, not listed.${view.more ? " More exist than this page shows." : ""}`}
      </Note>
      {view.sourceErrors.map((error) => (
        <Text
          color="$statusWarningForeground"
          fontSize="$meta"
          key={error.source}
        >
          {`${error.source}: ${error.message}`}
        </Text>
      ))}
    </View>
  );
}

function RegistrationList({
  items,
}: {
  readonly items: readonly Registration[];
}) {
  return items.map((item) => (
    <Text
      color={item.stage === "failed" ? "$errorForeground" : "$foreground"}
      fontSize="$meta"
      key={item.key}
      role="status"
      userSelect="text"
    >
      {registrationText(item)}
    </Text>
  ));
}

function AdoptionRow({ item }: { readonly item: Adoption }) {
  const { adopted, error, executor, key, nativeId, nextStep, preview, stage } =
    item;
  return (
    <View aria-label={`Adoption ${key}`} gap="$space1" role="group">
      <Text color="$foreground" fontSize="$meta" fontWeight="600" role="status">
        {`${executorLabel(executor)} ${shortId(nativeId)}: ${adoptionStageText[stage]}`}
      </Text>
      {preview === undefined ? undefined : (
        <Note>
          {`Runs on ${preview.connectionId} in ${preview.workingDirectory} (${preview.workingDirectoryOrigin}); preview ${preview.previewId.slice(0, 14)}… expires ${preview.expiresAt}`}
        </Note>
      )}
      {adopted === undefined ? undefined : (
        <Note>{`Session ${adopted.session.id} (stopped; resume it from its detail) · receipt ${adopted.receipt.receiptId}`}</Note>
      )}
      {error === undefined || stage === "adopted" ? undefined : (
        <Text color="$errorForeground" fontSize="$meta" userSelect="text">
          {error.detail ?? error.message}
        </Text>
      )}
      {nextStep === undefined ? undefined : (
        <View gap="$space1">
          <Note>Next step, in a terminal:</Note>
          <CommandLine command={nextStep} />
        </View>
      )}
    </View>
  );
}

const confirmableCount = (items: readonly Adoption[]) =>
  items.filter(isConfirmableAdoption).length;

function Actions({
  actions,
  adoptions,
  busy,
  selection,
}: {
  readonly actions: ImportActions;
  readonly adoptions: readonly Adoption[];
  readonly busy: boolean;
  readonly selection: ImportSelection;
}) {
  const {
    confirmAdoptions: handleConfirm,
    previewAdoptions: handlePreview,
    register: handleRegister,
  } = actions;
  const { repositories, sessions } = selection;
  const confirmable = confirmableCount(adoptions);
  return (
    <View flexDirection="row" flexWrap="wrap" gap="$space2">
      <Button
        disabled={busy || repositories.size === 0}
        onPress={handleRegister}
        size="compact"
      >
        {`Register ${String(repositories.size)} as Projects`}
      </Button>
      <Button
        disabled={busy || sessions.size === 0}
        onPress={handlePreview}
        size="compact"
      >
        {`Preview adopting ${String(sessions.size)}`}
      </Button>
      <Button
        disabled={busy || confirmable === 0}
        onPress={handleConfirm}
        size="compact"
        variant="primary"
      >
        {`Confirm ${String(confirmable)} adoptions`}
      </Button>
      {sessions.size >= MAX_ADOPTION_BATCH ||
      repositories.size >= MAX_REGISTRATION_BATCH ? (
        <Note>{`At most ${String(MAX_ADOPTION_BATCH)} per step; finish these, then choose more.`}</Note>
      ) : undefined}
    </View>
  );
}

function ScanControls({
  busy,
  includeContent,
  scan,
}: {
  readonly busy: boolean;
  readonly includeContent: boolean;
  readonly scan: (includeContent: boolean) => void;
}) {
  return (
    <View flexDirection="row" flexWrap="wrap" gap="$space2">
      <Button
        disabled={busy}
        onPress={() => {
          scan(includeContent);
        }}
        size="compact"
        variant="ghost"
      >
        Scan again
      </Button>
      <Button
        disabled={busy}
        onPress={() => {
          scan(!includeContent);
        }}
        pressed={includeContent}
        size="compact"
        variant={includeContent ? "primary" : "ghost"}
      >
        Show titles
      </Button>
    </View>
  );
}

function Discovered({
  actions,
  discovery,
  selection,
}: {
  readonly actions: ImportActions;
  readonly discovery: OnboardingState["discovery"];
  readonly selection: ImportSelection;
}) {
  if (discovery.status === "busy" || discovery.status === "idle")
    return <Note>Scanning…</Note>;
  if (discovery.status === "failed")
    return (
      <Text color="$errorForeground" fontSize="$meta" role="status">
        {`Couldn’t scan (${discovery.error.detail ?? discovery.error.reason}).`}
      </Text>
    );
  const { projects } = discovery.value;
  return (
    <View gap="$space2">
      <Summary view={discovery.value} />
      {projects.length === 0 ? (
        <Note>No Claude Code or Codex sessions found in the last 30 days.</Note>
      ) : undefined}
      {projects.map((project) => (
        <ProjectRow
          actions={actions}
          key={project.key}
          project={project}
          selection={selection}
        />
      ))}
    </View>
  );
}

export function ImportSection({
  actions,
  selection,
  state,
}: {
  readonly actions: ImportActions;
  readonly selection: ImportSelection;
  readonly state: OnboardingState;
}) {
  const { adoptions, busy, discovery, includeContent, registrations } = state;
  return (
    <Section title="3. Bring existing sessions">
      <Note>
        Maia reads metadata only: directory, repository, branch, activity and
        whether a session still runs. Titles come from message content; Maia
        shows them only if you turn them on.
      </Note>
      <ScanControls
        busy={busy}
        includeContent={includeContent}
        scan={actions.scan}
      />
      <Discovered
        actions={actions}
        discovery={discovery}
        selection={selection}
      />
      <Actions
        actions={actions}
        adoptions={adoptions}
        busy={busy}
        selection={selection}
      />
      <RegistrationList items={registrations} />
      {adoptions.map((item) => (
        <AdoptionRow item={item} key={item.key} />
      ))}
    </Section>
  );
}
