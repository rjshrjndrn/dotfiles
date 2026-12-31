---- MODULE Codespace ----
(***************************************************************************)
(* The stop of the Codespace, which uses a monthly quota while it runs.    *)
(* The open connection of Roam keeps it awake, so GitHub's own idle limit  *)
(* works only without this connection.                                     *)
(*                                                                         *)
(* Actors: agents (`up`, then work there), the reaper (a timer in the Roam *)
(* server that reads which agent runs where), the proxy of the connection, *)
(* GitHub, the clock. The reaper or the answers of GitHub can fail for     *)
(* good, a row can stay "busy" after a crash of the worker, and a proxy    *)
(* that saw a Codespace that runs can start it late. 1 unit is 1 tick.     *)
(*                                                                         *)
(* Shared state: `on`, and 2 times in files: `used` (the last use or `up`; *)
(* -1: nothing to stop) and `alive` (the last complete tick).            *)
(*                                                                         *)
(* Rules                                                                   *)
(*  NoCut   - an agent that ran `up` never works on a stopped Codespace.   *)
(*  NoWaste - it never runs longer than Bound without work, also without   *)
(*            the reaper and with a row that stays busy.                   *)
(*  Works   - each `up` and each work ends (liveness).                     *)
(*                                                                         *)
(* Design, and the bug of each constant                                    *)
(*  Stop  "idle"   stop when no agent works there for Idle                 *)
(*        "fixed"  stop at a fixed time after `up`: the old timer          *)
(*  Mark  TRUE     `up` counts as use          FALSE  only a busy row does *)
(*  Lock  TRUE     `up` and the stop share a lock, and the stop reads      *)
(*                 `used` again under it       FALSE  no lock              *)
(*  Guard TRUE     the proxy ends when `alive` is old     FALSE  it stays  *)
(*  MaxUp n        `up` ends within n               99: a call can hang    *)
(*  Sign  "end"    a tick that fails gives no sign of life (`alive`)        *)
(*        "start"  `alive` first, then the stop                            *)
(*  Used  TRUE     the proxy also ends without `used`     FALSE  it stays  *)
(*  Faults         the faults that can occur: crash, reaper, github, late  *)
(*  Cap   n        a row without a sign of life counts for n; 99: always   *)
(***************************************************************************)
EXTENDS Integers, FiniteSets
CONSTANTS Agents, Rounds, Idle, Fresh, Limit, MaxWork, Bound, End, Stop, Mark, Lock, Guard, Cap, MaxUp, Sign, Used, Faults

(* --algorithm Codespace
variables
  now = 0, ticked = 0,                    \* `ticked`: the clock waits for the tick of a reaper that runs
  on = FALSE, linked = FALSE,             \* the Codespace; the connection of Roam
  gh = TRUE, quiet = 0, slept = FALSE,    \* GitHub answers; since when it sees no connection; it stopped the Codespace itself
  used = -1, alive = 0, lock = FALSE,
  busy = [a \in Agents |-> FALSE], since = [a \in Agents |-> 0],   \* the rows of Roam
  reaper = TRUE,
  from = [a \in Agents |-> 0],            \* when the last step of an agent began
  looked = 0,                             \* the late proxy
  \* For the rules only.
  works = [a \in Agents |-> FALSE], cut = FALSE, last = 0, stopped = FALSE;

define
  Working == \E a \in Agents : works[a]
  InUse == \E a \in Agents : busy[a] /\ now - since[a] < Cap
  Ends == Guard /\ (now - alive >= Fresh \/ (Used /\ used = -1))   \* the proxy ends its connection
  TypeOK == now \in 0..End /\ used \in 0..End \cup {-1} /\ alive \in 0..End
  NoCut == ~cut
  NoWaste == on /\ ~Working => now - last <= Bound
  Works == \A a \in Agents : <>(pc[a] = "Done")
  NeverStopped == ~stopped
  NeverSecond == ~(\E a \in Agents : works[a] /\ stopped)
end define;

macro Off() begin
  on := FALSE; linked := FALSE; stopped := TRUE;
  if Working then cut := TRUE; end if;
end macro;

\* An agent: `up` (3 steps of the script), then work soon after it. A crash leaves its row busy.
fair process agent \in Agents
variables n = 0;
begin
Up:
  while n < Rounds /\ now < End - 1 do
    if Lock then await ~lock; lock := TRUE; end if;
    if Mark then used := now; elsif used = -1 then used := 0; end if;
    last := now; from[self] := now;
Start:
    \* GitHub answers "it runs", or starts it. Without an answer, `up` fails.
    from[self] := now;
    if ~gh then
      if Lock then lock := FALSE; end if;
      goto Again;
    elsif ~on then on := TRUE; last := now; quiet := now; slept := FALSE;
    end if;
Ready:
    if Mark then used := now; end if;
    last := now; from[self] := now;
    if Lock then lock := FALSE; end if;
Go:
    \* The first command, before the idle time ends. The proxy refuses without a fresh tick.
    if now - from[self] >= Idle - 1 \/ (Guard /\ now - alive >= Fresh) \/ slept then
      \* `slept`: 2 times `up` without work between them. The proxy refuses, and the agent runs `up` again.
      skip;
    else
      if ~on then cut := TRUE;
      else
        linked := TRUE; works[self] := TRUE; busy[self] := TRUE; since[self] := now; last := now; from[self] := now;
      end if;
Work:
      either
        works[self] := FALSE; busy[self] := FALSE;
      or
        \* The worker stops: nobody corrects its row.
        await "crash" \in Faults; works[self] := FALSE;
      end either;
      last := now;
    end if;
Again:
    n := n + 1;
  end while;
end process;

fair process reap = "reaper"
variables idle = FALSE;
begin
Tick:
  while now < End do
    await ticked < now \/ now = End \/ ~reaper;
    if ~reaper then goto Dead; end if;
Read:
    \* 1 read of the rows, then the script with the answer.
    idle := Stop = "fixed" \/ ~InUse;
Note:
    if Sign = "start" \/ ~idle then alive := now; end if;
    if ~idle /\ used # -1 then used := now; end if;
    if ~idle then ticked := now; goto Tick; end if;
Ask:
    \* `flock -n`: while an `up` runs, there is nothing to stop.
    if used = -1 \/ (Lock /\ lock) \/ now - used < Idle then alive := now; ticked := now; goto Tick;
    elsif Lock then lock := TRUE;
    end if;
Halt:
    if gh then
      alive := now;
      if on then Off(); else used := -1; end if;
    end if;
    if Lock then lock := FALSE; end if;
    ticked := now;
  end while;
Dead:
  skip;
end process;

\* The plugin is off, or its reads fail, or GitHub gives no answers, for good.
process fault = "fault"
begin
Fail:
  either await "reaper" \in Faults; reaper := FALSE;
  or await "github" \in Faults; gh := FALSE;
  end either;
end process;

\* A proxy looks, then connects. `gh codespace ssh` starts a Codespace that was stopped between the 2 steps.
process late = "late"
begin
Look:
  await "late" \in Faults /\ on /\ used # -1 /\ now - alive < Fresh;
  looked := now;
Connect:
  if ~on then on := TRUE; last := now; slept := FALSE; end if;
  linked := TRUE;
end process;

fair process clock = "clock"
begin
Time:
  while now < End do
    \* A tick, a script and a check of the proxy take less than 1 unit.
    await reaper => ticked = now;
    \* A tick that began ends before the next one, also when the reaper fails: a late stop knows only old rows.
    await pc["reaper"] \in {"Tick", "Dead", "Done"};
    await ~(linked /\ Ends);
    \* Each `gh` call has a time limit, so `up` ends and gives the lock back.
    await \A a \in Agents : pc[a] \in {"Start", "Ready"} => now - from[a] < MaxUp;
    \* A proxy connects within 2 ticks after its look.
    await pc["late"] = "Connect" => now - looked < 2;
    \* GitHub stops it after Limit without a connection.
    await ~(on /\ ~linked /\ ~lock /\ now - quiet >= Limit);
    \* A command of a live agent shows a sign of life within MaxWork.
    await \A a \in Agents : works[a] => now - since[a] < MaxWork;
    now := now + 1;
  end while;
end process;

fair process proxy = "proxy"
begin
Watch:
  while TRUE do
    await linked /\ Ends;
    linked := FALSE; quiet := now;
    if Working then
      works := [a \in Agents |-> FALSE]; last := now;
      if reaper then cut := TRUE; end if;
    end if;
  end while;
end process;

fair process github = "github"
begin
Sleep:
  while TRUE do
    await on /\ ~linked /\ ~lock /\ now - quiet >= Limit;
    on := FALSE; slept := TRUE;
  end while;
end process;
end algorithm; *)
\* BEGIN TRANSLATION (chksum(pcal) = "913c3cc3" /\ chksum(tla) = "eaa03167")
VARIABLES pc, now, ticked, on, linked, gh, quiet, slept, used, alive, lock, 
          busy, since, reaper, from, looked, works, cut, last, stopped

(* define statement *)
Working == \E a \in Agents : works[a]
InUse == \E a \in Agents : busy[a] /\ now - since[a] < Cap
Ends == Guard /\ (now - alive >= Fresh \/ (Used /\ used = -1))
TypeOK == now \in 0..End /\ used \in 0..End \cup {-1} /\ alive \in 0..End
NoCut == ~cut
NoWaste == on /\ ~Working => now - last <= Bound
Works == \A a \in Agents : <>(pc[a] = "Done")
NeverStopped == ~stopped
NeverSecond == ~(\E a \in Agents : works[a] /\ stopped)

VARIABLES n, idle

vars == << pc, now, ticked, on, linked, gh, quiet, slept, used, alive, lock, 
           busy, since, reaper, from, looked, works, cut, last, stopped, n, 
           idle >>

ProcSet == (Agents) \cup {"reaper"} \cup {"fault"} \cup {"late"} \cup {"clock"} \cup {"proxy"} \cup {"github"}

Init == (* Global variables *)
        /\ now = 0
        /\ ticked = 0
        /\ on = FALSE
        /\ linked = FALSE
        /\ gh = TRUE
        /\ quiet = 0
        /\ slept = FALSE
        /\ used = -1
        /\ alive = 0
        /\ lock = FALSE
        /\ busy = [a \in Agents |-> FALSE]
        /\ since = [a \in Agents |-> 0]
        /\ reaper = TRUE
        /\ from = [a \in Agents |-> 0]
        /\ looked = 0
        /\ works = [a \in Agents |-> FALSE]
        /\ cut = FALSE
        /\ last = 0
        /\ stopped = FALSE
        (* Process agent *)
        /\ n = [self \in Agents |-> 0]
        (* Process reap *)
        /\ idle = FALSE
        /\ pc = [self \in ProcSet |-> CASE self \in Agents -> "Up"
                                        [] self = "reaper" -> "Tick"
                                        [] self = "fault" -> "Fail"
                                        [] self = "late" -> "Look"
                                        [] self = "clock" -> "Time"
                                        [] self = "proxy" -> "Watch"
                                        [] self = "github" -> "Sleep"]

Up(self) == /\ pc[self] = "Up"
            /\ IF n[self] < Rounds /\ now < End - 1
                  THEN /\ IF Lock
                             THEN /\ ~lock
                                  /\ lock' = TRUE
                             ELSE /\ TRUE
                                  /\ lock' = lock
                       /\ IF Mark
                             THEN /\ used' = now
                             ELSE /\ IF used = -1
                                        THEN /\ used' = 0
                                        ELSE /\ TRUE
                                             /\ used' = used
                       /\ last' = now
                       /\ from' = [from EXCEPT ![self] = now]
                       /\ pc' = [pc EXCEPT ![self] = "Start"]
                  ELSE /\ pc' = [pc EXCEPT ![self] = "Done"]
                       /\ UNCHANGED << used, lock, from, last >>
            /\ UNCHANGED << now, ticked, on, linked, gh, quiet, slept, alive, 
                            busy, since, reaper, looked, works, cut, stopped, 
                            n, idle >>

Start(self) == /\ pc[self] = "Start"
               /\ from' = [from EXCEPT ![self] = now]
               /\ IF ~gh
                     THEN /\ IF Lock
                                THEN /\ lock' = FALSE
                                ELSE /\ TRUE
                                     /\ lock' = lock
                          /\ pc' = [pc EXCEPT ![self] = "Again"]
                          /\ UNCHANGED << on, quiet, slept, last >>
                     ELSE /\ IF ~on
                                THEN /\ on' = TRUE
                                     /\ last' = now
                                     /\ quiet' = now
                                     /\ slept' = FALSE
                                ELSE /\ TRUE
                                     /\ UNCHANGED << on, quiet, slept, last >>
                          /\ pc' = [pc EXCEPT ![self] = "Ready"]
                          /\ lock' = lock
               /\ UNCHANGED << now, ticked, linked, gh, used, alive, busy, 
                               since, reaper, looked, works, cut, stopped, n, 
                               idle >>

Ready(self) == /\ pc[self] = "Ready"
               /\ IF Mark
                     THEN /\ used' = now
                     ELSE /\ TRUE
                          /\ used' = used
               /\ last' = now
               /\ from' = [from EXCEPT ![self] = now]
               /\ IF Lock
                     THEN /\ lock' = FALSE
                     ELSE /\ TRUE
                          /\ lock' = lock
               /\ pc' = [pc EXCEPT ![self] = "Go"]
               /\ UNCHANGED << now, ticked, on, linked, gh, quiet, slept, 
                               alive, busy, since, reaper, looked, works, cut, 
                               stopped, n, idle >>

Go(self) == /\ pc[self] = "Go"
            /\ IF now - from[self] >= Idle - 1 \/ (Guard /\ now - alive >= Fresh) \/ slept
                  THEN /\ TRUE
                       /\ pc' = [pc EXCEPT ![self] = "Again"]
                       /\ UNCHANGED << linked, busy, since, from, works, cut, 
                                       last >>
                  ELSE /\ IF ~on
                             THEN /\ cut' = TRUE
                                  /\ UNCHANGED << linked, busy, since, from, 
                                                  works, last >>
                             ELSE /\ linked' = TRUE
                                  /\ works' = [works EXCEPT ![self] = TRUE]
                                  /\ busy' = [busy EXCEPT ![self] = TRUE]
                                  /\ since' = [since EXCEPT ![self] = now]
                                  /\ last' = now
                                  /\ from' = [from EXCEPT ![self] = now]
                                  /\ cut' = cut
                       /\ pc' = [pc EXCEPT ![self] = "Work"]
            /\ UNCHANGED << now, ticked, on, gh, quiet, slept, used, alive, 
                            lock, reaper, looked, stopped, n, idle >>

Work(self) == /\ pc[self] = "Work"
              /\ \/ /\ works' = [works EXCEPT ![self] = FALSE]
                    /\ busy' = [busy EXCEPT ![self] = FALSE]
                 \/ /\ "crash" \in Faults
                    /\ works' = [works EXCEPT ![self] = FALSE]
                    /\ busy' = busy
              /\ last' = now
              /\ pc' = [pc EXCEPT ![self] = "Again"]
              /\ UNCHANGED << now, ticked, on, linked, gh, quiet, slept, used, 
                              alive, lock, since, reaper, from, looked, cut, 
                              stopped, n, idle >>

Again(self) == /\ pc[self] = "Again"
               /\ n' = [n EXCEPT ![self] = n[self] + 1]
               /\ pc' = [pc EXCEPT ![self] = "Up"]
               /\ UNCHANGED << now, ticked, on, linked, gh, quiet, slept, used, 
                               alive, lock, busy, since, reaper, from, looked, 
                               works, cut, last, stopped, idle >>

agent(self) == Up(self) \/ Start(self) \/ Ready(self) \/ Go(self)
                  \/ Work(self) \/ Again(self)

Tick == /\ pc["reaper"] = "Tick"
        /\ IF now < End
              THEN /\ ticked < now \/ now = End \/ ~reaper
                   /\ IF ~reaper
                         THEN /\ pc' = [pc EXCEPT !["reaper"] = "Dead"]
                         ELSE /\ pc' = [pc EXCEPT !["reaper"] = "Read"]
              ELSE /\ pc' = [pc EXCEPT !["reaper"] = "Dead"]
        /\ UNCHANGED << now, ticked, on, linked, gh, quiet, slept, used, alive, 
                        lock, busy, since, reaper, from, looked, works, cut, 
                        last, stopped, n, idle >>

Read == /\ pc["reaper"] = "Read"
        /\ idle' = (Stop = "fixed" \/ ~InUse)
        /\ pc' = [pc EXCEPT !["reaper"] = "Note"]
        /\ UNCHANGED << now, ticked, on, linked, gh, quiet, slept, used, alive, 
                        lock, busy, since, reaper, from, looked, works, cut, 
                        last, stopped, n >>

Note == /\ pc["reaper"] = "Note"
        /\ IF Sign = "start" \/ ~idle
              THEN /\ alive' = now
              ELSE /\ TRUE
                   /\ alive' = alive
        /\ IF ~idle /\ used # -1
              THEN /\ used' = now
              ELSE /\ TRUE
                   /\ used' = used
        /\ IF ~idle
              THEN /\ ticked' = now
                   /\ pc' = [pc EXCEPT !["reaper"] = "Tick"]
              ELSE /\ pc' = [pc EXCEPT !["reaper"] = "Ask"]
                   /\ UNCHANGED ticked
        /\ UNCHANGED << now, on, linked, gh, quiet, slept, lock, busy, since, 
                        reaper, from, looked, works, cut, last, stopped, n, 
                        idle >>

Ask == /\ pc["reaper"] = "Ask"
       /\ IF used = -1 \/ (Lock /\ lock) \/ now - used < Idle
             THEN /\ alive' = now
                  /\ ticked' = now
                  /\ pc' = [pc EXCEPT !["reaper"] = "Tick"]
                  /\ lock' = lock
             ELSE /\ IF Lock
                        THEN /\ lock' = TRUE
                        ELSE /\ TRUE
                             /\ lock' = lock
                  /\ pc' = [pc EXCEPT !["reaper"] = "Halt"]
                  /\ UNCHANGED << ticked, alive >>
       /\ UNCHANGED << now, on, linked, gh, quiet, slept, used, busy, since, 
                       reaper, from, looked, works, cut, last, stopped, n, 
                       idle >>

Halt == /\ pc["reaper"] = "Halt"
        /\ IF gh
              THEN /\ alive' = now
                   /\ IF on
                         THEN /\ on' = FALSE
                              /\ linked' = FALSE
                              /\ stopped' = TRUE
                              /\ IF Working
                                    THEN /\ cut' = TRUE
                                    ELSE /\ TRUE
                                         /\ cut' = cut
                              /\ used' = used
                         ELSE /\ used' = -1
                              /\ UNCHANGED << on, linked, cut, stopped >>
              ELSE /\ TRUE
                   /\ UNCHANGED << on, linked, used, alive, cut, stopped >>
        /\ IF Lock
              THEN /\ lock' = FALSE
              ELSE /\ TRUE
                   /\ lock' = lock
        /\ ticked' = now
        /\ pc' = [pc EXCEPT !["reaper"] = "Tick"]
        /\ UNCHANGED << now, gh, quiet, slept, busy, since, reaper, from, 
                        looked, works, last, n, idle >>

Dead == /\ pc["reaper"] = "Dead"
        /\ TRUE
        /\ pc' = [pc EXCEPT !["reaper"] = "Done"]
        /\ UNCHANGED << now, ticked, on, linked, gh, quiet, slept, used, alive, 
                        lock, busy, since, reaper, from, looked, works, cut, 
                        last, stopped, n, idle >>

reap == Tick \/ Read \/ Note \/ Ask \/ Halt \/ Dead

Fail == /\ pc["fault"] = "Fail"
        /\ \/ /\ "reaper" \in Faults
              /\ reaper' = FALSE
              /\ gh' = gh
           \/ /\ "github" \in Faults
              /\ gh' = FALSE
              /\ UNCHANGED reaper
        /\ pc' = [pc EXCEPT !["fault"] = "Done"]
        /\ UNCHANGED << now, ticked, on, linked, quiet, slept, used, alive, 
                        lock, busy, since, from, looked, works, cut, last, 
                        stopped, n, idle >>

fault == Fail

Look == /\ pc["late"] = "Look"
        /\ "late" \in Faults /\ on /\ used # -1 /\ now - alive < Fresh
        /\ looked' = now
        /\ pc' = [pc EXCEPT !["late"] = "Connect"]
        /\ UNCHANGED << now, ticked, on, linked, gh, quiet, slept, used, alive, 
                        lock, busy, since, reaper, from, works, cut, last, 
                        stopped, n, idle >>

Connect == /\ pc["late"] = "Connect"
           /\ IF ~on
                 THEN /\ on' = TRUE
                      /\ last' = now
                      /\ slept' = FALSE
                 ELSE /\ TRUE
                      /\ UNCHANGED << on, slept, last >>
           /\ linked' = TRUE
           /\ pc' = [pc EXCEPT !["late"] = "Done"]
           /\ UNCHANGED << now, ticked, gh, quiet, used, alive, lock, busy, 
                           since, reaper, from, looked, works, cut, stopped, n, 
                           idle >>

late == Look \/ Connect

Time == /\ pc["clock"] = "Time"
        /\ IF now < End
              THEN /\ reaper => ticked = now
                   /\ pc["reaper"] \in {"Tick", "Dead", "Done"}
                   /\ ~(linked /\ Ends)
                   /\ \A a \in Agents : pc[a] \in {"Start", "Ready"} => now - from[a] < MaxUp
                   /\ pc["late"] = "Connect" => now - looked < 2
                   /\ ~(on /\ ~linked /\ ~lock /\ now - quiet >= Limit)
                   /\ \A a \in Agents : works[a] => now - since[a] < MaxWork
                   /\ now' = now + 1
                   /\ pc' = [pc EXCEPT !["clock"] = "Time"]
              ELSE /\ pc' = [pc EXCEPT !["clock"] = "Done"]
                   /\ now' = now
        /\ UNCHANGED << ticked, on, linked, gh, quiet, slept, used, alive, 
                        lock, busy, since, reaper, from, looked, works, cut, 
                        last, stopped, n, idle >>

clock == Time

Watch == /\ pc["proxy"] = "Watch"
         /\ linked /\ Ends
         /\ linked' = FALSE
         /\ quiet' = now
         /\ IF Working
               THEN /\ works' = [a \in Agents |-> FALSE]
                    /\ last' = now
                    /\ IF reaper
                          THEN /\ cut' = TRUE
                          ELSE /\ TRUE
                               /\ cut' = cut
               ELSE /\ TRUE
                    /\ UNCHANGED << works, cut, last >>
         /\ pc' = [pc EXCEPT !["proxy"] = "Watch"]
         /\ UNCHANGED << now, ticked, on, gh, slept, used, alive, lock, busy, 
                         since, reaper, from, looked, stopped, n, idle >>

proxy == Watch

Sleep == /\ pc["github"] = "Sleep"
         /\ on /\ ~linked /\ ~lock /\ now - quiet >= Limit
         /\ on' = FALSE
         /\ slept' = TRUE
         /\ pc' = [pc EXCEPT !["github"] = "Sleep"]
         /\ UNCHANGED << now, ticked, linked, gh, quiet, used, alive, lock, 
                         busy, since, reaper, from, looked, works, cut, last, 
                         stopped, n, idle >>

github == Sleep

Next == reap \/ fault \/ late \/ clock \/ proxy \/ github
           \/ (\E self \in Agents: agent(self))

Spec == /\ Init /\ [][Next]_vars
        /\ \A self \in Agents : WF_vars(agent(self))
        /\ WF_vars(reap)
        /\ WF_vars(clock)
        /\ WF_vars(proxy)
        /\ WF_vars(github)

\* END TRANSLATION 
====
