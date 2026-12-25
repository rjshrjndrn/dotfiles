---- MODULE TakeBack ----
(* Alt+Up in pi-roam-tui: queued texts come back to the editor (round R9).

     editor <--text-- program --withdraw, take--> Roam: queue --> run
                         |                          |  Stop
                         +--copy of the text        +--> returned

   Measured facts. 1 action = 1 await in the code:
   - A text that Roam gave back is not in Roam any more. The answer can be
     lost, and then only the program has the text.
   - The run takes a text from the queue in 1 step: queue or transcript.
   - A Stop needs 2 steps. Between them, the text is in no list.
   - Of 2 clients that take 1 text, 1 gets it. The other gets "gone".
   - A call without an answer can still come to Roam, also after a new attach.
   - Roam does not tell that a program sent a text, and not a person.

   Rules, always true:
   - NoLoss: each text is with Roam, in an editor, in a copy, or printed.
   - Sure: a text that comes back without a warning is nowhere else.
   - Warned: a warning comes only after a call without an answer.
   - Mine: a text of an extension never comes to the editor.

   True in the end (the program is fair, Roam and the network are not):
   - Ends: an Alt+Up ends.
   - Free: the program keeps a copy only while Roam has the text in a list. *)
EXTENDS Integers, FiniteSets

CONSTANTS Text, Ext,     \* Ext: the texts that an extension sent
          MaxPress, MaxCut,
          AfterAnswer,   \* TRUE: the text comes to the editor only after the answer
          KeepCopy,      \* TRUE: a call without an answer leaves the copy
          KeepInList,    \* TRUE: also while Roam still has the text in a list
          DoubtGone,     \* TRUE: "gone" proves nothing after a call without an answer
          WaitOpen,      \* TRUE: nobody looks for a text whose call goes on
          SkipExt,       \* TRUE: Alt+Up leaves the texts of an extension
          Limit          \* TRUE: each call has a time limit

