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
  livenessText,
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
      {livenessText(row) === undefined ? undefined : (
        <Badge tone={livenessTone(row)}>{livenessText(row)}</Badge>
      )}
      {row.orphaned ? <Badge tone="danger">Folder missing</Badge> : undefined}
      <Text color="$foreground" fontSize="$meta" userSelect="text">
        {`${executorLabel(row.executor)} ${shortId(row.nativeId)}${row.title === undefined ? "" : ` · ${row.title}`}`}
      </Text>
      <Note>{row.adoptedSessionId ?? adoptabilityText[row.adoptability]}</Note>
      {choosable ? (
        <Button
          accessibilityLabel={`Import ${row.key}`}
          onPress={() => {
            actions.toggleSession(row.key, row.adoptability === "attest");
          }}
          pressed={selected}
          size="compact"
          variant={selected ? "primary" : "ghost"}
        >
          {row.adoptability === "attest" ? "It’s closed. Import" : "Import"}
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
        {project.registeredProjectId === undefined ? undefined : (
          <Badge tone="positive">Added</Badge>
        )}
        {registrable ? (
          <Button
            accessibilityLabel={`Add ${project.name}`}
            onPress={() => {
              actions.toggleRepository(project.key);
            }}
            pressed={selected}
            size="compact"
            variant={selected ? "primary" : "ghost"}
          >
            Add as Project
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
  const { total } = view.summary;
  return (
    <View gap="$space1">
      <Note>{`${String(total)} ${total === 1 ? "Session" : "Sessions"} found`}</Note>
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
        <Note>{`Runs in ${preview.workingDirectory}`}</Note>
      )}
      {adopted === undefined ? undefined : (
        <Note>Imported. Open it to resume.</Note>
      )}
      {error === undefined || stage === "adopted" ? undefined : (
        <Text color="$errorForeground" fontSize="$meta" userSelect="text">
          {error.detail ?? error.message}
        </Text>
      )}
      {nextStep === undefined ? undefined : (
        <View gap="$space1">
          <Note>Then run:</Note>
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
      {repositories.size === 0 ? undefined : (
        <Button disabled={busy} onPress={handleRegister}>
          {`Add ${String(repositories.size)} ${repositories.size === 1 ? "Project" : "Projects"}`}
        </Button>
      )}
      {sessions.size === 0 ? undefined : (
        <Button disabled={busy} onPress={handlePreview}>
          {`Review ${String(sessions.size)}`}
        </Button>
      )}
      {confirmable === 0 ? undefined : (
        <Button disabled={busy} onPress={handleConfirm} variant="primary">
          {`Import ${String(confirmable)}`}
        </Button>
      )}
      {sessions.size >= MAX_ADOPTION_BATCH ||
      repositories.size >= MAX_REGISTRATION_BATCH ? (
        <Note>{`Up to ${String(MAX_ADOPTION_BATCH)} at a time.`}</Note>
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
        variant="secondary"
      >
        Scan again
      </Button>
      <Button
        disabled={busy}
        onPress={() => {
          scan(!includeContent);
        }}
        pressed={includeContent}
        variant={includeContent ? "primary" : "secondary"}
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
        Couldn’t scan this computer. Scan again.
      </Text>
    );
  const { projects } = discovery.value;
  return (
    <View gap="$space2">
      <Summary view={discovery.value} />
      {projects.length === 0 ? (
        <Note>No Claude Code or Codex Sessions found in the last 30 days.</Note>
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
    <Section title="Import Sessions">
      <Note>
        Claude Code and Codex Sessions on this computer. Titles stay hidden
        until you show them.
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
