---- MODULE Summary ----
(* The branch summary of pi-roam-tui (R18) on 1 session of Pi Roam 1.11.0.

     terminals --move--> worker: `at`, the leaf of the branch
     terminal  --"Yes", id--> worker --> model call (slow, fails)
                                    '--> 1 commit: check, append
     other client --send--> branch --> run, more entries

   1 action = 1 await or 1 commit. Facts (C):
   - A send to an idle branch adds the message and starts the run in 1 commit.
     In a run, the message waits in the queue of that branch.
   - `move` checks a run on `main` only. The target can have a run.
   - A compaction by hand is no run. It adds 1 entry, as a send does. Its cut is
     before the leaf, so it does not take away a summary: `Other` covers it.
   - A copy to another session only reads: no action here.
   - Roam runs 1 commit of a session at a time (`Free`). The store and the
     moves of this plugin change only in a commit. But `main` is a row of the
     server: another client can change it without a commit here, and the worker
     has a copy (`seen`) that comes later.
   - A lost connection loses an answer. The request can still wait in the server.
   - A worker stop clears the memory: the ids and the calls. Entries stay.
     Roam stops an idle worker 5 minutes after its last client left.
   - After a lost connection, an open question comes again.

   Rules, always true:
   - Home: a summary is only on the branch of its move.
   - Once: a question has 1 summary at most.
   - AtLeaf: a summary comes directly after the leaf of its move.
   - NotInRun: no summary is added in a run (the model has not seen it, and a
     tool call and its result must stay together).
   - Newest: no summary is added after a newer move.
   - Seen: no summary is added when the worker knows of another main.
   - Known: without a crash, Roam knows the question of each "Yes".
   - OneEnd: a notice and a summary never come together; "ok" has a summary.
   True in the end:
   - Ends: each "Yes" gets a summary or a notice, also after a worker stop.
   - Sends: each queue gets empty and each run ends, also if a call hangs. *)
EXTENDS Integers, Sequences, FiniteSets

CONSTANTS MaxMove, MaxSend, MaxLoss, MaxStop, MaxLen,
          MaxDirect,  \* changes of `main` by a client without the plugin
          Block,      \* TRUE: check and append have no wait between them
          Target,     \* "move": append to the branch of the move. "main": to main
          CheckLeaf,  \* TRUE: the append commit compares the leaf
          CheckRun,   \* TRUE: the append commit refuses in a run
          CheckMove,  \* TRUE: the append commit refuses after a newer move
          Ask,        \* TRUE: after a lost answer, the terminal asks with the id
          Close,      \* TRUE: an unknown id that is asked for is closed
          Hang,       \* TRUE: a call can hang without an end
          Idle,       \* TRUE: a worker stops only if no terminal is there with a question or a call
          Forgot      \* a question that comes again, but a stop cleared it. "ask": as if it was there,
                      \* "renew": "Yes" puts it in the memory again, "notice": it does not come

Branch == 1..2
Q == 1..MaxMove
MSG == 0  \* a message, an answer or a compaction. A summary is its question: 1..

