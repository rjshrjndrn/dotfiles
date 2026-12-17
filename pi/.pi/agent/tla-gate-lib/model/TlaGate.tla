---- MODULE TlaGate ----
(***************************************************************************)
(* Design model of the tla-gate pi extension.                              *)
(*                                                                         *)
(* One agent message holds K tool calls. Pi pre-checks them one at a time *)
(* (the tool_call hook, which is the gate), then runs the allowed calls    *)
(* together (pi-agent-core agent-loop.js, executeToolCallsParallel).       *)
(*                                                                         *)
(*   spec  = edit the spec file                                           *)
(*   code  = edit code that the spec guards                               *)
(*   check = run the model checker on the spec on disk                    *)
(*   translate = write the PlusCal translation into the spec file, then   *)
(*               read the spec on disk and check it                       *)
(***************************************************************************)
EXTENDS Integers, FiniteSets

CONSTANTS
  K,            \* tool calls in one message
  MaxMessages,  \* messages in one behavior
  BatchAware,   \* FALSE: naive gate. TRUE: the gate remembers its decisions in the message
  TranslateIsSpec \* FALSE: the gate counts translate as a check. TRUE: as a spec write

Slots == 1..K
Kinds == {"spec", "code", "check", "translate"}
MaxVer == K * MaxMessages

(* --algorithm TlaGate
variables
  good \in [0..MaxVer -> BOOLEAN],   \* the spec versions that the checker passes
  specVer = 0,                       \* version of the spec on disk
  passVer = -1,                      \* last version that passed the checker
  calls = [s \in Slots |-> "check"], \* tool calls of the current message
  allowed = [s \in Slots |-> FALSE], \* gate decision for each call
  running = FALSE,                   \* the allowed calls of the message run
  finished = {},                     \* calls of the message that ended
  msgs = 0,
  codeWrites = 0,
  badWrite = FALSE;                  \* a code write saw a spec that did not pass

define
  Passed == passVer = specVer
  \* An earlier call in this message is of this kind and the gate allowed it.
  AllowedBefore(kind, s) == \E t \in 1..(s - 1) : calls[t] = kind /\ allowed[t]

  \* Naive gate: block a code edit when the spec on disk has not passed.
  \* Batch-aware gate: also never allow a spec edit and a code edit in one message.
  \* With TranslateIsSpec, a translate call counts as a spec edit.
  SpecWriteBefore(s) ==
    AllowedBefore("spec", s) \/ (TranslateIsSpec /\ AllowedBefore("translate", s))
  Gate(kind, s) ==
    CASE kind = "code"      -> Passed /\ ~(BatchAware /\ SpecWriteBefore(s))
      [] kind = "spec"      -> ~(BatchAware /\ AllowedBefore("code", s))
      [] kind = "translate" -> ~(BatchAware /\ TranslateIsSpec /\ AllowedBefore("code", s))
      [] OTHER              -> TRUE

  TypeOK ==
    /\ specVer \in 0..MaxVer
    /\ passVer \in -1..MaxVer
    /\ calls \in [Slots -> Kinds]
    /\ allowed \in [Slots -> BOOLEAN]
    /\ finished \subseteq Slots

  NoUncheckedCodeWrite == ~badWrite

  \* Expected to fail: it shows that the gate does not block every code write.
  NoCodeWrite == codeWrites = 0
end define;

process agent = 0
variable s = 1;
begin
Message:
  while msgs < MaxMessages do
    with c \in [Slots -> Kinds] do calls := c end with;
    s := 1;
Preflight:
    while s <= K do
      allowed[s] := Gate(calls[s], s);
      s := s + 1;
    end while;
Run:
    running := TRUE;
    finished := {};
Wait:
    await finished = Slots;
    running := FALSE;
    msgs := msgs + 1;
  end while;
end process;

process tool \in Slots
variable seen = 0;
begin
Idle:
  while TRUE do
    await running /\ self \notin finished;
    if ~allowed[self] then
      finished := finished \cup {self};
    elsif calls[self] = "spec" then
      specVer := specVer + 1;
      finished := finished \cup {self};
    elsif calls[self] = "code" then
      codeWrites := codeWrites + 1;
      badWrite := badWrite \/ ~Passed;
      finished := finished \cup {self};
    elsif calls[self] = "translate" then
      \* The new translation can be the same as the old one.
      either specVer := specVer + 1 or skip end either;
TranslateRead:
      seen := specVer;
TranslateDone:
      if good[seen] then passVer := seen end if;
      finished := finished \cup {self};
    else
      seen := specVer;
CheckDone:
      if good[seen] then passVer := seen end if;
      finished := finished \cup {self};
    end if;
  end while;
end process;
end algorithm; *)

