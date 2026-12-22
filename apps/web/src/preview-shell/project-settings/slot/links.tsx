"use client";

import { useState } from "react";

import { cn } from "@vllnt/ui";
import { Folder, GitBranch, X } from "lucide-react";

import { CliOnly, FlowDialog, FlowOutcome } from "../../node-flow";
import type {
  LinkHolder,
  LinkRequest,
  LinkScope,
  ProjectLinks,
} from "../model";
import { BUTTON, ICON_BUTTON, META, NAME, Section } from "../model";

import { AddFolder, AddRepo } from "./link-add";
import { foldersByMachine, machineLabelOf, reposOf } from "./links-rules";
import { projectLinkChange, useLinksReader } from "./slot";

type Ask = (request: Omit<LinkRequest, "onDone" | keyof LinkScope>) => void;

const ICON = "h-3.5 w-3.5 shrink-0 text-[oklch(var(--shell-text-muted))]";
const ROW =
  "flex min-h-9 items-center gap-x-2 rounded-[var(--shell-rail-row-radius)] px-1 hover:bg-[oklch(var(--shell-row-hover))]";
const GROUP =
  "text-[length:var(--shell-fs-meta)] font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-secondary))]";

/**
 * Unlink, on the machine whose Node holds the link. Beside other machines'
 * links to the same repository, the button names its machine.
 */
const Unlink = ({
  ask,
  holder,
  links,
  name,
  named = false,
}: {
  readonly ask: Ask;
  readonly holder: LinkHolder;
  readonly links: ProjectLinks;
  readonly name: string;
  readonly named?: boolean;
}) => {
  const machine = machineLabelOf(links.machines, holder.node);
  return (
    <button
      aria-label={`Unlink ${name} on ${machine}…`}
      className={named ? cn(BUTTON, "max-w-32") : ICON_BUTTON}
      onClick={() => {
        ask({
          change: {
            expectedRevision: holder.revision,
            kind: "unlink",
            linkId: holder.linkId,
          },
          machine: { key: holder.node, label: machine },
        });
      }}
      title={`Unlink on ${machine}`}
      type="button"
    >
      <X
        aria-hidden="true"
        className="h-3.5 w-3.5 shrink-0"
        strokeWidth={1.5}
      />
      {named ? <span className="truncate">{machine}</span> : null}
    </button>
  );
};

/** Every linked repository, with the machines whose Nodes hold it. */
const Repos = ({
  ask,
  links,
}: {
  readonly ask: Ask;
  readonly links: ProjectLinks;
}) => {
  const repos = reposOf(links.tags);
  if (repos.length === 0) return <p className={META}>No linked repository.</p>;
  return (
    <ul aria-label="Linked repositories" className="flex flex-col">
      {repos.map((repo) => (
        <li className={ROW} key={repo.key}>
          <GitBranch aria-hidden="true" className={ICON} strokeWidth={1.5} />
          <span className="min-w-0 flex-1">
            <span className={cn(NAME, "block")} title={repo.repository}>
              {repo.repository}
            </span>
            <span className={cn(META, "block truncate")}>
              {`${repo.host} · ${repo.holders.map(({ node }) => machineLabelOf(links.machines, node)).join(", ")}`}
            </span>
          </span>
          <span className="flex shrink-0 flex-wrap justify-end gap-1">
            {repo.holders.map((holder) => (
              <Unlink
                ask={ask}
                holder={holder}
                key={holder.node}
                links={links}
                name={repo.repository}
                named={repo.holders.length > 1}
              />
            ))}
          </span>
        </li>
      ))}
    </ul>
  );
};

