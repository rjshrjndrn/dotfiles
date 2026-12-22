---- MODULE Sec ----
(***************************************************************************)
(* Design model of the /sec extension: a secret lives in the pi heap and   *)
(* goes into one bash call only. Bash output is redacted before any other  *)
(* code sees it.                                                           *)
(*                                                                         *)
(* Facts from the code (pi 1.10.0, verify on update):                      *)
(*  - The bash tool sends each stdout/stderr pipe chunk to onData          *)
(*    (dist/core/tools/bash.js:113-114). A chunk boundary can split a      *)
(*    secret value in two.                                                 *)
(*  - onData feeds the OutputAccumulator. It writes raw chunks to          *)
(*    /tmp/pi-*.log (output-accumulator.js:210-218) and feeds stream       *)
(*    updates and the result. tool_result hooks run later, in extension    *)
(*    load order, and acm.ts:441 caches results before a later extension.  *)
(*    So "sink" below = accumulator, temp log, stream, ACM, JSONL, LLM.    *)
(*  - createBashTool(cwd, {operations, spawnHook}) lets the extension wrap *)
(*    onData (bash.d.ts:73-84), so redaction can run before the sink.      *)
(*  - /reload rebuilds the extension module; globalThis stays.             *)
(*                                                                         *)
(* Rules:                                                                  *)
(*  NoLeak  - no sink gets a whole raw value of a protected secret. A      *)
(*            secret is protected for a call while it is registered, or    *)
(*            when it was in the store when the call started.              *)
(*  Usable  - a call that names a registered secret gets it.               *)
(*  Drained - every call ends, with no output held back.                   *)
(*                                                                         *)
(* Variants:                                                               *)
(*  Redact    "hook"     redact only in tool_result (after the sink)       *)
(*            "chunk"    redact each onData chunk alone                    *)
(*            "holdback" keep a possible start of a value for the next     *)
(*                       chunk, flush it at the end                        *)
(*  RedactSet "live"     redact with the store at chunk time               *)
(*            "snap"     store at call start + store at chunk time         *)
(*  Store     "module"   Map in the module (lost on /reload)               *)
(*            "global"   Map on globalThis (lives for the process)         *)
(***************************************************************************)
EXTENDS Integers, Sequences, FiniteSets

CONSTANTS Secrets, Calls, MaxOps, Redact, RedactSet, Store

\* Output token: <<"F", s>> whole value, <<"H1", s>>/<<"H2", s>> the two
\* halves of a value split by a chunk boundary, <<"R", "-">> redacted.
Tok(k, s) == <<k, s>>
RTok == <<"R", "-">>

\* The redactor sees a whole value when both halves are in one string.
RECURSIVE Merge(_)
Merge(q) ==
  IF Len(q) < 2 THEN q
  ELSE IF q[1][1] = "H1" /\ q[2][1] = "H2" /\ q[1][2] = q[2][2]
       THEN Merge(<<Tok("F", q[1][2])>> \o Tail(Tail(q)))
       ELSE <<q[1]>> \o Merge(Tail(q))

Red(q, rs) ==
  LET m == Merge(q) IN
  [i \in 1..Len(m) |-> IF m[i][1] = "F" /\ m[i][2] \in rs THEN RTok ELSE m[i]]

\* The end of the string can be the start of a value.
Holds(j) == Len(j) > 0 /\ j[Len(j)][1] = "H1"

Out(j, rs) ==
  CASE Redact = "hook"  -> j
    [] Redact = "chunk" -> Red(j, rs)
    [] OTHER            -> IF Holds(j) THEN Red(SubSeq(j, 1, Len(j) - 1), rs)
                                       ELSE Red(j, rs)

Keep(j) == IF Redact = "holdback" /\ Holds(j) THEN <<j[Len(j)]>> ELSE <<>>

Flush(j, rs) == IF Redact = "hook" THEN j ELSE Red(j, rs)

\* New output makes a whole raw value show in the sink: inside out, or
\* out starts with the second half of a raw first half already in the sink.
HasFull(q, prot) ==
  LET m == Merge(q) IN \E i \in 1..Len(m) : m[i][1] = "F" /\ m[i][2] \in prot
NewFull(t, out, prot) ==
  \/ HasFull(out, prot)
  \/ /\ Len(t) = 1 /\ Len(out) > 0
     /\ t[1][1] = "H1" /\ out[1][1] = "H2"
     /\ t[1][2] = out[1][2] /\ out[1][2] \in prot

