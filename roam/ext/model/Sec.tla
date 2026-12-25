---- MODULE Sec ----
(***************************************************************************)
(* The secrets of a Roam session. From the user's sec-lib/model/Sec.tla,   *)
(* with new actors: a worker that stops and starts, a second client that   *)
(* reads live output, and a person who gives, replaces and removes a value *)
(* while commands print.                                                   *)
(*                                                                         *)
(* 1 name and 2 values are sufficient: each rule is about 1 name.          *)
(* The model learns the name from a note on the main conversation. A copy  *)
(* of the session has the note only; a subagent has its own conversation.  *)
(* `seen` is each place after the cleaner: live output, store, output      *)
(* file, log. A command can print any value, also from a file.             *)
(*                                                                         *)
(* Rules                                                                   *)
(*  NoLeak  - nobody sees a whole value that was given in this worker      *)
(*            life, also a replaced or removed one.                        *)
(*  NoEmpty - no command starts with a name whose value is lost, also     *)
(*            after /cc -d, in a copy, and in a subagent.                  *)
(*  Ends    - each /cc and each command ends.                              *)
(*                                                                         *)
(* Design, and the bug of each constant                                    *)
(*  Clean  "hold"   keep a possible start of a value for the next chunk    *)
(*         "chunk"  clean each chunk alone                                 *)
(*         "hook"   clean only the result, in afterTool                    *)
(*  Keep   "all"    clean each value of this worker life                   *)
(*         "live"   forget a replaced or removed value                     *)
(*  Lost   "block"  refuse a command with a lost name                      *)
(*         "run"    run it with an empty value                             *)
(*  Names  "all"    a command knows the notes of each conversation         *)
(*         "own"    only those of its own conversation                     *)
(*  Order  "name"   store the name, then use the value                     *)
(*         "value"  use the value, then store the name                     *)
(*  Raw    "refuse" no first value while a command runs without cleaner    *)
(*         "allow"  take it                                                *)
(*  Memory "global" a reload of the plugins keeps the values               *)
(*         "module" a reload loses them                                    *)
(***************************************************************************)
EXTENDS Integers, FiniteSets
CONSTANTS Values, Calls, MaxOps, MaxStops, Clean, Keep, Lost, Names, Order, Raw, Memory, None

(* --algorithm Sec
variables
  life = 0, up = TRUE,           \* the worker process
  name = FALSE, noted = FALSE,   \* in the store: the name; the note, which a copy has too
  held = None, every = {},       \* in the memory of the worker
  runs = {}, raw = {},           \* commands that run; those without the cleaner
  \* For the rules only: what the person gave, what others saw.
  given = {}, owned = FALSE, seen = {}, empty = FALSE,
  used = {}, cleaned = {}, blocked = FALSE;

define
  TypeOK == held \in Values \cup {None} /\ every \subseteq Values /\ raw \subseteq runs
  NoLeak == seen = {}
  NoEmpty == ~empty
  Ends == <>(\A p \in DOMAIN pc : pc[p] = "Done")
  NeverUsed == used \cap cleaned = {}
  NeverBlocked == ~blocked
end define;

macro Show(x) begin if x \in given then seen := seen \cup {x}; end if; end macro;

fair process worker = "worker"
variables left = MaxStops;
begin
W: while left > 0 do
     left := left - 1;
     either      \* it stops: idle, a crash, a restart of the server
       up := FALSE; life := life + 1; held := None; every := {}; given := {}; runs := {}; raw := {};
       with copy \in BOOLEAN do if copy then name := FALSE; owned := noted; end if; end with;
S:     up := TRUE;
     or          \* a reload of the plugins in the same process
       if Memory = "module" then held := None; every := {}; end if;
     or skip; end either;
   end while;
end process;

fair process person = "person"
variables ops = MaxOps, v = None, mine = 0;
begin
P: while ops > 0 do
     ops := ops - 1;
     either      \* /cc NAME
Put:   await up; mine := life;
       if Raw = "allow" \/ raw = {} then
         with new \in Values do v := new; end with; given := given \cup {v};
         every := IF Keep = "all" THEN every \cup {v} ELSE {v};
         if Order = "value" then held := v; owned := TRUE; end if;
Name:    if mine = life then name := TRUE; else goto P; end if;
Hold:    if mine = life /\ Order = "name" then held := v; owned := TRUE; end if;
Note:    if mine = life then noted := TRUE; end if;
       end if;
     or          \* /cc -d NAME
Drop:  await up; mine := life; held := None; owned := noted;
       if Keep = "live" then every := {}; end if;
Unname: if mine = life then name := FALSE; end if;
     end either;
   end while;
end process;

fair process call \in Calls
variables at = 0, names = FALSE, known = FALSE, buf = None, half = None;
begin
Look:  await up; at := life; with n \in BOOLEAN, sub \in BOOLEAN do
         names := n; known := name \/ (noted /\ (Names = "all" \/ ~sub));
       end with;
Start: if at # life then goto Done;                                  \* the stop ended the call
       elsif names /\ held = None /\ (known \/ every # {}) /\ Lost = "block" then blocked := TRUE; goto Done;
       else
         runs := runs \cup {self}; empty := empty \/ (names /\ held = None /\ owned);
         if names /\ held # None then used := used \cup {self}; end if;
         if every = {} then raw := raw \cup {self}; end if;
       end if;
Print: with y \in Values, split \in BOOLEAN do                       \* from its environment or a file
         if self \notin runs then skip;
         elsif Clean = "hook" \/ self \in raw \/ y \notin every then
           if split then half := IF y \in given THEN y ELSE None; else Show(y); end if;
         elsif ~split then cleaned := cleaned \cup {self};
         elsif Clean = "hold" then buf := y;
         else half := y;
         end if;
       end with;
Rest:  if self \in runs then                                         \* the other half, if there is one
         if half # None then Show(half);
         elsif buf # None then
           if buf \in every then cleaned := cleaned \cup {self}; else Show(buf); end if;
         end if;
       end if;
End:   runs := runs \ {self}; raw := raw \ {self};                   \* later output goes nowhere
end process;
end algorithm *)
\* BEGIN TRANSLATION (chksum(pcal) = "aa20cafa" /\ chksum(tla) = "969f76e5")
VARIABLES pc, life, up, name, noted, held, every, runs, raw, given, owned, 
          seen, empty, used, cleaned, blocked

(* define statement *)
TypeOK == held \in Values \cup {None} /\ every \subseteq Values /\ raw \subseteq runs
NoLeak == seen = {}
NoEmpty == ~empty
Ends == <>(\A p \in DOMAIN pc : pc[p] = "Done")
NeverUsed == used \cap cleaned = {}
NeverBlocked == ~blocked

VARIABLES left, ops, v, mine, at, names, known, buf, half

vars == << pc, life, up, name, noted, held, every, runs, raw, given, owned, 
           seen, empty, used, cleaned, blocked, left, ops, v, mine, at, names, 
           known, buf, half >>

ProcSet == {"worker"} \cup {"person"} \cup (Calls)

Init == (* Global variables *)
        /\ life = 0
        /\ up = TRUE
        /\ name = FALSE
        /\ noted = FALSE
        /\ held = None
        /\ every = {}
        /\ runs = {}
        /\ raw = {}
        /\ given = {}
        /\ owned = FALSE
        /\ seen = {}
        /\ empty = FALSE
        /\ used = {}
        /\ cleaned = {}
        /\ blocked = FALSE
        (* Process worker *)
        /\ left = MaxStops
        (* Process person *)
        /\ ops = MaxOps
        /\ v = None
        /\ mine = 0
        (* Process call *)
        /\ at = [self \in Calls |-> 0]
        /\ names = [self \in Calls |-> FALSE]
        /\ known = [self \in Calls |-> FALSE]
        /\ buf = [self \in Calls |-> None]
        /\ half = [self \in Calls |-> None]
        /\ pc = [self \in ProcSet |-> CASE self = "worker" -> "W"
                                        [] self = "person" -> "P"
                                        [] self \in Calls -> "Look"]

W == /\ pc["worker"] = "W"
     /\ IF left > 0
           THEN /\ left' = left - 1
                /\ \/ /\ up' = FALSE
                      /\ life' = life + 1
                      /\ held' = None
                      /\ every' = {}
                      /\ given' = {}
                      /\ runs' = {}
                      /\ raw' = {}
                      /\ \E copy \in BOOLEAN:
                           IF copy
                              THEN /\ name' = FALSE
                                   /\ owned' = noted
                              ELSE /\ TRUE
                                   /\ UNCHANGED << name, owned >>
                      /\ pc' = [pc EXCEPT !["worker"] = "S"]
                   \/ /\ IF Memory = "module"
                            THEN /\ held' = None
                                 /\ every' = {}
                            ELSE /\ TRUE
                                 /\ UNCHANGED << held, every >>
                      /\ pc' = [pc EXCEPT !["worker"] = "W"]
                      /\ UNCHANGED <<life, up, name, runs, raw, given, owned>>
                   \/ /\ TRUE
                      /\ pc' = [pc EXCEPT !["worker"] = "W"]
                      /\ UNCHANGED <<life, up, name, held, every, runs, raw, given, owned>>
           ELSE /\ pc' = [pc EXCEPT !["worker"] = "Done"]
                /\ UNCHANGED << life, up, name, held, every, runs, raw, given, 
                                owned, left >>
     /\ UNCHANGED << noted, seen, empty, used, cleaned, blocked, ops, v, mine, 
                     at, names, known, buf, half >>

S == /\ pc["worker"] = "S"
     /\ up' = TRUE
     /\ pc' = [pc EXCEPT !["worker"] = "W"]
     /\ UNCHANGED << life, name, noted, held, every, runs, raw, given, owned, 
                     seen, empty, used, cleaned, blocked, left, ops, v, mine, 
                     at, names, known, buf, half >>

worker == W \/ S

P == /\ pc["person"] = "P"
     /\ IF ops > 0
           THEN /\ ops' = ops - 1
                /\ \/ /\ pc' = [pc EXCEPT !["person"] = "Put"]
                   \/ /\ pc' = [pc EXCEPT !["person"] = "Drop"]
           ELSE /\ pc' = [pc EXCEPT !["person"] = "Done"]
                /\ ops' = ops
     /\ UNCHANGED << life, up, name, noted, held, every, runs, raw, given, 
                     owned, seen, empty, used, cleaned, blocked, left, v, mine, 
                     at, names, known, buf, half >>

Put == /\ pc["person"] = "Put"
       /\ up
       /\ mine' = life
       /\ IF Raw = "allow" \/ raw = {}
             THEN /\ \E new \in Values:
                       v' = new
                  /\ given' = (given \cup {v'})
                  /\ every' = (IF Keep = "all" THEN every \cup {v'} ELSE {v'})
                  /\ IF Order = "value"
                        THEN /\ held' = v'
                             /\ owned' = TRUE
                        ELSE /\ TRUE
                             /\ UNCHANGED << held, owned >>
                  /\ pc' = [pc EXCEPT !["person"] = "Name"]
             ELSE /\ pc' = [pc EXCEPT !["person"] = "P"]
                  /\ UNCHANGED << held, every, given, owned, v >>
       /\ UNCHANGED << life, up, name, noted, runs, raw, seen, empty, used, 
                       cleaned, blocked, left, ops, at, names, known, buf, 
                       half >>

Name == /\ pc["person"] = "Name"
        /\ IF mine = life
              THEN /\ name' = TRUE
                   /\ pc' = [pc EXCEPT !["person"] = "Hold"]
              ELSE /\ pc' = [pc EXCEPT !["person"] = "P"]
                   /\ name' = name
        /\ UNCHANGED << life, up, noted, held, every, runs, raw, given, owned, 
                        seen, empty, used, cleaned, blocked, left, ops, v, 
                        mine, at, names, known, buf, half >>

Hold == /\ pc["person"] = "Hold"
        /\ IF mine = life /\ Order = "name"
              THEN /\ held' = v
                   /\ owned' = TRUE
              ELSE /\ TRUE
                   /\ UNCHANGED << held, owned >>
        /\ pc' = [pc EXCEPT !["person"] = "Note"]
        /\ UNCHANGED << life, up, name, noted, every, runs, raw, given, seen, 
                        empty, used, cleaned, blocked, left, ops, v, mine, at, 
                        names, known, buf, half >>

Note == /\ pc["person"] = "Note"
        /\ IF mine = life
              THEN /\ noted' = TRUE
              ELSE /\ TRUE
                   /\ noted' = noted
        /\ pc' = [pc EXCEPT !["person"] = "P"]
        /\ UNCHANGED << life, up, name, held, every, runs, raw, given, owned, 
                        seen, empty, used, cleaned, blocked, left, ops, v, 
                        mine, at, names, known, buf, half >>

Drop == /\ pc["person"] = "Drop"
        /\ up
        /\ mine' = life
        /\ held' = None
        /\ owned' = noted
        /\ IF Keep = "live"
              THEN /\ every' = {}
              ELSE /\ TRUE
                   /\ every' = every
        /\ pc' = [pc EXCEPT !["person"] = "Unname"]
        /\ UNCHANGED << life, up, name, noted, runs, raw, given, seen, empty, 
                        used, cleaned, blocked, left, ops, v, at, names, known, 
                        buf, half >>

Unname == /\ pc["person"] = "Unname"
          /\ IF mine = life
                THEN /\ name' = FALSE
                ELSE /\ TRUE
                     /\ name' = name
          /\ pc' = [pc EXCEPT !["person"] = "P"]
          /\ UNCHANGED << life, up, noted, held, every, runs, raw, given, 
                          owned, seen, empty, used, cleaned, blocked, left, 
                          ops, v, mine, at, names, known, buf, half >>

person == P \/ Put \/ Name \/ Hold \/ Note \/ Drop \/ Unname

Look(self) == /\ pc[self] = "Look"
              /\ up
              /\ at' = [at EXCEPT ![self] = life]
              /\ \E n \in BOOLEAN:
                   \E sub \in BOOLEAN:
                     /\ names' = [names EXCEPT ![self] = n]
                     /\ known' = [known EXCEPT ![self] = name \/ (noted /\ (Names = "all" \/ ~sub))]
              /\ pc' = [pc EXCEPT ![self] = "Start"]
              /\ UNCHANGED << life, up, name, noted, held, every, runs, raw, 
                              given, owned, seen, empty, used, cleaned, 
                              blocked, left, ops, v, mine, buf, half >>

Start(self) == /\ pc[self] = "Start"
               /\ IF at[self] # life
                     THEN /\ pc' = [pc EXCEPT ![self] = "Done"]
                          /\ UNCHANGED << runs, raw, empty, used, blocked >>
                     ELSE /\ IF names[self] /\ held = None /\ (known[self] \/ every # {}) /\ Lost = "block"
                                THEN /\ blocked' = TRUE
                                     /\ pc' = [pc EXCEPT ![self] = "Done"]
                                     /\ UNCHANGED << runs, raw, empty, used >>
                                ELSE /\ runs' = (runs \cup {self})
                                     /\ empty' = (empty \/ (names[self] /\ held = None /\ owned))
                                     /\ IF names[self] /\ held # None
                                           THEN /\ used' = (used \cup {self})
                                           ELSE /\ TRUE
                                                /\ used' = used
                                     /\ IF every = {}
                                           THEN /\ raw' = (raw \cup {self})
                                           ELSE /\ TRUE
                                                /\ raw' = raw
                                     /\ pc' = [pc EXCEPT ![self] = "Print"]
                                     /\ UNCHANGED blocked
               /\ UNCHANGED << life, up, name, noted, held, every, given, 
                               owned, seen, cleaned, left, ops, v, mine, at, 
                               names, known, buf, half >>

Print(self) == /\ pc[self] = "Print"
               /\ \E y \in Values:
                    \E split \in BOOLEAN:
                      IF self \notin runs
                         THEN /\ TRUE
                              /\ UNCHANGED << seen, cleaned, buf, half >>
                         ELSE /\ IF Clean = "hook" \/ self \in raw \/ y \notin every
                                    THEN /\ IF split
                                               THEN /\ half' = [half EXCEPT ![self] = IF y \in given THEN y ELSE None]
                                                    /\ seen' = seen
                                               ELSE /\ IF y \in given
                                                          THEN /\ seen' = (seen \cup {y})
                                                          ELSE /\ TRUE
                                                               /\ seen' = seen
                                                    /\ half' = half
                                         /\ UNCHANGED << cleaned, buf >>
                                    ELSE /\ IF ~split
                                               THEN /\ cleaned' = (cleaned \cup {self})
                                                    /\ UNCHANGED << buf, half >>
                                               ELSE /\ IF Clean = "hold"
                                                          THEN /\ buf' = [buf EXCEPT ![self] = y]
                                                               /\ half' = half
                                                          ELSE /\ half' = [half EXCEPT ![self] = y]
                                                               /\ buf' = buf
                                                    /\ UNCHANGED cleaned
                                         /\ seen' = seen
               /\ pc' = [pc EXCEPT ![self] = "Rest"]
               /\ UNCHANGED << life, up, name, noted, held, every, runs, raw, 
                               given, owned, empty, used, blocked, left, ops, 
                               v, mine, at, names, known >>

Rest(self) == /\ pc[self] = "Rest"
              /\ IF self \in runs
                    THEN /\ IF half[self] # None
                               THEN /\ IF half[self] \in given
                                          THEN /\ seen' = (seen \cup {half[self]})
                                          ELSE /\ TRUE
                                               /\ seen' = seen
                                    /\ UNCHANGED cleaned
                               ELSE /\ IF buf[self] # None
                                          THEN /\ IF buf[self] \in every
                                                     THEN /\ cleaned' = (cleaned \cup {self})
                                                          /\ seen' = seen
                                                     ELSE /\ IF buf[self] \in given
                                                                THEN /\ seen' = (seen \cup {buf[self]})
                                                                ELSE /\ TRUE
                                                                     /\ seen' = seen
                                                          /\ UNCHANGED cleaned
                                          ELSE /\ TRUE
                                               /\ UNCHANGED << seen, cleaned >>
                    ELSE /\ TRUE
                         /\ UNCHANGED << seen, cleaned >>
              /\ pc' = [pc EXCEPT ![self] = "End"]
              /\ UNCHANGED << life, up, name, noted, held, every, runs, raw, 
                              given, owned, empty, used, blocked, left, ops, v, 
                              mine, at, names, known, buf, half >>

End(self) == /\ pc[self] = "End"
             /\ runs' = runs \ {self}
             /\ raw' = raw \ {self}
             /\ pc' = [pc EXCEPT ![self] = "Done"]
             /\ UNCHANGED << life, up, name, noted, held, every, given, owned, 
                             seen, empty, used, cleaned, blocked, left, ops, v, 
                             mine, at, names, known, buf, half >>

call(self) == Look(self) \/ Start(self) \/ Print(self) \/ Rest(self)
                 \/ End(self)

(* Allow infinite stuttering to prevent deadlock on termination. *)
Terminating == /\ \A self \in ProcSet: pc[self] = "Done"
               /\ UNCHANGED vars

Next == worker \/ person
           \/ (\E self \in Calls: call(self))
           \/ Terminating

Spec == /\ Init /\ [][Next]_vars
        /\ WF_vars(worker)
        /\ WF_vars(person)
        /\ \A self \in Calls : WF_vars(call(self))

Termination == <>(\A self \in ProcSet: pc[self] = "Done")

\* END TRANSLATION 
====
