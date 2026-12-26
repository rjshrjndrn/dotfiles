---- MODULE Paste ----
(* An image that a person pastes in pi-roam-tui (round R8).

     person --Ctrl+V--> editor: the label "@image 1"
        |                  |
        |                  +--attach--> Roam: an address
        |                  +--PUT-----> Roam: the file --200--> the mention
        +--Enter--> text + the mentions that are there now --> Roam

   Measured facts. 1 action = 1 await in the code:
   - Status 200 is the only proof that the file is on Roam. A question to Roam
     gives "readable" also for a file that is not there.
   - An answer can be lost after Roam has the file, come late, or never come.
   - A cut upload leaves no file.
   - Roam gives a queued text back with its mentions, for the same session.
   - The program takes the bytes and deletes the local file in 1 step, without
     an await. So no action here can leave that file.

   Rules, always true:
   - Proof: a message has a mention only of a file that Roam has.
   - Own: each mention of a message is of an image in its text, and of the
     session of the message.
   - Told: a message goes without an image of its text only after a notice.
   - OneTime: a message gives the model each image 1 time, also when the person
     copies the label in the text.
   - Clean: no upload goes on for a text that is sent, or for an old session.
   Enter never waits: `Enter` has no guard on an upload.

   True in the end (the program is fair, Roam and the network are not):
   - Ends: each upload ends. *)
EXTENDS Integers, FiniteSets

CONSTANTS MaxImage, MaxSession, MaxSend, MaxBack,
          WaitFor200, \* TRUE: the mention comes with status 200, not with the address
          CheckOwn,   \* TRUE: an answer counts only for an upload that goes on
          TellFirst,  \* TRUE: the first Enter with an image that is not ready only tells it
          Once,       \* TRUE: a label that comes again in a text is plain words
          Limit       \* TRUE: each call has a time limit

Image == 1..MaxImage

