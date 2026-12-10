import QtQuick
import Quickshell
import Quickshell.Io
import Quickshell.Services.Pipewire
import qs.Commons
import qs.Commons as Commons
import "Model.js" as Model

// Tints the bar background red while any app records from the microphone,
// holds a camera, or shares the screen. The bar already animates background changes, so this
// only overrides the color; the Binding restores the theme value when idle.
Item {
  id: root

  property var shell: null
  property var manifest: null

  readonly property var source: Pipewire.defaultAudioSource
  // Virtual sources have no PwNode.audio; stock widget reads mute via wpctl.
  readonly property bool sourceMuted: UntypedInput.active
    ? (!UntypedInput.known || UntypedInput.muted)
    : (source && source.audio ? source.audio.muted : true)
  readonly property var nodes: Pipewire.nodes ? Pipewire.nodes.values : []
  readonly property var nodeNames: nodes.filter(function(n) { return n && n.name }).map(function(n) { return String(n.name) })

  readonly property bool inUse: Model.micInUse(nodes, sourceMuted, function(name) {
    return AudioNodes.isShellLevelMeter(name) || AudioNodes.platformHides(name, nodeNames)
  })
  readonly property bool sharing: Model.shareActive(nodes)

  // Camera watcher lives in skyent.privacy (sibling plugin dir).
  property bool camera: false
  Process {
    command: ["sh", String(Qt.resolvedUrl("../skyent.privacy/camera-watch.sh")).replace(/^file:\/\//, "")]
    running: true
    stdout: SplitParser {
      splitMarker: "\u001e\n"
      onRead: function(block) { root.camera = Model.cameraActive(block) }
    }
  }

  // Theme bar color computed the same way Color.qml does, so it never reads
  // the property this Binding overrides (no loop).
  readonly property color themeBar: Commons.Color.composed("bar.background", "bar.background-alpha", Commons.Color.background, 1.0)
  readonly property var tinted: Model.tint(themeBar, Commons.Color.bar.active, 0.8)

  PwObjectTracker { objects: root.source ? [root.source] : [] }

  Binding {
    target: Commons.Color.bar
    property: "background"
    when: root.inUse || root.sharing || root.camera
    value: Qt.rgba(root.tinted.r, root.tinted.g, root.tinted.b, root.tinted.a)
    restoreMode: Binding.RestoreBindingOrValue
  }
}
