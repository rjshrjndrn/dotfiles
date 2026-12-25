---- MODULE Reattach ----
(* The new attach of pi-roam-tui after a lost connection (slice 3A), on 1
   session of Pi Roam 1.11.0.

     person --Enter--> terminal --submit--> link 1 --(can be late)--> Roam
                          |  ^---answer----- link 1                    |
                          |                                            |
                          +--attach: read `main`, read, draw-- link 2 -+
     other client: runs, Stop (2 commits), move of `main`

   Measured facts. 1 action = 1 await or 1 commit:
   - The terminal finds a dead link late. Until then it takes an Enter.
   - At the loss, each open call rejects. An old answer cannot come after it.
   - A rejected call can still come to Roam, also after the new attach read
     the session. Roam does the submit then.
   - A worker crash rejects a call on an OPEN link. The text can be in Roam or
     not: the error is the same.
   - A Stop is 2 commits. Between them, no public state has the texts. A crash
     there loses them: a fault of the core.
   - The rebuild of the screen has no await on Roam.

   Rules, always true:
   - OneSubmit: 1 Enter makes 1 `submit` call at most.
   - NoLoss: while the program lives, the text of each Enter is in Roam, in the
     editor or in the unconfirmed list. Only a crash in a Stop loses it.
   - ExitTold: also when the program ends by itself, the user can find each
     text: in Roam or in the print at the exit.
   - NoOld: an old attach, or an event of it, does not change the screen.
   - ScreenMain: the screen shows the branch that its attach read as `main`, and
     the agent follows the same branch.
   - QueueTold: an unconfirmed text that Roam's queue had when the attach read
     it is in the notice.
   These 2 fail in the design. They are known limits:
   - Once: a person who looks in the session first, and sends a text again only
     if it is not there, does not get it in Roam 2 times.
   - GapSeen: at an attach, a text that Roam holds is in a public place.

   With the option SameId:
   - SentOnce: each text is in Roam 1 time at most.

   True in the end (the terminal, Roam and the network are fair, cuts end):
   - Reattach: a lost terminal gets attached, or the program ends. *)
EXTENDS Integers, FiniteSets

CONSTANTS MaxText, MaxEnter, MaxLoss, MaxMove, MaxStop, MaxCrash,
          Resend,      \* TRUE: the program sends the unconfirmed texts again
          Forget,      \* TRUE: the new screen drops the unconfirmed list
          CheckAttach, \* TRUE: an event of an old attach changes nothing
          KeepOnError, \* TRUE: after an error on an open link, the text comes back
          RefuseEnter, \* TRUE: an Enter without a connection leaves the text
          PrintEditor, \* TRUE: an exit by the program prints the editor too
          ReadOnce,    \* TRUE: 1 read of `main` for the history and the agent
          TellQueue,   \* TRUE: a notice shows the texts in Roam's queue
          SameId       \* TRUE: a text sent again by the person keeps its id

Text   == 1..MaxText
Attach == 1..(MaxLoss + 1)
Main   == 1..(MaxMove + 1)

