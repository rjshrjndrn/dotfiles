---- MODULE RoamGate ----
(* tla-gate on Roam: a lock for 1 guard, in the 1 worker that runs all conversations (main and subagents).

   Always true
   - No code file is written while the spec on disk is a version that the checker did not pass (NoUncheckedCodeWrite).
   Must happen
   - Each held lock is given back (LockEnds). The gate never waits: it allows or refuses at once. So no conversation
     waits for the lock of another one, and a refused call can try again when the open call ended.

   What can go wrong: calls of 1 message run at one time; a subagent works while its parent waits; the worker stops;
   a person stops a message; an afterTool does not come. The shell and other processes are not in the model. *)
EXTENDS Integers, FiniteSets
CONSTANTS
  K, Convs, Messages, MaxStops, MaxAborts, \* Messages: for conversation 2; the parent, conversation 1, has 1
  Memory,   \* "own": 1 memory for each conversation. "one": 1 for all. "lock": own, and the lock. "lockOnly": no memory
  Late,     \* TRUE: a call that a person stopped can write after its end
  Split,    \* TRUE: an await between the decision and the lock
  Release   \* "both": the lock ends at afterTool and at the end of the message. "after": only at afterTool
Slots == 1..K
Tools == Convs \X Slots
Kinds == {"spec", "code", "check", "translate"}
Rank == [spec |-> 1, code |-> 2, check |-> 3, translate |-> 4]
\* The calls of 1 message have no order here, so each set of kinds comes 1 time.
Answers == {k \in [Slots -> Kinds] : \A s, t \in Slots : s < t => Rank[k[s]] <= Rank[k[t]]}
None == [s \in Slots |-> "check"]
(* --algorithm RoamGate
variables
  specVer = 0, passVer = -1, okVers = {},         \* the version on disk, the last pass, all passed versions
  calls = [c \in Convs |-> None],
  st = [c \in Convs |-> [s \in Slots |-> "end"]], \* "new" -> gate -> "run" -> effect -> "after" -> "end"
  seen = [t \in Tools |-> -1],                    \* the version that a check reads
  mem = [c \in Convs |-> {}],                     \* MessageGate: the kinds allowed in this message
  held = {},                                      \* the lock: the open calls that change the spec or the code
  stopped = {}, late = {}, msgs = [c \in Convs |-> 0], stops = 0, aborts = 0,
  wrote = FALSE, afterStop = FALSE, cycle = 0, badWrite = FALSE;
define
  Kind(k) == IF k = "code" THEN {"code"} ELSE IF k = "check" THEN {} ELSE {"spec"}
  Mem(c) == CASE Memory = "one" -> UNION {mem[d] : d \in Convs} [] Memory = "lockOnly" -> {} [] OTHER -> mem[c]
  Locked == IF Memory \in {"lock", "lockOnly"} THEN UNION {Kind(calls[t[1]][t[2]]) : t \in held} ELSE {}
  Gate(c, k) == /\ k = "code" => passVer = specVer
                /\ k # "check" => (Mem(c) \cup Locked) \subseteq Kind(k)
  Ended(c) == \A s \in Slots : st[c][s] = "end"
  NoUncheckedCodeWrite == ~badWrite
  NoCodeWrite == ~wrote
  NoCycle == cycle # 3
  NoWriteAfterStop == ~afterStop
  LockEnds == \A t \in Tools : (t \in held) ~> (t \notin held)
end define;
macro write(c, k) begin
  if k = "code" then
    wrote := TRUE; badWrite := badWrite \/ specVer \notin okVers; afterStop := afterStop \/ stops > 0;
    if c = 2 /\ cycle = 2 then cycle := 3; end if;
  else specVer := specVer + 1; cycle := IF c = 2 /\ ~Ended(1) THEN 1 ELSE IF cycle = 3 THEN 3 ELSE 0; end if;
end macro;
fair process conv \in Convs \X {0} begin
Message:
  while msgs[self[1]] < (IF self[1] = 1 THEN 1 ELSE Messages) do
    with k \in Answers do calls[self[1]] := k; end with;
    st[self[1]] := [s \in Slots |-> "new"]; stopped := stopped \ {self[1]};
    mem := IF Memory = "one" THEN [d \in Convs |-> {}] ELSE [mem EXCEPT ![self[1]] = {}];
Wait:
    await Ended(self[1]);
    if Release = "both" then held := held \ ({self[1]} \X Slots); calls[self[1]] := None; end if;
    if self[1] = 1 /\ cycle # 3 then cycle := 0; end if;
    msgs[self[1]] := msgs[self[1]] + 1;
  end while;
end process;
fair process tool \in Tools begin
Task: while TRUE do
    await st[self[1]][self[2]] # "end";
    with c = self[1], s = self[2], k = calls[c][s] do
      if st[c][s] = "new" /\ (c \in stopped \/ ~Gate(c, k)) then st[c][s] := "end"; \* refused
      elsif st[c][s] = "new" /\ Split then st[c][s] := "gated";
      elsif st[c][s] \in {"new", "gated"} then \* the decision and the lock are 1 step
        st[c][s] := "run"; mem[c] := mem[c] \cup Kind(k); held := IF k = "check" THEN held ELSE held \cup {self};
      elsif st[c][s] = "after" then
        st[c][s] := "end"; either held := held \ {self}; or skip; end either; \* afterTool can fail to come
      elsif seen[self] # -1 then \* the checker gives its answer
        either passVer := seen[self]; okVers := okVers \cup {seen[self]};
          if c = 2 /\ cycle = 1 /\ seen[self] = specVer then cycle := 2; end if;
        or skip; end either;
        seen[self] := -1; st[c][s] := "after";
      else
        either \* the effect; a check first takes its snapshot
          if k \in {"spec", "code"} then st[c][s] := "after"; else seen[self] := specVer + Cardinality(Kind(k)); end if;
          if k # "check" then write(c, k); end if;
        or await k = "translate"; seen[self] := specVer; \* the translation is the same
        or await c \in stopped; st[c][s] := "after"; if Late then late := late \cup Kind(k); end if;
        end either;
      end if;
    end with;
  end while; end process;
process env = <<0, 0>> begin
Env: while TRUE do
    either \* Abort: a person stops an open message
      await aborts < MaxAborts; aborts := aborts + 1;
      with c \in {d \in Convs : ~Ended(d)} do stopped := stopped \cup {c}; end with;
    or \* the worker stops: a call that ran is "interrupted", a call before its gate starts again
      await stops < MaxStops; stops := stops + 1;
      passVer := -1; held := {}; late := {}; mem := [c \in Convs |-> {}]; seen := [t \in Tools |-> -1];
      st := [c \in Convs |-> [s \in Slots |-> IF st[c][s] = "new" THEN "new" ELSE "end"]];
    or with k \in late do late := late \ {k}; write(0, k); end with; \* a write after the end of its call
    end either;
  end while; end process;
end algorithm; *)
\* BEGIN TRANSLATION (chksum(pcal) = "1930ad7d" /\ chksum(tla) = "dd2a92b6")
VARIABLES pc, specVer, passVer, okVers, calls, st, seen, mem, held, stopped, 
          late, msgs, stops, aborts, wrote, afterStop, cycle, badWrite

