---------------------------- MODULE NordProxy ----------------------------
(* Design B of the Zen Nord proxy extension.
   proxy.onRequest asks NextDNS b1de97 (Firefox DoH, TRR) for a verdict.
   ok      -> Nord HTTPS proxy
   blocked -> dead proxy (localhost:9), the request fails
   error   -> dead proxy (fail closed)
   The extension is off -> direct (the user asked for no proxy).

   Assumptions, to prove in the spike:
   TrrViaListener : the TRR request to dns.nextdns.io also goes through
                    proxy.onRequest (worst case: TRUE).
   FailoverDirect : Firefox goes direct when the proxy is down
                    (pref network.proxy.failover_direct).
   UseBypass      : the listener sends the TRR request to Nord without
                    a DNS check (design choice). *)
EXTENDS TLC

CONSTANTS UseBypass, FailoverDirect, TrrViaListener

TRR     == "trr"
Hosts   == {"good", "bad"}
Blocked == {"bad"}
Reqs    == Hosts \cup (IF TrrViaListener THEN {TRR} ELSE {})

(* --algorithm NordProxy
variables
  enabled \in BOOLEAN,              \* extension switch
  dohUp \in BOOLEAN,                \* NextDNS reachable
  nordUp \in BOOLEAN,               \* Nord proxy reachable
  snap = [r \in Reqs |-> FALSE],    \* switch value when the listener ran
  decision = [r \in Reqs |-> "none"],
  outcome = [r \in Reqs |-> "pending"];

define
  TrrDone == IF TrrViaListener THEN outcome[TRR] # "pending" ELSE TRUE
  TrrOk   == IF TrrViaListener THEN outcome[TRR] \in {"sent_nord", "sent_direct"} ELSE TRUE

  TypeOK ==
    /\ decision \in [Reqs -> {"none", "direct", "nord", "dead"}]
    /\ outcome \in [Reqs -> {"pending", "sent_nord", "sent_direct", "blocked", "failed"}]

  \* The extension is on -> no request goes direct.
  NoLeak == \A r \in Reqs : outcome[r] = "sent_direct" => ~snap[r]
  \* A host that NextDNS blocks never reaches Nord.
  NoBlockedViaNord == \A r \in Reqs : outcome[r] = "sent_nord" => r \notin Blocked
  \* Every request gets an outcome.
  AllAnswered == <>(\A r \in Reqs : outcome[r] # "pending")
end define;

\* The user can flip the switch one time, at any moment.
process user = "user"
begin
  U: enabled := ~enabled;
end process;

fair process req \in Reqs
variables verdict = "none";
begin
  Listen:
    snap[self] := enabled;
    if ~enabled then
      decision[self] := "direct";
      goto Send;
    elsif self = TRR /\ UseBypass then
      decision[self] := "nord";
      goto Send;
    end if;
  Resolve:
    \* browser.dns.resolve(host): waits for the TRR request.
    await TrrDone;
    verdict := IF dohUp /\ TrrOk
                 THEN (IF self \in Blocked THEN "blocked" ELSE "ok")
                 ELSE "error";
  Decide:
    decision[self] := IF verdict = "ok" THEN "nord" ELSE "dead";
  Send:
    if decision[self] = "direct" then
      outcome[self] := "sent_direct";
    elsif decision[self] = "dead" then
      outcome[self] := "blocked";
    elsif nordUp then
      outcome[self] := "sent_nord";
    elsif FailoverDirect then
      outcome[self] := "sent_direct";
    else
      outcome[self] := "failed";
    end if;
end process;
end algorithm; *)
\* BEGIN TRANSLATION (chksum(pcal) = "a1f2ec20" /\ chksum(tla) = "ee40af15")
VARIABLES pc, enabled, dohUp, nordUp, snap, decision, outcome

(* define statement *)
TrrDone == IF TrrViaListener THEN outcome[TRR] # "pending" ELSE TRUE
TrrOk   == IF TrrViaListener THEN outcome[TRR] \in {"sent_nord", "sent_direct"} ELSE TRUE

TypeOK ==
  /\ decision \in [Reqs -> {"none", "direct", "nord", "dead"}]
  /\ outcome \in [Reqs -> {"pending", "sent_nord", "sent_direct", "blocked", "failed"}]


NoLeak == \A r \in Reqs : outcome[r] = "sent_direct" => ~snap[r]

NoBlockedViaNord == \A r \in Reqs : outcome[r] = "sent_nord" => r \notin Blocked

AllAnswered == <>(\A r \in Reqs : outcome[r] # "pending")

VARIABLE verdict

vars == << pc, enabled, dohUp, nordUp, snap, decision, outcome, verdict >>

ProcSet == {"user"} \cup (Reqs)

Init == (* Global variables *)
        /\ enabled \in BOOLEAN
        /\ dohUp \in BOOLEAN
        /\ nordUp \in BOOLEAN
        /\ snap = [r \in Reqs |-> FALSE]
        /\ decision = [r \in Reqs |-> "none"]
        /\ outcome = [r \in Reqs |-> "pending"]
        (* Process req *)
        /\ verdict = [self \in Reqs |-> "none"]
        /\ pc = [self \in ProcSet |-> CASE self = "user" -> "U"
                                        [] self \in Reqs -> "Listen"]

U == /\ pc["user"] = "U"
     /\ enabled' = ~enabled
     /\ pc' = [pc EXCEPT !["user"] = "Done"]
     /\ UNCHANGED << dohUp, nordUp, snap, decision, outcome, verdict >>

user == U

Listen(self) == /\ pc[self] = "Listen"
                /\ snap' = [snap EXCEPT ![self] = enabled]
                /\ IF ~enabled
                      THEN /\ decision' = [decision EXCEPT ![self] = "direct"]
                           /\ pc' = [pc EXCEPT ![self] = "Send"]
                      ELSE /\ IF self = TRR /\ UseBypass
                                 THEN /\ decision' = [decision EXCEPT ![self] = "nord"]
                                      /\ pc' = [pc EXCEPT ![self] = "Send"]
                                 ELSE /\ pc' = [pc EXCEPT ![self] = "Resolve"]
                                      /\ UNCHANGED decision
                /\ UNCHANGED << enabled, dohUp, nordUp, outcome, verdict >>

Resolve(self) == /\ pc[self] = "Resolve"
                 /\ TrrDone
                 /\ verdict' = [verdict EXCEPT ![self] = IF dohUp /\ TrrOk
                                                           THEN (IF self \in Blocked THEN "blocked" ELSE "ok")
                                                           ELSE "error"]
                 /\ pc' = [pc EXCEPT ![self] = "Decide"]
                 /\ UNCHANGED << enabled, dohUp, nordUp, snap, decision, 
                                 outcome >>

Decide(self) == /\ pc[self] = "Decide"
                /\ decision' = [decision EXCEPT ![self] = IF verdict[self] = "ok" THEN "nord" ELSE "dead"]
                /\ pc' = [pc EXCEPT ![self] = "Send"]
                /\ UNCHANGED << enabled, dohUp, nordUp, snap, outcome, verdict >>

Send(self) == /\ pc[self] = "Send"
              /\ IF decision[self] = "direct"
                    THEN /\ outcome' = [outcome EXCEPT ![self] = "sent_direct"]
                    ELSE /\ IF decision[self] = "dead"
                               THEN /\ outcome' = [outcome EXCEPT ![self] = "blocked"]
                               ELSE /\ IF nordUp
                                          THEN /\ outcome' = [outcome EXCEPT ![self] = "sent_nord"]
                                          ELSE /\ IF FailoverDirect
                                                     THEN /\ outcome' = [outcome EXCEPT ![self] = "sent_direct"]
                                                     ELSE /\ outcome' = [outcome EXCEPT ![self] = "failed"]
              /\ pc' = [pc EXCEPT ![self] = "Done"]
              /\ UNCHANGED << enabled, dohUp, nordUp, snap, decision, verdict >>

req(self) == Listen(self) \/ Resolve(self) \/ Decide(self) \/ Send(self)

(* Allow infinite stuttering to prevent deadlock on termination. *)
Terminating == /\ \A self \in ProcSet: pc[self] = "Done"
               /\ UNCHANGED vars

Next == user
           \/ (\E self \in Reqs: req(self))
           \/ Terminating

Spec == /\ Init /\ [][Next]_vars
        /\ \A self \in Reqs : WF_vars(req(self))

Termination == <>(\A self \in ProcSet: pc[self] = "Done")

\* END TRANSLATION 
=============================================================================