(* --algorithm Paste {
variables
  session = 1, sends = 0, backs = 0,
  text = {},                          \* the labels in the editor
  twice = {},                         \* those of them that are there 2 times
  ready = {},                         \* the mentions for the text in the editor
  told = {},                          \* the images that a notice names as "not in the message"
  up = [i \in Image |-> "no"],        \* "no", "attach", "put", "ready", "failed", "dropped"
  home = [i \in Image |-> 0],         \* the session of the paste
  onRoam = {},                        \* the files that Roam has
  late = {},                          \* the answers 200 that are on the way
  sent = {};

define {
  Goes(i) == up[i] \in {"attach", "put"}
  Drop(set) == [i \in Image |-> IF i \in set /\ (Goes(i) \/ up[i] = "failed") THEN "dropped" ELSE up[i]]
}

process (Person = "person") {
P: while (TRUE) {
    either { \* Ctrl+V. `up` makes each image a new one: a label never comes 2 times.
      with (i \in {x \in Image : up[x] = "no" /\ \A y \in 1..(x-1) : up[y] # "no"}) {
        up[i] := "attach"; home[i] := session; text := text \cup {i};
      }
    } or { \* copies a label in the text
      with (i \in text \ twice) { twice := twice \cup {i}; }
    } or { \* deletes or changes a label
      with (i \in text) { if (i \in twice) { twice := twice \ {i}; } else { text := text \ {i}; } }
    } or { \* Enter
      await text # {} /\ sends < MaxSend;
      with (missing = text \ ready) {
        if (TellFirst /\ ~(missing \subseteq told)) { told := told \cup missing; }
        else {
          sends := sends + 1;
          sent := sent \cup {[n |-> sends, in |-> session, text |-> text, has |-> IF CheckOwn THEN ready \cap text ELSE ready, told |-> told,
                              twice |-> twice, again |-> IF Once THEN {} ELSE twice \cap ready]};
          text := {}; twice := {}; ready := {}; told := {};
          \* Also an upload whose label is not in the text any more.
          up := IF CheckOwn THEN Drop(Image) ELSE up;
        }
      }
    } or { \* another session. The text stays; the next Enter tells of each image in it.
      await session < MaxSession;
      session := session + 1;
      told := {}; ready := {};
      up := IF CheckOwn THEN Drop(Image) ELSE up;
    } or { \* Roam gives a queued text back. The labels without an image went out of it at the Enter.
      with (m \in sent) {
        await backs < MaxBack /\ m.in = session;
        backs := backs + 1;
        sent := sent \ {m};
        twice := twice \cup (m.has \cap (m.twice \cup text));
        text := text \cup m.has; ready := ready \cup m.has;
      }
    }
  }
}

\* The upload of 1 image. The calls of Roam are not fair: they can stay open.
process (Upload \in Image) {
U: while (TRUE) {
    either { \* the address
      await up[self] = "attach";
      up[self] := "put";
      if (~WaitFor200) { ready := ready \cup {self}; };
    } or { \* Roam has the whole file
      await up[self] = "put" /\ self \notin onRoam;
      onRoam := onRoam \cup {self}; late := late \cup {self};
    } or { \* the answer 200, also late
      await self \in late;
      late := late \ {self};
      if (up[self] = "put" \/ ~CheckOwn) {
        up[self] := "ready"; ready := ready \cup {self}; told := told \ {self};
      };
    } or { \* an error, a loss of the connection
      await Goes(self);
      up[self] := "failed";
    }
  }
}

fair process (Clock = "clock") {
C: while (TRUE) {
    with (i \in {x \in Image : Goes(x)}) {
      await Limit;
      up[i] := "failed";
    }
  }
}
} *)
\* BEGIN TRANSLATION
VARIABLES session, sends, backs, text, twice, ready, told, up, home, onRoam, 
          late, sent

(* define statement *)
Goes(i) == up[i] \in {"attach", "put"}
Drop(set) == [i \in Image |-> IF i \in set /\ (Goes(i) \/ up[i] = "failed") THEN "dropped" ELSE up[i]]


vars == << session, sends, backs, text, twice, ready, told, up, home, onRoam, 
           late, sent >>

ProcSet == {"person"} \cup (Image) \cup {"clock"}

Init == (* Global variables *)
        /\ session = 1
        /\ sends = 0
        /\ backs = 0
        /\ text = {}
        /\ twice = {}
        /\ ready = {}
        /\ told = {}
        /\ up = [i \in Image |-> "no"]
        /\ home = [i \in Image |-> 0]
        /\ onRoam = {}
        /\ late = {}
        /\ sent = {}

Person == /\ \/ /\ \E i \in {x \in Image : up[x] = "no" /\ \A y \in 1..(x-1) : up[y] # "no"}:
                     /\ up' = [up EXCEPT ![i] = "attach"]
                     /\ home' = [home EXCEPT ![i] = session]
                     /\ text' = (text \cup {i})
                /\ UNCHANGED <<session, sends, backs, twice, ready, told, sent>>
             \/ /\ \E i \in text \ twice:
                     twice' = (twice \cup {i})
                /\ UNCHANGED <<session, sends, backs, text, ready, told, up, home, sent>>
             \/ /\ \E i \in text:
                     IF i \in twice
                        THEN /\ twice' = twice \ {i}
                             /\ text' = text
                        ELSE /\ text' = text \ {i}
                             /\ twice' = twice
                /\ UNCHANGED <<session, sends, backs, ready, told, up, home, sent>>
             \/ /\ text # {} /\ sends < MaxSend
                /\ LET missing == text \ ready IN
                     IF TellFirst /\ ~(missing \subseteq told)
                        THEN /\ told' = (told \cup missing)
                             /\ UNCHANGED << sends, text, twice, ready, up, 
                                             sent >>
                        ELSE /\ sends' = sends + 1
                             /\ sent' = (sent \cup {[n |-> sends', in |-> session, text |-> text, has |-> IF CheckOwn THEN ready \cap text ELSE ready, told |-> told,
                                                     twice |-> twice, again |-> IF Once THEN {} ELSE twice \cap ready]})
                             /\ text' = {}
                             /\ twice' = {}
                             /\ ready' = {}
                             /\ told' = {}
                             /\ up' = IF CheckOwn THEN Drop(Image) ELSE up
                /\ UNCHANGED <<session, backs, home>>
             \/ /\ session < MaxSession
                /\ session' = session + 1
                /\ told' = {}
                /\ ready' = {}
                /\ up' = IF CheckOwn THEN Drop(Image) ELSE up
                /\ UNCHANGED <<sends, backs, text, twice, home, sent>>
             \/ /\ \E m \in sent:
                     /\ backs < MaxBack /\ m.in = session
                     /\ backs' = backs + 1
                     /\ sent' = sent \ {m}
                     /\ twice' = (twice \cup (m.has \cap (m.twice \cup text)))
                     /\ text' = (text \cup m.has)
                     /\ ready' = (ready \cup m.has)
                /\ UNCHANGED <<session, sends, told, up, home>>
          /\ UNCHANGED << onRoam, late >>

