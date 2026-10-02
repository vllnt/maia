import { useMemo, useState } from "react";

import {
  connectionsFor,
  EXECUTOR_KINDS,
  type ExecutorKind,
  type ExecutorStatus,
  executorStatuses,
  type PortfolioIndex,
} from "@maiaos/client-core/cockpit";
import { Text, View } from "@tamagui/core";

import { Button, InputField, semanticLabelProps } from "../../../ui/atoms";

import type { CreationChoices } from "./use-creation";

export type CreationFields = {
  readonly baseRef?: string;
  readonly connectionId?: string;
  readonly executor: ExecutorKind;
  readonly model?: string;
  readonly projectId?: string;
  readonly text: string;
};

const EXECUTOR_LABELS: Readonly<Record<ExecutorKind, string>> = {
  ["claude-code"]: "Claude Code",
  ["codex-cli"]: "Codex",
};

/** An executor's readiness from its accounts; the Node still decides. */
const statusLabel = (status?: ExecutorStatus) => {
  if (status === undefined) return "reading accounts…";
  const parts = [
    status.accounts === 0 ? "" : `${String(status.accounts)} accounts`,
    status.gateways === 0 ? "" : `${String(status.gateways)} gateways`,
  ].filter((part) => part !== "");
  return parts.length === 0 ? "no account yet" : parts.join(", ");
};

function Label({ children }: { readonly children: string }) {
  return (
    <Text color="$mutedForeground" fontSize="$caption" fontWeight="600">
      {children}
    </Text>
  );
}

function ProjectPicker({
  index,
  onPick,
  projectId,
}: {
  readonly index: PortfolioIndex;
  readonly onPick: (projectId: string) => void;
  readonly projectId?: string;
}) {
  const [filter, setFilter] = useState("");
  const matches = useMemo(() => {
    const text = filter.trim().toLowerCase();
    return [...index.projects.values()]
      .filter(
        (project) => text === "" || project.name.toLowerCase().includes(text),
      )
      .slice(0, 6);
  }, [filter, index]);
  const chosen =
    projectId === undefined ? undefined : index.projects.get(projectId);
  return (
    <View gap="$space1">
      <Label>{`Project${chosen === undefined ? "" : `: ${chosen.name}`}`}</Label>
      <InputField
        {...semanticLabelProps("Find a Project")}
        onChangeText={setFilter}
        placeholder="Type to find a Project"
        value={filter}
      />
      <View flexDirection="row" flexWrap="wrap" gap="$space1">
        {matches.map((project) => (
          <Button
            key={project.id}
            onPress={() => {
              onPick(project.id);
            }}
            pressed={project.id === projectId}
            size="compact"
            variant={project.id === projectId ? "primary" : "secondary"}
          >
            {project.name}
          </Button>
        ))}
      </View>
    </View>
  );
}

/** The Node a Session runs on: this Desktop reaches its local Node. */
function NodeLine() {
  return (
    <View gap="$space1">
      <Label>Node</Label>
      <Text color="$foreground" fontSize="$caption">
        This Node (local)
      </Text>
    </View>
  );
}

function ExecutorPicker({
  choices,
  fields,
  onChange,
}: {
  readonly choices: CreationChoices;
  readonly fields: CreationFields;
  readonly onChange: (fields: CreationFields) => void;
}) {
  const statuses = useMemo(
    () =>
      choices.connections === undefined
        ? undefined
        : executorStatuses(choices.connections),
    [choices.connections],
  );
  const {
    connectionId: _connection,
    model: _model,
    ...withoutAccount
  } = fields;
  return (
    <View gap="$space1">
      <Label>Executor</Label>
      <View flexDirection="row" flexWrap="wrap" gap="$space1">
        {EXECUTOR_KINDS.map((kind) => (
          <Button
            key={kind}
            onPress={() => {
              onChange({ ...withoutAccount, executor: kind });
            }}
            pressed={fields.executor === kind}
            size="compact"
            variant={fields.executor === kind ? "primary" : "secondary"}
          >
            {`${EXECUTOR_LABELS[kind]} · ${statusLabel(statuses?.find((status) => status.kind === kind))}`}
          </Button>
        ))}
      </View>
    </View>
  );
}

const accountLabel = (
  connection: NonNullable<CreationChoices["connections"]>[number],
) =>
  connection.executor === "gateway"
    ? `${connection.name} (gateway, ${connection.state})`
    : `${connection.name} (${connection.state}, max ${String(connection.maxConcurrentSessions)})`;

