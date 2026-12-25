---- MODULE Fork ----
(* `/fork` and `/clone` of pi-roam-tui on Pi Roam 1.11.0, with the plugin `roam/tree`.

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

   Always true:
   - Whole:     a new session starts with all picked entries, or has none.
   - AsPicked:  the copy ends at the entry that the person picked.
   - AttachOk:  the terminal goes only to a whole copy.
   - OneEach:   1 command makes 1 session at most.
   - TellTruth: "refused" is told only if no session was made.
   - NoLoss:    what another client wrote is not deleted.

   True in the end:
   - Ends: each command ends, also after a crash or a loss.
   - Copy: with no fault and no other client, the terminal is on a copy. *)
EXTENDS Integers, Sequences, FiniteSets

CONSTANTS MaxCall, MaxFault, MaxOther, MaxRun,
          SendAt,     \* TRUE: the terminal sends the id of the last entry
          OneCommit,  \* TRUE: the fill is 1 commit
          CheckEmpty, \* TRUE: the fill refuses a session with an entry
          FillFirst,  \* TRUE: the server answers after the fill
          Retry,      \* TRUE: the terminal sends an unknown call again
          Delete,     \* TRUE: the server deletes the session after a bad fill
          TellAll,    \* TRUE: an error after the make is told as "unknown"
          Guess       \* TRUE: after "unknown", the terminal opens a new session

Call  == 1..MaxCall
Other == 0           \* an entry of another client in a new session

(* --algorithm Fork {
variables
  src = 2,                             \* the source has the entries 1..src
  pick = [c \in Call |-> 0],           \* the entry that the person picked
  asked = {}, reply = [c \in Call |-> "none"],
  part = [c \in Call |-> 0],           \* what the server read: 1..part
  made = {}, gone = {},
  new = [c \in Call |-> <<>>],         \* the entries of the new session
  fill = [c \in Call |-> "no"],
  \* terminal
  state = "ready", cur = 0, at = 0,    \* at = 0: on the source
  up = TRUE, told = [c \in Call |-> "none"], commands = 0,
  \* budgets
  faults = 0, others = 0, runs = 0;

define {
  Copied(c) == SelectSeq(new[c], LAMBDA e : e # Other)
  All(n) == [i \in 1..n |-> i]
  IsWhole(c) == Len(new[c]) >= part[c] /\ SubSeq(new[c], 1, part[c]) = All(part[c])
                /\ Copied(c) = All(part[c])
}

macro Fault() { await faults < MaxFault; faults := faults + 1; }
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
      with (n \in 1..src) { Ask(n); commands := commands + 1; }
    } else if (state = "wait") {
      either { await reply[cur] = "refused"; told[cur] := "refused"; state := "ready"; }
      or { await reply[cur] = "ok"; state := "go"; }
      or {
        either { await reply[cur] = "unknown"; }
        or { Fault(); up := FALSE; }        \* the network
        or { await reply[cur] = "cut"; up := FALSE; };
        told[cur] := "unknown";
        if (Retry /\ Cardinality(asked) < MaxCall) { Ask(pick[cur]); }
        else if (Guess /\ cur \in made) { at := cur; state := "on"; }
        else { state := "ready"; };
      }
    } else {                                \* the attach to the new session
      either { at := cur; state := "on"; }
      or { Fault(); told[cur] := "unknown"; state := "ready"; }
    }
  }
}

