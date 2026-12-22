"use client";

import type { MaiaFeatureOperationMethod } from "@maiaos/protocol/feature-registry";
import { cn } from "@vllnt/ui";
import type { ComponentProps, ReactNode } from "react";

import { InstructionsLive, SkillsLive } from "../../../../shell-data/skills";
import { SourceControlLive } from "../../../../shell-data/source-control";
import { WebhooksLive } from "../../../../shell-data/webhooks";
import { NotificationsSection } from "../../../attention";
import { useFrameReload } from "../../../frame";
import { NotOffered } from "../../../frame-pages";
import { FoundRepositories } from "../../../new-project";
import { UsageOf } from "../../../usage-slot";
import {
  Block,
  entryOf,
  hasParts,
  Item,
  ItemList,
  META_TEXT,
  MUTED,
  ROW_TEXT,
  type SectionId,
  SectionPage,
  type SettingsData,
  type SettingsPart,
  useSettingsData,
  type WithParts,
} from "../..";
import { AccountSection, SignInSection } from "../../account";
import { LoadingState } from "../../states";
import { AboutSection } from "../links";
import { AppearanceSection } from "../links";
import { LinkSection } from "../links";
import { NodeSection, UpdatesSection } from "../links";

import { ExecutorsSection, ProvidersSection } from "./providers";
import { ShortcutsSection } from "./shortcuts-list";
import { WorkspaceSection } from "./workspace";

type View = (
  data: SettingsData,
  onRememberChange?: (on: boolean) => void,
) => ReactNode;

/** A part of a section the Node does not offer a browser yet: one row with the CLI line that does it today. */
const CliOnly = ({
  command,
  line = "Not offered by this Node yet.",
  title,
}: {
  readonly command: string;
  /** Who lacks it: the Node by default, or this page when the Node offers it but the page does not carry it out yet. */
  readonly line?: string;
  readonly title: string;
}) => (
  <Block title={title}>
    <ItemList>
      <Item>
        <p className={cn(ROW_TEXT, MUTED)}>{line}</p>
        <p className={cn("mt-0.5 [overflow-wrap:anywhere]", META_TEXT, MUTED)}>
          Use the CLI: <code className="code-pill">{command}</code>
        </p>
      </Item>
    </ItemList>
  </Block>
);

const cliOnly = (title: string, command: string): View => {
  const view: View = () => <CliOnly command={command} title={title} />;
  return view;
};

/**
 * Parts of a section this Node does not offer yet, one row each, naming in
 * plain words what it would need. `ops` and `proposed` are not shown;
 * `pnpm surface:map` reads them, as on NotOffered.
 */
const NotYet = ({
  rows,
  title,
}: {
  readonly ops: readonly MaiaFeatureOperationMethod[];
  readonly proposed?: readonly string[];
  readonly rows: readonly { readonly label: string; readonly needs: string }[];
  readonly title: string;
}) => (
  <Block title={title}>
    <ItemList>
      {rows.map(({ label, needs }) => (
        <Item key={label}>
          <p className={cn(ROW_TEXT, MUTED)}>{label}</p>
          <p className={cn("mt-0.5", META_TEXT, MUTED)}>
            Not offered by this Node yet. It needs {needs}.
          </p>
        </Item>
      ))}
    </ItemList>
  </Block>
);

/** A section this Node cannot serve yet, naming in plain words what it would need. */
const notOffered = (props: ComponentProps<typeof NotOffered>): View => {
  const view: View = () => <NotOffered {...props} />;
  return view;
};

/**
 * A section that reads parts of the Node's settings: the section once the
 * Node gave every part, and what is missing otherwise.
 */
const needing = <TPart extends SettingsPart>({
  missing,
  parts,
  view,
}: {
  readonly missing: string;
  readonly parts: readonly TPart[];
  readonly view: (
    data: WithParts<TPart>,
    onRememberChange?: (on: boolean) => void,
  ) => ReactNode;
}): View => {
  const section: View = (data, onRememberChange) =>
    hasParts(data, parts) ? (
      view(data, onRememberChange)
    ) : (
      <NotOffered missing={missing} ops={[]} />
    );
  return section;
};

const NODE_READS = "the Node's status and its private network listener";
const SIGNED_IN_READS =
  "who signed in, the paired devices and the Node's status";

/**
 * Node: the Node itself, then its updater, its versions and its outbound
 * webhooks, each block where the Node gave its part; a part it did not
 * give leaves its block out rather than standing in for the section.
 */
