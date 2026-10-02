import { useMemo, useState } from "react";

import type { ExecutorKind, PortfolioIndex } from "@maiaos/client-core/cockpit";
import { Text, View } from "@tamagui/core";

import { Button, InputField, semanticLabelProps } from "../../../ui/atoms";

import type { CreationChoices } from "./use-creation";

export type CreationFields = {
  readonly connectionId?: string;
  readonly executor: ExecutorKind;
  readonly projectId?: string;
  readonly text: string;
};

const EXECUTORS: readonly {
  readonly kind: ExecutorKind;
  readonly label: string;
}[] = [
  { kind: "codex-cli", label: "Codex" },
  { kind: "claude-code", label: "Claude Code" },
];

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

function AccountPicker({
  choices,
  fields,
  onChange,
}: {
  readonly choices: CreationChoices;
  readonly fields: CreationFields;
  readonly onChange: (fields: CreationFields) => void;
}) {
  const { connectionId, ...withoutConnection } = fields;
  return (
    <View gap="$space1">
      <Label>Executor and account (Connection)</Label>
      <View flexDirection="row" flexWrap="wrap" gap="$space1">
        {EXECUTORS.map((option) => (
          <Button
            key={option.kind}
            onPress={() => {
              onChange({ ...withoutConnection, executor: option.kind });
            }}
            pressed={withoutConnection.executor === option.kind}
            size="compact"
            variant={
              withoutConnection.executor === option.kind
                ? "primary"
                : "secondary"
            }
          >
            {option.label}
          </Button>
        ))}
      </View>
      <View flexDirection="row" flexWrap="wrap" gap="$space1">
        <Button
          onPress={() => {
            onChange(withoutConnection);
          }}
          pressed={connectionId === undefined}
          size="compact"
          variant={connectionId === undefined ? "primary" : "secondary"}
        >
          Node picks
        </Button>
        {(choices.connections ?? []).map((connection) => (
          <Button
            key={connection.connectionId}
            onPress={() => {
              onChange({ ...fields, connectionId: connection.connectionId });
            }}
            pressed={connectionId === connection.connectionId}
            size="compact"
            variant={
              connectionId === connection.connectionId ? "primary" : "secondary"
            }
          >
            {`${connection.name} (${connection.state}, max ${String(connection.maxConcurrentSessions)})`}
          </Button>
        ))}
      </View>
    </View>
  );
}

/** Target, executor, account and the task text; model choice is honest about support. */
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
      <ProjectPicker
        index={index}
        onPick={(projectId) => {
          onChange({ ...fields, projectId });
        }}
        {...(fields.projectId === undefined
          ? {}
          : { projectId: fields.projectId })}
      />
      <AccountPicker choices={choices} fields={fields} onChange={onChange} />
      <Text color="$mutedForeground" fontSize="$caption">
        Model: Node default; this Node offers no model choice yet. The preview
        names the Project’s ready execution Workspace.
      </Text>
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