\* BEGIN TRANSLATION
VARIABLES pc, good, specVer, passVer, calls, allowed, running, finished, msgs, 
          codeWrites, badWrite

(* define statement *)
Passed == passVer = specVer

AllowedBefore(kind, s) == \E t \in 1..(s - 1) : calls[t] = kind /\ allowed[t]




SpecWriteBefore(s) ==
  AllowedBefore("spec", s) \/ (TranslateIsSpec /\ AllowedBefore("translate", s))
Gate(kind, s) ==
  CASE kind = "code"      -> Passed /\ ~(BatchAware /\ SpecWriteBefore(s))
    [] kind = "spec"      -> ~(BatchAware /\ AllowedBefore("code", s))
    [] kind = "translate" -> ~(BatchAware /\ TranslateIsSpec /\ AllowedBefore("code", s))
    [] OTHER              -> TRUE

TypeOK ==
  /\ specVer \in 0..MaxVer
  /\ passVer \in -1..MaxVer
  /\ calls \in [Slots -> Kinds]
  /\ allowed \in [Slots -> BOOLEAN]
  /\ finished \subseteq Slots

NoUncheckedCodeWrite == ~badWrite


NoCodeWrite == codeWrites = 0

VARIABLES s, seen

vars == << pc, good, specVer, passVer, calls, allowed, running, finished, 
           msgs, codeWrites, badWrite, s, seen >>

ProcSet == {0} \cup (Slots)

Init == (* Global variables *)
        /\ good \in [0..MaxVer -> BOOLEAN]
        /\ specVer = 0
        /\ passVer = -1
        /\ calls = [s \in Slots |-> "check"]
        /\ allowed = [s \in Slots |-> FALSE]
        /\ running = FALSE
        /\ finished = {}
        /\ msgs = 0
        /\ codeWrites = 0
        /\ badWrite = FALSE
        (* Process agent *)
        /\ s = 1
        (* Process tool *)
        /\ seen = [self \in Slots |-> 0]
        /\ pc = [self \in ProcSet |-> CASE self = 0 -> "Message"
                                        [] self \in Slots -> "Idle"]

Message == /\ pc[0] = "Message"
           /\ IF msgs < MaxMessages
                 THEN /\ \E c \in [Slots -> Kinds]:
                           calls' = c
                      /\ s' = 1
                      /\ pc' = [pc EXCEPT ![0] = "Preflight"]
                 ELSE /\ pc' = [pc EXCEPT ![0] = "Done"]
                      /\ UNCHANGED << calls, s >>
           /\ UNCHANGED << good, specVer, passVer, allowed, running, finished, 
                           msgs, codeWrites, badWrite, seen >>

Preflight == /\ pc[0] = "Preflight"
             /\ IF s <= K
                   THEN /\ allowed' = [allowed EXCEPT ![s] = Gate(calls[s], s)]
                        /\ s' = s + 1
                        /\ pc' = [pc EXCEPT ![0] = "Preflight"]
                   ELSE /\ pc' = [pc EXCEPT ![0] = "Run"]
                        /\ UNCHANGED << allowed, s >>
             /\ UNCHANGED << good, specVer, passVer, calls, running, finished, 
                             msgs, codeWrites, badWrite, seen >>

