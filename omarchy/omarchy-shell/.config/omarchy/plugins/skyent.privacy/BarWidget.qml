import QtQuick
import Quickshell.Io
import Quickshell.Services.Pipewire
import qs.Ui
import qs.Commons
import qs.Commons as Commons
import "Model.js" as Model

// macOS-style privacy indicators: a monitor icon while an app shares the
// screen, a camera icon while an app holds a camera, a mic icon while an app
// records from the microphone. All hide when idle. A click opens a card that
// names the apps.
BarWidget {
  id: root
  moduleName: "skyent.privacy"

  readonly property var nodes: Pipewire.nodes ? Pipewire.nodes.values : []
  readonly property var links: Pipewire.links ? Pipewire.links.values : []
  readonly property var nodeNames: nodes.filter(function(n) { return n && n.name }).map(function(n) { return String(n.name) })
  // Model.js works on plain ids, so map PwLink node objects to their ids.
  readonly property var linkIds: links.filter(function(l) { return l && l.source && l.target })
    .map(function(l) { return { source: l.source.id, target: l.target.id } })

  // Same mute rule as the stock omarchy.microphone widget: a virtual source
  // has no PwNode.audio, so its mute state comes from wpctl (UntypedInput).
  readonly property var source: Pipewire.defaultAudioSource
  readonly property bool sourceMuted: UntypedInput.active
    ? (!UntypedInput.known || UntypedInput.muted)
    : (source && source.audio ? source.audio.muted : true)

  readonly property bool sharing: Model.shareActive(nodes)
  readonly property var shareApps: Model.shareApps(nodes, linkIds)
  readonly property var micApps: sourceMuted ? [] : Model.micApps(nodes, function(name) {
    return AudioNodes.isShellLevelMeter(name) || AudioNodes.platformHides(name, nodeNames)
  })
  readonly property bool micLive: micApps.length > 0

  // camera-watch.sh prints "pid comm" holder lines, then 0x1e, per change.
  property var cameraApps: []
  readonly property bool cameraLive: cameraApps.length > 0
  Process {
    command: ["sh", String(Qt.resolvedUrl("camera-watch.sh")).replace(/^file:\/\//, "")]
    running: true
    stdout: SplitParser {
      splitMarker: "\u001e\n"
      onRead: function(block) { root.cameraApps = Model.cameraApps(block) }
    }
  }

  readonly property bool anyLive: sharing || cameraLive || micLive
  property bool popupOpen: false
  function close() { popupOpen = false }
  onAnyLiveChanged: if (!anyLive) close()

  visible: anyLive
  implicitWidth: row.implicitWidth
  implicitHeight: row.implicitHeight

  Translations { id: strings; directory: Qt.resolvedUrl("i18n") }
  PwObjectTracker { objects: root.source ? [root.source] : [] }

  Row {
    id: row
    anchors.fill: parent

    BarIconButton {
      visible: root.sharing
      bar: root.bar
      text: "\u{F1483}"
      active: true
      activeColor: "#ff9500"
      tooltipText: strings.t("share")
      onPressed: function(b) { root.popupOpen = !root.popupOpen }
    }

    BarIconButton {
      visible: root.cameraLive
      bar: root.bar
      text: "\u{F05A0}"
      active: true
      activeColor: "#34c759"
      tooltipText: strings.t("camera")
      onPressed: function(b) { root.popupOpen = !root.popupOpen }
    }

    BarIconButton {
      visible: root.micLive
      bar: root.bar
      text: "\u{F036C}"
      active: true
      tooltipText: strings.t("mic")
      onPressed: function(b) { root.popupOpen = !root.popupOpen }
    }
  }

  PopupCard {
    id: popup
    anchorItem: root
    bar: root.bar
    owner: root
    open: root.popupOpen
    contentWidth: popup.fittedContentWidth(Style.space(240))
    contentHeight: popup.fittedContentHeight(column.implicitHeight)

    Column {
      id: column
      width: parent.width
      spacing: Style.space(6)

      Repeater {
        // One section per live indicator. App names come from PipeWire, so
        // every Text below is PlainText.
        model: [
          { title: strings.t("share"), live: root.sharing, apps: root.shareApps },
          { title: strings.t("camera"), live: root.cameraLive, apps: root.cameraApps },
          { title: strings.t("mic"), live: root.micLive, apps: root.micApps }
        ].filter(function(s) { return s.live })

        Column {
          required property var modelData
          width: column.width
          spacing: Style.space(2)

          Text {
            textFormat: Text.PlainText
            text: modelData.title
            color: Commons.Color.popups.text
            font.family: Style.font.family
            font.pixelSize: Style.font.body
            font.bold: true
          }

          Repeater {
            model: modelData.apps.length > 0 ? modelData.apps : [strings.t("unknownApp")]
            Text {
              required property var modelData
              width: column.width
              elide: Text.ElideRight
              textFormat: Text.PlainText
              text: String(modelData)
              color: Commons.Color.popups.text
              font.family: Style.font.family
              font.pixelSize: Style.font.body
            }
          }
        }
      }
    }
  }
}