(* --algorithm Reattach {
variables
  \* Roam
  main = 1, up = TRUE,
  queue = {}, script = {}, gap = {}, returned = {}, coreLost = {},
  copies = [t \in Text |-> 0],
  \* links: "no", "open", "dead" (cut or frozen; the terminal does not know it)
  link = [a \in Attach |-> IF a = 1 THEN "open" ELSE "no"],
  calls = {},                       \* <<text, attach>>: on the way to Roam
  answers = {},                     \* on the way back
  open = {},                        \* the calls that the terminal waits for
  \* terminal
  state = "attached", cur = 1,
  editor = {}, unconfirmed = {}, told = {}, printed = {},
  readMain = [a \in Attach |-> IF a = 1 THEN 1 ELSE 0],
  screen = [by |-> 1, hist |-> 1, follows |-> 1],
  hist = [a \in Attach |-> IF a = 1 THEN 1 ELSE 0],
  seenQueue = {},
  event = [a \in Attach |-> FALSE], \* a view waits in the agent of the attach
  \* budgets and ghosts
  enters = [t \in Text |-> 0], submits = [t \in Text |-> 0],
  losses = 0, stops = 0, crashes = 0, downs = 0,
  oldTouch = FALSE, blind = FALSE, back = {}, careless = FALSE;

define {
  Held == queue \cup script \cup gap \cup returned
  Typed == {t \in Text : enters[t] > 0}
  OpenLink(a) == link[a] = "open"
  RECURSIVE Sum(_, _)
  Sum(f, S) == IF S = {} THEN 0
               ELSE LET x == CHOOSE y \in S : TRUE IN f[x] + Sum(f, S \ {x})
}

macro Submit(t) {
  submits[t] := submits[t] + 1;
  calls := calls \cup {<<t, cur>>};
  open := open \cup {<<t, cur>>};
}

\* The person: types a new text or takes one that came back, and presses Enter.
process (Person = "person") {
P: while (TRUE) {
    either { \* Enter with a connection, as the terminal sees it
      with (t \in {x \in Text : (enters[x] = 0 /\ \A y \in 1..(x-1) : enters[y] > 0) \/ x \in editor}) {
        await state = "attached" /\ Sum(enters, Text) < MaxEnter;
        await <<t, cur>> \notin (open \cup calls \cup answers);
        enters[t] := enters[t] + 1;
        careless := careless \/ (t \in (queue \cup script \cup returned));
        editor := editor \ {t}; unconfirmed := unconfirmed \cup {t};
        Submit(t);
      }
    } or { \* Enter without a connection
      with (t \in {x \in Text : (enters[x] = 0 /\ \A y \in 1..(x-1) : enters[y] > 0) \/ x \in editor}) {
        await state \in {"lost", "main", "read", "draw"} /\ Sum(enters, Text) < MaxEnter;
        enters[t] := enters[t] + 1;
        editor := IF RefuseEnter THEN editor \cup {t} ELSE editor \ {t};
      }
    } or { \* /quit
      await state \notin {"quit", "ended"};
      state := "quit"; printed := unconfirmed;
    }
  }
}

\* What comes to the terminal on the newest link.
process (Inbox = "inbox") {
I: while (TRUE) {
    either { \* an answer
      with (c \in {x \in answers \cap open : x[2] = cur}) {
        await state = "attached" /\ OpenLink(cur);
        answers := answers \ {c}; open := open \ {c};
        unconfirmed := unconfirmed \ {c[1]};
      }
    } or { \* the worker crashed: the call rejects, before or after its commit
      with (c \in {x \in open : x[2] = cur}) {
        await state = "attached" /\ OpenLink(cur) /\ crashes < MaxCrash;
        crashes := crashes + 1;
        open := open \ {c}; calls := calls \ {c}; answers := answers \ {c};
        unconfirmed := unconfirmed \ {c[1]};
        if (KeepOnError) { editor := editor \cup {c[1]}; };
      }
    } or { \* `main` moved while attached: the program ends (D8)
      await state = "attached" /\ OpenLink(cur) /\ main # screen.follows;
      state := "ended";
      printed := unconfirmed \cup (IF PrintEditor THEN editor ELSE {});
    } or { \* an agent, new or old, draws a view that waits in it
      with (a \in {x \in Attach : event[x]}) {
        await state \notin {"quit", "ended"};
        event[a] := FALSE;
        if (~CheckAttach /\ a # cur) { oldTouch := TRUE; };
      }
    }
  }
}

\* The terminal: finds the loss, attaches again without end, draws.
process (Terminal = "terminal") {
T: while (state \notin {"quit", "ended"}) {
Lost: \* the close, or the heartbeat: 31 s at most
    await (link[cur] = "dead") \/ (state \in {"quit", "ended"});
    if (state = "attached") { state := "lost"; open := {}; };
Try:  \* pause, then connect. Without a server: again
    while (state \in {"lost", "main", "read"}) {
      if (state = "lost") {
        either { await up /\ cur < MaxLoss + 1;
                 cur := cur + 1; link[cur] := "open"; state := "main"; }
        or { \* a refusal (token, session, right): the program ends
          await up;
          state := "ended";
          printed := unconfirmed \cup (IF PrintEditor THEN editor ELSE {});
        }
      } else if (link[cur] = "dead") { state := "lost"; } \* each read races the close
      else if (state = "main") { readMain[cur] := main; state := "read"; }
      else {
        \* 1 view: the history and the queue
        hist[cur] := readMain[cur]; seenQueue := queue; state := "draw";
        blind := blind \/ gap # {};
      }
    };
Draw: \* `newSession`: no await on Roam in it
    if (state = "draw") {
      screen := [by |-> cur, hist |-> hist[cur],
                 follows |-> IF ReadOnce THEN readMain[cur] ELSE main];
      told := IF TellQueue THEN seenQueue ELSE {};
      back := unconfirmed;
      state := "attached";
      if (Resend) {
        with (S = {t \in unconfirmed : TRUE}) {
          submits := [t \in Text |-> submits[t] + IF t \in S THEN 1 ELSE 0];
          calls := calls \cup {<<t, cur>> : t \in S};
          open := open \cup {<<t, cur>> : t \in S};
        }
      } else {
        if (~Forget) { editor := editor \cup unconfirmed; };
        unconfirmed := {};
      }
    }
  }
}

\* Roam's worker.
process (Roam = "roam") {
R: while (TRUE) {
    either { \* takes a submit. Also of a dead link: its bytes can be late
      with (c \in calls) {
        await up;
        calls := calls \ {c};
        if (~(SameId /\ copies[c[1]] > 0)) {
          copies[c[1]] := copies[c[1]] + 1;
          queue := queue \cup {c[1]};
        };
        if (OpenLink(c[2])) { answers := answers \cup {c}; };
        event := [a \in Attach |-> event[a] \/ (OpenLink(a) /\ a = cur /\ state = "attached")];
      }
    } or { \* the run takes a text from the queue
      with (t \in queue) {
        await up;
        queue := queue \ {t}; script := script \cup {t};
        event := [a \in Attach |-> event[a] \/ (OpenLink(a) /\ a = cur /\ state = "attached")];
      }
    } or { \* a Stop of another client: commit 1
      await up /\ stops < MaxStop /\ queue # {} /\ gap = {};
      stops := stops + 1; gap := queue; queue := {};
    } or { \* commit 2
      await up /\ gap # {};
      returned := returned \cup gap; gap := {};
    } or { \* a crash between them
      await gap # {} /\ crashes < MaxCrash;
      crashes := crashes + 1; coreLost := coreLost \cup gap; gap := {};
    } or { \* another client moves the session
      await up /\ main < MaxMove + 1;
      main := main + 1;
    }
  }
}

\* The network and the server process.
process (Net = "net") {
N: while (TRUE) {
    either { \* a cut or a freeze
      with (a \in {x \in Attach : OpenLink(x)}) {
        await losses < MaxLoss;
        losses := losses + 1; link[a] := "dead";
        answers := {c \in answers : c[2] # a};
      }
    } or { \* a call that the cut lost
      with (c \in {x \in calls : link[x[2]] = "dead"}) { calls := calls \ {c}; }
    } or { \* the server stops: it closes the link
      await up /\ downs < 1 /\ losses < MaxLoss /\ \E a \in Attach : OpenLink(a);
      downs := downs + 1; losses := losses + 1; up := FALSE;
      link := [a \in Attach |-> IF link[a] = "open" THEN "dead" ELSE link[a]];
      answers := {};
    } or { await ~up; up := TRUE; }
  }
}
} *)
\* BEGIN TRANSLATION
VARIABLES pc, main, up, queue, script, gap, returned, coreLost, copies, link, 
          calls, answers, open, state, cur, editor, unconfirmed, told, 
          printed, readMain, screen, hist, seenQueue, event, enters, submits, 
          losses, stops, crashes, downs, oldTouch, blind, back, careless

(* define statement *)
Held == queue \cup script \cup gap \cup returned
Typed == {t \in Text : enters[t] > 0}
OpenLink(a) == link[a] = "open"
RECURSIVE Sum(_, _)
Sum(f, S) == IF S = {} THEN 0
             ELSE LET x == CHOOSE y \in S : TRUE IN f[x] + Sum(f, S \ {x})


vars == << pc, main, up, queue, script, gap, returned, coreLost, copies, link, 
           calls, answers, open, state, cur, editor, unconfirmed, told, 
           printed, readMain, screen, hist, seenQueue, event, enters, submits, 
           losses, stops, crashes, downs, oldTouch, blind, back, careless >>

ProcSet == {"person"} \cup {"inbox"} \cup {"terminal"} \cup {"roam"} \cup {"net"}

Init == (* Global variables *)
        /\ main = 1
        /\ up = TRUE
        /\ queue = {}
        /\ script = {}
        /\ gap = {}
        /\ returned = {}
        /\ coreLost = {}
        /\ copies = [t \in Text |-> 0]
        /\ link = [a \in Attach |-> IF a = 1 THEN "open" ELSE "no"]
        /\ calls = {}
        /\ answers = {}
        /\ open = {}
        /\ state = "attached"
        /\ cur = 1
        /\ editor = {}
        /\ unconfirmed = {}
        /\ told = {}
        /\ printed = {}
        /\ readMain = [a \in Attach |-> IF a = 1 THEN 1 ELSE 0]
        /\ screen = [by |-> 1, hist |-> 1, follows |-> 1]
        /\ hist = [a \in Attach |-> IF a = 1 THEN 1 ELSE 0]
        /\ seenQueue = {}
        /\ event = [a \in Attach |-> FALSE]
        /\ enters = [t \in Text |-> 0]
        /\ submits = [t \in Text |-> 0]
        /\ losses = 0
        /\ stops = 0
        /\ crashes = 0
        /\ downs = 0
        /\ oldTouch = FALSE
        /\ blind = FALSE
        /\ back = {}
        /\ careless = FALSE
        /\ pc = [self \in ProcSet |-> CASE self = "person" -> "P"
                                        [] self = "inbox" -> "I"
                                        [] self = "terminal" -> "T"
                                        [] self = "roam" -> "R"
                                        [] self = "net" -> "N"]

P == /\ pc["person"] = "P"
     /\ \/ /\ \E t \in {x \in Text : (enters[x] = 0 /\ \A y \in 1..(x-1) : enters[y] > 0) \/ x \in editor}:
                /\ state = "attached" /\ Sum(enters, Text) < MaxEnter
                /\ <<t, cur>> \notin (open \cup calls \cup answers)
                /\ enters' = [enters EXCEPT ![t] = enters[t] + 1]
                /\ careless' = (careless \/ (t \in (queue \cup script \cup returned)))
                /\ editor' = editor \ {t}
                /\ unconfirmed' = (unconfirmed \cup {t})
                /\ submits' = [submits EXCEPT ![t] = submits[t] + 1]
                /\ calls' = (calls \cup {<<t, cur>>})
                /\ open' = (open \cup {<<t, cur>>})
           /\ UNCHANGED <<state, printed>>
        \/ /\ \E t \in {x \in Text : (enters[x] = 0 /\ \A y \in 1..(x-1) : enters[y] > 0) \/ x \in editor}:
                /\ state \in {"lost", "main", "read", "draw"} /\ Sum(enters, Text) < MaxEnter
                /\ enters' = [enters EXCEPT ![t] = enters[t] + 1]
                /\ editor' = (IF RefuseEnter THEN editor \cup {t} ELSE editor \ {t})
           /\ UNCHANGED <<calls, open, state, unconfirmed, printed, submits, careless>>
        \/ /\ state \notin {"quit", "ended"}
           /\ state' = "quit"
           /\ printed' = unconfirmed
           /\ UNCHANGED <<calls, open, editor, unconfirmed, enters, submits, careless>>
     /\ pc' = [pc EXCEPT !["person"] = "P"]
     /\ UNCHANGED << main, up, queue, script, gap, returned, coreLost, copies, 
                     link, answers, cur, told, readMain, screen, hist, 
                     seenQueue, event, losses, stops, crashes, downs, oldTouch, 
                     blind, back >>

Person == P

I == /\ pc["inbox"] = "I"
     /\ \/ /\ \E c \in {x \in answers \cap open : x[2] = cur}:
                /\ state = "attached" /\ OpenLink(cur)
                /\ answers' = answers \ {c}
                /\ open' = open \ {c}
                /\ unconfirmed' = unconfirmed \ {c[1]}
           /\ UNCHANGED <<calls, state, editor, printed, event, crashes, oldTouch>>
        \/ /\ \E c \in {x \in open : x[2] = cur}:
                /\ state = "attached" /\ OpenLink(cur) /\ crashes < MaxCrash
                /\ crashes' = crashes + 1
                /\ open' = open \ {c}
                /\ calls' = calls \ {c}
                /\ answers' = answers \ {c}
                /\ unconfirmed' = unconfirmed \ {c[1]}
                /\ IF KeepOnError
                      THEN /\ editor' = (editor \cup {c[1]})
                      ELSE /\ TRUE
                           /\ UNCHANGED editor
           /\ UNCHANGED <<state, printed, event, oldTouch>>
        \/ /\ state = "attached" /\ OpenLink(cur) /\ main # screen.follows
           /\ state' = "ended"
           /\ printed' = (unconfirmed \cup (IF PrintEditor THEN editor ELSE {}))
           /\ UNCHANGED <<calls, answers, open, editor, unconfirmed, event, crashes, oldTouch>>
        \/ /\ \E a \in {x \in Attach : event[x]}:
                /\ state \notin {"quit", "ended"}
                /\ event' = [event EXCEPT ![a] = FALSE]
                /\ IF ~CheckAttach /\ a # cur
                      THEN /\ oldTouch' = TRUE
                      ELSE /\ TRUE
                           /\ UNCHANGED oldTouch
           /\ UNCHANGED <<calls, answers, open, state, editor, unconfirmed, printed, crashes>>
     /\ pc' = [pc EXCEPT !["inbox"] = "I"]
     /\ UNCHANGED << main, up, queue, script, gap, returned, coreLost, copies, 
                     link, cur, told, readMain, screen, hist, seenQueue, 
                     enters, submits, losses, stops, downs, blind, back, 
                     careless >>

Inbox == I

T == /\ pc["terminal"] = "T"
     /\ IF state \notin {"quit", "ended"}
           THEN /\ pc' = [pc EXCEPT !["terminal"] = "Lost"]
           ELSE /\ pc' = [pc EXCEPT !["terminal"] = "Done"]
     /\ UNCHANGED << main, up, queue, script, gap, returned, coreLost, copies, 
                     link, calls, answers, open, state, cur, editor, 
                     unconfirmed, told, printed, readMain, screen, hist, 
                     seenQueue, event, enters, submits, losses, stops, crashes, 
                     downs, oldTouch, blind, back, careless >>

Lost == /\ pc["terminal"] = "Lost"
        /\ (link[cur] = "dead") \/ (state \in {"quit", "ended"})
        /\ IF state = "attached"
              THEN /\ state' = "lost"
                   /\ open' = {}
              ELSE /\ TRUE
                   /\ UNCHANGED << open, state >>
        /\ pc' = [pc EXCEPT !["terminal"] = "Try"]
        /\ UNCHANGED << main, up, queue, script, gap, returned, coreLost, 
                        copies, link, calls, answers, cur, editor, unconfirmed, 
                        told, printed, readMain, screen, hist, seenQueue, 
                        event, enters, submits, losses, stops, crashes, downs, 
                        oldTouch, blind, back, careless >>

Try == /\ pc["terminal"] = "Try"
       /\ IF state \in {"lost", "main", "read"}
             THEN /\ IF state = "lost"
                        THEN /\ \/ /\ up /\ cur < MaxLoss + 1
                                   /\ cur' = cur + 1
                                   /\ link' = [link EXCEPT ![cur'] = "open"]
                                   /\ state' = "main"
                                   /\ UNCHANGED printed
                                \/ /\ up
                                   /\ state' = "ended"
                                   /\ printed' = (unconfirmed \cup (IF PrintEditor THEN editor ELSE {}))
                                   /\ UNCHANGED <<link, cur>>
                             /\ UNCHANGED << readMain, hist, seenQueue, blind >>
                        ELSE /\ IF link[cur] = "dead"
                                   THEN /\ state' = "lost"
                                        /\ UNCHANGED << readMain, hist, 
                                                        seenQueue, blind >>
                                   ELSE /\ IF state = "main"
                                              THEN /\ readMain' = [readMain EXCEPT ![cur] = main]
                                                   /\ state' = "read"
                                                   /\ UNCHANGED << hist, 
                                                                   seenQueue, 
                                                                   blind >>
                                              ELSE /\ hist' = [hist EXCEPT ![cur] = readMain[cur]]
                                                   /\ seenQueue' = queue
                                                   /\ state' = "draw"
                                                   /\ blind' = (blind \/ gap # {})
                                                   /\ UNCHANGED readMain
                             /\ UNCHANGED << link, cur, printed >>
                  /\ pc' = [pc EXCEPT !["terminal"] = "Try"]
             ELSE /\ pc' = [pc EXCEPT !["terminal"] = "Draw"]
                  /\ UNCHANGED << link, state, cur, printed, readMain, hist, 
                                  seenQueue, blind >>
       /\ UNCHANGED << main, up, queue, script, gap, returned, coreLost, 
                       copies, calls, answers, open, editor, unconfirmed, told, 
                       screen, event, enters, submits, losses, stops, crashes, 
                       downs, oldTouch, back, careless >>

