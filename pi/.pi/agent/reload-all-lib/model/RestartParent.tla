---- MODULE RestartParent ----
(***************************************************************************)
(* Design model of the parent lookup for /restart-self (reload-all.ts      *)
(* parentName, restart.ts restartPlan). The plan types "pi" into the pane  *)
(* when the parent is a shell, respawns the pane when the parent is the    *)
(* tmux server, and skips for any other parent.                            *)
(*                                                                         *)
(* Facts (measured 2026-12-17, verify on OS updates):                      *)
(*  - macOS has no /proc, so the /proc read throws.                        *)
(*  - macOS `ps -o comm= -p <pid>` gives "-zsh" (login shell), "zsh",      *)
(*    "bash", "/bin/sh" (path form), "tmux" (server), exit 1 if no pid.    *)
(*  - Linux /proc/<pid>/comm gives a bare name, "tmux: server" for tmux.   *)
(*  - If the parent exits, the new parent is init (systemd / launchd).     *)
(*                                                                         *)
(* Variant:                                                                *)
(*   "proc_only"  read /proc only, else "unknown" (the old code)           *)
(*   "ps_raw"     fall back to ps, match its output as it is               *)
(*   "ps_base"    fall back to ps, match the basename (the fix)            *)
(***************************************************************************)
EXTENDS TLC

CONSTANTS Variant

Shells == {"login_zsh", "zsh", "bin_sh"}
Parents == Shells \cup {"tmux", "nvim", "init"}

\* /proc/<ppid>/comm. "FAIL": the read throws.
ProcComm(os, p) ==
  IF os = "mac" THEN "FAIL" ELSE
  CASE p = "login_zsh" -> "zsh"
    [] p = "zsh"       -> "zsh"
    [] p = "bin_sh"    -> "sh"
    [] p = "tmux"      -> "tmux: server"
    [] p = "nvim"      -> "nvim"
    [] p = "init"      -> "systemd"

\* ps -o comm= -p <ppid>. On Linux it is the same field as /proc comm.
PsComm(os, p) ==
  IF os = "linux" THEN ProcComm(os, p) ELSE
  CASE p = "login_zsh" -> "-zsh"
    [] p = "zsh"       -> "zsh"
    [] p = "bin_sh"    -> "/bin/sh"
    [] p = "tmux"      -> "tmux"
    [] p = "nvim"      -> "/opt/homebrew/bin/nvim"
    [] p = "init"      -> "/sbin/launchd"

\* Basename, as a table of the path forms above (TLC has no string split).
Base(c) ==
  CASE c = "/bin/sh"                -> "sh"
    [] c = "/opt/homebrew/bin/nvim" -> "nvim"
    [] c = "/sbin/launchd"          -> "launchd"
    [] OTHER                        -> c

\* restartPlan: strip a leading "-", then match (restart.ts SHELLS, startsWith "tmux").
Plan(c) ==
  LET s == IF c = "-zsh" THEN "zsh" ELSE c IN
  CASE s \in {"zsh", "bash", "fish", "sh", "dash", "ksh"} -> "type"
    [] c \in {"tmux", "tmux: server"}                    -> "respawn"
    [] OTHER                                             -> "skip"

Expected(p) == IF p \in Shells THEN "type" ELSE IF p = "tmux" THEN "respawn" ELSE "skip"

(* --algorithm RestartParent
variables
  os \in {"linux", "mac"},
  parent \in Parents,
  psFails \in BOOLEAN,   \* ps exits non-zero (the pid is gone)
  comm = "none",
  action = "none";

define
  TypeOK == action \in {"none", "type", "respawn", "skip"}

  \* Never type into, or respawn, a pane that does not belong to that parent.
  NeverWrongPane ==
    /\ action = "type" => parent \in Shells
    /\ action = "respawn" => parent = "tmux"

  \* When the lookup can see the parent, the plan matches it on every OS.
  RestartsWhenSeen == (pc = "Done" /\ ~psFails) => action = Expected(parent)
end define;

begin
Lookup:
  if ProcComm(os, parent) # "FAIL" then
    comm := ProcComm(os, parent);
  elsif Variant # "proc_only" /\ ~psFails then
    comm := PsComm(os, parent);
  else
    comm := "unknown";
  end if;
Decide:
  action := Plan(IF Variant = "ps_base" THEN Base(comm) ELSE comm);
end algorithm *)
\* BEGIN TRANSLATION (chksum(pcal) = "f4df8f02" /\ chksum(tla) = "dd2fbe37")
VARIABLES pc, os, parent, psFails, comm, action

(* define statement *)
TypeOK == action \in {"none", "type", "respawn", "skip"}


NeverWrongPane ==
  /\ action = "type" => parent \in Shells
  /\ action = "respawn" => parent = "tmux"


RestartsWhenSeen == (pc = "Done" /\ ~psFails) => action = Expected(parent)


vars == << pc, os, parent, psFails, comm, action >>

Init == (* Global variables *)
        /\ os \in {"linux", "mac"}
        /\ parent \in Parents
        /\ psFails \in BOOLEAN
        /\ comm = "none"
        /\ action = "none"
        /\ pc = "Lookup"

Lookup == /\ pc = "Lookup"
          /\ IF ProcComm(os, parent) # "FAIL"
                THEN /\ comm' = ProcComm(os, parent)
                ELSE /\ IF Variant # "proc_only" /\ ~psFails
                           THEN /\ comm' = PsComm(os, parent)
                           ELSE /\ comm' = "unknown"
          /\ pc' = "Decide"
          /\ UNCHANGED << os, parent, psFails, action >>

Decide == /\ pc = "Decide"
          /\ action' = Plan(IF Variant = "ps_base" THEN Base(comm) ELSE comm)
          /\ pc' = "Done"
          /\ UNCHANGED << os, parent, psFails, comm >>

(* Allow infinite stuttering to prevent deadlock on termination. *)
Terminating == pc = "Done" /\ UNCHANGED vars

Next == Lookup \/ Decide
           \/ Terminating

Spec == Init /\ [][Next]_vars

Termination == <>(pc = "Done")

\* END TRANSLATION 
====
