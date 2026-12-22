import type { CodeHostAccess } from "@maiaos/protocol";
import { cn } from "@vllnt/ui";

import { ShellLink } from "../../navigation";
import { useGithubReader } from "../../project-github";
import { sectionHref } from "../../settings";
import { BUTTON, META, NAME, Section } from "../model";

/** The states the person fixes once for every Project, in Settings › Source control & issues. */
const FIXED_IN_SETTINGS: ReadonlySet<CodeHostAccess["state"]> = new Set([
  "gh_missing",
  "gh_signed_out",
  "host_authority_off",
]);

const TITLES: Readonly<Record<CodeHostAccess["state"], string>> = {
  connected: "Issues and pull requests are readable",
  ["gh_missing"]: "GitHub CLI not installed",
  ["gh_signed_out"]: "GitHub CLI signed out",
  ["host_authority_off"]: "GitHub reads are off on this Node",
  ["no_access"]: "No access to the repository",
  ["no_remote"]: "No remote",
  ["not_supported"]: "Not on a supported code host",
  ["rate_limited"]: "GitHub is rate limiting the Node",
  unavailable: "GitHub did not answer",
};

/** Where the repository lives: `owner/name` on its host, or the remote as git names it. */
const whereOf = (access: CodeHostAccess): string | undefined => {
  if (access.state === "no_remote") return undefined;
  if (access.state === "not_supported") return access.remote;
  return `${access.repository} on ${access.host}`;
};

/** The Project's binding as the Node reads it: the repository, whether its issues and pull requests are readable, and the fix. */
const Binding = ({ access }: { readonly access: CodeHostAccess }) => {
  const where = whereOf(access);
  return (
    <div className="flex flex-col gap-y-1">
      {where === undefined ? null : (
        <p className={cn(NAME, "[overflow-wrap:anywhere] whitespace-normal")}>
          {where}
        </p>
      )}
      <p className={META}>
        {TITLES[access.state]}
        {access.state === "connected"
          ? ` as ${access.viewer} (${access.permission}).`
          : "."}
      </p>
      {"reason" in access ? <p className={META}>{access.reason}</p> : null}
      {FIXED_IN_SETTINGS.has(access.state) ? (
        <ShellLink
          className={cn(BUTTON, "self-start")}
          href={sectionHref("source-control")}
        >
          Fix in Settings › Source control
        </ShellLink>
      ) : null}
    </div>
  );
};

/** The repository's access, read once the Node names the Project's Workspace. */
const Access = ({ workspaceId }: { readonly workspaceId: string }) => {
  const read = useGithubReader().useAccess(workspaceId);
  if (read.status === "loading")
    return <p className={META}>Reading the repository…</p>;
  if (read.status === "failed")
    return (
      <p className={META} role="alert">
        {read.text}
      </p>
    );
  return <Binding access={read.answer.access} />;
};

/**
 * The Project's own source-control binding, in its right panel: the remote
 * the Node detected, its `owner/name`, and whether Maia reads its issues
 * and pull requests. When the person's `gh` is missing or signed out, it
 * leads to the Workspace's Settings section, which fixes it for every Project.
 */
export const SourceControlSection = ({
  projectId,
}: {
  readonly projectId: string;
}) => {
  const workspace = useGithubReader().useWorkspace(projectId);
  return (
    <Section id="project-source-control" title="Source control">
      {workspace.status === "loading" ? (
        <p className={META}>Reading the Project&apos;s checkout…</p>
      ) : workspace.status === "failed" ? (
        <p className={META} role="alert">
          {workspace.text}
        </p>
      ) : workspace.workspaceId === undefined ? (
        <p className={META}>This Project has no ready checkout to read.</p>
      ) : (
        <Access workspaceId={workspace.workspaceId} />
      )}
    </Section>
  );
};
