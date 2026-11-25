import type { BrowserPermission } from "./browser.js";
import { usePermission } from "./use-permission.js";

/**
 * What the Inbox says of notifications for a browser permission: a button to
 * turn them on while the person has not chosen, where to turn them on after
 * they refused, and nothing when they are on or the browser has none.
 */
export const PromptView = ({
  onTurnOn,
  permission,
}: {
  readonly onTurnOn: () => void;
  readonly permission: BrowserPermission;
}) => {
  if (permission === "default")
    return (
      <p className="inbox-notify">
        <button onClick={onTurnOn} type="button">
          Turn on notifications
        </button>
        <span className="inbox-hint">
          A notification tells you that a request waits. It never says what it
          asks.
        </span>
      </p>
    );
  if (permission === "denied")
    return (
      <p className="inbox-notify inbox-hint">
        Notifications are off in your browser&apos;s settings. Turn them on
        there to hear of a new request.
      </p>
    );
  return null;
};

/** The Inbox's notification control, driven by the browser's permission. */
export const NotificationPrompt = () => {
  const { turnOn, value } = usePermission();
  return <PromptView onTurnOn={turnOn} permission={value} />;
};
