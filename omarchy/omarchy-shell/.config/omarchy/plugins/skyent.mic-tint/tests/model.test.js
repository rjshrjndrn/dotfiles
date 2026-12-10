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

// Screen share: xdg-desktop-portal-hyprland names each share stream
// "xdph-streaming-<rand>" (Screencopy.cpp). Cameras are Video/Source too.
const node = (name) => ({ name: name, isStream: false, isSink: false });

test("no nodes -> no screen share", () => {
  assert.equal(Model.screenShareActive([]), false);
});

test("xdph stream node -> screen share", () => {
  assert.equal(Model.screenShareActive([node("xdph-streaming-a1b2c3")]), true);
});

test("camera and audio nodes -> no screen share", () => {
  assert.equal(Model.screenShareActive([node("v4l2_input.pci-0000_65_00.4-usb-0_1_1.0"), capture()]), false);
});

test("null entries and nameless nodes are skipped for screen share", () => {
  assert.equal(Model.screenShareActive([null, undefined, {}]), false);
});

// Halves: left = mic, right = screen share. An idle half keeps the bar color.
const bg = { r: 0, g: 0, b: 0, a: 0.5 };
const red = { r: 1, g: 0, b: 0, a: 1 };
const green = { r: 0, g: 1, b: 0, a: 1 };

test("halves: mic only -> left red, right bar", () => {
  const h = Model.halves(bg, red, green, true, false, 1);
  assert.deepEqual(h.left, { r: 1, g: 0, b: 0, a: 0.5 });
  assert.deepEqual(h.right, bg);
});

test("halves: share only -> left bar, right green", () => {
  const h = Model.halves(bg, red, green, false, true, 1);
  assert.deepEqual(h.left, bg);
  assert.deepEqual(h.right, { r: 0, g: 1, b: 0, a: 0.5 });
});

test("halves: both -> left red, right green", () => {
  const h = Model.halves(bg, red, green, true, true, 1);
  assert.deepEqual([h.left.r, h.left.g, h.right.r, h.right.g], [1, 0, 0, 1]);
});

// Green comes from theme colors.toml (Color.qml exposes no green).
test("themeGreen reads green, then color2, else fallback", () => {
  assert.equal(Model.themeGreen('red = "#ff0000"\ngreen = "#8bcbb1"\n', "#00ff00"), "#8bcbb1");
  assert.equal(Model.themeGreen("color2 = '#112233'", "#00ff00"), "#112233");
  assert.equal(Model.themeGreen("", "#00ff00"), "#00ff00");
  assert.equal(Model.themeGreen('green = "#abcdef"\ncolor2 = "#112233"', "#00ff00"), "#abcdef");
});
