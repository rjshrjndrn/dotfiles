---- MODULE GatewayHide ----
(***************************************************************************)
(* Design model of gateway-hide: keep the pi-mcp-adapter `mcp` gateway out *)
(* of the declared tools. MCP tools stay callable through codemode.        *)
(*                                                                         *)
(* Facts from the code (verify on adapter updates):                        *)
(*  - Registering a direct tool turns it on (pi extensions.md:2801).       *)
(*  - The adapter registers `mcp` at load, and again when its description  *)
(*    changes. syncProxyTool runs in its session_start handler             *)
(*    (index.ts:1765) and on server state changes (index.ts:1054), so a    *)
(*    new registration can come at any time, also in the middle of a run.  *)
(*  - Extension handler order at session_start is not fixed for us.        *)
(*  - setActiveTools in before_agent_start applies to that run. Each       *)
(*    change of the tool set adds a delta to the transcript (cache cost).  *)
(*                                                                         *)
(* Variant:                                                                *)
(*   "session"     hide only at session_start                              *)
(*   "run_always"  also hide at each run start, always call setActiveTools *)
(*   "run_guarded" also hide at each run start, call it only if mcp is on  *)
(***************************************************************************)
EXTENDS Integers, Sequences

CONSTANTS Variant, MaxRuns, MaxRereg

(* --algorithm GatewayHide
variables
  hideFirst \in BOOLEAN,  \* session_start order: our hook, then the adapter sync
  active = {},        \* declared tools ("x" = a tool loaded by tool_search)
  xLoaded = FALSE,
  firstReq = <<>>,    \* declared tools at the first request of each run
  needless = 0,       \* setActiveTools calls that change nothing
  rereg = 0,          \* adapter registrations after load
  runs = 0;

define
  TypeOK ==
    /\ active \subseteq {"mcp", "x"}
    /\ needless \in Nat /\ rereg \in 0..MaxRereg /\ runs \in 0..MaxRuns

  \* Every run starts with no gateway in the declared tools.
  HiddenAtRunStart == \A r \in 1..Len(firstReq) : "mcp" \notin firstReq[r]

  \* The hook removes only the gateway. Tools loaded by tool_search stay.
  NoCollateral == xLoaded => "x" \in active

  \* No tool-set delta when nothing changes (keeps the prompt cache).
  NoNeedlessSet == needless = 0
end define;

macro Hide() begin
  if "mcp" \in active then
    active := active \ {"mcp"};
  elsif Variant = "run_always" then
    needless := needless + 1;
  end if;
end macro;

macro Reregister() begin
  if rereg < MaxRereg then
    active := active \cup {"mcp"};
    rereg := rereg + 1;
  end if;
end macro;

begin
Load:
  active := active \cup {"mcp"};
Session:
  if hideFirst then Hide(); else either skip; or Reregister(); end either; end if;
SessionB:
  if hideFirst then either skip; or Reregister(); end either; else Hide(); end if;
Runs:
  while runs < MaxRuns do
    either skip; or Reregister(); end either;
RunStart:
    if Variant # "session" then Hide(); end if;
FirstReq:
    firstReq := Append(firstReq, active);
Mid:
    either
      skip;
    or
      active := active \cup {"x"}; xLoaded := TRUE;
    or
      Reregister();
    end either;
RunEnd:
    runs := runs + 1;
  end while;
end algorithm *)
\* BEGIN TRANSLATION (chksum(pcal) = "a4a45125" /\ chksum(tla) = "166c6d82")
VARIABLES pc, hideFirst, active, xLoaded, firstReq, needless, rereg, runs

(* define statement *)
TypeOK ==
  /\ active \subseteq {"mcp", "x"}
  /\ needless \in Nat /\ rereg \in 0..MaxRereg /\ runs \in 0..MaxRuns


HiddenAtRunStart == \A r \in 1..Len(firstReq) : "mcp" \notin firstReq[r]


NoCollateral == xLoaded => "x" \in active


NoNeedlessSet == needless = 0


vars == << pc, hideFirst, active, xLoaded, firstReq, needless, rereg, runs >>

Init == (* Global variables *)
        /\ hideFirst \in BOOLEAN
        /\ active = {}
        /\ xLoaded = FALSE
        /\ firstReq = <<>>
        /\ needless = 0
        /\ rereg = 0
        /\ runs = 0
        /\ pc = "Load"

Load == /\ pc = "Load"
        /\ active' = (active \cup {"mcp"})
        /\ pc' = "Session"
        /\ UNCHANGED << hideFirst, xLoaded, firstReq, needless, rereg, runs >>

