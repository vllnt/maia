import { StatusIndicator } from "@vllnt/ui";

import { type StatusLabel, toneForStatus } from "@/lib/catalog";

type StatusBadgeProperties = {
  readonly status: StatusLabel;
};

export const StatusBadge = ({ status }: StatusBadgeProperties) => (
  <StatusIndicator
    label={status}
    showDot
    size="sm"
    tone={toneForStatus(status)}
    variant="soft"
  >
    {status}
  </StatusIndicator>
);
