---- MODULE TreeMove ----
(* The branch move of pi-roam-tui (slice 2) on 1 session of Pi Roam 1.11.0.

     terminal T1, T2 --Stop, move, send--> worker --setMain--> server (main)
     web page        --Stop, send, take--> worker               |
          ^------------------- main (late) ---------------------+

   Measured facts. 1 action = 1 await or 1 commit:
   - `move` runs on the worker. The busy check and the fork are 1 commit.
     `setMain` is a 2nd commit, on the server.
   - An input goes to the branch that the sender names. It runs there, also
     outside main.
   - A Stop is 2 commits: it empties the queue. After the run ended, it writes
     the texts in `returned` of that branch. Between them, a check sees no run
     and no queue. A crash there loses the texts: a fault of the core.
   - The report of a subagent goes to the `main` of that moment.
   - A worker crash gives an error to the caller. A `setMain` in flight can land.
   - A client that is slow or paused can miss a value of `main`.

   Rules, always true:
   - MainExists: `main` is a conversation that exists.
   - NoLoss: an accepted input is in a transcript, a queue, `returned` or the
     page's editor, or a Stop holds it. Only a crash in a Stop loses it.
     NoLossCore is the same without the exception. It fails.
   - OneChange: 1 select changes `main` 1 time at most.
   - NoLeftRun: a run outside main comes only from an input after the check.
   - ReportHome: a report reaches the branch that started its subagent, except
     for a subagent of a stray run.
   - Seen: a withdrawn text outside main is on a branch that an attached terminal
     follows, or the person knew of it, or no terminal is attached.
   - SeenStrict: Seen, also while no terminal is attached. It fails: a known
     limit. The next terminal shows the notice (ReturnNotice).
   - StopOnMain: a terminal's Stop puts the texts in `returned` of `main`.
     It fails if another client moves in the Stop, or after a crash.

   True in the end (the worker, the server and the clients are fair):
   - HoldsMain: each attached client holds `main`.
   - MoveDone: a select on an idle session gets done, if nothing interferes.
   - StrayNotice: each terminal shows an input to a branch that it does not hold,
     or it closes.
   - ReturnNotice: each terminal shows a withdrawn text outside main, or it
     closes, or the text is no longer outside main. *)
EXTENDS Integers, FiniteSets

CONSTANTS Terms, MaxConv, MaxMsg, MaxSelect, MaxAttach, MaxCrash, MaxSub, MaxPageStop,
          StopFirst,   \* TRUE: a select stops the run, then calls `move`
          StopAfter,   \* TRUE: `move` stops the old main after `setMain`
          CheckBusy,   \* TRUE: `move` refuses a run or a queued input on main
          CheckSub,    \* TRUE: `move` refuses while a subagent is busy
          ForkFirst,   \* TRUE: fork, then `setMain`
          OneMove,     \* TRUE: `move` does 1 call at a time
          Retry,       \* TRUE: the terminal calls `move` again after an error
          Tell,        \* TRUE: if the Stop of a select withdrew texts: a notice, no move
          Refuse,      \* TRUE: `move` refuses while main has `returned` texts
          Follow       \* the branches whose notices a terminal shows:
                       \* "left": its branch and the last one that it left
                       \* "attach": also each branch that it read at its start
                       \* "live": each branch, from a live list

Conv  == 1..MaxConv
Msg   == 1..MaxMsg
Stops == Terms \cup {"page"}
Esc   == -1            \* a Stop without a move
Fork  == 0             \* the target is a new fork; else a branch that exists

