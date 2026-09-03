import { Link } from "@vllnt/ui";

import { foundationStages } from "@/lib/content-catalog";

export const FoundationPipeline = () => (
  <ol aria-label="Foundation chain" className="foundation-pipeline">
    {foundationStages.map((stage, index) => (
      <li className="foundation-pipeline__stage" key={stage.name}>
        <span className="foundation-pipeline__number">
          {String(index + 1).padStart(2, "0")}
        </span>
        <div className="flex flex-col gap-y-1">
          <Link className="font-mono text-sm font-semibold" href={stage.href}>
            {stage.name}
          </Link>
          <p className="text-sm text-muted-foreground">{stage.summary}</p>
        </div>
      </li>
    ))}
  </ol>
);