(* define statement *)
Kind(k) == IF k = "code" THEN {"code"} ELSE IF k = "check" THEN {} ELSE {"spec"}
Mem(c) == CASE Memory = "one" -> UNION {mem[d] : d \in Convs} [] Memory = "lockOnly" -> {} [] OTHER -> mem[c]
Locked == IF Memory \in {"lock", "lockOnly"} THEN UNION {Kind(calls[t[1]][t[2]]) : t \in held} ELSE {}
Gate(c, k) == /\ k = "code" => passVer = specVer
              /\ k # "check" => (Mem(c) \cup Locked) \subseteq Kind(k)
Ended(c) == \A s \in Slots : st[c][s] = "end"
NoUncheckedCodeWrite == ~badWrite
NoCodeWrite == ~wrote
NoCycle == cycle # 3
NoWriteAfterStop == ~afterStop
LockEnds == \A t \in Tools : (t \in held) ~> (t \notin held)


vars == << pc, specVer, passVer, okVers, calls, st, seen, mem, held, stopped, 
           late, msgs, stops, aborts, wrote, afterStop, cycle, badWrite >>

ProcSet == (Convs \X {0}) \cup (Tools) \cup {<<0, 0>>}

Init == (* Global variables *)
        /\ specVer = 0
        /\ passVer = -1
        /\ okVers = {}
        /\ calls = [c \in Convs |-> None]
        /\ st = [c \in Convs |-> [s \in Slots |-> "end"]]
        /\ seen = [t \in Tools |-> -1]
        /\ mem = [c \in Convs |-> {}]
        /\ held = {}
        /\ stopped = {}
        /\ late = {}
        /\ msgs = [c \in Convs |-> 0]
        /\ stops = 0
        /\ aborts = 0
        /\ wrote = FALSE
        /\ afterStop = FALSE
        /\ cycle = 0
        /\ badWrite = FALSE
        /\ pc = [self \in ProcSet |-> CASE self \in Convs \X {0} -> "Message"
                                        [] self \in Tools -> "Task"
                                        [] self = <<0, 0>> -> "Env"]