function AccountPicker({
  choices,
  fields,
  onChange,
}: {
  readonly choices: CreationChoices;
  readonly fields: CreationFields;
  readonly onChange: (fields: CreationFields) => void;
}) {
  const { connectionId, model: _model, ...withoutAccount } = fields;
  const accounts = connectionsFor(choices.connections ?? [], fields.executor);
  return (
    <View gap="$space1">
      <Label>Account or gateway (Connection)</Label>
      <View flexDirection="row" flexWrap="wrap" gap="$space1">
        <Button
          onPress={() => {
            onChange(withoutAccount);
          }}
          pressed={connectionId === undefined}
          size="compact"
          variant={connectionId === undefined ? "primary" : "secondary"}
        >
          Node picks
        </Button>
        {accounts.map((connection) => (
          <Button
            key={connection.connectionId}
            onPress={() => {
              onChange({
                ...withoutAccount,
                connectionId: connection.connectionId,
              });
            }}
            pressed={connectionId === connection.connectionId}
            size="compact"
            variant={
              connectionId === connection.connectionId ? "primary" : "secondary"
            }
          >
            {accountLabel(connection)}
          </Button>
        ))}
      </View>
    </View>
  );
}

/** A model for a gateway; a vendor account runs its own default model. */
function ModelField({
  choices,
  fields,
  onChange,
}: {
  readonly choices: CreationChoices;
  readonly fields: CreationFields;
  readonly onChange: (fields: CreationFields) => void;
}) {
  const gateway = choices.connections?.some(
    (connection) =>
      connection.connectionId === fields.connectionId &&
      connection.executor === "gateway",
  );
  if (gateway !== true)
    return (
      <Text color="$mutedForeground" fontSize="$caption">
        Model: the account’s default. Choosing a model needs a gateway
        Connection; vendor accounts take none yet.
      </Text>
    );
  return (
    <View gap="$space1">
      <Label>Model (served by the gateway)</Label>
      <InputField
        {...semanticLabelProps("Model")}
        autoCapitalize="none"
        onChangeText={(model) => {
          onChange({ ...fields, model });
        }}
        placeholder="gateway default"
        value={fields.model ?? ""}
      />
    </View>
  );
}

function BaseRefField({
  fields,
  onChange,
}: {
  readonly fields: CreationFields;
  readonly onChange: (fields: CreationFields) => void;
}) {
  return (
    <View gap="$space1">
      <Label>Base branch, tag or commit (optional)</Label>
      <InputField
        {...semanticLabelProps("Base branch")}
        autoCapitalize="none"
        onChangeText={(baseRef) => {
          onChange({ ...fields, baseRef });
        }}
        placeholder="main: each Session codes in its own worktree"
        value={fields.baseRef ?? ""}
      />
    </View>
  );
}

/**
 * Node, Project, executor, account or gateway, model, base and the task
 * text. Model choice shows where the Node supports it: a gateway.
 */
export function CreationForm({
  choices,
  fields,
  index,
  mode,
  onChange,
}: {
  readonly choices: CreationChoices;
  readonly fields: CreationFields;
  readonly index: PortfolioIndex;
  readonly mode: "bulk" | "single";
  readonly onChange: (fields: CreationFields) => void;
}) {
  const textLabel =
    mode === "bulk" ? "Tasks, one per line" : "First message (optional)";
  return (
    <View gap="$space3">
      <NodeLine />
      <ProjectPicker
        index={index}
        onPick={(projectId) => {
          onChange({ ...fields, projectId });
        }}
        {...(fields.projectId === undefined
          ? {}
          : { projectId: fields.projectId })}
      />
      <ExecutorPicker choices={choices} fields={fields} onChange={onChange} />
      <AccountPicker choices={choices} fields={fields} onChange={onChange} />
      <ModelField choices={choices} fields={fields} onChange={onChange} />
      <BaseRefField fields={fields} onChange={onChange} />
      <View gap="$space1">
        <Label>{textLabel}</Label>
        <InputField
          {...semanticLabelProps(textLabel)}
          minHeight={mode === "bulk" ? 160 : 80}
          multiline
          onChangeText={(text) => {
            onChange({ ...fields, text });
          }}
          placeholder={
            mode === "bulk"
              ? "Fix the flaky login test\nUpdate the API docs"
              : "What should this Session do?"
          }
          value={fields.text}
        />
      </View>
    </View>
  );
}