Upload(self) == /\ \/ /\ up[self] = "attach"
                      /\ up' = [up EXCEPT ![self] = "put"]
                      /\ IF ~WaitFor200
                            THEN /\ ready' = (ready \cup {self})
                            ELSE /\ TRUE
                                 /\ ready' = ready
                      /\ UNCHANGED <<told, onRoam, late>>
                   \/ /\ up[self] = "put" /\ self \notin onRoam
                      /\ onRoam' = (onRoam \cup {self})
                      /\ late' = (late \cup {self})
                      /\ UNCHANGED <<ready, told, up>>
                   \/ /\ self \in late
                      /\ late' = late \ {self}
                      /\ IF up[self] = "put" \/ ~CheckOwn
                            THEN /\ up' = [up EXCEPT ![self] = "ready"]
                                 /\ ready' = (ready \cup {self})
                                 /\ told' = told \ {self}
                            ELSE /\ TRUE
                                 /\ UNCHANGED << ready, told, up >>
                      /\ UNCHANGED onRoam
                   \/ /\ Goes(self)
                      /\ up' = [up EXCEPT ![self] = "failed"]
                      /\ UNCHANGED <<ready, told, onRoam, late>>
                /\ UNCHANGED << session, sends, backs, text, twice, home, sent >>

Clock == /\ \E i \in {x \in Image : Goes(x)}:
              /\ Limit
              /\ up' = [up EXCEPT ![i] = "failed"]
         /\ UNCHANGED << session, sends, backs, text, twice, ready, told, home, 
                         onRoam, late, sent >>

Next == Person \/ Clock
           \/ (\E self \in Image: Upload(self))

Spec == /\ Init /\ [][Next]_vars
        /\ WF_vars(Clock)

\* END TRANSLATION

States == {"no", "attach", "put", "ready", "failed", "dropped"}
TypeOK ==
  /\ session \in 1..MaxSession /\ sends \in 0..MaxSend /\ backs \in 0..MaxBack
  /\ text \subseteq Image /\ twice \subseteq text /\ ready \subseteq Image /\ told \subseteq Image
  /\ up \in [Image -> States] /\ home \in [Image -> 0..MaxSession]
  /\ late \subseteq onRoam /\ onRoam \subseteq Image

Proof == \A m \in sent : m.has \subseteq onRoam
Own == \A m \in sent : m.has \subseteq m.text /\ \A i \in m.has : home[i] = m.in
Told == \A m \in sent : m.text \ m.has \subseteq m.told
\* `again`: the images that Roam gets a second mention for.
OneTime == \A m \in sent : m.again = {}
Clean == \A i \in Image : Goes(i) => home[i] = session /\ \A m \in sent : m.in = session => i \notin m.text
Ends == \A i \in Image : Goes(i) ~> ~Goes(i)

\* Must fail: the design sends images.
NoImage == \A m \in sent : m.has = {}
\* Must fail: a second Enter sends the text without its image.
NoMissing == \A m \in sent : m.text \subseteq m.has
\* Must fail: a message goes with an image whose label is there 2 times.
NoTwice == \A m \in sent : m.has \cap m.twice = {}
\* Must fail: an image comes back with its text, and goes again.
NoAgain == ~(backs = 1 /\ \E m \in sent : m.n = 2 /\ m.has # {})
\* Must fail: a late 200 finds that its text is away.
NoLate == \A i \in late : up[i] # "dropped"
====
