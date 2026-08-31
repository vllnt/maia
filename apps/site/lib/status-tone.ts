import type { StatusLabel } from "./content-catalog";

export type StatusTone = "danger" | "info" | "neutral" | "success" | "warning";

export const toneForStatus = (status: StatusLabel): StatusTone => {
  switch (status) {
    case "deprecated":
      return "info";

    case "implemented":
      return "success";

    case "planned":
      return "neutral";

    case "source-implemented candidate":
      return "warning";

    case "unsupported":
      return "danger";
  }
};
