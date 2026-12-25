---- MODULE Lsp ----
(* The findings of a language server after an edit (port `lsp` of roam/ext).

     edit 1 --+                      +--> disk <-- bash (tells nobody)
              +--> port --messages--> server
     edit 2 --+      ^---answers-----+

   Measured facts (tsc and basedpyright), 1 action = 1 await or 1 I/O call:
   - 2 calls of 1 message run at the same time.
   - The server trusts its client: it sees a new text of a closed file only
     after a notice for this file. An open file has the text of its client.
   - After a close, the server takes the text from the disk.
   - A question whose file is closed before the answer can come back empty.
   - A killed worker leaves no server: Roam's daemon ends it.
   - A server reads the disk at some time of its start. The worst case is the
     earliest one.
   - Each server ends when its input closes. The port kills it after a limit.

   Always:
   - Truth: a result that makes a claim (findings or "no finding")
     (a) is the answer to the question of its own edit,
     (b) is about a text that the disk had at or after the write of its edit,
     (c) speaks of the edited file. A claim on the project is true only if the
         server has the disk's text of the other file.
   - Settled: with no open call, no file is open at the server, and it has the
     disk's text of each file whose last change came from a tool.
   - OneOpen: a file is never open 2 times.
   - OneProcess: 1 server at a time.
   At some time (the server is not fair, the timer is):
   - Returns: each edit gets a result, or the worker stops.
   - NoOrphan: after a stop, no server and no edit that waits.
   - Frees: a server that no edit waits for loses its place to another root,
     also when its start never ends.
   - Again (only with a server that answers): an edit that starts after the
     port knows of the last death makes a claim.

   Not here, tested only: the count of failed starts, the limit of 4 servers,
   the text of a result, the new port of a reload (its first server can start
   before the last one of the old port has ended). *)
EXTENDS Integers, Sequences, FiniteSets

CONSTANTS MaxBash, MaxDeath, MaxStop, MaxAlone,
          Answers, \* TRUE: the server is fast and no timer ends
          Scope,   \* "file", or "project": the claim is on all files
          Take,    \* "own" answer, the "next" one, or "empty" at the limit
          Close,   \* FALSE: the file stays open after the question
          Turn,    \* FALSE: 2 edits can have a file open at the same time
          Notice,  \* FALSE: the server is not told of an edited file
          Queue,   \* FALSE: an edit during a start tells nobody
          Wait,    \* FALSE: a start does not wait for the end of the last server
          Evict,   \* TRUE: another root can take the place of the server
          Hold,    \* TRUE: an edit that returned holds a server until it is ready
          Atomic,  \* FALSE: an await between "no process" and the start
          Sweep    \* FALSE: a reload forgets a server that is starting

File == {"F", "O"}
Edit == {1, 2}
None == [kind |-> "none"]
Not  == [kind |-> "notChecked"]

