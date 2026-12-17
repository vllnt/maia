----------------------------- MODULE CodexTurn -----------------------------
(***************************************************************************)
(* How one Codex turn ends, as `turnSettled` in ../session.ts decides it.  *)
(*                                                                         *)
(* `Bug` replays a past defect so the check can be seen to fail:           *)
(*   "interruptIgnored"  360622b5f^ `firstEnd` never raced `stopped`.      *)
(*   "retryWhileHeld"    bea029ff8^ a retry window ran while a request     *)
(*                       waited on a person.                               *)
(*   "definiteOnRefusal" 46191393e^ a refused credential failed the turn   *)
(*                       at once, before Codex confirmed it stopped.       *)
(*   "definiteOnDeath"   e32baa7e8^ a Codex that died in the stop window   *)
(*                       read as Codex confirming the declared failure.    *)
(***************************************************************************)
EXTENDS Integers

CONSTANTS RetryWindow, StopWindow, MaxTime, Bug

ASSUME Bug \in {"none", "interruptIgnored", "retryWhileHeld",
                "definiteOnRefusal", "definiteOnDeath"}

VARIABLES
  now,           \* Clock.currentTimeMillis, in ticks
  codex,         \* "running", "ended" (sent turn/completed) or "dead" (channel or process failed)
  held,          \* TurnState.held
  retried,       \* TurnState.retried
  retryFrom,     \* when TurnState.retrying was done: the running retry window's start
  declared,      \* TurnState.declared: "none", "credential" or "retry"
  heldAtDeclare,
  stopped,       \* TurnState.stopped
  stoppedAt,
  maia,          \* turnSettled's branch: "racing", "stopDeclared", "stopAsked" or "done"
  stopUntil,     \* TurnState.stopUntil, -1 while unset
  outcome,
  workerStopped  \* stopExpired ended the channel and called context.stopWorker

vars == <<now, codex, held, retried, retryFrom, declared, heldAtDeclare,
          stopped, stoppedAt, maia, stopUntil, outcome, workerStopped>>

Live == outcome = "none"
InWindow == maia \in {"stopDeclared", "stopAsked"}

TypeOK ==
  /\ now \in 0..MaxTime
  /\ codex \in {"running", "ended", "dead"}
  /\ held \in 0..1
  /\ retried \in BOOLEAN
  /\ retryFrom \in 0..MaxTime
  /\ declared \in {"none", "credential", "retry"}
  /\ heldAtDeclare \in 0..1
  /\ stopped \in BOOLEAN
  /\ stoppedAt \in 0..MaxTime
  /\ maia \in {"racing", "stopDeclared", "stopAsked", "done"}
  /\ stopUntil \in {-1} \cup 0..(MaxTime + StopWindow)
  /\ outcome \in {"none", "confirmed", "failed", "deadline_exceeded", "unknown"}
  /\ workerStopped \in BOOLEAN

Init ==
  /\ now = 0
  /\ codex = "running"
  /\ held = 0
  /\ retried = FALSE
  /\ retryFrom = 0
  /\ declared = "none"
  /\ heldAtDeclare = 0
  /\ stopped = FALSE
  /\ stoppedAt = 0
  /\ maia = "racing"
  /\ stopUntil = -1
  /\ outcome = "none"
  /\ workerStopped = FALSE

(* observeTurnRecord: any other notification calls markProgress. *)
CodexProgresses ==
  /\ Live /\ codex = "running" /\ retried
  /\ retried' = FALSE
  /\ UNCHANGED <<now, codex, held, retryFrom, declared, heldAtDeclare,
                 stopped, stoppedAt, maia, stopUntil, outcome, workerStopped>>

(* observeCodexError with willRetry: the first retry after progress starts a window. *)
CodexRetries ==
  /\ Live /\ codex = "running" /\ ~retried
  /\ held = 0 \/ Bug = "retryWhileHeld"
  /\ retried' = TRUE
  /\ retryFrom' = now
  /\ UNCHANGED <<now, codex, held, declared, heldAtDeclare, stopped,
                 stoppedAt, maia, stopUntil, outcome, workerStopped>>

(* observeCodexError with refusedCredential: Maia declares the failure. *)
CodexRefusesCredential ==
  /\ Live /\ codex = "running" /\ declared = "none"
  /\ IF Bug = "definiteOnRefusal"
       THEN /\ outcome' = "failed"
            /\ maia' = "done"
            /\ UNCHANGED <<declared, heldAtDeclare>>
       ELSE /\ declared' = "credential"
            /\ heldAtDeclare' = held
            /\ UNCHANGED <<maia, outcome>>
  /\ UNCHANGED <<now, codex, held, retried, retryFrom, stopped, stoppedAt,
                 stopUntil, workerStopped>>

(* whileHeld acquire: the request waits on a person; markProgress. *)
HoldStarts ==
  /\ Live /\ codex = "running" /\ held = 0
  /\ held' = 1
  /\ retried' = FALSE
  /\ UNCHANGED <<now, codex, retryFrom, declared, heldAtDeclare, stopped,
                 stoppedAt, maia, stopUntil, outcome, workerStopped>>

(* whileHeld release: markProgress. *)
HoldEnds ==
  /\ Live /\ held = 1
  /\ held' = 0
  /\ retried' = IF Bug = "retryWhileHeld" THEN retried ELSE FALSE
  /\ UNCHANGED <<now, codex, retryFrom, declared, heldAtDeclare, stopped,
                 stoppedAt, maia, stopUntil, outcome, workerStopped>>

