---- MODULE Fork ----
(* `/fork`, `/clone` and `/new` of pi-roam-tui on Pi Roam 1.11.0, with the plugin `roam/tree`.
   `/resume` has the same change without a make.

     terminal --fork(at)--> server --part(at)--> worker of the source
        ^                     |----makeWorkspace--> Roam's list of sessions
        |                     |----fill----------> worker of the new session
        +------ answer -------+                        ^
                              other client --write-----+

   Measured facts. 1 action = 1 await or 1 commit:
   - The source is a list that only grows: a run or a person adds entries.
   - Each client sees the new session at once after the make, and can write.
   - A server crash cuts the terminal. A fill that is on its way can land later.
   - A worker crash gives an error to the server, before or after the commit.
   - A lost link gives no answer. The server can go on.
   - A call can stay without an answer on a good link, and an answer can be late. The
     terminal waits 45 s for each answer; the server waits 30 s for the fill, which can
     land later.
   - The user can send a text at each moment. pi can keep it until the prompt before it
     returns: at the end of a run, or in the change, because the old session ends there.
     An extension that holds that prompt can delay this to a moment after the change.
   - A person can make the source private at each moment.

   "Read" is 4 awaits in the code: 2 for the right to make, 2 for the entries. They
   are 1 action, because only the last one reads what another actor changes (`src`).

   Always true:
   - Whole:     a new session starts with all picked entries, or has none.
   - AsPicked:  the copy ends at the entry that the person picked.
   - AttachOk:  the terminal goes only to a whole copy.
   - OneEach:   1 command makes 1 session at most.
   - TellTruth: "refused" is told only if no session was made.
   - NoLoss:    what another client wrote is not deleted.
   - OwnSession: a text goes only to the session that the user meant at the Enter. In
     a change that is the new one, but it can fail to come: the text stays in the editor.
   - Settled:   no text waits for an answer of Roam when the command calls Roam.
   - Stays:     after an unknown result, a late answer does not move the terminal.
   - Readers:   a session from a private one is private. `truth` is the value at the
     last await before the make.

   True in the end:
   - Ends: each change ends, also after a crash, a loss or a call without an answer.
   - Texts: each text gets an answer, or is in the editor.
   - Copy: with no fault and no other client, the terminal is on a copy. *)
EXTENDS Integers, Sequences, FiniteSets

CONSTANTS MaxCall, MaxFault, MaxOther, MaxRun, MaxText,
          MayHide,    \* TRUE: a person can make the source private
          SendAt,     \* TRUE: the terminal sends the id of the last entry
          OneCommit,  \* TRUE: the fill is 1 commit
          CheckEmpty, \* TRUE: the fill refuses a session with an entry
          FillFirst,  \* TRUE: the server answers after the fill
          Retry,      \* TRUE: the terminal sends an unknown call again
          Delete,     \* TRUE: the server deletes the session after a bad fill
          TellAll,    \* TRUE: an error after the make is told as "unknown"
          Guess,      \* TRUE: after "unknown", the terminal opens a new session
          Gate,       \* TRUE: in a change, no text goes to Roam
          Ticket,     \* TRUE: a text goes only to the session of its Enter
          KeepPrivate, \* TRUE: a session from a private one is private
          LateLook,   \* TRUE: "is it private?" is the last read before the make
          TellNoFill, \* TRUE: no fill is told as "unknown"
          Limit,      \* TRUE: the terminal waits for an answer for a limited time
          LateMove,   \* TRUE: a late answer moves the terminal
          Holds       \* TRUE: an extension can hold a prompt of pi

Call  == 1..MaxCall
Text  == 1..MaxText
None  == -2          \* no Enter, or not sent
Nowhere == -1        \* the Enter was in a change: the user means the new session
Other == 0           \* an entry of another client in a new session