\* 1 call on the server. "cut": the server crashed.
fair process (Server \in {<<"server", c>> : c \in Call}) {
Read:
  await self[2] \in asked;
  either { part[self[2]] := IF SendAt THEN pick[self[2]] ELSE src; }
  or { Fault(); reply[self[2]] := "refused"; goto End; } \* no reader, no entry
  or { Fault(); reply[self[2]] := "cut"; goto End; };
Make:
  either { made := made \cup {self[2]}; }
  or { Fault(); reply[self[2]] := "refused"; goto End; } \* no editor there
  or { Fault(); reply[self[2]] := "cut"; goto End; }
  or { Fault(); made := made \cup {self[2]}; reply[self[2]] := "cut"; goto End; };
Send:
  either { fill[self[2]] := "sent"; if (~FillFirst) { reply[self[2]] := "ok"; }; }
  or { Fault(); fill[self[2]] := "sent"; reply[self[2]] := "cut"; goto End; };
Answer:
  either { await fill[self[2]] = "done"; reply[self[2]] := "ok"; goto End; }
  or { await fill[self[2]] = "error"; reply[self[2]] := IF TellAll THEN "unknown" ELSE "refused"; }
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

\* A run in the source, and another client in a new session.
process (World = <<"world", 0>>) {
W: while (TRUE) {
    either { await runs < MaxRun; runs := runs + 1; src := src + 1; }
    or { with (c \in made \ gone) { await others < MaxOther; others := others + 1; new[c] := Append(new[c], Other); } }
  }
}
} *)
\* BEGIN TRANSLATION
VARIABLES pc, src, pick, asked, reply, part, made, gone, new, fill, state, 
          cur, at, up, told, commands, faults, others, runs