(* --algorithm Lsp {
  variables
    target \in {[e \in Edit |-> "F"], [e \in Edit |-> IF e = 1 THEN "F" ELSE "O"]},
    disk = [f \in File |-> 0], last = [f \in File |-> "tool"],
    \* the port
    up = TRUE, proc = "none", gen = 0, busy = 0,
    res = [e \in Edit |-> None], wrote = [e \in Edit |-> 0],
    mine = [e \in Edit |-> 0], \* the server that an edit has found
    \* the machine and the server
    \* `late`: the notices for a server that starts. `ending`: its input is closed.
    spawning = {}, alive = {}, ending = {}, said = <<>>, late = <<>>, back = {},
    seen = [f \in File |-> 0], open = {}, twice = FALSE,
    deaths = 0, lastDeath = [e \in Edit |-> 0];

  define {
    Waits(e) == res[e] = None
    Tell(m) == IF alive = {} THEN said ELSE said \o m
    Claim(a) == [kind |-> "claim", scope |-> Scope, id |-> a.id, ver |-> a.ver,
                 other |-> a.other]
    \* A server that does not answer in time: the timer of an edit.
    Late == ~Answers
  }

  macro giveUp() {
    await Waits(self) /\ up /\ Late;
    res[self] := IF Take = "empty"
                 THEN [kind |-> "claim", scope |-> Scope, id |-> 0, ver |-> -1, other |-> TRUE]
                 ELSE Not;
  }
  macro start() {
    gen := gen + 1; proc := "starting"; busy := 0;
    spawning := spawning \cup {gen};
  }

  fair process (edit \in Edit)
    variables text = 0, asked = FALSE; {
   \* Roam's own write, then `afterTool`.
   write: await up;
      disk[target[self]] := disk[target[self]] + 1; last[target[self]] := "tool";
      wrote[self] := disk[target[self]]; lastDeath[self] :=
        IF proc \in {"starting", "ready"} /\ gen \notin alive \cup spawning THEN -1 ELSE deaths;
   \* The awaits before the server is known: folder, path, root.
   \* The machine can refuse the path: then nobody can tell the server.
   look: either { skip } or { giveUp() }
         or { await up /\ Late; res[self] := Not; last[target[self]] := "untold"; goto done };
   \* No await: the notice, then find or start the server.
   find: if (~up) { goto done }
      else {
        if (proc = "ready" /\ Notice) { said := Tell(<<[m |-> "notice", f |-> target[self]]>>) };
        if (proc = "starting" /\ Notice /\ Queue) {
          late := Append(late, [m |-> "notice", f |-> target[self]]) };
        if (~Waits(self)) { goto done }
        else if (proc \notin {"none", "dead"}) { mine[self] := gen; goto ready }
        else if (Atomic) { mine[self] := gen + 1; start(); goto ready };
      };
   split: mine[self] := gen + 1; start();
   ready: either { await ~up \/ (proc = "ready" /\ mine[self] = gen);
                   if (~up) { goto done } }
          or { await mine[self] # gen \/ proc = "dead"; res[self] := Not; goto done }
          or { giveUp(); goto done };
   turn: either { await up /\ mine[self] = gen /\ (busy = 0 \/ ~Turn); busy := self }
         or { await ~up; goto done }
         or { await mine[self] # gen \/ proc = "dead"; res[self] := Not; goto done }
         or { giveUp(); goto done };
   read: either { text := disk[target[self]] } or { giveUp(); goto free };
   \* No await: the open and the question.
   ask: if (~up) { goto done }
        else if (mine[self] # gen \/ proc = "dead") { res[self] := Not; goto free }
        else { said := Tell(<<[m |-> "open", f |-> target[self], v |-> text],
                              [m |-> "ask", f |-> target[self], id |-> self]>>);
               asked := TRUE };
   answer: either { with (a \in {b \in back : (b.id = self \/ Take = "next") /\ b.g = mine[self]}) {
                      await up /\ Waits(self);
                      res[self] := Claim(a); back := back \ {a} } }
           or { await ~up }
           or { await mine[self] # gen \/ proc = "dead"; res[self] := Not }
           or { giveUp() };
   \* No await: the close, and the turn goes to the next edit.
   free: if (up /\ mine[self] = gen) {
           if (asked /\ Close) { said := Tell(<<[m |-> "close", f |-> target[self]]>>) };
           if (busy = self) { busy := 0 } };
   done: skip;
  }

  \* The start of a process, and its first answer. Not fair: it can hang.
  process (starter = 11) {
   st: while (TRUE) {
      \* A start waits for each earlier server, also for one that is not there yet.
      either { with (g \in spawning) {
          await ~Wait \/ (ending = {} /\ \A h \in spawning : g <= h);
          spawning := spawning \ {g};
          \* The program is not there, or the port ended before it was.
          either { await ~Answers; if (g = gen /\ up) { proc := "dead"; late := <<>> } }
          or { if (up \/ ~Sweep) {
                 alive := alive \cup {g}; seen := disk;
                 \* It lost its place before it was there.
                 if (up /\ (g # gen \/ proc = "dead")) { ending := ending \cup {g} } } } } }
      or { await up /\ proc = "starting" /\ gen \in alive;
           proc := "ready"; said := late; late := <<>>; back := {}; open := {} };
      }
  }

  \* The server: 1 message at a time, an answer when it likes.
  process (server = 12)
    variables work = {}; {
   sv: while (TRUE) {
      await proc = "ready" /\ gen \in alive;
      either { await said # <<>>;
        with (h = Head(said)) {
          said := Tail(said);
          if (h.m = "notice") { if (h.f \notin open) { seen[h.f] := disk[h.f] } }
          else if (h.m = "open") {
            twice := twice \/ h.f \in open;
            open := open \cup {h.f}; seen[h.f] := h.v }
          else if (h.m = "close") { open := open \ {h.f}; seen[h.f] := disk[h.f] }
          else { work := {w \in work : w.g = gen} \cup {[f |-> h.f, id |-> h.id, g |-> gen]} } } }
      or { with (w \in {x \in work : x.g = gen}) {
          work := work \ {w};
          back := back \cup {[id |-> w.id, g |-> gen,
            ver |-> IF w.f \in open THEN seen[w.f] ELSE -1,
            other |-> \A f \in File \ {w.f} : seen[f] = disk[f]]} } };
      }
  }

  \* An empty list that nobody asked for.
  process (alone = 13) variables a = 0; {
   al: while (a < MaxAlone) {
      await proc = "ready" /\ gen \in alive;
      a := a + 1; back := back \cup {[id |-> 0, g |-> gen, ver |-> -1, other |-> TRUE]} }
  }

  \* Another tool or program.
  process (bash = 14) variables b = 0; {
   ba: while (b < MaxBash) {
      with (f \in File) { disk[f] := disk[f] + 1; last[f] := "bash" }; b := b + 1 }
  }

  \* A death, and then the port hears of it.
  process (death = 15) {
   de: while (deaths < MaxDeath) {
      with (g \in alive) { alive := alive \ {g}; ending := ending \ {g} }; deaths := deaths + 1 }
  }
  fair process (exit = 16) {
   ex: while (TRUE) {
      await up /\ proc \in {"starting", "ready"} /\ gen \notin alive /\ gen \notin spawning;
      proc := "dead"; late := <<>> }
  }

  \* The end of a server whose input is closed, or the kill after the limit.
  fair process (end = 18) {
   en: while (TRUE) { with (g \in ending) { ending := ending \ {g}; alive := alive \ {g} } }
  }

  \* An edit in another root needs the place.
  fair process (evict = 19) {
   ev: while (Evict) {
      await up /\ proc \in {"starting", "ready"};
      await \A e \in Edit : mine[e] = gen =>
              /\ ~(Waits(e) /\ pc[e] \in {"ready", "turn", "read", "ask", "answer"})
              /\ ~(Hold /\ proc = "starting");
      proc := "dead"; late := <<>>; ending := ending \cup ({gen} \cap alive) }
  }

  \* A stop or a reload of the plugin. The port ends the server that it has;
  \* the starter ends one that comes later. After a kill, the daemon does it.
  process (stop = 17) variables s = 0; {
   so: while (s < MaxStop) {
      s := 1; up := FALSE; ending := ending \cup ({gen} \cap alive) }
  }
} *)
\* BEGIN TRANSLATION
VARIABLES pc, target, disk, last, up, proc, gen, busy, res, wrote, mine, 
          spawning, alive, ending, said, late, back, seen, open, twice, 
          deaths, lastDeath

(* define statement *)
Waits(e) == res[e] = None
Tell(m) == IF alive = {} THEN said ELSE said \o m
Claim(a) == [kind |-> "claim", scope |-> Scope, id |-> a.id, ver |-> a.ver,
             other |-> a.other]

Late == ~Answers

VARIABLES text, asked, work, a, b, s

vars == << pc, target, disk, last, up, proc, gen, busy, res, wrote, mine, 
           spawning, alive, ending, said, late, back, seen, open, twice, 
           deaths, lastDeath, text, asked, work, a, b, s >>

ProcSet == (Edit) \cup {11} \cup {12} \cup {13} \cup {14} \cup {15} \cup {16} \cup {18} \cup {19} \cup {17}

Init == (* Global variables *)
        /\ target \in {[e \in Edit |-> "F"], [e \in Edit |-> IF e = 1 THEN "F" ELSE "O"]}
        /\ disk = [f \in File |-> 0]
        /\ last = [f \in File |-> "tool"]
        /\ up = TRUE
        /\ proc = "none"
        /\ gen = 0
        /\ busy = 0
        /\ res = [e \in Edit |-> None]
        /\ wrote = [e \in Edit |-> 0]
        /\ mine = [e \in Edit |-> 0]
        /\ spawning = {}
        /\ alive = {}
        /\ ending = {}
        /\ said = <<>>
        /\ late = <<>>
        /\ back = {}
        /\ seen = [f \in File |-> 0]
        /\ open = {}
        /\ twice = FALSE
        /\ deaths = 0
        /\ lastDeath = [e \in Edit |-> 0]
        (* Process edit *)
        /\ text = [self \in Edit |-> 0]
        /\ asked = [self \in Edit |-> FALSE]
        (* Process server *)
        /\ work = {}
        (* Process alone *)
        /\ a = 0
        (* Process bash *)
        /\ b = 0
        (* Process stop *)
        /\ s = 0
        /\ pc = [self \in ProcSet |-> CASE self \in Edit -> "write"
                                        [] self = 11 -> "st"
                                        [] self = 12 -> "sv"
                                        [] self = 13 -> "al"
                                        [] self = 14 -> "ba"
                                        [] self = 15 -> "de"
                                        [] self = 16 -> "ex"
                                        [] self = 18 -> "en"
                                        [] self = 19 -> "ev"
                                        [] self = 17 -> "so"]

write(self) == /\ pc[self] = "write"
               /\ up
               /\ disk' = [disk EXCEPT ![target[self]] = disk[target[self]] + 1]
               /\ last' = [last EXCEPT ![target[self]] = "tool"]
               /\ wrote' = [wrote EXCEPT ![self] = disk'[target[self]]]
               /\ lastDeath' = [lastDeath EXCEPT ![self] = IF proc \in {"starting", "ready"} /\ gen \notin alive \cup spawning THEN -1 ELSE deaths]
               /\ pc' = [pc EXCEPT ![self] = "look"]
               /\ UNCHANGED << target, up, proc, gen, busy, res, mine, 
                               spawning, alive, ending, said, late, back, seen, 
                               open, twice, deaths, text, asked, work, a, b, s >>

look(self) == /\ pc[self] = "look"
              /\ \/ /\ TRUE
                    /\ pc' = [pc EXCEPT ![self] = "find"]
                    /\ UNCHANGED <<last, res>>
                 \/ /\ Waits(self) /\ up /\ Late
                    /\ res' = [res EXCEPT ![self] = IF Take = "empty"
                                                    THEN [kind |-> "claim", scope |-> Scope, id |-> 0, ver |-> -1, other |-> TRUE]
                                                    ELSE Not]
                    /\ pc' = [pc EXCEPT ![self] = "find"]
                    /\ last' = last
                 \/ /\ up /\ Late
                    /\ res' = [res EXCEPT ![self] = Not]
                    /\ last' = [last EXCEPT ![target[self]] = "untold"]
                    /\ pc' = [pc EXCEPT ![self] = "done"]
              /\ UNCHANGED << target, disk, up, proc, gen, busy, wrote, mine, 
                              spawning, alive, ending, said, late, back, seen, 
                              open, twice, deaths, lastDeath, text, asked, 
                              work, a, b, s >>

find(self) == /\ pc[self] = "find"
              /\ IF ~up
                    THEN /\ pc' = [pc EXCEPT ![self] = "done"]
                         /\ UNCHANGED << proc, gen, busy, mine, spawning, said, 
                                         late >>
                    ELSE /\ IF proc = "ready" /\ Notice
                               THEN /\ said' = Tell(<<[m |-> "notice", f |-> target[self]]>>)
                               ELSE /\ TRUE
                                    /\ said' = said
                         /\ IF proc = "starting" /\ Notice /\ Queue
                               THEN /\ late' = Append(late, [m |-> "notice", f |-> target[self]])
                               ELSE /\ TRUE
                                    /\ late' = late
                         /\ IF ~Waits(self)
                               THEN /\ pc' = [pc EXCEPT ![self] = "done"]
                                    /\ UNCHANGED << proc, gen, busy, mine, 
                                                    spawning >>
                               ELSE /\ IF proc \notin {"none", "dead"}
                                          THEN /\ mine' = [mine EXCEPT ![self] = gen]
                                               /\ pc' = [pc EXCEPT ![self] = "ready"]
                                               /\ UNCHANGED << proc, gen, busy, 
                                                               spawning >>
                                          ELSE /\ IF Atomic
                                                     THEN /\ mine' = [mine EXCEPT ![self] = gen + 1]
                                                          /\ gen' = gen + 1
                                                          /\ proc' = "starting"
                                                          /\ busy' = 0
                                                          /\ spawning' = (spawning \cup {gen'})
                                                          /\ pc' = [pc EXCEPT ![self] = "ready"]
                                                     ELSE /\ pc' = [pc EXCEPT ![self] = "split"]
                                                          /\ UNCHANGED << proc, 
                                                                          gen, 
                                                                          busy, 
                                                                          mine, 
                                                                          spawning >>
              /\ UNCHANGED << target, disk, last, up, res, wrote, alive, 
                              ending, back, seen, open, twice, deaths, 
                              lastDeath, text, asked, work, a, b, s >>

split(self) == /\ pc[self] = "split"
               /\ mine' = [mine EXCEPT ![self] = gen + 1]
               /\ gen' = gen + 1
               /\ proc' = "starting"
               /\ busy' = 0
               /\ spawning' = (spawning \cup {gen'})
               /\ pc' = [pc EXCEPT ![self] = "ready"]
               /\ UNCHANGED << target, disk, last, up, res, wrote, alive, 
                               ending, said, late, back, seen, open, twice, 
                               deaths, lastDeath, text, asked, work, a, b, s >>

ready(self) == /\ pc[self] = "ready"
               /\ \/ /\ ~up \/ (proc = "ready" /\ mine[self] = gen)
                     /\ IF ~up
                           THEN /\ pc' = [pc EXCEPT ![self] = "done"]
                           ELSE /\ pc' = [pc EXCEPT ![self] = "turn"]
                     /\ res' = res
                  \/ /\ mine[self] # gen \/ proc = "dead"
                     /\ res' = [res EXCEPT ![self] = Not]
                     /\ pc' = [pc EXCEPT ![self] = "done"]
                  \/ /\ Waits(self) /\ up /\ Late
                     /\ res' = [res EXCEPT ![self] = IF Take = "empty"
                                                     THEN [kind |-> "claim", scope |-> Scope, id |-> 0, ver |-> -1, other |-> TRUE]
                                                     ELSE Not]
                     /\ pc' = [pc EXCEPT ![self] = "done"]
               /\ UNCHANGED << target, disk, last, up, proc, gen, busy, wrote, 
                               mine, spawning, alive, ending, said, late, back, 
                               seen, open, twice, deaths, lastDeath, text, 
                               asked, work, a, b, s >>

turn(self) == /\ pc[self] = "turn"
              /\ \/ /\ up /\ mine[self] = gen /\ (busy = 0 \/ ~Turn)
                    /\ busy' = self
                    /\ pc' = [pc EXCEPT ![self] = "read"]
                    /\ res' = res
                 \/ /\ ~up
                    /\ pc' = [pc EXCEPT ![self] = "done"]
                    /\ UNCHANGED <<busy, res>>
                 \/ /\ mine[self] # gen \/ proc = "dead"
                    /\ res' = [res EXCEPT ![self] = Not]
                    /\ pc' = [pc EXCEPT ![self] = "done"]
                    /\ busy' = busy
                 \/ /\ Waits(self) /\ up /\ Late
                    /\ res' = [res EXCEPT ![self] = IF Take = "empty"
                                                    THEN [kind |-> "claim", scope |-> Scope, id |-> 0, ver |-> -1, other |-> TRUE]
                                                    ELSE Not]
                    /\ pc' = [pc EXCEPT ![self] = "done"]
                    /\ busy' = busy
              /\ UNCHANGED << target, disk, last, up, proc, gen, wrote, mine, 
                              spawning, alive, ending, said, late, back, seen, 
                              open, twice, deaths, lastDeath, text, asked, 
                              work, a, b, s >>

read(self) == /\ pc[self] = "read"
              /\ \/ /\ text' = [text EXCEPT ![self] = disk[target[self]]]
                    /\ pc' = [pc EXCEPT ![self] = "ask"]
                    /\ res' = res
                 \/ /\ Waits(self) /\ up /\ Late
                    /\ res' = [res EXCEPT ![self] = IF Take = "empty"
                                                    THEN [kind |-> "claim", scope |-> Scope, id |-> 0, ver |-> -1, other |-> TRUE]
                                                    ELSE Not]
                    /\ pc' = [pc EXCEPT ![self] = "free"]
                    /\ text' = text
              /\ UNCHANGED << target, disk, last, up, proc, gen, busy, wrote, 
                              mine, spawning, alive, ending, said, late, back, 
                              seen, open, twice, deaths, lastDeath, asked, 
                              work, a, b, s >>

ask(self) == /\ pc[self] = "ask"
             /\ IF ~up
                   THEN /\ pc' = [pc EXCEPT ![self] = "done"]
                        /\ UNCHANGED << res, said, asked >>
                   ELSE /\ IF mine[self] # gen \/ proc = "dead"
                              THEN /\ res' = [res EXCEPT ![self] = Not]
                                   /\ pc' = [pc EXCEPT ![self] = "free"]
                                   /\ UNCHANGED << said, asked >>
                              ELSE /\ said' = Tell(<<[m |-> "open", f |-> target[self], v |-> text[self]],
                                                     [m |-> "ask", f |-> target[self], id |-> self]>>)
                                   /\ asked' = [asked EXCEPT ![self] = TRUE]
                                   /\ pc' = [pc EXCEPT ![self] = "answer"]
                                   /\ res' = res
             /\ UNCHANGED << target, disk, last, up, proc, gen, busy, wrote, 
                             mine, spawning, alive, ending, late, back, seen, 
                             open, twice, deaths, lastDeath, text, work, a, b, 
                             s >>

