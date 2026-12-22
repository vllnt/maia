import { asciiBar } from "../../../ascii";
import { ExecutorIcon, executorNameOf } from "../../../executor-icon";
import { TONE_TEXT } from "../../../settings";
import { MachineDot } from "../../marks";
import type { PickerItem, PickerMachineOffer } from "../rules";

const MUTED =
  "truncate text-[length:var(--shell-fs-meta)] font-normal text-[oklch(var(--shell-text-muted))]";

/** A machine's CPU load as an ASCII bar, `CPU unknown` while the Node reports none (never 0), and the executors it has. */
const MachineFacts = ({
  machine,
}: {
  readonly machine: PickerMachineOffer;
}) => (
  <>
    <span className={`${MUTED} font-mono`}>
      {machine.loadUnknown === true ? (
        "CPU unknown"
      ) : (
        <span aria-label={`CPU ${Math.round(machine.load * 100)}%`} role="img">
          {asciiBar(machine.load)} {Math.round(machine.load * 100)}%
        </span>
      )}
    </span>
    <span className={MUTED}>
      {machine.executors.map((id) => executorNameOf(id)).join(", ")}
    </span>
  </>
);

/** An item's label, led by its executor icon or machine dot. Under it sit the reason the person cannot pick it, or a machine's load and executors. */
export const ItemLabel = ({ item }: { readonly item: PickerItem }) => (
  <>
    {item.executorId === undefined ? null : (
      <ExecutorIcon decorative executorId={item.executorId} size={14} />
    )}
    {item.machine === undefined ? null : (
      <MachineDot online={item.machine.online} />
    )}
    <span className="flex min-w-0 flex-col">
      <span className="min-w-0 truncate">{item.label}</span>
      {item.reason === undefined ? null : (
        <span className={MUTED} data-tone={item.tone}>
          {item.tone === undefined ? null : (
            <span
              aria-hidden="true"
              className={`mr-1.5 inline-block size-1.5 rounded-full bg-current align-middle ${TONE_TEXT[item.tone]}`}
            />
          )}
          {item.reason}
        </span>
      )}
      {item.machine === undefined ? null : (
        <MachineFacts machine={item.machine} />
      )}
    </span>
  </>
);