Run == /\ pc[0] = "Run"
       /\ running' = TRUE
       /\ finished' = {}
       /\ pc' = [pc EXCEPT ![0] = "Wait"]
       /\ UNCHANGED << good, specVer, passVer, calls, allowed, msgs, 
                       codeWrites, badWrite, s, seen >>

Wait == /\ pc[0] = "Wait"
        /\ finished = Slots
        /\ running' = FALSE
        /\ msgs' = msgs + 1
        /\ pc' = [pc EXCEPT ![0] = "Message"]
        /\ UNCHANGED << good, specVer, passVer, calls, allowed, finished, 
                        codeWrites, badWrite, s, seen >>

agent == Message \/ Preflight \/ Run \/ Wait

Idle(self) == /\ pc[self] = "Idle"
              /\ running /\ self \notin finished
              /\ IF ~allowed[self]
                    THEN /\ finished' = (finished \cup {self})
                         /\ pc' = [pc EXCEPT ![self] = "Idle"]
                         /\ UNCHANGED << specVer, codeWrites, badWrite, seen >>
                    ELSE /\ IF calls[self] = "spec"
                               THEN /\ specVer' = specVer + 1
                                    /\ finished' = (finished \cup {self})
                                    /\ pc' = [pc EXCEPT ![self] = "Idle"]
                                    /\ UNCHANGED << codeWrites, badWrite, seen >>
                               ELSE /\ IF calls[self] = "code"
                                          THEN /\ codeWrites' = codeWrites + 1
                                               /\ badWrite' = (badWrite \/ ~Passed)
                                               /\ finished' = (finished \cup {self})
                                               /\ pc' = [pc EXCEPT ![self] = "Idle"]
                                               /\ UNCHANGED << specVer, seen >>
                                          ELSE /\ IF calls[self] = "translate"
                                                     THEN /\ \/ /\ specVer' = specVer + 1
                                                             \/ /\ TRUE
                                                                /\ UNCHANGED specVer
                                                          /\ pc' = [pc EXCEPT ![self] = "TranslateRead"]
                                                          /\ seen' = seen
                                                     ELSE /\ seen' = [seen EXCEPT ![self] = specVer]
                                                          /\ pc' = [pc EXCEPT ![self] = "CheckDone"]
                                                          /\ UNCHANGED specVer
                                               /\ UNCHANGED << finished, 
                                                               codeWrites, 
                                                               badWrite >>
              /\ UNCHANGED << good, passVer, calls, allowed, running, msgs, s >>

TranslateRead(self) == /\ pc[self] = "TranslateRead"
                       /\ seen' = [seen EXCEPT ![self] = specVer]
                       /\ pc' = [pc EXCEPT ![self] = "TranslateDone"]
                       /\ UNCHANGED << good, specVer, passVer, calls, allowed, 
                                       running, finished, msgs, codeWrites, 
                                       badWrite, s >>

TranslateDone(self) == /\ pc[self] = "TranslateDone"
                       /\ IF good[seen[self]]
                             THEN /\ passVer' = seen[self]
                             ELSE /\ TRUE
                                  /\ UNCHANGED passVer
                       /\ finished' = (finished \cup {self})
                       /\ pc' = [pc EXCEPT ![self] = "Idle"]
                       /\ UNCHANGED << good, specVer, calls, allowed, running, 
                                       msgs, codeWrites, badWrite, s, seen >>

CheckDone(self) == /\ pc[self] = "CheckDone"
                   /\ IF good[seen[self]]
                         THEN /\ passVer' = seen[self]
                         ELSE /\ TRUE
                              /\ UNCHANGED passVer
                   /\ finished' = (finished \cup {self})
                   /\ pc' = [pc EXCEPT ![self] = "Idle"]
                   /\ UNCHANGED << good, specVer, calls, allowed, running, 
                                   msgs, codeWrites, badWrite, s, seen >>

tool(self) == Idle(self) \/ TranslateRead(self) \/ TranslateDone(self)
                 \/ CheckDone(self)

Next == agent
           \/ (\E self \in Slots: tool(self))

Spec == Init /\ [][Next]_vars

\* END TRANSLATION
====