Session == /\ pc = "Session"
           /\ IF hideFirst
                 THEN /\ IF "mcp" \in active
                            THEN /\ active' = active \ {"mcp"}
                                 /\ UNCHANGED needless
                            ELSE /\ IF Variant = "run_always"
                                       THEN /\ needless' = needless + 1
                                       ELSE /\ TRUE
                                            /\ UNCHANGED needless
                                 /\ UNCHANGED active
                      /\ rereg' = rereg
                 ELSE /\ \/ /\ TRUE
                            /\ UNCHANGED <<active, rereg>>
                         \/ /\ IF rereg < MaxRereg
                                  THEN /\ active' = (active \cup {"mcp"})
                                       /\ rereg' = rereg + 1
                                  ELSE /\ TRUE
                                       /\ UNCHANGED << active, rereg >>
                      /\ UNCHANGED needless
           /\ pc' = "SessionB"
           /\ UNCHANGED << hideFirst, xLoaded, firstReq, runs >>

SessionB == /\ pc = "SessionB"
            /\ IF hideFirst
                  THEN /\ \/ /\ TRUE
                             /\ UNCHANGED <<active, rereg>>
                          \/ /\ IF rereg < MaxRereg
                                   THEN /\ active' = (active \cup {"mcp"})
                                        /\ rereg' = rereg + 1
                                   ELSE /\ TRUE
                                        /\ UNCHANGED << active, rereg >>
                       /\ UNCHANGED needless
                  ELSE /\ IF "mcp" \in active
                             THEN /\ active' = active \ {"mcp"}
                                  /\ UNCHANGED needless
                             ELSE /\ IF Variant = "run_always"
                                        THEN /\ needless' = needless + 1
                                        ELSE /\ TRUE
                                             /\ UNCHANGED needless
                                  /\ UNCHANGED active
                       /\ rereg' = rereg
            /\ pc' = "Runs"
            /\ UNCHANGED << hideFirst, xLoaded, firstReq, runs >>

Runs == /\ pc = "Runs"
        /\ IF runs < MaxRuns
              THEN /\ \/ /\ TRUE
                         /\ UNCHANGED <<active, rereg>>
                      \/ /\ IF rereg < MaxRereg
                               THEN /\ active' = (active \cup {"mcp"})
                                    /\ rereg' = rereg + 1
                               ELSE /\ TRUE
                                    /\ UNCHANGED << active, rereg >>
                   /\ pc' = "RunStart"
              ELSE /\ pc' = "Done"
                   /\ UNCHANGED << active, rereg >>
        /\ UNCHANGED << hideFirst, xLoaded, firstReq, needless, runs >>

RunStart == /\ pc = "RunStart"
            /\ IF Variant # "session"
                  THEN /\ IF "mcp" \in active
                             THEN /\ active' = active \ {"mcp"}
                                  /\ UNCHANGED needless
                             ELSE /\ IF Variant = "run_always"
                                        THEN /\ needless' = needless + 1
                                        ELSE /\ TRUE
                                             /\ UNCHANGED needless
                                  /\ UNCHANGED active
                  ELSE /\ TRUE
                       /\ UNCHANGED << active, needless >>
            /\ pc' = "FirstReq"
            /\ UNCHANGED << hideFirst, xLoaded, firstReq, rereg, runs >>

FirstReq == /\ pc = "FirstReq"
            /\ firstReq' = Append(firstReq, active)
            /\ pc' = "Mid"
            /\ UNCHANGED << hideFirst, active, xLoaded, needless, rereg, runs >>

Mid == /\ pc = "Mid"
       /\ \/ /\ TRUE
             /\ UNCHANGED <<active, xLoaded, rereg>>
          \/ /\ active' = (active \cup {"x"})
             /\ xLoaded' = TRUE
             /\ rereg' = rereg
          \/ /\ IF rereg < MaxRereg
                   THEN /\ active' = (active \cup {"mcp"})
                        /\ rereg' = rereg + 1
                   ELSE /\ TRUE
                        /\ UNCHANGED << active, rereg >>
             /\ UNCHANGED xLoaded
       /\ pc' = "RunEnd"
       /\ UNCHANGED << hideFirst, firstReq, needless, runs >>

RunEnd == /\ pc = "RunEnd"
          /\ runs' = runs + 1
          /\ pc' = "Runs"
          /\ UNCHANGED << hideFirst, active, xLoaded, firstReq, needless, 
                          rereg >>

(* Allow infinite stuttering to prevent deadlock on termination. *)
Terminating == pc = "Done" /\ UNCHANGED vars

Next == Load \/ Session \/ SessionB \/ Runs \/ RunStart \/ FirstReq \/ Mid
           \/ RunEnd
           \/ Terminating

Spec == Init /\ [][Next]_vars

Termination == <>(pc = "Done")

\* END TRANSLATION 
====