(* --algorithm Summary {
variables
  main = 1, log = [b \in Branch |-> <<MSG>>], run = [b \in Branch |-> FALSE],
  queue = [b \in Branch |-> 0], moves = 0,
  to = [q \in Q |-> 1], at = [q \in Q |-> 0],       \* what `move` answered
  term = [q \in Q |-> "none"],   \* none, asks, waits, lost, ok, notice
  want = [q \in Q |-> FALSE],    \* the request is on its way to the worker
  job = [q \in Q |-> "none"],    \* memory of the worker: call, hung, has, done, failed
  sends = 0, losses = 0, stops = 0, inRun = FALSE, late = FALSE,
  seen = 1, directs = 0, blind = FALSE,
  mem = 0, unknown = FALSE;      \* the question in the memory; 0: none since the start of the worker
define {
  On(q, b) == {i \in 1..Len(log[b]) : log[b][i] = q}
  Has(q) == \E b \in Branch : On(q, b) # {}
  Free == \A q \in Q : job[q] # "checked"
}
macro Append1(q, b) {
  inRun := inRun \/ run[b]; late := late \/ moves # q; blind := blind \/ seen # to[q];
  log[b] := Append(log[b], q); job[q] := "done";
}
fair process (Person = 0) {
  P: while (moves < MaxMove) {
       with (b \in Branch \ {main}) {
         await Free; main := b; moves := moves + 1; mem := moves;
         if (MaxDirect = 0) seen := b;   \* no delay: less to check
         to[moves] := b; at[moves] := Len(log[b]);
         either term[moves] := "asks" or skip }}}   \* "Yes" or "No"

fair process (Term \in Q) {
  T: while (TRUE) {
       either { await term[self] = "asks"; want[self] := TRUE; term[self] := "waits" }
       or { await term[self] = "asks" /\ losses < MaxLoss;
            losses := losses + 1; term[self] := "away" }
       or { await term[self] = "away";   \* the new attach
            term[self] := IF Forgot = "notice" /\ mem # self THEN "notice" ELSE "asks" }
       or { await term[self] = "waits" /\ job[self] \in {"done", "failed"};
            term[self] := IF job[self] = "done" THEN "ok" ELSE "notice" }
       or { await term[self] = "waits" /\ losses < MaxLoss;
            losses := losses + 1; term[self] := IF Ask THEN "lost" ELSE "notice" }
       or { await term[self] = "waits" /\ job[self] = "none" /\ ~want[self];  \* a stop
            term[self] := IF Ask THEN "lost" ELSE "notice" }
       or { await term[self] = "lost";   \* 1 request: "what is the end of id?"
            if (job[self] = "none") {
              term[self] := IF Has(self) THEN "ok" ELSE "notice";
              if (Close) job[self] := "failed" }
            else term[self] := "waits" }}}

fair process (Work \in {q + 10 : q \in Q}) {
  W: while (TRUE) with (q = self - 10) {
       either { await want[q]; want[q] := FALSE;
                if (job[q] = "none") {
                  if (mem = q \/ (Forgot = "renew" /\ mem = 0)) { mem := q; job[q] := "call" }
                  else { job[q] := "failed"; unknown := unknown \/ mem = 0 }}}
       or { await job[q] = "call";
            with (r \in {"has", "failed"} \cup (IF Hang THEN {"hung"} ELSE {})) job[q] := r }
       or { await job[q] = "has";   \* 1 commit
            with (b = IF Target = "main" THEN main ELSE to[q]) {
              if ((CheckLeaf => Len(log[b]) = at[q]) /\ (CheckRun => ~run[b]) /\ (CheckMove => mem = q /\ seen = to[q])) {
                if (Block) { Append1(q, b) } else job[q] := "checked" }
              else job[q] := "failed" }}
       or { await job[q] = "checked"; with (b = to[q]) { Append1(q, b) }}}}

fair process (Other = 30) {
  O: while (sends < MaxSend) {
       with (b \in Branch) {
         await Free; sends := sends + 1;
         if (run[b]) queue[b] := queue[b] + 1
         else { log[b] := Append(log[b], MSG); either run[b] := TRUE or skip }}}}

fair process (Run \in {b + 20 : b \in Branch}) {
  R: while (TRUE) with (b = self - 20) {
       await run[b] /\ Free;
       log[b] := Append(log[b], MSG);
       if (queue[b] > 0) queue[b] := queue[b] - 1
       else either { await Len(log[b]) < MaxLen } or run[b] := FALSE }}

process (Direct = 32) {
  D: while (directs < MaxDirect)
       with (b \in Branch \ {main}) { directs := directs + 1; main := b }}

fair process (Copy = 33) {
  C: while (TRUE) { await seen # main; seen := main }}

process (Stop = 31) {
  S: while (stops < MaxStop) {
       await Idle => \A q \in Q : term[q] \notin {"asks", "waits"};
       stops := stops + 1; mem := 0; job := [q \in Q |-> "none"]; want := [q \in Q |-> FALSE] }}
} *)
\* BEGIN TRANSLATION
VARIABLES pc, main, log, run, queue, moves, to, at, term, want, job, sends, 
          losses, stops, inRun, late, seen, directs, blind, mem, unknown

(* define statement *)
On(q, b) == {i \in 1..Len(log[b]) : log[b][i] = q}
Has(q) == \E b \in Branch : On(q, b) # {}
Free == \A q \in Q : job[q] # "checked"


vars == << pc, main, log, run, queue, moves, to, at, term, want, job, sends, 
           losses, stops, inRun, late, seen, directs, blind, mem, unknown >>

ProcSet == {0} \cup (Q) \cup ({q + 10 : q \in Q}) \cup {30} \cup ({b + 20 : b \in Branch}) \cup {32} \cup {33} \cup {31}

Init == (* Global variables *)
        /\ main = 1
        /\ log = [b \in Branch |-> <<MSG>>]
        /\ run = [b \in Branch |-> FALSE]
        /\ queue = [b \in Branch |-> 0]
        /\ moves = 0
        /\ to = [q \in Q |-> 1]
        /\ at = [q \in Q |-> 0]
        /\ term = [q \in Q |-> "none"]
        /\ want = [q \in Q |-> FALSE]
        /\ job = [q \in Q |-> "none"]
        /\ sends = 0
        /\ losses = 0
        /\ stops = 0
        /\ inRun = FALSE
        /\ late = FALSE
        /\ seen = 1
        /\ directs = 0
        /\ blind = FALSE
        /\ mem = 0
        /\ unknown = FALSE
        /\ pc = [self \in ProcSet |-> CASE self = 0 -> "P"
                                        [] self \in Q -> "T"
                                        [] self \in {q + 10 : q \in Q} -> "W"
                                        [] self = 30 -> "O"
                                        [] self \in {b + 20 : b \in Branch} -> "R"
                                        [] self = 32 -> "D"
                                        [] self = 33 -> "C"
                                        [] self = 31 -> "S"]

P == /\ pc[0] = "P"
     /\ IF moves < MaxMove
           THEN /\ \E b \in Branch \ {main}:
                     /\ Free
                     /\ main' = b
                     /\ moves' = moves + 1
                     /\ mem' = moves'
                     /\ IF MaxDirect = 0
                           THEN /\ seen' = b
                           ELSE /\ TRUE
                                /\ seen' = seen
                     /\ to' = [to EXCEPT ![moves'] = b]
                     /\ at' = [at EXCEPT ![moves'] = Len(log[b])]
                     /\ \/ /\ term' = [term EXCEPT ![moves'] = "asks"]
                        \/ /\ TRUE
                           /\ term' = term
                /\ pc' = [pc EXCEPT ![0] = "P"]
           ELSE /\ pc' = [pc EXCEPT ![0] = "Done"]
                /\ UNCHANGED << main, moves, to, at, term, seen, mem >>
     /\ UNCHANGED << log, run, queue, want, job, sends, losses, stops, inRun, 
                     late, directs, blind, unknown >>

