---- MODULE SubagentSend ----
(***************************************************************************)
(* Send messages to a running subagent (pi --mode rpc).                    *)
(*                                                                         *)
(* RULES                                                                   *)
(*  Honest (invariant): at the exit, the parent reports "ok" for a send    *)
(*    only if the child answered it, or an input handler handled it.       *)
(*    This also applies after a crash or a kill.                           *)
(*  NoSelfLoss (invariant): if the child did not crash and no run start    *)
(*    failed, the child answers each send that it accepted (queued or      *)
(*    started). The stdin close of the parent never aborts work.           *)
(*  Ends (liveness): the child always exits and the parent sees the exit.  *)
(*    Fairness: child, reader and sender are weakly fair. env is not fair. *)
(*  NeverDone (reach, must fail on the design): no send after the task     *)
(*    gets "done". If it passes, the design does nothing.                  *)
(*  TypeOK: value ranges only.                                             *)
(*                                                                         *)
(* ACTORS AND SHARED STATE                                                 *)
(*  sender (subagent_ctl send) -> stdin pipe -> child -> stdout pipe ->    *)
(*  reader (Runner: reads records, closes stdin, reports at the exit).     *)
(*  env: crash or kill at any time; one run that a child extension starts. *)
(*  Send 0 is the task. Each send is prompt{streamingBehavior:"steer"}.   *)
(*                                                                         *)
(* ONE ACTION = ONE AWAIT THAT CAN YIELD TO I/O (pi 1.10.0 dist)           *)
(*  C1 read a line: handleInputLine -> prompt() runs with no await to the  *)
(*     _isEmittingAgentSettled check (rpc-mode.js:614-650, 320;           *)
(*     agent-session.js:1740).                                             *)
(*  C2 await _preparePrompt (input handlers): handled, failed, queue if    *)
(*     streaming, else validate (1762-1769).                               *)
(*  C3 await _validateModelAndAuth: no await between the second            *)
(*     isStreaming check and _startRun setting the run active (1773-1785). *)
(*  Push: queue push and queue_update with no await (1939-1941); the       *)
(*     "queued" response follows after microtasks only (1837). A kill can *)
(*     come between the 2 pipe writes.                                     *)
(*  C4 await _prepareRun: "started" response, or a throw with no           *)
(*     agent_settled; the queue stays (1530-1548).                         *)
(*  C5 the run takes a queued message: queue_update at its message_start   *)
(*     (807-810).                                                          *)
(*  C6 the last queue check and isStreaming = FALSE have only microtasks   *)
(*     between them, so no stdin line comes in between (1564-1578, 757).   *)
(*  C7 await the agent_settled extension handlers, then write             *)
(*     agent_settled, then run the deferred prompts (758-772).             *)
(*  stdin EOF: shutdown -> dispose -> session.abort(), no wait for the run *)
(*     (rpc-mode.js:659, 587; agent-session-runtime.js:330). Transcript   *)
(*     a4: exit code 0 after the abort.                                    *)
(*  sendMessage(triggerTurn) starts a run with no prompt response          *)
(*     (2026-2032). It still sends agent_settled. If its _prepareRun       *)
(*     throws, nothing goes to stdout.                                     *)
(*  get_state: answered in the read step with no await, also during the    *)
(*     agent_settled emit; it has isStreaming (rpc-mode.js:365-380).       *)
(*     Each queue change writes queue_update with no await, so the last    *)
(*     queue_update before the answer is the queue at the answer.          *)
(*                                                                         *)
(* Variant (the reader):                                                   *)
(*   "design"       when no response is due, send get_state (on            *)
(*                  agent_settled, handled, failed, or a timer). On the    *)
(*                  answer "not streaming" with no response due: mark each *)
(*                  queued or started send that is not in the last         *)
(*                  queue_update as "done", and close stdin. At the exit,  *)
(*                  only "done" and "handled" are "ok".                    *)
(*   "old"          the earlier design: close on any record if no response *)
(*                  is due and the last run record is agent_settled;       *)
(*                  agent_settled marks the sends "done". No get_state.    *)
(*   "settled_only" close stdin on each agent_settled                      *)
(*   "need_settle"  the design, but send get_state only after             *)
(*                  agent_settled (no timer, not after handled or failed) *)
(*   "no_queue"     the design, but report queued or started sends as "ok" *)
(***************************************************************************)
EXTENDS Integers, Sequences

