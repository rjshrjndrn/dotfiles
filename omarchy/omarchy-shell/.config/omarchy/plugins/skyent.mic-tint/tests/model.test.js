"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Model = require("../Model.js");

// Shape mirrors Quickshell PwNode: capture stream = isStream && isSink === false.
const capture = (over) => Object.assign({ name: "firefox", isStream: true, isSink: false, audio: { muted: false } }, over || {});
const never = () => false;

test("no nodes -> not in use", () => {
  assert.equal(Model.micInUse([], false, never), false);
});

test("active capture stream on live source -> in use", () => {
  assert.equal(Model.micInUse([capture()], false, never), true);
});

test("muted default source -> not in use", () => {
  assert.equal(Model.micInUse([capture()], true, never), false);
});

test("playback stream -> not in use", () => {
  assert.equal(Model.micInUse([capture({ isSink: true })], false, never), false);
});

test("non-stream device node -> not in use", () => {
  assert.equal(Model.micInUse([capture({ isStream: false })], false, never), false);
});

test("muted stream -> not in use", () => {
  assert.equal(Model.micInUse([capture({ audio: { muted: true } })], false, never), false);
});

test("hidden stream (shell level meter) -> not in use", () => {
  const hidden = (name) => name === "omarchy-level-meter";
  assert.equal(Model.micInUse([capture({ name: "omarchy-level-meter" })], false, hidden), false);
  assert.equal(Model.micInUse([capture({ name: "omarchy-level-meter" }), capture()], false, hidden), true);
});

test("null entries are skipped", () => {
  assert.equal(Model.micInUse([null, undefined], false, never), false);
});

test("tint blends rgb toward red and keeps bg alpha", () => {
  const out = Model.tint({ r: 0, g: 0, b: 0, a: 0.5 }, { r: 1, g: 0, b: 0, a: 1 }, 0.35);
  assert.deepEqual(out, { r: 0.35, g: 0, b: 0, a: 0.5 });
});

test("tint strength 0 keeps bg, 1 gives red rgb", () => {
  const bg = { r: 0.2, g: 0.4, b: 0.6, a: 1 };
  const red = { r: 0.8, g: 0.1, b: 0.1, a: 1 };
  assert.deepEqual(Model.tint(bg, red, 0), bg);
  const full = Model.tint(bg, red, 1);
  assert.deepEqual([full.r, full.g, full.b, full.a], [0.8, 0.1, 0.1, 1]);
});

// Screen share: xdph 1.5 source node is named after the portal and is not a
// stream (real pw-dump, Meet share in Zen). Same rule as skyent.privacy.
const portal = (over) => Object.assign({ id: 203, name: "xdg-desktop-portal-hyprland", isStream: false }, over || {});

test("portal source node -> share active", () => {
  assert.equal(Model.shareActive([capture({ isStream: false, name: "v4l2_input.cam" }), portal()]), true);
});

test("no portal node -> share not active", () => {
  assert.equal(Model.shareActive([capture()]), false);
});

test("portal stream node and null entries -> share not active", () => {
  assert.equal(Model.shareActive([null, portal({ isStream: true })]), false);
});

// Camera: "pid comm" lines from the /proc/*/fd scan of /dev/video*.
test("camera active when a process other than wireplumber holds it", () => {
  assert.equal(Model.cameraActive("3140241 slack\n"), true);
  assert.equal(Model.cameraActive("11 pipewire\n"), true);
});

test("camera idle on empty scan or wireplumber probe only", () => {
  assert.equal(Model.cameraActive(""), false);
  assert.equal(Model.cameraActive(null), false);
  assert.equal(Model.cameraActive("10 wireplumber\n"), false);
});