Draw == /\ pc["terminal"] = "Draw"
        /\ IF state = "draw"
              THEN /\ screen' = [by |-> cur, hist |-> hist[cur],
                                 follows |-> IF ReadOnce THEN readMain[cur] ELSE main]
                   /\ told' = IF TellQueue THEN seenQueue ELSE {}
                   /\ back' = unconfirmed
                   /\ state' = "attached"
                   /\ IF Resend
                         THEN /\ LET S == {t \in unconfirmed : TRUE} IN
                                   /\ submits' = [t \in Text |-> submits[t] + IF t \in S THEN 1 ELSE 0]
                                   /\ calls' = (calls \cup {<<t, cur>> : t \in S})
                                   /\ open' = (open \cup {<<t, cur>> : t \in S})
                              /\ UNCHANGED << editor, unconfirmed >>
                         ELSE /\ IF ~Forget
                                    THEN /\ editor' = (editor \cup unconfirmed)
                                    ELSE /\ TRUE
                                         /\ UNCHANGED editor
                              /\ unconfirmed' = {}
                              /\ UNCHANGED << calls, open, submits >>
              ELSE /\ TRUE
                   /\ UNCHANGED << calls, open, state, editor, unconfirmed, 
                                   told, screen, submits, back >>
        /\ pc' = [pc EXCEPT !["terminal"] = "T"]
        /\ UNCHANGED << main, up, queue, script, gap, returned, coreLost, 
                        copies, link, answers, cur, printed, readMain, hist, 
                        seenQueue, event, enters, losses, stops, crashes, 
                        downs, oldTouch, blind, careless >>