Person == P

T(self) == /\ pc[self] = "T"
           /\ \/ /\ term[self] = "asks"
                 /\ want' = [want EXCEPT ![self] = TRUE]
                 /\ term' = [term EXCEPT ![self] = "waits"]
                 /\ UNCHANGED <<job, losses>>
              \/ /\ term[self] = "asks" /\ losses < MaxLoss
                 /\ losses' = losses + 1
                 /\ term' = [term EXCEPT ![self] = "away"]
                 /\ UNCHANGED <<want, job>>
              \/ /\ term[self] = "away"
                 /\ term' = [term EXCEPT ![self] = IF Forgot = "notice" /\ mem # self THEN "notice" ELSE "asks"]
                 /\ UNCHANGED <<want, job, losses>>
              \/ /\ term[self] = "waits" /\ job[self] \in {"done", "failed"}
                 /\ term' = [term EXCEPT ![self] = IF job[self] = "done" THEN "ok" ELSE "notice"]
                 /\ UNCHANGED <<want, job, losses>>
              \/ /\ term[self] = "waits" /\ losses < MaxLoss
                 /\ losses' = losses + 1
                 /\ term' = [term EXCEPT ![self] = IF Ask THEN "lost" ELSE "notice"]
                 /\ UNCHANGED <<want, job>>
              \/ /\ term[self] = "waits" /\ job[self] = "none" /\ ~want[self]
                 /\ term' = [term EXCEPT ![self] = IF Ask THEN "lost" ELSE "notice"]
                 /\ UNCHANGED <<want, job, losses>>
              \/ /\ term[self] = "lost"
                 /\ IF job[self] = "none"
                       THEN /\ term' = [term EXCEPT ![self] = IF Has(self) THEN "ok" ELSE "notice"]
                            /\ IF Close
                                  THEN /\ job' = [job EXCEPT ![self] = "failed"]
                                  ELSE /\ TRUE
                                       /\ job' = job
                       ELSE /\ term' = [term EXCEPT ![self] = "waits"]
                            /\ job' = job
                 /\ UNCHANGED <<want, losses>>
           /\ pc' = [pc EXCEPT ![self] = "T"]
           /\ UNCHANGED << main, log, run, queue, moves, to, at, sends, stops, 
                           inRun, late, seen, directs, blind, mem, unknown >>

