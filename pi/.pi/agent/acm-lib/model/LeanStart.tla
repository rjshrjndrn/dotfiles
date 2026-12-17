---- MODULE LeanStart ----
(***************************************************************************)
(* Design model of the lean session start. The first request declares     *)
(* only the core tools, acm_recall and tool_search. All other tools are    *)
(* deferred. The ACM prune prompt tells the model to call acm_map, acm_pin *)
(* and acm_slide, so startPrune() must declare them before the prompt.    *)
(*                                                                         *)
(* Facts from the code (verify on pi updates):                             *)
(*  - setActiveTools adds a tool delta to the transcript before the next   *)
(*    request. The first request (the cached head) does not change.        *)
(*    (pi docs/extensions.md:2684)                                         *)
(*  - startPrune() has 3 callers: /acm-prune, the turn_end threshold and   *)
(*    session_before_compact. The last 2 can fire in the middle of a run.  *)
(*  - The prune gate stays open until the slide or agent_settled. A failed *)
(*    prune re-arms the trigger (acm.ts agent_settled handler).            *)
(*  - /reload or resume can restore the tools or reset them to the start   *)
(*    set.                                                                 *)
(*                                                                         *)
(* Variant:                                                                *)
(*   "none"     do not declare the prune tools                             *)
(*   "always"   call setActiveTools on each prune                          *)
(*   "cleanup"  declare missing tools, remove them after the slide         *)
(*   "missing"  declare only missing tools, never remove (the design)      *)
(***************************************************************************)
EXTENDS Integers

CONSTANTS Variant, MaxRuns, MaxReloads

Lean  == {"core", "recall", "search"}
Prune == {"map", "pin", "slide"}
Other == {"x"}  \* a tool that tool_search loads

(* --algorithm LeanStart
variables
  active = Lean,       \* declared tools
  gate = FALSE,        \* acmState.pruneGate is open
  queued = FALSE,      \* the prune prompt waits for the next request
  head = {},           \* declared tools at the first request
  pruneEarly = FALSE,  \* a prune started before the first request
  reqs = 0,
  failed = 0,          \* prune requests without the prune tools
  needless = 0,        \* setActiveTools calls that change nothing
  removed = 0,         \* tools that our code removed (delta flap)
  reloads = 0,
  runs = 0;

define
  TypeOK ==
    /\ active \subseteq Lean \cup Prune \cup Other
    /\ gate \in BOOLEAN /\ queued \in BOOLEAN
    /\ runs \in 0..MaxRuns /\ reloads \in 0..MaxReloads

  \* The cached head is the lean set, unless the user prunes before "hi".
  HeadLean == (reqs > 0 /\ ~pruneEarly) => head = Lean

  \* Each prune prompt reaches a request that declares the prune tools.
  PruneReachable == failed = 0

  \* No tool delta that changes nothing (keeps the prompt cache).
  NoNeedlessSet == needless = 0

  \* Our code never removes a tool (no add/remove delta flap).
  NoRemove == removed = 0

  \* tool_search stays declared, so every deferred tool is reachable.
  SearchReachable == "search" \in active
end define;

macro StartPrune() begin
  if ~gate then
    gate := TRUE;
    if Variant \in {"missing", "cleanup"} then
      if ~(Prune \subseteq active) then active := active \cup Prune; end if;
    elsif Variant = "always" then
      if Prune \subseteq active then needless := needless + 1; end if;
      active := active \cup Prune;
    end if;
    queued := TRUE;
    if reqs = 0 then pruneEarly := TRUE; end if;
  end if;
end macro;

macro Request() begin
  if reqs = 0 then head := active; end if;
  reqs := reqs + 1;
  if queued then
    queued := FALSE;
    if Prune \subseteq active then
      gate := FALSE;  \* the slide closes the gate
      if Variant = "cleanup" then
        active := active \ Prune;
        removed := removed + 3;
      end if;
    else
      failed := failed + 1;
    end if;
  end if;
end macro;

begin
Runs:
  while runs < MaxRuns do
    either
      skip;
    or
      StartPrune();  \* /acm-prune before the run
    or
      if reloads < MaxReloads then
        reloads := reloads + 1;
        either skip; or active := Lean; end either;
      end if;
    end either;
Req1:
    Request();
Mid:
    either
      skip;
    or
      active := active \cup Other;
    or
      StartPrune();  \* turn_end threshold or session_before_compact
    end either;
Req2:
    Request();
RunEnd:
    if gate /\ ~queued then gate := FALSE; end if;  \* agent_settled
    runs := runs + 1;
  end while;
end algorithm *)
\* BEGIN TRANSLATION (chksum(pcal) = "4e91abdc" /\ chksum(tla) = "6e2c61df")
VARIABLES pc, active, gate, queued, head, pruneEarly, reqs, failed, needless, 
          removed, reloads, runs