answer(self) == /\ pc[self] = "answer"
                /\ \/ /\ \E a \in {b \in back : (b.id = self \/ Take = "next") /\ b.g = mine[self]}:
                           /\ up /\ Waits(self)
                           /\ res' = [res EXCEPT ![self] = Claim(a)]
                           /\ back' = back \ {a}
                   \/ /\ ~up
                      /\ UNCHANGED <<res, back>>
                   \/ /\ mine[self] # gen \/ proc = "dead"
                      /\ res' = [res EXCEPT ![self] = Not]
                      /\ back' = back
                   \/ /\ Waits(self) /\ up /\ Late
                      /\ res' = [res EXCEPT ![self] = IF Take = "empty"
                                                      THEN [kind |-> "claim", scope |-> Scope, id |-> 0, ver |-> -1, other |-> TRUE]
                                                      ELSE Not]
                      /\ back' = back
                /\ pc' = [pc EXCEPT ![self] = "free"]
                /\ UNCHANGED << target, disk, last, up, proc, gen, busy, wrote, 
                                mine, spawning, alive, ending, said, late, 
                                seen, open, twice, deaths, lastDeath, text, 
                                asked, work, a, b, s >>

free(self) == /\ pc[self] = "free"
              /\ IF up /\ mine[self] = gen
                    THEN /\ IF asked[self] /\ Close
                               THEN /\ said' = Tell(<<[m |-> "close", f |-> target[self]]>>)
                               ELSE /\ TRUE
                                    /\ said' = said
                         /\ IF busy = self
                               THEN /\ busy' = 0
                               ELSE /\ TRUE
                                    /\ busy' = busy
                    ELSE /\ TRUE
                         /\ UNCHANGED << busy, said >>
              /\ pc' = [pc EXCEPT ![self] = "done"]
              /\ UNCHANGED << target, disk, last, up, proc, gen, res, wrote, 
                              mine, spawning, alive, ending, late, back, seen, 
                              open, twice, deaths, lastDeath, text, asked, 
                              work, a, b, s >>