Message(self) == /\ pc[self] = "Message"
                 /\ IF msgs[self[1]] < (IF self[1] = 1 THEN 1 ELSE Messages)
                       THEN /\ \E k \in Answers:
                                 calls' = [calls EXCEPT ![self[1]] = k]
                            /\ st' = [st EXCEPT ![self[1]] = [s \in Slots |-> "new"]]
                            /\ stopped' = stopped \ {self[1]}
                            /\ mem' = (IF Memory = "one" THEN [d \in Convs |-> {}] ELSE [mem EXCEPT ![self[1]] = {}])
                            /\ pc' = [pc EXCEPT ![self] = "Wait"]
                       ELSE /\ pc' = [pc EXCEPT ![self] = "Done"]
                            /\ UNCHANGED << calls, st, mem, stopped >>
                 /\ UNCHANGED << specVer, passVer, okVers, seen, held, late, 
                                 msgs, stops, aborts, wrote, afterStop, cycle, 
                                 badWrite >>

Wait(self) == /\ pc[self] = "Wait"
              /\ Ended(self[1])
              /\ IF Release = "both"
                    THEN /\ held' = held \ ({self[1]} \X Slots)
                         /\ calls' = [calls EXCEPT ![self[1]] = None]
                    ELSE /\ TRUE
                         /\ UNCHANGED << calls, held >>
              /\ IF self[1] = 1 /\ cycle # 3
                    THEN /\ cycle' = 0
                    ELSE /\ TRUE
                         /\ cycle' = cycle
              /\ msgs' = [msgs EXCEPT ![self[1]] = msgs[self[1]] + 1]
              /\ pc' = [pc EXCEPT ![self] = "Message"]
              /\ UNCHANGED << specVer, passVer, okVers, st, seen, mem, stopped, 
                              late, stops, aborts, wrote, afterStop, badWrite >>

conv(self) == Message(self) \/ Wait(self)

Task(self) == /\ pc[self] = "Task"
              /\ st[self[1]][self[2]] # "end"
              /\ LET c == self[1] IN
                   LET s == self[2] IN
                     LET k == calls[c][s] IN
                       IF st[c][s] = "new" /\ (c \in stopped \/ ~Gate(c, k))
                          THEN /\ st' = [st EXCEPT ![c][s] = "end"]
                               /\ UNCHANGED << specVer, passVer, okVers, seen, 
                                               mem, held, late, wrote, 
                                               afterStop, cycle, badWrite >>
                          ELSE /\ IF st[c][s] = "new" /\ Split
                                     THEN /\ st' = [st EXCEPT ![c][s] = "gated"]
                                          /\ UNCHANGED << specVer, passVer, 
                                                          okVers, seen, mem, 
                                                          held, late, wrote, 
                                                          afterStop, cycle, 
                                                          badWrite >>
                                     ELSE /\ IF st[c][s] \in {"new", "gated"}
                                                THEN /\ st' = [st EXCEPT ![c][s] = "run"]
                                                     /\ mem' = [mem EXCEPT ![c] = mem[c] \cup Kind(k)]
                                                     /\ held' = (IF k = "check" THEN held ELSE held \cup {self})
                                                     /\ UNCHANGED << specVer, 
                                                                     passVer, 
                                                                     okVers, 
                                                                     seen, 
                                                                     late, 
                                                                     wrote, 
                                                                     afterStop, 
                                                                     cycle, 
                                                                     badWrite >>
                                                ELSE /\ IF st[c][s] = "after"
                                                           THEN /\ st' = [st EXCEPT ![c][s] = "end"]
                                                                /\ \/ /\ held' = held \ {self}
                                                                   \/ /\ TRUE
                                                                      /\ held' = held
                                                                /\ UNCHANGED << specVer, 
                                                                                passVer, 
                                                                                okVers, 
                                                                                seen, 
                                                                                late, 
                                                                                wrote, 
                                                                                afterStop, 
                                                                                cycle, 
                                                                                badWrite >>
                                                           ELSE /\ IF seen[self] # -1
                                                                      THEN /\ \/ /\ passVer' = seen[self]
                                                                                 /\ okVers' = (okVers \cup {seen[self]})
                                                                                 /\ IF c = 2 /\ cycle = 1 /\ seen[self] = specVer
                                                                                       THEN /\ cycle' = 2
                                                                                       ELSE /\ TRUE
                                                                                            /\ cycle' = cycle
                                                                              \/ /\ TRUE
                                                                                 /\ UNCHANGED <<passVer, okVers, cycle>>
                                                                           /\ seen' = [seen EXCEPT ![self] = -1]
                                                                           /\ st' = [st EXCEPT ![c][s] = "after"]
                                                                           /\ UNCHANGED << specVer, 
                                                                                           late, 
                                                                                           wrote, 
                                                                                           afterStop, 
                                                                                           badWrite >>
                                                                      ELSE /\ \/ /\ IF k \in {"spec", "code"}
                                                                                       THEN /\ st' = [st EXCEPT ![c][s] = "after"]
                                                                                            /\ seen' = seen
                                                                                       ELSE /\ seen' = [seen EXCEPT ![self] = specVer + Cardinality(Kind(k))]
                                                                                            /\ st' = st
                                                                                 /\ IF k # "check"
                                                                                       THEN /\ IF k = "code"
                                                                                                  THEN /\ wrote' = TRUE
                                                                                                       /\ badWrite' = (badWrite \/ specVer \notin okVers)
                                                                                                       /\ afterStop' = (afterStop \/ stops > 0)
                                                                                                       /\ IF c = 2 /\ cycle = 2
                                                                                                             THEN /\ cycle' = 3
                                                                                                             ELSE /\ TRUE
                                                                                                                  /\ cycle' = cycle
                                                                                                       /\ UNCHANGED specVer
                                                                                                  ELSE /\ specVer' = specVer + 1
                                                                                                       /\ cycle' = (IF c = 2 /\ ~Ended(1) THEN 1 ELSE IF cycle = 3 THEN 3 ELSE 0)
                                                                                                       /\ UNCHANGED << wrote, 
                                                                                                                       afterStop, 
                                                                                                                       badWrite >>
                                                                                       ELSE /\ TRUE
                                                                                            /\ UNCHANGED << specVer, 
                                                                                                            wrote, 
                                                                                                            afterStop, 
                                                                                                            cycle, 
                                                                                                            badWrite >>
                                                                                 /\ late' = late
                                                                              \/ /\ k = "translate"
                                                                                 /\ seen' = [seen EXCEPT ![self] = specVer]
                                                                                 /\ UNCHANGED <<specVer, st, late, wrote, afterStop, cycle, badWrite>>
                                                                              \/ /\ c \in stopped
                                                                                 /\ st' = [st EXCEPT ![c][s] = "after"]
                                                                                 /\ IF Late
                                                                                       THEN /\ late' = (late \cup Kind(k))
                                                                                       ELSE /\ TRUE
                                                                                            /\ late' = late
                                                                                 /\ UNCHANGED <<specVer, seen, wrote, afterStop, cycle, badWrite>>
                                                                           /\ UNCHANGED << passVer, 
                                                                                           okVers >>
                                                                /\ held' = held
                                                     /\ mem' = mem
              /\ pc' = [pc EXCEPT ![self] = "Task"]
              /\ UNCHANGED << calls, stopped, msgs, stops, aborts >>

