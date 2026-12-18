---- MODULE SubagentSend ----
(***************************************************************************)
(* Design model: send a message to a running subagent (pi --mode rpc).    *)
(*                                                                         *)
(* Actors: sender (subagent_ctl send), child (pi rpc), reader (Runner      *)
(* stdout reader, which also closes stdin). Shared: the stdin and stdout  *)
(* pipes. Send 0 is the task. Every send is prompt{streamingBehavior:steer}*)
(*                                                                         *)
(* Facts from pi 1.10.0 dist (verify on pi updates):                       *)
(*  - prompt(): the isStreaming check and the queue push run with no await *)
(*    between (agent-session.js:1767-1781, 1939-1949).                     *)
(*  - The run checks the queue, then sets isStreaming false with no await  *)
(*    between when no agent_before_settle handler exists (1564-1578, 757).*)
(*  - A prompt during the agent_settled emit is deferred and runs after    *)
(*    it (1740-1742, 767-772): its response comes after that settled.      *)
(*  - _startRun sets isStreaming before _prepareRun; the "started"         *)
(*    response comes after it (1530-1548). If _prepareRun throws, no       *)
(*    agent_settled is sent and the queue stays (1536-1542).               *)
(*  - stdin EOF: shutdown -> dispose -> session.abort() (rpc-mode.js:659,  *)
(*    587; agent-session-runtime.js:330). It does not wait for the run.    *)
(*  - A prompt can be "handled" (input handler) or "failed"; then no       *)
(*    agent_settled follows (docs/rpc.md, run lifecycle).                  *)
(*  - queue_update carries the full queue. pi sends it on a push, before   *)
(*    the "queued" response (1940-1941), and when a run takes a message, *)
(*    at its message_start (807-810). It holds texts: each send needs a    *)
(*    unique text, so the parent can map a text to a send.                 *)
(*                                                                         *)
(* Variant (the close rule of the reader):                                 *)
(*   "settled_only" close stdin on each agent_settled                      *)
(*   "need_settle"  close on agent_settled, if no response is due and idle *)
(*   "no_queue"     close on any record, if no response is due and idle    *)
(*   "design"       as no_queue; at the exit, a send still in the last     *)
(*                  queue_update is an error, not "queued"                *)
(***************************************************************************)
EXTENDS Integers, Sequences

CONSTANTS Variant, MaxSends, AllowCrash, AllowStartFail

Sends == 0..MaxSends
EOF == -1
Settled == [k |-> "settled", s |-> -1, d |-> "none", q |-> {}]
RespRec(s, d) == [k |-> "resp", s |-> s, d |-> d, q |-> {}]
QueueRec(q) == [k |-> "queue", s |-> -1, d |-> "none", q |-> q]

