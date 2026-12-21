import { useMemo } from "react";

import type { Effect, Option } from "effect";

import type { Fault } from "../../../connection";
import { type LiveSource, useLiveSource } from "../../../host";
import type { PickerOffer } from "../../../preview-shell/conversation/picker";
import { hostSource, pickerLoadOf } from "../../machines";
import { makePickerSource, withThisMachineLoad } from "../../picker";

import { answerOf, readingWhen } from "./follow";

type HostRead = Effect.Success<typeof hostSource.read>;

/** The picker's offer at its own pace while the person stays signed in; nothing reaches the Node otherwise. */
export const offerSourceOf = (
  picker: LiveSource<PickerOffer, Fault>,
  signedIn: boolean,
): LiveSource<Option.Option<PickerOffer>, Fault> =>
  readingWhen(picker, signedIn);

/** This machine's host read (every 5 seconds while the page shows) while the offer lists machines; nothing otherwise. */
export const loadSourceOf = (
  wanted: boolean,
): LiveSource<Option.Option<HostRead>, Fault> =>
  readingWhen(hostSource, wanted);

/** This machine's CPU load for the picker's machine segment; unknown until the host read answers. */
const usePickerLoad = (wanted: boolean) => {
  const source = useMemo(() => loadSourceOf(wanted), [wanted]);
  return pickerLoadOf(answerOf(useLiveSource(source))?.status);
};

/**
 * What the picker offers, from the Node every 60 seconds while the person
 * stays signed in: accounts, models, efforts, permissions and machines. None
 * before the first answer, so the picker keeps the snapshot's offer.
 */
export const usePickerOffer = (signedIn: boolean) => {
  const picker = useMemo(() => makePickerSource(), []);
  const source = useMemo(
    () => offerSourceOf(picker, signedIn),
    [picker, signedIn],
  );
  const offer = answerOf(useLiveSource(source));
  const load = usePickerLoad(offer?.machines !== undefined);
  return offer === undefined ? undefined : withThisMachineLoad(offer, load);
};
