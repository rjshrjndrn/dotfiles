---- MODULE SessionFollow ----
(***************************************************************************)
(* Design model of the session-follow extension (session-follow.ts).       *)
(* Two pi processes hold the same session file: the TUI in tmux and the    *)
(* rpc pi of pipane. Each must show the entries of the other (follow), and *)
(* the conversation must never split. The same code runs in both.          *)
(*                                                                         *)
(* Facts (pi 1.10.0 code and docs, read 2026-12-18; verify on pi updates): *)
(*  F1 Append: parentId = the in-memory leaf, then appendFileSync. No      *)
(*     lock, no re-read (core/session-manager.js _appendEntry, _persist).  *)
(*  F2 Load: leaf = the LAST entry in file order, not a branch tip         *)
(*     (_buildIndex).                                                      *)
(*  F3 Reload = ctx.switchSession(same path): re-reads the file, rebuilds  *)
(*     the runtime. Only from a command handler, only when idle. An event  *)
(*     starts it with pi.sendUserMessage("/cmd", expandPromptTemplates).   *)
(*  F4 One turn appends the user message, then 1..n more entries, over     *)
(*     many seconds.                                                       *)
(*  F5 The `input` event fires before the turn and can refuse the input    *)
(*     ({ action: "handled" }, docs/extensions.md "input"). It fires for   *)
(*     typed, rpc and pi.sendUserMessage input. It does NOT fire for:      *)
(*     model and thinking changes, labels, session name, pi.appendEntry,   *)
(*     user bash, compaction, cache-warm usage, and runs started by        *)
(*     pi.sendMessage(triggerTurn). before_agent_start cannot refuse.      *)
(*  F6 fs.watch is lossy and late. The model has no watch event: Follow    *)
(*     is a poll that only weak fairness makes happen. A watch event can   *)
(*     only make it sooner.                                                *)
(*  F7 A process can crash at any step, and start again later.             *)
(*  F9 Lock = net.Server.listen("\0name"), a Linux abstract socket.        *)
(*     Measured (node 24.24.0): 2nd listen gives EADDRINUSE, kill -9 of    *)
(*     the holder frees the name at once. No lock file, so no stale lock.  *)
(*                                                                         *)
(* Entry kinds:                                                            *)
(*   "turn"  a message of a turn. Only written between Send and Settle.    *)
(*   "aux"   an entry that `input` does not see (F5). Any live process can *)
(*           append one at any time, with the leaf it has in memory.       *)
(*                                                                         *)
(* Variant:                                                                *)
(*   "nolock"   today's pi plus reload when the file grows (no gate)       *)
(*   "rawleaf"  lock and count check, reload keeps the F2 leaf             *)
(*   "design"   lock, count and tip check, reload moves the leaf to Tip    *)
(*                                                                         *)
(* Not in the model: a partial last line (the reader must ignore a line    *)
(* with no "\n"), steer input (pi appends it in the run, under the lock),  *)
(* runs that pi.sendMessage(triggerTurn) starts (no hook can refuse them). *)
(***************************************************************************)
EXTENDS Naturals, Sequences, TLC

CONSTANTS Variant, MaxInputs, MaxAux, MaxCrash

Procs == {1, 2}
Free == 0
MaxLen == 1 + 2 * MaxInputs + MaxAux
TurnLabels == {"Check", "Send", "Reply", "Settle"}

\* The last "turn" entry of file f. Entry 1 is a turn, so it exists.
LastTurn(f) ==
  CHOOSE i \in 1..Len(f) : f[i].kind = "turn" /\ \A j \in (i + 1)..Len(f) : f[j].kind # "turn"

\* The conversation tip: start at the last turn entry, then take each later
\* entry, in file order, whose parent is the tip so far. An entry with an
\* old parent (an orphan) never becomes the tip.
Tip(f) ==
  LET lt == LastTurn(f)
      T[i \in lt..Len(f)] ==
        IF i = lt THEN lt ELSE IF f[i].parent = T[i - 1] THEN i ELSE T[i - 1]
  IN T[Len(f)]

\* Entry i and all its ancestors.
Anc(f, i) ==
  LET A[k \in 0..Len(f)] == IF k = 0 THEN {} ELSE {k} \cup A[f[k].parent]
  IN A[i]

(* --algorithm SessionFollow
variables
  file = << [parent |-> 0, kind |-> "turn"] >>,  \* the session so far, as 1 entry
  lock = Free,                    \* F9: a process, or Free
  leaf = [p \in Procs |-> 1],     \* F1: the in-memory leaf (a file index)
  seen = [p \in Procs |-> 1],     \* the number of file entries in memory
  inp = [p \in Procs |-> "none"], \* the fate of the last user input
  inputs = 0, auxes = 0, crashes = 0;  \* how much the environment did

define
  Gated == Variant # "nolock"

  \* Memory has each file entry, and (design) the leaf is the tip.
  Fresh(p) == seen[p] = Len(file) /\ (Variant = "design" => leaf[p] = Tip(file))

  \* The leaf after a reload. F2 gives the last entry, the design moves it.
  Loaded(f) == IF Variant = "design" THEN Tip(f) ELSE Len(f)

  TypeOK ==
    /\ Len(file) \in 1..MaxLen
    /\ \A i \in 1..Len(file) : file[i].parent \in 0..(i - 1) /\ file[i].kind \in {"turn", "aux"}
    /\ lock \in Procs \cup {Free}
    /\ \A p \in Procs : leaf[p] \in 1..Len(file) /\ seen[p] \in 1..Len(file)
    /\ \A p \in Procs : inp[p] \in {"none", "typed", "appended", "refused", "crashed"}

  \* The conversation is one chain: each turn entry has every earlier turn
  \* entry as an ancestor. An aux entry can be an orphan (F5).
  NoSplit ==
    \A j \in 1..Len(file) : \A i \in 1..(j - 1) :
      (file[j].kind = "turn" /\ file[i].kind = "turn") => i \in Anc(file, j)

  \* The property that was asked for first: each entry follows the one
  \* before it. No design can keep it, because of the aux entries.
  NoSplitStrict == \A i \in 2..Len(file) : file[i].parent = i - 1

  \* The lock holder is the one process in a turn. A crashed process (pc
  \* "Down") thus never holds the lock.
  LockIsTurn == Gated => \A p \in Procs : (lock = p) <=> (pc[p] \in TurnLabels)

  \* Each input ends as appended, refused with a notice, or gone with a crash.
  NoLostInput == \A p \in Procs : (inp[p] = "typed") ~> (inp[p] # "typed")

  \* A live process that misses entries loads them.
  Follow == \A p \in Procs : (pc[p] # "Down" /\ ~Fresh(p)) ~> (Fresh(p) \/ pc[p] = "Down")
end define;

\* F1: append with the in-memory leaf, then the new entry is the leaf.
macro Write(k) begin
  file := Append(file, [parent |-> leaf[self], kind |-> k]);
  leaf[self] := Len(file);
  seen[self] := seen[self] + 1;
end macro;

process Pi \in Procs
begin
Idle:
  either
    \* `input` event (F5): take the lock, or refuse with a notice.
    await inp[self] = "typed";
    if Gated /\ lock # Free then
      inp[self] := "refused";
      goto Idle;
    elsif Gated then
      lock := self;
    end if;
  or
    \* Poll timer (F6), idle only (F3): reload the file.
    await ~Fresh(self);
    leaf[self] := Loaded(file);
    seen[self] := Len(file);
    goto Idle;
  end either;
Check:
  \* Still in the `input` handler, with the lock: memory must match the file.
  if Gated /\ ~Fresh(self) then
    lock := Free;
    inp[self] := "refused";
    goto Idle;
  end if;
Send:
  \* pi appends the user message.
  Write("turn");
  inp[self] := "appended";
Reply:
  \* pi appends the reply (F4).
  Write("turn");
Settle:
  \* agent_settled: free the lock.
  if lock = self then
    lock := Free;
  end if;
  goto Idle;
end process;
end algorithm *)
\* BEGIN TRANSLATION
VARIABLES pc, file, lock, leaf, seen, inp, inputs, auxes, crashes

(* define statement *)
Gated == Variant # "nolock"


Fresh(p) == seen[p] = Len(file) /\ (Variant = "design" => leaf[p] = Tip(file))


Loaded(f) == IF Variant = "design" THEN Tip(f) ELSE Len(f)

TypeOK ==
  /\ Len(file) \in 1..MaxLen
  /\ \A i \in 1..Len(file) : file[i].parent \in 0..(i - 1) /\ file[i].kind \in {"turn", "aux"}
  /\ lock \in Procs \cup {Free}
  /\ \A p \in Procs : leaf[p] \in 1..Len(file) /\ seen[p] \in 1..Len(file)
  /\ \A p \in Procs : inp[p] \in {"none", "typed", "appended", "refused", "crashed"}



NoSplit ==
  \A j \in 1..Len(file) : \A i \in 1..(j - 1) :
    (file[j].kind = "turn" /\ file[i].kind = "turn") => i \in Anc(file, j)



NoSplitStrict == \A i \in 2..Len(file) : file[i].parent = i - 1



LockIsTurn == Gated => \A p \in Procs : (lock = p) <=> (pc[p] \in TurnLabels)


NoLostInput == \A p \in Procs : (inp[p] = "typed") ~> (inp[p] # "typed")


Follow == \A p \in Procs : (pc[p] # "Down" /\ ~Fresh(p)) ~> (Fresh(p) \/ pc[p] = "Down")


vars == << pc, file, lock, leaf, seen, inp, inputs, auxes, crashes >>

ProcSet == (Procs)

Init == (* Global variables *)
        /\ file = << [parent |-> 0, kind |-> "turn"] >>
        /\ lock = Free
        /\ leaf = [p \in Procs |-> 1]
        /\ seen = [p \in Procs |-> 1]
        /\ inp = [p \in Procs |-> "none"]
        /\ inputs = 0
        /\ auxes = 0
        /\ crashes = 0
        /\ pc = [self \in ProcSet |-> "Idle"]

Idle(self) == /\ pc[self] = "Idle"
              /\ \/ /\ inp[self] = "typed"
                    /\ IF Gated /\ lock # Free
                          THEN /\ inp' = [inp EXCEPT ![self] = "refused"]
                               /\ pc' = [pc EXCEPT ![self] = "Idle"]
                               /\ lock' = lock
                          ELSE /\ IF Gated
                                     THEN /\ lock' = self
                                     ELSE /\ TRUE
                                          /\ lock' = lock
                               /\ pc' = [pc EXCEPT ![self] = "Check"]
                               /\ inp' = inp
                    /\ UNCHANGED <<leaf, seen>>
                 \/ /\ ~Fresh(self)
                    /\ leaf' = [leaf EXCEPT ![self] = Loaded(file)]
                    /\ seen' = [seen EXCEPT ![self] = Len(file)]
                    /\ pc' = [pc EXCEPT ![self] = "Idle"]
                    /\ UNCHANGED <<lock, inp>>
              /\ UNCHANGED << file, inputs, auxes, crashes >>

Check(self) == /\ pc[self] = "Check"
               /\ IF Gated /\ ~Fresh(self)
                     THEN /\ lock' = Free
                          /\ inp' = [inp EXCEPT ![self] = "refused"]
                          /\ pc' = [pc EXCEPT ![self] = "Idle"]
                     ELSE /\ pc' = [pc EXCEPT ![self] = "Send"]
                          /\ UNCHANGED << lock, inp >>
               /\ UNCHANGED << file, leaf, seen, inputs, auxes, crashes >>

Send(self) == /\ pc[self] = "Send"
              /\ file' = Append(file, [parent |-> leaf[self], kind |-> "turn"])
              /\ leaf' = [leaf EXCEPT ![self] = Len(file')]
              /\ seen' = [seen EXCEPT ![self] = seen[self] + 1]
              /\ inp' = [inp EXCEPT ![self] = "appended"]
              /\ pc' = [pc EXCEPT ![self] = "Reply"]
              /\ UNCHANGED << lock, inputs, auxes, crashes >>

Reply(self) == /\ pc[self] = "Reply"
               /\ file' = Append(file, [parent |-> leaf[self], kind |-> "turn"])
               /\ leaf' = [leaf EXCEPT ![self] = Len(file')]
               /\ seen' = [seen EXCEPT ![self] = seen[self] + 1]
               /\ pc' = [pc EXCEPT ![self] = "Settle"]
               /\ UNCHANGED << lock, inp, inputs, auxes, crashes >>

Settle(self) == /\ pc[self] = "Settle"
                /\ IF lock = self
                      THEN /\ lock' = Free
                      ELSE /\ TRUE
                           /\ lock' = lock
                /\ pc' = [pc EXCEPT ![self] = "Idle"]
                /\ UNCHANGED << file, leaf, seen, inp, inputs, auxes, crashes >>

Pi(self) == Idle(self) \/ Check(self) \/ Send(self) \/ Reply(self)
               \/ Settle(self)

(* Allow infinite stuttering to prevent deadlock on termination. *)
Terminating == /\ \A self \in ProcSet: pc[self] = "Done"
               /\ UNCHANGED vars

Next == (\E self \in Procs: Pi(self))
           \/ Terminating

Spec == Init /\ [][Next]_vars

Termination == <>(\A self \in ProcSet: pc[self] = "Done")

\* END TRANSLATION

\* The environment. It is TLA+, not PlusCal, so that a crash can hit any step.

\* The user types. A new input waits while the process is busy.
UserInput(p) ==
  /\ pc[p] # "Down" /\ inp[p] # "typed" /\ inputs < MaxInputs
  /\ inp' = [inp EXCEPT ![p] = "typed"]
  /\ inputs' = inputs + 1
  /\ UNCHANGED << file, lock, leaf, seen, auxes, crashes, pc >>

\* F5: an append that `input` does not see. It uses the leaf in memory (F1).
Aux(p) ==
  /\ pc[p] # "Down" /\ auxes < MaxAux
  /\ file' = Append(file, [parent |-> leaf[p], kind |-> "aux"])
  /\ leaf' = [leaf EXCEPT ![p] = Len(file')]
  /\ seen' = [seen EXCEPT ![p] = @ + 1]
  /\ auxes' = auxes + 1
  /\ UNCHANGED << lock, inp, inputs, crashes, pc >>

