"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Model = require("../Model.js");

// Real pw-dump from a Google Meet screen share in Zen (xdph 1.5.0), trimmed
// to the Quickshell PwNode fields the model reads. Links use node ids.
const meet = require("./fixtures/meet-share.json");
const never = () => false;

const node = (id, name, over) => Object.assign({ id: id, name: name, isStream: true, isSink: false, audio: null }, over || {});
const portal = (id) => node(id, "xdg-desktop-portal-hyprland", { isStream: false });

test("meet fixture: share is active", () => {
  assert.equal(Model.shareActive(meet.nodes), true);
});

test("meet fixture: share app is zen-bin", () => {
  assert.deepEqual(Model.shareApps(meet.nodes, meet.links), ["zen-bin"]);
});

test("meet fixture: mic app is Zen", () => {
  assert.deepEqual(Model.micApps(meet.nodes, never), ["Zen"]);
});

test("no portal node -> share not active, no share apps", () => {
  const nodes = [node(1, "v4l2_input.cam", { isStream: false }), node(2, "obs")];
  const links = [{ source: 1, target: 2 }];
  assert.equal(Model.shareActive(nodes), false);
  assert.deepEqual(Model.shareApps(nodes, links), []);
});

test("portal stream node with the same name is not a share source", () => {
  assert.equal(Model.shareActive([node(1, "xdg-desktop-portal-hyprland")]), false);
});

test("two readers of one share, same app -> one name", () => {
  const nodes = [portal(1), node(2, "chromium"), node(3, "chromium")];
  const links = [{ source: 1, target: 2 }, { source: 1, target: 3 }];
  assert.deepEqual(Model.shareApps(nodes, links), ["chromium"]);
});

test("two shares to two apps -> both names", () => {
  const nodes = [portal(1), portal(2), node(3, "zen-bin"), node(4, "obs")];
  const links = [{ source: 1, target: 3 }, { source: 2, target: 4 }];
  assert.deepEqual(Model.shareApps(nodes, links), ["zen-bin", "obs"]);
});

test("link to a missing node and null entries are skipped", () => {
  const nodes = [null, portal(1)];
  const links = [null, { source: 1, target: 99 }];
  assert.deepEqual(Model.shareApps(nodes, links), []);
});

test("mic: muted stream, playback stream and hidden stream are skipped", () => {
  const live = { audio: { muted: false } };
  const nodes = [
    node(1, "muted", { audio: { muted: true } }),
    node(2, "player", { isSink: true, audio: { muted: false } }),
    node(3, "meter", live),
    node(4, "Zen", live),
    node(5, "Zen", live)
  ];
  const hidden = (name) => name === "meter";
  assert.deepEqual(Model.micApps(nodes, hidden), ["Zen"]);
});

test("appLabel removes the (deleted) suffix only", () => {
  assert.equal(Model.appLabel("zen-bin (deleted)"), "zen-bin");
  assert.equal(Model.appLabel("Zen"), "Zen");
  assert.equal(Model.appLabel(""), "");
});

// Camera: the plugin lists "pid comm" for every open /dev/video* fd
// (/proc/*/fd scan). Real samples: gst v4l2src held 2 fds, Slack held 1.
test("camera: real scan, one process with two fds -> one app", () => {
  assert.deepEqual(Model.cameraApps("3201332 gst-launch-1.0\n3201332 gst-launch-1.0\n"), ["gst-launch-1.0"]);
});

test("camera: two apps -> both names in order", () => {
  assert.deepEqual(Model.cameraApps("3140241 slack\n42 obs\n"), ["slack", "obs"]);
});

test("camera: empty scan -> no apps", () => {
  assert.deepEqual(Model.cameraApps(""), []);
  assert.deepEqual(Model.cameraApps(null), []);
});

test("camera: wireplumber probes are skipped, pipewire counts", () => {
  assert.deepEqual(Model.cameraApps("10 wireplumber\n11 pipewire\n"), ["pipewire"]);
});

test("camera: comm with spaces is kept whole, bad lines are skipped", () => {
  assert.deepEqual(Model.cameraApps("7 Isolated Web Co\nnot-a-pid\n\n8\n"), ["Isolated Web Co"]);
});