Terminal == T \/ Lost \/ Try \/ Draw

R == /\ pc["roam"] = "R"
     /\ \/ /\ \E c \in calls:
                /\ up
                /\ calls' = calls \ {c}
                /\ IF ~(SameId /\ copies[c[1]] > 0)
                      THEN /\ copies' = [copies EXCEPT ![c[1]] = copies[c[1]] + 1]
                           /\ queue' = (queue \cup {c[1]})
                      ELSE /\ TRUE
                           /\ UNCHANGED << queue, copies >>
                /\ IF OpenLink(c[2])
                      THEN /\ answers' = (answers \cup {c})
                      ELSE /\ TRUE
                           /\ UNCHANGED answers
                /\ event' = [a \in Attach |-> event[a] \/ (OpenLink(a) /\ a = cur /\ state = "attached")]
           /\ UNCHANGED <<main, script, gap, returned, coreLost, stops, crashes>>
        \/ /\ \E t \in queue:
                /\ up
                /\ queue' = queue \ {t}
                /\ script' = (script \cup {t})
                /\ event' = [a \in Attach |-> event[a] \/ (OpenLink(a) /\ a = cur /\ state = "attached")]
           /\ UNCHANGED <<main, gap, returned, coreLost, copies, calls, answers, stops, crashes>>
        \/ /\ up /\ stops < MaxStop /\ queue # {} /\ gap = {}
           /\ stops' = stops + 1
           /\ gap' = queue
           /\ queue' = {}
           /\ UNCHANGED <<main, script, returned, coreLost, copies, calls, answers, event, crashes>>
        \/ /\ up /\ gap # {}
           /\ returned' = (returned \cup gap)
           /\ gap' = {}
           /\ UNCHANGED <<main, queue, script, coreLost, copies, calls, answers, event, stops, crashes>>
        \/ /\ gap # {} /\ crashes < MaxCrash
           /\ crashes' = crashes + 1
           /\ coreLost' = (coreLost \cup gap)
           /\ gap' = {}
           /\ UNCHANGED <<main, queue, script, returned, copies, calls, answers, event, stops>>
        \/ /\ up /\ main < MaxMove + 1
           /\ main' = main + 1
           /\ UNCHANGED <<queue, script, gap, returned, coreLost, copies, calls, answers, event, stops, crashes>>
     /\ pc' = [pc EXCEPT !["roam"] = "R"]
     /\ UNCHANGED << up, link, open, state, cur, editor, unconfirmed, told, 
                     printed, readMain, screen, hist, seenQueue, enters, 
                     submits, losses, downs, oldTouch, blind, back, careless >>