(* --algorithm TakeBack {
variables
  at = [t \in Text |-> "queue"],    \* "queue", "stopping", "returned", "run", "out"
  other = {},                       \* the texts in the editor of a second client
  sure = {}, warned = {},           \* the texts in the editor here
  printed = {},                     \* by the exit
  copy = {},                        \* the copies of the program
  asked = [t \in Text |-> "no"],    \* "no", "sent", "got", "gone": a call of the Alt+Up of now
  lone = {},                        \* calls that nobody waits for; Roam can still do them
  doubt = {},                       \* a call for the copy had no answer
  lost = {},                        \* the same, for all time (only for the rule Warned)
  busy = FALSE, up = TRUE, over = FALSE,
  presses = 0, cuts = 0;

define {
  Listed(t) == at[t] \in {"queue", "returned"}
  Mine1 == Text \ (IF SkipExt THEN Ext ELSE {})
  Open == {t \in Text : asked[t] # "no"}
}

\* The call of t ends without an answer.
macro silent(set) {
  lone := lone \cup {t \in set : asked[t] = "sent"};
  lost := lost \cup set; doubt := doubt \cup set;
  copy := IF KeepCopy THEN copy ELSE copy \ set;
  asked := [t \in Text |-> IF t \in set THEN "no" ELSE asked[t]];
}

process (Person = "person") {
P: while (TRUE) {
    either { \* Alt+Up
      await up /\ ~over /\ ~busy /\ presses < MaxPress;
      with (set = {t \in Mine1 : Listed(t)}) {
        await set # {};
        presses := presses + 1; busy := TRUE;
        copy := copy \cup set;
        asked := [t \in Text |-> IF t \in set THEN "sent" ELSE "no"];
        if (~AfterAnswer) { sure := sure \cup set; };
      }
    } or { \* the exit prints the copies
      await ~over;
      over := TRUE; busy := FALSE;
      printed := copy; copy := {};
      lone := lone \cup {t \in Text : asked[t] = "sent"};
      asked := [t \in Text |-> "no"];
    }
  }
}

process (Roam = "roam") {
R: while (TRUE) {
    with (t \in Text) {
      either { await at[t] = "queue"; at[t] := "run"; }
      or { await at[t] = "queue"; at[t] := "stopping"; }
      or { await at[t] = "stopping"; at[t] := "returned"; }
      or { await Listed(t); at[t] := "out"; other := other \cup {t}; } \* a second client
      or { \* the call
        await asked[t] = "sent";
        asked[t] := IF Listed(t) THEN "got" ELSE "gone";
        at[t] := IF Listed(t) THEN "out" ELSE at[t];
      } or { \* a call that nobody waits for
        await t \in lone;
        lone := lone \ {t};
        at[t] := IF Listed(t) THEN "out" ELSE at[t];
      }
    }
  }
}

process (Net = "net") {
N: while (TRUE) {
    either { await up /\ ~over /\ cuts < MaxCut; cuts := cuts + 1; up := FALSE; silent(Open); }
    or { await ~up /\ ~over; up := TRUE; }
  }
}

\* An answer comes.
fair process (Answer = "answer") {
A: while (TRUE) {
    with (t \in {x \in Text : asked[x] \in {"got", "gone"}}) {
      if (asked[t] = "got") {
        sure := IF AfterAnswer THEN sure \cup {t} ELSE sure;
        copy := copy \ {t}; doubt := doubt \ {t};
      } else if (~(DoubtGone /\ t \in doubt)) { copy := copy \ {t}; doubt := doubt \ {t}; };
      asked[t] := "no";
    }
  }
}

fair process (Clock = "clock") {
C: while (TRUE) {
    await Limit /\ {t \in Text : asked[t] = "sent"} # {};
    silent({t \in Text : asked[t] = "sent"});
  }
}

fair process (Done = "done") {
D: while (TRUE) { await busy /\ Open = {}; busy := FALSE; }
}

\* The program looks for the text of a copy in each view of Roam.
fair process (Look = "look") {
L: while (TRUE) {
    with (t \in copy) {
      await up /\ ~over;
      await IF WaitOpen THEN asked[t] = "no" /\ t \in doubt ELSE TRUE;
      if (at[t] = "run") { copy := copy \ {t}; doubt := doubt \ {t}; }
      else {
        await ~Listed(t) \/ ~KeepInList;
        warned := IF Listed(t) THEN warned ELSE warned \cup {t};
        copy := copy \ {t}; doubt := doubt \ {t};
      }
    }
  }
}
} *)
\* BEGIN TRANSLATION
VARIABLES at, other, sure, warned, printed, copy, asked, lone, doubt, lost, 
          busy, up, over, presses, cuts

(* define statement *)
Listed(t) == at[t] \in {"queue", "returned"}
Mine1 == Text \ (IF SkipExt THEN Ext ELSE {})
Open == {t \in Text : asked[t] # "no"}


vars == << at, other, sure, warned, printed, copy, asked, lone, doubt, lost, 
           busy, up, over, presses, cuts >>

ProcSet == {"person"} \cup {"roam"} \cup {"net"} \cup {"answer"} \cup {"clock"} \cup {"done"} \cup {"look"}

Init == (* Global variables *)
        /\ at = [t \in Text |-> "queue"]
        /\ other = {}
        /\ sure = {}
        /\ warned = {}
        /\ printed = {}
        /\ copy = {}
        /\ asked = [t \in Text |-> "no"]
        /\ lone = {}
        /\ doubt = {}
        /\ lost = {}
        /\ busy = FALSE
        /\ up = TRUE
        /\ over = FALSE
        /\ presses = 0
        /\ cuts = 0

Person == /\ \/ /\ up /\ ~over /\ ~busy /\ presses < MaxPress
                /\ LET set == {t \in Mine1 : Listed(t)} IN
                     /\ set # {}
                     /\ presses' = presses + 1
                     /\ busy' = TRUE
                     /\ copy' = (copy \cup set)
                     /\ asked' = [t \in Text |-> IF t \in set THEN "sent" ELSE "no"]
                     /\ IF ~AfterAnswer
                           THEN /\ sure' = (sure \cup set)
                           ELSE /\ TRUE
                                /\ sure' = sure
                /\ UNCHANGED <<printed, lone, over>>
             \/ /\ ~over
                /\ over' = TRUE
                /\ busy' = FALSE
                /\ printed' = copy
                /\ copy' = {}
                /\ lone' = (lone \cup {t \in Text : asked[t] = "sent"})
                /\ asked' = [t \in Text |-> "no"]
                /\ UNCHANGED <<sure, presses>>
          /\ UNCHANGED << at, other, warned, doubt, lost, up, cuts >>

Roam == /\ \E t \in Text:
             \/ /\ at[t] = "queue"
                /\ at' = [at EXCEPT ![t] = "run"]
                /\ UNCHANGED <<other, asked, lone>>
             \/ /\ at[t] = "queue"
                /\ at' = [at EXCEPT ![t] = "stopping"]
                /\ UNCHANGED <<other, asked, lone>>
             \/ /\ at[t] = "stopping"
                /\ at' = [at EXCEPT ![t] = "returned"]
                /\ UNCHANGED <<other, asked, lone>>
             \/ /\ Listed(t)
                /\ at' = [at EXCEPT ![t] = "out"]
                /\ other' = (other \cup {t})
                /\ UNCHANGED <<asked, lone>>
             \/ /\ asked[t] = "sent"
                /\ asked' = [asked EXCEPT ![t] = IF Listed(t) THEN "got" ELSE "gone"]
                /\ at' = [at EXCEPT ![t] = IF Listed(t) THEN "out" ELSE at[t]]
                /\ UNCHANGED <<other, lone>>
             \/ /\ t \in lone
                /\ lone' = lone \ {t}
                /\ at' = [at EXCEPT ![t] = IF Listed(t) THEN "out" ELSE at[t]]
                /\ UNCHANGED <<other, asked>>
        /\ UNCHANGED << sure, warned, printed, copy, doubt, lost, busy, up, 
                        over, presses, cuts >>

Net == /\ \/ /\ up /\ ~over /\ cuts < MaxCut
             /\ cuts' = cuts + 1
             /\ up' = FALSE
             /\ lone' = (lone \cup {t \in Open : asked[t] = "sent"})
             /\ lost' = (lost \cup Open)
             /\ doubt' = (doubt \cup Open)
             /\ copy' = IF KeepCopy THEN copy ELSE copy \ Open
             /\ asked' = [t \in Text |-> IF t \in Open THEN "no" ELSE asked[t]]
          \/ /\ ~up /\ ~over
             /\ up' = TRUE
             /\ UNCHANGED <<copy, asked, lone, doubt, lost, cuts>>
       /\ UNCHANGED << at, other, sure, warned, printed, busy, over, presses >>

Answer == /\ \E t \in {x \in Text : asked[x] \in {"got", "gone"}}:
               /\ IF asked[t] = "got"
                     THEN /\ sure' = (IF AfterAnswer THEN sure \cup {t} ELSE sure)
                          /\ copy' = copy \ {t}
                          /\ doubt' = doubt \ {t}
                     ELSE /\ IF ~(DoubtGone /\ t \in doubt)
                                THEN /\ copy' = copy \ {t}
                                     /\ doubt' = doubt \ {t}
                                ELSE /\ TRUE
                                     /\ UNCHANGED << copy, doubt >>
                          /\ sure' = sure
               /\ asked' = [asked EXCEPT ![t] = "no"]
          /\ UNCHANGED << at, other, warned, printed, lone, lost, busy, up, 
                          over, presses, cuts >>

Clock == /\ Limit /\ {t \in Text : asked[t] = "sent"} # {}
         /\ lone' = (lone \cup {t \in ({t \in Text : asked[t] = "sent"}) : asked[t] = "sent"})
         /\ lost' = (lost \cup ({t \in Text : asked[t] = "sent"}))
         /\ doubt' = (doubt \cup ({t \in Text : asked[t] = "sent"}))
         /\ copy' = IF KeepCopy THEN copy ELSE copy \ ({t \in Text : asked[t] = "sent"})
         /\ asked' = [t \in Text |-> IF t \in ({t \in Text : asked[t] = "sent"}) THEN "no" ELSE asked[t]]
         /\ UNCHANGED << at, other, sure, warned, printed, busy, up, over, 
                         presses, cuts >>

Done == /\ busy /\ Open = {}
        /\ busy' = FALSE
        /\ UNCHANGED << at, other, sure, warned, printed, copy, asked, lone, 
                        doubt, lost, up, over, presses, cuts >>

Look == /\ \E t \in copy:
             /\ up /\ ~over
             /\ IF WaitOpen THEN asked[t] = "no" /\ t \in doubt ELSE TRUE
             /\ IF at[t] = "run"
                   THEN /\ copy' = copy \ {t}
                        /\ doubt' = doubt \ {t}
                        /\ UNCHANGED warned
                   ELSE /\ ~Listed(t) \/ ~KeepInList
                        /\ warned' = (IF Listed(t) THEN warned ELSE warned \cup {t})
                        /\ copy' = copy \ {t}
                        /\ doubt' = doubt \ {t}
        /\ UNCHANGED << at, other, sure, printed, asked, lone, lost, busy, up, 
                        over, presses, cuts >>

Next == Person \/ Roam \/ Net \/ Answer \/ Clock \/ Done \/ Look

Spec == /\ Init /\ [][Next]_vars
        /\ WF_vars(Answer)
        /\ WF_vars(Clock)
        /\ WF_vars(Done)
        /\ WF_vars(Look)

\* END TRANSLATION

TypeOK == /\ at \in [Text -> {"queue", "stopping", "returned", "run", "out"}]
          /\ asked \in [Text -> {"no", "sent", "got", "gone"}]
          /\ UNION {other, sure, warned, printed, copy, lone, doubt, lost} \subseteq Text

NoLoss == \A t \in Text : at[t] # "out" \/ t \in UNION {other, sure, warned, printed, copy}
Sure == \A t \in sure : at[t] = "out" /\ t \notin other
Warned == warned \subseteq lost
Mine == (sure \cup warned \cup printed) \cap Ext = {}

Ends == busy ~> ~busy
\* `over` and a connection that stays away end the duty.
Free == \A t \in Text : [](t \in copy => <>(t \notin copy \/ Listed(t) \/ ~up))

\* Each must fail: the state can come.
NoneBack == sure = {}
NoneWarned == warned = {}
NonePrinted == printed = {}
NoneSettled == ~\E t \in Text : t \in lost /\ at[t] = "run" /\ t \notin copy \cup warned
====
