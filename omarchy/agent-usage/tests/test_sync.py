#!/usr/bin/env python3
"""Spec for pi-claude-token-sync. Run: python3 omarchy/agent-usage/tests/test_sync.py"""
import sys
sys.dont_write_bytecode = True
import importlib.machinery
import importlib.util
import json
import os
import stat
import tempfile
import time
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / ".local/bin/pi-claude-token-sync"
loader = importlib.machinery.SourceFileLoader("sync", str(SCRIPT))
spec = importlib.util.spec_from_loader("sync", loader)
sync = importlib.util.module_from_spec(spec)
loader.exec_module(sync)

NOW = int(time.time() * 1000)
MAIN, WORK = "uuid-main", "uuid-work"


def write(path: Path, data: dict) -> None:
  path.parent.mkdir(parents=True, exist_ok=True)
  path.write_text(json.dumps(data))
  path.chmod(0o600)


def creds(token: str, expires: int) -> dict:
  return {"claudeAiOauth": {"accessToken": token, "expiresAt": expires, "refreshToken": "rt-" + token,
                            "scopes": ["user:inference"], "subscriptionType": "max"}}


class Sync(unittest.TestCase):
  def setUp(self):
    self.tmp = tempfile.TemporaryDirectory()
    self.home = Path(self.tmp.name)
    os.environ.pop("XDG_STATE_HOME", None)
    self.work = self.home / ".local/state/omarchy/agents/accounts/claude/work"
    write(self.home / ".claude.json", {"oauthAccount": {"accountUuid": MAIN}})
    write(self.home / ".claude/.credentials.json", creds("old-main", NOW - 1000))
    write(self.work / ".claude.json", {"oauthAccount": {"accountUuid": WORK}})
    write(self.work / ".credentials.json", creds("old-work", NOW - 1000))
    write(self.home / ".local/state/omarchy/agents/accounts/claude.json",
          {"active": "main", "accounts": [{"id": "main", "home": "", "primary": True},
                                          {"id": "work", "home": str(self.work)}]})
    self.pi(access="pi-tok", expires=NOW + 3_600_000)
    self.fetched = []

  def tearDown(self):
    self.tmp.cleanup()

  def pi(self, **anthropic):
    write(self.home / ".pi/agent/auth.json", {"anthropic": {"type": "oauth", "refresh": "pi-rt", **anthropic}})

  def run_sync(self, uuid=MAIN):
    def fetch(token):
      self.fetched.append(token)
      if isinstance(uuid, Exception):
        raise uuid
      return uuid
    return sync.main(self.home, fetch)

  def login(self, base: Path) -> dict:
    return json.loads((base / ".credentials.json").read_text())["claudeAiOauth"]

  def test_b1_main_match_replaces_access_token_only(self):
    self.assertEqual(self.run_sync(MAIN), 0)
    login = self.login(self.home / ".claude")
    self.assertEqual(login["accessToken"], "pi-tok")
    self.assertEqual(login["expiresAt"], NOW + 3_600_000)
    self.assertEqual(login["refreshToken"], "rt-old-main")
    self.assertEqual(login["subscriptionType"], "max")
    self.assertEqual(stat.S_IMODE((self.home / ".claude/.credentials.json").stat().st_mode), 0o600)
    self.assertEqual(self.fetched, ["pi-tok"])

  def test_b2_registered_home_match_touches_only_that_home(self):
    self.run_sync(WORK)
    self.assertEqual(self.login(self.work)["accessToken"], "pi-tok")
    self.assertEqual(self.login(self.work)["refreshToken"], "rt-old-work")
    self.assertEqual(self.login(self.home / ".claude")["accessToken"], "old-main")

  def test_b3_not_newer_skips(self):
    write(self.home / ".claude/.credentials.json", creds("fresh", NOW + 3_600_000))
    self.run_sync(MAIN)
    self.assertEqual(self.login(self.home / ".claude")["accessToken"], "fresh")

  def test_b4_no_match_writes_nothing(self):
    self.run_sync("uuid-stranger")
    self.assertEqual(self.login(self.home / ".claude")["accessToken"], "old-main")
    self.assertEqual(self.login(self.work)["accessToken"], "old-work")

  def test_b5_missing_or_non_oauth_pi_auth(self):
    (self.home / ".pi/agent/auth.json").unlink()
    self.assertEqual(self.run_sync(), 0)
    write(self.home / ".pi/agent/auth.json", {"anthropic": {"type": "api_key", "key": "k"}})
    self.assertEqual(self.run_sync(), 0)
    self.assertEqual(self.fetched, [])
    self.assertEqual(self.login(self.home / ".claude")["accessToken"], "old-main")

  def test_b6_expired_pi_token_skips_fetch(self):
    self.pi(access="pi-tok", expires=NOW - 1)
    self.assertEqual(self.run_sync(), 0)
    self.assertEqual(self.fetched, [])
    self.assertEqual(self.login(self.home / ".claude")["accessToken"], "old-main")

  def test_b7_fetch_failure_writes_nothing(self):
    self.assertEqual(self.run_sync(OSError("offline")), 0)
    self.assertEqual(self.login(self.home / ".claude")["accessToken"], "old-main")


if __name__ == "__main__":
  unittest.main()