Term(self) == T(self)

W(self) == /\ pc[self] = "W"
           /\ LET q == self - 10 IN
                \/ /\ want[q]
                   /\ want' = [want EXCEPT ![q] = FALSE]
                   /\ IF job[q] = "none"
                         THEN /\ IF mem = q \/ (Forgot = "renew" /\ mem = 0)
                                    THEN /\ mem' = q
                                         /\ job' = [job EXCEPT ![q] = "call"]
                                         /\ UNCHANGED unknown
                                    ELSE /\ job' = [job EXCEPT ![q] = "failed"]
                                         /\ unknown' = (unknown \/ mem = 0)
                                         /\ mem' = mem
                         ELSE /\ TRUE
                              /\ UNCHANGED << job, mem, unknown >>
                   /\ UNCHANGED <<log, inRun, late, blind>>
                \/ /\ job[q] = "call"
                   /\ \E r \in {"has", "failed"} \cup (IF Hang THEN {"hung"} ELSE {}):
                        job' = [job EXCEPT ![q] = r]
                   /\ UNCHANGED <<log, want, inRun, late, blind, mem, unknown>>
                \/ /\ job[q] = "has"
                   /\ LET b == IF Target = "main" THEN main ELSE to[q] IN
                        IF (CheckLeaf => Len(log[b]) = at[q]) /\ (CheckRun => ~run[b]) /\ (CheckMove => mem = q /\ seen = to[q])
                           THEN /\ IF Block
                                      THEN /\ inRun' = (inRun \/ run[b])
                                           /\ late' = (late \/ moves # q)
                                           /\ blind' = (blind \/ seen # to[q])
                                           /\ log' = [log EXCEPT ![b] = Append(log[b], q)]
                                           /\ job' = [job EXCEPT ![q] = "done"]
                                      ELSE /\ job' = [job EXCEPT ![q] = "checked"]
                                           /\ UNCHANGED << log, inRun, late, 
                                                           blind >>
                           ELSE /\ job' = [job EXCEPT ![q] = "failed"]
                                /\ UNCHANGED << log, inRun, late, blind >>
                   /\ UNCHANGED <<want, mem, unknown>>
                \/ /\ job[q] = "checked"
                   /\ LET b == to[q] IN
                        /\ inRun' = (inRun \/ run[b])
                        /\ late' = (late \/ moves # q)
                        /\ blind' = (blind \/ seen # to[q])
                        /\ log' = [log EXCEPT ![b] = Append(log[b], q)]
                        /\ job' = [job EXCEPT ![q] = "done"]
                   /\ UNCHANGED <<want, mem, unknown>>
           /\ pc' = [pc EXCEPT ![self] = "W"]
           /\ UNCHANGED << main, run, queue, moves, to, at, term, sends, 
                           losses, stops, seen, directs >>

Work(self) == W(self)

O == /\ pc[30] = "O"
     /\ IF sends < MaxSend
           THEN /\ \E b \in Branch:
                     /\ Free
                     /\ sends' = sends + 1
                     /\ IF run[b]
                           THEN /\ queue' = [queue EXCEPT ![b] = queue[b] + 1]
                                /\ UNCHANGED << log, run >>
                           ELSE /\ log' = [log EXCEPT ![b] = Append(log[b], MSG)]
                                /\ \/ /\ run' = [run EXCEPT ![b] = TRUE]
                                   \/ /\ TRUE
                                      /\ run' = run
                                /\ queue' = queue
                /\ pc' = [pc EXCEPT ![30] = "O"]
           ELSE /\ pc' = [pc EXCEPT ![30] = "Done"]
                /\ UNCHANGED << log, run, queue, sends >>
     /\ UNCHANGED << main, moves, to, at, term, want, job, losses, stops, 
                     inRun, late, seen, directs, blind, mem, unknown >>

Other == O