/** The linked folders, one group per machine. */
const Folders = ({
  ask,
  links,
}: {
  readonly ask: Ask;
  readonly links: ProjectLinks;
}) => {
  const groups = foldersByMachine(links.tags, links.machines);
  if (groups.length === 0) return <p className={META}>No linked folder.</p>;
  return (
    <div className="flex flex-col gap-y-2">
      {groups.map(({ folders, machine }) => (
        <div key={machine.key}>
          <h4 className={GROUP}>{machine.label}</h4>
          <ul
            aria-label={`Folders on ${machine.label}`}
            className="flex flex-col"
          >
            {folders.map((folder) => (
              <li className={ROW} key={folder.key}>
                <Folder aria-hidden="true" className={ICON} strokeWidth={1.5} />
                <span className="min-w-0 flex-1">
                  <span className={cn(NAME, "block")} title={folder.path}>
                    {folder.label ?? folder.path}
                  </span>
                  {folder.label === undefined ? null : (
                    <span
                      className={cn(META, "block truncate")}
                      title={folder.path}
                    >
                      {folder.path}
                    </span>
                  )}
                </span>
                <Unlink
                  ask={ask}
                  holder={folder.holder}
                  links={links}
                  name={folder.path}
                />
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
};

type Adding = "folder" | "none" | "repo";

/** The links as read, the two add forms, and the machines that did not answer. */
const Body = ({
  ask,
  links,
  scope,
}: {
  readonly ask: Ask;
  readonly links: ProjectLinks;
  readonly scope: LinkScope;
}) => {
  const [adding, setAdding] = useState<Adding>("none");
  const toggle = (next: Adding) => {
    setAdding(adding === next ? "none" : next);
  };
  const [own] = links.machines;
  return (
    <>
      <Repos ask={ask} links={links} />
      <Folders ask={ask} links={links} />
      {links.unread.length === 0 ? null : (
        <p className={META} role="status">
          {`Not read now: ${links.unread.join(", ")}.`}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          aria-expanded={adding === "repo"}
          className={BUTTON}
          onClick={() => {
            toggle("repo");
          }}
          type="button"
        >
          Add repository
        </button>
        <button
          aria-expanded={adding === "folder"}
          className={BUTTON}
          onClick={() => {
            toggle("folder");
          }}
          type="button"
        >
          Add folder
        </button>
      </div>
      {adding === "repo" && own !== undefined ? (
        <AddRepo
          command={`maia project link --project ${scope.projectId} --container ${scope.workspaceId} --repo <host>/<owner>/<name>`}
          onLink={(target) => {
            ask({ change: { kind: "link", target }, machine: own });
          }}
          tags={links.tags}
        />
      ) : null}
      {adding === "folder" ? (
        <AddFolder
          machines={links.machines}
          onLink={(machine, target) => {
            ask({ change: { kind: "link", target }, machine });
          }}
        />
      ) : null}
    </>
  );
};

/** The links read, once the page knows the Project's Workspace. */
const Read = ({ scope }: { readonly scope: LinkScope }) => {
  const read = useLinksReader().useLinks(scope);
  const flow = projectLinkChange.useChange();
  if (read.status === "loading")
    return <p className={META}>Reading the Project&apos;s links…</p>;
  if (read.status === "failed")
    return (
      <p className={META} role="alert">
        {read.text}
      </p>
    );
  return (
    <>
      <FlowOutcome state={flow.state} />
      <Body
        ask={(request) => {
          flow.ask({ ...request, ...scope, onDone: read.refresh });
        }}
        links={read.links}
        scope={scope}
      />
      <FlowDialog controls={flow} label="Link change" />
    </>
  );
};

/**
 * The Project's links: repositories on a code host and folders on each
 * machine, read from every Node the page reaches and merged here, the
 * folders grouped by machine. Each link lives on one Node, which changes it
 * through its preview, the person's confirmation and its receipt; a folder
 * needs its own machine's Node to find it. A link grants no access by itself.
 */
export const LinksSection = ({ projectId, workspaceId }: LinkScope) => (
  <Section id="project-links" title="Links">
    {workspaceId.startsWith("container_") ? (
      <Read scope={{ projectId, workspaceId }} />
    ) : (
      <CliOnly
        command={`maia project links list --project ${projectId} --container <container-id>`}
        missing="The page does not know which Workspace holds this Project, so it cannot read its links."
      />
    )}
  </Section>
);
