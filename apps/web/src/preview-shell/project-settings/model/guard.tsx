import { cn } from "@vllnt/ui";

import { CliOnly } from "../../node-flow";

import type { ProjectGuard } from "./model";
import { META, Section } from "./parts";
import {
  coordinatorGrantLabelOf,
  GUARD_LIMIT_KEYS,
  guardLimitLabelOf,
} from "./rules";

/**
 * The Project's guard as the Node holds it: the four Session limits and
 * what the coordinator may do with pending approvals. The browser cannot
 * change it yet, so the section names the CLI line that does.
 */
export const GuardSection = ({
  guard,
  projectId,
}: {
  readonly guard: ProjectGuard;
  readonly projectId: string;
}) => (
  <Section id="project-guard" title="Guard">
    <p className={META}>
      Limits on the Sessions in this Project and their children.
    </p>
    <dl className="flex flex-col gap-y-1">
      {GUARD_LIMIT_KEYS.map((key) => (
        <div className="flex items-center gap-x-2" key={key}>
          <dt className={cn(META, "flex-1")}>{guardLimitLabelOf(key)}</dt>
          <dd className={cn(META, "tabular-nums")}>{guard.limits[key]}</dd>
        </div>
      ))}
      <div className="flex items-center gap-x-2">
        <dt className={cn(META, "flex-1")}>
          Pending approvals, for the coordinator
        </dt>
        <dd className={META}>{coordinatorGrantLabelOf(guard.coordinator)}</dd>
      </div>
    </dl>
    <CliOnly
      command={`maia project guard set ${projectId} --expected-revision <revision> …`}
      missing="Changing the guard is not in the browser yet: the Node does not offer its preview to a paired browser."
    />
  </Section>
);
