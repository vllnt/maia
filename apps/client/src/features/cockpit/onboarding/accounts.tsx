import type {
  CliDetection,
  CockpitState,
  OnboardingState,
  VendorAccount,
} from "@maiaos/client-core/cockpit";
import type { NodeView } from "@maiaos/client-core/node-registry";
import { Text, View } from "@tamagui/core";
import type { ReactNode } from "react";

import { Badge, Button, Heading } from "../../../ui/atoms";
import { elevation } from "../../../ui/theme";

import { CommandLine } from "./command-line";
import { signInLabel } from "./labels";

export function Section({
  children,
  title,
}: {
  readonly children: ReactNode;
  readonly title: string;
}) {
  return (
    <View
      aria-label={title}
      backgroundColor="$card"
      borderColor="$border"
      borderRadius="$panel"
      borderWidth={1}
      boxShadow={elevation.d1}
      gap="$space3"
      padding="$space4"
      role="region"
    >
      <Heading color="$foreground" fontSize="$body" fontWeight="600" level={2}>
        {title}
      </Heading>
      {children}
    </View>
  );
}

export function Note({ children }: { readonly children: string }) {
  return (
    <Text color="$mutedForeground" fontSize="$meta">
      {children}
    </Text>
  );
}

/** What the client knows of the Node from its own exchanges; nothing invented. */
export function NodeSection({
  cockpit,
  node,
}: {
  readonly cockpit: CockpitState;
  readonly node?: NodeView;
}) {
  const { index } = cockpit;
  return (
    <Section title="1. Node">
      <View flexDirection="row" flexWrap="wrap" gap="$space2">
        <Badge tone={node?.health === "ready" ? "positive" : "warning"}>
          {`${node?.hostLabel ?? "Node"} · ${node?.health ?? "unknown"}`}
        </Badge>
      </View>
      <Note>
        {`${String(index.workspaces.size)} Workspaces · ${String(index.projects.size)} Projects · ${String(index.sessions.size)} Sessions on this Node.`}
      </Note>
    </Section>
  );
}

function SystemCli({
  account,
  detection,
}: {
  readonly account: VendorAccount;
  readonly detection: CliDetection;
}) {
  if (account.hasSystemDefault)
    return (
      <Note>{`Maia uses your signed-in ${account.label} CLI as it is (system-default Connection).`}</Note>
    );
  return (
    <View gap="$space1">
      <Note>{`To use your signed-in ${account.label} CLI as it is, run in a terminal:`}</Note>
      <CommandLine command={account.systemDefaultCommand} />
      {detection.status === "not-on-this-node" ? (
        <Note>
          One-click setup is not available yet: this Node cannot detect
          signed-in CLIs.
        </Note>
      ) : undefined}
    </View>
  );
}

function Vendor({
  account,
  detection,
}: {
  readonly account: VendorAccount;
  readonly detection: CliDetection;
}) {
  const badge = signInLabel[account.signIn];
  return (
    <View gap="$space1">
      <View alignItems="center" flexDirection="row" gap="$space2">
        <Text color="$foreground" fontSize="$control" fontWeight="600">
          {account.label}
        </Text>
        <Badge tone={badge.tone}>{badge.text}</Badge>
      </View>
      {account.connections.map((connection) => (
        <Note key={connection.connectionId}>
          {`${connection.name} · ${connection.state} · ${connection.configRoot.kind}`}
        </Note>
      ))}
      <SystemCli account={account} detection={detection} />
      <Note>
        Or sign in a separate Maia-managed account (needs a terminal; Maia never
        asks for credentials here):
      </Note>
      <CommandLine command={account.loginCommand} />
    </View>
  );
}

export function AccountsSection({
  onRefresh,
  state,
}: {
  readonly onRefresh: () => void;
  readonly state: OnboardingState;
}) {
  const { accounts, cliDetection } = state;
  return (
    <Section title="2. Accounts">
      {accounts.status === "failed" ? (
        <Text color="$errorForeground" fontSize="$meta" role="status">
          {`Couldn’t read Connections (${accounts.error.reason}).`}
        </Text>
      ) : undefined}
      {accounts.status === "busy" || accounts.status === "idle" ? (
        <Note>Reading Connections…</Note>
      ) : undefined}
      {accounts.status === "ready"
        ? accounts.value.map((account) => (
            <Vendor
              account={account}
              detection={cliDetection}
              key={account.executor}
            />
          ))
        : undefined}
      <View alignSelf="flex-start">
        <Button onPress={onRefresh} size="compact" variant="ghost">
          Check accounts again
        </Button>
      </View>
    </Section>
  );
}