(* define statement *)
Copied(c) == SelectSeq(new[c], LAMBDA e : e # Other)
All(n) == [i \in 1..n |-> i]
IsWhole(c) == Len(new[c]) >= part[c] /\ SubSeq(new[c], 1, part[c]) = All(part[c])
              /\ Copied(c) = All(part[c])


vars == << pc, src, pick, asked, reply, part, made, gone, new, fill, state, 
           cur, at, up, told, commands, faults, others, runs >>

ProcSet == {<<"terminal", 0>>} \cup ({<<"server", c>> : c \in Call}) \cup ({<<"worker", c>> : c \in Call}) \cup {<<"world", 0>>}

Init == (* Global variables *)
        /\ src = 2
        /\ pick = [c \in Call |-> 0]
        /\ asked = {}
        /\ reply = [c \in Call |-> "none"]
        /\ part = [c \in Call |-> 0]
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
        /\ faults = 0
        /\ others = 0
        /\ runs = 0
        /\ pc = [self \in ProcSet |-> CASE self = <<"terminal", 0>> -> "T"
                                        [] self \in {<<"server", c>> : c \in Call} -> "Read"
                                        [] self \in {<<"worker", c>> : c \in Call} -> "Commit"
                                        [] self = <<"world", 0>> -> "W"]

T == /\ pc[<<"terminal", 0>>] = "T"
     /\ IF at = 0 /\ (state # "ready" \/ Cardinality(asked) < MaxCall \/ ~up)
           THEN /\ IF ~up
                      THEN /\ up' = TRUE
                           /\ UNCHANGED << pick, asked, state, cur, at, told, 
                                           commands, faults >>
                      ELSE /\ IF state = "ready"
                                 THEN /\ \E n \in 1..src:
                                           /\ LET c == Cardinality(asked) + 1 IN
                                                LET e == n IN
                                                  /\ pick' = [pick EXCEPT ![c] = e]
                                                  /\ asked' = (asked \cup {c})
                                                  /\ cur' = c
                                                  /\ state' = "wait"
                                           /\ commands' = commands + 1
                                      /\ UNCHANGED << at, up, told, faults >>
                                 ELSE /\ IF state = "wait"
                                            THEN /\ \/ /\ reply[cur] = "refused"
                                                       /\ told' = [told EXCEPT ![cur] = "refused"]
                                                       /\ state' = "ready"
                                                       /\ UNCHANGED <<pick, asked, cur, at, up, faults>>
                                                    \/ /\ reply[cur] = "ok"
                                                       /\ state' = "go"
                                                       /\ UNCHANGED <<pick, asked, cur, at, up, told, faults>>
                                                    \/ /\ \/ /\ reply[cur] = "unknown"
                                                             /\ UNCHANGED <<up, faults>>
                                                          \/ /\ faults < MaxFault
                                                             /\ faults' = faults + 1
                                                             /\ up' = FALSE
                                                          \/ /\ reply[cur] = "cut"
                                                             /\ up' = FALSE
                                                             /\ UNCHANGED faults
                                                       /\ told' = [told EXCEPT ![cur] = "unknown"]
                                                       /\ IF Retry /\ Cardinality(asked) < MaxCall
                                                             THEN /\ LET c == Cardinality(asked) + 1 IN
                                                                       LET e == pick[cur] IN
                                                                         /\ pick' = [pick EXCEPT ![c] = e]
                                                                         /\ asked' = (asked \cup {c})
                                                                         /\ cur' = c
                                                                         /\ state' = "wait"
                                                                  /\ at' = at
                                                             ELSE /\ IF Guess /\ cur \in made
                                                                        THEN /\ at' = cur
                                                                             /\ state' = "on"
                                                                        ELSE /\ state' = "ready"
                                                                             /\ at' = at
                                                                  /\ UNCHANGED << pick, 
                                                                                  asked, 
                                                                                  cur >>
                                            ELSE /\ \/ /\ at' = cur
                                                       /\ state' = "on"
                                                       /\ UNCHANGED <<told, faults>>
                                                    \/ /\ faults < MaxFault
                                                       /\ faults' = faults + 1
                                                       /\ told' = [told EXCEPT ![cur] = "unknown"]
                                                       /\ state' = "ready"
                                                       /\ at' = at
                                                 /\ UNCHANGED << pick, asked, 
                                                                 cur, up >>
                                      /\ UNCHANGED commands
                /\ pc' = [pc EXCEPT ![<<"terminal", 0>>] = "T"]
           ELSE /\ pc' = [pc EXCEPT ![<<"terminal", 0>>] = "Done"]
                /\ UNCHANGED << pick, asked, state, cur, at, up, told, 
                                commands, faults >>
     /\ UNCHANGED << src, reply, part, made, gone, new, fill, others, runs >>

Terminal == T

Read(self) == /\ pc[self] = "Read"
              /\ self[2] \in asked
              /\ \/ /\ part' = [part EXCEPT ![self[2]] = IF SendAt THEN pick[self[2]] ELSE src]
                    /\ pc' = [pc EXCEPT ![self] = "Make"]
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
              /\ UNCHANGED << src, pick, asked, made, gone, new, fill, state, 
                              cur, at, up, told, commands, others, runs >>

Make(self) == /\ pc[self] = "Make"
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
              /\ UNCHANGED << src, pick, asked, part, gone, new, fill, state, 
                              cur, at, up, told, commands, others, runs >>

Send(self) == /\ pc[self] = "Send"
              /\ \/ /\ fill' = [fill EXCEPT ![self[2]] = "sent"]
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
              /\ UNCHANGED << src, pick, asked, part, made, gone, new, state, 
                              cur, at, up, told, commands, others, runs >>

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
                      /\ reply' = [reply EXCEPT ![self[2]] = "cut"]
                      /\ pc' = [pc EXCEPT ![self] = "End"]
                /\ UNCHANGED << src, pick, asked, part, made, gone, new, fill, 
                                state, cur, at, up, told, commands, others, 
                                runs >>

Clean(self) == /\ pc[self] = "Clean"
               /\ IF Delete
                     THEN /\ gone' = (gone \cup {self[2]})
                     ELSE /\ TRUE
                          /\ gone' = gone
               /\ pc' = [pc EXCEPT ![self] = "End"]
               /\ UNCHANGED << src, pick, asked, reply, part, made, new, fill, 
                               state, cur, at, up, told, commands, faults, 
                               others, runs >>

End(self) == /\ pc[self] = "End"
             /\ TRUE
             /\ pc' = [pc EXCEPT ![self] = "Done"]
             /\ UNCHANGED << src, pick, asked, reply, part, made, gone, new, 
                             fill, state, cur, at, up, told, commands, faults, 
                             others, runs >>

Server(self) == Read(self) \/ Make(self) \/ Send(self) \/ Answer(self)
                   \/ Clean(self) \/ End(self)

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
                /\ UNCHANGED << src, pick, asked, reply, part, made, gone, 
                                state, cur, at, up, told, commands, others, 
                                runs >>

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
              /\ UNCHANGED << src, pick, asked, reply, part, made, gone, state, 
                              cur, at, up, told, commands, others, runs >>

Reply(self) == /\ pc[self] = "Reply"
               /\ \/ /\ fill' = [fill EXCEPT ![self[2]] = "done"]
                     /\ UNCHANGED faults
                  \/ /\ faults < MaxFault
                     /\ faults' = faults + 1
                     /\ fill' = [fill EXCEPT ![self[2]] = "error"]
               /\ pc' = [pc EXCEPT ![self] = "Stop"]
               /\ UNCHANGED << src, pick, asked, reply, part, made, gone, new, 
                               state, cur, at, up, told, commands, others, 
                               runs >>

Stop(self) == /\ pc[self] = "Stop"
              /\ TRUE
              /\ pc' = [pc EXCEPT ![self] = "Done"]
              /\ UNCHANGED << src, pick, asked, reply, part, made, gone, new, 
                              fill, state, cur, at, up, told, commands, faults, 
                              others, runs >>

Worker(self) == Commit(self) \/ More(self) \/ Reply(self) \/ Stop(self)

W == /\ pc[<<"world", 0>>] = "W"
     /\ \/ /\ runs < MaxRun
           /\ runs' = runs + 1
           /\ src' = src + 1
           /\ UNCHANGED <<new, others>>
        \/ /\ \E c \in made \ gone:
                /\ others < MaxOther
                /\ others' = others + 1
                /\ new' = [new EXCEPT ![c] = Append(new[c], Other)]
           /\ UNCHANGED <<src, runs>>
     /\ pc' = [pc EXCEPT ![<<"world", 0>>] = "W"]
     /\ UNCHANGED << pick, asked, reply, part, made, gone, fill, state, cur, 
                     at, up, told, commands, faults >>

World == W

Next == Terminal \/ World
           \/ (\E self \in {<<"server", c>> : c \in Call}: Server(self))
           \/ (\E self \in {<<"worker", c>> : c \in Call}: Worker(self))

Spec == /\ Init /\ [][Next]_vars
        /\ WF_vars(Terminal)
        /\ \A self \in {<<"server", c>> : c \in Call} : WF_vars(Server(self))
        /\ \A self \in {<<"worker", c>> : c \in Call} : WF_vars(Worker(self))

\* END TRANSLATION

TypeOK ==
  /\ src \in 2..(2 + MaxRun) /\ at \in 0..MaxCall /\ made \subseteq asked /\ gone \subseteq made
  /\ state \in {"ready", "wait", "go", "on"} /\ faults \in 0..MaxFault
  /\ \A c \in Call : fill[c] \in {"no", "sent", "done", "error"}
  /\ \A c \in Call : reply[c] \in {"none", "ok", "refused", "unknown", "cut"}

Whole     == \A c \in made : Copied(c) = <<>> \/ IsWhole(c)
AsPicked  == \A c \in made : part[c] = pick[c]
AttachOk  == at # 0 => Copied(at) # <<>> /\ IsWhole(at)
OneEach   == Cardinality(made) <= commands
TellTruth == \A c \in Call : told[c] = "refused" => c \notin made
NoLoss    == \A c \in gone : new[c] = Copied(c)

Ends == \A c \in Call : (state = "wait" /\ cur = c) ~> (state # "wait" \/ cur # c)
Copy == <>(at # 0)

\* "Reach" rules must fail: the design does its work, also in the bad cases.
NoCopy       == at = 0
NoLateCopy   == ~\E c \in Call : told[c] = "unknown" /\ Copied(c) # <<>>
NoEmpty      == ~\E c \in Call : told[c] = "unknown" /\ c \in made /\ Copied(c) = <<>> /\ fill[c] = "error"
====