tool(self) == Task(self)

Env == /\ pc[<<0, 0>>] = "Env"
       /\ \/ /\ aborts < MaxAborts
             /\ aborts' = aborts + 1
             /\ \E c \in {d \in Convs : ~Ended(d)}:
                  stopped' = (stopped \cup {c})
             /\ UNCHANGED <<specVer, passVer, st, seen, mem, held, late, stops, wrote, afterStop, cycle, badWrite>>
          \/ /\ stops < MaxStops
             /\ stops' = stops + 1
             /\ passVer' = -1
             /\ held' = {}
             /\ late' = {}
             /\ mem' = [c \in Convs |-> {}]
             /\ seen' = [t \in Tools |-> -1]
             /\ st' = [c \in Convs |-> [s \in Slots |-> IF st[c][s] = "new" THEN "new" ELSE "end"]]
             /\ UNCHANGED <<specVer, stopped, aborts, wrote, afterStop, cycle, badWrite>>
          \/ /\ \E k \in late:
                  /\ late' = late \ {k}
                  /\ IF k = "code"
                        THEN /\ wrote' = TRUE
                             /\ badWrite' = (badWrite \/ specVer \notin okVers)
                             /\ afterStop' = (afterStop \/ stops > 0)
                             /\ IF 0 = 2 /\ cycle = 2
                                   THEN /\ cycle' = 3
                                   ELSE /\ TRUE
                                        /\ cycle' = cycle
                             /\ UNCHANGED specVer
                        ELSE /\ specVer' = specVer + 1
                             /\ cycle' = (IF 0 = 2 /\ ~Ended(1) THEN 1 ELSE IF cycle = 3 THEN 3 ELSE 0)
                             /\ UNCHANGED << wrote, afterStop, badWrite >>
             /\ UNCHANGED <<passVer, st, seen, mem, held, stopped, stops, aborts>>
       /\ pc' = [pc EXCEPT ![<<0, 0>>] = "Env"]
       /\ UNCHANGED << okVers, calls, msgs >>

env == Env

Next == env
           \/ (\E self \in Convs \X {0}: conv(self))
           \/ (\E self \in Tools: tool(self))

Spec == /\ Init /\ [][Next]_vars
        /\ \A self \in Convs \X {0} : WF_vars(conv(self))
        /\ \A self \in Tools : WF_vars(tool(self))

\* END TRANSLATION 
====
