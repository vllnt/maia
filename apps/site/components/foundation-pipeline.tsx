import { foundationStages } from "@/lib/content-catalog";

export const FoundationPipeline = () => (
  <ol aria-label="Foundation chain" className="foundation-pipeline">
    {foundationStages.map((stage) => (
      <li
        className="foundation-pipeline__stage border border-border bg-card px-3 py-3"
        key={stage.name}
      >
        <p className="font-mono text-sm font-semibold">{stage.name}</p>
        <p className="text-sm text-muted-foreground">{stage.summary}</p>
      </li>
    ))}
  </ol>
);
