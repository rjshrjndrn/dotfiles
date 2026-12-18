---- MODULE PiAttention ----
(***************************************************************************)
(* Design model of the pi state flow in tmux (tmux/.config/tmux/pi-tmux.sh *)
(* and pi/.pi/agent/extensions/tmux-attention.ts).                         *)
(*                                                                         *)
(* Problem: many script runs change the same tmux options at the same      *)
(* time, so a waiting pi can show wrong in the status line or the popup.   *)
(*                                                                         *)
(* Parts:                                                                  *)
(*  - Pi[p]: the extension of the pi in pane p. Its calls run one at a     *)
(*    time (promise queue), so the steps of one pi never overlap.          *)
(*  - Hook: the pane-focus-in hook ("pi-tmux.sh focus <pane>").            *)
(*  - User: moves between panes and moves the terminal focus in and out.   *)
(*                                                                         *)
(* Algorithm of "state <pane> <ev>" (one step for each tmux call):         *)
(*  1. if Lock: wait for the lock                                          *)
(*  2. seen = pane is active and the terminal has focus                    *)
(*  3. write the state (done + seen gives idle)                            *)
(*  4. read the number of waiting panes                                    *)
(*  5. write that number to @pi_waiting; free the lock                     *)
(* "focus <pane>": lock, read the state, if done write idle, steps 4-5.    *)
(*                                                                         *)
(* Facts (measured 2026-12-18, tmux 3.8):                                  *)
(*  - Terminal focus-in fires pane-focus-in for the active pane.           *)
(*  - Each window or pane change fires pane-focus-in, also when you only   *)
(*    pass through a pane.                                                 *)
(*  - run-shell -b starts each hook run at once; runs can overlap.         *)
(*                                                                         *)
(* Variant:                                                                *)
(*   Lock = FALSE  the old code (no lock)                                  *)
(*   Lock = TRUE   flock around steps 1-5 (the fix)                        *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets, TLC

CONSTANTS Lock, MaxMoves

Panes == {1, 2}
Waiting == {"prompt", "done"}
States == {"idle", "running", "prompt", "done"}
HOOK == 10
USER == 20

\* The events that each pi sends (ui_prompt_end in a run sends "running").
Events == [p \in Panes |->
  IF p = 1 THEN <<"running", "done", "running", "prompt", "running", "done">>
           ELSE <<"running", "prompt", "running", "done">>]

(* --algorithm PiAttention
variables
  st = [p \in Panes |-> "idle"],   \* @pi_state of each pane
  count = 0,                        \* @pi_waiting
  active = 1,                       \* active pane of the attached client
  termFocus = TRUE,                 \* the terminal window has focus
  lock = 0,                         \* 0: free, else the holder
  hookQ = <<>>,                     \* hook runs that tmux started
  clobbered = FALSE;                \* ghost: the hook replaced a state that was not done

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

  \* The focus hook only changes a done pane. It never drops a prompt
  \* or a running state.
  NoClobber == ~clobbered

  \* A pane that you look at does not stay done.
  NoStaleDone == Quiet => \A p \in Panes : Seen(p) => st[p] # "done"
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
variables q = 0, r = "none", hn = 0;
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
  HWrite:
    if r = "done" then
      clobbered := clobbered \/ st[q] # "done";
      st[q] := "idle";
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
\* BEGIN TRANSLATION (chksum(pcal) = "472fdc4a" /\ chksum(tla) = "a33139df")
VARIABLES pc, st, count, active, termFocus, lock, hookQ, clobbered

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

VARIABLES i, ev, seenR, n, q, r, hn, moves

vars == << pc, st, count, active, termFocus, lock, hookQ, clobbered, i, ev, 
           seenR, n, q, r, hn, moves >>

ProcSet == (Panes) \cup {HOOK} \cup {USER}

Init == (* Global variables *)
        /\ st = [p \in Panes |-> "idle"]
        /\ count = 0
        /\ active = 1
        /\ termFocus = TRUE
        /\ lock = 0
        /\ hookQ = <<>>
        /\ clobbered = FALSE
        (* Process Pi *)
        /\ i = [self \in Panes |-> 1]
        /\ ev = [self \in Panes |-> "none"]
        /\ seenR = [self \in Panes |-> FALSE]
        /\ n = [self \in Panes |-> 0]
        (* Process Hook *)
        /\ q = 0
        /\ r = "none"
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
               /\ UNCHANGED << st, count, active, termFocus, lock, hookQ, 
                               clobbered, i, seenR, n, q, r, hn, moves >>

PLock(self) == /\ pc[self] = "PLock"
               /\ IF Lock
                     THEN /\ lock = 0
                          /\ lock' = self
                     ELSE /\ TRUE
                          /\ lock' = lock
               /\ pc' = [pc EXCEPT ![self] = "PSeen"]
               /\ UNCHANGED << st, count, active, termFocus, hookQ, clobbered, 
                               i, ev, seenR, n, q, r, hn, moves >>

PSeen(self) == /\ pc[self] = "PSeen"
               /\ seenR' = [seenR EXCEPT ![self] = Seen(self)]
               /\ pc' = [pc EXCEPT ![self] = "PWrite"]
               /\ UNCHANGED << st, count, active, termFocus, lock, hookQ, 
                               clobbered, i, ev, n, q, r, hn, moves >>

PWrite(self) == /\ pc[self] = "PWrite"
                /\ IF ev[self] = "done"
                      THEN /\ st' = [st EXCEPT ![self] = IF seenR[self] THEN "idle" ELSE "done"]
                      ELSE /\ st' = [st EXCEPT ![self] = ev[self]]
                /\ pc' = [pc EXCEPT ![self] = "PRead"]
                /\ UNCHANGED << count, active, termFocus, lock, hookQ, 
                                clobbered, i, ev, seenR, n, q, r, hn, moves >>

PRead(self) == /\ pc[self] = "PRead"
               /\ n' = [n EXCEPT ![self] = NWaiting]
               /\ pc' = [pc EXCEPT ![self] = "PCount"]
               /\ UNCHANGED << st, count, active, termFocus, lock, hookQ, 
                               clobbered, i, ev, seenR, q, r, hn, moves >>

PCount(self) == /\ pc[self] = "PCount"
                /\ count' = n[self]
                /\ IF Lock
                      THEN /\ lock' = 0
                      ELSE /\ TRUE
                           /\ lock' = lock
                /\ i' = [i EXCEPT ![self] = i[self] + 1]
                /\ pc' = [pc EXCEPT ![self] = "PLoop"]
                /\ UNCHANGED << st, active, termFocus, hookQ, clobbered, ev, 
                                seenR, n, q, r, hn, moves >>

Pi(self) == PLoop(self) \/ PLock(self) \/ PSeen(self) \/ PWrite(self)
               \/ PRead(self) \/ PCount(self)

HWait == /\ pc[HOOK] = "HWait"
         /\ hookQ # <<>>
         /\ q' = Head(hookQ)
         /\ hookQ' = Tail(hookQ)
         /\ pc' = [pc EXCEPT ![HOOK] = "HLock"]
         /\ UNCHANGED << st, count, active, termFocus, lock, clobbered, i, ev, 
                         seenR, n, r, hn, moves >>

HLock == /\ pc[HOOK] = "HLock"
         /\ IF Lock
               THEN /\ lock = 0
                    /\ lock' = HOOK
               ELSE /\ TRUE
                    /\ lock' = lock
         /\ pc' = [pc EXCEPT ![HOOK] = "HRead"]
         /\ UNCHANGED << st, count, active, termFocus, hookQ, clobbered, i, ev, 
                         seenR, n, q, r, hn, moves >>

HRead == /\ pc[HOOK] = "HRead"
         /\ r' = st[q]
         /\ pc' = [pc EXCEPT ![HOOK] = "HWrite"]
         /\ UNCHANGED << st, count, active, termFocus, lock, hookQ, clobbered, 
                         i, ev, seenR, n, q, hn, moves >>

HWrite == /\ pc[HOOK] = "HWrite"
          /\ IF r = "done"
                THEN /\ clobbered' = (clobbered \/ st[q] # "done")
                     /\ st' = [st EXCEPT ![q] = "idle"]
                     /\ pc' = [pc EXCEPT ![HOOK] = "HCountRead"]
                     /\ lock' = lock
                ELSE /\ IF Lock
                           THEN /\ lock' = 0
                           ELSE /\ TRUE
                                /\ lock' = lock
                     /\ pc' = [pc EXCEPT ![HOOK] = "HWait"]
                     /\ UNCHANGED << st, clobbered >>
          /\ UNCHANGED << count, active, termFocus, hookQ, i, ev, seenR, n, q, 
                          r, hn, moves >>

HCountRead == /\ pc[HOOK] = "HCountRead"
              /\ hn' = NWaiting
              /\ pc' = [pc EXCEPT ![HOOK] = "HCount"]
              /\ UNCHANGED << st, count, active, termFocus, lock, hookQ, 
                              clobbered, i, ev, seenR, n, q, r, moves >>

HCount == /\ pc[HOOK] = "HCount"
          /\ count' = hn
          /\ IF Lock
                THEN /\ lock' = 0
                ELSE /\ TRUE
                     /\ lock' = lock
          /\ pc' = [pc EXCEPT ![HOOK] = "HWait"]
          /\ UNCHANGED << st, active, termFocus, hookQ, clobbered, i, ev, 
                          seenR, n, q, r, hn, moves >>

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
         /\ UNCHANGED << st, count, lock, clobbered, i, ev, seenR, n, q, r, hn >>

User == UMove

Next == Hook \/ User
           \/ (\E self \in Panes: Pi(self))

Spec == Init /\ [][Next]_vars

\* END TRANSLATION 
====