R(self) == /\ pc[self] = "R"
           /\ LET b == self - 20 IN
                /\ run[b] /\ Free
                /\ log' = [log EXCEPT ![b] = Append(log[b], MSG)]
                /\ IF queue[b] > 0
                      THEN /\ queue' = [queue EXCEPT ![b] = queue[b] - 1]
                           /\ run' = run
                      ELSE /\ \/ /\ Len(log'[b]) < MaxLen
                                 /\ run' = run
                              \/ /\ run' = [run EXCEPT ![b] = FALSE]
                           /\ queue' = queue
           /\ pc' = [pc EXCEPT ![self] = "R"]
           /\ UNCHANGED << main, moves, to, at, term, want, job, sends, losses, 
                           stops, inRun, late, seen, directs, blind, mem, 
                           unknown >>

Run(self) == R(self)

D == /\ pc[32] = "D"
     /\ IF directs < MaxDirect
           THEN /\ \E b \in Branch \ {main}:
                     /\ directs' = directs + 1
                     /\ main' = b
                /\ pc' = [pc EXCEPT ![32] = "D"]
           ELSE /\ pc' = [pc EXCEPT ![32] = "Done"]
                /\ UNCHANGED << main, directs >>
     /\ UNCHANGED << log, run, queue, moves, to, at, term, want, job, sends, 
                     losses, stops, inRun, late, seen, blind, mem, unknown >>

Direct == D

C == /\ pc[33] = "C"
     /\ seen # main
     /\ seen' = main
     /\ pc' = [pc EXCEPT ![33] = "C"]
     /\ UNCHANGED << main, log, run, queue, moves, to, at, term, want, job, 
                     sends, losses, stops, inRun, late, directs, blind, mem, 
                     unknown >>

Copy == C

S == /\ pc[31] = "S"
     /\ IF stops < MaxStop
           THEN /\ Idle => \A q \in Q : term[q] \notin {"asks", "waits"}
                /\ stops' = stops + 1
                /\ mem' = 0
                /\ job' = [q \in Q |-> "none"]
                /\ want' = [q \in Q |-> FALSE]
                /\ pc' = [pc EXCEPT ![31] = "S"]
           ELSE /\ pc' = [pc EXCEPT ![31] = "Done"]
                /\ UNCHANGED << want, job, stops, mem >>
     /\ UNCHANGED << main, log, run, queue, moves, to, at, term, sends, losses, 
                     inRun, late, seen, directs, blind, unknown >>

Stop == S

Next == Person \/ Other \/ Direct \/ Copy \/ Stop
           \/ (\E self \in Q: Term(self))
           \/ (\E self \in {q + 10 : q \in Q}: Work(self))
           \/ (\E self \in {b + 20 : b \in Branch}: Run(self))

Spec == /\ Init /\ [][Next]_vars
        /\ WF_vars(Person)
        /\ \A self \in Q : WF_vars(Term(self))
        /\ \A self \in {q + 10 : q \in Q} : WF_vars(Work(self))
        /\ WF_vars(Other)
        /\ \A self \in {b + 20 : b \in Branch} : WF_vars(Run(self))
        /\ WF_vars(Copy)

\* END TRANSLATION

TypeOK == /\ main \in Branch /\ moves \in 0..MaxMove /\ mem \in 0..MaxMove
          /\ \A q \in Q : /\ term[q] \in {"none", "asks", "away", "waits", "lost", "ok", "notice"}
                          /\ job[q] \in {"none", "call", "hung", "has", "checked", "done", "failed"}
Home     == \A q \in Q, b \in Branch : On(q, b) # {} => b = to[q]
Once     == \A q \in Q : Cardinality(UNION {{<<b, i>> : i \in On(q, b)} : b \in Branch}) <= 1
AtLeaf   == \A q \in Q : \A i \in On(q, to[q]) : i = at[q] + 1
NotInRun == ~inRun
Newest   == ~late
Seen     == ~blind
Known    == ~unknown
OneEnd   == \A q \in Q : (term[q] = "ok" => Has(q)) /\ (term[q] = "notice" => ~Has(q))

Ends  == \A q \in Q : term[q] = "asks" ~> term[q] \in {"ok", "notice"}
Sends == \A b \in Branch : (run[b] \/ queue[b] > 0) ~> (~run[b] /\ queue[b] = 0)

\* With 1 move, the only loss was that of its question.
NoAgain == ~(losses = 1 /\ term[1] = "asks")
NoSummary == \A q \in Q : ~Has(q)
\* A message comes while a call is open, its run ends, and the call is still open.
NoSendInCall == ~\E q \in Q : job[q] = "call" /\ Len(log[to[q]]) > at[q] + 1 /\ ~run[to[q]]
====