\* F7, F9: the process dies at any step. The kernel frees its lock.
Crash(p) ==
  /\ pc[p] # "Down" /\ crashes < MaxCrash
  /\ pc' = [pc EXCEPT ![p] = "Down"]
  /\ lock' = IF lock = p THEN Free ELSE lock
  /\ inp' = [inp EXCEPT ![p] = IF @ = "typed" THEN "crashed" ELSE @]
  /\ crashes' = crashes + 1
  /\ UNCHANGED << file, leaf, seen, inputs, auxes >>

\* pi starts again and loads the file. F2: the leaf is the last entry.
Restart(p) ==
  /\ pc[p] = "Down"
  /\ pc' = [pc EXCEPT ![p] = "Idle"]
  /\ leaf' = [leaf EXCEPT ![p] = Len(file)]
  /\ seen' = [seen EXCEPT ![p] = Len(file)]
  /\ UNCHANGED << file, lock, inp, inputs, auxes, crashes >>

\* The one state in which no step is necessary. All other states with no
\* step are deadlocks.
Rest == lock = Free /\ \A p \in Procs : pc[p] = "Idle" /\ inp[p] # "typed" /\ Fresh(p)

FullNext ==
  \/ Next
  \/ \E p \in Procs : UserInput(p) \/ Aux(p) \/ Crash(p) \/ Restart(p)
  \/ (Rest /\ UNCHANGED vars)

\* Only the steps of pi are fair. The user, the faults and Restart are not.
FullSpec == Init /\ [][FullNext]_vars /\ \A p \in Procs : WF_vars(Pi(p))
====
