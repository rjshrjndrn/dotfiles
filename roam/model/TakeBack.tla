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
   - A text that came back in doubt can be in a list of Roam again, with the
     same id: always after a Stop that began while nobody had its answer.

   Rules, always true:
   - NoLoss: each text is with Roam, in an editor, in a copy, printed, said, in
     a notice, or the person deleted it.
   - Sure: a text that comes back without a warning is nowhere else.
   - Warned: a warning comes only after a call without an answer.
   - Mine: a text of an extension never comes to the editor.
   - OnceBack: no text comes to this editor 2 times.
   - NotTwice: a text that is said, or that another client has, goes out from
     this editor only after the warning.

   True in the end (the program is fair, Roam and the network are not):
   - Ends: an Alt+Up ends.
   - Free: the program keeps a copy only while Roam has the text in a list.
   - Found: it asks for a text that came back in doubt when Roam lists it. *)
EXTENDS Integers, FiniteSets

CONSTANTS Text, Ext,     \* Ext: the texts that an extension sent
          MaxPress, MaxCut,
          AfterAnswer,   \* TRUE: the text comes to the editor only after the answer
          KeepCopy,      \* TRUE: a call without an answer leaves the copy
          KeepInList,    \* TRUE: also while Roam still has the text in a list
          DoubtGone,     \* TRUE: "gone" proves nothing after a call without an answer
          WaitOpen,      \* TRUE: nobody looks for a text whose call goes on
          SkipExt,       \* TRUE: Alt+Up leaves the texts of an extension
          Limit,         \* TRUE: each call has a time limit
          KeepId,        \* TRUE: a text that came back in doubt keeps its id
          ShowIt,        \* TRUE: a notice has the text before the program takes it
          Restart        \* TRUE: the person starts the program again

