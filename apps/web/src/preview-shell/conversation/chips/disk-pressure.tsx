import { cn } from "@vllnt/ui";
import { Gauge, X } from "lucide-react";

import { TONE_TEXT, WARNING_SURFACE } from "../../settings";
import { useDismissDisk, useFleetHealth } from "../../settings/machines";

/** The disk of the Node that supplied this conversation. Dismissal lasts for its current incident. */
export const DiskPressure = ({ nodeKey }: { readonly nodeKey: string }) => {
  const fleet = useFleetHealth();
  const dismiss = useDismissDisk();
  const host = fleet?.hosts.find(({ id }) => id === nodeKey);
  const incident = fleet?.diskIncidents.get(nodeKey);
  if (
    host?.health === undefined ||
    incident === undefined ||
    incident.dismissed
  )
    return null;
  const free = host.health.diskFreeGib;
  return (
    <div
      className={cn(
        "mb-[var(--shell-composer-gap)] flex items-center gap-2 rounded-[var(--radius-control)] px-2 text-[length:var(--shell-fs-row)] text-[oklch(var(--shell-text-primary))]",
        WARNING_SURFACE,
      )}
    >
      <Gauge
        aria-hidden="true"
        className={cn("size-4 shrink-0", TONE_TEXT["needs-you"])}
      />
      <p className="min-w-0 flex-1 break-words py-1" role="status">
        {host.name}{" "}
        {incident.level === "warn"
          ? "is almost out of disk space"
          : "is low on disk space"}
        {free === undefined ? null : ` · ${free.toFixed(1)} GiB free`}
      </p>
      <button
        aria-label="Dismiss disk space notice"
        className="grid size-11 shrink-0 place-items-center rounded-[var(--radius-control)] hover:bg-[oklch(var(--shell-row-hover))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))] min-[1100px]:size-7"
        onClick={() => {
          dismiss?.(nodeKey, incident.at);
        }}
        type="button"
      >
        <X aria-hidden="true" className="size-4" />
      </button>
    </div>
  );
};