(* --algorithm Sec
variables
  store = {},                        \* secrets the extension holds now
  registered = {},                   \* secrets the user added and did not remove
  given = [c \in Calls |-> {}],      \* secrets in the env of the call
  snap = [c \in Calls |-> {}],       \* store at call start
  held = [c \in Calls |-> <<>>],     \* output kept back by the redactor
  tail = [c \in Calls |-> <<>>],     \* last token that went to the sink
  redacted = [c \in Calls |-> FALSE],
  leaks = 0,
  unusable = 0,
  ops = 0;

define
  RS(c) == IF RedactSet = "snap" THEN snap[c] \cup store ELSE store
  Prot(c) == registered \cup snap[c]

  TypeOK ==
    /\ store \subseteq Secrets /\ registered \subseteq Secrets
    /\ \A c \in Calls : given[c] \subseteq Secrets /\ snap[c] \subseteq Secrets
    /\ \A c \in Calls : Len(held[c]) <= 1 /\ Len(tail[c]) <= 1
    /\ leaks \in Nat /\ unusable \in Nat /\ ops \in 0..MaxOps

  NoLeak == leaks = 0
  Usable == unusable = 0
  Drained == <>(\A c \in Calls : pc[c] = "Done" /\ held[c] = <<>>)

  \* Reach: must FAIL on the design. A call gets a secret and redacts it.
  NeverUsedAndRedacted == ~\E c \in Calls : given[c] # {} /\ redacted[c]
end define;

\* One onData event, or the flush at the end: out goes to the sink.
macro Emit(out, keep) begin
  if NewFull(tail[self], out, Prot(self)) then leaks := leaks + 1; end if;
  if Len(out) > 0 then tail[self] := <<out[Len(out)]>>; end if;
  if \E i \in 1..Len(out) : out[i] = RTok then redacted[self] := TRUE; end if;
  held[self] := keep;
end macro;

fair process call \in Calls
variables o = "none", split = FALSE;
begin
Spawn:
  \* spawnHook: env holds only the named secrets that the store has.
  with names \in SUBSET Secrets do
    given[self] := names \cap store;
    if names \cap store # names \cap registered then unusable := unusable + 1; end if;
  end with;
  snap[self] := store;
Pick:
  \* Output can hold any secret value: from env, a file, or a remote reply.
  with x \in Secrets \cup {"none"}, sp \in BOOLEAN do o := x; split := sp; end with;
Data1:
  if o # "none" then
    if split then
      Emit(Out(held[self] \o <<Tok("H1", o)>>, RS(self)), Keep(held[self] \o <<Tok("H1", o)>>));
    else
      Emit(Out(held[self] \o <<Tok("F", o)>>, RS(self)), Keep(held[self] \o <<Tok("F", o)>>));
    end if;
  end if;
Data2:
  if o # "none" /\ split then
    either
      Emit(Out(held[self] \o <<Tok("H2", o)>>, RS(self)), Keep(held[self] \o <<Tok("H2", o)>>));
    or
      skip; \* timeout or abort kills the process before the rest
    end either;
  end if;
Finish:
  Emit(Flush(held[self], RS(self)), <<>>);
end process;

fair process user = "user"
begin
U:
  while ops < MaxOps do
    either
      with s \in Secrets do store := store \cup {s}; registered := registered \cup {s}; end with;
    or
      with s \in Secrets do store := store \ {s}; registered := registered \ {s}; end with;
    or
      if Store = "module" then store := {}; end if; \* /reload
    end either;
    ops := ops + 1;
  end while;
end process;
end algorithm *)
\* BEGIN TRANSLATION (chksum(pcal) = "6e719770" /\ chksum(tla) = "48ae14e8")
VARIABLES pc, store, registered, given, snap, held, tail, redacted, leaks, 
          unusable, ops

(* define statement *)
RS(c) == IF RedactSet = "snap" THEN snap[c] \cup store ELSE store
Prot(c) == registered \cup snap[c]

TypeOK ==
  /\ store \subseteq Secrets /\ registered \subseteq Secrets
  /\ \A c \in Calls : given[c] \subseteq Secrets /\ snap[c] \subseteq Secrets
  /\ \A c \in Calls : Len(held[c]) <= 1 /\ Len(tail[c]) <= 1
  /\ leaks \in Nat /\ unusable \in Nat /\ ops \in 0..MaxOps

NoLeak == leaks = 0
Usable == unusable = 0
Drained == <>(\A c \in Calls : pc[c] = "Done" /\ held[c] = <<>>)


NeverUsedAndRedacted == ~\E c \in Calls : given[c] # {} /\ redacted[c]

VARIABLES o, split

vars == << pc, store, registered, given, snap, held, tail, redacted, leaks, 
           unusable, ops, o, split >>

