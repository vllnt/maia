import type { ReactNode } from "react";

type SiteNoticeProperties = {
  readonly children: ReactNode;
  readonly title: string;
  readonly tone?: "note" | "warning";
};

export const SiteNotice = ({
  children,
  title,
  tone = "note",
}: SiteNoticeProperties) => (
  <aside className={`site-notice site-notice--${tone}`}>
    <p className="site-notice__title">{title}</p>
    <div className="site-notice__body">{children}</div>
  </aside>
);