const nodeView: View = (data) => (
  <>
    {hasParts(data, ["node", "reach"]) ? (
      <NodeSection data={data} />
    ) : (
      <NotOffered missing={NODE_READS} ops={[]} />
    )}
    {hasParts(data, ["update"]) ? <UpdatesSection data={data} /> : null}
    {hasParts(data, ["node"]) ? <AboutSection data={data} /> : null}
    {hasParts(data, ["webhooks"]) ? (
      <WebhooksLive webhooks={data.webhooks} />
    ) : null}
    <NotYet
      ops={["receipt.list"]}
      proposed={["audit.export"]}
      rows={[
        {
          label: "Activity log",
          needs: "a list of its receipts with the person or Agent behind each",
        },
      ]}
      title="Activity"
    />
  </>
);

const VIEWS: Readonly<Record<SectionId, View>> = {
  account: needing({
    missing: SIGNED_IN_READS,
    parts: ["context", "node", "pairings"],
    view: (data, onRememberChange) => (
      <>
        <AccountSection data={data} onRememberChange={onRememberChange} />
        <SignInSection data={data} />
      </>
    ),
  }),
  appearance: () => <AppearanceSection />,
  clis: needing({
    missing: "its accounts and their usage",
    parts: ["connections"],
    view: (data) => (
      <>
        <ProvidersSection data={data} />
        <ExecutorsSection data={data} />
        <CliOnly
          command="maia executors list [--refresh]"
          title="Detected CLIs and models"
        />
      </>
    ),
  }),
  instructions: (data) => <InstructionsLive data={data} />,
  machines: notOffered({
    missing: "a list of its machines with their health, load and Sessions",
    ops: ["node.remote.list"],
  }),
  node: nodeView,
  notifications: (data) => (
    <>
      <NotificationsSection />
      <LinkSection data={data} id="inbox" />
    </>
  ),
  secrets: cliOnly("Secrets", "maia secret set <name> [--value-stdin]"),
  shortcuts: () => <ShortcutsSection />,
  skills: (data) => <SkillsLive data={data} />,
  ["source-control"]: () => (
    <>
      <SourceControlLive />
      <CliOnly
        command="maia connection github create --name <name> --app-id <id> --installation-id <id> --private-key-stdin"
        line="Optional: a GitHub App reads pull requests in place of your gh sign-in. This page does not create one yet."
        title="GitHub App connection"
      />
    </>
  ),
  usage: (data) => (
    <UsageOf level={{ kind: "workspace", workspaceId: data.workspaceId }} />
  ),
  workspace: (data) => (
    <>
      <WorkspaceSection data={data} found={<FoundProjects />} />
      <NotYet
        ops={[]}
        proposed={[
          "workspace.member.list",
          "workspace.invite.list",
          "policy.explain",
          "workspace.team.list",
          "workspace.security.show",
        ]}
        rows={[
          {
            label: "Members and invites",
            needs: "people as members of a Workspace, with their invites",
          },
          {
            label: "Roles",
            needs: "roles that decide who may do and confirm what",
          },
          {
            label: "Teams",
            needs: "Teams of people and Agents in a Workspace",
          },
          {
            label: "Sign-in policy",
            needs:
              "a sign-in policy, allowed domains and single sign-on for a Workspace",
          },
        ]}
        title="People and access"
      />
    </>
  ),
};

/** The repositories the Node found, under the Workspace's Projects; adding some reads the Node again. */
const FoundProjects = () => {
  const reload = useFrameReload();
  return <FoundRepositories onAdded={() => reload?.()} />;
};

/** One section as its page: the heading, then the blocks of its view. */
export const SectionView = ({
  data,
  id,
  onRememberChange,
}: {
  readonly data: SettingsData;
  readonly id: SectionId;
  /** The app's handler for Keep me signed in; a page without one is the preview. */
  readonly onRememberChange?: (on: boolean) => void;
}) => (
  <SectionPage entry={entryOf(id)}>
    {VIEWS[id](data, onRememberChange)}
  </SectionPage>
);

/**
 * A section as the Node last gave it: the shape of its blocks until the
 * first read of the Node's settings, then the section.
 */
export const LiveSectionView = ({ id }: { readonly id: SectionId }) => {
  const data = useSettingsData();
  if (id === "appearance")
    return (
      <SectionPage entry={entryOf(id)}>
        <AppearanceSection />
      </SectionPage>
    );
  return data === undefined ? (
    <LoadingState label="Loading the section" />
  ) : (
    <SectionView data={data} id={id} />
  );
};