CONSTANTS Variant, MaxSends, AllowCrash, AllowStartFail, AllowCustomRun

Sends == 0..MaxSends
EOF == -1
CUSTOM == -2
PROBE == -3
Rec(k, s, d, q) == [k |-> k, s |-> s, d |-> d, q |-> q]
Settled == Rec("settled", -1, "none", {})
RespRec(s, d) == Rec("resp", s, d, {})
QueueRec(q) == Rec("queue", -1, "none", q)
StateRec(busy) == Rec("state", -1, IF busy THEN "busy" ELSE "idle", {})
Range(f) == {f[i] : i \in DOMAIN f}

(* --algorithm SubagentSend
variables
  stdin = <<0>>,      \* the task is the first prompt
  stdout = <<>>,
  \* child
  run = "idle",       \* idle | starting | running; isStreaming = (run # "idle")
  owner = 0,          \* the send that started the run, or CUSTOM
  emits = 0,          \* agent_settled emits in progress (C6 done, C7 not yet)
  pre = {},           \* sends in _preparePrompt
  val = {},           \* sends in _validateModelAndAuth
  queue = {},         \* steer queue
  inrun = {},         \* sends that the current run took
  deferred = <<>>,    \* prompts held during the agent_settled emit
  cst = [s \in Sends |-> "unseen"],
  alive = TRUE,
  \* environment
  crashed = FALSE,
  startFailed = FALSE,
  customLeft = IF AllowCustomRun THEN 1 ELSE 0,
  \* parent
  pst = [s \in Sends |-> IF s = 0 THEN "written" ELSE "none"],
  acc = {},           \* sends with a "queued" or "started" response
  pidle = TRUE,       \* the last run record was agent_settled
  lastQ = {},         \* the queue in the last queue_update
  probing = FALSE,    \* a get_state has no answer yet
  lastSettled = FALSE, \* need_settle: the last record was agent_settled
  closed = FALSE,
  exitSeen = FALSE,
  rep = [s \in Sends |-> "none"];  \* the final report

define
  Streaming == run # "idle"

  Outstanding(p) == {s \in Sends : p[s] = "written"}

  CloseNow(rec, p, idle) ==
    CASE Variant = "settled_only" -> rec.k = "settled"
      [] Variant = "old"          -> Outstanding(p) = {} /\ idle
      [] OTHER                    -> rec.k = "state" /\ rec.d = "idle" /\ Outstanding(p) = {}

  ProbeNow(p, settled) ==
    CASE Variant \in {"design", "no_queue"} -> Outstanding(p) = {}
      [] Variant = "need_settle"            -> Outstanding(p) = {} /\ settled
      [] OTHER                              -> FALSE

  Confirm(p, q) == [s \in Sends |-> IF p[s] \in {"queued", "started"} /\ s \notin q THEN "done" ELSE p[s]]

  Report(p) == [s \in Sends |->
    CASE p[s] \in {"done", "handled"}  -> "ok"
      [] p[s] \in {"queued", "started"} -> IF Variant = "no_queue" THEN "ok" ELSE "error"
      [] p[s] \in {"written", "failed"} -> "error"
      [] p[s] = "refused"               -> "refused"
      [] OTHER                          -> "none"]

  Lost(c) == [s \in Sends |->
    IF c[s] \in {"pre", "val", "queued", "starting", "inrun", "deferred"} THEN "lost" ELSE c[s]]

  TypeOK ==
    /\ run \in {"idle", "starting", "running"}
    /\ emits \in 0..(MaxSends + 2)
    /\ pre \subseteq Sends /\ val \subseteq Sends /\ queue \subseteq Sends /\ inrun \subseteq Sends
    /\ acc \subseteq Sends /\ lastQ \subseteq Sends /\ probing \in BOOLEAN /\ lastSettled \in BOOLEAN
    /\ cst \in [Sends -> {"unseen", "pre", "val", "queued", "starting", "inrun", "deferred",
                          "answered", "handled", "failed", "lost"}]
    /\ pst \in [Sends -> {"none", "written", "queued", "started", "handled", "failed", "done", "refused"}]
    /\ rep \in [Sends -> {"none", "ok", "error", "refused"}]

  Honest == exitSeen => \A s \in Sends : rep[s] = "ok" => cst[s] \in {"answered", "handled"}

  NoSelfLoss == (exitSeen /\ ~crashed /\ ~startFailed) => \A s \in acc : cst[s] = "answered"

  Ends == <>exitSeen

  NeverDone == \A s \in 1..MaxSends : pst[s] # "done"
end define;

\* Queue a send into the active run. A kill can come between the 2 writes.
macro Push(s) begin
  either
    stdout := stdout \o <<QueueRec(queue \cup {s}), RespRec(s, "queued")>>;
    queue := queue \cup {s}; cst[s] := "queued";
  or
    await AllowCrash;
    stdout := Append(stdout, QueueRec(queue \cup {s}));
    crashed := TRUE; alive := FALSE; cst := Lost([cst EXCEPT ![s] = "queued"]);
  end either;
end macro;

\* The child is 2 async chains with their own fairness: the stdin handler
\* (rpc) and the run loop (agent). If one fair process holds both, get_state
\* answers satisfy its fairness and a run never has to end.
fair process rpc = "rpc"
variables m = 0;
begin
C:
  while alive do
    either
      \* C1 read one stdin line
      await stdin # <<>>;
      m := Head(stdin); stdin := Tail(stdin);
      if m = EOF then
        cst := Lost(cst); alive := FALSE;
      elsif m = PROBE then
        stdout := Append(stdout, StateRec(Streaming));
      elsif emits > 0 then
        deferred := Append(deferred, m); cst[m] := "deferred";
      else
        pre := pre \cup {m}; cst[m] := "pre";
      end if;
    or
      \* C2 _preparePrompt returns
      with s \in pre do
        pre := pre \ {s};
        either
          cst[s] := "handled"; stdout := Append(stdout, RespRec(s, "handled"));
        or
          cst[s] := "failed"; stdout := Append(stdout, RespRec(s, "failed"));
        or
          if Streaming then
            Push(s);
          else
            val := val \cup {s}; cst[s] := "val";
          end if;
        end either;
      end with;
    or
      \* C3 _validateModelAndAuth returns
      with s \in val do
        val := val \ {s};
        either
          cst[s] := "failed"; stdout := Append(stdout, RespRec(s, "failed"));
        or
          if Streaming then
            Push(s);
          else
            run := "starting"; owner := s; cst[s] := "starting";
          end if;
        end either;
      end with;
    end either;
  end while;
end process;

fair process agent = "agent"
begin
A:
  while alive do
    either
      \* C4 _prepareRun returns or throws
      await run = "starting";
      either
        run := "running";
        if owner # CUSTOM then
          inrun := {owner}; cst[owner] := "inrun";
          stdout := Append(stdout, RespRec(owner, "started"));
        end if;
      or
        await AllowStartFail;
        run := "idle"; startFailed := TRUE;
        if owner # CUSTOM then
          cst[owner] := "failed"; stdout := Append(stdout, RespRec(owner, "failed"));
        end if;
      end either;
    or
      \* C5 the run takes one queued message
      await run = "running" /\ queue # {};
      with s \in queue do
        stdout := Append(stdout, QueueRec(queue \ {s}));
        queue := queue \ {s}; inrun := inrun \cup {s}; cst[s] := "inrun";
      end with;
    or
      \* C6 the last queue check is empty: isStreaming = FALSE, the emit starts
      await run = "running" /\ queue = {};
      cst := [s \in Sends |-> IF s \in inrun THEN "answered" ELSE cst[s]];
      inrun := {}; run := "idle"; emits := emits + 1;
    or
      \* C7 the extension handlers return: write agent_settled, start the deferred prompts
      await emits > 0;
      stdout := Append(stdout, Settled); emits := emits - 1;
      pre := pre \cup Range(deferred);
      cst := [s \in Sends |-> IF s \in Range(deferred) THEN "pre" ELSE cst[s]];
      deferred := <<>>;
    end either;
  end while;
end process;

\* Crash or kill at any time, or never. A child extension can start one run.
\* Not fair: fairness must not force a crash that ends a hang.
process env = "env"
begin
E:
  while alive do
    either
      await AllowCrash;
      crashed := TRUE; alive := FALSE; cst := Lost(cst);
    or
      await customLeft > 0 /\ run = "idle" /\ emits = 0;
      run := "starting"; owner := CUSTOM; customLeft := customLeft - 1;
    end either;
  end while;
end process;

fair process reader = "reader"
variables r = Settled;
begin
R:
  while ~exitSeen do
    either
      await stdout # <<>>;
      r := Head(stdout); stdout := Tail(stdout);
      if r.k = "resp" then
        pst[r.s] := r.d;
        if r.d \in {"queued", "started"} then acc := acc \cup {r.s}; end if;
        if r.d = "started" then pidle := FALSE; end if;
      elsif r.k = "queue" then
        lastQ := r.q;
      elsif r.k = "settled" then
        pidle := TRUE;
        if Variant = "old" then pst := Confirm(pst, lastQ); end if;
      else
        probing := FALSE;
        if r.d = "idle" /\ Outstanding(pst) = {} then pst := Confirm(pst, lastQ); end if;
      end if;
      lastSettled := r.k = "settled";
      if ~closed /\ CloseNow(r, pst, pidle) then
        stdin := Append(stdin, EOF); closed := TRUE;
      end if;
    or
      \* send get_state (code: on agent_settled, handled, failed, or a timer)
      await ~closed /\ ~probing /\ ProbeNow(pst, lastSettled);
      stdin := Append(stdin, PROBE); probing := TRUE; lastSettled := FALSE;
    or
      \* "close": stdout is drained and the child has exited
      await stdout = <<>> /\ ~alive;
      exitSeen := TRUE; rep := Report(pst);
    end either;
  end while;
end process;

fair process sender = "sender"
variables sent = 0;
begin
S:
  while sent < MaxSends do
    either
      sent := sent + 1;
      if closed \/ exitSeen then
        pst[sent] := "refused";
      else
        stdin := Append(stdin, sent); pst[sent] := "written";
      end if;
    or
      sent := MaxSends; \* the main agent sends no more
    end either;
  end while;
end process;

end algorithm *)
\* BEGIN TRANSLATION (chksum(pcal) = "991535ae" /\ chksum(tla) = "431bdb65")
VARIABLES pc, stdin, stdout, run, owner, emits, pre, val, queue, inrun, 
          deferred, cst, alive, crashed, startFailed, customLeft, pst, acc, 
          pidle, lastQ, probing, lastSettled, closed, exitSeen, rep

(* define statement *)
Streaming == run # "idle"

Outstanding(p) == {s \in Sends : p[s] = "written"}

CloseNow(rec, p, idle) ==
  CASE Variant = "settled_only" -> rec.k = "settled"
    [] Variant = "old"          -> Outstanding(p) = {} /\ idle
    [] OTHER                    -> rec.k = "state" /\ rec.d = "idle" /\ Outstanding(p) = {}

ProbeNow(p, settled) ==
  CASE Variant \in {"design", "no_queue"} -> Outstanding(p) = {}
    [] Variant = "need_settle"            -> Outstanding(p) = {} /\ settled
    [] OTHER                              -> FALSE

Confirm(p, q) == [s \in Sends |-> IF p[s] \in {"queued", "started"} /\ s \notin q THEN "done" ELSE p[s]]

Report(p) == [s \in Sends |->
  CASE p[s] \in {"done", "handled"}  -> "ok"
    [] p[s] \in {"queued", "started"} -> IF Variant = "no_queue" THEN "ok" ELSE "error"
    [] p[s] \in {"written", "failed"} -> "error"
    [] p[s] = "refused"               -> "refused"
    [] OTHER                          -> "none"]

Lost(c) == [s \in Sends |->
  IF c[s] \in {"pre", "val", "queued", "starting", "inrun", "deferred"} THEN "lost" ELSE c[s]]

TypeOK ==
  /\ run \in {"idle", "starting", "running"}
  /\ emits \in 0..(MaxSends + 2)
  /\ pre \subseteq Sends /\ val \subseteq Sends /\ queue \subseteq Sends /\ inrun \subseteq Sends
  /\ acc \subseteq Sends /\ lastQ \subseteq Sends /\ probing \in BOOLEAN /\ lastSettled \in BOOLEAN
  /\ cst \in [Sends -> {"unseen", "pre", "val", "queued", "starting", "inrun", "deferred",
                        "answered", "handled", "failed", "lost"}]
  /\ pst \in [Sends -> {"none", "written", "queued", "started", "handled", "failed", "done", "refused"}]
  /\ rep \in [Sends -> {"none", "ok", "error", "refused"}]

Honest == exitSeen => \A s \in Sends : rep[s] = "ok" => cst[s] \in {"answered", "handled"}

NoSelfLoss == (exitSeen /\ ~crashed /\ ~startFailed) => \A s \in acc : cst[s] = "answered"

Ends == <>exitSeen

NeverDone == \A s \in 1..MaxSends : pst[s] # "done"

VARIABLES m, r, sent

vars == << pc, stdin, stdout, run, owner, emits, pre, val, queue, inrun, 
           deferred, cst, alive, crashed, startFailed, customLeft, pst, acc, 
           pidle, lastQ, probing, lastSettled, closed, exitSeen, rep, m, r, 
           sent >>

ProcSet == {"rpc"} \cup {"agent"} \cup {"env"} \cup {"reader"} \cup {"sender"}

Init == (* Global variables *)
        /\ stdin = <<0>>
        /\ stdout = <<>>
        /\ run = "idle"
        /\ owner = 0
        /\ emits = 0
        /\ pre = {}
        /\ val = {}
        /\ queue = {}
        /\ inrun = {}
        /\ deferred = <<>>
        /\ cst = [s \in Sends |-> "unseen"]
        /\ alive = TRUE
        /\ crashed = FALSE
        /\ startFailed = FALSE
        /\ customLeft = IF AllowCustomRun THEN 1 ELSE 0
        /\ pst = [s \in Sends |-> IF s = 0 THEN "written" ELSE "none"]
        /\ acc = {}
        /\ pidle = TRUE
        /\ lastQ = {}
        /\ probing = FALSE
        /\ lastSettled = FALSE
        /\ closed = FALSE
        /\ exitSeen = FALSE
        /\ rep = [s \in Sends |-> "none"]
        (* Process rpc *)
        /\ m = 0
        (* Process reader *)
        /\ r = Settled
        (* Process sender *)
        /\ sent = 0
        /\ pc = [self \in ProcSet |-> CASE self = "rpc" -> "C"
                                        [] self = "agent" -> "A"
                                        [] self = "env" -> "E"
                                        [] self = "reader" -> "R"
                                        [] self = "sender" -> "S"]

C == /\ pc["rpc"] = "C"
     /\ IF alive
           THEN /\ \/ /\ stdin # <<>>
                      /\ m' = Head(stdin)
                      /\ stdin' = Tail(stdin)
                      /\ IF m' = EOF
                            THEN /\ cst' = Lost(cst)
                                 /\ alive' = FALSE
                                 /\ UNCHANGED << stdout, pre, deferred >>
                            ELSE /\ IF m' = PROBE
                                       THEN /\ stdout' = Append(stdout, StateRec(Streaming))
                                            /\ UNCHANGED << pre, deferred, cst >>
                                       ELSE /\ IF emits > 0
                                                  THEN /\ deferred' = Append(deferred, m')
                                                       /\ cst' = [cst EXCEPT ![m'] = "deferred"]
                                                       /\ pre' = pre
                                                  ELSE /\ pre' = (pre \cup {m'})
                                                       /\ cst' = [cst EXCEPT ![m'] = "pre"]
                                                       /\ UNCHANGED deferred
                                            /\ UNCHANGED stdout
                                 /\ alive' = alive
                      /\ UNCHANGED <<run, owner, val, queue, crashed>>
                   \/ /\ \E s \in pre:
                           /\ pre' = pre \ {s}
                           /\ \/ /\ cst' = [cst EXCEPT ![s] = "handled"]
                                 /\ stdout' = Append(stdout, RespRec(s, "handled"))
                                 /\ UNCHANGED <<val, queue, alive, crashed>>
                              \/ /\ cst' = [cst EXCEPT ![s] = "failed"]
                                 /\ stdout' = Append(stdout, RespRec(s, "failed"))
                                 /\ UNCHANGED <<val, queue, alive, crashed>>
                              \/ /\ IF Streaming
                                       THEN /\ \/ /\ stdout' = stdout \o <<QueueRec(queue \cup {s}), RespRec(s, "queued")>>
                                                  /\ queue' = (queue \cup {s})
                                                  /\ cst' = [cst EXCEPT ![s] = "queued"]
                                                  /\ UNCHANGED <<alive, crashed>>
                                               \/ /\ AllowCrash
                                                  /\ stdout' = Append(stdout, QueueRec(queue \cup {s}))
                                                  /\ crashed' = TRUE
                                                  /\ alive' = FALSE
                                                  /\ cst' = Lost([cst EXCEPT ![s] = "queued"])
                                                  /\ queue' = queue
                                            /\ val' = val
                                       ELSE /\ val' = (val \cup {s})
                                            /\ cst' = [cst EXCEPT ![s] = "val"]
                                            /\ UNCHANGED << stdout, queue, 
                                                            alive, crashed >>
                      /\ UNCHANGED <<stdin, run, owner, deferred, m>>
                   \/ /\ \E s \in val:
                           /\ val' = val \ {s}
                           /\ \/ /\ cst' = [cst EXCEPT ![s] = "failed"]
                                 /\ stdout' = Append(stdout, RespRec(s, "failed"))
                                 /\ UNCHANGED <<run, owner, queue, alive, crashed>>
                              \/ /\ IF Streaming
                                       THEN /\ \/ /\ stdout' = stdout \o <<QueueRec(queue \cup {s}), RespRec(s, "queued")>>
                                                  /\ queue' = (queue \cup {s})
                                                  /\ cst' = [cst EXCEPT ![s] = "queued"]
                                                  /\ UNCHANGED <<alive, crashed>>
                                               \/ /\ AllowCrash
                                                  /\ stdout' = Append(stdout, QueueRec(queue \cup {s}))
                                                  /\ crashed' = TRUE
                                                  /\ alive' = FALSE
                                                  /\ cst' = Lost([cst EXCEPT ![s] = "queued"])
                                                  /\ queue' = queue
                                            /\ UNCHANGED << run, owner >>
                                       ELSE /\ run' = "starting"
                                            /\ owner' = s
                                            /\ cst' = [cst EXCEPT ![s] = "starting"]
                                            /\ UNCHANGED << stdout, queue, 
                                                            alive, crashed >>
                      /\ UNCHANGED <<stdin, pre, deferred, m>>
                /\ pc' = [pc EXCEPT !["rpc"] = "C"]
           ELSE /\ pc' = [pc EXCEPT !["rpc"] = "Done"]
                /\ UNCHANGED << stdin, stdout, run, owner, pre, val, queue, 
                                deferred, cst, alive, crashed, m >>
     /\ UNCHANGED << emits, inrun, startFailed, customLeft, pst, acc, pidle, 
                     lastQ, probing, lastSettled, closed, exitSeen, rep, r, 
                     sent >>