done(self) == /\ pc[self] = "done"
              /\ TRUE
              /\ pc' = [pc EXCEPT ![self] = "Done"]
              /\ UNCHANGED << target, disk, last, up, proc, gen, busy, res, 
                              wrote, mine, spawning, alive, ending, said, late, 
                              back, seen, open, twice, deaths, lastDeath, text, 
                              asked, work, a, b, s >>

edit(self) == write(self) \/ look(self) \/ find(self) \/ split(self)
                 \/ ready(self) \/ turn(self) \/ read(self) \/ ask(self)
                 \/ answer(self) \/ free(self) \/ done(self)

st == /\ pc[11] = "st"
      /\ \/ /\ \E g \in spawning:
                 /\ ~Wait \/ (ending = {} /\ \A h \in spawning : g <= h)
                 /\ spawning' = spawning \ {g}
                 /\ \/ /\ ~Answers
                       /\ IF g = gen /\ up
                             THEN /\ proc' = "dead"
                                  /\ late' = <<>>
                             ELSE /\ TRUE
                                  /\ UNCHANGED << proc, late >>
                       /\ UNCHANGED <<alive, ending, seen>>
                    \/ /\ IF up \/ ~Sweep
                             THEN /\ alive' = (alive \cup {g})
                                  /\ seen' = disk
                                  /\ IF up /\ (g # gen \/ proc = "dead")
                                        THEN /\ ending' = (ending \cup {g})
                                        ELSE /\ TRUE
                                             /\ UNCHANGED ending
                             ELSE /\ TRUE
                                  /\ UNCHANGED << alive, ending, seen >>
                       /\ UNCHANGED <<proc, late>>
            /\ UNCHANGED <<said, back, open>>
         \/ /\ up /\ proc = "starting" /\ gen \in alive
            /\ proc' = "ready"
            /\ said' = late
            /\ late' = <<>>
            /\ back' = {}
            /\ open' = {}
            /\ UNCHANGED <<spawning, alive, ending, seen>>
      /\ pc' = [pc EXCEPT ![11] = "st"]
      /\ UNCHANGED << target, disk, last, up, gen, busy, res, wrote, mine, 
                      twice, deaths, lastDeath, text, asked, work, a, b, s >>

starter == st

sv == /\ pc[12] = "sv"
      /\ proc = "ready" /\ gen \in alive
      /\ \/ /\ said # <<>>
            /\ LET h == Head(said) IN
                 /\ said' = Tail(said)
                 /\ IF h.m = "notice"
                       THEN /\ IF h.f \notin open
                                  THEN /\ seen' = [seen EXCEPT ![h.f] = disk[h.f]]
                                  ELSE /\ TRUE
                                       /\ seen' = seen
                            /\ UNCHANGED << open, twice, work >>
                       ELSE /\ IF h.m = "open"
                                  THEN /\ twice' = (twice \/ h.f \in open)
                                       /\ open' = (open \cup {h.f})
                                       /\ seen' = [seen EXCEPT ![h.f] = h.v]
                                       /\ work' = work
                                  ELSE /\ IF h.m = "close"
                                             THEN /\ open' = open \ {h.f}
                                                  /\ seen' = [seen EXCEPT ![h.f] = disk[h.f]]
                                                  /\ work' = work
                                             ELSE /\ work' = ({w \in work : w.g = gen} \cup {[f |-> h.f, id |-> h.id, g |-> gen]})
                                                  /\ UNCHANGED << seen, open >>
                                       /\ twice' = twice
            /\ back' = back
         \/ /\ \E w \in {x \in work : x.g = gen}:
                 /\ work' = work \ {w}
                 /\ back' = (      back \cup {[id |-> w.id, g |-> gen,
                             ver |-> IF w.f \in open THEN seen[w.f] ELSE -1,
                             other |-> \A f \in File \ {w.f} : seen[f] = disk[f]]})
            /\ UNCHANGED <<said, seen, open, twice>>
      /\ pc' = [pc EXCEPT ![12] = "sv"]
      /\ UNCHANGED << target, disk, last, up, proc, gen, busy, res, wrote, 
                      mine, spawning, alive, ending, late, deaths, lastDeath, 
                      text, asked, a, b, s >>