(* Codex may ignore turn/interrupt forever. *)
CodexEnds ==
  /\ Live /\ codex = "running"
  /\ codex' \in {"ended", "dead"}
  /\ UNCHANGED <<now, held, retried, retryFrom, declared, heldAtDeclare,
                 stopped, stoppedAt, maia, stopUntil, outcome, workerStopped>>

(* The prompt run's `interrupt`: done(stopped), then turn/interrupt. *)
PersonInterrupts ==
  /\ Live /\ ~stopped
  /\ stopped' = TRUE
  /\ stoppedAt' = now
  /\ UNCHANGED <<now, codex, held, retried, retryFrom, declared,
                 heldAtDeclare, maia, stopUntil, outcome, workerStopped>>

(* retryDeadline. *)
RetryWindowEnds ==
  /\ Live /\ maia = "racing" /\ retried /\ declared = "none"
  /\ now >= retryFrom + RetryWindow
  /\ declared' = "retry"
  /\ heldAtDeclare' = held
  /\ UNCHANGED <<now, codex, held, retried, retryFrom, stopped, stoppedAt,
                 maia, stopUntil, outcome, workerStopped>>

(* stopWindowLeft. *)
OpenWindow ==
  stopUntil' = IF stopUntil = -1 THEN now + StopWindow ELSE stopUntil

(* firstEnd won by `settled`. *)
MaiaSeesSettled ==
  /\ Live /\ maia = "racing" /\ codex # "running"
  /\ outcome' = IF codex = "ended" THEN "confirmed" ELSE "unknown"
  /\ maia' = "done"
  /\ UNCHANGED <<now, codex, held, retried, retryFrom, declared,
                 heldAtDeclare, stopped, stoppedAt, stopUntil, workerStopped>>

(* firstEnd won by `declared`: send turn/interrupt, then stopDeclared. *)
MaiaSeesDeclared ==
  /\ Live /\ maia = "racing" /\ declared # "none"
  /\ maia' = "stopDeclared"
  /\ OpenWindow
  /\ UNCHANGED <<now, codex, held, retried, retryFrom, declared,
                 heldAtDeclare, stopped, stoppedAt, outcome, workerStopped>>

(* firstEnd won by `stopped`: stopAsked. *)
MaiaSeesStop ==
  /\ Live /\ maia = "racing" /\ stopped /\ Bug # "interruptIgnored"
  /\ maia' = "stopAsked"
  /\ OpenWindow
  /\ UNCHANGED <<now, codex, held, retried, retryFrom, declared,
                 heldAtDeclare, stopped, stoppedAt, outcome, workerStopped>>

(* settledInWindow. *)
WindowSeesEnd ==
  /\ Live /\ InWindow /\ codex # "running" /\ now < stopUntil
  /\ \/ maia = "stopAsked" /\ outcome' = IF codex = "ended" THEN "confirmed" ELSE "unknown"
     \/ maia = "stopDeclared" /\ codex = "ended" /\ outcome' \in {"confirmed", "failed"}
     \/ maia = "stopDeclared" /\ codex = "dead"
          /\ outcome' = IF Bug = "definiteOnDeath" THEN "failed" ELSE "unknown"
  /\ maia' = "done"
  /\ UNCHANGED <<now, codex, held, retried, retryFrom, declared,
                 heldAtDeclare, stopped, stoppedAt, stopUntil, workerStopped>>

(* stopExpired. *)
WindowEnds ==
  /\ Live /\ InWindow /\ now >= stopUntil
  /\ outcome' = "deadline_exceeded"
  /\ workerStopped' = stopped
  /\ maia' = "done"
  /\ UNCHANGED <<now, codex, held, retried, retryFrom, declared,
                 heldAtDeclare, stopped, stoppedAt, stopUntil>>

ReactionPending ==
  /\ Live
  /\ \/ maia = "racing" /\ codex # "running"
     \/ maia = "racing" /\ declared # "none"
     \/ maia = "racing" /\ stopped /\ Bug # "interruptIgnored"
     \/ maia = "racing" /\ retried /\ declared = "none"
          /\ now >= retryFrom + RetryWindow
     \/ InWindow /\ (codex # "running" \/ now >= stopUntil)

Tick ==
  /\ now < MaxTime /\ ~ReactionPending
  /\ now' = now + 1
  /\ UNCHANGED <<codex, held, retried, retryFrom, declared, heldAtDeclare,
                 stopped, stoppedAt, maia, stopUntil, outcome, workerStopped>>

Finished ==
  /\ now = MaxTime /\ ~ReactionPending
  /\ UNCHANGED vars

Next ==
  \/ CodexProgresses \/ CodexRetries \/ CodexRefusesCredential
  \/ HoldStarts \/ HoldEnds \/ CodexEnds \/ PersonInterrupts
  \/ RetryWindowEnds \/ MaiaSeesSettled \/ MaiaSeesDeclared \/ MaiaSeesStop
  \/ WindowSeesEnd \/ WindowEnds \/ Tick \/ Finished

Spec == Init /\ [][Next]_vars

InterruptAnswered == (stopped /\ now > stoppedAt + StopWindow) => outcome # "none"

WorkerGoneOnForcedStop == (outcome = "deadline_exceeded" /\ stopped) => workerStopped

NoRetryFailureWhileHeld == declared = "retry" => heldAtDeclare = 0

DefiniteNeedsConfirmation == outcome = "failed" => codex = "ended"
=============================================================================