Roam == R

N == /\ pc["net"] = "N"
     /\ \/ /\ \E a \in {x \in Attach : OpenLink(x)}:
                /\ losses < MaxLoss
                /\ losses' = losses + 1
                /\ link' = [link EXCEPT ![a] = "dead"]
                /\ answers' = {c \in answers : c[2] # a}
           /\ UNCHANGED <<up, calls, downs>>
        \/ /\ \E c \in {x \in calls : link[x[2]] = "dead"}:
                calls' = calls \ {c}
           /\ UNCHANGED <<up, link, answers, losses, downs>>
        \/ /\ up /\ downs < 1 /\ losses < MaxLoss /\ \E a \in Attach : OpenLink(a)
           /\ downs' = downs + 1
           /\ losses' = losses + 1
           /\ up' = FALSE
           /\ link' = [a \in Attach |-> IF link[a] = "open" THEN "dead" ELSE link[a]]
           /\ answers' = {}
           /\ calls' = calls
        \/ /\ ~up
           /\ up' = TRUE
           /\ UNCHANGED <<link, calls, answers, losses, downs>>
     /\ pc' = [pc EXCEPT !["net"] = "N"]
     /\ UNCHANGED << main, queue, script, gap, returned, coreLost, copies, 
                     open, state, cur, editor, unconfirmed, told, printed, 
                     readMain, screen, hist, seenQueue, event, enters, submits, 
                     stops, crashes, oldTouch, blind, back, careless >>