(* --algorithm SubagentSend
variables
  stdin = <<0>>,      \* the task is the first prompt
  stdout = <<>>,
  run = "idle",       \* child: idle | starting | running | settling
  starter = 0,        \* the prompt that starts the run
  queue = {},         \* steer queue of the child
  inrun = {},         \* sends that the current run took
  deferred = <<>>,    \* prompts held during the settled emit
  cst = [s \in Sends |-> "unseen"],  \* child view of each send
  alive = TRUE,
  crashed = FALSE,    \* crash or kill: the result is reported as failed
  pst = [s \in Sends |-> IF s = 0 THEN "written" ELSE "none"],  \* parent view
  pidle = TRUE,       \* parent: the last run record was agent_settled
  closed = FALSE,     \* parent closed stdin
  exitSeen = FALSE,   \* parent got the child "close" event
  lastQ = {};         \* parent: the queue in the last queue_update

define
  Outstanding(p) == {s \in Sends : p[s] = "written"}

  CloseNow(rec, p, idle) ==
    CASE Variant = "settled_only" -> rec.k = "settled"
      [] Variant = "need_settle"  -> rec.k = "settled" /\ Outstanding(p) = {} /\ idle
      [] Variant \in {"no_queue", "design"} -> Outstanding(p) = {} /\ idle

  \* At the exit: no answer comes for a send that is still written, or still in the queue.
  Undelivered(s, p, q) == p[s] = "written" \/ (Variant = "design" /\ p[s] = "queued" /\ s \in q)

  Lost(c) == [s \in Sends |-> IF c[s] \in {"starting", "queued", "inrun", "deferred"} THEN "lost" ELSE c[s]]

  TypeOK ==
    /\ run \in {"idle", "starting", "running", "settling"}
    /\ queue \subseteq Sends /\ inrun \subseteq Sends /\ lastQ \subseteq Sends
    /\ cst \in [Sends -> {"unseen", "starting", "queued", "inrun", "deferred", "answered", "handled", "failed", "lost"}]
    /\ pst \in [Sends -> {"none", "written", "queued", "started", "handled", "failed", "refused", "error"}]

  \* A send that the child accepted (queued or started) gets its answer,
  \* unless the child crashed or was killed (then the result is an error).
  NoSilentLoss ==
    (exitSeen /\ ~crashed) => \A s \in Sends : pst[s] \in {"queued", "started"} => cst[s] = "answered"

  \* The parent reports each written send: no send waits for ever.
  AllReported == exitSeen => \A s \in Sends : pst[s] # "written"

  \* The child always exits and the parent sees it (no hang).
  Ends == <>exitSeen
end define;

\* The child handles a prompt while not streaming.
macro Idle(m) begin
  either
    run := "starting"; starter := m; cst[m] := "starting";
  or
    cst[m] := "failed"; stdout := Append(stdout, RespRec(m, "failed"));
  or
    cst[m] := "handled"; stdout := Append(stdout, RespRec(m, "handled"));
  end either;
end macro;

fair process child = "child"
variables m = 0;
begin
C:
  while alive do
    either
      \* read one stdin record
      await stdin # <<>>;
      m := Head(stdin); stdin := Tail(stdin);
      if m = EOF then
        cst := Lost(cst); alive := FALSE;
      elsif run \in {"starting", "running"} then
        either
          queue := queue \cup {m}; cst[m] := "queued";
          stdout := stdout \o <<QueueRec(queue), RespRec(m, "queued")>>;
        or
          cst[m] := "handled"; stdout := Append(stdout, RespRec(m, "handled"));
        or
          cst[m] := "failed"; stdout := Append(stdout, RespRec(m, "failed"));
        end either;
      elsif run = "settling" then
        deferred := Append(deferred, m); cst[m] := "deferred";
      else
        Idle(m);
      end if;
    or
      \* deferred prompts run after the settled emit
      await run = "idle" /\ deferred # <<>>;
      m := Head(deferred); deferred := Tail(deferred);
      Idle(m);
    or
      \* _prepareRun ends
      await run = "starting";
      either
        run := "running"; inrun := {starter}; cst[starter] := "inrun";
        stdout := Append(stdout, RespRec(starter, "started"));
      or
        await AllowStartFail;
        run := "idle"; cst[starter] := "failed";
        stdout := Append(stdout, RespRec(starter, "failed"));
      end either;
    or
      \* the run takes the queue, or settles when the queue is empty
      await run = "running";
      if queue # {} then
        cst := [s \in Sends |-> IF s \in queue THEN "inrun" ELSE cst[s]];
        inrun := inrun \cup queue; queue := {};
        stdout := Append(stdout, QueueRec({}));
      else
        cst := [s \in Sends |-> IF s \in inrun THEN "answered" ELSE cst[s]];
        inrun := {}; run := "settling";
      end if;
    or
      await run = "settling";
      stdout := Append(stdout, Settled); run := "idle";
    end either;
  end while;
end process;

\* Crash or kill: can come at any time, or never. Not fair, so that
\* fairness does not force a crash that ends a hang.
process env = "env"
begin
E:
  await AllowCrash /\ alive;
  crashed := TRUE; cst := Lost(cst); alive := FALSE;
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
        if r.d = "started" then pidle := FALSE; end if;
      elsif r.k = "queue" then
        lastQ := r.q;
      else
        pidle := TRUE;
      end if;
      if ~closed /\ CloseNow(r, pst, pidle) then
        stdin := Append(stdin, EOF); closed := TRUE;
      end if;
    or
      \* "close": stdout is drained and the child has exited
      await stdout = <<>> /\ ~alive;
      exitSeen := TRUE;
      pst := [s \in Sends |-> IF Undelivered(s, pst, lastQ) THEN "error" ELSE pst[s]];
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
\* BEGIN TRANSLATION (chksum(pcal) = "1a86d6f9" /\ chksum(tla) = "973b066d")
VARIABLES pc, stdin, stdout, run, starter, queue, inrun, deferred, cst, alive, 
          crashed, pst, pidle, closed, exitSeen, lastQ

(* define statement *)
Outstanding(p) == {s \in Sends : p[s] = "written"}

CloseNow(rec, p, idle) ==
  CASE Variant = "settled_only" -> rec.k = "settled"
    [] Variant = "need_settle"  -> rec.k = "settled" /\ Outstanding(p) = {} /\ idle
    [] Variant \in {"no_queue", "design"} -> Outstanding(p) = {} /\ idle


Undelivered(s, p, q) == p[s] = "written" \/ (Variant = "design" /\ p[s] = "queued" /\ s \in q)

Lost(c) == [s \in Sends |-> IF c[s] \in {"starting", "queued", "inrun", "deferred"} THEN "lost" ELSE c[s]]

TypeOK ==
  /\ run \in {"idle", "starting", "running", "settling"}
  /\ queue \subseteq Sends /\ inrun \subseteq Sends /\ lastQ \subseteq Sends
  /\ cst \in [Sends -> {"unseen", "starting", "queued", "inrun", "deferred", "answered", "handled", "failed", "lost"}]
  /\ pst \in [Sends -> {"none", "written", "queued", "started", "handled", "failed", "refused", "error"}]



NoSilentLoss ==
  (exitSeen /\ ~crashed) => \A s \in Sends : pst[s] \in {"queued", "started"} => cst[s] = "answered"


AllReported == exitSeen => \A s \in Sends : pst[s] # "written"


Ends == <>exitSeen

VARIABLES m, r, sent

vars == << pc, stdin, stdout, run, starter, queue, inrun, deferred, cst, 
           alive, crashed, pst, pidle, closed, exitSeen, lastQ, m, r, sent >>

ProcSet == {"child"} \cup {"env"} \cup {"reader"} \cup {"sender"}

Init == (* Global variables *)
        /\ stdin = <<0>>
        /\ stdout = <<>>
        /\ run = "idle"
        /\ starter = 0
        /\ queue = {}
        /\ inrun = {}
        /\ deferred = <<>>
        /\ cst = [s \in Sends |-> "unseen"]
        /\ alive = TRUE
        /\ crashed = FALSE
        /\ pst = [s \in Sends |-> IF s = 0 THEN "written" ELSE "none"]
        /\ pidle = TRUE
        /\ closed = FALSE
        /\ exitSeen = FALSE
        /\ lastQ = {}
        (* Process child *)
        /\ m = 0
        (* Process reader *)
        /\ r = Settled
        (* Process sender *)
        /\ sent = 0
        /\ pc = [self \in ProcSet |-> CASE self = "child" -> "C"
                                        [] self = "env" -> "E"
                                        [] self = "reader" -> "R"
                                        [] self = "sender" -> "S"]

C == /\ pc["child"] = "C"
     /\ IF alive
           THEN /\ \/ /\ stdin # <<>>
                      /\ m' = Head(stdin)
                      /\ stdin' = Tail(stdin)
                      /\ IF m' = EOF
                            THEN /\ cst' = Lost(cst)
                                 /\ alive' = FALSE
                                 /\ UNCHANGED << stdout, run, starter, queue, 
                                                 deferred >>
                            ELSE /\ IF run \in {"starting", "running"}
                                       THEN /\ \/ /\ queue' = (queue \cup {m'})
                                                  /\ cst' = [cst EXCEPT ![m'] = "queued"]
                                                  /\ stdout' = stdout \o <<QueueRec(queue'), RespRec(m', "queued")>>
                                               \/ /\ cst' = [cst EXCEPT ![m'] = "handled"]
                                                  /\ stdout' = Append(stdout, RespRec(m', "handled"))
                                                  /\ queue' = queue
                                               \/ /\ cst' = [cst EXCEPT ![m'] = "failed"]
                                                  /\ stdout' = Append(stdout, RespRec(m', "failed"))
                                                  /\ queue' = queue
                                            /\ UNCHANGED << run, starter, 
                                                            deferred >>
                                       ELSE /\ IF run = "settling"
                                                  THEN /\ deferred' = Append(deferred, m')
                                                       /\ cst' = [cst EXCEPT ![m'] = "deferred"]
                                                       /\ UNCHANGED << stdout, 
                                                                       run, 
                                                                       starter >>
                                                  ELSE /\ \/ /\ run' = "starting"
                                                             /\ starter' = m'
                                                             /\ cst' = [cst EXCEPT ![m'] = "starting"]
                                                             /\ UNCHANGED stdout
                                                          \/ /\ cst' = [cst EXCEPT ![m'] = "failed"]
                                                             /\ stdout' = Append(stdout, RespRec(m', "failed"))
                                                             /\ UNCHANGED <<run, starter>>
                                                          \/ /\ cst' = [cst EXCEPT ![m'] = "handled"]
                                                             /\ stdout' = Append(stdout, RespRec(m', "handled"))
                                                             /\ UNCHANGED <<run, starter>>
                                                       /\ UNCHANGED deferred
                                            /\ queue' = queue
                                 /\ alive' = alive
                      /\ inrun' = inrun
                   \/ /\ run = "idle" /\ deferred # <<>>
                      /\ m' = Head(deferred)
                      /\ deferred' = Tail(deferred)
                      /\ \/ /\ run' = "starting"
                            /\ starter' = m'
                            /\ cst' = [cst EXCEPT ![m'] = "starting"]
                            /\ UNCHANGED stdout
                         \/ /\ cst' = [cst EXCEPT ![m'] = "failed"]
                            /\ stdout' = Append(stdout, RespRec(m', "failed"))
                            /\ UNCHANGED <<run, starter>>
                         \/ /\ cst' = [cst EXCEPT ![m'] = "handled"]
                            /\ stdout' = Append(stdout, RespRec(m', "handled"))
                            /\ UNCHANGED <<run, starter>>
                      /\ UNCHANGED <<stdin, queue, inrun, alive>>
                   \/ /\ run = "starting"
                      /\ \/ /\ run' = "running"
                            /\ inrun' = {starter}
                            /\ cst' = [cst EXCEPT ![starter] = "inrun"]
                            /\ stdout' = Append(stdout, RespRec(starter, "started"))
                         \/ /\ AllowStartFail
                            /\ run' = "idle"
                            /\ cst' = [cst EXCEPT ![starter] = "failed"]
                            /\ stdout' = Append(stdout, RespRec(starter, "failed"))
                            /\ inrun' = inrun
                      /\ UNCHANGED <<stdin, starter, queue, deferred, alive, m>>
                   \/ /\ run = "running"
                      /\ IF queue # {}
                            THEN /\ cst' = [s \in Sends |-> IF s \in queue THEN "inrun" ELSE cst[s]]
                                 /\ inrun' = (inrun \cup queue)
                                 /\ queue' = {}
                                 /\ stdout' = Append(stdout, QueueRec({}))
                                 /\ run' = run
                            ELSE /\ cst' = [s \in Sends |-> IF s \in inrun THEN "answered" ELSE cst[s]]
                                 /\ inrun' = {}
                                 /\ run' = "settling"
                                 /\ UNCHANGED << stdout, queue >>
                      /\ UNCHANGED <<stdin, starter, deferred, alive, m>>
                   \/ /\ run = "settling"
                      /\ stdout' = Append(stdout, Settled)
                      /\ run' = "idle"
                      /\ UNCHANGED <<stdin, starter, queue, inrun, deferred, cst, alive, m>>
                /\ pc' = [pc EXCEPT !["child"] = "C"]
           ELSE /\ pc' = [pc EXCEPT !["child"] = "Done"]
                /\ UNCHANGED << stdin, stdout, run, starter, queue, inrun, 
                                deferred, cst, alive, m >>
     /\ UNCHANGED << crashed, pst, pidle, closed, exitSeen, lastQ, r, sent >>

