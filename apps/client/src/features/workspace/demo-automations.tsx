import { type ComponentRef, useEffect, useRef } from "react";

import { styled, Text, useTheme, View } from "@tamagui/core";
import type * as ReactNative from "react-native";

import { Button } from "../../ui/atoms/button";
import { TextField } from "../../ui/atoms/text-field";

import {
  demoAutomationRows,
  type DemoAutomationsAction,
  type DemoAutomationsState,
  type DemoDraft,
  demoFieldLimits,
} from "./demo-automations-model";

const Copy = styled(Text, {
  color: "$mutedForeground",
  fontFamily: "$body",
  fontSize: "$caption",
});
const Field = styled(TextField, {
  backgroundColor: "$background",
  borderColor: "$border",
  borderWidth: 1,
  padding: "$space2",
});
const fields: readonly {
  readonly field: keyof DemoDraft;
  readonly label: string;
}[] = [
  { field: "name", label: "Name" },
  { field: "instruction", label: "Instruction" },
  { field: "schedule", label: "Schedule description" },
];

function DemoForm({
  dispatch,
  form,
}: {
  readonly dispatch: (action: DemoAutomationsAction) => void;
  readonly form: NonNullable<DemoAutomationsState["form"]>;
}) {
  const theme = useTheme();
  const nameRef = useRef<ComponentRef<typeof TextField>>(null);
  useEffect(() => {
    nameRef.current?.focus();
  }, []);
  return (
    <View
      accessibilityLabel="Create demo automation"
      gap="$space2"
      role="region"
    >
      {fields.map(({ field, label }) => (
        <View gap="$space1" key={field}>
          <Copy>{label}</Copy>
          <Field
            accessibilityLabel={label}
            maxLength={demoFieldLimits[field]}
            multiline={field === "instruction"}
            onChangeText={(value: string) => {
              dispatch({ field, type: "edit", value });
            }}
            ref={field === "name" ? nameRef : undefined}
            style={{ color: theme.foreground?.val }}
            value={form.draft[field]}
          />
        </View>
      ))}
      {form.error ? (
        <Copy color="$foreground" role="alert">
          {form.error}
        </Copy>
      ) : undefined}
      <View flexDirection="row" flexWrap="wrap" gap="$space2">
        <Button
          onPress={() => {
            dispatch({ scopeKey: form.scopeKey, type: "submit" });
          }}
        >
          Create demo
        </Button>
        <Button
          onPress={() => {
            dispatch({ type: "cancel" });
          }}
        >
          Cancel
        </Button>
      </View>
    </View>
  );
}

export function DemoAutomations({
  dispatch,
  scopeKey,
  state,
}: {
  readonly dispatch: (action: DemoAutomationsAction) => void;
  readonly scopeKey?: string;
  readonly state: DemoAutomationsState;
}) {
  const opener = useRef<ReactNative.View>(null);
  const form = state.form?.scopeKey === scopeKey ? state.form : undefined;
  const previousForm = useRef(form);
  useEffect(() => {
    if (previousForm.current && !form) opener.current?.focus();
    previousForm.current = form;
  }, [form]);
  if (!scopeKey)
    return (
      <Copy>
        Automations demo requires an active, accessible scope from Maia Node.
      </Copy>
    );
  return (
    <View gap="$space3" paddingTop="$space3">
      <Copy>Demo data · Local only. Nothing runs or is saved.</Copy>
      {form ? (
        <DemoForm dispatch={dispatch} form={form} />
      ) : (
        <Button
          focusRef={opener}
          onPress={() => {
            dispatch({ scopeKey, type: "open" });
          }}
          variant="primary"
        >
          Create demo automation
        </Button>
      )}
      {state.success === scopeKey ? (
        <Copy role="status">
          Created locally for this demo. Not scheduled; reload clears it.
        </Copy>
      ) : undefined}
      {demoAutomationRows(state, scopeKey).map((row, index) => (
        <View
          borderTopColor="$border"
          borderTopWidth={1}
          gap="$space1"
          key={index}
          paddingTop="$space3"
        >
          <Text color="$foreground" fontFamily="$body" fontSize="$body">
            {row.name}
          </Text>
          <Copy>
            {row.schedule} · {row.status}
          </Copy>
        </View>
      ))}
    </View>
  );
}
