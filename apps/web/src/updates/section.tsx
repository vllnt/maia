import { type ReactNode, useId } from "react";

import { cn, Heading } from "@vllnt/ui";

/** The look of a group's name: small, muted, upper case, as the sidebar's. */
export const GROUP_TITLE =
  "text-[11px] font-normal uppercase tracking-wider text-muted-foreground";

/** One part of a Node's page: a hairline above it and a quiet name, which labels it for a screen reader. */
export const Section = ({
  children,
  title,
}: {
  readonly children: ReactNode;
  readonly title: string;
}) => {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className="space-y-2 border-t border-border pt-3"
    >
      <Heading className={cn(GROUP_TITLE, "font-mono")} id={id} level={4}>
        {title}
      </Heading>
      {children}
    </section>
  );
};
