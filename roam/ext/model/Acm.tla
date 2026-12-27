---- MODULE Acm ----
(***************************************************************************)
(* The pins, the slide and the automatic prune of `acm` on Pi Roam 1.11.0. *)
(*                                                                         *)
(*   user ---message, Stop, /tree--> inbox --boundary--> history           *)
(*   run  ---acm_slide (write)-----> inbox                  |              *)
(*   Roam ---compaction (write)----> inbox                  v              *)
(*   run  ---acm_pin (data)---> history --> view(history) --> request      *)
(*   hooks --ask (steer)-> inbox                                           *)
(*                                                                         *)
(* 1 action = 1 await. 2 awaits are 1 action only where no other actor can *)
(* change what they read. The history is a sequence; an id is its index.   *)
(*                                                                         *)
(* Facts of the code, pi-durable/dist/harness (verify after an update):    *)
(*  - inbox.js:48-86: a boundary places all writes, then the inputs, each  *)
(*    in id order. A write with `head` below the present head is dropped;  *)
(*    an equal head lands. Roam sets both queue modes to "all".            *)
(*  - submissions.js:174: a known requestId writes nothing, also when Stop *)
(*    withdrew the first one. Each conversation has its own ids.           *)
(*  - submissions.js:190: an entry with only `data` lands at once, but it  *)
(*    waits if a reset waits (no actor here sends such a reset).           *)
(*  - generation.js:1060: the reset of a handoff lands before the queue.   *)
(*  - generation.js:948: onYield continues only if no input waits.         *)
(*  - generation.js:652: afterResponse runs before the answer is stored.   *)
(*  - generation.js:127: after a crash the request is made again.          *)
(*  - tool.js:140: after a crash a tool does not run again; its result is  *)
(*    "interrupted". A write that it sent before stays.                    *)
(*  - scheduler.js:473: Stop withdraws inputs, and keeps writes. The run   *)
(*    ends without a boundary.                                             *)
(*  - compaction.js:399: a blocking compaction appends its summary itself. *)
(*    Another one sends a write, so it can come late.                      *)
(*  - context.js:82: only the newest head marker is in the context.        *)
(*  - roam/tree/worker.ts: a move makes a new conversation. It needs an    *)
(*    idle session and an empty queue.                                     *)
(*                                                                         *)
(* Rules                                                                   *)
(*  PinVisible  - each request shows each live pin 1 time.                 *)
(*  PinExact    - a pin shows a message of this branch, no head marker of  *)
(*                acm.                                                     *)
(*  PairOK      - no result without its call in a request.                 *)
(*  GateOrder   - with an open ask, a slide has a map and a pin.           *)
(*  KeepCurrent - each request has the newest human question 1 time. A     *)
(*                slide keeps the round before it. No head moves back.     *)
(*  SummaryKept - a summary or a handoff of Roam that a slide replaced     *)
(*                is in each request 1 time.                               *)
(*  TrueReport  - no request shows a false text about a slide.             *)
(*  OnePrune    - 1 ask at most for each `key`.                            *)
(*  AskBound    - asks of 1 question <= 1 + its cuts that helped, of acm   *)
(*                or of Roam.                                              *)
(*  Lands       - a requested slide lands, or a request tells the model,   *)
(*                or the result left the context.                          *)
(*  Asks        - above the limit, each new `key` gets its ask. A stopped  *)
(*                or failed session waits for the user.                    *)
(*  Compacts    - at Roam's own limit, its compaction lands.               *)
(*                                                                         *)
(* Choices: the design [D], a rule of its first version that failed [F],   *)
(* a bug [B]. Acm-design* has each [D]. Each Acm-fault* and Acm-bug* has 1 *)
(* other choice, so it shows why the design has the [D].                   *)
(*  Pins    "hook"      [D] the view adds them                             *)
(*          "slide"     [B] their text is in the slide entry               *)
(*  Say     "requested" [D]   "slid" [B] the result of acm_slide           *)
(*  Arm     "entries"   [D]   "memory" [B] where "asked" is                *)
(*  Answer  "real"      [D] an answer that Stop or an error cut is none    *)
(*          "any"       [B] it counts, with its usage of 0                 *)
(*  Block   FALSE       [D]   TRUE [B] beforeCompact declines              *)
(*  Key     "cut"       [D] each cut that helped hides the question        *)
(*          "good"      [F] only a slide that helped: no ask after Roam's  *)
(*                      compaction                                         *)
(*          "largest"   [F] a newer slide always hides it                  *)
(*          "each"      [B] the same, without the test of its first answer *)
(*  Drop    "now"       [D] each request has the dropped text              *)
(*          "later"     [F] the dropped text needs a later answer          *)
(*  DropOf  "requested" [D] only a "requested" result can be dropped       *)
(*          "all"       [F] each acm_slide result without an entry         *)
(*  Once    "seen"      [D] the rest or the head marker hides a pin        *)
(*          "rest"      [F] only the rest hides it                         *)
(*  Keep    "view"      [D] the view carries the question and the summary  *)
(*          "tool"      [F] acm_slide pins them                            *)
(*                                                                         *)
(* Not in the model: /fork, acm_clear, subagents, follow-up messages, the  *)
(* real windows and sizes, the order and the bytes of the request.         *)
(***************************************************************************)
EXTENDS Integers, Sequences, FiniteSets
CONSTANTS Pins, Say, Arm, Answer, Block, Key, Drop, DropOf, Once, Keep,
          Rounds,                                          \* names of RoundOf
          Says,                                            \* kinds of a message: "human", "typed"
          MaxRounds, MaxAsk, MaxPin, MaxComp, MaxStop, MaxCrash, MaxErr, MaxMove,
          MaxEnv                                           \* all of Comp, Stop, Crash, Err, Move

RoundOf(r) == CASE r = "work"   -> <<"work">>
                [] r = "pin"    -> <<"pin">>
                [] r = "unpin"  -> <<"unpin">>
                [] r = "slide"  -> <<"slide">>
                [] r = "hand"   -> <<"hand">>
                [] r = "prune"  -> <<"map", "pin", "slide">>
                [] r = "pinned" -> <<"pin", "slide">>
                [] r = "twice"  -> <<"slide", "slide">>
                [] r = "drop"   -> <<"slide", "unpin">>
                [] r = "both"   -> <<"slide", "hand">>

\* k kind, n number, c call, m text, s ids
E(k, n, c, m, s) == [k |-> k, n |-> n, c |-> c, m |-> m, s |-> s]
Human == E("human", 0, 0, "", {})
Asked(key) == E("ask", key, 0, "", {})   \* n = its key
\* answer: n calls, m usage, c = 1 if Stop, an error or a crash cut it.  result: c call, m text.
\* typed: the message "/acm-prune".  pin: s ids, m "model" or "auto".  unpin: s ids.
\* slide, comp, hand: n = head.  slide: c call, s the pins in its text.

Max(S) == CHOOSE x \in S : \A y \in S : y <= x
Min(S) == CHOOSE x \in S : \A y \in S : x <= y
Newest(S) == IF S = {} THEN 0 ELSE Max(S)
Of(h, K) == {i \in DOMAIN h : h[i].k \in K}
\* The oldest and the newest place are sufficient: only the order of 2 cuts counts.
Ends(S) == IF S = {} THEN {} ELSE {Min(S), Max(S)}

\* ---- Roam: the context ----
Heads == {"slide", "comp", "hand"}
Marker(h) == Newest(Of(h, Heads))
Start(h) == IF Marker(h) = 0 THEN 1 ELSE h[Marker(h)].n
\* An answer that was cut is stored, but Roam never sends it.
Rest(h) == {i \in Of(h, {"human", "typed", "ask", "answer", "result"}) : i >= Start(h) /\ (h[i].k = "answer" => h[i].c = 0)}
Visible(h) == Rest(h) \cup (IF Marker(h) = 0 THEN {} ELSE {Marker(h)})
Inputs == {"human", "typed", "ask"}
\* A place where a round starts, with something before it that leaves.
Cuts(h) == {i \in Rest(h) : h[i].k \in Inputs \cup {"answer"} /\ \E j \in Rest(h) : j < i}

\* Where acm_slide can cut. After a handoff, a cut at the first answer replaces only the handoff.
Later(h) == IF Marker(h) = 0 THEN Cuts(h) ELSE {c \in Rest(h) : h[c].k \in Inputs \cup {"answer"} /\ c > Start(h)}
\* Without a message that needs an answer, Roam starts no run.
Due(h) == IF Rest(h) = {} THEN TRUE ELSE h[Max(Rest(h))].k # "answer"

\* The next answer. Of the older ones, only the usage of the first after a cut is needed: fewer states.
Answered(h, e) ==
  LET first(i) == \E s \in Of(h, Heads) : s < i /\ \A x \in Of(h, {"answer"}) : ~(s < x /\ x < i /\ h[x].c = 0)
  IN Append([i \in DOMAIN h |-> IF h[i].k = "answer" /\ ~first(i) THEN [h[i] EXCEPT !.m = ""] ELSE h[i]], e)

\* ---- acm: the view ----
Live(h) == {p \in DOMAIN h : LET ops == {i \in Of(h, {"pin", "unpin"}) : p \in h[i].s}
                             IN ops # {} /\ h[Max(ops)].k = "pin"}
Question(h) == Newest(Of(h, {"human"}))
\* The last question before the last cut: it changes only with a cut, so the bytes stay equal.
CutQuestion(h) == {i \in Of(h, {"human"}) : i < Marker(h) /\ \A j \in Of(h, {"human"}) : j < Marker(h) => j <= i}
CutSummary(h) == {i \in Of(h, Heads \ {"slide"}) : \E j \in Of(h, {"slide"}) : i < j /\ \A l \in Of(h, Heads) : ~(i < l /\ l < j)}
Front(h) ==
  LET want == Live(h) \cup (IF Keep = "view" THEN CutQuestion(h) \cup CutSummary(h) ELSE {})
  IN IF Pins = "slide" THEN {} ELSE want \ (IF Once = "seen" THEN Visible(h) ELSE Rest(h))
One(b) == IF b THEN 1 ELSE 0
Times(h, p) == One(p \in Front(h)) + One(p \in Rest(h)) + One(p = Marker(h))
               + One(Marker(h) # 0 /\ p \in h[Marker(h)].s)

Entry(h, call) == \E i \in Of(h, {"slide"}) : h[i].c = call
SlideTexts == {"requested", "slid", "refused", "nothing"}
Text(h, r) == IF /\ h[r].m \in SlideTexts /\ ~Entry(h, h[r].c)
                 /\ (DropOf = "all" \/ h[r].m = "requested")
                 /\ (Drop = "now" \/ \E i \in Of(h, {"answer"}) : i > r)
              THEN "dropped" ELSE h[r].m
True(h, r) == CASE Text(h, r) \in {"requested", "slid"} -> Entry(h, h[r].c)
                [] Text(h, r) = "dropped" -> h[r].m = "requested"
                [] OTHER -> TRUE

\* ---- acm: the trigger and the gate ----
Answers(h, how) == {i \in Of(h, {"answer"}) : how = "any" \/ h[i].c = 0}
\* In the hook, the answer is not in the history. It is above the limit there, so it helps no cut.
Helped(h, s, how) == LET after == {i \in Answers(h, how) : i > s} IN after # {} /\ h[Min(after)].m = "low"
KeyOf(h, rule, how) ==
  LET s == Newest({i \in Of(h, IF rule = "cut" THEN Heads ELSE {"slide"}) : rule \notin {"cut", "good"} \/ Helped(h, i, how)})
      key == IF s > Question(h) THEN s ELSE Question(h)
  IN IF rule = "largest" /\ key = s /\ ~Helped(h, s, how) THEN 0 ELSE key
Open(h, key) == key # 0 /\ \A i \in Of(h, {"ask", "typed"}) : i < key
Gate(h) == LET a == Newest(Of(h, {"ask", "typed"}))
           IN \/ a = 0
              \/ \E i \in Of(h, {"slide"}) : i > a
              \/ /\ \E i \in Of(h, {"result"}) : i > a /\ h[i].m = "map"
                 /\ \E i \in Of(h, {"pin"}) : i > a /\ h[i].m = "model"

\* ---- Roam: the boundary ----
RECURSIVE Put(_, _)
Put(h, es) == IF es = <<>> THEN h
              ELSE Put(IF Head(es).k \in Heads /\ Marker(h) # 0 /\ Head(es).n < Start(h) THEN h
                       ELSE Append(h, Head(es)), Tail(es))
IsWrite(e) == e.k \in Heads
IsInput(e) == ~IsWrite(e)
Place(h, q) == Put(h, SelectSeq(q, IsWrite) \o SelectSeq(q, IsInput))
Waits(q) == \E i \in DOMAIN q : IsInput(q[i])

(* --algorithm Acm
variables
  hist = <<Human>>, inbox = <<>>, reqs = {},   \* the store
  asked = FALSE,                               \* the memory of the worker, only for Arm = "memory"
  at = "prepare",                              \* where the run is; "idle" = no run
  got = "", usage = "low", key = 0,            \* the answer in flight, and what the hook decided
  calls = <<>>, j = 1, cut = 0, auto = {},     \* the round in flight
  stop = FALSE, quiet = FALSE,                 \* Stop came; the last run did not answer
  rounds = 0, pins = 0, full = 0,
  users = 1, stops = 0, crashes = 0, errs = 0, moves = 0, comps = 0;

define
  Above == {"high", "full"}
  Env == stops + crashes + errs + moves + comps
  Call == 10 * Newest(Of(hist, {"answer"})) + j
  Sent == at = "sent"                          \* the request is view(hist)
  TypeOK == /\ at \in {"idle", "prepare", "sent", "steer", "answer", "yield", "call", "pin", "put", "result", "end"}
            /\ rounds \in 0..MaxRounds /\ j \in 1..4 /\ Env <= MaxEnv
            /\ (at = "idle") => ~stop
  PinVisible == Sent => \A p \in Live(hist) : Times(hist, p) = 1
  PinExact == Sent => \A p \in Live(hist) : hist[p].k \in {"human", "typed", "answer", "comp", "hand"}
  PairOK == Sent => \A r \in Rest(hist) : hist[r].k = "result" => (hist[r].c \div 10) \in Rest(hist)
  GateOrder == Sent => \A i \in Of(hist, {"slide"}) : \A r \in Of(hist, {"result"}) :
                 hist[r].c = hist[i].c => Gate(SubSeq(hist, 1, r - 1))
  Current == Sent => Times(hist, Question(hist)) = 1
  RoundStays == (Sent /\ Marker(hist) # 0 /\ hist[Marker(hist)].k = "slide")
                   => LET a == Newest(Answers(hist, "real")) IN hist[a].n > 0 => a \in Rest(hist)
  Forward == Sent => \A a, b \in Of(hist, Heads) : a < b => hist[a].n <= hist[b].n
  KeepCurrent == Current /\ RoundStays /\ Forward
  TrueReport == Sent => \A r \in Rest(hist) : hist[r].k = "result" => True(hist, r)
  SummaryKept == Sent => \A c \in CutSummary(hist) : Times(hist, c) = 1
  OnePrune == Sent => \A a, b \in Of(hist, {"ask"}) : a # b => hist[a].n # hist[b].n
  Scope(q) == {i \in DOMAIN hist : i > q /\ \A x \in Of(hist, {"human"}) : ~(q < x /\ x <= i)}
  Count(q) == Cardinality(Scope(q) \cap Of(hist, {"ask"}))
  AskBound == Sent => \A q \in Of(hist, {"human"}) :
                Count(q) <= 1 + Cardinality({i \in Scope(q) \cap Of(hist, Heads) : Helped(hist, i, "real")})

  \* A slide without an entry, and no request before an answer said so.
  Pending == \E r \in Rest(hist) :
               /\ hist[r].k = "result" /\ hist[r].m \in {"requested", "slid"} /\ ~Entry(hist, hist[r].c)
               /\ \A i \in Answers(hist, "real") : i > r => Text(SubSeq(hist, 1, i - 1), r) # "dropped"
  Lands == Pending ~> (~Pending \/ (at = "idle" /\ quiet))
  \* The last answer was above the limit, and the key that is right for it has no ask.
  Owed == LET k == KeyOf(hist, "cut", "real")
              a == Newest(Answers(hist, "real"))
          IN a > k /\ hist[a].m \in Above /\ Open(hist, k)
  Asks == Owed ~> (~Owed \/ (at = "idle" /\ quiet))
  Stuck == LET a == Newest(Answers(hist, "real")) IN a > Marker(hist) /\ hist[a].m = "full"
  Full == Stuck /\ Cuts(hist) # {}
  Compacts == (Full /\ at = "prepare") ~> (~Full \/ (at = "idle" /\ quiet))

  Requested == {r \in Of(hist, {"result"}) : hist[r].m = "requested" /\ ~Entry(hist, hist[r].c)}
  NoSlide == Of(hist, {"slide"}) = {}
  NoDrop == Sent => Requested = {}
  OneAsk == Sent => \A q \in Of(hist, {"human"}) : Count(q) <= 1
  NoCompKey == Sent => \A i \in Of(hist, {"ask"}) : hist[hist[i].n].k # "comp"
end define;

\* `h` ends with what lands before the queue. `after` = the continuation, which lands after it.
macro Boundary(h, after) begin
  hist := Place(h, inbox) \o after;
  asked := after # <<>> \/ (asked /\ \A i \in DOMAIN inbox : inbox[i].k # "slide");
  inbox := <<>>;
end macro;

macro Begin() begin at := "prepare"; quiet := FALSE; end macro;

macro Clear() begin got := ""; usage := "low"; key := 0; end macro;

\* The run ends without a boundary. The rest of the round gets results.
macro Abort() begin
  if at \in {"call", "pin", "put", "result"} then
    hist := hist \o [i \in 1..(Len(calls) - j + 1) |-> E("result", 0, Call + i - 1, "interrupted", {})];
  elsif at \in {"sent", "steer", "answer"} then
    hist := Append(hist, E("answer", 0, 1, "low", {}));    \* the part that came
  end if;
  stop := FALSE; quiet := TRUE; at := "idle"; Clear(); calls := <<>>; j := 1; cut := 0; auto := {};
end macro;

fair process run = "run"
begin
R: while TRUE do
   either await stop; Abort();
   or
     \* A hook or a tool that is in an await when Stop comes can still make its write.
     await at # "idle" /\ (stop => at \in {"steer", "pin", "put"});
     if at = "prepare" then                             \* a blocking compaction, or the request
       if Full /\ ~Block then
         with c \in Ends(Cuts(hist)) do hist := Append(hist, E("comp", c, 0, "", {})); end with;
       else at := "sent"; end if;
     elsif at = "sent" then                                \* the answer comes; afterResponse or onYield reads the history
       with g \in {"tools", "final"} \cup (IF errs < MaxErr /\ Env < MaxEnv THEN {"error"} ELSE {}),
            \* Only a cut makes a full context small again.
            u \in IF Stuck THEN {"full"} ELSE {"low", "high"} \cup (IF full < MaxComp THEN {"full"} ELSE {}) do
         await g = "tools" => rounds < MaxRounds;
         await g = "error" => u # "high" /\ (u = "full" => Stuck);
         got := g; usage := u;
         if u = "full" /\ ~Stuck then full := full + 1; end if;
         if g = "error" then errs := errs + 1; end if;
         key := IF u \in Above /\ (IF Arm = "memory" THEN ~asked ELSE Open(hist, KeyOf(hist, Key, Answer)))
                THEN IF Arm = "memory" THEN Question(hist) ELSE KeyOf(hist, Key, Answer)
                ELSE 0;
         at := IF g = "tools" /\ key # 0 THEN "steer" ELSE "answer";
       end with;
     elsif at = "steer" then                               \* submit
       if key \notin reqs then inbox := Append(inbox, Asked(key)); reqs := reqs \cup {key}; end if;
       asked := TRUE; key := 0; at := "answer";
     elsif at = "answer" then                              \* 1 commit: the answer, and the end of a run
       if got = "tools" then
         with r \in Rounds do
           await (r \in {"pin", "pinned", "prune"}) => pins < MaxPin;
           await (r \in {"unpin", "drop"}) => pins < MaxPin;
           calls := RoundOf(r); rounds := rounds + 1; j := 1; at := "call";
           hist := Answered(hist, E("answer", Len(calls), 0, usage, {}));
         end with;
       elsif got = "error" then
         hist := Append(hist, E("answer", 0, 1, "low", {}));
         either at := "prepare";                           \* Roam tries again
         or at := "idle"; quiet := TRUE; end either;       \* or the run failed: the queue stays
       elsif key # 0 /\ ~Waits(inbox) then                 \* onYield continues
         Boundary(Answered(hist, E("answer", 0, 0, usage, {})), <<Asked(key)>>); Begin();
       else
         if Waits(inbox) then Begin(); else at := "idle"; quiet := FALSE; end if;
         Boundary(Answered(hist, E("answer", 0, 0, usage, {})), <<>>);
       end if;
       Clear();
     elsif at = "call" then                                \* the tool reads the history
       if calls[j] = "slide" /\ Gate(hist) /\ Later(hist) # {} then
         with c \in Ends(Later(hist)) do
           cut := c;
           auto := (IF Question(hist) < c THEN {Question(hist)} ELSE {}) \cup (Of(hist, {"comp"}) \cap {Marker(hist)});
         end with;
         at := IF Keep = "view" \/ auto \subseteq Live(hist) THEN "put" ELSE "pin";
       else
         if calls[j] = "pin" then
           with p \in {Min(Of(hist, {"human"})), Min(Of(hist, {"answer"}))} \cup (Of(hist, {"comp", "hand"}) \cap {Marker(hist)}) do
             hist := hist \o <<E("pin", 0, 0, "model", {p}), E("result", 0, Call, "ok", {})>>;
           end with;
           pins := pins + 1;
         elsif calls[j] = "unpin" then
           with p \in Live(hist) \cup {Question(hist)} do
             hist := hist \o <<E("unpin", 0, 0, "", {p}), E("result", 0, Call, "ok", {})>>;
           end with;
           pins := pins + 1;
         else
           hist := Append(hist, E("result", 0, Call,
             IF calls[j] # "slide" THEN calls[j] ELSE IF Gate(hist) THEN "nothing" ELSE "refused", {}));
         end if;
         at := IF j = Len(calls) THEN "end" ELSE "call"; j := j + 1;
       end if;
     elsif at = "pin" then                                 \* acm_slide writes the pins
       hist := Append(hist, E("pin", 0, 0, "auto", auto)); at := "put";
     elsif at = "put" then                                 \* acm_slide submits the entry
       inbox := Append(inbox, E("slide", cut, Call, "", IF Pins = "slide" THEN Live(hist) ELSE {}));
       cut := 0; auto := {}; at := "result";
     elsif at = "result" then
       hist := Append(hist, E("result", 0, Call, Say, {}));
       at := IF j = Len(calls) THEN "end" ELSE "call"; j := j + 1;
     else                                                  \* "end": the boundary after the round
       Boundary(IF calls[Len(calls)] = "hand" THEN Append(hist, E("hand", Len(hist) + 1, 0, "", {})) ELSE hist, <<>>);
       calls := <<>>; j := 1; at := "prepare";
     end if;
   end either;
   end while;
end process;

process user = "user"
begin
U: while TRUE do
     either                                                \* a message; an idle session starts a run in the same commit
       \* The queue is read only at a boundary, and writes land first: 2 places in a round are sufficient.
       await users < MaxAsk /\ at \in {"idle", "sent", "answer"} /\ ~stop; users := users + 1;
       with m \in {E(k, 0, 0, "", {}) : k \in Says} do
         if at = "idle" then Boundary(hist, <<m>>); Begin(); else inbox := Append(inbox, m); end if;
       end with;
     or                                                    \* Stop
       await at # "idle" /\ ~stop /\ stops < MaxStop /\ Env < MaxEnv; stops := stops + 1;
       stop := TRUE; inbox := SelectSeq(inbox, IsWrite);
     or                                                    \* go on after Stop or an error
       await at = "idle" /\ quiet /\ Due(Place(hist, inbox)); Boundary(hist, <<>>); Begin();
     or                                                    \* /tree: back to an earlier entry
       await at = "idle" /\ inbox = <<>> /\ moves < MaxMove /\ Env < MaxEnv; moves := moves + 1;
       with i \in {x \in Of(hist, {"human", "answer", "result"}) : x < Len(hist)} do hist := SubSeq(hist, 1, i); end with;
       reqs := {}; quiet := TRUE;
     end either;
   end while;
end process;

process roam = "roam"                                      \* a compaction beside the run
begin
C: while TRUE do
     \* It chose its cut at an earlier time. A cut before the present head is dropped, so it changes nothing.
     \* Before or after the answer, before or after the write of acm_slide.
     await at \in {"idle", "answer", "call", "end"} /\ comps < MaxComp /\ Env < MaxEnv; comps := comps + 1;
     with c \in Ends(Cuts(hist)) do
       if at = "idle" then
         if Waits(inbox) then Begin(); end if;
         hist := Place(hist, Append(inbox, E("comp", c, 0, "", {}))); inbox := <<>>;
       else inbox := Append(inbox, E("comp", c, 0, "", {})); end if;
     end with;
   end while;
end process;

process crash = "crash"                                    \* the worker stops and starts
begin
X: while TRUE do
     await crashes < MaxCrash /\ Env < MaxEnv /\ ~stop /\ (asked \/ at \notin {"idle", "prepare", "call", "end"}); crashes := crashes + 1;
     asked := FALSE;
     if at \in {"sent", "steer", "answer"} then            \* the request is made again
       hist := Append(hist, E("answer", 0, 1, "low", {}));
       at := "prepare"; Clear();
     elsif at \in {"pin", "put", "result"} then            \* the tool does not run again
       hist := Append(hist, E("result", 0, Call, "interrupted", {}));
       cut := 0; auto := {};
       at := IF j = Len(calls) THEN "end" ELSE "call"; j := j + 1;
     end if;
   end while;
end process;
end algorithm *)
\* BEGIN TRANSLATION (chksum(pcal) = "a188070" /\ chksum(tla) = "43ff774f")
VARIABLES hist, inbox, reqs, asked, at, got, usage, key, calls, j, cut, auto, 
          stop, quiet, rounds, pins, full, users, stops, crashes, errs, moves, 
          comps

(* define statement *)
Above == {"high", "full"}
Env == stops + crashes + errs + moves + comps
Call == 10 * Newest(Of(hist, {"answer"})) + j
Sent == at = "sent"
TypeOK == /\ at \in {"idle", "prepare", "sent", "steer", "answer", "yield", "call", "pin", "put", "result", "end"}
          /\ rounds \in 0..MaxRounds /\ j \in 1..4 /\ Env <= MaxEnv
          /\ (at = "idle") => ~stop
PinVisible == Sent => \A p \in Live(hist) : Times(hist, p) = 1
PinExact == Sent => \A p \in Live(hist) : hist[p].k \in {"human", "typed", "answer", "comp", "hand"}
PairOK == Sent => \A r \in Rest(hist) : hist[r].k = "result" => (hist[r].c \div 10) \in Rest(hist)
GateOrder == Sent => \A i \in Of(hist, {"slide"}) : \A r \in Of(hist, {"result"}) :
               hist[r].c = hist[i].c => Gate(SubSeq(hist, 1, r - 1))
Current == Sent => Times(hist, Question(hist)) = 1
RoundStays == (Sent /\ Marker(hist) # 0 /\ hist[Marker(hist)].k = "slide")
                 => LET a == Newest(Answers(hist, "real")) IN hist[a].n > 0 => a \in Rest(hist)
Forward == Sent => \A a, b \in Of(hist, Heads) : a < b => hist[a].n <= hist[b].n
KeepCurrent == Current /\ RoundStays /\ Forward
TrueReport == Sent => \A r \in Rest(hist) : hist[r].k = "result" => True(hist, r)
SummaryKept == Sent => \A c \in CutSummary(hist) : Times(hist, c) = 1
OnePrune == Sent => \A a, b \in Of(hist, {"ask"}) : a # b => hist[a].n # hist[b].n
Scope(q) == {i \in DOMAIN hist : i > q /\ \A x \in Of(hist, {"human"}) : ~(q < x /\ x <= i)}
Count(q) == Cardinality(Scope(q) \cap Of(hist, {"ask"}))
AskBound == Sent => \A q \in Of(hist, {"human"}) :
              Count(q) <= 1 + Cardinality({i \in Scope(q) \cap Of(hist, Heads) : Helped(hist, i, "real")})


Pending == \E r \in Rest(hist) :
             /\ hist[r].k = "result" /\ hist[r].m \in {"requested", "slid"} /\ ~Entry(hist, hist[r].c)
             /\ \A i \in Answers(hist, "real") : i > r => Text(SubSeq(hist, 1, i - 1), r) # "dropped"
Lands == Pending ~> (~Pending \/ (at = "idle" /\ quiet))

Owed == LET k == KeyOf(hist, "cut", "real")
            a == Newest(Answers(hist, "real"))
        IN a > k /\ hist[a].m \in Above /\ Open(hist, k)
Asks == Owed ~> (~Owed \/ (at = "idle" /\ quiet))
Stuck == LET a == Newest(Answers(hist, "real")) IN a > Marker(hist) /\ hist[a].m = "full"
Full == Stuck /\ Cuts(hist) # {}
Compacts == (Full /\ at = "prepare") ~> (~Full \/ (at = "idle" /\ quiet))

Requested == {r \in Of(hist, {"result"}) : hist[r].m = "requested" /\ ~Entry(hist, hist[r].c)}
NoSlide == Of(hist, {"slide"}) = {}
NoDrop == Sent => Requested = {}
OneAsk == Sent => \A q \in Of(hist, {"human"}) : Count(q) <= 1
NoCompKey == Sent => \A i \in Of(hist, {"ask"}) : hist[hist[i].n].k # "comp"


vars == << hist, inbox, reqs, asked, at, got, usage, key, calls, j, cut, auto, 
           stop, quiet, rounds, pins, full, users, stops, crashes, errs, 
           moves, comps >>

ProcSet == {"run"} \cup {"user"} \cup {"roam"} \cup {"crash"}

Init == (* Global variables *)
        /\ hist = <<Human>>
        /\ inbox = <<>>
        /\ reqs = {}
        /\ asked = FALSE
        /\ at = "prepare"
        /\ got = ""
        /\ usage = "low"
        /\ key = 0
        /\ calls = <<>>
        /\ j = 1
        /\ cut = 0
        /\ auto = {}
        /\ stop = FALSE
        /\ quiet = FALSE
        /\ rounds = 0
        /\ pins = 0
        /\ full = 0
        /\ users = 1
        /\ stops = 0
        /\ crashes = 0
        /\ errs = 0
        /\ moves = 0
        /\ comps = 0

run == /\ \/ /\ stop
             /\ IF at \in {"call", "pin", "put", "result"}
                   THEN /\ hist' = hist \o [i \in 1..(Len(calls) - j + 1) |-> E("result", 0, Call + i - 1, "interrupted", {})]
                   ELSE /\ IF at \in {"sent", "steer", "answer"}
                              THEN /\ hist' = Append(hist, E("answer", 0, 1, "low", {}))
                              ELSE /\ TRUE
                                   /\ hist' = hist
             /\ stop' = FALSE
             /\ quiet' = TRUE
             /\ at' = "idle"
             /\ got' = ""
             /\ usage' = "low"
             /\ key' = 0
             /\ calls' = <<>>
             /\ j' = 1
             /\ cut' = 0
             /\ auto' = {}
             /\ UNCHANGED <<inbox, reqs, asked, rounds, pins, full, errs>>
          \/ /\ at # "idle" /\ (stop => at \in {"steer", "pin", "put"})
             /\ IF at = "prepare"
                   THEN /\ IF Full /\ ~Block
                              THEN /\ \E c \in Ends(Cuts(hist)):
                                        hist' = Append(hist, E("comp", c, 0, "", {}))
                                   /\ at' = at
                              ELSE /\ at' = "sent"
                                   /\ hist' = hist
                        /\ UNCHANGED << inbox, reqs, asked, got, usage, key, 
                                        calls, j, cut, auto, quiet, rounds, 
                                        pins, full, errs >>
                   ELSE /\ IF at = "sent"
                              THEN /\ \E g \in {"tools", "final"} \cup (IF errs < MaxErr /\ Env < MaxEnv THEN {"error"} ELSE {}):
                                        \E u \in IF Stuck THEN {"full"} ELSE {"low", "high"} \cup (IF full < MaxComp THEN {"full"} ELSE {}):
                                          /\ g = "tools" => rounds < MaxRounds
                                          /\ g = "error" => u # "high" /\ (u = "full" => Stuck)
                                          /\ got' = g
                                          /\ usage' = u
                                          /\ IF u = "full" /\ ~Stuck
                                                THEN /\ full' = full + 1
                                                ELSE /\ TRUE
                                                     /\ full' = full
                                          /\ IF g = "error"
                                                THEN /\ errs' = errs + 1
                                                ELSE /\ TRUE
                                                     /\ errs' = errs
                                          /\ key' = (IF u \in Above /\ (IF Arm = "memory" THEN ~asked ELSE Open(hist, KeyOf(hist, Key, Answer)))
                                                     THEN IF Arm = "memory" THEN Question(hist) ELSE KeyOf(hist, Key, Answer)
                                                     ELSE 0)
                                          /\ at' = (IF g = "tools" /\ key' # 0 THEN "steer" ELSE "answer")
                                   /\ UNCHANGED << hist, inbox, reqs, asked, 
                                                   calls, j, cut, auto, quiet, 
                                                   rounds, pins >>
                              ELSE /\ IF at = "steer"
                                         THEN /\ IF key \notin reqs
                                                    THEN /\ inbox' = Append(inbox, Asked(key))
                                                         /\ reqs' = (reqs \cup {key})
                                                    ELSE /\ TRUE
                                                         /\ UNCHANGED << inbox, 
                                                                         reqs >>
                                              /\ asked' = TRUE
                                              /\ key' = 0
                                              /\ at' = "answer"
                                              /\ UNCHANGED << hist, got, usage, 
                                                              calls, j, cut, 
                                                              auto, quiet, 
                                                              rounds, pins >>
                                         ELSE /\ IF at = "answer"
                                                    THEN /\ IF got = "tools"
                                                               THEN /\ \E r \in Rounds:
                                                                         /\ (r \in {"pin", "pinned", "prune"}) => pins < MaxPin
                                                                         /\ (r \in {"unpin", "drop"}) => pins < MaxPin
                                                                         /\ calls' = RoundOf(r)
                                                                         /\ rounds' = rounds + 1
                                                                         /\ j' = 1
                                                                         /\ at' = "call"
                                                                         /\ hist' = Answered(hist, E("answer", Len(calls'), 0, usage, {}))
                                                                    /\ UNCHANGED << inbox, 
                                                                                    asked, 
                                                                                    quiet >>
                                                               ELSE /\ IF got = "error"
                                                                          THEN /\ hist' = Append(hist, E("answer", 0, 1, "low", {}))
                                                                               /\ \/ /\ at' = "prepare"
                                                                                     /\ quiet' = quiet
                                                                                  \/ /\ at' = "idle"
                                                                                     /\ quiet' = TRUE
                                                                               /\ UNCHANGED << inbox, 
                                                                                               asked >>
                                                                          ELSE /\ IF key # 0 /\ ~Waits(inbox)
                                                                                     THEN /\ hist' = Place((Answered(hist, E("answer", 0, 0, usage, {}))), inbox) \o (<<Asked(key)>>)
                                                                                          /\ asked' = ((<<Asked(key)>>) # <<>> \/ (asked /\ \A i \in DOMAIN inbox : inbox[i].k # "slide"))
                                                                                          /\ inbox' = <<>>
                                                                                          /\ at' = "prepare"
                                                                                          /\ quiet' = FALSE
                                                                                     ELSE /\ IF Waits(inbox)
                                                                                                THEN /\ at' = "prepare"
                                                                                                     /\ quiet' = FALSE
                                                                                                ELSE /\ at' = "idle"
                                                                                                     /\ quiet' = FALSE
                                                                                          /\ hist' = Place((Answered(hist, E("answer", 0, 0, usage, {}))), inbox) \o (<<>>)
                                                                                          /\ asked' = ((<<>>) # <<>> \/ (asked /\ \A i \in DOMAIN inbox : inbox[i].k # "slide"))
                                                                                          /\ inbox' = <<>>
                                                                    /\ UNCHANGED << calls, 
                                                                                    j, 
                                                                                    rounds >>
                                                         /\ got' = ""
                                                         /\ usage' = "low"
                                                         /\ key' = 0
                                                         /\ UNCHANGED << cut, 
                                                                         auto, 
                                                                         pins >>
                                                    ELSE /\ IF at = "call"
                                                               THEN /\ IF calls[j] = "slide" /\ Gate(hist) /\ Later(hist) # {}
                                                                          THEN /\ \E c \in Ends(Later(hist)):
                                                                                    /\ cut' = c
                                                                                    /\ auto' = ((IF Question(hist) < c THEN {Question(hist)} ELSE {}) \cup (Of(hist, {"comp"}) \cap {Marker(hist)}))
                                                                               /\ at' = (IF Keep = "view" \/ auto' \subseteq Live(hist) THEN "put" ELSE "pin")
                                                                               /\ UNCHANGED << hist, 
                                                                                               j, 
                                                                                               pins >>
                                                                          ELSE /\ IF calls[j] = "pin"
                                                                                     THEN /\ \E p \in {Min(Of(hist, {"human"})), Min(Of(hist, {"answer"}))} \cup (Of(hist, {"comp", "hand"}) \cap {Marker(hist)}):
                                                                                               hist' = hist \o <<E("pin", 0, 0, "model", {p}), E("result", 0, Call, "ok", {})>>
                                                                                          /\ pins' = pins + 1
                                                                                     ELSE /\ IF calls[j] = "unpin"
                                                                                                THEN /\ \E p \in Live(hist) \cup {Question(hist)}:
                                                                                                          hist' = hist \o <<E("unpin", 0, 0, "", {p}), E("result", 0, Call, "ok", {})>>
                                                                                                     /\ pins' = pins + 1
                                                                                                ELSE /\ hist' =       Append(hist, E("result", 0, Call,
                                                                                                                IF calls[j] # "slide" THEN calls[j] ELSE IF Gate(hist) THEN "nothing" ELSE "refused", {}))
                                                                                                     /\ pins' = pins
                                                                               /\ at' = (IF j = Len(calls) THEN "end" ELSE "call")
                                                                               /\ j' = j + 1
                                                                               /\ UNCHANGED << cut, 
                                                                                               auto >>
                                                                    /\ UNCHANGED << inbox, 
                                                                                    asked, 
                                                                                    calls >>
                                                               ELSE /\ IF at = "pin"
                                                                          THEN /\ hist' = Append(hist, E("pin", 0, 0, "auto", auto))
                                                                               /\ at' = "put"
                                                                               /\ UNCHANGED << inbox, 
                                                                                               asked, 
                                                                                               calls, 
                                                                                               j, 
                                                                                               cut, 
                                                                                               auto >>
                                                                          ELSE /\ IF at = "put"
                                                                                     THEN /\ inbox' = Append(inbox, E("slide", cut, Call, "", IF Pins = "slide" THEN Live(hist) ELSE {}))
                                                                                          /\ cut' = 0
                                                                                          /\ auto' = {}
                                                                                          /\ at' = "result"
                                                                                          /\ UNCHANGED << hist, 
                                                                                                          asked, 
                                                                                                          calls, 
                                                                                                          j >>
                                                                                     ELSE /\ IF at = "result"
                                                                                                THEN /\ hist' = Append(hist, E("result", 0, Call, Say, {}))
                                                                                                     /\ at' = (IF j = Len(calls) THEN "end" ELSE "call")
                                                                                                     /\ j' = j + 1
                                                                                                     /\ UNCHANGED << inbox, 
                                                                                                                     asked, 
                                                                                                                     calls >>
                                                                                                ELSE /\ hist' = Place((IF calls[Len(calls)] = "hand" THEN Append(hist, E("hand", Len(hist) + 1, 0, "", {})) ELSE hist), inbox) \o (<<>>)
                                                                                                     /\ asked' = ((<<>>) # <<>> \/ (asked /\ \A i \in DOMAIN inbox : inbox[i].k # "slide"))
                                                                                                     /\ inbox' = <<>>
                                                                                                     /\ calls' = <<>>
                                                                                                     /\ j' = 1
                                                                                                     /\ at' = "prepare"
                                                                                          /\ UNCHANGED << cut, 
                                                                                                          auto >>
                                                                    /\ pins' = pins
                                                         /\ UNCHANGED << got, 
                                                                         usage, 
                                                                         key, 
                                                                         quiet, 
                                                                         rounds >>
                                              /\ reqs' = reqs
                                   /\ UNCHANGED << full, errs >>
             /\ stop' = stop
       /\ UNCHANGED << users, stops, crashes, moves, comps >>

user == /\ \/ /\ users < MaxAsk /\ at \in {"idle", "sent", "answer"} /\ ~stop
              /\ users' = users + 1
              /\ \E m \in {E(k, 0, 0, "", {}) : k \in Says}:
                   IF at = "idle"
                      THEN /\ hist' = Place(hist, inbox) \o (<<m>>)
                           /\ asked' = ((<<m>>) # <<>> \/ (asked /\ \A i \in DOMAIN inbox : inbox[i].k # "slide"))
                           /\ inbox' = <<>>
                           /\ at' = "prepare"
                           /\ quiet' = FALSE
                      ELSE /\ inbox' = Append(inbox, m)
                           /\ UNCHANGED << hist, asked, at, quiet >>
              /\ UNCHANGED <<reqs, stop, stops, moves>>
           \/ /\ at # "idle" /\ ~stop /\ stops < MaxStop /\ Env < MaxEnv
              /\ stops' = stops + 1
              /\ stop' = TRUE
              /\ inbox' = SelectSeq(inbox, IsWrite)
              /\ UNCHANGED <<hist, reqs, asked, at, quiet, users, moves>>
           \/ /\ at = "idle" /\ quiet /\ Due(Place(hist, inbox))
              /\ hist' = Place(hist, inbox) \o (<<>>)
              /\ asked' = ((<<>>) # <<>> \/ (asked /\ \A i \in DOMAIN inbox : inbox[i].k # "slide"))
              /\ inbox' = <<>>
              /\ at' = "prepare"
              /\ quiet' = FALSE
              /\ UNCHANGED <<reqs, stop, users, stops, moves>>
           \/ /\ at = "idle" /\ inbox = <<>> /\ moves < MaxMove /\ Env < MaxEnv
              /\ moves' = moves + 1
              /\ \E i \in {x \in Of(hist, {"human", "answer", "result"}) : x < Len(hist)}:
                   hist' = SubSeq(hist, 1, i)
              /\ reqs' = {}
              /\ quiet' = TRUE
              /\ UNCHANGED <<inbox, asked, at, stop, users, stops>>
        /\ UNCHANGED << got, usage, key, calls, j, cut, auto, rounds, pins, 
                        full, crashes, errs, comps >>

roam == /\ at \in {"idle", "answer", "call", "end"} /\ comps < MaxComp /\ Env < MaxEnv
        /\ comps' = comps + 1
        /\ \E c \in Ends(Cuts(hist)):
             IF at = "idle"
                THEN /\ IF Waits(inbox)
                           THEN /\ at' = "prepare"
                                /\ quiet' = FALSE
                           ELSE /\ TRUE
                                /\ UNCHANGED << at, quiet >>
                     /\ hist' = Place(hist, Append(inbox, E("comp", c, 0, "", {})))
                     /\ inbox' = <<>>
                ELSE /\ inbox' = Append(inbox, E("comp", c, 0, "", {}))
                     /\ UNCHANGED << hist, at, quiet >>
        /\ UNCHANGED << reqs, asked, got, usage, key, calls, j, cut, auto, 
                        stop, rounds, pins, full, users, stops, crashes, errs, 
                        moves >>

crash == /\ crashes < MaxCrash /\ Env < MaxEnv /\ ~stop /\ (asked \/ at \notin {"idle", "prepare", "call", "end"})
         /\ crashes' = crashes + 1
         /\ asked' = FALSE
         /\ IF at \in {"sent", "steer", "answer"}
               THEN /\ hist' = Append(hist, E("answer", 0, 1, "low", {}))
                    /\ at' = "prepare"
                    /\ got' = ""
                    /\ usage' = "low"
                    /\ key' = 0
                    /\ UNCHANGED << j, cut, auto >>
               ELSE /\ IF at \in {"pin", "put", "result"}
                          THEN /\ hist' = Append(hist, E("result", 0, Call, "interrupted", {}))
                               /\ cut' = 0
                               /\ auto' = {}
                               /\ at' = (IF j = Len(calls) THEN "end" ELSE "call")
                               /\ j' = j + 1
                          ELSE /\ TRUE
                               /\ UNCHANGED << hist, at, j, cut, auto >>
                    /\ UNCHANGED << got, usage, key >>
         /\ UNCHANGED << inbox, reqs, calls, stop, quiet, rounds, pins, full, 
                         users, stops, errs, moves, comps >>

Next == run \/ user \/ roam \/ crash

Spec == /\ Init /\ [][Next]_vars
        /\ WF_vars(run)

\* END TRANSLATION 

====
