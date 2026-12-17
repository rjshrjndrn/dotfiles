---- MODULE PromptChain ----
(***************************************************************************)
(* Design model of two before_agent_start handlers that change the system *)
(* prompt: skill-filter.ts and the omp next rule (prediction-module.ts).    *)
(*                                                                         *)
(* Pi (runner.js emitBeforeAgentStart) runs the handlers in extension      *)
(* order on one shared options object. A handler can:                      *)
(*   - edit the options (skills, sections). Later handlers see the edit.   *)
(*   - return a systemPrompt. Pi stores it as forceSystemPrompt, and the   *)
(*     render (system-prompt.js) then returns that text as is. Later edits *)
(*     to the options have no effect on the prompt.                        *)
(* Each turn starts again from the base options.                           *)
(*                                                                         *)
(*   filter = hide skills outside the project, add <hidden_skills>         *)
(*   next   = TUI only: add the <next> rule                                *)
(*                                                                         *)
(* Fixed = FALSE: next returns a systemPrompt (the code today).            *)
(* Fixed = TRUE:  next adds a prompt section, like filter.                 *)
(* The extension order comes from file names, so the model checks every    *)
(* order.                                                                  *)
(***************************************************************************)
EXTENDS Integers, Sequences

CONSTANTS
  Fixed,     \* TRUE: next adds a section. FALSE: next returns a systemPrompt
  MaxTurns   \* agent runs in one session

Exts == {"filter", "next"}
Orders == {o \in [1..2 -> Exts] : o[1] # o[2]}
Prompts == [skills : {"all", "visible"}, sections : SUBSET {"hidden", "next"}]
Base == [skills |-> "all", sections |-> {}, forced |-> FALSE,
         force |-> [skills |-> "all", sections |-> {}]]

\* What pi sends: the forced text if a handler returned one, else the options.
Render(o) == IF o.forced
               THEN o.force
               ELSE [skills |-> o.skills, sections |-> o.sections]

(* --algorithm PromptChain
variables
  mode \in {"tui", "print"},
  order \in Orders,
  opts = Base,
  i = 1,
  sent = <<>>;   \* the system prompt of each turn

define
  TypeOK ==
    /\ opts.skills \in {"all", "visible"}
    /\ opts.sections \subseteq {"hidden", "next"}
    /\ opts.forced \in BOOLEAN
    /\ opts.force \in Prompts
    /\ \A t \in 1..Len(sent) : sent[t] \in Prompts

  \* The filter result reaches the model in every turn and every mode.
  FilterKept ==
    \A t \in 1..Len(sent) :
      sent[t].skills = "visible" /\ "hidden" \in sent[t].sections

  \* The next rule is in the prompt in the TUI, and only there.
  NextOnlyInTui ==
    \A t \in 1..Len(sent) : ("next" \in sent[t].sections) <=> (mode = "tui")

  \* The same prompt each turn, so the prompt cache stays valid.
  SamePromptEachTurn ==
    \A t \in 1..Len(sent) : sent[t] = sent[1]
end define;

begin
Turn:
  while Len(sent) < MaxTurns do
    opts := Base;
    i := 1;
Hook:
    while i <= 2 do
      if order[i] = "filter" then
        opts := [opts EXCEPT !.skills = "visible", !.sections = @ \cup {"hidden"}];
      elsif mode = "tui" then
        if Fixed then
          opts.sections := opts.sections \cup {"next"};
        elsif "next" \notin Render(opts).sections then
          \* event.systemPrompt.endsWith(NEXT_RULE) is FALSE: return a forced prompt
          opts := [opts EXCEPT !.forced = TRUE,
                     !.force = [Render(opts) EXCEPT !.sections = @ \cup {"next"}]];
        end if;
      end if;
      i := i + 1;
    end while;
Send:
    sent := Append(sent, Render(opts));
  end while;
end algorithm *)
\* BEGIN TRANSLATION (chksum(pcal) = "4a4790e" /\ chksum(tla) = "f8cc0056")
VARIABLES pc, mode, order, opts, i, sent

(* define statement *)
TypeOK ==
  /\ opts.skills \in {"all", "visible"}
  /\ opts.sections \subseteq {"hidden", "next"}
  /\ opts.forced \in BOOLEAN
  /\ opts.force \in Prompts
  /\ \A t \in 1..Len(sent) : sent[t] \in Prompts


FilterKept ==
  \A t \in 1..Len(sent) :
    sent[t].skills = "visible" /\ "hidden" \in sent[t].sections


NextOnlyInTui ==
  \A t \in 1..Len(sent) : ("next" \in sent[t].sections) <=> (mode = "tui")


SamePromptEachTurn ==
  \A t \in 1..Len(sent) : sent[t] = sent[1]


vars == << pc, mode, order, opts, i, sent >>

Init == (* Global variables *)
        /\ mode \in {"tui", "print"}
        /\ order \in Orders
        /\ opts = Base
        /\ i = 1
        /\ sent = <<>>
        /\ pc = "Turn"

Turn == /\ pc = "Turn"
        /\ IF Len(sent) < MaxTurns
              THEN /\ opts' = Base
                   /\ i' = 1
                   /\ pc' = "Hook"
              ELSE /\ pc' = "Done"
                   /\ UNCHANGED << opts, i >>
        /\ UNCHANGED << mode, order, sent >>

Hook == /\ pc = "Hook"
        /\ IF i <= 2
              THEN /\ IF order[i] = "filter"
                         THEN /\ opts' = [opts EXCEPT !.skills = "visible", !.sections = @ \cup {"hidden"}]
                         ELSE /\ IF mode = "tui"
                                    THEN /\ IF Fixed
                                               THEN /\ opts' = [opts EXCEPT !.sections = opts.sections \cup {"next"}]
                                               ELSE /\ IF "next" \notin Render(opts).sections
                                                          THEN /\ opts' = [opts EXCEPT !.forced = TRUE,
                                                                             !.force = [Render(opts) EXCEPT !.sections = @ \cup {"next"}]]
                                                          ELSE /\ TRUE
                                                               /\ opts' = opts
                                    ELSE /\ TRUE
                                         /\ opts' = opts
                   /\ i' = i + 1
                   /\ pc' = "Hook"
              ELSE /\ pc' = "Send"
                   /\ UNCHANGED << opts, i >>
        /\ UNCHANGED << mode, order, sent >>

Send == /\ pc = "Send"
        /\ sent' = Append(sent, Render(opts))
        /\ pc' = "Turn"
        /\ UNCHANGED << mode, order, opts, i >>

(* Allow infinite stuttering to prevent deadlock on termination. *)
Terminating == pc = "Done" /\ UNCHANGED vars

Next == Turn \/ Hook \/ Send
           \/ Terminating

Spec == Init /\ [][Next]_vars

Termination == <>(pc = "Done")

\* END TRANSLATION 
====
