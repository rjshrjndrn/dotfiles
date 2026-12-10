// Pure logic for the privacy indicators. No Qt deps: runs under node for
// tests and in QML as `import "Model.js" as Model`. Reads only PwNode fields
// that are valid on unbound nodes (id, name, isStream, isSink, audio).

// xdg-desktop-portal-hyprland 1.5 names its share source node after itself.
// Each app that reads the share links to it with its own stream node.
var PORTAL = "xdg-desktop-portal-hyprland";

function isShareSource(n) {
  return !!n && n.name === PORTAL && !n.isStream;
}

// Electron and Chromium forks show the binary as "<name> (deleted)" after an
// update replaces it on disk.
function appLabel(name) {
  return String(name || "").replace(/ \(deleted\)$/, "");
}

function addOnce(list, name) {
  if (name && list.indexOf(name) < 0) list.push(name);
}

function shareActive(nodes) {
  for (var i = 0; i < nodes.length; i++) {
    if (isShareSource(nodes[i])) return true;
  }
  return false;
}

function shareApps(nodes, links) {
  var byId = {};
  for (var i = 0; i < nodes.length; i++) {
    if (nodes[i]) byId[nodes[i].id] = nodes[i];
  }
  var apps = [];
  for (var j = 0; j < links.length; j++) {
    var l = links[j];
    if (!l || !isShareSource(byId[l.source])) continue;
    var reader = byId[l.target];
    if (reader) addOnce(apps, appLabel(reader.name));
  }
  return apps;
}

// Same rule as skyent.mic-tint: a live, unmuted audio capture stream that is
// not hidden (shell level meter, platform audio processing).
function micApps(nodes, isHidden) {
  var apps = [];
  for (var i = 0; i < nodes.length; i++) {
    var n = nodes[i];
    if (!n || !n.isStream || n.isSink !== false || !n.audio) continue;
    if (n.audio.muted || isHidden(n.name)) continue;
    addOnce(apps, appLabel(n.name));
  }
  return apps;
}

// Camera holders from "pid comm" lines (one per open /dev/video* fd). Apps
// such as Slack open the device directly, so PipeWire cannot see them; when
// PipeWire serves the camera, the holder is pipewire itself. WirePlumber only
// opens devices to probe them.
function cameraApps(text) {
  var apps = [];
  var lines = String(text || "").split("\n");
  for (var i = 0; i < lines.length; i++) {
    var m = lines[i].match(/^\d+ (.+)$/);
    if (m && m[1] !== "wireplumber") addOnce(apps, m[1]);
  }
  return apps;
}

// Node/test interop only; harmless under QML where `module` is undefined.
if (typeof module !== "undefined" && module.exports) {
  module.exports = { shareActive: shareActive, shareApps: shareApps, micApps: micApps, appLabel: appLabel, cameraApps: cameraApps };
}