(* --algorithm TreeMove {
variables
  \* server
  main = 1,
  \* worker, durable
  n = 1, par = [c \in Conv |-> 0], own = [c \in Conv |-> c = 1],
  run = [c \in Conv |-> FALSE], aborting = [c \in Conv |-> FALSE],
  loc = [m \in Msg |-> "new"], at = [m \in Msg |-> 0],
  sub = "none", subFrom = 0, subTo = 0,
  \* worker, memory: a crash clears it
  stop = [s \in Stops |-> "no"], stopOn = [s \in Stops |-> 0],
  holder = [m \in Msg |-> "none"],
  mv = [t \in Terms |-> "no"], from = [t \in Terms |-> 0], key = [t \in Terms |-> 0],
  \* terminals
  st = [t \in Terms |-> "off"], held = [t \in Terms |-> 0],
  target = [t \in Terms |-> 0], follow = [t \in Terms |-> {}],
  shown = [t \in Terms |-> {}], strayShown = [t \in Terms |-> {}],
  \* page
  pageKey = 1,
  \* budgets and ghosts
  msgs = 0, selects = 0, attaches = 0, crashes = 0, subs = 0, pageStops = 0,
  late = {}, runLate = [c \in Conv |-> FALSE], subLate = FALSE,
  told = {}, changes = [t \in Terms |-> 0],
  clean = {}, wrongHome = FALSE, wrongStop = FALSE, moved = FALSE;

define {
  On(t)       == st[t] # "off"
  Queue(c)    == {m \in Msg : loc[m] = "queue" /\ at[m] = c}
  Returned(c) == {m \in Msg : loc[m] = "returned" /\ at[m] = c}
  First(S)    == CHOOSE m \in S : \A k \in S : m <= k
  Checked     == \E t \in Terms : mv[t] = "checked"
  InMove(t)   == mv[t] \in {"checked", "set"}
  Reuse(c)    == {f \in 2..n : par[f] = c /\ ~own[f]}
  Out(m)      == loc[m] = "returned" /\ at[m] # main
  Fol(t)      == IF Follow = "live" THEN 1..n ELSE follow[t]
  Followed(m) == \E t \in Terms : On(t) /\ at[m] \in Fol(t)
}

\* The program ends: it follows nothing, and its notices are gone.
macro close(t) {
  st[t] := "off"; held[t] := 0; if (mv[t] = "no") target[t] := 0; follow[t] := {}; shown[t] := {};
  strayShown[t] := {}; changes[t] := 0;
}

\* ---- people and faults: these steps can occur, or not ----

\* A send of the page, or of a terminal, to the branch that it holds.
process (Send = "send") {
 SD: while (TRUE) {
    await msgs < MaxMsg;
    with (c \in {pageKey} \cup {held[t] : t \in {u \in Terms : st[u] = "idle"}},
          m = msgs + 1, new = c # main \/ Checked) {
      msgs := m; at[m] := c; own[c] := TRUE; clean := {};
      if (new) late := late \cup {m};
      if (run[c]) loc[m] := "queue";
      else { loc[m] := "text"; run[c] := TRUE; runLate[c] := new };
    }
 } }

\* The person selects an entry, or presses Esc in a run.
process (Select = "select") {
 SL: while (TRUE) {
    with (t \in {u \in Terms : st[u] = "idle"}, h = held[t],
          busy = run[h] \/ Queue(h) # {},
          goal \in {Esc, Fork} \cup (1..n)) {
      await \/ goal = Esc /\ run[h] /\ stop[t] = "no"
            \/ goal = Fork /\ selects < MaxSelect /\ (n < MaxConv \/ Reuse(h) # {})
            \/ goal > 0 /\ goal # h /\ selects < MaxSelect;
      if (goal # Esc) selects := selects + 1;
      target[t] := goal; changes[t] := 0;
      if (Tell) told := told \cup shown[t];
      if (goal = Esc \/ (StopFirst /\ busy)) {
        await stop[t] = "no";
        st[t] := "stop"; stop[t] := "asked"; stopOn[t] := h; clean := {};
      } else {
        await mv[t] = "no";
        st[t] := "move"; mv[t] := "asked"; from[t] := h;
        \* Idle, and no other client works: this move must get done.
        clean := IF /\ main = h /\ sub = "none" /\ ~busy
                    /\ \A s \in Stops : stop[s] = "no"
                    /\ \A u \in Terms \ {t} : mv[u] = "no" /\ st[u] \in {"off", "idle"}
                 THEN {t} ELSE {};
      };
    }
 } }

process (PageStop = "pageStop") {
 PS: while (TRUE) {
    await pageStops < MaxPageStop /\ run[pageKey] /\ stop["page"] = "no";
    pageStops := pageStops + 1;
    stop["page"] := "asked"; stopOn["page"] := pageKey; clean := {};
 } }

\* The page puts a returned text back in its editor, if it is open.
process (PageTake = "pageTake") {
 PT: while (TRUE) {
    with (m \in Returned(pageKey)) loc[m] := "editor";
 } }

process (Attach = "attach") {
 AT: while (TRUE) {
    await attaches < MaxAttach;
    with (t \in {u \in Terms : ~On(u) /\ mv[u] = "no" /\ stop[u] = "no"}) {
      attaches := attaches + 1;
      st[t] := "idle"; held[t] := main;
      follow[t] := CASE Follow = "live" -> {} [] Follow = "attach" -> 1..n [] OTHER -> {main};
    }
 } }

\* The user quits, or the socket is lost: also a lost answer (D6).
process (Exit = "exit") {
 EX: while (TRUE) {
    with (t \in {u \in Terms : On(u)}) { close(t); clean := clean \ {t}; }
 } }

\* The caller is gone, so the worker can stop the call before `setMain`.
process (Cancel = "cancel") {
 CN: while (TRUE) {
    with (t \in {u \in Terms : ~On(u) /\ mv[u] \in {"asked", "checked"}}) { mv[t] := "no"; key[t] := 0; from[t] := 0; target[t] := 0 };
 } }

\* A subagent of a run on a top-level conversation (F3: also outside main).
process (Spawn = "spawn") {
 SW: while (TRUE) {
    await subs < MaxSub /\ sub = "none";
    with (c \in {d \in Conv : run[d]}) {
      subs := subs + 1; sub := "busy"; subFrom := c; clean := {};
      subLate := runLate[c];
    }
 } }

process (Crash = "crash") {
 CR: while (TRUE) {
    await crashes < MaxCrash;
    crashes := crashes + 1; clean := {};
    loc := [m \in Msg |-> IF loc[m] = "stop" THEN "lost" ELSE loc[m]];
    stop := [s \in Stops |-> IF stop[s] = "no" THEN "no" ELSE "error"];
    \* A `setMain` that left the worker can land.
    with (landed \in {"none"} \cup {t \in Terms : mv[t] = "checked"}) {
      if (landed # "none") {
        if (main # key[landed]) changes[landed] := changes[landed] + 1;
        main := key[landed];
      };
    };
    mv := [t \in Terms |-> IF mv[t] = "no" THEN "no" ELSE "error"];
 } }

\* ---- the worker: each step occurs in the end ----

\* A run ends. A queued input starts the next one.
fair process (RunEnd = "runEnd") {
 RE: while (TRUE) {
    with (c \in {d \in Conv : run[d]}) {
      aborting[c] := FALSE;
      if (Queue(c) = {}) { run[c] := FALSE; runLate[c] := FALSE };
      else with (m = First(Queue(c))) { loc[m] := "text"; runLate[c] := m \in late };
    }
 } }

\* Stop, commit 1: the queue is empty, and the run must end.
fair process (StopEmpty = "stopEmpty") {
 SE: while (TRUE) {
    with (s \in {x \in Stops : stop[x] = "asked"}, c = stopOn[s]) {
      stop[s] := "emptied"; aborting[c] := run[c];
      holder := [m \in Msg |-> IF m \in Queue(c) THEN s ELSE holder[m]];
      loc := [m \in Msg |-> IF m \in Queue(c) THEN "stop" ELSE loc[m]];
    }
 } }

\* Stop, commit 2, after the run ended: `returned`.
fair process (StopRecord = "stopRecord") {
 SR: while (TRUE) {
    with (s \in {x \in Stops : stop[x] = "emptied" /\ ~aborting[stopOn[x]]},
          mine = {m \in Msg : loc[m] = "stop" /\ holder[m] = s}) {
      stop[s] := "done";
      loc := [m \in Msg |-> IF m \in mine THEN "returned" ELSE loc[m]];
      holder := [m \in Msg |-> IF m \in mine THEN "none" ELSE holder[m]];
      if (mine # {} /\ s # "page" /\ stopOn[s] # main) wrongStop := TRUE;
    }
 } }

\* `move`, commit 1: the checks and the fork.
fair process (MoveCheck = "moveCheck") {
 MC: while (TRUE) {
    with (t \in {u \in Terms : mv[u] = "asked"}, h = from[t]) {
      await OneMove => \A u \in Terms : ~InMove(u);
      if (\/ CheckBusy /\ (run[main] \/ Queue(main) # {})
          \/ CheckSub /\ sub # "none"
          \/ Refuse /\ Returned(main) # {}
          \/ target[t] = Fork /\ Reuse(h) = {} /\ n = MaxConv) mv[t] := "refused";
      else {
        mv[t] := "checked";
        if (target[t] # Fork) key[t] := target[t];
        else if (Reuse(h) # {}) key[t] := First(Reuse(h));
        else {
          key[t] := n + 1;
          if (ForkFirst) { par[n + 1] := h; n := n + 1 };
        }
      }
    }
 } }

\* `move`, commit 2: `setMain` on the server.
fair process (SetMain = "setMain") {
 MS: while (TRUE) {
    with (t \in {u \in Terms : mv[u] = "checked"}, old = main) {
      if (main # key[t]) changes[t] := changes[t] + 1;
      main := key[t]; mv[t] := "set";
      if (StopAfter) { stop[t] := "asked"; stopOn[t] := old };
    }
 } }

\* Only without ForkFirst: the fork comes after `setMain`.
fair process (LateFork = "lateFork") {
 LF: while (TRUE) {
    with (t \in {u \in Terms : mv[u] = "set" /\ key[u] = n + 1}) {
      par[n + 1] := from[t]; n := n + 1;
    }
 } }

\* A subagent ends. Its reporter reads `main`, then writes the report there.
fair process (Report = "report") {
 RP: while (TRUE) {
    await sub # "none";
    if (sub = "busy") { sub := "report"; subTo := main }
    else {
      sub := "none"; own[subTo] := TRUE;
      if (subTo # subFrom /\ ~subLate) wrongHome := TRUE;
      if (~run[subTo]) { run[subTo] := TRUE; runLate[subTo] := subLate };
      subFrom := 0; subTo := 0; subLate := FALSE;
    }
 } }

\* ---- the clients: each step occurs in the end ----

\* The answer of the Stop. `returned` came before it on the same socket.
fair process (StopAnswer = "stopAnswer") {
 SA: while (TRUE) {
    with (s \in {x \in Stops : stop[x] \in {"done", "error"}}, failed = stop[s] = "error") {
      stop[s] := "no"; stopOn[s] := 0;
      if (s # "page") {
        if (st[s] = "stop") {
          with (new = Returned(held[s]) \ shown[s]) {
            shown[s] := shown[s] \cup new;
            if (\/ target[s] = Esc \/ failed \/ (Tell /\ Returned(held[s]) \ told # {})) st[s] := "idle";
            else { st[s] := "move"; mv[s] := "asked"; from[s] := held[s] };
          }
        }
      }
    }
 } }

fair process (MoveAnswer = "moveAnswer") {
 MA: while (TRUE) {
    with (t \in {u \in Terms : mv[u] \in {"set", "refused", "error"} /\ key[u] <= n},
          won = mv[t] = "set") {
      if (~On(t)) { mv[t] := "no"; key[t] := 0; from[t] := 0; target[t] := 0 };
      else if (mv[t] = "error" /\ Retry) mv[t] := "asked";
      else {
        mv[t] := "no"; st[t] := "idle";
        if (won) {
          moved := TRUE; clean := clean \ {t};
          follow[t] := CASE Follow = "live" -> {}
                         [] Follow = "attach" -> follow[t] \cup {key[t]}
                         [] OTHER -> {held[t], key[t]};
          held[t] := key[t];
        };
        key[t] := 0; from[t] := 0; target[t] := 0;
      }
    }
 } }

\* Another client moved the session, or an own call failed after `setMain` (D8).
fair process (SeeMain = "seeMain") {
 SM: while (TRUE) {
    with (t \in {u \in Terms : st[u] = "idle" /\ held[u] # main}) close(t);
 } }

fair process (PageSeesMain = "pageSeesMain") {
 PM: while (TRUE) { await pageKey # main; pageKey := main }
 }

\* The notice for a withdrawn text, or for an input to a branch left.
fair process (Notice = "notice") {
 NO: while (TRUE) {
    with (t \in {u \in Terms : On(u)}, m \in {k \in Msg : at[k] \in Fol(t)}) {
      either { await loc[m] = "returned" /\ m \notin shown[t];
               shown[t] := shown[t] \cup {m} }
      or     { await loc[m] \in {"text", "queue"} /\ m \in late;
               await at[m] # held[t] /\ m \notin strayShown[t];
               strayShown[t] := strayShown[t] \cup {m} }
    }
 } }
}*)
\* BEGIN TRANSLATION
VARIABLES main, n, par, own, run, aborting, loc, at, sub, subFrom, subTo, 
          stop, stopOn, holder, mv, from, key, st, held, target, follow, 
          shown, strayShown, pageKey, msgs, selects, attaches, crashes, subs, 
          pageStops, late, runLate, subLate, told, changes, clean, wrongHome, 
          wrongStop, moved

(* define statement *)
On(t)       == st[t] # "off"
Queue(c)    == {m \in Msg : loc[m] = "queue" /\ at[m] = c}
Returned(c) == {m \in Msg : loc[m] = "returned" /\ at[m] = c}
First(S)    == CHOOSE m \in S : \A k \in S : m <= k
Checked     == \E t \in Terms : mv[t] = "checked"
InMove(t)   == mv[t] \in {"checked", "set"}
Reuse(c)    == {f \in 2..n : par[f] = c /\ ~own[f]}
Out(m)      == loc[m] = "returned" /\ at[m] # main
Fol(t)      == IF Follow = "live" THEN 1..n ELSE follow[t]
Followed(m) == \E t \in Terms : On(t) /\ at[m] \in Fol(t)


vars == << main, n, par, own, run, aborting, loc, at, sub, subFrom, subTo, 
           stop, stopOn, holder, mv, from, key, st, held, target, follow, 
           shown, strayShown, pageKey, msgs, selects, attaches, crashes, subs, 
           pageStops, late, runLate, subLate, told, changes, clean, wrongHome, 
           wrongStop, moved >>

ProcSet == {"send"} \cup {"select"} \cup {"pageStop"} \cup {"pageTake"} \cup {"attach"} \cup {"exit"} \cup {"cancel"} \cup {"spawn"} \cup {"crash"} \cup {"runEnd"} \cup {"stopEmpty"} \cup {"stopRecord"} \cup {"moveCheck"} \cup {"setMain"} \cup {"lateFork"} \cup {"report"} \cup {"stopAnswer"} \cup {"moveAnswer"} \cup {"seeMain"} \cup {"pageSeesMain"} \cup {"notice"}

Init == (* Global variables *)
        /\ main = 1
        /\ n = 1
        /\ par = [c \in Conv |-> 0]
        /\ own = [c \in Conv |-> c = 1]
        /\ run = [c \in Conv |-> FALSE]
        /\ aborting = [c \in Conv |-> FALSE]
        /\ loc = [m \in Msg |-> "new"]
        /\ at = [m \in Msg |-> 0]
        /\ sub = "none"
        /\ subFrom = 0
        /\ subTo = 0
        /\ stop = [s \in Stops |-> "no"]
        /\ stopOn = [s \in Stops |-> 0]
        /\ holder = [m \in Msg |-> "none"]
        /\ mv = [t \in Terms |-> "no"]
        /\ from = [t \in Terms |-> 0]
        /\ key = [t \in Terms |-> 0]
        /\ st = [t \in Terms |-> "off"]
        /\ held = [t \in Terms |-> 0]
        /\ target = [t \in Terms |-> 0]
        /\ follow = [t \in Terms |-> {}]
        /\ shown = [t \in Terms |-> {}]
        /\ strayShown = [t \in Terms |-> {}]
        /\ pageKey = 1
        /\ msgs = 0
        /\ selects = 0
        /\ attaches = 0
        /\ crashes = 0
        /\ subs = 0
        /\ pageStops = 0
        /\ late = {}
        /\ runLate = [c \in Conv |-> FALSE]
        /\ subLate = FALSE
        /\ told = {}
        /\ changes = [t \in Terms |-> 0]
        /\ clean = {}
        /\ wrongHome = FALSE
        /\ wrongStop = FALSE
        /\ moved = FALSE

Send == /\ msgs < MaxMsg
        /\ \E c \in {pageKey} \cup {held[t] : t \in {u \in Terms : st[u] = "idle"}}:
             LET m == msgs + 1 IN
               LET new == c # main \/ Checked IN
                 /\ msgs' = m
                 /\ at' = [at EXCEPT ![m] = c]
                 /\ own' = [own EXCEPT ![c] = TRUE]
                 /\ clean' = {}
                 /\ IF new
                       THEN /\ late' = (late \cup {m})
                       ELSE /\ TRUE
                            /\ late' = late
                 /\ IF run[c]
                       THEN /\ loc' = [loc EXCEPT ![m] = "queue"]
                            /\ UNCHANGED << run, runLate >>
                       ELSE /\ loc' = [loc EXCEPT ![m] = "text"]
                            /\ run' = [run EXCEPT ![c] = TRUE]
                            /\ runLate' = [runLate EXCEPT ![c] = new]
        /\ UNCHANGED << main, n, par, aborting, sub, subFrom, subTo, stop, 
                        stopOn, holder, mv, from, key, st, held, target, 
                        follow, shown, strayShown, pageKey, selects, attaches, 
                        crashes, subs, pageStops, subLate, told, changes, 
                        wrongHome, wrongStop, moved >>

Select == /\ \E t \in {u \in Terms : st[u] = "idle"}:
               LET h == held[t] IN
                 LET busy == run[h] \/ Queue(h) # {} IN
                   \E goal \in {Esc, Fork} \cup (1..n):
                     /\ \/ goal = Esc /\ run[h] /\ stop[t] = "no"
                        \/ goal = Fork /\ selects < MaxSelect /\ (n < MaxConv \/ Reuse(h) # {})
                        \/ goal > 0 /\ goal # h /\ selects < MaxSelect
                     /\ IF goal # Esc
                           THEN /\ selects' = selects + 1
                           ELSE /\ TRUE
                                /\ UNCHANGED selects
                     /\ target' = [target EXCEPT ![t] = goal]
                     /\ changes' = [changes EXCEPT ![t] = 0]
                     /\ IF Tell
                           THEN /\ told' = (told \cup shown[t])
                           ELSE /\ TRUE
                                /\ told' = told
                     /\ IF goal = Esc \/ (StopFirst /\ busy)
                           THEN /\ stop[t] = "no"
                                /\ st' = [st EXCEPT ![t] = "stop"]
                                /\ stop' = [stop EXCEPT ![t] = "asked"]
                                /\ stopOn' = [stopOn EXCEPT ![t] = h]
                                /\ clean' = {}
                                /\ UNCHANGED << mv, from >>
                           ELSE /\ mv[t] = "no"
                                /\ st' = [st EXCEPT ![t] = "move"]
                                /\ mv' = [mv EXCEPT ![t] = "asked"]
                                /\ from' = [from EXCEPT ![t] = h]
                                /\ clean' = (IF /\ main = h /\ sub = "none" /\ ~busy
                                                /\ \A s \in Stops : stop[s] = "no"
                                                /\ \A u \in Terms \ {t} : mv'[u] = "no" /\ st'[u] \in {"off", "idle"}
                                             THEN {t} ELSE {})
                                /\ UNCHANGED << stop, stopOn >>
          /\ UNCHANGED << main, n, par, own, run, aborting, loc, at, sub, 
                          subFrom, subTo, holder, key, held, follow, shown, 
                          strayShown, pageKey, msgs, attaches, crashes, subs, 
                          pageStops, late, runLate, subLate, wrongHome, 
                          wrongStop, moved >>

PageStop == /\ pageStops < MaxPageStop /\ run[pageKey] /\ stop["page"] = "no"
            /\ pageStops' = pageStops + 1
            /\ stop' = [stop EXCEPT !["page"] = "asked"]
            /\ stopOn' = [stopOn EXCEPT !["page"] = pageKey]
            /\ clean' = {}
            /\ UNCHANGED << main, n, par, own, run, aborting, loc, at, sub, 
                            subFrom, subTo, holder, mv, from, key, st, held, 
                            target, follow, shown, strayShown, pageKey, msgs, 
                            selects, attaches, crashes, subs, late, runLate, 
                            subLate, told, changes, wrongHome, wrongStop, 
                            moved >>

PageTake == /\ \E m \in Returned(pageKey):
                 loc' = [loc EXCEPT ![m] = "editor"]
            /\ UNCHANGED << main, n, par, own, run, aborting, at, sub, subFrom, 
                            subTo, stop, stopOn, holder, mv, from, key, st, 
                            held, target, follow, shown, strayShown, pageKey, 
                            msgs, selects, attaches, crashes, subs, pageStops, 
                            late, runLate, subLate, told, changes, clean, 
                            wrongHome, wrongStop, moved >>

Attach == /\ attaches < MaxAttach
          /\ \E t \in {u \in Terms : ~On(u) /\ mv[u] = "no" /\ stop[u] = "no"}:
               /\ attaches' = attaches + 1
               /\ st' = [st EXCEPT ![t] = "idle"]
               /\ held' = [held EXCEPT ![t] = main]
               /\ follow' = [follow EXCEPT ![t] = CASE Follow = "live" -> {} [] Follow = "attach" -> 1..n [] OTHER -> {main}]
          /\ UNCHANGED << main, n, par, own, run, aborting, loc, at, sub, 
                          subFrom, subTo, stop, stopOn, holder, mv, from, key, 
                          target, shown, strayShown, pageKey, msgs, selects, 
                          crashes, subs, pageStops, late, runLate, subLate, 
                          told, changes, clean, wrongHome, wrongStop, moved >>

Exit == /\ \E t \in {u \in Terms : On(u)}:
             /\ st' = [st EXCEPT ![t] = "off"]
             /\ held' = [held EXCEPT ![t] = 0]
             /\ IF mv[t] = "no"
                   THEN /\ target' = [target EXCEPT ![t] = 0]
                   ELSE /\ TRUE
                        /\ UNCHANGED target
             /\ follow' = [follow EXCEPT ![t] = {}]
             /\ shown' = [shown EXCEPT ![t] = {}]
             /\ strayShown' = [strayShown EXCEPT ![t] = {}]
             /\ changes' = [changes EXCEPT ![t] = 0]
             /\ clean' = clean \ {t}
        /\ UNCHANGED << main, n, par, own, run, aborting, loc, at, sub, 
                        subFrom, subTo, stop, stopOn, holder, mv, from, key, 
                        pageKey, msgs, selects, attaches, crashes, subs, 
                        pageStops, late, runLate, subLate, told, wrongHome, 
                        wrongStop, moved >>

Cancel == /\ \E t \in {u \in Terms : ~On(u) /\ mv[u] \in {"asked", "checked"}}:
               /\ mv' = [mv EXCEPT ![t] = "no"]
               /\ key' = [key EXCEPT ![t] = 0]
               /\ from' = [from EXCEPT ![t] = 0]
               /\ target' = [target EXCEPT ![t] = 0]
          /\ UNCHANGED << main, n, par, own, run, aborting, loc, at, sub, 
                          subFrom, subTo, stop, stopOn, holder, st, held, 
                          follow, shown, strayShown, pageKey, msgs, selects, 
                          attaches, crashes, subs, pageStops, late, runLate, 
                          subLate, told, changes, clean, wrongHome, wrongStop, 
                          moved >>

Spawn == /\ subs < MaxSub /\ sub = "none"
         /\ \E c \in {d \in Conv : run[d]}:
              /\ subs' = subs + 1
              /\ sub' = "busy"
              /\ subFrom' = c
              /\ clean' = {}
              /\ subLate' = runLate[c]
         /\ UNCHANGED << main, n, par, own, run, aborting, loc, at, subTo, 
                         stop, stopOn, holder, mv, from, key, st, held, target, 
                         follow, shown, strayShown, pageKey, msgs, selects, 
                         attaches, crashes, pageStops, late, runLate, told, 
                         changes, wrongHome, wrongStop, moved >>

Crash == /\ crashes < MaxCrash
         /\ crashes' = crashes + 1
         /\ clean' = {}
         /\ loc' = [m \in Msg |-> IF loc[m] = "stop" THEN "lost" ELSE loc[m]]
         /\ stop' = [s \in Stops |-> IF stop[s] = "no" THEN "no" ELSE "error"]
         /\ \E landed \in {"none"} \cup {t \in Terms : mv[t] = "checked"}:
              IF landed # "none"
                 THEN /\ IF main # key[landed]
                            THEN /\ changes' = [changes EXCEPT ![landed] = changes[landed] + 1]
                            ELSE /\ TRUE
                                 /\ UNCHANGED changes
                      /\ main' = key[landed]
                 ELSE /\ TRUE
                      /\ UNCHANGED << main, changes >>
         /\ mv' = [t \in Terms |-> IF mv[t] = "no" THEN "no" ELSE "error"]
         /\ UNCHANGED << n, par, own, run, aborting, at, sub, subFrom, subTo, 
                         stopOn, holder, from, key, st, held, target, follow, 
                         shown, strayShown, pageKey, msgs, selects, attaches, 
                         subs, pageStops, late, runLate, subLate, told, 
                         wrongHome, wrongStop, moved >>

RunEnd == /\ \E c \in {d \in Conv : run[d]}:
               /\ aborting' = [aborting EXCEPT ![c] = FALSE]
               /\ IF Queue(c) = {}
                     THEN /\ run' = [run EXCEPT ![c] = FALSE]
                          /\ runLate' = [runLate EXCEPT ![c] = FALSE]
                          /\ loc' = loc
                     ELSE /\ LET m == First(Queue(c)) IN
                               /\ loc' = [loc EXCEPT ![m] = "text"]
                               /\ runLate' = [runLate EXCEPT ![c] = m \in late]
                          /\ run' = run
          /\ UNCHANGED << main, n, par, own, at, sub, subFrom, subTo, stop, 
                          stopOn, holder, mv, from, key, st, held, target, 
                          follow, shown, strayShown, pageKey, msgs, selects, 
                          attaches, crashes, subs, pageStops, late, subLate, 
                          told, changes, clean, wrongHome, wrongStop, moved >>

StopEmpty == /\ \E s \in {x \in Stops : stop[x] = "asked"}:
                  LET c == stopOn[s] IN
                    /\ stop' = [stop EXCEPT ![s] = "emptied"]
                    /\ aborting' = [aborting EXCEPT ![c] = run[c]]
                    /\ holder' = [m \in Msg |-> IF m \in Queue(c) THEN s ELSE holder[m]]
                    /\ loc' = [m \in Msg |-> IF m \in Queue(c) THEN "stop" ELSE loc[m]]
             /\ UNCHANGED << main, n, par, own, run, at, sub, subFrom, subTo, 
                             stopOn, mv, from, key, st, held, target, follow, 
                             shown, strayShown, pageKey, msgs, selects, 
                             attaches, crashes, subs, pageStops, late, runLate, 
                             subLate, told, changes, clean, wrongHome, 
                             wrongStop, moved >>

StopRecord == /\ \E s \in {x \in Stops : stop[x] = "emptied" /\ ~aborting[stopOn[x]]}:
                   LET mine == {m \in Msg : loc[m] = "stop" /\ holder[m] = s} IN
                     /\ stop' = [stop EXCEPT ![s] = "done"]
                     /\ loc' = [m \in Msg |-> IF m \in mine THEN "returned" ELSE loc[m]]
                     /\ holder' = [m \in Msg |-> IF m \in mine THEN "none" ELSE holder[m]]
                     /\ IF mine # {} /\ s # "page" /\ stopOn[s] # main
                           THEN /\ wrongStop' = TRUE
                           ELSE /\ TRUE
                                /\ UNCHANGED wrongStop
              /\ UNCHANGED << main, n, par, own, run, aborting, at, sub, 
                              subFrom, subTo, stopOn, mv, from, key, st, held, 
                              target, follow, shown, strayShown, pageKey, msgs, 
                              selects, attaches, crashes, subs, pageStops, 
                              late, runLate, subLate, told, changes, clean, 
                              wrongHome, moved >>

MoveCheck == /\ \E t \in {u \in Terms : mv[u] = "asked"}:
                  LET h == from[t] IN
                    /\ OneMove => \A u \in Terms : ~InMove(u)
                    /\ IF \/ CheckBusy /\ (run[main] \/ Queue(main) # {})
                          \/ CheckSub /\ sub # "none"
                          \/ Refuse /\ Returned(main) # {}
                          \/ target[t] = Fork /\ Reuse(h) = {} /\ n = MaxConv
                          THEN /\ mv' = [mv EXCEPT ![t] = "refused"]
                               /\ UNCHANGED << n, par, key >>
                          ELSE /\ mv' = [mv EXCEPT ![t] = "checked"]
                               /\ IF target[t] # Fork
                                     THEN /\ key' = [key EXCEPT ![t] = target[t]]
                                          /\ UNCHANGED << n, par >>
                                     ELSE /\ IF Reuse(h) # {}
                                                THEN /\ key' = [key EXCEPT ![t] = First(Reuse(h))]
                                                     /\ UNCHANGED << n, par >>
                                                ELSE /\ key' = [key EXCEPT ![t] = n + 1]
                                                     /\ IF ForkFirst
                                                           THEN /\ par' = [par EXCEPT ![n + 1] = h]
                                                                /\ n' = n + 1
                                                           ELSE /\ TRUE
                                                                /\ UNCHANGED << n, 
                                                                                par >>
             /\ UNCHANGED << main, own, run, aborting, loc, at, sub, subFrom, 
                             subTo, stop, stopOn, holder, from, st, held, 
                             target, follow, shown, strayShown, pageKey, msgs, 
                             selects, attaches, crashes, subs, pageStops, late, 
                             runLate, subLate, told, changes, clean, wrongHome, 
                             wrongStop, moved >>

SetMain == /\ \E t \in {u \in Terms : mv[u] = "checked"}:
                LET old == main IN
                  /\ IF main # key[t]
                        THEN /\ changes' = [changes EXCEPT ![t] = changes[t] + 1]
                        ELSE /\ TRUE
                             /\ UNCHANGED changes
                  /\ main' = key[t]
                  /\ mv' = [mv EXCEPT ![t] = "set"]
                  /\ IF StopAfter
                        THEN /\ stop' = [stop EXCEPT ![t] = "asked"]
                             /\ stopOn' = [stopOn EXCEPT ![t] = old]
                        ELSE /\ TRUE
                             /\ UNCHANGED << stop, stopOn >>
           /\ UNCHANGED << n, par, own, run, aborting, loc, at, sub, subFrom, 
                           subTo, holder, from, key, st, held, target, follow, 
                           shown, strayShown, pageKey, msgs, selects, attaches, 
                           crashes, subs, pageStops, late, runLate, subLate, 
                           told, clean, wrongHome, wrongStop, moved >>

LateFork == /\ \E t \in {u \in Terms : mv[u] = "set" /\ key[u] = n + 1}:
                 /\ par' = [par EXCEPT ![n + 1] = from[t]]
                 /\ n' = n + 1
            /\ UNCHANGED << main, own, run, aborting, loc, at, sub, subFrom, 
                            subTo, stop, stopOn, holder, mv, from, key, st, 
                            held, target, follow, shown, strayShown, pageKey, 
                            msgs, selects, attaches, crashes, subs, pageStops, 
                            late, runLate, subLate, told, changes, clean, 
                            wrongHome, wrongStop, moved >>

Report == /\ sub # "none"
          /\ IF sub = "busy"
                THEN /\ sub' = "report"
                     /\ subTo' = main
                     /\ UNCHANGED << own, run, subFrom, runLate, subLate, 
                                     wrongHome >>
                ELSE /\ sub' = "none"
                     /\ own' = [own EXCEPT ![subTo] = TRUE]
                     /\ IF subTo # subFrom /\ ~subLate
                           THEN /\ wrongHome' = TRUE
                           ELSE /\ TRUE
                                /\ UNCHANGED wrongHome
                     /\ IF ~run[subTo]
                           THEN /\ run' = [run EXCEPT ![subTo] = TRUE]
                                /\ runLate' = [runLate EXCEPT ![subTo] = subLate]
                           ELSE /\ TRUE
                                /\ UNCHANGED << run, runLate >>
                     /\ subFrom' = 0
                     /\ subTo' = 0
                     /\ subLate' = FALSE
          /\ UNCHANGED << main, n, par, aborting, loc, at, stop, stopOn, 
                          holder, mv, from, key, st, held, target, follow, 
                          shown, strayShown, pageKey, msgs, selects, attaches, 
                          crashes, subs, pageStops, late, told, changes, clean, 
                          wrongStop, moved >>

StopAnswer == /\ \E s \in {x \in Stops : stop[x] \in {"done", "error"}}:
                   LET failed == stop[s] = "error" IN
                     /\ stop' = [stop EXCEPT ![s] = "no"]
                     /\ stopOn' = [stopOn EXCEPT ![s] = 0]
                     /\ IF s # "page"
                           THEN /\ IF st[s] = "stop"
                                      THEN /\ LET new == Returned(held[s]) \ shown[s] IN
                                                /\ shown' = [shown EXCEPT ![s] = shown[s] \cup new]
                                                /\ IF \/ target[s] = Esc \/ failed \/ (Tell /\ Returned(held[s]) \ told # {})
                                                      THEN /\ st' = [st EXCEPT ![s] = "idle"]
                                                           /\ UNCHANGED << mv, 
                                                                           from >>
                                                      ELSE /\ st' = [st EXCEPT ![s] = "move"]
                                                           /\ mv' = [mv EXCEPT ![s] = "asked"]
                                                           /\ from' = [from EXCEPT ![s] = held[s]]
                                      ELSE /\ TRUE
                                           /\ UNCHANGED << mv, from, st, shown >>
                           ELSE /\ TRUE
                                /\ UNCHANGED << mv, from, st, shown >>
              /\ UNCHANGED << main, n, par, own, run, aborting, loc, at, sub, 
                              subFrom, subTo, holder, key, held, target, 
                              follow, strayShown, pageKey, msgs, selects, 
                              attaches, crashes, subs, pageStops, late, 
                              runLate, subLate, told, changes, clean, 
                              wrongHome, wrongStop, moved >>

MoveAnswer == /\ \E t \in {u \in Terms : mv[u] \in {"set", "refused", "error"} /\ key[u] <= n}:
                   LET won == mv[t] = "set" IN
                     IF ~On(t)
                        THEN /\ mv' = [mv EXCEPT ![t] = "no"]
                             /\ key' = [key EXCEPT ![t] = 0]
                             /\ from' = [from EXCEPT ![t] = 0]
                             /\ target' = [target EXCEPT ![t] = 0]
                             /\ UNCHANGED << st, held, follow, clean, moved >>
                        ELSE /\ IF mv[t] = "error" /\ Retry
                                   THEN /\ mv' = [mv EXCEPT ![t] = "asked"]
                                        /\ UNCHANGED << from, key, st, held, 
                                                        target, follow, clean, 
                                                        moved >>
                                   ELSE /\ mv' = [mv EXCEPT ![t] = "no"]
                                        /\ st' = [st EXCEPT ![t] = "idle"]
                                        /\ IF won
                                              THEN /\ moved' = TRUE
                                                   /\ clean' = clean \ {t}
                                                   /\ follow' = [follow EXCEPT ![t] = CASE Follow = "live" -> {}
                                                                                        [] Follow = "attach" -> follow[t] \cup {key[t]}
                                                                                        [] OTHER -> {held[t], key[t]}]
                                                   /\ held' = [held EXCEPT ![t] = key[t]]
                                              ELSE /\ TRUE
                                                   /\ UNCHANGED << held, 
                                                                   follow, 
                                                                   clean, 
                                                                   moved >>
                                        /\ key' = [key EXCEPT ![t] = 0]
                                        /\ from' = [from EXCEPT ![t] = 0]
                                        /\ target' = [target EXCEPT ![t] = 0]
              /\ UNCHANGED << main, n, par, own, run, aborting, loc, at, sub, 
                              subFrom, subTo, stop, stopOn, holder, shown, 
                              strayShown, pageKey, msgs, selects, attaches, 
                              crashes, subs, pageStops, late, runLate, subLate, 
                              told, changes, wrongHome, wrongStop >>

SeeMain == /\ \E t \in {u \in Terms : st[u] = "idle" /\ held[u] # main}:
                /\ st' = [st EXCEPT ![t] = "off"]
                /\ held' = [held EXCEPT ![t] = 0]
                /\ IF mv[t] = "no"
                      THEN /\ target' = [target EXCEPT ![t] = 0]
                      ELSE /\ TRUE
                           /\ UNCHANGED target
                /\ follow' = [follow EXCEPT ![t] = {}]
                /\ shown' = [shown EXCEPT ![t] = {}]
                /\ strayShown' = [strayShown EXCEPT ![t] = {}]
                /\ changes' = [changes EXCEPT ![t] = 0]
           /\ UNCHANGED << main, n, par, own, run, aborting, loc, at, sub, 
                           subFrom, subTo, stop, stopOn, holder, mv, from, key, 
                           pageKey, msgs, selects, attaches, crashes, subs, 
                           pageStops, late, runLate, subLate, told, clean, 
                           wrongHome, wrongStop, moved >>

PageSeesMain == /\ pageKey # main
                /\ pageKey' = main
                /\ UNCHANGED << main, n, par, own, run, aborting, loc, at, sub, 
                                subFrom, subTo, stop, stopOn, holder, mv, from, 
                                key, st, held, target, follow, shown, 
                                strayShown, msgs, selects, attaches, crashes, 
                                subs, pageStops, late, runLate, subLate, told, 
                                changes, clean, wrongHome, wrongStop, moved >>

Notice == /\ \E t \in {u \in Terms : On(u)}:
               \E m \in {k \in Msg : at[k] \in Fol(t)}:
                 \/ /\ loc[m] = "returned" /\ m \notin shown[t]
                    /\ shown' = [shown EXCEPT ![t] = shown[t] \cup {m}]
                    /\ UNCHANGED strayShown
                 \/ /\ loc[m] \in {"text", "queue"} /\ m \in late
                    /\ at[m] # held[t] /\ m \notin strayShown[t]
                    /\ strayShown' = [strayShown EXCEPT ![t] = strayShown[t] \cup {m}]
                    /\ shown' = shown
          /\ UNCHANGED << main, n, par, own, run, aborting, loc, at, sub, 
                          subFrom, subTo, stop, stopOn, holder, mv, from, key, 
                          st, held, target, follow, pageKey, msgs, selects, 
                          attaches, crashes, subs, pageStops, late, runLate, 
                          subLate, told, changes, clean, wrongHome, wrongStop, 
                          moved >>

Next == Send \/ Select \/ PageStop \/ PageTake \/ Attach \/ Exit \/ Cancel
           \/ Spawn \/ Crash \/ RunEnd \/ StopEmpty \/ StopRecord \/ MoveCheck
           \/ SetMain \/ LateFork \/ Report \/ StopAnswer \/ MoveAnswer
           \/ SeeMain \/ PageSeesMain \/ Notice

Spec == /\ Init /\ [][Next]_vars
        /\ WF_vars(RunEnd)
        /\ WF_vars(StopEmpty)
        /\ WF_vars(StopRecord)
        /\ WF_vars(MoveCheck)
        /\ WF_vars(SetMain)
        /\ WF_vars(LateFork)
        /\ WF_vars(Report)
        /\ WF_vars(StopAnswer)
        /\ WF_vars(MoveAnswer)
        /\ WF_vars(SeeMain)
        /\ WF_vars(PageSeesMain)
        /\ WF_vars(Notice)

\* END TRANSLATION

TypeOK ==
  /\ main \in Int /\ n \in Conv /\ key \in [Terms -> 0..MaxConv]
  /\ from \in [Terms -> 0..MaxConv]
  /\ par \in [Conv -> 0..MaxConv] /\ own \in [Conv -> BOOLEAN]
  /\ run \in [Conv -> BOOLEAN] /\ aborting \in [Conv -> BOOLEAN]
  /\ loc \in [Msg -> {"new", "queue", "text", "stop", "returned", "editor", "lost"}]
  /\ at \in [Msg -> 0..MaxConv] /\ holder \in [Msg -> Stops \cup {"none"}]
  /\ sub \in {"none", "busy", "report"}
  /\ stop \in [Stops -> {"no", "asked", "emptied", "done", "error"}]
  /\ mv \in [Terms -> {"no", "asked", "checked", "set", "refused", "error"}]
  /\ st \in [Terms -> {"off", "idle", "stop", "move"}]
  /\ held \in [Terms -> 0..MaxConv] /\ pageKey \in 1..MaxConv
  /\ follow \in [Terms -> SUBSET Conv] /\ shown \in [Terms -> SUBSET Msg]

MainExists == main \in 1..n
NoLoss     == \A m \in 1..msgs :
                loc[m] \in {"text", "queue", "stop", "returned", "editor"}
                \/ (loc[m] = "lost" /\ crashes > 0)
NoLossCore == \A m \in Msg : loc[m] # "lost"
OneChange  == \A t \in Terms : changes[t] <= 1
NoLeftRun  == \A c \in Conv : c # main /\ run[c] => runLate[c]
ReportHome == ~wrongHome
StopOnMain == ~wrongStop
SeenStrict == \A m \in Msg : Out(m) => m \in told \/ Followed(m)
Seen       == \A m \in Msg : Out(m) => m \in told \/ Followed(m)
                               \/ \A t \in Terms : ~On(t) \/ held[t] # main

HoldsMain == <>[](pageKey = main /\ \A t \in Terms : On(t) => held[t] = main)
MoveDone  == \A t \in Terms : [](t \in clean => <>(t \notin clean))
StrayNotice == \A t \in Terms, m \in Msg :
  [](On(t) /\ m \in late /\ at[m] # held[t] /\ loc[m] = "text"
       => <>(m \in strayShown[t] \/ ~On(t) \/ held[t] = at[m]))
ReturnNotice == \A t \in Terms, m \in Msg :
  [](Out(m) /\ On(t) => <>(m \in shown[t] \/ ~On(t) \/ ~Out(m)))

\* These must fail: each says that the model never does a thing.
NoMove   == ~moved
NoStray  == \A t \in Terms, m \in Msg : m \notin strayShown[t]
NoClean  == clean = {}
NoReturn == \A t \in Terms, m \in Msg : ~(Out(m) /\ m \in shown[t])
=============================================================================
