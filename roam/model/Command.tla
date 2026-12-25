---- MODULE Command ----
(* Esc during a `!command` of a person, while the agent runs too (round R15).

     person --"!cmd" Enter--> terminal --run--> Roam: the command --end--> terminal --> screen
        |                        |
        +--looks at the screen---+
        +--Esc--> stops the command, or the run of the agent

   Measured facts. 1 action = 1 event in the terminal:
   - The command ends at any time, also between the look of the person and the key.
   - The end is on the screen some time after the terminal knows it.
   - The run of the agent also ends at any time, and another client can start one.

   The assumption of the guard: a person who sees the end does not press Esc for the
   command later than the guard time. Thus `Expire` waits until the person saw the end.

   Rule, always true:
   - Meant: an Esc for the command never stops the run of the agent. *)
EXTENDS Naturals

CONSTANTS MaxCommand, \* the commands of the person
          Guard       \* TRUE: just after the end of a command, Esc gives only a notice

VARIABLES cmd,    \* "none", "runs", "ended": ended a moment ago
          run,    \* the agent runs
          looks,  \* what the person believes: a command runs
          count,
          wrong,  \* an Esc for the command stopped the run
          stops   \* an Esc for the run stopped it
vars == <<cmd, run, looks, count, wrong, stops>>

TypeOK == /\ cmd \in {"none", "runs", "ended"} /\ run \in BOOLEAN /\ looks \in BOOLEAN
          /\ count \in 0..MaxCommand /\ wrong \in BOOLEAN /\ stops \in BOOLEAN

Init == cmd = "none" /\ run = FALSE /\ looks = FALSE /\ count = 0 /\ wrong = FALSE /\ stops = FALSE

Start == /\ cmd # "runs" /\ count < MaxCommand
         /\ cmd' = "runs" /\ looks' = TRUE /\ count' = count + 1
         /\ UNCHANGED <<run, wrong, stops>>
End == cmd = "runs" /\ cmd' = "ended" /\ UNCHANGED <<run, looks, count, wrong, stops>>
See == looks # (cmd = "runs") /\ looks' = (cmd = "runs") /\ UNCHANGED <<cmd, run, count, wrong, stops>>
Expire == cmd = "ended" /\ ~looks /\ cmd' = "none" /\ UNCHANGED <<run, looks, count, wrong, stops>>
Agent == run' = ~run /\ UNCHANGED <<cmd, looks, count, wrong, stops>>

(* Esc: first the command, then the notice of the guard, then the run. *)
Esc == \/ cmd = "runs" /\ cmd' = "ended" /\ UNCHANGED <<run, looks, count, wrong, stops>>
       \/ /\ cmd # "runs" /\ ~(Guard /\ cmd = "ended") /\ run
          /\ run' = FALSE /\ wrong' = (wrong \/ looks) /\ stops' = (stops \/ ~looks)
          /\ UNCHANGED <<cmd, looks, count>>

Next == Start \/ End \/ See \/ Expire \/ Agent \/ Esc
Spec == Init /\ [][Next]_vars

Meant == ~wrong
NoStop == ~stops
====