server == sv

al == /\ pc[13] = "al"
      /\ IF a < MaxAlone
            THEN /\ proc = "ready" /\ gen \in alive
                 /\ a' = a + 1
                 /\ back' = (back \cup {[id |-> 0, g |-> gen, ver |-> -1, other |-> TRUE]})
                 /\ pc' = [pc EXCEPT ![13] = "al"]
            ELSE /\ pc' = [pc EXCEPT ![13] = "Done"]
                 /\ UNCHANGED << back, a >>
      /\ UNCHANGED << target, disk, last, up, proc, gen, busy, res, wrote, 
                      mine, spawning, alive, ending, said, late, seen, open, 
                      twice, deaths, lastDeath, text, asked, work, b, s >>

alone == al

ba == /\ pc[14] = "ba"
      /\ IF b < MaxBash
            THEN /\ \E f \in File:
                      /\ disk' = [disk EXCEPT ![f] = disk[f] + 1]
                      /\ last' = [last EXCEPT ![f] = "bash"]
                 /\ b' = b + 1
                 /\ pc' = [pc EXCEPT ![14] = "ba"]
            ELSE /\ pc' = [pc EXCEPT ![14] = "Done"]
                 /\ UNCHANGED << disk, last, b >>
      /\ UNCHANGED << target, up, proc, gen, busy, res, wrote, mine, spawning, 
                      alive, ending, said, late, back, seen, open, twice, 
                      deaths, lastDeath, text, asked, work, a, s >>