(* --algorithm Fork {
variables
  src = 2,                             \* the source has the entries 1..src
  pick = [c \in Call |-> 0],           \* the entry that the person picked
  asked = {}, reply = [c \in Call |-> "none"],
  part = [c \in Call |-> 0],           \* what the server read: 1..part
  private = FALSE,                     \* only its owner can read the source
  looked = [c \in Call |-> FALSE],     \* `private`, as the server read it
  truth = [c \in Call |-> FALSE],      \* `private` at the last await before the make
  open = [c \in Call |-> FALSE],       \* all people of the place can read the new session
  made = {}, gone = {},
  new = [c \in Call |-> <<>>],         \* the entries of the new session
  fill = [c \in Call |-> "no"],
  \* terminal
  state = "ready", cur = 0, at = 0,    \* at = 0: on the source
  up = TRUE, told = [c \in Call |-> "none"], commands = 0,
  mute = FALSE,                        \* the new session gives no first view
  changing = FALSE,                    \* from the Enter of the command until its end
  agent = 0,                           \* the session of pi's AgentSession
  \* texts of the user
  saw = [t \in Text |-> None],         \* the session that the user meant at the Enter
  text = [t \in Text |-> "no"], via = [t \in Text |-> None], went = [t \in Text |-> None],
  \* budgets
  faults = 0, others = 0, runs = 0;

define {
  Copied(c) == SelectSeq(new[c], LAMBDA e : e # Other)
  All(n) == [i \in 1..n |-> i]
  IsWhole(c) == Len(new[c]) >= part[c] /\ SubSeq(new[c], 1, part[c]) = All(part[c])
                /\ Copied(c) = All(part[c])
  Silent(c) == pc[<<"server", c>>] \in {"End", "Done"} /\ reply[c] = "none"
  Kept(who) == \E t \in Text : text[t] = "typed" /\ saw[t] \in who
}

macro Fault() { await faults < MaxFault; faults := faults + 1; }
\* Without a held prompt, pi gives a text of the change at once.
macro Open() { await Holds \/ ~Kept({Nowhere}); state := "ready"; changing := FALSE; mute := FALSE; }
macro Ask(n) {
  with (c = Cardinality(asked) + 1, e = n) {
    pick[c] := e; asked := asked \cup {c}; cur := c; state := "wait";
  }
}

\* The terminal, and the person who types a command again.
fair process (Terminal = <<"terminal", 0>>) {
T: while (at = 0 /\ (state # "ready" \/ Cardinality(asked) < MaxCall \/ ~up)) {
    if (~up) { up := TRUE; }                \* the loop of connection.mjs
    else if (state = "ready") {
      either { state := "enter"; changing := TRUE; }
      or with (c \in {d \in asked : told[d] = "unknown" /\ reply[d] = "ok"}) {
        await LateMove; at := c; agent := c; state := "on";
      }
    } else if (state = "enter") {
      if (\E t \in Text : text[t] = "sent") { Open(); }
      else with (n \in 0..src) { Ask(n); commands := commands + 1; }  \* 0: no copy (/new)
    } else if (state = "wait") {
      either { await reply[cur] = "refused"; told[cur] := "refused"; Open(); }
      or { await reply[cur] = "ok"; state := "go"; either { skip; } or { Fault(); mute := TRUE; } }
      or {
        either { await reply[cur] = "unknown"; }
        or { Fault(); up := FALSE; }        \* the network
        or { await reply[cur] = "cut"; up := FALSE; }
        or { await Limit /\ Silent(cur); }
        or { await Limit /\ reply[cur] = "none" /\ ~Silent(cur); Fault(); };  \* only slow
        told[cur] := "unknown";
        if (Retry /\ Cardinality(asked) < MaxCall) { Ask(pick[cur]); }
        else if (Guess /\ cur \in made) { at := cur; agent := cur; state := "on"; changing := FALSE; }
        else { Open(); };
      }
    } else if (state = "go") {              \* the attach to the new session
      either { await ~mute; agent := cur; state := "show"; }
      or { Fault(); told[cur] := "exists"; Open(); }
      or { await Limit /\ mute; told[cur] := "exists"; Open(); }
    } else {                                \* its screen; the old session gave back what pi kept
      await Holds \/ ~Kept({Nowhere, 0});
      at := cur; state := "on"; changing := FALSE;
    }
  }
}

\* 1 call on the server. "cut": the server crashed. An end without a reply: no answer comes.
fair process (Server \in {<<"server", c>> : c \in Call}) {
Read:                                      \* the right to make, then the entries
  await self[2] \in asked;
  if (~LateLook) { looked[self[2]] := private; };
  either { part[self[2]] := IF SendAt THEN pick[self[2]] ELSE src; }
  or { Fault(); reply[self[2]] := "refused"; goto End; } \* no reader, no entry
  or { Fault(); reply[self[2]] := "cut"; goto End; }
  or { Fault(); goto End; };
Look:                                      \* the last await before the make
  if (LateLook) { looked[self[2]] := private; };
  truth[self[2]] := private;
Make:  \* A source that becomes private here has a shared copy: as a copy made 1 s sooner.
  open[self[2]] := ~(KeepPrivate /\ looked[self[2]]);
  either { made := made \cup {self[2]}; }
  or { Fault(); reply[self[2]] := "refused"; goto End; } \* no editor there
  or { Fault(); reply[self[2]] := "cut"; goto End; }
  or { Fault(); made := made \cup {self[2]}; reply[self[2]] := "cut"; goto End; }
  or { Fault(); made := made \cup {self[2]}; goto End; };
Send:
  if (pick[self[2]] = 0) { reply[self[2]] := "ok"; goto End; }
  else either { Fault(); reply[self[2]] := IF TellNoFill THEN "unknown" ELSE "ok"; goto End; } \* the server ends
  or { fill[self[2]] := "sent"; if (~FillFirst) { reply[self[2]] := "ok"; }; }
  or { Fault(); fill[self[2]] := "sent"; reply[self[2]] := "cut"; goto End; };
Answer:
  either { await fill[self[2]] = "done"; reply[self[2]] := "ok"; goto End; }
  or { await fill[self[2]] = "error"; reply[self[2]] := IF TellAll THEN "unknown" ELSE "refused"; }
  or { Fault(); reply[self[2]] := "unknown"; goto End; }  \* 30 s are over
  or { Fault(); reply[self[2]] := "cut"; goto End; };
Clean:
  if (Delete) { gone := gone \cup {self[2]}; };
End: skip;
}

\* The worker of the new session.
fair process (Worker \in {<<"worker", c>> : c \in Call}) {
Commit:
  await fill[self[2]] = "sent";
  either { Fault(); fill[self[2]] := "error"; goto Stop; }
  or {
    if (CheckEmpty /\ new[self[2]] # <<>>) { fill[self[2]] := "error"; goto Stop; }
    else if (OneCommit) { new[self[2]] := new[self[2]] \o All(part[self[2]]); }
  };
More:
  while (Len(Copied(self[2])) < part[self[2]]) {
    either { new[self[2]] := Append(new[self[2]], Len(Copied(self[2])) + 1); }
    or { Fault(); fill[self[2]] := "error"; goto Stop; }
  };
Reply:
  either { fill[self[2]] := "done"; } or { Fault(); fill[self[2]] := "error"; };
Stop: skip;
}

\* A text after its Enter. pi can keep it, and then gives it to the session of that moment.
fair process (Prompt \in {<<"text", t>> : t \in Text}) {
Give:
  await text[self[2]] = "typed"; via[self[2]] := agent;
Submit:
  if (~up \/ via[self[2]] # agent \/ (Gate /\ changing) \/ (Ticket /\ saw[self[2]] # via[self[2]])) {
    text[self[2]] := "editor"; goto Rest;
  } else { went[self[2]] := via[self[2]]; text[self[2]] := "sent"; };
Answered:
  either { text[self[2]] := "done"; } or { Fault(); text[self[2]] := "editor"; };
Rest: skip;
}

\* A run in the source, another client in a new session, the owner, and the Enter of the user.
process (World = <<"world", 0>>) {
W: while (TRUE) {
    either { await runs < MaxRun; runs := runs + 1; src := src + 1; }
    or { with (c \in made \ gone) { await others < MaxOther; others := others + 1; new[c] := Append(new[c], Other); } }
    or { await MayHide /\ ~private; private := TRUE; }
    or { with (t \in {u \in Text : text[u] = "no"}) { text[t] := "typed"; saw[t] := IF changing THEN Nowhere ELSE at; } }
  }
}
} *)
\* BEGIN TRANSLATION
VARIABLES pc, src, pick, asked, reply, part, private, looked, truth, open, 
          made, gone, new, fill, state, cur, at, up, told, commands, mute, 
          changing, agent, saw, text, via, went, faults, others, runs

(* define statement *)
Copied(c) == SelectSeq(new[c], LAMBDA e : e # Other)
All(n) == [i \in 1..n |-> i]
IsWhole(c) == Len(new[c]) >= part[c] /\ SubSeq(new[c], 1, part[c]) = All(part[c])
              /\ Copied(c) = All(part[c])
Silent(c) == pc[<<"server", c>>] \in {"End", "Done"} /\ reply[c] = "none"
Kept(who) == \E t \in Text : text[t] = "typed" /\ saw[t] \in who


vars == << pc, src, pick, asked, reply, part, private, looked, truth, open, 
           made, gone, new, fill, state, cur, at, up, told, commands, mute, 
           changing, agent, saw, text, via, went, faults, others, runs >>

ProcSet == {<<"terminal", 0>>} \cup ({<<"server", c>> : c \in Call}) \cup ({<<"worker", c>> : c \in Call}) \cup ({<<"text", t>> : t \in Text}) \cup {<<"world", 0>>}

Init == (* Global variables *)
        /\ src = 2
        /\ pick = [c \in Call |-> 0]
        /\ asked = {}
        /\ reply = [c \in Call |-> "none"]
        /\ part = [c \in Call |-> 0]
        /\ private = FALSE
        /\ looked = [c \in Call |-> FALSE]
        /\ truth = [c \in Call |-> FALSE]
        /\ open = [c \in Call |-> FALSE]
        /\ made = {}
        /\ gone = {}
        /\ new = [c \in Call |-> <<>>]
        /\ fill = [c \in Call |-> "no"]
        /\ state = "ready"
        /\ cur = 0
        /\ at = 0
        /\ up = TRUE
        /\ told = [c \in Call |-> "none"]
        /\ commands = 0
        /\ mute = FALSE
        /\ changing = FALSE
        /\ agent = 0
        /\ saw = [t \in Text |-> None]
        /\ text = [t \in Text |-> "no"]
        /\ via = [t \in Text |-> None]
        /\ went = [t \in Text |-> None]
        /\ faults = 0
        /\ others = 0
        /\ runs = 0
        /\ pc = [self \in ProcSet |-> CASE self = <<"terminal", 0>> -> "T"
                                        [] self \in {<<"server", c>> : c \in Call} -> "Read"
                                        [] self \in {<<"worker", c>> : c \in Call} -> "Commit"
                                        [] self \in {<<"text", t>> : t \in Text} -> "Give"
                                        [] self = <<"world", 0>> -> "W"]

T == /\ pc[<<"terminal", 0>>] = "T"
     /\ IF at = 0 /\ (state # "ready" \/ Cardinality(asked) < MaxCall \/ ~up)
           THEN /\ IF ~up
                      THEN /\ up' = TRUE
                           /\ UNCHANGED << pick, asked, state, cur, at, told, 
                                           commands, mute, changing, agent, 
                                           faults >>
                      ELSE /\ IF state = "ready"
                                 THEN /\ \/ /\ state' = "enter"
                                            /\ changing' = TRUE
                                            /\ UNCHANGED <<at, agent>>
                                         \/ /\ \E c \in {d \in asked : told[d] = "unknown" /\ reply[d] = "ok"}:
                                                 /\ LateMove
                                                 /\ at' = c
                                                 /\ agent' = c
                                                 /\ state' = "on"
                                            /\ UNCHANGED changing
                                      /\ UNCHANGED << pick, asked, cur, up, 
                                                      told, commands, mute, 
                                                      faults >>
                                 ELSE /\ IF state = "enter"
                                            THEN /\ IF \E t \in Text : text[t] = "sent"
                                                       THEN /\ Holds \/ ~Kept({Nowhere})
                                                            /\ state' = "ready"
                                                            /\ changing' = FALSE
                                                            /\ mute' = FALSE
                                                            /\ UNCHANGED << pick, 
                                                                            asked, 
                                                                            cur, 
                                                                            commands >>
                                                       ELSE /\ \E n \in 0..src:
                                                                 /\ LET c == Cardinality(asked) + 1 IN
                                                                      LET e == n IN
                                                                        /\ pick' = [pick EXCEPT ![c] = e]
                                                                        /\ asked' = (asked \cup {c})
                                                                        /\ cur' = c
                                                                        /\ state' = "wait"
                                                                 /\ commands' = commands + 1
                                                            /\ UNCHANGED << mute, 
                                                                            changing >>
                                                 /\ UNCHANGED << at, up, told, 
                                                                 agent, faults >>
                                            ELSE /\ IF state = "wait"
                                                       THEN /\ \/ /\ reply[cur] = "refused"
                                                                  /\ told' = [told EXCEPT ![cur] = "refused"]
                                                                  /\ Holds \/ ~Kept({Nowhere})
                                                                  /\ state' = "ready"
                                                                  /\ changing' = FALSE
                                                                  /\ mute' = FALSE
                                                                  /\ UNCHANGED <<pick, asked, cur, at, up, agent, faults>>
                                                               \/ /\ reply[cur] = "ok"
                                                                  /\ state' = "go"
                                                                  /\ \/ /\ TRUE
                                                                        /\ UNCHANGED <<mute, faults>>
                                                                     \/ /\ faults < MaxFault
                                                                        /\ faults' = faults + 1
                                                                        /\ mute' = TRUE
                                                                  /\ UNCHANGED <<pick, asked, cur, at, up, told, changing, agent>>
                                                               \/ /\ \/ /\ reply[cur] = "unknown"
                                                                        /\ UNCHANGED <<up, faults>>
                                                                     \/ /\ faults < MaxFault
                                                                        /\ faults' = faults + 1
                                                                        /\ up' = FALSE
                                                                     \/ /\ reply[cur] = "cut"
                                                                        /\ up' = FALSE
                                                                        /\ UNCHANGED faults
                                                                     \/ /\ Limit /\ Silent(cur)
                                                                        /\ UNCHANGED <<up, faults>>
                                                                     \/ /\ Limit /\ reply[cur] = "none" /\ ~Silent(cur)
                                                                        /\ faults < MaxFault
                                                                        /\ faults' = faults + 1
                                                                        /\ up' = up
                                                                  /\ told' = [told EXCEPT ![cur] = "unknown"]
                                                                  /\ IF Retry /\ Cardinality(asked) < MaxCall
                                                                        THEN /\ LET c == Cardinality(asked) + 1 IN
                                                                                  LET e == pick[cur] IN
                                                                                    /\ pick' = [pick EXCEPT ![c] = e]
                                                                                    /\ asked' = (asked \cup {c})
                                                                                    /\ cur' = c
                                                                                    /\ state' = "wait"
                                                                             /\ UNCHANGED << at, 
                                                                                             mute, 
                                                                                             changing, 
                                                                                             agent >>
                                                                        ELSE /\ IF Guess /\ cur \in made
                                                                                   THEN /\ at' = cur
                                                                                        /\ agent' = cur
                                                                                        /\ state' = "on"
                                                                                        /\ changing' = FALSE
                                                                                        /\ mute' = mute
                                                                                   ELSE /\ Holds \/ ~Kept({Nowhere})
                                                                                        /\ state' = "ready"
                                                                                        /\ changing' = FALSE
                                                                                        /\ mute' = FALSE
                                                                                        /\ UNCHANGED << at, 
                                                                                                        agent >>
                                                                             /\ UNCHANGED << pick, 
                                                                                             asked, 
                                                                                             cur >>
                                                       ELSE /\ IF state = "go"
                                                                  THEN /\ \/ /\ ~mute
                                                                             /\ agent' = cur
                                                                             /\ state' = "show"
                                                                             /\ UNCHANGED <<told, mute, changing, faults>>
                                                                          \/ /\ faults < MaxFault
                                                                             /\ faults' = faults + 1
                                                                             /\ told' = [told EXCEPT ![cur] = "exists"]
                                                                             /\ Holds \/ ~Kept({Nowhere})
                                                                             /\ state' = "ready"
                                                                             /\ changing' = FALSE
                                                                             /\ mute' = FALSE
                                                                             /\ agent' = agent
                                                                          \/ /\ Limit /\ mute
                                                                             /\ told' = [told EXCEPT ![cur] = "exists"]
                                                                             /\ Holds \/ ~Kept({Nowhere})
                                                                             /\ state' = "ready"
                                                                             /\ changing' = FALSE
                                                                             /\ mute' = FALSE
                                                                             /\ UNCHANGED <<agent, faults>>
                                                                       /\ at' = at
                                                                  ELSE /\ Holds \/ ~Kept({Nowhere, 0})
                                                                       /\ at' = cur
                                                                       /\ state' = "on"
                                                                       /\ changing' = FALSE
                                                                       /\ UNCHANGED << told, 
                                                                                       mute, 
                                                                                       agent, 
                                                                                       faults >>
                                                            /\ UNCHANGED << pick, 
                                                                            asked, 
                                                                            cur, 
                                                                            up >>
                                                 /\ UNCHANGED commands
                /\ pc' = [pc EXCEPT ![<<"terminal", 0>>] = "T"]
           ELSE /\ pc' = [pc EXCEPT ![<<"terminal", 0>>] = "Done"]
                /\ UNCHANGED << pick, asked, state, cur, at, up, told, 
                                commands, mute, changing, agent, faults >>
     /\ UNCHANGED << src, reply, part, private, looked, truth, open, made, 
                     gone, new, fill, saw, text, via, went, others, runs >>

Terminal == T

Read(self) == /\ pc[self] = "Read"
              /\ self[2] \in asked
              /\ IF ~LateLook
                    THEN /\ looked' = [looked EXCEPT ![self[2]] = private]
                    ELSE /\ TRUE
                         /\ UNCHANGED looked
              /\ \/ /\ part' = [part EXCEPT ![self[2]] = IF SendAt THEN pick[self[2]] ELSE src]
                    /\ pc' = [pc EXCEPT ![self] = "Look"]
                    /\ UNCHANGED <<reply, faults>>
                 \/ /\ faults < MaxFault
                    /\ faults' = faults + 1
                    /\ reply' = [reply EXCEPT ![self[2]] = "refused"]
                    /\ pc' = [pc EXCEPT ![self] = "End"]
                    /\ part' = part
                 \/ /\ faults < MaxFault
                    /\ faults' = faults + 1
                    /\ reply' = [reply EXCEPT ![self[2]] = "cut"]
                    /\ pc' = [pc EXCEPT ![self] = "End"]
                    /\ part' = part
                 \/ /\ faults < MaxFault
                    /\ faults' = faults + 1
                    /\ pc' = [pc EXCEPT ![self] = "End"]
                    /\ UNCHANGED <<reply, part>>
              /\ UNCHANGED << src, pick, asked, private, truth, open, made, 
                              gone, new, fill, state, cur, at, up, told, 
                              commands, mute, changing, agent, saw, text, via, 
                              went, others, runs >>

Look(self) == /\ pc[self] = "Look"
              /\ IF LateLook
                    THEN /\ looked' = [looked EXCEPT ![self[2]] = private]
                    ELSE /\ TRUE
                         /\ UNCHANGED looked
              /\ truth' = [truth EXCEPT ![self[2]] = private]
              /\ pc' = [pc EXCEPT ![self] = "Make"]
              /\ UNCHANGED << src, pick, asked, reply, part, private, open, 
                              made, gone, new, fill, state, cur, at, up, told, 
                              commands, mute, changing, agent, saw, text, via, 
                              went, faults, others, runs >>

Make(self) == /\ pc[self] = "Make"
              /\ open' = [open EXCEPT ![self[2]] = ~(KeepPrivate /\ looked[self[2]])]
              /\ \/ /\ made' = (made \cup {self[2]})
                    /\ pc' = [pc EXCEPT ![self] = "Send"]
                    /\ UNCHANGED <<reply, faults>>
                 \/ /\ faults < MaxFault
                    /\ faults' = faults + 1
                    /\ reply' = [reply EXCEPT ![self[2]] = "refused"]
                    /\ pc' = [pc EXCEPT ![self] = "End"]
                    /\ made' = made
                 \/ /\ faults < MaxFault
                    /\ faults' = faults + 1
                    /\ reply' = [reply EXCEPT ![self[2]] = "cut"]
                    /\ pc' = [pc EXCEPT ![self] = "End"]
                    /\ made' = made
                 \/ /\ faults < MaxFault
                    /\ faults' = faults + 1
                    /\ made' = (made \cup {self[2]})
                    /\ reply' = [reply EXCEPT ![self[2]] = "cut"]
                    /\ pc' = [pc EXCEPT ![self] = "End"]
                 \/ /\ faults < MaxFault
                    /\ faults' = faults + 1
                    /\ made' = (made \cup {self[2]})
                    /\ pc' = [pc EXCEPT ![self] = "End"]
                    /\ reply' = reply
              /\ UNCHANGED << src, pick, asked, part, private, looked, truth, 
                              gone, new, fill, state, cur, at, up, told, 
                              commands, mute, changing, agent, saw, text, via, 
                              went, others, runs >>

Send(self) == /\ pc[self] = "Send"
              /\ IF pick[self[2]] = 0
                    THEN /\ reply' = [reply EXCEPT ![self[2]] = "ok"]
                         /\ pc' = [pc EXCEPT ![self] = "End"]
                         /\ UNCHANGED << fill, faults >>
                    ELSE /\ \/ /\ faults < MaxFault
                               /\ faults' = faults + 1
                               /\ reply' = [reply EXCEPT ![self[2]] = IF TellNoFill THEN "unknown" ELSE "ok"]
                               /\ pc' = [pc EXCEPT ![self] = "End"]
                               /\ fill' = fill
                            \/ /\ fill' = [fill EXCEPT ![self[2]] = "sent"]
                               /\ IF ~FillFirst
                                     THEN /\ reply' = [reply EXCEPT ![self[2]] = "ok"]
                                     ELSE /\ TRUE
                                          /\ reply' = reply
                               /\ pc' = [pc EXCEPT ![self] = "Answer"]
                               /\ UNCHANGED faults
                            \/ /\ faults < MaxFault
                               /\ faults' = faults + 1
                               /\ fill' = [fill EXCEPT ![self[2]] = "sent"]
                               /\ reply' = [reply EXCEPT ![self[2]] = "cut"]
                               /\ pc' = [pc EXCEPT ![self] = "End"]
              /\ UNCHANGED << src, pick, asked, part, private, looked, truth, 
                              open, made, gone, new, state, cur, at, up, told, 
                              commands, mute, changing, agent, saw, text, via, 
                              went, others, runs >>

Answer(self) == /\ pc[self] = "Answer"
                /\ \/ /\ fill[self[2]] = "done"
                      /\ reply' = [reply EXCEPT ![self[2]] = "ok"]
                      /\ pc' = [pc EXCEPT ![self] = "End"]
                      /\ UNCHANGED faults
                   \/ /\ fill[self[2]] = "error"
                      /\ reply' = [reply EXCEPT ![self[2]] = IF TellAll THEN "unknown" ELSE "refused"]
                      /\ pc' = [pc EXCEPT ![self] = "Clean"]
                      /\ UNCHANGED faults
                   \/ /\ faults < MaxFault
                      /\ faults' = faults + 1
                      /\ reply' = [reply EXCEPT ![self[2]] = "unknown"]
                      /\ pc' = [pc EXCEPT ![self] = "End"]
                   \/ /\ faults < MaxFault
                      /\ faults' = faults + 1
                      /\ reply' = [reply EXCEPT ![self[2]] = "cut"]
                      /\ pc' = [pc EXCEPT ![self] = "End"]
                /\ UNCHANGED << src, pick, asked, part, private, looked, truth, 
                                open, made, gone, new, fill, state, cur, at, 
                                up, told, commands, mute, changing, agent, saw, 
                                text, via, went, others, runs >>

Clean(self) == /\ pc[self] = "Clean"
               /\ IF Delete
                     THEN /\ gone' = (gone \cup {self[2]})
                     ELSE /\ TRUE
                          /\ gone' = gone
               /\ pc' = [pc EXCEPT ![self] = "End"]
               /\ UNCHANGED << src, pick, asked, reply, part, private, looked, 
                               truth, open, made, new, fill, state, cur, at, 
                               up, told, commands, mute, changing, agent, saw, 
                               text, via, went, faults, others, runs >>

End(self) == /\ pc[self] = "End"
             /\ TRUE
             /\ pc' = [pc EXCEPT ![self] = "Done"]
             /\ UNCHANGED << src, pick, asked, reply, part, private, looked, 
                             truth, open, made, gone, new, fill, state, cur, 
                             at, up, told, commands, mute, changing, agent, 
                             saw, text, via, went, faults, others, runs >>

Server(self) == Read(self) \/ Look(self) \/ Make(self) \/ Send(self)
                   \/ Answer(self) \/ Clean(self) \/ End(self)

Commit(self) == /\ pc[self] = "Commit"
                /\ fill[self[2]] = "sent"
                /\ \/ /\ faults < MaxFault
                      /\ faults' = faults + 1
                      /\ fill' = [fill EXCEPT ![self[2]] = "error"]
                      /\ pc' = [pc EXCEPT ![self] = "Stop"]
                      /\ new' = new
                   \/ /\ IF CheckEmpty /\ new[self[2]] # <<>>
                            THEN /\ fill' = [fill EXCEPT ![self[2]] = "error"]
                                 /\ pc' = [pc EXCEPT ![self] = "Stop"]
                                 /\ new' = new
                            ELSE /\ IF OneCommit
                                       THEN /\ new' = [new EXCEPT ![self[2]] = new[self[2]] \o All(part[self[2]])]
                                       ELSE /\ TRUE
                                            /\ new' = new
                                 /\ pc' = [pc EXCEPT ![self] = "More"]
                                 /\ fill' = fill
                      /\ UNCHANGED faults
                /\ UNCHANGED << src, pick, asked, reply, part, private, looked, 
                                truth, open, made, gone, state, cur, at, up, 
                                told, commands, mute, changing, agent, saw, 
                                text, via, went, others, runs >>

More(self) == /\ pc[self] = "More"
              /\ IF Len(Copied(self[2])) < part[self[2]]
                    THEN /\ \/ /\ new' = [new EXCEPT ![self[2]] = Append(new[self[2]], Len(Copied(self[2])) + 1)]
                               /\ pc' = [pc EXCEPT ![self] = "More"]
                               /\ UNCHANGED <<fill, faults>>
                            \/ /\ faults < MaxFault
                               /\ faults' = faults + 1
                               /\ fill' = [fill EXCEPT ![self[2]] = "error"]
                               /\ pc' = [pc EXCEPT ![self] = "Stop"]
                               /\ new' = new
                    ELSE /\ pc' = [pc EXCEPT ![self] = "Reply"]
                         /\ UNCHANGED << new, fill, faults >>
              /\ UNCHANGED << src, pick, asked, reply, part, private, looked, 
                              truth, open, made, gone, state, cur, at, up, 
                              told, commands, mute, changing, agent, saw, text, 
                              via, went, others, runs >>

Reply(self) == /\ pc[self] = "Reply"
               /\ \/ /\ fill' = [fill EXCEPT ![self[2]] = "done"]
                     /\ UNCHANGED faults
                  \/ /\ faults < MaxFault
                     /\ faults' = faults + 1
                     /\ fill' = [fill EXCEPT ![self[2]] = "error"]
               /\ pc' = [pc EXCEPT ![self] = "Stop"]
               /\ UNCHANGED << src, pick, asked, reply, part, private, looked, 
                               truth, open, made, gone, new, state, cur, at, 
                               up, told, commands, mute, changing, agent, saw, 
                               text, via, went, others, runs >>

Stop(self) == /\ pc[self] = "Stop"
              /\ TRUE
              /\ pc' = [pc EXCEPT ![self] = "Done"]
              /\ UNCHANGED << src, pick, asked, reply, part, private, looked, 
                              truth, open, made, gone, new, fill, state, cur, 
                              at, up, told, commands, mute, changing, agent, 
                              saw, text, via, went, faults, others, runs >>

Worker(self) == Commit(self) \/ More(self) \/ Reply(self) \/ Stop(self)

Give(self) == /\ pc[self] = "Give"
              /\ text[self[2]] = "typed"
              /\ via' = [via EXCEPT ![self[2]] = agent]
              /\ pc' = [pc EXCEPT ![self] = "Submit"]
              /\ UNCHANGED << src, pick, asked, reply, part, private, looked, 
                              truth, open, made, gone, new, fill, state, cur, 
                              at, up, told, commands, mute, changing, agent, 
                              saw, text, went, faults, others, runs >>

Submit(self) == /\ pc[self] = "Submit"
                /\ IF ~up \/ via[self[2]] # agent \/ (Gate /\ changing) \/ (Ticket /\ saw[self[2]] # via[self[2]])
                      THEN /\ text' = [text EXCEPT ![self[2]] = "editor"]
                           /\ pc' = [pc EXCEPT ![self] = "Rest"]
                           /\ went' = went
                      ELSE /\ went' = [went EXCEPT ![self[2]] = via[self[2]]]
                           /\ text' = [text EXCEPT ![self[2]] = "sent"]
                           /\ pc' = [pc EXCEPT ![self] = "Answered"]
                /\ UNCHANGED << src, pick, asked, reply, part, private, looked, 
                                truth, open, made, gone, new, fill, state, cur, 
                                at, up, told, commands, mute, changing, agent, 
                                saw, via, faults, others, runs >>

Answered(self) == /\ pc[self] = "Answered"
                  /\ \/ /\ text' = [text EXCEPT ![self[2]] = "done"]
                        /\ UNCHANGED faults
                     \/ /\ faults < MaxFault
                        /\ faults' = faults + 1
                        /\ text' = [text EXCEPT ![self[2]] = "editor"]
                  /\ pc' = [pc EXCEPT ![self] = "Rest"]
                  /\ UNCHANGED << src, pick, asked, reply, part, private, 
                                  looked, truth, open, made, gone, new, fill, 
                                  state, cur, at, up, told, commands, mute, 
                                  changing, agent, saw, via, went, others, 
                                  runs >>

Rest(self) == /\ pc[self] = "Rest"
              /\ TRUE
              /\ pc' = [pc EXCEPT ![self] = "Done"]
              /\ UNCHANGED << src, pick, asked, reply, part, private, looked, 
                              truth, open, made, gone, new, fill, state, cur, 
                              at, up, told, commands, mute, changing, agent, 
                              saw, text, via, went, faults, others, runs >>

Prompt(self) == Give(self) \/ Submit(self) \/ Answered(self) \/ Rest(self)

W == /\ pc[<<"world", 0>>] = "W"
     /\ \/ /\ runs < MaxRun
           /\ runs' = runs + 1
           /\ src' = src + 1
           /\ UNCHANGED <<private, new, saw, text, others>>
        \/ /\ \E c \in made \ gone:
                /\ others < MaxOther
                /\ others' = others + 1
                /\ new' = [new EXCEPT ![c] = Append(new[c], Other)]
           /\ UNCHANGED <<src, private, saw, text, runs>>
        \/ /\ MayHide /\ ~private
           /\ private' = TRUE
           /\ UNCHANGED <<src, new, saw, text, others, runs>>
        \/ /\ \E t \in {u \in Text : text[u] = "no"}:
                /\ text' = [text EXCEPT ![t] = "typed"]
                /\ saw' = [saw EXCEPT ![t] = IF changing THEN Nowhere ELSE at]
           /\ UNCHANGED <<src, private, new, others, runs>>
     /\ pc' = [pc EXCEPT ![<<"world", 0>>] = "W"]
     /\ UNCHANGED << pick, asked, reply, part, looked, truth, open, made, gone, 
                     fill, state, cur, at, up, told, commands, mute, changing, 
                     agent, via, went, faults >>

World == W

Next == Terminal \/ World
           \/ (\E self \in {<<"server", c>> : c \in Call}: Server(self))
           \/ (\E self \in {<<"worker", c>> : c \in Call}: Worker(self))
           \/ (\E self \in {<<"text", t>> : t \in Text}: Prompt(self))

Spec == /\ Init /\ [][Next]_vars
        /\ WF_vars(Terminal)
        /\ \A self \in {<<"server", c>> : c \in Call} : WF_vars(Server(self))
        /\ \A self \in {<<"worker", c>> : c \in Call} : WF_vars(Worker(self))
        /\ \A self \in {<<"text", t>> : t \in Text} : WF_vars(Prompt(self))

\* END TRANSLATION

TypeOK ==
  /\ src \in 2..(2 + MaxRun) /\ at \in 0..MaxCall /\ made \subseteq asked /\ gone \subseteq made
  /\ state \in {"ready", "enter", "wait", "go", "show", "on"} /\ faults \in 0..MaxFault
  /\ \A c \in Call : fill[c] \in {"no", "sent", "done", "error"}
  /\ \A c \in Call : reply[c] \in {"none", "ok", "refused", "unknown", "cut"}

Whole     == \A c \in made : Copied(c) = <<>> \/ IsWhole(c)
AsPicked  == \A c \in made : part[c] = pick[c]
AttachOk  == at # 0 => pick[at] = 0 \/ (Copied(at) # <<>> /\ IsWhole(at))
OneEach   == Cardinality(made) <= commands
TellTruth == \A c \in Call : /\ told[c] = "refused" => c \notin made
                             /\ told[c] = "exists" => c \in made /\ (pick[c] = 0 \/ IsWhole(c))
OwnSession == \A t \in Text : went[t] # None => went[t] = saw[t]
Settled   == state \in {"wait", "go", "show", "on"} /\ changing => \A t \in Text : text[t] # "sent"
Readers   == \A c \in made : truth[c] => ~open[c]
Stays     == at # 0 => told[at] = "none"
NoLoss    == \A c \in gone : new[c] = Copied(c)

Ends == changing ~> ~changing
Copy == <>(at # 0)
Texts == \A t \in Text : text[t] = "typed" ~> text[t] \in {"done", "editor"}

\* "Reach" rules must fail: the design does its work, also in the bad cases.
NoCopy       == at = 0 \/ pick[at] = 0
NoLateCopy   == ~\E c \in Call : told[c] = "unknown" /\ Copied(c) # <<>>
NoEmpty      == ~\E c \in Call : told[c] = "unknown" /\ c \in made /\ Copied(c) = <<>> /\ fill[c] = "error"
NoNewText    == \A t \in Text : went[t] \in {None, 0}
NoKept       == ~\E t \in Text : at # 0 /\ saw[t] = Nowhere /\ text[t] = "editor"
NoLateAnswer == ~\E c \in Call : told[c] = "unknown" /\ reply[c] = "ok" /\ up
NoPrivate    == ~\E c \in made : at = c /\ truth[c]
====
