"use client";

import { cn } from "@vllnt/ui";

import { CliOnly, FlowDialog, FlowOutcome } from "../node-flow";

import { GuardSection } from "./guard";
import { InstructionsSection } from "./instructions";
import { KnowledgeSection } from "./knowledge";
import { LinksSection } from "./links";
import { META } from "./parts";
import { projectChange, useProjectRead } from "./slot";
import { SourceControlSection } from "./source-control";

export type ProjectSettingsProps = {
  readonly projectId: string;
  /** The Project's name, for the region's label. */
  readonly projectName: string;
  /** The Workspace that holds the Project, which scopes its links. */
  readonly workspaceId: string;
};

const NOTE = cn(META, "px-[var(--shell-header-pad-x)] py-4");
const READING = "Reading the Project's settings…";

/**
 * A Project's settings for the right panel, one compact column with no
 * page header, as the Node holds them: Instructions and Knowledge files
 * change through the Node's preview, the person's confirmation and its
 * receipt; the Guard shows as the Node holds it, with its CLI line. Links
 * read and change on each machine's Node. Attaching a checkout and
 * archiving have no operation the browser can call, so they name the CLI.
 */
export const ProjectSettings = ({
  projectId,
  projectName,
  workspaceId,
}: ProjectSettingsProps) => {
  const read = useProjectRead(projectId);
  const flow = projectChange.useChange();
  if (read.status === "loading") return <p className={NOTE}>{READING}</p>;
  if (read.status === "failed")
    return (
      <p className={NOTE} role="alert">
        {read.text}
      </p>
    );
  const { refresh, setup } = read;
  return (
    <div
      aria-label={`${projectName} settings`}
      className="flex flex-col"
      role="region"
    >
      <div className="px-[var(--shell-header-pad-x)] pt-3 empty:hidden">
        <FlowOutcome state={flow.state} />
      </div>
      <InstructionsSection
        key={setup.instructions}
        onSave={(text) => {
          flow.ask({ kind: "instructions", onDone: refresh, projectId, text });
        }}
        saved={setup.instructions}
      />
      <KnowledgeSection
        files={setup.knowledge}
        onRemove={(path) => {
          flow.ask({ kind: "remove-file", onDone: refresh, path, projectId });
        }}
        projectId={projectId}
      />
      <SourceControlSection projectId={projectId} />
      <LinksSection projectId={projectId} workspaceId={workspaceId} />
      <GuardSection guard={setup.guard} projectId={projectId} />
      <CliOnly
        className="px-[var(--shell-header-pad-x)] py-4"
        command={`maia project show ${projectId}`}
        missing="Attaching a checkout and archiving are not in the browser yet: the Node offers no operation a paired browser may call for them."
      />
      <FlowDialog controls={flow} label="Project change" />
    </div>
  );
};