(* define statement *)
TypeOK ==
  /\ active \subseteq Lean \cup Prune \cup Other
  /\ gate \in BOOLEAN /\ queued \in BOOLEAN
  /\ runs \in 0..MaxRuns /\ reloads \in 0..MaxReloads


HeadLean == (reqs > 0 /\ ~pruneEarly) => head = Lean


PruneReachable == failed = 0


NoNeedlessSet == needless = 0


NoRemove == removed = 0


SearchReachable == "search" \in active


vars == << pc, active, gate, queued, head, pruneEarly, reqs, failed, needless, 
           removed, reloads, runs >>

Init == (* Global variables *)
        /\ active = Lean
        /\ gate = FALSE
        /\ queued = FALSE
        /\ head = {}
        /\ pruneEarly = FALSE
        /\ reqs = 0
        /\ failed = 0
        /\ needless = 0
        /\ removed = 0
        /\ reloads = 0
        /\ runs = 0
        /\ pc = "Runs"

Runs == /\ pc = "Runs"
        /\ IF runs < MaxRuns
              THEN /\ \/ /\ TRUE
                         /\ UNCHANGED <<active, gate, queued, pruneEarly, needless, reloads>>
                      \/ /\ IF ~gate
                               THEN /\ gate' = TRUE
                                    /\ IF Variant \in {"missing", "cleanup"}
                                          THEN /\ IF ~(Prune \subseteq active)
                                                     THEN /\ active' = (active \cup Prune)
                                                     ELSE /\ TRUE
                                                          /\ UNCHANGED active
                                               /\ UNCHANGED needless
                                          ELSE /\ IF Variant = "always"
                                                     THEN /\ IF Prune \subseteq active
                                                                THEN /\ needless' = needless + 1
                                                                ELSE /\ TRUE
                                                                     /\ UNCHANGED needless
                                                          /\ active' = (active \cup Prune)
                                                     ELSE /\ TRUE
                                                          /\ UNCHANGED << active, 
                                                                          needless >>
                                    /\ queued' = TRUE
                                    /\ IF reqs = 0
                                          THEN /\ pruneEarly' = TRUE
                                          ELSE /\ TRUE
                                               /\ UNCHANGED pruneEarly
                               ELSE /\ TRUE
                                    /\ UNCHANGED << active, gate, queued, 
                                                    pruneEarly, needless >>
                         /\ UNCHANGED reloads
                      \/ /\ IF reloads < MaxReloads
                               THEN /\ reloads' = reloads + 1
                                    /\ \/ /\ TRUE
                                          /\ UNCHANGED active
                                       \/ /\ active' = Lean
                               ELSE /\ TRUE
                                    /\ UNCHANGED << active, reloads >>
                         /\ UNCHANGED <<gate, queued, pruneEarly, needless>>
                   /\ pc' = "Req1"
              ELSE /\ pc' = "Done"
                   /\ UNCHANGED << active, gate, queued, pruneEarly, needless, 
                                   reloads >>
        /\ UNCHANGED << head, reqs, failed, removed, runs >>