ProcSet == (Calls) \cup {"user"}

Init == (* Global variables *)
        /\ store = {}
        /\ registered = {}
        /\ given = [c \in Calls |-> {}]
        /\ snap = [c \in Calls |-> {}]
        /\ held = [c \in Calls |-> <<>>]
        /\ tail = [c \in Calls |-> <<>>]
        /\ redacted = [c \in Calls |-> FALSE]
        /\ leaks = 0
        /\ unusable = 0
        /\ ops = 0
        (* Process call *)
        /\ o = [self \in Calls |-> "none"]
        /\ split = [self \in Calls |-> FALSE]
        /\ pc = [self \in ProcSet |-> CASE self \in Calls -> "Spawn"
                                        [] self = "user" -> "U"]

Spawn(self) == /\ pc[self] = "Spawn"
               /\ \E names \in SUBSET Secrets:
                    /\ given' = [given EXCEPT ![self] = names \cap store]
                    /\ IF names \cap store # names \cap registered
                          THEN /\ unusable' = unusable + 1
                          ELSE /\ TRUE
                               /\ UNCHANGED unusable
               /\ snap' = [snap EXCEPT ![self] = store]
               /\ pc' = [pc EXCEPT ![self] = "Pick"]
               /\ UNCHANGED << store, registered, held, tail, redacted, leaks, 
                               ops, o, split >>

Pick(self) == /\ pc[self] = "Pick"
              /\ \E x \in Secrets \cup {"none"}:
                   \E sp \in BOOLEAN:
                     /\ o' = [o EXCEPT ![self] = x]
                     /\ split' = [split EXCEPT ![self] = sp]
              /\ pc' = [pc EXCEPT ![self] = "Data1"]
              /\ UNCHANGED << store, registered, given, snap, held, tail, 
                              redacted, leaks, unusable, ops >>

Data1(self) == /\ pc[self] = "Data1"
               /\ IF o[self] # "none"
                     THEN /\ IF split[self]
                                THEN /\ IF NewFull(tail[self], (Out(held[self] \o <<Tok("H1", o[self])>>, RS(self))), Prot(self))
                                           THEN /\ leaks' = leaks + 1
                                           ELSE /\ TRUE
                                                /\ leaks' = leaks
                                     /\ IF Len((Out(held[self] \o <<Tok("H1", o[self])>>, RS(self)))) > 0
                                           THEN /\ tail' = [tail EXCEPT ![self] = <<(Out(held[self] \o <<Tok("H1", o[self])>>, RS(self)))[Len((Out(held[self] \o <<Tok("H1", o[self])>>, RS(self))))]>>]
                                           ELSE /\ TRUE
                                                /\ tail' = tail
                                     /\ IF \E i \in 1..Len((Out(held[self] \o <<Tok("H1", o[self])>>, RS(self)))) : (Out(held[self] \o <<Tok("H1", o[self])>>, RS(self)))[i] = RTok
                                           THEN /\ redacted' = [redacted EXCEPT ![self] = TRUE]
                                           ELSE /\ TRUE
                                                /\ UNCHANGED redacted
                                     /\ held' = [held EXCEPT ![self] = Keep(held[self] \o <<Tok("H1", o[self])>>)]
                                ELSE /\ IF NewFull(tail[self], (Out(held[self] \o <<Tok("F", o[self])>>, RS(self))), Prot(self))
                                           THEN /\ leaks' = leaks + 1
                                           ELSE /\ TRUE
                                                /\ leaks' = leaks
                                     /\ IF Len((Out(held[self] \o <<Tok("F", o[self])>>, RS(self)))) > 0
                                           THEN /\ tail' = [tail EXCEPT ![self] = <<(Out(held[self] \o <<Tok("F", o[self])>>, RS(self)))[Len((Out(held[self] \o <<Tok("F", o[self])>>, RS(self))))]>>]
                                           ELSE /\ TRUE
                                                /\ tail' = tail
                                     /\ IF \E i \in 1..Len((Out(held[self] \o <<Tok("F", o[self])>>, RS(self)))) : (Out(held[self] \o <<Tok("F", o[self])>>, RS(self)))[i] = RTok
                                           THEN /\ redacted' = [redacted EXCEPT ![self] = TRUE]
                                           ELSE /\ TRUE
                                                /\ UNCHANGED redacted
                                     /\ held' = [held EXCEPT ![self] = Keep(held[self] \o <<Tok("F", o[self])>>)]
                     ELSE /\ TRUE
                          /\ UNCHANGED << held, tail, redacted, leaks >>
               /\ pc' = [pc EXCEPT ![self] = "Data2"]
               /\ UNCHANGED << store, registered, given, snap, unusable, ops, 
                               o, split >>