(* --algorithm TakeBack {
variables
  at = [t \in Text |-> "queue"],    \* "queue", "stopping", "returned", "run", "out"
  other = {},                       \* the texts in the editor of a second client
  sure = {}, warned = {},           \* the texts that came to the editor here
  editor = {}, guard = {},          \* in the editor now; those that need the second Enter
  given = {},                       \* came back in doubt, and the program has the id
  shown = {},                       \* a notice has the text
  said = {}, dropped = {},          \* the person sent or deleted it
  blind = {},                       \* he sent it a second time, and no warning told him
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
  Open == {t \in Text \ given : asked[t] # "no"}
}

\* The call of t ends without an answer.
macro silent(set) {
  lone := lone \cup {t \in set : asked[t] = "sent"};
  lost := lost \cup set; doubt := doubt \cup (set \ given);
  copy := IF KeepCopy THEN copy ELSE copy \ set;
  asked := [t \in Text |-> IF t \in set THEN "no" ELSE asked[t]];
}

process (Person = "person") {
P: while (TRUE) {
    either { \* Alt+Up
      await up /\ ~over /\ ~busy /\ presses < MaxPress;
      with (set = {t \in Mine1 \ given : Listed(t)}) {
        await set # {};
        presses := presses + 1; busy := TRUE;
        copy := copy \cup set;
        asked := [t \in Text |-> IF t \in set THEN "sent" ELSE asked[t]];
        if (~AfterAnswer) { sure := sure \cup set; editor := editor \cup set; };
      }
    } or { \* Enter, the second one if there is a warning
      await up /\ ~over /\ editor # {};
      blind := blind \cup (IF editor \cap guard = {} THEN {t \in editor : t \in said \cup other \/ at[t] = "run"} ELSE {});
      said := said \cup editor;
      editor := {}; guard := {};
    } or { \* deletes a text, or changes it
      with (t \in editor) { editor := editor \ {t}; guard := guard \ {t}; dropped := dropped \cup {t}; };
    } or { \* a new start knows nothing of the old one
      await Restart /\ over;
      over := FALSE; given := {}; doubt := {};
    } or { \* the exit prints the copies and the editor
      await ~over;
      over := TRUE; busy := FALSE;
      printed := printed \cup copy \cup editor; copy := {}; editor := {}; guard := {};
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
    either { await up /\ ~over /\ cuts < MaxCut; cuts := cuts + 1; up := FALSE; silent({t \in Text : asked[t] # "no"}); }
    or { await ~up /\ ~over; up := TRUE; }
  }
}

\* An answer comes.
fair process (Answer = "answer") {
A: while (TRUE) {
    with (t \in {x \in Text : asked[x] \in {"got", "gone"}}) {
      if (t \in given) { \* "gone": another client has it, and the warning stays
        if (asked[t] = "got") { given := given \ {t}; guard := guard \ {t}; };
      } else if (asked[t] = "got") {
        sure := IF AfterAnswer THEN sure \cup {t} ELSE sure;
        editor := IF AfterAnswer THEN editor \cup {t} ELSE editor;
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
        if (~Listed(t)) {
          warned := warned \cup {t}; editor := editor \cup {t}; guard := guard \cup {t};
          given := IF KeepId THEN given \cup {t} ELSE given;
        };
        copy := copy \ {t}; doubt := doubt \ {t};
      }
    }
  }
}

\* Roam lists such texts again: the program takes them from there, all in 1 step.
fair process (Find = "find") {
F: while (TRUE) {
    with (set = {t \in given : Listed(t) /\ asked[t] = "no"}) {
      await up /\ ~over /\ set # {};
      asked := [t \in Text |-> IF t \in set THEN "sent" ELSE asked[t]];
      shown := IF ShowIt THEN shown \cup set ELSE shown;
      dropped := dropped \ set; \* he deleted a text that Roam still had
    }
  }
}
} *)
\* BEGIN TRANSLATION
VARIABLES at, other, sure, warned, editor, guard, given, shown, said, dropped, 
          blind, printed, copy, asked, lone, doubt, lost, busy, up, over, 
          presses, cuts

(* define statement *)
Listed(t) == at[t] \in {"queue", "returned"}
Mine1 == Text \ (IF SkipExt THEN Ext ELSE {})
Open == {t \in Text \ given : asked[t] # "no"}


vars == << at, other, sure, warned, editor, guard, given, shown, said, 
           dropped, blind, printed, copy, asked, lone, doubt, lost, busy, up, 
           over, presses, cuts >>

ProcSet == {"person"} \cup {"roam"} \cup {"net"} \cup {"answer"} \cup {"clock"} \cup {"done"} \cup {"look"} \cup {"find"}

Init == (* Global variables *)
        /\ at = [t \in Text |-> "queue"]
        /\ other = {}
        /\ sure = {}
        /\ warned = {}
        /\ editor = {}
        /\ guard = {}
        /\ given = {}
        /\ shown = {}
        /\ said = {}
        /\ dropped = {}
        /\ blind = {}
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
                /\ LET set == {t \in Mine1 \ given : Listed(t)} IN
                     /\ set # {}
                     /\ presses' = presses + 1
                     /\ busy' = TRUE
                     /\ copy' = (copy \cup set)
                     /\ asked' = [t \in Text |-> IF t \in set THEN "sent" ELSE asked[t]]
                     /\ IF ~AfterAnswer
                           THEN /\ sure' = (sure \cup set)
                                /\ editor' = (editor \cup set)
                           ELSE /\ TRUE
                                /\ UNCHANGED << sure, editor >>
                /\ UNCHANGED <<guard, given, said, dropped, blind, printed, lone, doubt, over>>
             \/ /\ up /\ ~over /\ editor # {}
                /\ blind' = (blind \cup (IF editor \cap guard = {} THEN {t \in editor : t \in said \cup other \/ at[t] = "run"} ELSE {}))
                /\ said' = (said \cup editor)
                /\ editor' = {}
                /\ guard' = {}
                /\ UNCHANGED <<sure, given, dropped, printed, copy, asked, lone, doubt, busy, over, presses>>
             \/ /\ \E t \in editor:
                     /\ editor' = editor \ {t}
                     /\ guard' = guard \ {t}
                     /\ dropped' = (dropped \cup {t})
                /\ UNCHANGED <<sure, given, said, blind, printed, copy, asked, lone, doubt, busy, over, presses>>
             \/ /\ Restart /\ over
                /\ over' = FALSE
                /\ given' = {}
                /\ doubt' = {}
                /\ UNCHANGED <<sure, editor, guard, said, dropped, blind, printed, copy, asked, lone, busy, presses>>
             \/ /\ ~over
                /\ over' = TRUE
                /\ busy' = FALSE
                /\ printed' = (printed \cup copy \cup editor)
                /\ copy' = {}
                /\ editor' = {}
                /\ guard' = {}
                /\ lone' = (lone \cup {t \in Text : asked[t] = "sent"})
                /\ asked' = [t \in Text |-> "no"]
                /\ UNCHANGED <<sure, given, said, dropped, blind, doubt, presses>>
          /\ UNCHANGED << at, other, warned, shown, lost, up, cuts >>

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
        /\ UNCHANGED << sure, warned, editor, guard, given, shown, said, 
                        dropped, blind, printed, copy, doubt, lost, busy, up, 
                        over, presses, cuts >>

Net == /\ \/ /\ up /\ ~over /\ cuts < MaxCut
             /\ cuts' = cuts + 1
             /\ up' = FALSE
             /\ lone' = (lone \cup {t \in ({t \in Text : asked[t] # "no"}) : asked[t] = "sent"})
             /\ lost' = (lost \cup ({t \in Text : asked[t] # "no"}))
             /\ doubt' = (doubt \cup (({t \in Text : asked[t] # "no"}) \ given))
             /\ copy' = IF KeepCopy THEN copy ELSE copy \ ({t \in Text : asked[t] # "no"})
             /\ asked' = [t \in Text |-> IF t \in ({t \in Text : asked[t] # "no"}) THEN "no" ELSE asked[t]]
          \/ /\ ~up /\ ~over
             /\ up' = TRUE
             /\ UNCHANGED <<copy, asked, lone, doubt, lost, cuts>>
       /\ UNCHANGED << at, other, sure, warned, editor, guard, given, shown, 
                       said, dropped, blind, printed, busy, over, presses >>

Answer == /\ \E t \in {x \in Text : asked[x] \in {"got", "gone"}}:
               /\ IF t \in given
                     THEN /\ IF asked[t] = "got"
                                THEN /\ given' = given \ {t}
                                     /\ guard' = guard \ {t}
                                ELSE /\ TRUE
                                     /\ UNCHANGED << guard, given >>
                          /\ UNCHANGED << sure, editor, copy, doubt >>
                     ELSE /\ IF asked[t] = "got"
                                THEN /\ sure' = (IF AfterAnswer THEN sure \cup {t} ELSE sure)
                                     /\ editor' = (IF AfterAnswer THEN editor \cup {t} ELSE editor)
                                     /\ copy' = copy \ {t}
                                     /\ doubt' = doubt \ {t}
                                ELSE /\ IF ~(DoubtGone /\ t \in doubt)
                                           THEN /\ copy' = copy \ {t}
                                                /\ doubt' = doubt \ {t}
                                           ELSE /\ TRUE
                                                /\ UNCHANGED << copy, doubt >>
                                     /\ UNCHANGED << sure, editor >>
                          /\ UNCHANGED << guard, given >>
               /\ asked' = [asked EXCEPT ![t] = "no"]
          /\ UNCHANGED << at, other, warned, shown, said, dropped, blind, 
                          printed, lone, lost, busy, up, over, presses, cuts >>

Clock == /\ Limit /\ {t \in Text : asked[t] = "sent"} # {}
         /\ lone' = (lone \cup {t \in ({t \in Text : asked[t] = "sent"}) : asked[t] = "sent"})
         /\ lost' = (lost \cup ({t \in Text : asked[t] = "sent"}))
         /\ doubt' = (doubt \cup (({t \in Text : asked[t] = "sent"}) \ given))
         /\ copy' = IF KeepCopy THEN copy ELSE copy \ ({t \in Text : asked[t] = "sent"})
         /\ asked' = [t \in Text |-> IF t \in ({t \in Text : asked[t] = "sent"}) THEN "no" ELSE asked[t]]
         /\ UNCHANGED << at, other, sure, warned, editor, guard, given, shown, 
                         said, dropped, blind, printed, busy, up, over, 
                         presses, cuts >>

Done == /\ busy /\ Open = {}
        /\ busy' = FALSE
        /\ UNCHANGED << at, other, sure, warned, editor, guard, given, shown, 
                        said, dropped, blind, printed, copy, asked, lone, 
                        doubt, lost, up, over, presses, cuts >>

Look == /\ \E t \in copy:
             /\ up /\ ~over
             /\ IF WaitOpen THEN asked[t] = "no" /\ t \in doubt ELSE TRUE
             /\ IF at[t] = "run"
                   THEN /\ copy' = copy \ {t}
                        /\ doubt' = doubt \ {t}
                        /\ UNCHANGED << warned, editor, guard, given >>
                   ELSE /\ ~Listed(t) \/ ~KeepInList
                        /\ IF ~Listed(t)
                              THEN /\ warned' = (warned \cup {t})
                                   /\ editor' = (editor \cup {t})
                                   /\ guard' = (guard \cup {t})
                                   /\ given' = (IF KeepId THEN given \cup {t} ELSE given)
                              ELSE /\ TRUE
                                   /\ UNCHANGED << warned, editor, guard, 
                                                   given >>
                        /\ copy' = copy \ {t}
                        /\ doubt' = doubt \ {t}
        /\ UNCHANGED << at, other, sure, shown, said, dropped, blind, printed, 
                        asked, lone, lost, busy, up, over, presses, cuts >>

Find == /\ LET set == {t \in given : Listed(t) /\ asked[t] = "no"} IN
             /\ up /\ ~over /\ set # {}
             /\ asked' = [t \in Text |-> IF t \in set THEN "sent" ELSE asked[t]]
             /\ shown' = (IF ShowIt THEN shown \cup set ELSE shown)
             /\ dropped' = dropped \ set
        /\ UNCHANGED << at, other, sure, warned, editor, guard, given, said, 
                        blind, printed, copy, lone, doubt, lost, busy, up, 
                        over, presses, cuts >>

Next == Person \/ Roam \/ Net \/ Answer \/ Clock \/ Done \/ Look \/ Find

Spec == /\ Init /\ [][Next]_vars
        /\ WF_vars(Answer)
        /\ WF_vars(Clock)
        /\ WF_vars(Done)
        /\ WF_vars(Look)
        /\ WF_vars(Find)

\* END TRANSLATION

TypeOK == /\ at \in [Text -> {"queue", "stopping", "returned", "run", "out"}]
          /\ asked \in [Text -> {"no", "sent", "got", "gone"}]
          /\ UNION {other, sure, warned, printed, copy, lone, doubt, lost, editor, guard, given, shown, said, dropped, blind} \subseteq Text

NoLoss == \A t \in Text : at[t] # "out" \/ t \in UNION {other, editor, copy, printed, said, shown, dropped}
Sure == \A t \in sure : at[t] = "out" /\ t \notin other
Warned == warned \subseteq lost
Mine == (sure \cup warned \cup printed) \cap Ext = {}
OnceBack == warned \cap sure = {}
NotTwice == blind = {}

Ends == busy ~> ~busy
\* `over` and a connection that stays away end the duty.
Free == \A t \in Text : [](t \in copy => <>(t \notin copy \/ Listed(t) \/ ~up))
Found == \A t \in Text : (t \in given /\ Listed(t)) ~> (t \notin given \/ ~Listed(t) \/ asked[t] # "no" \/ ~up \/ over)

\* Each must fail: the state can come.
NoneBack == sure = {}
NoneWarned == warned = {}
NonePrinted == printed = {}
NoneSettled == ~\E t \in Text : t \in lost /\ at[t] = "run" /\ t \notin copy \cup warned
NoneFound == ~\E t \in Text : t \in shown \ given /\ at[t] = "out" /\ t \notin other
NoneSaidFirst == ~\E t \in Text : t \in shown \cap said
NoneDropped == ~\E t \in Text : t \in shown \ (said \cup editor \cup printed)
====