Req1 == /\ pc = "Req1"
        /\ IF reqs = 0
              THEN /\ head' = active
              ELSE /\ TRUE
                   /\ head' = head
        /\ reqs' = reqs + 1
        /\ IF queued
              THEN /\ queued' = FALSE
                   /\ IF Prune \subseteq active
                         THEN /\ gate' = FALSE
                              /\ IF Variant = "cleanup"
                                    THEN /\ active' = active \ Prune
                                         /\ removed' = removed + 3
                                    ELSE /\ TRUE
                                         /\ UNCHANGED << active, removed >>
                              /\ UNCHANGED failed
                         ELSE /\ failed' = failed + 1
                              /\ UNCHANGED << active, gate, removed >>
              ELSE /\ TRUE
                   /\ UNCHANGED << active, gate, queued, failed, removed >>
        /\ pc' = "Mid"
        /\ UNCHANGED << pruneEarly, needless, reloads, runs >>

Mid == /\ pc = "Mid"
       /\ \/ /\ TRUE
             /\ UNCHANGED <<active, gate, queued, pruneEarly, needless>>
          \/ /\ active' = (active \cup Other)
             /\ UNCHANGED <<gate, queued, pruneEarly, needless>>
          \/ /\ IF ~gate
                   THEN /\ gate' = TRUE
                        /\ IF Variant \in {"missing", "cleanup"}
                              THEN /\ IF ~(Prune \subseteq active)
                                         THEN /\ active' = (active \cup Prune)
                                         ELSE /\ TRUE
                                              /\ UNCHANGED active
                                   /\ UNCHANGED needless
                              ELSE /\ IF Variant = "always"
                                         THEN /\ IF Prune \subseteq active
                                                    THEN /\ needless' = needless + 1
                                                    ELSE /\ TRUE
                                                         /\ UNCHANGED needless
                                              /\ active' = (active \cup Prune)
                                         ELSE /\ TRUE
                                              /\ UNCHANGED << active, needless >>
                        /\ queued' = TRUE
                        /\ IF reqs = 0
                              THEN /\ pruneEarly' = TRUE
                              ELSE /\ TRUE
                                   /\ UNCHANGED pruneEarly
                   ELSE /\ TRUE
                        /\ UNCHANGED << active, gate, queued, pruneEarly, 
                                        needless >>
       /\ pc' = "Req2"
       /\ UNCHANGED << head, reqs, failed, removed, reloads, runs >>

Req2 == /\ pc = "Req2"
        /\ IF reqs = 0
              THEN /\ head' = active
              ELSE /\ TRUE
                   /\ head' = head
        /\ reqs' = reqs + 1
        /\ IF queued
              THEN /\ queued' = FALSE
                   /\ IF Prune \subseteq active
                         THEN /\ gate' = FALSE
                              /\ IF Variant = "cleanup"
                                    THEN /\ active' = active \ Prune
                                         /\ removed' = removed + 3
                                    ELSE /\ TRUE
                                         /\ UNCHANGED << active, removed >>
                              /\ UNCHANGED failed
                         ELSE /\ failed' = failed + 1
                              /\ UNCHANGED << active, gate, removed >>
              ELSE /\ TRUE
                   /\ UNCHANGED << active, gate, queued, failed, removed >>
        /\ pc' = "RunEnd"
        /\ UNCHANGED << pruneEarly, needless, reloads, runs >>

RunEnd == /\ pc = "RunEnd"
          /\ IF gate /\ ~queued
                THEN /\ gate' = FALSE
                ELSE /\ TRUE
                     /\ gate' = gate
          /\ runs' = runs + 1
          /\ pc' = "Runs"
          /\ UNCHANGED << active, queued, head, pruneEarly, reqs, failed, 
                          needless, removed, reloads >>

(* Allow infinite stuttering to prevent deadlock on termination. *)
Terminating == pc = "Done" /\ UNCHANGED vars

Next == Runs \/ Req1 \/ Mid \/ Req2 \/ RunEnd
           \/ Terminating

Spec == Init /\ [][Next]_vars

Termination == <>(pc = "Done")

\* END TRANSLATION 
====