bash == ba

de == /\ pc[15] = "de"
      /\ IF deaths < MaxDeath
            THEN /\ \E g \in alive:
                      /\ alive' = alive \ {g}
                      /\ ending' = ending \ {g}
                 /\ deaths' = deaths + 1
                 /\ pc' = [pc EXCEPT ![15] = "de"]
            ELSE /\ pc' = [pc EXCEPT ![15] = "Done"]
                 /\ UNCHANGED << alive, ending, deaths >>
      /\ UNCHANGED << target, disk, last, up, proc, gen, busy, res, wrote, 
                      mine, spawning, said, late, back, seen, open, twice, 
                      lastDeath, text, asked, work, a, b, s >>

death == de

ex == /\ pc[16] = "ex"
      /\ up /\ proc \in {"starting", "ready"} /\ gen \notin alive /\ gen \notin spawning
      /\ proc' = "dead"
      /\ late' = <<>>
      /\ pc' = [pc EXCEPT ![16] = "ex"]
      /\ UNCHANGED << target, disk, last, up, gen, busy, res, wrote, mine, 
                      spawning, alive, ending, said, back, seen, open, twice, 
                      deaths, lastDeath, text, asked, work, a, b, s >>

exit == ex

en == /\ pc[18] = "en"
      /\ \E g \in ending:
           /\ ending' = ending \ {g}
           /\ alive' = alive \ {g}
      /\ pc' = [pc EXCEPT ![18] = "en"]
      /\ UNCHANGED << target, disk, last, up, proc, gen, busy, res, wrote, 
                      mine, spawning, said, late, back, seen, open, twice, 
                      deaths, lastDeath, text, asked, work, a, b, s >>