rpc == C

A == /\ pc["agent"] = "A"
     /\ IF alive
           THEN /\ \/ /\ run = "starting"
                      /\ \/ /\ run' = "running"
                            /\ IF owner # CUSTOM
                                  THEN /\ inrun' = {owner}
                                       /\ cst' = [cst EXCEPT ![owner] = "inrun"]
                                       /\ stdout' = Append(stdout, RespRec(owner, "started"))
                                  ELSE /\ TRUE
                                       /\ UNCHANGED << stdout, inrun, cst >>
                            /\ UNCHANGED startFailed
                         \/ /\ AllowStartFail
                            /\ run' = "idle"
                            /\ startFailed' = TRUE
                            /\ IF owner # CUSTOM
                                  THEN /\ cst' = [cst EXCEPT ![owner] = "failed"]
                                       /\ stdout' = Append(stdout, RespRec(owner, "failed"))
                                  ELSE /\ TRUE
                                       /\ UNCHANGED << stdout, cst >>
                            /\ inrun' = inrun
                      /\ UNCHANGED <<emits, pre, queue, deferred>>
                   \/ /\ run = "running" /\ queue # {}
                      /\ \E s \in queue:
                           /\ stdout' = Append(stdout, QueueRec(queue \ {s}))
                           /\ queue' = queue \ {s}
                           /\ inrun' = (inrun \cup {s})
                           /\ cst' = [cst EXCEPT ![s] = "inrun"]
                      /\ UNCHANGED <<run, emits, pre, deferred, startFailed>>
                   \/ /\ run = "running" /\ queue = {}
                      /\ cst' = [s \in Sends |-> IF s \in inrun THEN "answered" ELSE cst[s]]
                      /\ inrun' = {}
                      /\ run' = "idle"
                      /\ emits' = emits + 1
                      /\ UNCHANGED <<stdout, pre, queue, deferred, startFailed>>
                   \/ /\ emits > 0
                      /\ stdout' = Append(stdout, Settled)
                      /\ emits' = emits - 1
                      /\ pre' = (pre \cup Range(deferred))
                      /\ cst' = [s \in Sends |-> IF s \in Range(deferred) THEN "pre" ELSE cst[s]]
                      /\ deferred' = <<>>
                      /\ UNCHANGED <<run, queue, inrun, startFailed>>
                /\ pc' = [pc EXCEPT !["agent"] = "A"]
           ELSE /\ pc' = [pc EXCEPT !["agent"] = "Done"]
                /\ UNCHANGED << stdout, run, emits, pre, queue, inrun, 
                                deferred, cst, startFailed >>
     /\ UNCHANGED << stdin, owner, val, alive, crashed, customLeft, pst, acc, 
                     pidle, lastQ, probing, lastSettled, closed, exitSeen, rep, 
                     m, r, sent >>

