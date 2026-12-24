---- MODULE AcmSlide ----
(***************************************************************************)
(* Model of the ACM slide cut. A slide keeps the entries from a cutoff     *)
(* entry on and replaces the older ones with one summary message. A cut    *)
(* between a toolCall and its toolResult sends a tool_result without its   *)
(* tool_use. The API answers 400. The cutoff is persisted, so each turn    *)
(* fails again and the session is stuck.                                   *)
(*                                                                         *)
(* Facts (verify on pi or ACM updates):                                    *)
(*  - Session 01a2a7e7 (openreplay), lines 741-744: assistant with 2       *)
(*    parallel toolCalls, then a custom "task-log" entry, then the 2       *)
(*    toolResults. The slide at line 781 persisted that custom entry as    *)
(*    cutoffEntryId. Lines 789 and 791: 400 on each request.               *)
(*  - findHybridCutoff (acm-lib/helpers.ts): each entry of type custom,    *)
(*    compaction or branch_summary and each user message is a cut point.   *)
(*    The raw cutoff comes from time and message counts, then snaps back   *)
(*    to the last cut point at or before it, else forward.                 *)
(*  - slideStart (acm-lib/context-mapping.ts): a cutoff entry without a    *)
(*    message cuts at the next message. The slide applies only when at     *)
(*    least 1 message is before the cut. alignEntryIds gives entry ids by  *)
(*    position: posIds[cut + i - 1].                                       *)
(*  - acm_slide (extensions/acm.ts): findHybridCutoff, one await           *)
(*    (getGraphSummary), then setActiveSlide and persist() with no await   *)
(*    between them. persist() appends a custom "acm-clear-state" entry     *)
(*    while the slide's own toolCall is open.                              *)
(*  - pi agent-loop.js: all results of a batch are appended after all      *)
(*    tools end, one write for each result, in call order. In sequential   *)
(*    mode a result is appended before the next call starts. The context   *)
(*    hook runs only before a request, when no call is in flight.          *)
(*  - pi-ai transform-messages.js adds a "No result provided" result for   *)
(*    a tool_use without a result. It does not remove a tool_result        *)
(*    without a tool_use.                                                  *)
(*  - 364 session branches, 39649 tool batches: custom entries between a   *)
(*    toolCall and its first result: 5562 (acm-pin 4893, acm-clear-state   *)
(*    220, task-log 2). User messages there: 0. Entries between 2 results  *)
(*    of one batch: 0 (the code permits it, so the model does too).        *)
(*    Calls that never got a result (pi was killed): 4, in 2 sessions.     *)
(*                                                                         *)
(* Actors:                                                                 *)
(*  agent  pi agent loop: user message, request, assistant with 1 or 2     *)
(*         toolCalls, one result at a time. It also runs acm_slide as a    *)
(*         tool, and it can crash between 2 writes and start again.        *)
(*  ext    another extension: appends a custom entry at any moment. Also    *)
(*         stands for ACM's own acm-pin entries.                           *)
(*                                                                         *)
(* Rules:                                                                  *)
(*  NoOrphanResult  Each tool_result in a sent context has its tool_use    *)
(*                  in the assistant message directly before the results.  *)
(*  NoOrphanUse     Each tool_use in a sent context has its result after   *)
(*                  it, or has no result at all (pi adds one).             *)
(*  HeadIsUser      A sent context starts with a user message.             *)
(*  KeptNotEmpty    A slide keeps at least 1 real message.                 *)
(*  FilterIdle      The hook filter removes nothing (new sessions).        *)
(*  AlignOK         The entry id given to each sent message is its own.    *)
(*  NoWastedCut     The cut rule refuses no cut point that is safe.        *)
(*  Recovers        (liveness, fair agent) Requests do not fail forever.   *)
(*                                                                         *)
(* CutRule:                                                                *)
(*   "custom"    each custom entry and user message (the current code)     *)
(*   "seen"      + no pair with its result at or after the cut (the plan   *)
(*               as written; a call without a result is not a pair yet)    *)
(*   "strict"    + no call without a result before the cut                 *)
(*   "inflight"  + no call in flight before the cut. In flight = no        *)
(*               result and no later user message (the design)             *)
(* Filter (context hook, after the slide cut):                             *)
(*   "none"   no filter (the current code)                                 *)
(*   "drop"   remove each result without its tool_use (the plan as         *)
(*            written; entry ids still use the old cut position)           *)
(*   "shift"  "drop", and move the cut position by the number removed      *)
(*            (the design)                                                 *)
(* StaleStart: TRUE starts from the stuck session, with the bad cutoff     *)
(*   persisted by the old code.                                            *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS CutRule, Filter, StaleStart,
          Parallel, MaxTurns, MaxBatches, MaxCustom, MaxSlides, MaxCrashes

E(k, calls, call) == [k |-> k, calls |-> calls, call |-> call]
User   == E("user", {}, 0)
Custom == E("custom", {}, 0)

\* Session 01a2a7e7: lines 736, 741, 742 (the cutoff), 743, 744, then the
\* acm_slide call 781, its acm-clear-state 782 and its result 785.
StaleBranch == << User, E("asst", {1, 2}, 0), Custom, E("res", {}, 1),
                  E("res", {}, 2), E("asst", {3}, 0), Custom, E("res", {}, 3) >>
StaleCut == 3

MaxCall == 3 + Parallel * MaxBatches

(* --algorithm AcmSlide
variables
  branch = IF StaleStart THEN StaleBranch ELSE << >>,  \* an entry id is its index
  disk = IF StaleStart THEN StaleCut ELSE 0,  \* activeSlide in the last acm-clear-state
  mem = 0,           \* getActiveSlide(): the cutoff entry, 0 = no slide
  pend = {},         \* calls of the batch in flight that have no result
  cand = 0,          \* findHybridCutoff result, held across the await
  nextCall = IF StaleStart THEN 4 ELSE 1,
  turns = 0, batches = 0, customs = 0, slides = 0, crashes = 0,
  sent = {},         \* entries of the last sent context (the summary is not in it)
  sentApplied = FALSE,  \* the last sent context had a slide cut
  sentBase = 0,      \* the cut position that alignEntryIds got
  sentDropped = 0,   \* results that the hook filter removed
  stuck = StaleStart,   \* the last request got a 400
  wasted = FALSE;    \* the cut rule refused a safe cut point

define
  N == Len(branch)
  All == {i \in 1..N : branch[i].k \in {"user", "asst", "res"}}  \* entries with a message
  HasRes(c) == \E j \in 1..N : branch[j].k = "res" /\ branch[j].call = c

  \* ---- findHybridCutoff ----
  TypeValid(k) == branch[k].k \in {"user", "custom"}
  \* A pair with the call before k and the result at or after k.
  CrossSeen(k) == \E i \in 1..(k - 1), j \in k..N :
                    branch[j].k = "res" /\ branch[j].call \in branch[i].calls
  OpenAsst(i) == \E c \in branch[i].calls : ~HasRes(c)
  UserAfter(i) == \E j \in (i + 1)..N : branch[j].k = "user"
  RuleValid(k) ==
    /\ TypeValid(k)
    /\ (CutRule \in {"seen", "strict", "inflight"}) => ~CrossSeen(k)
    /\ (CutRule = "strict") => ~(\E i \in 1..(k - 1) : OpenAsst(i))
    /\ (CutRule = "inflight") => ~(\E i \in 1..(k - 1) : OpenAsst(i) /\ ~UserAfter(i))
  \* The truth, which the code cannot see: pend.
  TruthSafe(k) == ~CrossSeen(k) /\ ~(\E i \in 1..(k - 1) : branch[i].calls \cap pend # {})
  Wasted == \E k \in 2..N : TypeValid(k) /\ TruthSafe(k) /\ ~RuleValid(k)
  \* Snap back to the last valid cut at or before raw, else forward. A
  \* result of 0 or 1 is "too short" (the code returns 0).
  SnapSet(raw) ==
    LET b == {k \in 1..N : RuleValid(k) /\ k <= raw}
        a == {k \in 1..N : RuleValid(k) /\ k > raw}
    IN IF b # {} THEN {k \in b : \A j \in b : j <= k}
       ELSE IF a # {} THEN {k \in a : \A j \in a : k <= j}
       ELSE {0}

  \* ---- context hook ----
  Pos(cut) == Cardinality({i \in All : i < cut})  \* slideStart
  Applied == mem > 0 /\ Pos(mem) > 0
  Kept == IF Applied THEN {i \in All : i >= mem} ELSE All
  Orphan(i) == branch[i].k = "res"
               /\ ~(\E j \in Kept : j < i /\ branch[i].call \in branch[j].calls)
  Ctx == IF Filter = "none" THEN Kept ELSE {i \in Kept : ~Orphan(i)}
  NDropped == Cardinality(Kept \ Ctx)
  Base == IF Filter = "shift" THEN Pos(mem) + NDropped ELSE Pos(mem)

  \* ---- API rules for a context S ----
  OnlyRes(S, a, b) == \A r \in S : (a < r /\ r < b) => branch[r].k = "res"
  OrphanResults(S) ==
    {i \in S : branch[i].k = "res"
               /\ ~(\E j \in S : j < i /\ branch[i].call \in branch[j].calls /\ OnlyRes(S, j, i))}
  OrphanUses(S) ==
    {j \in S : \E c \in branch[j].calls :
                 HasRes(c) /\ ~(\E i \in S : i > j /\ branch[i].k = "res"
                                             /\ branch[i].call = c /\ OnlyRes(S, j, i))}
  ApiOk(S) == OrphanResults(S) = {} /\ OrphanUses(S) = {}
  Rank(S, i) == Cardinality({j \in S : j <= i})

  TypeOK ==
    /\ \A i \in 1..N : /\ branch[i].k \in {"user", "asst", "res", "custom"}
                       /\ branch[i].calls \subseteq 1..MaxCall
                       /\ branch[i].call \in 0..MaxCall
    /\ mem \in 0..N /\ disk \in 0..N /\ cand \in 0..N
    /\ pend \subseteq 1..MaxCall
    /\ sent \subseteq 1..N /\ sentBase \in 0..N /\ sentDropped \in 0..N
    /\ sentApplied \in BOOLEAN /\ stuck \in BOOLEAN /\ wasted \in BOOLEAN
    /\ turns \in 0..MaxTurns /\ batches \in 0..MaxBatches /\ customs \in 0..MaxCustom
    /\ slides \in 0..MaxSlides /\ crashes \in 0..MaxCrashes

  NoOrphanResult == OrphanResults(sent) = {}
  NoOrphanUse == OrphanUses(sent) = {}
  HeadIsUser == sentApplied \/ \A i \in sent : (\A j \in sent : i <= j) => branch[i].k = "user"
  KeptNotEmpty == sentApplied => sent # {}
  FilterIdle == sentDropped = 0
  AlignOK == sentApplied => \A i \in sent : Rank(All, i) = sentBase + Rank(sent, i)
  NoWastedCut == ~wasted

  \* Reach: the design must FAIL this, or it passes because no slide cuts.
  NeverDiscards == ~sentApplied

  Recovers == <>[](~stuck)
end define;

macro Add(e) begin
  branch := Append(branch, e);
end macro;

fair process agent = "agent"
begin
Boot:  \* session_start: rehydrateState()
  mem := disk;
Idle:
  if turns < MaxTurns then
    Add(User);
    turns := turns + 1;
  else
    goto Done;
  end if;
Req:  \* context hook, then the request. A 400 ends the run.
  sent := Ctx;
  sentApplied := Applied;
  sentBase := Base;
  sentDropped := NDropped;
  if ApiOk(Ctx) then
    stuck := FALSE;
  else
    stuck := TRUE;
    goto Idle;
  end if;
Reply:
  either
    goto Idle;  \* a text reply ends the run (no pair in it, not stored)
  or
    await batches < MaxBatches;
    batches := batches + 1;
    with n \in 1..Parallel do
      Add(E("asst", nextCall..(nextCall + n - 1), 0));
      pend := nextCall..(nextCall + n - 1);
      nextCall := nextCall + n;
    end with;
  end either;
Run:
  while pend # {} do
    either  \* one toolResult is appended
      with c \in {x \in pend : \A y \in pend : x <= y} do
        Add(E("res", {}, c));
        pend := pend \ {c};
      end with;
    or  \* acm_slide: findHybridCutoff. Its own call is in pend. The raw
        \* cutoff (time and message counts) can be each index. More than one
        \* slide can run in a batch (the environment is free).
      await slides < MaxSlides;
      slides := slides + 1;
      with raw \in 2..N, k \in SnapSet(raw) do
        cand := k;
      end with;
      wasted := wasted \/ Wasted;
SlideSet:  \* after the await: setActiveSlide + persist()
      if cand > 1 then
        mem := cand;
        disk := cand;
        Add(Custom);
      end if;
      cand := 0;
    or  \* pi is killed between 2 writes; the next start rehydrates
      await crashes < MaxCrashes;
      crashes := crashes + 1;
      pend := {};
      mem := disk;
      goto Idle;
    end either;
  end while;
  goto Req;
end process;

process ext = "ext"
begin
Ext:
  while customs < MaxCustom do
    Add(Custom);
    customs := customs + 1;
  end while;
end process;
end algorithm *)
\* BEGIN TRANSLATION
VARIABLES pc, branch, disk, mem, pend, cand, nextCall, turns, batches, 
          customs, slides, crashes, sent, sentApplied, sentBase, sentDropped, 
          stuck, wasted

(* define statement *)
N == Len(branch)
All == {i \in 1..N : branch[i].k \in {"user", "asst", "res"}}
HasRes(c) == \E j \in 1..N : branch[j].k = "res" /\ branch[j].call = c


TypeValid(k) == branch[k].k \in {"user", "custom"}

CrossSeen(k) == \E i \in 1..(k - 1), j \in k..N :
                  branch[j].k = "res" /\ branch[j].call \in branch[i].calls
OpenAsst(i) == \E c \in branch[i].calls : ~HasRes(c)
UserAfter(i) == \E j \in (i + 1)..N : branch[j].k = "user"
RuleValid(k) ==
  /\ TypeValid(k)
  /\ (CutRule \in {"seen", "strict", "inflight"}) => ~CrossSeen(k)
  /\ (CutRule = "strict") => ~(\E i \in 1..(k - 1) : OpenAsst(i))
  /\ (CutRule = "inflight") => ~(\E i \in 1..(k - 1) : OpenAsst(i) /\ ~UserAfter(i))

TruthSafe(k) == ~CrossSeen(k) /\ ~(\E i \in 1..(k - 1) : branch[i].calls \cap pend # {})
Wasted == \E k \in 2..N : TypeValid(k) /\ TruthSafe(k) /\ ~RuleValid(k)


SnapSet(raw) ==
  LET b == {k \in 1..N : RuleValid(k) /\ k <= raw}
      a == {k \in 1..N : RuleValid(k) /\ k > raw}
  IN IF b # {} THEN {k \in b : \A j \in b : j <= k}
     ELSE IF a # {} THEN {k \in a : \A j \in a : k <= j}
     ELSE {0}


Pos(cut) == Cardinality({i \in All : i < cut})
Applied == mem > 0 /\ Pos(mem) > 0
Kept == IF Applied THEN {i \in All : i >= mem} ELSE All
Orphan(i) == branch[i].k = "res"
             /\ ~(\E j \in Kept : j < i /\ branch[i].call \in branch[j].calls)
Ctx == IF Filter = "none" THEN Kept ELSE {i \in Kept : ~Orphan(i)}
NDropped == Cardinality(Kept \ Ctx)
Base == IF Filter = "shift" THEN Pos(mem) + NDropped ELSE Pos(mem)


OnlyRes(S, a, b) == \A r \in S : (a < r /\ r < b) => branch[r].k = "res"
OrphanResults(S) ==
  {i \in S : branch[i].k = "res"
             /\ ~(\E j \in S : j < i /\ branch[i].call \in branch[j].calls /\ OnlyRes(S, j, i))}
OrphanUses(S) ==
  {j \in S : \E c \in branch[j].calls :
               HasRes(c) /\ ~(\E i \in S : i > j /\ branch[i].k = "res"
                                           /\ branch[i].call = c /\ OnlyRes(S, j, i))}
ApiOk(S) == OrphanResults(S) = {} /\ OrphanUses(S) = {}
Rank(S, i) == Cardinality({j \in S : j <= i})

TypeOK ==
  /\ \A i \in 1..N : /\ branch[i].k \in {"user", "asst", "res", "custom"}
                     /\ branch[i].calls \subseteq 1..MaxCall
                     /\ branch[i].call \in 0..MaxCall
  /\ mem \in 0..N /\ disk \in 0..N /\ cand \in 0..N
  /\ pend \subseteq 1..MaxCall
  /\ sent \subseteq 1..N /\ sentBase \in 0..N /\ sentDropped \in 0..N
  /\ sentApplied \in BOOLEAN /\ stuck \in BOOLEAN /\ wasted \in BOOLEAN
  /\ turns \in 0..MaxTurns /\ batches \in 0..MaxBatches /\ customs \in 0..MaxCustom
  /\ slides \in 0..MaxSlides /\ crashes \in 0..MaxCrashes

NoOrphanResult == OrphanResults(sent) = {}
NoOrphanUse == OrphanUses(sent) = {}
HeadIsUser == sentApplied \/ \A i \in sent : (\A j \in sent : i <= j) => branch[i].k = "user"
KeptNotEmpty == sentApplied => sent # {}
FilterIdle == sentDropped = 0
AlignOK == sentApplied => \A i \in sent : Rank(All, i) = sentBase + Rank(sent, i)
NoWastedCut == ~wasted


NeverDiscards == ~sentApplied

Recovers == <>[](~stuck)


vars == << pc, branch, disk, mem, pend, cand, nextCall, turns, batches, 
           customs, slides, crashes, sent, sentApplied, sentBase, sentDropped, 
           stuck, wasted >>

ProcSet == {"agent"} \cup {"ext"}

Init == (* Global variables *)
        /\ branch = IF StaleStart THEN StaleBranch ELSE << >>
        /\ disk = IF StaleStart THEN StaleCut ELSE 0
        /\ mem = 0
        /\ pend = {}
        /\ cand = 0
        /\ nextCall = IF StaleStart THEN 4 ELSE 1
        /\ turns = 0
        /\ batches = 0
        /\ customs = 0
        /\ slides = 0
        /\ crashes = 0
        /\ sent = {}
        /\ sentApplied = FALSE
        /\ sentBase = 0
        /\ sentDropped = 0
        /\ stuck = StaleStart
        /\ wasted = FALSE
        /\ pc = [self \in ProcSet |-> CASE self = "agent" -> "Boot"
                                        [] self = "ext" -> "Ext"]

Boot == /\ pc["agent"] = "Boot"
        /\ mem' = disk
        /\ pc' = [pc EXCEPT !["agent"] = "Idle"]
        /\ UNCHANGED << branch, disk, pend, cand, nextCall, turns, batches, 
                        customs, slides, crashes, sent, sentApplied, sentBase, 
                        sentDropped, stuck, wasted >>

Idle == /\ pc["agent"] = "Idle"
        /\ IF turns < MaxTurns
              THEN /\ branch' = Append(branch, User)
                   /\ turns' = turns + 1
                   /\ pc' = [pc EXCEPT !["agent"] = "Req"]
              ELSE /\ pc' = [pc EXCEPT !["agent"] = "Done"]
                   /\ UNCHANGED << branch, turns >>
        /\ UNCHANGED << disk, mem, pend, cand, nextCall, batches, customs, 
                        slides, crashes, sent, sentApplied, sentBase, 
                        sentDropped, stuck, wasted >>

Req == /\ pc["agent"] = "Req"
       /\ sent' = Ctx
       /\ sentApplied' = Applied
       /\ sentBase' = Base
       /\ sentDropped' = NDropped
       /\ IF ApiOk(Ctx)
             THEN /\ stuck' = FALSE
                  /\ pc' = [pc EXCEPT !["agent"] = "Reply"]
             ELSE /\ stuck' = TRUE
                  /\ pc' = [pc EXCEPT !["agent"] = "Idle"]
       /\ UNCHANGED << branch, disk, mem, pend, cand, nextCall, turns, batches, 
                       customs, slides, crashes, wasted >>

Reply == /\ pc["agent"] = "Reply"
         /\ \/ /\ pc' = [pc EXCEPT !["agent"] = "Idle"]
               /\ UNCHANGED <<branch, pend, nextCall, batches>>
            \/ /\ batches < MaxBatches
               /\ batches' = batches + 1
               /\ \E n \in 1..Parallel:
                    /\ branch' = Append(branch, (E("asst", nextCall..(nextCall + n - 1), 0)))
                    /\ pend' = nextCall..(nextCall + n - 1)
                    /\ nextCall' = nextCall + n
               /\ pc' = [pc EXCEPT !["agent"] = "Run"]
         /\ UNCHANGED << disk, mem, cand, turns, customs, slides, crashes, 
                         sent, sentApplied, sentBase, sentDropped, stuck, 
                         wasted >>

Run == /\ pc["agent"] = "Run"
       /\ IF pend # {}
             THEN /\ \/ /\ \E c \in {x \in pend : \A y \in pend : x <= y}:
                             /\ branch' = Append(branch, (E("res", {}, c)))
                             /\ pend' = pend \ {c}
                        /\ pc' = [pc EXCEPT !["agent"] = "Run"]
                        /\ UNCHANGED <<mem, cand, slides, crashes, wasted>>
                     \/ /\ slides < MaxSlides
                        /\ slides' = slides + 1
                        /\ \E raw \in 2..N:
                             \E k \in SnapSet(raw):
                               cand' = k
                        /\ wasted' = (wasted \/ Wasted)
                        /\ pc' = [pc EXCEPT !["agent"] = "SlideSet"]
                        /\ UNCHANGED <<branch, mem, pend, crashes>>
                     \/ /\ crashes < MaxCrashes
                        /\ crashes' = crashes + 1
                        /\ pend' = {}
                        /\ mem' = disk
                        /\ pc' = [pc EXCEPT !["agent"] = "Idle"]
                        /\ UNCHANGED <<branch, cand, slides, wasted>>
             ELSE /\ pc' = [pc EXCEPT !["agent"] = "Req"]
                  /\ UNCHANGED << branch, mem, pend, cand, slides, crashes, 
                                  wasted >>
       /\ UNCHANGED << disk, nextCall, turns, batches, customs, sent, 
                       sentApplied, sentBase, sentDropped, stuck >>

SlideSet == /\ pc["agent"] = "SlideSet"
            /\ IF cand > 1
                  THEN /\ mem' = cand
                       /\ disk' = cand
                       /\ branch' = Append(branch, Custom)
                  ELSE /\ TRUE
                       /\ UNCHANGED << branch, disk, mem >>
            /\ cand' = 0
            /\ pc' = [pc EXCEPT !["agent"] = "Run"]
            /\ UNCHANGED << pend, nextCall, turns, batches, customs, slides, 
                            crashes, sent, sentApplied, sentBase, sentDropped, 
                            stuck, wasted >>

agent == Boot \/ Idle \/ Req \/ Reply \/ Run \/ SlideSet

Ext == /\ pc["ext"] = "Ext"
       /\ IF customs < MaxCustom
             THEN /\ branch' = Append(branch, Custom)
                  /\ customs' = customs + 1
                  /\ pc' = [pc EXCEPT !["ext"] = "Ext"]
             ELSE /\ pc' = [pc EXCEPT !["ext"] = "Done"]
                  /\ UNCHANGED << branch, customs >>
       /\ UNCHANGED << disk, mem, pend, cand, nextCall, turns, batches, slides, 
                       crashes, sent, sentApplied, sentBase, sentDropped, 
                       stuck, wasted >>

ext == Ext

(* Allow infinite stuttering to prevent deadlock on termination. *)
Terminating == /\ \A self \in ProcSet: pc[self] = "Done"
               /\ UNCHANGED vars

Next == agent \/ ext
           \/ Terminating

Spec == /\ Init /\ [][Next]_vars
        /\ WF_vars(agent)

Termination == <>(\A self \in ProcSet: pc[self] = "Done")

\* END TRANSLATION
====