end == en

ev == /\ pc[19] = "ev"
      /\ IF Evict
            THEN /\ up /\ proc \in {"starting", "ready"}
                 /\ \A e \in Edit : mine[e] = gen =>
                      /\ ~(Waits(e) /\ pc[e] \in {"ready", "turn", "read", "ask", "answer"})
                      /\ ~(Hold /\ proc = "starting")
                 /\ proc' = "dead"
                 /\ late' = <<>>
                 /\ ending' = (ending \cup ({gen} \cap alive))
                 /\ pc' = [pc EXCEPT ![19] = "ev"]
            ELSE /\ pc' = [pc EXCEPT ![19] = "Done"]
                 /\ UNCHANGED << proc, ending, late >>
      /\ UNCHANGED << target, disk, last, up, gen, busy, res, wrote, mine, 
                      spawning, alive, said, back, seen, open, twice, deaths, 
                      lastDeath, text, asked, work, a, b, s >>

evict == ev

so == /\ pc[17] = "so"
      /\ IF s < MaxStop
            THEN /\ s' = 1
                 /\ up' = FALSE
                 /\ ending' = (ending \cup ({gen} \cap alive))
                 /\ pc' = [pc EXCEPT ![17] = "so"]
            ELSE /\ pc' = [pc EXCEPT ![17] = "Done"]
                 /\ UNCHANGED << up, ending, s >>
      /\ UNCHANGED << target, disk, last, proc, gen, busy, res, wrote, mine, 
                      spawning, alive, said, late, back, seen, open, twice, 
                      deaths, lastDeath, text, asked, work, a, b >>

