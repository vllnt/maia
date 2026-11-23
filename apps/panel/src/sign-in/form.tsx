import { useId, useState } from "react";

/**
 * The field a page without a session asks for the sign-in link or its code.
 * Submitting hands the pasted text to `onSubmit` and clears the field; the
 * text is never put in the address, because the form takes over the submit and
 * the field has no name a native submit could send. `errorId` names the
 * element that says why the Node refused the last paste: its presence marks the
 * field invalid.
 */
export const SignInForm = ({
  errorId,
  onSubmit,
}: {
  readonly errorId?: string;
  readonly onSubmit: (pasted: string) => void;
}) => {
  const [pasted, setPasted] = useState("");
  const fieldId = useId();
  return (
    <form
      className="sign-in-form"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(pasted);
        setPasted("");
      }}
    >
      <p>
        Paste the sign-in link that <code>maia panel open</code> printed.
      </p>
      <label htmlFor={fieldId}>Sign-in link or code</label>
      <input
        aria-describedby={errorId}
        aria-invalid={errorId === undefined ? undefined : true}
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        id={fieldId}
        onChange={(event) => {
          setPasted(event.target.value);
        }}
        required
        spellCheck={false}
        type="text"
        value={pasted}
      />
      <button type="submit">Sign in</button>
    </form>
  );
};
