---- MODULE PiAttention ----
(***************************************************************************)
(* Design model of the pi state flow in tmux (tmux/.config/tmux/pi-tmux.sh *)
(* and pi/.pi/agent/extensions/tmux-attention.ts).                         *)
(*                                                                         *)
(* Problem: many script runs change the same tmux options, a quick pass    *)
(* through a pane clears its "done" (R1), and a restart of pi clears an    *)
(* unseen "done" (R2).                                                     *)
(*                                                                         *)
(* Parts:                                                                  *)
(*  - Pi[p]: the extension of the pi in pane p. Its calls run one at a     *)
(*    time (promise queue). A pi can exit and a new pi can start in the    *)
(*    same pane (/restart-all, /reload).                                   *)
(*  - Hook: the pane-focus-in hook ("pi-tmux.sh focus <pane>").            *)
(*  - User: moves between panes and moves the terminal focus in and out.   *)
(*                                                                         *)
(* Algorithm of "state <pane> <ev>":                                       *)
(*  1. if Lock: wait for the lock                                          *)
(*  2. seen = pane is active and the terminal has focus                    *)
(*  3. write the new state:                                                *)
(*       done:  idle if seen, else done                                    *)
(*       start: if KeepDone and done, keep done, else idle                 *)
(*       exit:  if KeepDone and done, keep done + exited, else no state    *)
(*  4. read the number of waiting panes                                    *)
(*  5. write that number to @pi_waiting; free the lock                     *)
(* "focus <pane>": sleep (dwell), lock, read the state; if done (and, with *)
(* Recheck, the pane is still seen): idle, or no state if exited; 4-5.     *)
(* The dwell is time, which the model does not have: a user move that     *)
(* comes before the check is a move inside the dwell.                     *)
(*                                                                         *)
(* Facts (measured 2026-12-18, tmux 3.8):                                  *)
(*  - Terminal focus-in fires pane-focus-in for the active pane.           *)
(*  - Each window or pane change fires pane-focus-in, also when you only   *)
(*    pass through a pane.                                                 *)
(*  - run-shell -b starts each hook run at once; runs can overlap.         *)
(*  - Pane options and the pane id survive respawn-pane (restart).         *)
(*                                                                         *)
(* Variant:                                                                *)
(*   Lock      flock around each run (FALSE: the first code)               *)
(*   Recheck   focus clears done only if the pane is still seen (R1 fix)   *)
(*   KeepDone  exit and start keep an unseen done (R2 fix)                 *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets, TLC

CONSTANTS Lock, Recheck, KeepDone, MaxMoves

Panes == {1, 2}
Waiting == {"prompt", "done"}
States == {"none", "idle", "running", "prompt", "done"}
HOOK == 10
USER == 20

\* Pane 1: a pi that /restart-all restarts. Pane 2: a pi that you quit.
Events == [p \in Panes |->
  IF p = 1 THEN <<"start", "running", "done", "exit", "start", "running", "done">>
           ELSE <<"start", "running", "prompt", "running", "done", "exit">>]

(* --algorithm PiAttention
variables
  st = [p \in Panes |-> "none"],   \* @pi_state of each pane
  exited = [p \in Panes |-> FALSE], \* @pi_exited: pi quit, its done is kept
  count = 0,                        \* @pi_waiting
  active = 1,                       \* active pane of the attached client
  termFocus = TRUE,                 \* the terminal window has focus
  lock = 0,                         \* 0: free, else the holder
  hookQ = <<>>,                     \* hook runs that tmux started
  clobbered = FALSE,                \* ghost: the hook replaced a state that was not done
  passClear = FALSE,                \* ghost: the hook cleared done on a pane that you left
  lost = FALSE;                     \* ghost: a restart or quit dropped an unseen done

define
  Seen(p) == active = p /\ termFocus
  NWaiting == Cardinality({p \in Panes : st[p] \in Waiting})

  TypeOK ==
    /\ st \in [Panes -> States]
    /\ count \in 0..Cardinality(Panes)

  \* No script run is in flight.
  Quiet ==
    /\ hookQ = <<>>
    /\ pc[HOOK] = "HWait"
    /\ \A p \in Panes : pc[p] \in {"PLoop", "Done"}

  \* The status line count matches the panes that wait.
  CountRight == Quiet => count = NWaiting

  \* The focus hook only changes a done pane.
  NoClobber == ~clobbered

  \* A pane that you look at does not stay done.
  NoStaleDone == Quiet => \A p \in Panes : Seen(p) => st[p] # "done"

  \* R1: a quick pass through a pane does not clear its done.
  NoPassThroughClear == ~passClear

  \* R2: an exit or a new start does not drop a done that you did not see.
  NoLostDone == ~lost

  \* After a quit and a visit, the pane does not show a pi that is gone.
  Quit(p) == pc[p] = "Done" /\ Events[p][Len(Events[p])] = "exit"
  NoGhostIdle == Quiet => \A p \in Panes : (Quit(p) /\ Seen(p)) => st[p] = "none"
end define;

process Pi \in Panes
variables i = 1, ev = "none", seenR = FALSE, n = 0;
begin
PLoop:
  while i <= Len(Events[self]) do
    ev := Events[self][i];
  PLock:
    if Lock then await lock = 0; lock := self; end if;
  PSeen:
    seenR := Seen(self);
  PWrite:
    if ev = "done" then
      st[self] := IF seenR THEN "idle" ELSE "done";
    elsif ev = "start" then
      lost := lost \/ (st[self] = "done" /\ ~KeepDone);
      st[self] := IF KeepDone /\ st[self] = "done" THEN "done" ELSE "idle";
      exited[self] := FALSE;
    elsif ev = "exit" then
      lost := lost \/ (st[self] = "done" /\ ~KeepDone);
      if KeepDone /\ st[self] = "done" then
        exited[self] := TRUE;
      else
        st[self] := "none";
      end if;
    else
      st[self] := ev;
    end if;
  PRead:
    n := NWaiting;
  PCount:
    count := n;
    if Lock then lock := 0; end if;
    i := i + 1;
  end while;
end process;

process Hook = HOOK
variables q = 0, r = "none", s = FALSE, hn = 0;
begin
HWait:
  while TRUE do
    await hookQ # <<>>;
    q := Head(hookQ);
    hookQ := Tail(hookQ);
  HLock:
    if Lock then await lock = 0; lock := HOOK; end if;
  HRead:
    r := st[q];
    s := Seen(q);
  HWrite:
    if r = "done" /\ (s \/ ~Recheck) then
      clobbered := clobbered \/ st[q] # "done";
      \* Judge at the check (after the dwell): a move after it is not a pass.
      passClear := passClear \/ ~s;
      st[q] := IF exited[q] THEN "none" ELSE "idle";
      exited[q] := FALSE;
    else
      if Lock then lock := 0; end if;
      goto HWait;
    end if;
  HCountRead:
    hn := NWaiting;
  HCount:
    count := hn;
    if Lock then lock := 0; end if;
  end while;
end process;

process User = USER
variables moves = 0;
begin
UMove:
  while moves < MaxMoves do
    either
      \* select another pane (prefix + arrow, a click, the picker)
      await termFocus;
      with p \in Panes \ {active} do
        active := p;
        hookQ := Append(hookQ, p);
      end with;
    or
      \* the terminal loses focus (browser, other app)
      await termFocus;
      termFocus := FALSE;
    or
      \* the terminal gets focus back: tmux fires the hook for the active pane
      await ~termFocus;
      termFocus := TRUE;
      hookQ := Append(hookQ, active);
    end either;
    moves := moves + 1;
  end while;
end process;

end algorithm; *)
\* BEGIN TRANSLATION (chksum(pcal) = "f5366326" /\ chksum(tla) = "cf298391")
VARIABLES pc, st, exited, count, active, termFocus, lock, hookQ, clobbered, 
          passClear, lost

(* define statement *)
Seen(p) == active = p /\ termFocus
NWaiting == Cardinality({p \in Panes : st[p] \in Waiting})

TypeOK ==
  /\ st \in [Panes -> States]
  /\ count \in 0..Cardinality(Panes)


Quiet ==
  /\ hookQ = <<>>
  /\ pc[HOOK] = "HWait"
  /\ \A p \in Panes : pc[p] \in {"PLoop", "Done"}


CountRight == Quiet => count = NWaiting


NoClobber == ~clobbered


NoStaleDone == Quiet => \A p \in Panes : Seen(p) => st[p] # "done"


NoPassThroughClear == ~passClear


NoLostDone == ~lost


Quit(p) == pc[p] = "Done" /\ Events[p][Len(Events[p])] = "exit"
NoGhostIdle == Quiet => \A p \in Panes : (Quit(p) /\ Seen(p)) => st[p] = "none"

VARIABLES i, ev, seenR, n, q, r, s, hn, moves

vars == << pc, st, exited, count, active, termFocus, lock, hookQ, clobbered, 
           passClear, lost, i, ev, seenR, n, q, r, s, hn, moves >>

ProcSet == (Panes) \cup {HOOK} \cup {USER}

Init == (* Global variables *)
        /\ st = [p \in Panes |-> "none"]
        /\ exited = [p \in Panes |-> FALSE]
        /\ count = 0
        /\ active = 1
        /\ termFocus = TRUE
        /\ lock = 0
        /\ hookQ = <<>>
        /\ clobbered = FALSE
        /\ passClear = FALSE
        /\ lost = FALSE
        (* Process Pi *)
        /\ i = [self \in Panes |-> 1]
        /\ ev = [self \in Panes |-> "none"]
        /\ seenR = [self \in Panes |-> FALSE]
        /\ n = [self \in Panes |-> 0]
        (* Process Hook *)
        /\ q = 0
        /\ r = "none"
        /\ s = FALSE
        /\ hn = 0
        (* Process User *)
        /\ moves = 0
        /\ pc = [self \in ProcSet |-> CASE self \in Panes -> "PLoop"
                                        [] self = HOOK -> "HWait"
                                        [] self = USER -> "UMove"]

PLoop(self) == /\ pc[self] = "PLoop"
               /\ IF i[self] <= Len(Events[self])
                     THEN /\ ev' = [ev EXCEPT ![self] = Events[self][i[self]]]
                          /\ pc' = [pc EXCEPT ![self] = "PLock"]
                     ELSE /\ pc' = [pc EXCEPT ![self] = "Done"]
                          /\ ev' = ev
               /\ UNCHANGED << st, exited, count, active, termFocus, lock, 
                               hookQ, clobbered, passClear, lost, i, seenR, n, 
                               q, r, s, hn, moves >>

PLock(self) == /\ pc[self] = "PLock"
               /\ IF Lock
                     THEN /\ lock = 0
                          /\ lock' = self
                     ELSE /\ TRUE
                          /\ lock' = lock
               /\ pc' = [pc EXCEPT ![self] = "PSeen"]
               /\ UNCHANGED << st, exited, count, active, termFocus, hookQ, 
                               clobbered, passClear, lost, i, ev, seenR, n, q, 
                               r, s, hn, moves >>

PSeen(self) == /\ pc[self] = "PSeen"
               /\ seenR' = [seenR EXCEPT ![self] = Seen(self)]
               /\ pc' = [pc EXCEPT ![self] = "PWrite"]
               /\ UNCHANGED << st, exited, count, active, termFocus, lock, 
                               hookQ, clobbered, passClear, lost, i, ev, n, q, 
                               r, s, hn, moves >>

PWrite(self) == /\ pc[self] = "PWrite"
                /\ IF ev[self] = "done"
                      THEN /\ st' = [st EXCEPT ![self] = IF seenR[self] THEN "idle" ELSE "done"]
                           /\ UNCHANGED << exited, lost >>
                      ELSE /\ IF ev[self] = "start"
                                 THEN /\ lost' = (lost \/ (st[self] = "done" /\ ~KeepDone))
                                      /\ st' = [st EXCEPT ![self] = IF KeepDone /\ st[self] = "done" THEN "done" ELSE "idle"]
                                      /\ exited' = [exited EXCEPT ![self] = FALSE]
                                 ELSE /\ IF ev[self] = "exit"
                                            THEN /\ lost' = (lost \/ (st[self] = "done" /\ ~KeepDone))
                                                 /\ IF KeepDone /\ st[self] = "done"
                                                       THEN /\ exited' = [exited EXCEPT ![self] = TRUE]
                                                            /\ st' = st
                                                       ELSE /\ st' = [st EXCEPT ![self] = "none"]
                                                            /\ UNCHANGED exited
                                            ELSE /\ st' = [st EXCEPT ![self] = ev[self]]
                                                 /\ UNCHANGED << exited, lost >>
                /\ pc' = [pc EXCEPT ![self] = "PRead"]
                /\ UNCHANGED << count, active, termFocus, lock, hookQ, 
                                clobbered, passClear, i, ev, seenR, n, q, r, s, 
                                hn, moves >>

PRead(self) == /\ pc[self] = "PRead"
               /\ n' = [n EXCEPT ![self] = NWaiting]
               /\ pc' = [pc EXCEPT ![self] = "PCount"]
               /\ UNCHANGED << st, exited, count, active, termFocus, lock, 
                               hookQ, clobbered, passClear, lost, i, ev, seenR, 
                               q, r, s, hn, moves >>

PCount(self) == /\ pc[self] = "PCount"
                /\ count' = n[self]
                /\ IF Lock
                      THEN /\ lock' = 0
                      ELSE /\ TRUE
                           /\ lock' = lock
                /\ i' = [i EXCEPT ![self] = i[self] + 1]
                /\ pc' = [pc EXCEPT ![self] = "PLoop"]
                /\ UNCHANGED << st, exited, active, termFocus, hookQ, 
                                clobbered, passClear, lost, ev, seenR, n, q, r, 
                                s, hn, moves >>

Pi(self) == PLoop(self) \/ PLock(self) \/ PSeen(self) \/ PWrite(self)
               \/ PRead(self) \/ PCount(self)

HWait == /\ pc[HOOK] = "HWait"
         /\ hookQ # <<>>
         /\ q' = Head(hookQ)
         /\ hookQ' = Tail(hookQ)
         /\ pc' = [pc EXCEPT ![HOOK] = "HLock"]
         /\ UNCHANGED << st, exited, count, active, termFocus, lock, clobbered, 
                         passClear, lost, i, ev, seenR, n, r, s, hn, moves >>

HLock == /\ pc[HOOK] = "HLock"
         /\ IF Lock
               THEN /\ lock = 0
                    /\ lock' = HOOK
               ELSE /\ TRUE
                    /\ lock' = lock
         /\ pc' = [pc EXCEPT ![HOOK] = "HRead"]
         /\ UNCHANGED << st, exited, count, active, termFocus, hookQ, 
                         clobbered, passClear, lost, i, ev, seenR, n, q, r, s, 
                         hn, moves >>

HRead == /\ pc[HOOK] = "HRead"
         /\ r' = st[q]
         /\ s' = Seen(q)
         /\ pc' = [pc EXCEPT ![HOOK] = "HWrite"]
         /\ UNCHANGED << st, exited, count, active, termFocus, lock, hookQ, 
                         clobbered, passClear, lost, i, ev, seenR, n, q, hn, 
                         moves >>

HWrite == /\ pc[HOOK] = "HWrite"
          /\ IF r = "done" /\ (s \/ ~Recheck)
                THEN /\ clobbered' = (clobbered \/ st[q] # "done")
                     /\ passClear' = (passClear \/ ~s)
                     /\ st' = [st EXCEPT ![q] = IF exited[q] THEN "none" ELSE "idle"]
                     /\ exited' = [exited EXCEPT ![q] = FALSE]
                     /\ pc' = [pc EXCEPT ![HOOK] = "HCountRead"]
                     /\ lock' = lock
                ELSE /\ IF Lock
                           THEN /\ lock' = 0
                           ELSE /\ TRUE
                                /\ lock' = lock
                     /\ pc' = [pc EXCEPT ![HOOK] = "HWait"]
                     /\ UNCHANGED << st, exited, clobbered, passClear >>
          /\ UNCHANGED << count, active, termFocus, hookQ, lost, i, ev, seenR, 
                          n, q, r, s, hn, moves >>

HCountRead == /\ pc[HOOK] = "HCountRead"
              /\ hn' = NWaiting
              /\ pc' = [pc EXCEPT ![HOOK] = "HCount"]
              /\ UNCHANGED << st, exited, count, active, termFocus, lock, 
                              hookQ, clobbered, passClear, lost, i, ev, seenR, 
                              n, q, r, s, moves >>

HCount == /\ pc[HOOK] = "HCount"
          /\ count' = hn
          /\ IF Lock
                THEN /\ lock' = 0
                ELSE /\ TRUE
                     /\ lock' = lock
          /\ pc' = [pc EXCEPT ![HOOK] = "HWait"]
          /\ UNCHANGED << st, exited, active, termFocus, hookQ, clobbered, 
                          passClear, lost, i, ev, seenR, n, q, r, s, hn, moves >>

Hook == HWait \/ HLock \/ HRead \/ HWrite \/ HCountRead \/ HCount

UMove == /\ pc[USER] = "UMove"
         /\ IF moves < MaxMoves
               THEN /\ \/ /\ termFocus
                          /\ \E p \in Panes \ {active}:
                               /\ active' = p
                               /\ hookQ' = Append(hookQ, p)
                          /\ UNCHANGED termFocus
                       \/ /\ termFocus
                          /\ termFocus' = FALSE
                          /\ UNCHANGED <<active, hookQ>>
                       \/ /\ ~termFocus
                          /\ termFocus' = TRUE
                          /\ hookQ' = Append(hookQ, active)
                          /\ UNCHANGED active
                    /\ moves' = moves + 1
                    /\ pc' = [pc EXCEPT ![USER] = "UMove"]
               ELSE /\ pc' = [pc EXCEPT ![USER] = "Done"]
                    /\ UNCHANGED << active, termFocus, hookQ, moves >>
         /\ UNCHANGED << st, exited, count, lock, clobbered, passClear, lost, 
                         i, ev, seenR, n, q, r, s, hn >>

User == UMove

Next == Hook \/ User
           \/ (\E self \in Panes: Pi(self))

Spec == Init /\ [][Next]_vars

\* END TRANSLATION 
====
