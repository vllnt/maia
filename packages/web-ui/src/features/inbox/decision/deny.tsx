import { useId, useState } from "react";

/** A denial, with the reason the person wrote, if any; a request and a bot's proposal take it alike. */
export type Denial = { readonly decision: "deny"; readonly reason?: string };

/** A denial, with the reason when the person wrote one: a blank reason is none. */
export const denial = (reason: string): Denial => {
  const written = reason.trim();
  return written === ""
    ? { decision: "deny" }
    : { decision: "deny", reason: written };
};

/** Who decided, in the words of the screen: the Node itself, the person at this Node, or another principal by its ID. */
export const decidedBy = (actorId: string): string => {
  if (actorId === "node") return "The Node";
  return actorId === "actor_local_user" ? "You" : actorId;
};

/** Decline, with an optional reason the Node records with the decision. */
export const DenyForm = ({
  busy,
  onChoose,
}: {
  readonly busy: boolean;
  readonly onChoose: (decision: Denial) => void;
}) => {
  const id = useId();
  const [reason, setReason] = useState("");
  return (
    <form
      className="inbox-form"
      onSubmit={(event) => {
        event.preventDefault();
        onChoose(denial(reason));
      }}
    >
      <div className="inbox-field">
        <label htmlFor={id}>Reason for declining (optional)</label>
        <input
          id={id}
          onChange={(event) => {
            setReason(event.currentTarget.value);
          }}
          type="text"
          value={reason}
        />
      </div>
      <div className="inbox-actions">
        <button disabled={busy} type="submit">
          Decline
        </button>
      </div>
    </form>
  );
};
