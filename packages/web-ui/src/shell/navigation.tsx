import { SCREENS } from "./registry.js";
import type { ScreenId } from "./use-screen.js";

/** The screens as links. A plain click navigates in place; any other click keeps the browser's own behavior. */
export const Navigation = ({
  current,
  id,
  onChoose,
  open,
}: {
  readonly current: ScreenId;
  readonly id: string;
  readonly onChoose: (screen: ScreenId) => void;
  /** Whether the collapsed navigation of a narrow window shows. */
  readonly open: boolean;
}) => (
  <nav aria-label="Primary" className="shell-nav" data-open={open} id={id}>
    <ul>
      {SCREENS.map((screen) => (
        <li key={screen.id}>
          <a
            aria-current={current === screen.id ? "page" : undefined}
            href={`?screen=${screen.id}`}
            onClick={(event) => {
              if (
                event.button !== 0 ||
                event.altKey ||
                event.ctrlKey ||
                event.metaKey ||
                event.shiftKey
              )
                return;
              event.preventDefault();
              onChoose(screen.id);
            }}
          >
            {screen.label}
          </a>
        </li>
      ))}
    </ul>
  </nav>
);