Data2(self) == /\ pc[self] = "Data2"
               /\ IF o[self] # "none" /\ split[self]
                     THEN /\ \/ /\ IF NewFull(tail[self], (Out(held[self] \o <<Tok("H2", o[self])>>, RS(self))), Prot(self))
                                      THEN /\ leaks' = leaks + 1
                                      ELSE /\ TRUE
                                           /\ leaks' = leaks
                                /\ IF Len((Out(held[self] \o <<Tok("H2", o[self])>>, RS(self)))) > 0
                                      THEN /\ tail' = [tail EXCEPT ![self] = <<(Out(held[self] \o <<Tok("H2", o[self])>>, RS(self)))[Len((Out(held[self] \o <<Tok("H2", o[self])>>, RS(self))))]>>]
                                      ELSE /\ TRUE
                                           /\ tail' = tail
                                /\ IF \E i \in 1..Len((Out(held[self] \o <<Tok("H2", o[self])>>, RS(self)))) : (Out(held[self] \o <<Tok("H2", o[self])>>, RS(self)))[i] = RTok
                                      THEN /\ redacted' = [redacted EXCEPT ![self] = TRUE]
                                      ELSE /\ TRUE
                                           /\ UNCHANGED redacted
                                /\ held' = [held EXCEPT ![self] = Keep(held[self] \o <<Tok("H2", o[self])>>)]
                             \/ /\ TRUE
                                /\ UNCHANGED <<held, tail, redacted, leaks>>
                     ELSE /\ TRUE
                          /\ UNCHANGED << held, tail, redacted, leaks >>
               /\ pc' = [pc EXCEPT ![self] = "Finish"]
               /\ UNCHANGED << store, registered, given, snap, unusable, ops, 
                               o, split >>

Finish(self) == /\ pc[self] = "Finish"
                /\ IF NewFull(tail[self], (Flush(held[self], RS(self))), Prot(self))
                      THEN /\ leaks' = leaks + 1
                      ELSE /\ TRUE
                           /\ leaks' = leaks
                /\ IF Len((Flush(held[self], RS(self)))) > 0
                      THEN /\ tail' = [tail EXCEPT ![self] = <<(Flush(held[self], RS(self)))[Len((Flush(held[self], RS(self))))]>>]
                      ELSE /\ TRUE
                           /\ tail' = tail
                /\ IF \E i \in 1..Len((Flush(held[self], RS(self)))) : (Flush(held[self], RS(self)))[i] = RTok
                      THEN /\ redacted' = [redacted EXCEPT ![self] = TRUE]
                      ELSE /\ TRUE
                           /\ UNCHANGED redacted
                /\ held' = [held EXCEPT ![self] = <<>>]
                /\ pc' = [pc EXCEPT ![self] = "Done"]
                /\ UNCHANGED << store, registered, given, snap, unusable, ops, 
                                o, split >>

call(self) == Spawn(self) \/ Pick(self) \/ Data1(self) \/ Data2(self)
                 \/ Finish(self)

U == /\ pc["user"] = "U"
     /\ IF ops < MaxOps
           THEN /\ \/ /\ \E s \in Secrets:
                           /\ store' = (store \cup {s})
                           /\ registered' = (registered \cup {s})
                   \/ /\ \E s \in Secrets:
                           /\ store' = store \ {s}
                           /\ registered' = registered \ {s}
                   \/ /\ IF Store = "module"
                            THEN /\ store' = {}
                            ELSE /\ TRUE
                                 /\ store' = store
                      /\ UNCHANGED registered
                /\ ops' = ops + 1
                /\ pc' = [pc EXCEPT !["user"] = "U"]
           ELSE /\ pc' = [pc EXCEPT !["user"] = "Done"]
                /\ UNCHANGED << store, registered, ops >>
     /\ UNCHANGED << given, snap, held, tail, redacted, leaks, unusable, o, 
                     split >>

user == U

(* Allow infinite stuttering to prevent deadlock on termination. *)
Terminating == /\ \A self \in ProcSet: pc[self] = "Done"
               /\ UNCHANGED vars

Next == user
           \/ (\E self \in Calls: call(self))
           \/ Terminating

Spec == /\ Init /\ [][Next]_vars
        /\ \A self \in Calls : WF_vars(call(self))
        /\ WF_vars(user)

Termination == <>(\A self \in ProcSet: pc[self] = "Done")

\* END TRANSLATION 
====