child == C

E == /\ pc["env"] = "E"
     /\ AllowCrash /\ alive
     /\ crashed' = TRUE
     /\ cst' = Lost(cst)
     /\ alive' = FALSE
     /\ pc' = [pc EXCEPT !["env"] = "Done"]
     /\ UNCHANGED << stdin, stdout, run, starter, queue, inrun, deferred, pst, 
                     pidle, closed, exitSeen, lastQ, m, r, sent >>

env == E

R == /\ pc["reader"] = "R"
     /\ IF ~exitSeen
           THEN /\ \/ /\ stdout # <<>>
                      /\ r' = Head(stdout)
                      /\ stdout' = Tail(stdout)
                      /\ IF r'.k = "resp"
                            THEN /\ pst' = [pst EXCEPT ![r'.s] = r'.d]
                                 /\ IF r'.d = "started"
                                       THEN /\ pidle' = FALSE
                                       ELSE /\ TRUE
                                            /\ pidle' = pidle
                                 /\ lastQ' = lastQ
                            ELSE /\ IF r'.k = "queue"
                                       THEN /\ lastQ' = r'.q
                                            /\ pidle' = pidle
                                       ELSE /\ pidle' = TRUE
                                            /\ lastQ' = lastQ
                                 /\ pst' = pst
                      /\ IF ~closed /\ CloseNow(r', pst', pidle')
                            THEN /\ stdin' = Append(stdin, EOF)
                                 /\ closed' = TRUE
                            ELSE /\ TRUE
                                 /\ UNCHANGED << stdin, closed >>
                      /\ UNCHANGED exitSeen
                   \/ /\ stdout = <<>> /\ ~alive
                      /\ exitSeen' = TRUE
                      /\ pst' = [s \in Sends |-> IF Undelivered(s, pst, lastQ) THEN "error" ELSE pst[s]]
                      /\ UNCHANGED <<stdin, stdout, pidle, closed, lastQ, r>>
                /\ pc' = [pc EXCEPT !["reader"] = "R"]
           ELSE /\ pc' = [pc EXCEPT !["reader"] = "Done"]
                /\ UNCHANGED << stdin, stdout, pst, pidle, closed, exitSeen, 
                                lastQ, r >>
     /\ UNCHANGED << run, starter, queue, inrun, deferred, cst, alive, crashed, 
                     m, sent >>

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
     /\ UNCHANGED << stdout, run, starter, queue, inrun, deferred, cst, alive, 
                     crashed, pidle, closed, exitSeen, lastQ, m, r >>

sender == S

(* Allow infinite stuttering to prevent deadlock on termination. *)
Terminating == /\ \A self \in ProcSet: pc[self] = "Done"
               /\ UNCHANGED vars

Next == child \/ env \/ reader \/ sender
           \/ Terminating

Spec == /\ Init /\ [][Next]_vars
        /\ WF_vars(child)
        /\ WF_vars(reader)
        /\ WF_vars(sender)

Termination == <>(\A self \in ProcSet: pc[self] = "Done")

\* END TRANSLATION 
====
