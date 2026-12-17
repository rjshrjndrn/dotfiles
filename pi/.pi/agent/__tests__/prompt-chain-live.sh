#!/usr/bin/env bash
# Spec: omp-lib/model/PromptChain.tla. With all extensions loaded, the TUI
# prompt keeps the skill-filter result and has the omp next rule:
#   dotfiles:     the dotfiles skills + omarchy (alwaysLoad), <hidden_skills>, next rule
#   temp git dir: omarchy only, <hidden_skills>, next rule
#   print mode:   filter result, no next rule
# Needs tmux. Costs four cheap model calls. Run: bash __tests__/prompt-chain-live.sh
set -uo pipefail
MODEL=anthropic/claude-sonnet-5-5
WS=$(mktemp -d /tmp/prompt-chain.XXXX)
SES=pc-live-$$
trap 'tmux kill-session -t $SES 2>/dev/null; rm -rf "$WS"' EXIT

cat >"$WS/dump.ts" <<'EOF'
import { existsSync, writeFileSync } from "node:fs";
export default function (pi: any) {
	pi.on("before_provider_request", (event: any) => {
		const f = process.env.DUMP!;
		if (!existsSync(f)) writeFileSync(f, event.payload.system.map((b: any) => b.text).join("\n"));
	});
}
EOF

# tui <dir> <name>: one turn in the TUI, the system prompt goes to $WS/<name>.txt
tui() {
  tmux new-session -d -s "$SES" -x 200 -y 50 -c "$1" \
    "DUMP=$WS/$2.txt pi --approve --no-session --model $MODEL -e $WS/dump.ts"
  sleep 10
  tmux send-keys -t "$SES" "Reply with: ok" Enter
  for _ in $(seq 1 40); do [ -s "$WS/$2.txt" ] && break; sleep 2; done
  tmux kill-session -t "$SES"
}
print_mode() {
  (cd "$1" && DUMP="$WS/$2.txt" pi --approve --no-session --print --model $MODEL -e "$WS/dump.ts" "Reply with: ok" >/dev/null 2>&1)
}
skills() { grep -o '<name>[^<]*' "$WS/$1.txt" | cut -c7- | sort | tr '\n' ' '; }
has() { grep -q "$2" "$WS/$1.txt"; }

fail=0
ok() { if eval "$2"; then echo "PASS $1"; else echo "FAIL $1"; fail=1; fi; }

mkdir -p "$WS/plain"; git -C "$WS/plain" init -q
tui ~/dotfiles dot
tui "$WS/plain" plain
print_mode "$WS/plain" plainprint

DOT_SKILLS=$(skills dot)
ok "tui dotfiles: no skill from outside dotfiles except omarchy" \
  '! grep -qE "(^| )(last30days|valen-swing|brainstorming|omarchy-make-app)( |$)" <<<"$DOT_SKILLS"'
ok "tui dotfiles: dolly + omarchy listed" 'grep -q "dolly " <<<"$DOT_SKILLS" && grep -qE "(^| )omarchy " <<<"$DOT_SKILLS"'
ok "tui dotfiles: <hidden_skills>" 'has dot "<hidden_skills>"'
ok "tui dotfiles: next rule" 'has dot "<next>X</next>"'
ok "tui temp dir: only omarchy listed" '[ "$(skills plain)" = "omarchy " ]'
ok "tui temp dir: <hidden_skills>" 'has plain "<hidden_skills>"'
ok "tui temp dir: next rule" 'has plain "<next>X</next>"'
ok "print temp dir: only omarchy listed" '[ "$(skills plainprint)" = "omarchy " ]'
ok "print temp dir: no next rule" '! has plainprint "<next>X</next>"'
[ $fail = 0 ] || echo "dotfiles skills: $DOT_SKILLS | temp: $(skills plain)"
exit $fail