Net == N

Next == Person \/ Inbox \/ Terminal \/ Roam \/ Net

Spec == Init /\ [][Next]_vars

\* END TRANSLATION

\* Fair: the terminal, and a server that comes back. Not the person, not Roam's other clients.
ServerBack == ~up /\ Net /\ up'
NoServerSpec == Spec /\ WF_vars(Terminal)
FairSpec == Spec /\ WF_vars(Terminal) /\ WF_vars(ServerBack)

TypeOK ==
  /\ main \in Main /\ cur \in Attach
  /\ state \in {"attached", "lost", "main", "read", "draw", "quit", "ended"}
  /\ UNION {queue, script, gap, returned, coreLost, editor, unconfirmed, told, printed} \subseteq Text
  /\ UNION {calls, answers, open} \subseteq Text \X Attach
  /\ screen.by \in Attach

Lives == state \notin {"quit", "ended"}
OneSubmit == \A t \in Text : submits[t] <= enters[t]
NoLoss == Lives => Typed \subseteq (Held \cup coreLost \cup editor \cup unconfirmed)
ExitTold == state = "ended" => Typed \subseteq (Held \cup coreLost \cup printed)
NoOld == ~oldTouch /\ (state = "attached" => screen.by = cur)
ScreenMain == screen.hist = readMain[screen.by] /\ screen.follows = screen.hist
QueueTold == (state = "attached" /\ screen.by > 1) => (back \cap seenQueue) \subseteq told
Once == ~careless => \A t \in Text : copies[t] <= 1
SentOnce == \A t \in Text : copies[t] <= 1
GapSeen == ~blind
Reattach == [](state = "lost" => <>(state \in {"attached", "quit", "ended"}))

\* Must fail on the design: each names a thing that has to occur.
NeverAttachedAgain == ~(state = "attached" /\ cur > 1)
AllAnswered == ~(state = "attached" /\ \E t \in back \cap editor : t \in Held)
NeverLate == ~(state = "attached" /\ \E c \in calls : c[2] < cur)
====