agent == A

E == /\ pc["env"] = "E"
     /\ IF alive
           THEN /\ \/ /\ AllowCrash
                      /\ crashed' = TRUE
                      /\ alive' = FALSE
                      /\ cst' = Lost(cst)
                      /\ UNCHANGED <<run, owner, customLeft>>
                   \/ /\ customLeft > 0 /\ run = "idle" /\ emits = 0
                      /\ run' = "starting"
                      /\ owner' = CUSTOM
                      /\ customLeft' = customLeft - 1
                      /\ UNCHANGED <<cst, alive, crashed>>
                /\ pc' = [pc EXCEPT !["env"] = "E"]
           ELSE /\ pc' = [pc EXCEPT !["env"] = "Done"]
                /\ UNCHANGED << run, owner, cst, alive, crashed, customLeft >>
     /\ UNCHANGED << stdin, stdout, emits, pre, val, queue, inrun, deferred, 
                     startFailed, pst, acc, pidle, lastQ, probing, lastSettled, 
                     closed, exitSeen, rep, m, r, sent >>

env == E

R == /\ pc["reader"] = "R"
     /\ IF ~exitSeen
           THEN /\ \/ /\ stdout # <<>>
                      /\ r' = Head(stdout)
                      /\ stdout' = Tail(stdout)
                      /\ IF r'.k = "resp"
                            THEN /\ pst' = [pst EXCEPT ![r'.s] = r'.d]
                                 /\ IF r'.d \in {"queued", "started"}
                                       THEN /\ acc' = (acc \cup {r'.s})
                                       ELSE /\ TRUE
                                            /\ acc' = acc
                                 /\ IF r'.d = "started"
                                       THEN /\ pidle' = FALSE
                                       ELSE /\ TRUE
                                            /\ pidle' = pidle
                                 /\ UNCHANGED << lastQ, probing >>
                            ELSE /\ IF r'.k = "queue"
                                       THEN /\ lastQ' = r'.q
                                            /\ UNCHANGED << pst, pidle, 
                                                            probing >>
                                       ELSE /\ IF r'.k = "settled"
                                                  THEN /\ pidle' = TRUE
                                                       /\ IF Variant = "old"
                                                             THEN /\ pst' = Confirm(pst, lastQ)
                                                             ELSE /\ TRUE
                                                                  /\ pst' = pst
                                                       /\ UNCHANGED probing
                                                  ELSE /\ probing' = FALSE
                                                       /\ IF r'.d = "idle" /\ Outstanding(pst) = {}
                                                             THEN /\ pst' = Confirm(pst, lastQ)
                                                             ELSE /\ TRUE
                                                                  /\ pst' = pst
                                                       /\ pidle' = pidle
                                            /\ lastQ' = lastQ
                                 /\ acc' = acc
                      /\ lastSettled' = (r'.k = "settled")
                      /\ IF ~closed /\ CloseNow(r', pst', pidle')
                            THEN /\ stdin' = Append(stdin, EOF)
                                 /\ closed' = TRUE
                            ELSE /\ TRUE
                                 /\ UNCHANGED << stdin, closed >>
                      /\ UNCHANGED <<exitSeen, rep>>
                   \/ /\ ~closed /\ ~probing /\ ProbeNow(pst, lastSettled)
                      /\ stdin' = Append(stdin, PROBE)
                      /\ probing' = TRUE
                      /\ lastSettled' = FALSE
                      /\ UNCHANGED <<stdout, pst, acc, pidle, lastQ, closed, exitSeen, rep, r>>
                   \/ /\ stdout = <<>> /\ ~alive
                      /\ exitSeen' = TRUE
                      /\ rep' = Report(pst)
                      /\ UNCHANGED <<stdin, stdout, pst, acc, pidle, lastQ, probing, lastSettled, closed, r>>
                /\ pc' = [pc EXCEPT !["reader"] = "R"]
           ELSE /\ pc' = [pc EXCEPT !["reader"] = "Done"]
                /\ UNCHANGED << stdin, stdout, pst, acc, pidle, lastQ, probing, 
                                lastSettled, closed, exitSeen, rep, r >>
     /\ UNCHANGED << run, owner, emits, pre, val, queue, inrun, deferred, cst, 
                     alive, crashed, startFailed, customLeft, m, sent >>

reader == R

S == /\ pc["sender"] = "S"
     /\ IF sent < MaxSends
           THEN /\ \/ /\ sent' = sent + 1
                      /\ IF closed \/ exitSeen
                            THEN /\ pst' = [pst EXCEPT ![sent'] = "refused"]
                                 /\ stdin' = stdin
                            ELSE /\ stdin' = Append(stdin, sent')
                                 /\ pst' = [pst EXCEPT ![sent'] = "written"]
                   \/ /\ sent' = MaxSends
                      /\ UNCHANGED <<stdin, pst>>
                /\ pc' = [pc EXCEPT !["sender"] = "S"]
           ELSE /\ pc' = [pc EXCEPT !["sender"] = "Done"]
                /\ UNCHANGED << stdin, pst, sent >>
     /\ UNCHANGED << stdout, run, owner, emits, pre, val, queue, inrun, 
                     deferred, cst, alive, crashed, startFailed, customLeft, 
                     acc, pidle, lastQ, probing, lastSettled, closed, exitSeen, 
                     rep, m, r >>

sender == S

(* Allow infinite stuttering to prevent deadlock on termination. *)
Terminating == /\ \A self \in ProcSet: pc[self] = "Done"
               /\ UNCHANGED vars

Next == rpc \/ agent \/ env \/ reader \/ sender
           \/ Terminating

Spec == /\ Init /\ [][Next]_vars
        /\ WF_vars(rpc)
        /\ WF_vars(agent)
        /\ WF_vars(reader)
        /\ WF_vars(sender)

Termination == <>(\A self \in ProcSet: pc[self] = "Done")

\* END TRANSLATION 
====
