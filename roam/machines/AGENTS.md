# Remote machines

Use a remote machine for heavy work, such as full test runs, builds and model checks. Send no secrets or personal data to it.

- **GitHub Codespace:** 4 dedicated cores, 16 GB. It uses a monthly quota while it runs, so it is off by default.
  1. Start it only when you need it. On This device, run `roam-codespace up`. Do this again before each new piece of work.
  2. In the next 10 minutes, start a subagent with its `location` on that machine. The work must run in this subagent.
  3. Do not stop it. Roam stops it 10 minutes after the last agent there ends. Another session can still use it.
  4. A background job or a terminal does not count as use, so run commands in the foreground. Copy the results at the end.
     A command without output for 3 hours does not count either.
- **InstaBox 1 to 4:** always on, no start or stop. Each shows 4 cores, but long full load can limit it to 1. Use them for
  small or short work.

`roam-codespace state` shows if the Codespace runs. When it is off, Roam cannot connect to it: this is correct, not a fault.
