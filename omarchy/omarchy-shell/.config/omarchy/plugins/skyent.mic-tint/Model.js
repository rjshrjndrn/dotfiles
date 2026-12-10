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

// A live screen share: xdg-desktop-portal-hyprland creates one PipeWire
// stream named "xdph-streaming-<rand>" per share and drops it when it ends.
function screenShareActive(nodes) {
  for (var i = 0; i < nodes.length; i++) {
    var n = nodes[i];
    if (n && typeof n.name === "string" && n.name.indexOf("xdph-streaming-") === 0) return true;
  }
  return false;
}

// Left half = mic (red), right half = screen share (green). Idle half keeps bg.
function halves(bg, red, green, micOn, shareOn, strength) {
  return {
    left: micOn ? tint(bg, red, strength) : bg,
    right: shareOn ? tint(bg, green, strength) : bg
  };
}

// Theme green from colors.toml text: `green`, then `color2`, else fallback.
function themeGreen(raw, fallback) {
  var named = {};
  var lines = String(raw || "").split("\n");
  for (var i = 0; i < lines.length; i++) {
    var m = lines[i].match(/^\s*(green|color2)\s*=\s*["']?(#[0-9A-Fa-f]{6})["']?/);
    if (m) named[m[1]] = m[2];
  }
  return named.green || named.color2 || fallback;
}

// Node/test interop only; harmless under QML where `module` is undefined.
if (typeof module !== "undefined" && module.exports) {
  module.exports = { micInUse: micInUse, tint: tint, screenShareActive: screenShareActive, halves: halves, themeGreen: themeGreen };
}
