// Pure logic for the mic-in-use bar tint. No Qt deps: runs under node for
// tests and in QML as `import "Model.js" as Model`.

// Same rule as the stock omarchy.microphone widget: a live (unmuted) capture
// stream that isn't hidden (shell level meter, platform audio processing),
// and the default source itself isn't muted.
function micInUse(nodes, sourceMuted, isHidden) {
  if (sourceMuted) return false;
  for (var i = 0; i < nodes.length; i++) {
    var n = nodes[i];
    if (!n || !n.isStream || n.isSink !== false) continue;
    if (n.audio && n.audio.muted) continue;
    if (isHidden(n.name)) continue;
    return true;
  }
  return false;
}

// Blend bg rgb toward red by strength; keep bg alpha so glassy/clear bars stay so.
function tint(bg, red, strength) {
  var mix = function (a, b) { return a * (1 - strength) + b * strength; };
  return { r: mix(bg.r, red.r), g: mix(bg.g, red.g), b: mix(bg.b, red.b), a: bg.a };
}

// A live screen share: xdg-desktop-portal-hyprland 1.5 names its share
// source node after itself. Same rule as skyent.privacy/Model.js.
function shareActive(nodes) {
  for (var i = 0; i < nodes.length; i++) {
    var n = nodes[i];
    if (n && n.name === "xdg-desktop-portal-hyprland" && !n.isStream) return true;
  }
  return false;
}

// Camera in use: a "pid comm" line from the /dev/video* fd scan that is not
// a WirePlumber probe. Same rule as skyent.privacy/Model.js.
function cameraActive(text) {
  var lines = String(text || "").split("\n");
  for (var i = 0; i < lines.length; i++) {
    var m = lines[i].match(/^\d+ (.+)$/);
    if (m && m[1] !== "wireplumber") return true;
  }
  return false;
}

// Node/test interop only; harmless under QML where `module` is undefined.
if (typeof module !== "undefined" && module.exports) {
  module.exports = { micInUse: micInUse, tint: tint, shareActive: shareActive, cameraActive: cameraActive };
}
