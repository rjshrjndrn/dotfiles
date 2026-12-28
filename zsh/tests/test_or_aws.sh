#!/usr/bin/env bash
# Spec: `or-aws` makes an MFA session from the long-term key and the OTP in gopass, and saves
# it in the AWS profile default-tmp. It needs no other local file. When a step fails, the
# shell and the old session stay as they are.
# Uses real gopass and `aws configure` in a temp HOME. `aws sts` is a stub: no network.
set -u
ALIASES="$(cd "$(dirname "$0")/.." && pwd)/.aliases"
GOPASS_BIN="$(mise which gopass 2>/dev/null || command -v gopass)"
AWS_BIN="$(mise which aws 2>/dev/null || command -v aws)"
T="$(mktemp -d /tmp/or-aws-test.XXXXXX)"
export HOME="$T" GOPASS_HOMEDIR="$T" XDG_RUNTIME_DIR="$T/run" GOPASS_NO_NOTIFY=true GOPASS_AGE_PASSWORD=1234
export PATH="$T/bin:$(dirname "$GOPASS_BIN"):$PATH"
unset AWS_PROFILE AWS_CONFIG_FILE AWS_SHARED_CREDENTIALS_FILE AWS_REGION AWS_DEFAULT_REGION
unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN AWS_SECURITY_TOKEN
trap 'rm -rf "$T"' EXIT
fails=0
check() { [ "$2" = "$3" ] || { echo "FAIL: $1: want [$2] got [$3]"; fails=$((fails + 1)); }; }

mkdir -p "$T/run" "$T/bin"
git config --global user.name t && git config --global user.email t@t
gopass config age.agent-enabled false >/dev/null
gopass age identities keygen </dev/null >/dev/null 2>&1
gopass --yes init --crypto age --path "$T/store" \
	"$(gopass age identities </dev/null 2>/dev/null | grep -o 'age1[a-z0-9]*' | head -1)" </dev/null >/dev/null 2>&1
echo '{"Version":1,"AccessKeyId":"AKIALONG","SecretAccessKey":"long/secret+1"}' | gopass insert aws/keys/or >/dev/null 2>&1
echo 'otpauth://totp/t:t?secret=JBSWY3DPEHPK3PXP&issuer=t' | gopass insert work/ora >/dev/null 2>&1

# The stub accepts only the long-term key with no other AWS login in the environment
cat >"$T/bin/aws" <<-S
	#!/usr/bin/env bash
	[ "\$1" = sts ] || exec "$AWS_BIN" "\$@"
	echo "\$*" >>$T/calls
	[ "\$AWS_ACCESS_KEY_ID|\$AWS_SECRET_ACCESS_KEY|\${AWS_SESSION_TOKEN-}|\${AWS_PROFILE-}" = "AKIALONG|long/secret+1||" ] \\
	  || { echo "bad login" >&2; exit 254; }
	case "\$2" in
	get-caller-identity) echo "arn:aws:iam::012345678901:user/team/me" ;;
	get-session-token)
	  [ -e $T/reject ] && { echo "invalid MFA one time pass code" >&2; exit 254; }
	  printf 'ASIANEW\tnew/secret+1\tnew/token==\n' ;;
	esac
S
chmod +x "$T/bin/aws"

sed -n '/^function or-aws() {/,/^}/p' "$ALIASES" >"$T/or-aws.zsh"
# run <zsh code>: run it with or-aws defined, on a tty, then save its exit code and AWS variables
run() {
	rm -f "$T/calls" "$T/rc" "$T/env"
	python3 -c 'import os,pty,sys; sys.exit(os.waitstatus_to_exitcode(pty.spawn(sys.argv[1:])))' \
		zsh -f -c "source $T/or-aws.zsh; $1; echo \$? >$T/rc; env | grep ^AWS_ | sort >$T/env" </dev/null >"$T/screen" 2>&1
}
saved() { "$AWS_BIN" configure get "$1" --profile default-tmp 2>/dev/null; }
session() { echo "$(saved aws_access_key_id) $(saved aws_secret_access_key) $(saved aws_session_token)"; }

run "or-aws"
check "new machine: works" 0 "$(cat "$T/rc")"
check "session is saved in default-tmp" "ASIANEW new/secret+1 new/token==" "$(session)"
check "region is set" "eu-west-1" "$(saved region)"
check "shell uses default-tmp and holds no key" "AWS_PROFILE=default-tmp" "$(xargs <"$T/env")"
check "MFA ARN comes from the user of the key" 1 "$(grep -c -- '--serial-number arn:aws:iam::012345678901:mfa/me ' "$T/calls")"
check "OTP is sent" 1 "$(grep -cE -- '--token-code [0-9]{6}( |$)' "$T/calls")"
check "no session file in the home folder" no "$([ -e "$T/.token_file" ] && echo yes || echo no)"
check "no secret on the screen" 0 "$(grep -cE 'secret\+1|token==' "$T/screen")"

run "export AWS_PROFILE=gone AWS_ACCESS_KEY_ID=x AWS_SECRET_ACCESS_KEY=y AWS_SESSION_TOKEN=z; or-aws"
check "an old login in the shell does not matter" "0 AWS_PROFILE=default-tmp" "$(cat "$T/rc") $(xargs <"$T/env")"

"$AWS_BIN" configure set aws_access_key_id ASIAOLD --profile default-tmp
touch "$T/reject"
run "export AWS_PROFILE=mine; or-aws"
check "wrong code: fails and keeps the shell" "1 AWS_PROFILE=mine" "$(cat "$T/rc") $(xargs <"$T/env")"
check "wrong code: keeps the old session" "ASIAOLD" "$(saved aws_access_key_id)"
check "wrong code: shows the AWS error" 1 "$(grep -c 'invalid MFA' "$T/screen")"
rm "$T/reject"

run "export AWS_PROFILE=mine GOPASS_AGE_PASSWORD=9999; or-aws"
check "wrong PIN: fails and keeps the shell" "1 AWS_PROFILE=mine" "$(cat "$T/rc") $(xargs <"$T/env")"
check "wrong PIN: does not call AWS" no "$([ -e "$T/calls" ] && echo yes || echo no)"

[ "$fails" -eq 0 ] && echo "or-aws: all tests passed"
exit "$fails"