stop == so

Next == starter \/ server \/ alone \/ bash \/ death \/ exit \/ end \/ evict
           \/ stop
           \/ (\E self \in Edit: edit(self))

Spec == /\ Init /\ [][Next]_vars
        /\ \A self \in Edit : WF_vars(edit(self))
        /\ WF_vars(exit)
        /\ WF_vars(end)
        /\ WF_vars(evict)

\* END TRANSLATION

Open == \E e \in Edit : pc[e] \notin {"write", "Done"}

TypeOK ==
  /\ proc \in {"none", "starting", "ready", "dead"}
  /\ alive \subseteq 1..gen /\ spawning \subseteq 1..gen
  /\ busy \in {0} \cup Edit /\ open \subseteq File
  /\ \A e \in Edit : res[e].kind \in {"none", "notChecked", "claim"}

Truth == \A e \in Edit : res[e].kind = "claim" =>
  /\ res[e].id = e
  /\ res[e].ver >= wrote[e] /\ res[e].ver <= disk[target[e]]
  /\ res[e].scope = "file" \/ res[e].other

Settled == (up /\ ~Open /\ proc = "ready" /\ gen \in alive /\ said = <<>>) =>
  /\ open = {}
  /\ \A f \in File : last[f] = "tool" => seen[f] = disk[f]

OneOpen == ~twice
OneProcess == Cardinality(alive) <= 1

Returns  == \A e \in Edit : (pc[e] # "write") ~> (~Waits(e) \/ ~up)
NoOrphan == (~up) ~> (alive = {} /\ spawning = {} /\ ~Open)
Frees == (~Open /\ proc = "starting") ~> (proc # "starting" \/ ~up)
Again == \A e \in Edit :
  (pc[e] = "look" /\ lastDeath[e] = MaxDeath) ~> (res[e].kind = "claim" \/ ~up)

Reach == \A e \in Edit : res[e].kind # "claim"
ReachBoth == ~(\A e \in Edit : res[e].kind = "claim")

\* For `Again`: the server, its start and the news of a death are fair.
Fast == Spec /\ WF_vars(starter) /\ WF_vars(server)
\* For `NoOrphan`: the system call of a start ends.
Ends == Spec /\ WF_vars(spawning # {} /\ starter)
====
