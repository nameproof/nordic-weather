pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Effects
import QtQuick.Shapes
import Quickshell
import Quickshell.Io
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Model.js" as Model

// Popout for the weather pill: UI state and drawing only. Everything it
// shows comes from Service.qml, one instance behind every monitor's widget;
// this panel reports back what it shows (open, radar open, map size) with
// service.updateViewer(). The popout lifecycle (open/close/hotkey/popout
// switching) mirrors the built-in omarchy.weather panel.
//
// Lists use Quickshell's ScriptModel keyed by content (Model.addListKeys):
// a plain JS array as a Repeater model rebuilds every delegate whenever the
// array is replaced, i.e. on every minute's update; ScriptModel only
// rebuilds the rows whose content changed.
Panel {
  id: root
  moduleName: "io.github.nameproof.nordic-weather"
  // Service.qml owns the omarchy.weather IPC target.
  manageIpc: false

  property var anchorItem: null
  property bool openedFromHotkey: false

  // The bar tracks the widget mounted in its slot (BarWidget.qml), not this
  // nested panel, so that widget is our identity for popout coordination.
  property var hostWidget: null
  readonly property var barIdentity: hostWidget || root

  // Injected by BarWidget.qml.
  property var service: null

  // ---------------------------------------------------------------- lifecycle

  function openFromHotkey() {
    openedFromHotkey = true
    root.controller.show()
    root.panelOpened()
    // Set after showing: showing hands the popout coordinator over, which
    // closes whichever panel was open, and that close clears the shared flag.
    Qt.callLater(function() {
      if (root.opened) setCenterHoverRevealSuppressed(true)
    })
  }

  function close() {
    setCenterHoverRevealSuppressed(false)
    if (root.editingLocation) root.cancelEditingLocation()
    root.controller.hide()
  }

  function toggle() {
    if (root.opened) root.close()
    else root.openFromHotkey()
  }

  function switchPanel(direction) {
    if (root.bar && typeof root.bar.switchPanelFrom === "function")
      return root.bar.switchPanelFrom(root.barIdentity, direction)
    return false
  }

  function setCenterHoverRevealSuppressed(value) {
    if (root.bar && typeof root.bar.setCenterHoverRevealSuppressed === "function")
      root.bar.setCenterHoverRevealSuppressed(value)
    else if (root.bar && "centerHoverRevealSuppressed" in root.bar)
      root.bar.centerHoverRevealSuppressed = value
  }

  function panelOpened() {
    weatherScroll.contentY = 0
    // An IPC command (`radar`, `edit`) that summoned this panel.
    var action = root.service ? root.service.takePendingAction() : ""
    if (action === "radar") root.radarOpen = true
    if (action === "edit" || !root.hasLocation) Qt.callLater(root.startEditingLocation)
  }

  // ---------------------------------------------------------------- reporting to the service

  // Every open starts compact: the radar only loads when asked for.
  property bool radarOpen: false
  onOpenedChanged: {
    if (!opened) {
      radarOpen = false
      warnUnfolded = ({})
      // A fade cut short ends on the new value, ready for a quick reopen.
      tempFade.stop()
      tempBig.opacity = 1
      tempBig.shown = tempBig.current
      if (editingLocation) cancelEditingLocation()
    }
    reportViewer()
  }
  onRadarOpenChanged: reportViewer()
  onServiceChanged: reportViewer()

  function toggleRadar() {
    radarOpen = !radarOpen
  }

  // The map is laid out at the box's real pixel size (no scaling), so a
  // smaller box shows a smaller area; the service computes the view for it.
  readonly property int yrMapWidth: Math.max(1, Math.round(radarBox.width) - 2)
  readonly property int yrMapHeight: Math.max(1, Math.round(radarBox.height) - 2)
  // A resize changes width and height one after the other: report once,
  // after both (a Timer rather than Qt.callLater, so no report can run
  // after this panel is gone).
  onYrMapWidthChanged: sizeReport.restart()
  onYrMapHeightChanged: sizeReport.restart()
  Timer {
    id: sizeReport
    interval: 0
    onTriggered: root.reportViewer()
  }

  readonly property string viewerId: "panel-" + Math.floor(Math.random() * 1e9)

  function reportViewer() {
    if (!service) return
    service.updateViewer(viewerId, { open: opened, radarOpen: opened && radarOpen,
                                     width: yrMapWidth, height: yrMapHeight })
  }

  Component.onDestruction: if (service) service.removeViewer(viewerId)

  Connections {
    target: root.service
    // IPC `radar`/`edit` while this panel is already open.
    function onPanelCommand(name) {
      if (!root.opened) return
      if (name === "radar") root.toggleRadar()
      else if (name === "edit") root.startEditingLocation()
    }
    // A picked place's forecast has arrived: close the search.
    function onLocationSaved() {
      if (root.editingLocation) root.cancelEditingLocation()
    }
  }

  // ---------------------------------------------------------------- from the service

  readonly property var emptyView: Model.buildView({ lang: Model.langFor(Qt.locale().name), nowMs: 0, location: null })
  readonly property var view: service ? service.view : emptyView
  readonly property string lang: service ? service.lang : Model.langFor(Qt.locale().name)
  readonly property var t: Model.strings(lang)
  readonly property var location: service ? service.location : ({ name: "", latitude: null, longitude: null })
  readonly property bool hasLocation: service ? service.hasLocation : false
  readonly property bool stale: service ? service.stale : false
  readonly property string lastError: service ? service.lastError : ""
  readonly property string cacheDir: service ? service.cacheDir : ""
  readonly property string tilesDir: service ? service.tilesDir : ""

  readonly property bool yrRadarActive: opened && radarOpen && !!service && service.yrRadarActive

  readonly property int mapStep: service ? service.mapStep : Model.MAP_DEFAULT_STEP
  readonly property var mapViewState: yrRadarActive ? service.mapViewState : null
  readonly property var yrBaseTiles: yrRadarActive ? service.yrBaseTiles : []
  readonly property var yrDisplay: service ? service.yrDisplay : ({ frames: [], nowIndex: -1 })
  readonly property var yrCurrentFrame: service ? service.yrCurrentFrame : null
  readonly property int yrFrame: service ? service.yrFrame : 0
  readonly property bool yrPaused: service ? service.yrPaused : false
  readonly property bool yrPlaying: service ? service.yrPlaying : false
  // The radar's wait message says "No connection" while offline, or
  // "Radar unavailable" when yr.no is failing/throttling or repairs gave up.
  readonly property bool offline: service ? service.offline : false
  readonly property bool yrRadarUnavailable: service ? service.yrRadarUnavailable : false
  readonly property int yrPlayLimit: service ? service.yrPlayLimit : 0

  readonly property var yrImageLoop: service ? service.yrImageLoop : null
  readonly property var yrPlayhead: service && service.yrShownValid ? service.yrPlayhead : ({ frame: 0, tick: 0 })
  readonly property string yrPresentationToken: service ? service.yrPresentationToken : ""

  function refresh(force) { if (service) service.refresh(force) }
  function zoomMap(delta) { if (service) service.zoomMap(delta) }
  function togglePause() { if (service) service.togglePause() }
  function seekFrame(index) { if (service) service.seekFrame(index) }
  function stepFrame(delta) { if (service) service.stepFrame(delta) }

  // The time ruler's ticks (Model.rulerTicks), shared by the ruler on the map
  // and the stamps under it, which use the same inset.
  readonly property var rulerTicks: yrRadarActive ? Model.rulerTicks(yrDisplay.frames, yrDisplay.nowIndex, lang) : []
  readonly property int rulerPad: Style.space(16)

  // Labels depend on this panel's font, so they are placed here.
  FontMetrics {
    id: mapLabelMetrics
    font.family: root.fontFamily
    font.pixelSize: Style.font.bodySmall
  }
  readonly property var mapLabels: yrRadarActive && mapViewState
    ? Model.mapLabels(service.mapPlaces, mapViewState, yrMapWidth, yrMapHeight,
                      lang, mapLabelMetrics.averageCharacterWidth, location.name)
    : []

  // ---------------------------------------------------------------- location search

  // The search field is this panel's; the service does the geocoding.
  property bool editingLocation: false
  property int suggestionIndex: 0
  readonly property bool savingLocation: service ? service.savingLocation : false
  readonly property bool locationSaveFailed: service ? service.locationSaveFailed : false
  readonly property var locationSuggestions: service ? service.locationSuggestions : []
  readonly property bool geocodeSearched: service ? service.geocodeSearched : false
  onLocationSuggestionsChanged: if (!showingFavorites) suggestionIndex = 0
  // With the field empty the dropdown lists the favourites instead.
  property string searchText: ""
  readonly property var favorites: service ? service.favorites : []
  readonly property bool showingFavorites: searchText.trim() === ""
  readonly property var dropdownRows: showingFavorites ? Model.favoriteRows(favorites, location) : locationSuggestions
  onShowingFavoritesChanged: suggestionIndex = firstDropdownIndex()

  // The first row to select: with favourites, the first that isn't the
  // current place.
  function firstDropdownIndex() {
    if (!showingFavorites) return 0
    for (let i = 0; i < dropdownRows.length; i++) if (!dropdownRows[i].current) return i
    return 0
  }

  // Editing creates the field (locationLoader); searchText is what it holds.
  function startEditingLocation() {
    editingLocation = true
    searchText = ""
    if (locationLoader.item) locationLoader.item.text = ""
    if (service) service.clearSearch()
    Qt.callLater(function() {
      root.suggestionIndex = root.firstDropdownIndex()
      if (root.editingLocation && locationLoader.item) locationLoader.item.forceActiveFocus()
    })
  }

  function cancelEditingLocation() {
    editingLocation = false
    geocodeDebounce.stop()
    if (service) service.clearSearch()
    Qt.callLater(function() { if (root.opened && !root.editingLocation && keyCatcher) keyCatcher.forceActiveFocus() })
  }

  function commitLocation() {
    // Empty field: the selected favourite (the current place just closes);
    // with none, it cancels. It is never a way to remove the location.
    if (searchText.trim() === "") {
      pickFavorite(dropdownRows[suggestionIndex])
      return
    }
    // Enter before the debounce fired: search now, pick on the next Enter.
    if (geocodeDebounce.running || (service && service.searchBusy())) {
      geocodeDebounce.stop()
      if (service) service.search(searchText)
      return
    }
    pickSuggestion(Model.locationCommit(searchText, locationSuggestions, suggestionIndex))
  }

  // A search still waiting to start would end the pick's saving state.
  function pickSuggestion(suggestion) {
    geocodeDebounce.stop()
    if (service) service.pickSuggestion(suggestion)
  }

  function pickFavorite(row) {
    if (row && !row.current) pickSuggestion(row)
    else if (hasLocation) cancelEditingLocation()
  }

  Timer {
    id: geocodeDebounce
    interval: 300
    onTriggered: if (root.service) root.service.search(root.searchText)
  }

  // ---------------------------------------------------------------- UI

  readonly property color fg: root.bar ? root.bar.foreground : Commons.Color.foreground
  readonly property color dim: Qt.darker(fg, 1.5)
  readonly property color faint: Qt.darker(fg, 1.9)
  readonly property string fontFamily: root.bar ? root.bar.fontFamily : Style.font.family

  // Radar map palette, derived from the theme: land is the popup background
  // so the map sits in the panel, lines move towards the text colour, and
  // water gets a fixed blue tint so it reads as water in any theme.
  readonly property color mapLand: Qt.rgba(Commons.Color.popups.background.r, Commons.Color.popups.background.g, Commons.Color.popups.background.b, 1)
  readonly property color mapWater: Qt.tint(mapLand, Qt.rgba(0.35, 0.55, 0.85, 0.22))
  readonly property color mapRoad: Qt.tint(mapLand, Qt.rgba(fg.r, fg.g, fg.b, 0.30))
  readonly property color mapBorder: Qt.tint(mapLand, Qt.rgba(fg.r, fg.g, fg.b, 0.45))

  // Radar shader (shaders/radar.frag): rain opacity, and the look of areas
  // without radar coverage: faint diagonal lines over a slight darkening.
  readonly property real radarStrength: 0.85
  readonly property real radarDimStrength: 0.18
  readonly property real radarLineStrength: 0.35
  readonly property real radarLineSpacing: 8
  readonly property real radarLineWidth: 0.6
  readonly property color radarLineColor: Qt.darker(fg, 2.0)
  // How dark the map is: 0 for light themes (luma ≥ 0.45), 1 for dark ones
  // (≤ 0.15). The radar shader recolours rain for dark maps this much.
  readonly property real mapDarkness: Math.max(0, Math.min(1,
    (0.45 - (0.299 * mapLand.r + 0.587 * mapLand.g + 0.114 * mapLand.b)) / 0.3))

  // Forecast column width; the radar side panel is added next to it.
  readonly property int forecastWidth: Style.space(535)
  readonly property int radarGap: Style.space(16)
  // The radar map's size (Nordic proportions), smaller when the panel
  // doesn't fit it.
  readonly property int radarMapWidth: 659
  readonly property int radarMapHeight: 761
  // The map's scale to fit the screen's height with the time stamps,
  // status and credits under it: below 1 on a short screen, so all of the
  // map and its ruler stay in view. The panel narrows with it.
  readonly property real radarFitScale: {
    if (!(panel.availableCardHeight > 0)) return 1
    var room = panel.availableCardHeight - panel.verticalContentInset - radarPane.spacing - Style.space(8)
      - radarStatus.implicitHeight - credits.implicitHeight - 2
    return Math.max(0.25, Math.min(1, room / radarMapHeight))
  }

  // Column widths for the hourly table, shared by every row.
  readonly property int hourRowHeight: Style.space(20)
  // The hour fits a 6 h row's span ("01–07").
  readonly property int colHour: Style.space(36)
  readonly property int colIcon: Style.space(24)
  readonly property int colTemp: Style.space(40)
  readonly property int colPop: Style.space(40)
  readonly property int colAmount: Style.space(82)
  readonly property int pieSize: Style.space(11)
  // The hero's sky glyph (skyClip): how faint it is, the same to the eye in
  // every theme (Model.faintGlyphAlpha), and the room the values leave it.
  readonly property real skyGlyphStrength: Model.faintGlyphAlpha(fg, mapLand)
  readonly property int skyGlyphRoom: Math.round(skyGlow.height * 0.67) - panel.padding
  // The chance pie: its slice a little softer than the text, its unlit
  // part the popup background moved a little towards the text colour.
  readonly property color pieLit: Qt.tint(mapLand, Qt.rgba(fg.r, fg.g, fg.b, 0.9))
  readonly property color pieTrack: Qt.tint(mapLand, Qt.rgba(fg.r, fg.g, fg.b, 0.18))
  // Wind: speed | arrow, the arrow ending at the row's right padding.
  readonly property int windSpeedWidth: Style.space(18)
  readonly property int windArrowWidth: Style.space(12)
  readonly property int windGap: Style.space(4)
  readonly property int colWind: windSpeedWidth + windGap + windArrowWidth
  // Gusts as a shadow behind the wind column (Model.gustShadow): the gust
  // and the mean wind as faint areas growing leftwards from the row's right
  // edge, 0–30 m/s across this width. Both take the same fill, so the mean,
  // drawn over the gust, reads a step darker.
  readonly property int gustShadowWidth: Style.space(60)
  readonly property color gustShadowFill: Qt.rgba(fg.r, fg.g, fg.b, 0.055)

  // Chance of precipitation in quarters (Model.chanceQuarters): a slice from
  // twelve o'clock on a faint disc, dimmed at one quarter like low
  // percentages elsewhere. Empty below a quarter. The slice is the disc
  // clipped to whole-pixel rectangles (Model.pieSlices), so its straight
  // edges stay sharp at any size.
  component ChancePie: Item {
    id: pie
    required property int quarters
    readonly property color lit: quarters === 1 ? root.dim : root.pieLit
    width: root.pieSize
    height: root.pieSize
    visible: quarters > 0

    Rectangle {
      anchors.fill: parent
      radius: width / 2
      color: pie.quarters >= 4 ? pie.lit : root.pieTrack
    }
    Repeater {
      model: Model.pieSlices(pie.width, pie.quarters)
      Item {
        id: slice
        required property var modelData
        x: modelData.x
        y: modelData.y
        width: modelData.width
        height: modelData.height
        clip: true

        Rectangle {
          x: -slice.x
          y: -slice.y
          width: pie.width
          height: pie.height
          radius: width / 2
          color: pie.lit
        }
      }
    }
  }

  // Weather warnings (Model.buildWarnings): a tinted row each, above the
  // radar line, worst first. Two rows at most; the second says how many
  // more there are. A click unfolds the provider's advice. Warning colours
  // are fixed, not from the theme, so a red warning reads as red anywhere;
  // darker shades on light themes.
  readonly property var warnColors: mapDarkness >= 0.5 ? ["#f5cf3b", "#ff8c2e", "#ff4d4d"] : ["#9a7800", "#c25700", "#c8102e"]
  // Unfolded rows by warning id; kept here so a row rebuilt by the list
  // (its text changes as time passes) stays unfolded. Cleared on close.
  property var warnUnfolded: ({})
  readonly property var warnRows: (root.view.warnings || []).slice(0, 2)

  function toggleWarning(id) {
    var next = Object.assign({}, warnUnfolded)
    if (next[id]) delete next[id]
    else next[id] = true
    warnUnfolded = next
  }

  component WarningBand: Rectangle {
    id: band
    required property var modelData
    required property int index
    readonly property color tone: root.warnColors[modelData.level - 1]
    readonly property bool unfolded: !!root.warnUnfolded[modelData.id]
    readonly property int more: index === 1 ? (root.view.warnings || []).length - 2 : 0
    readonly property int textLeft: Style.space(12) + triangle.implicitWidth + Style.space(8)
    width: parent ? parent.width : 0
    height: bandLine.height + (unfolded ? details.implicitHeight + Style.space(10) : 0)
    radius: Style.cornerRadius
    color: Qt.tint(root.mapLand, Qt.rgba(tone.r, tone.g, tone.b, 0.13))

    Item {
      id: bandLine
      width: parent.width
      height: Style.space(28)

      Text {
        id: triangle
        anchors.left: parent.left
        anchors.leftMargin: Style.space(12)
        anchors.verticalCenter: parent.verticalCenter
        textFormat: Text.PlainText
        text: "\udb80\udc26"  // nf-md-alert
        color: band.tone
        font.family: root.fontFamily
        font.pixelSize: Style.font.body
      }
      Text {
        id: levelText
        anchors.left: parent.left
        anchors.leftMargin: band.textLeft
        anchors.verticalCenter: parent.verticalCenter
        textFormat: Text.PlainText
        text: band.modelData.label
        color: band.tone
        font.family: root.fontFamily
        font.pixelSize: Style.font.body
        font.bold: true
      }
      Text {
        id: titleText
        anchors.left: levelText.right
        anchors.leftMargin: Style.space(10)
        anchors.right: whenText.left
        anchors.rightMargin: Style.space(10)
        anchors.verticalCenter: parent.verticalCenter
        textFormat: Text.PlainText
        text: band.modelData.title
        elide: Text.ElideRight
        color: root.fg
        font.family: root.fontFamily
        font.pixelSize: Style.font.body
      }
      Text {
        id: whenText
        anchors.right: chevron.left
        anchors.rightMargin: Style.space(10)
        anchors.verticalCenter: parent.verticalCenter
        textFormat: Text.PlainText
        text: band.modelData.when + (band.more > 0 ? "  +" + band.more : "")
        color: root.dim
        font.family: root.fontFamily
        font.pixelSize: Style.font.bodySmall
      }
      Text {
        id: chevron
        anchors.right: parent.right
        anchors.rightMargin: Style.space(12)
        anchors.verticalCenter: parent.verticalCenter
        textFormat: Text.PlainText
        text: "›"
        rotation: band.unfolded ? 90 : 0
        color: root.dim
        font.family: root.fontFamily
        font.pixelSize: Style.font.body
      }
    }

    Column {
      id: details
      visible: band.unfolded
      anchors.top: bandLine.bottom
      anchors.left: parent.left
      anchors.leftMargin: band.textLeft
      anchors.right: parent.right
      anchors.rightMargin: Style.space(12)
      spacing: Style.space(6)

      Text {
        width: parent.width
        visible: titleText.truncated
        textFormat: Text.PlainText
        text: band.modelData.title
        wrapMode: Text.Wrap
        color: root.fg
        font.family: root.fontFamily
        font.pixelSize: Style.font.bodySmall
      }
      Text {
        width: parent.width
        visible: band.modelData.advice !== ""
        textFormat: Text.PlainText
        text: band.modelData.advice
        wrapMode: Text.Wrap
        lineHeight: 1.15
        color: root.fg
        font.family: root.fontFamily
        font.pixelSize: Style.font.bodySmall
      }
      Text {
        width: parent.width
        textFormat: Text.PlainText
        text: [band.modelData.area, [band.modelData.provider, band.modelData.published].filter(function(t) { return t !== "" }).join(" ")]
          .filter(function(t) { return t !== "" }).join(" · ")
        wrapMode: Text.Wrap
        color: root.faint
        font.family: root.fontFamily
        font.pixelSize: Style.font.bodySmall
      }
    }

    MouseArea {
      anchors.fill: parent
      cursorShape: Qt.PointingHandCursor
      onClicked: root.toggleWarning(band.modelData.id)
    }
  }

  TextMetrics {
    id: digitMetrics
    font.family: root.fontFamily
    font.pixelSize: Style.font.body
    text: "0"
  }

  KeyboardPanel {
    id: panel
    anchorItem: root.anchorItem
    owner: root.barIdentity
    bar: root.bar
    open: root.opened
    centerOnBar: true
    focusTarget: keyCatcher
    contentWidth: panel.fittedContentWidth(root.forecastWidth
      + (root.radarOpen ? root.radarGap + Math.round(root.radarMapWidth * root.radarFitScale) : 0))
    contentHeight: panel.fittedContentHeight(Math.max(weatherColumn.implicitHeight,
      root.radarOpen ? radarPane.implicitHeight + Style.space(8) + credits.implicitHeight : 0))

    PanelKeyCatcher {
      id: keyCatcher
      anchors.fill: parent
      blocked: root.editingLocation
      onReturnRequested: root.startEditingLocation()
      onCloseRequested: root.close()
      onTabRequested: function(direction) { root.switchPanel(direction) }
      onMoveRequested: function(dx, dy) {
        // → / l opens the radar side panel, ← / h closes it.
        if (dx > 0 && !root.radarOpen) { root.radarOpen = true; return }
        if (dx < 0 && root.radarOpen) { root.radarOpen = false; return }
        var maxY = Math.max(0, weatherScroll.contentHeight - weatherScroll.height)
        weatherScroll.contentY = Math.max(0, Math.min(maxY, weatherScroll.contentY + dy * Style.space(60)))
      }
      onTextKey: function(key) {
        if (key === "r") root.refresh(true)
        else if ((key === "+" || key === "=") && root.yrRadarActive) root.zoomMap(1)
        else if (key === "-" && root.yrRadarActive) root.zoomMap(-1)
        // Video-player keys: step a frame (pauses), play/pause.
        else if (key === "," && root.yrRadarActive) root.stepFrame(-1)
        else if (key === "." && root.yrRadarActive) root.stepFrame(1)
        else if (key === "p" && root.yrRadarActive) root.togglePause()
      }

      // The hero's sky: a glow from the top-right corner in a colour that
      // follows the weather (Model.skyColor), mixed into the panel background
      // and faded out before the radar line, with the condition glyph large
      // and faint, high in that corner. Drawn under the forecast, out to the
      // panel's edges (into its padding), and scrolled with it.
      Item {
        id: skyClip
        readonly property real inset: panel.padding
        // Inner corner radius of the card (Hyprland's rounding, less the border).
        readonly property real corner: Math.max(0, Style.cornerRadius - Border.top(panel.borderSpec))
        x: -inset
        y: -inset
        width: skyGlow.width
        height: weatherScroll.height + inset
        clip: true
        visible: root.view.ready && !!root.view.current

        Item {
          id: skyGlow
          y: -weatherScroll.contentY
          // The forecast column out to the card's edges. With the radar open
          // the glow carries on past the column, into the gap and the margin
          // above the map, and fades out there; the map covers the rest.
          readonly property real baseWidth: weatherScroll.width + skyClip.inset * 2
          width: baseWidth + (root.radarOpen ? root.radarGap + Style.space(40) : 0)
          height: hero.height + skyClip.inset
          readonly property color sky: root.view.current ? root.view.current.sky : root.mapLand
          // An ellipse 110 % of the width by 170 % of the height around the
          // hero's top right (CSS radial-gradient terms), the same with the
          // radar open or not: a circular gradient drawn stretched, then
          // squashed back.
          readonly property real rx: baseWidth * 1.1
          readonly property real ry: Math.max(1, height * 1.7)
          readonly property real centerX: baseWidth * 0.88
          readonly property real stretchedHeight: height * rx / ry

          Shape {
            width: skyGlow.width
            height: skyGlow.stretchedHeight
            transform: Scale { yScale: skyGlow.ry / skyGlow.rx }
            ShapePath {
              strokeColor: "transparent"
              fillGradient: RadialGradient {
                centerX: skyGlow.centerX
                centerY: 0
                centerRadius: skyGlow.rx
                focalX: skyGlow.centerX
                focalY: 0
                GradientStop { position: 0; color: Qt.tint(root.mapLand, Qt.rgba(skyGlow.sky.r, skyGlow.sky.g, skyGlow.sky.b, 0.42)) }
                GradientStop { position: 0.55; color: Qt.tint(root.mapLand, Qt.rgba(skyGlow.sky.r, skyGlow.sky.g, skyGlow.sky.b, 0.14)) }
                GradientStop { position: 1; color: root.mapLand }
              }
              startX: 0; startY: 0
              PathLine { x: skyGlow.width; y: 0 }
              PathLine { x: skyGlow.width; y: skyGlow.stretchedHeight }
              PathLine { x: 0; y: skyGlow.stretchedHeight }
              PathLine { x: 0; y: 0 }
            }
          }

          // Fade into the panel background towards the bottom, and towards
          // the radar map when it is open.
          Rectangle {
            anchors.fill: parent
            gradient: Gradient {
              GradientStop { position: 0.55; color: Qt.rgba(root.mapLand.r, root.mapLand.g, root.mapLand.b, 0) }
              GradientStop { position: 1; color: root.mapLand }
            }
          }
          Rectangle {
            anchors.fill: parent
            visible: root.radarOpen
            gradient: Gradient {
              orientation: Gradient.Horizontal
              GradientStop { position: (skyGlow.baseWidth - skyClip.inset) / skyGlow.width; color: Qt.rgba(root.mapLand.r, root.mapLand.g, root.mapLand.b, 0) }
              GradientStop { position: 1; color: root.mapLand }
            }
          }

          // The condition glyph, about as tall as the hero, high in the
          // corner and running off the top edge, like the sun high in the sky.
          Text {
            textFormat: Text.PlainText
            text: root.view.current ? root.view.current.icon : ""
            color: Qt.rgba(root.fg.r, root.fg.g, root.fg.b, root.skyGlyphStrength)
            font.family: root.fontFamily
            font.pixelSize: Math.round(skyGlow.height)
            x: skyGlow.baseWidth - width - Math.round(skyGlow.height * 0.06)
            y: -Math.round(skyGlow.height * 0.40)
          }
        }

        // Rounded card corners: the area outside each corner's arc in the
        // panel background, fixed to the card while the glow scrolls (top
        // right only when it is the card's corner).
        Repeater {
          model: skyClip.corner > 0 ? (root.radarOpen ? [false] : [false, true]) : []
          Shape {
            id: cornerShape
            required property bool modelData
            x: modelData ? skyClip.width - skyClip.corner : 0
            width: skyClip.corner
            height: skyClip.corner
            preferredRendererType: Shape.CurveRenderer
            transform: Scale { origin.x: skyClip.corner / 2; xScale: cornerShape.modelData ? -1 : 1 }
            ShapePath {
              fillColor: root.mapLand
              strokeColor: "transparent"
              startX: 0; startY: 0
              PathLine { x: skyClip.corner; y: 0 }
              PathArc { x: 0; y: skyClip.corner; radiusX: skyClip.corner; radiusY: skyClip.corner; direction: PathArc.Counterclockwise }
              PathLine { x: 0; y: 0 }
            }
          }
        }
      }

      Flickable {
        id: weatherScroll
        anchors.left: parent.left
        anchors.top: parent.top
        anchors.bottom: parent.bottom
        width: Math.min(root.forecastWidth, parent.width)
        contentWidth: width
        contentHeight: weatherColumn.implicitHeight
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        interactive: contentHeight > height

        Column {
          id: weatherColumn
          width: weatherScroll.width
          spacing: Style.space(12)

          // ---- Hero: the place on top; the temperature with the condition and
          // how it feels beside it; the values on the right. Its sky (the glow
          // and the faint glyph) is drawn under the list by skyClip, out to the
          // panel's edges.
          Item {
            id: hero
            width: parent.width
            height: placeRow.height + Style.space(8) + Math.max(heroMain.height, statsRow.height) + Style.space(4)

            // Place name; click to search or pick a favourite. The search
            // field takes its place while editing.
            Item {
              id: placeRow
              anchors.left: parent.left
              anchors.leftMargin: Style.space(12)
              anchors.top: parent.top
              width: parent.width - Style.space(24)
              height: root.editingLocation ? editRow.height : placeName.height

              Row {
                id: placeName
                visible: !root.editingLocation && root.hasLocation
                spacing: Style.space(6)

                TapHandler { onTapped: root.startEditingLocation() }
                HoverHandler { cursorShape: Qt.PointingHandCursor }

                Text {
                  id: placePin
                  text: "\uf041"  // nf-fa-map_marker
                  color: root.dim
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.caption
                  anchors.verticalCenter: parent.verticalCenter
                }
                Text {
                  width: Math.min(implicitWidth, Math.max(0, placeRow.width - placePin.implicitWidth - placeName.spacing))
                  textFormat: Text.PlainText
                  text: root.location.name.toUpperCase()
                  elide: Text.ElideRight
                  color: root.dim
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.caption
                  font.letterSpacing: 1
                  anchors.verticalCenter: parent.verticalCenter
                }
              }

              Row {
                id: editRow
                visible: root.editingLocation
                spacing: Style.space(6)

                // The field exists only while editing, and is a TextEdit
                // kept to one line rather than a TextField: through Qt 6.12.0
                // a TextInput (behind every TextField) reads the whole
                // clipboard on the GUI thread whenever it changes, to see if
                // paste is possible, so a stalled clipboard owner would
                // freeze the shell. TextEdit only checks the offered formats
                // when the clipboard changes. Its own paste (Ctrl+V, the
                // middle button) would read the clipboard there too, with no
                // size limit or overall deadline, so both are read outside
                // the shell instead (readClipboard).
                Loader {
                  id: locationLoader
                  active: root.editingLocation
                  sourceComponent: FocusScope {
                    id: locationField
                    property alias text: locationEdit.text
                    readonly property bool hot: locationHover.hovered
                    readonly property var borderSpec: Border.controlSpec(locationEdit.activeFocus ? "focus" : (hot ? "hover-cursor" : "normal"),
                                                                         root.fg, Commons.Color.accent)
                    width: Style.space(210)
                    implicitHeight: locationEdit.implicitHeight + 2 * Style.spacing.inputPaddingY
                                    + Border.top(borderSpec) + Border.bottom(borderSpec)
                    opacity: root.savingLocation ? 0.6 : 1

                    BorderSurface {
                      anchors.fill: parent
                      color: Style.controlFill(locationEdit.activeFocus, locationField.hot, root.fg, Commons.Color.accent)
                      borderSpec: locationField.borderSpec
                      radius: Style.cornerRadius
                    }
                    HoverHandler {
                      id: locationHover
                      enabled: !root.savingLocation
                      cursorShape: Qt.IBeamCursor
                    }
                    // A click on the padding focuses the field too.
                    TapHandler { enabled: !root.savingLocation; onTapped: locationEdit.forceActiveFocus() }
                    // Scrolls sideways to keep the cursor in view.
                    Flickable {
                      id: locationFlick
                      anchors.fill: parent
                      anchors.leftMargin: Style.spacing.controlPaddingX + Border.left(locationField.borderSpec)
                      anchors.rightMargin: Style.spacing.controlPaddingX + Border.right(locationField.borderSpec)
                      anchors.topMargin: Style.spacing.inputPaddingY + Border.top(locationField.borderSpec)
                      anchors.bottomMargin: Style.spacing.inputPaddingY + Border.bottom(locationField.borderSpec)
                      contentWidth: locationEdit.contentWidth
                      contentHeight: height
                      flickableDirection: Flickable.HorizontalFlick
                      interactive: false
                      clip: true

                      TextEdit {
                        id: locationEdit
                        width: Math.max(locationFlick.width, contentWidth)
                        height: locationFlick.height
                        focus: true
                        readOnly: root.savingLocation
                        textFormat: TextEdit.PlainText
                        wrapMode: TextEdit.NoWrap
                        verticalAlignment: TextEdit.AlignVCenter
                        selectByMouse: !root.savingLocation
                        color: root.fg
                        selectionColor: Style.selectionFillFor(root.fg, Commons.Color.accent)
                        selectedTextColor: root.fg
                        font.family: root.fontFamily
                        font.pixelSize: Style.font.body
                        onCursorRectangleChanged: {
                          var r = cursorRectangle
                          if (r.x < locationFlick.contentX) locationFlick.contentX = r.x
                          else if (r.x + r.width > locationFlick.contentX + locationFlick.width)
                            locationFlick.contentX = r.x + r.width - locationFlick.width
                        }
                        Accessible.name: root.t.searchPlaceholder
                        // One line, at most the search length, as a TextField
                        // with maximumLength. A paste (insertPasted) is
                        // cleaned before it goes in, as one edit. Anything
                        // else that brings in more (typing, an input method) is
                        // tidied here: what came in past the limit is dropped
                        // (it ends at the cursor), then line breaks and tabs
                        // become spaces. Edited in place, not by assigning
                        // text, which would clear the undo history; Ctrl+Z
                        // takes back the tidying edits with the change, and
                        // redo puts them back together.
                        property bool tidying: false
                        property int tidyEdits: 0
                        property int redoEdits: 0
                        function searchChanged() {
                          root.searchText = text
                          if (root.editingLocation && !root.savingLocation) geocodeDebounce.restart()
                        }
                        onTextChanged: {
                          if (tidying) return
                          tidying = true
                          var edits = 0
                          var excess = length - Model.MAX_SEARCH_LENGTH
                          if (excess > 0) {
                            const end = Math.max(excess, cursorPosition)
                            remove(end - excess, end)
                            edits++
                          }
                          var breaks = /[\t\r\n\u2028\u2029]/g, m
                          while ((m = breaks.exec(text)) !== null) {
                            remove(m.index, m.index + 1)
                            insert(m.index, " ")
                            edits += 2
                          }
                          tidyEdits = edits
                          redoEdits = 0
                          tidying = false
                          searchChanged()
                        }
                        // Reads the clipboard (or with primary, the
                        // selection) through pasteProc. The field as it is
                        // now is the paste's target; one read at a time.
                        function readClipboard(primary) {
                          if (pasteProc.running) return
                          pasteProc.target = { text: text, start: selectionStart, end: selectionEnd }
                          pasteProc.command = Model.pasteCommand(primary)
                          pasteProc.running = true
                        }
                        // The read text replaces the selection as one line
                        // cut to the room left, unless the field changed
                        // while it was read. One undo step: TextEdit merges
                        // adjacent inserts with typing before and after
                        // unless the document is marked unmodified on both
                        // sides.
                        function insertPasted(raw, target) {
                          if (text !== target.text || selectionStart !== target.start || selectionEnd !== target.end) return
                          var room = Model.MAX_SEARCH_LENGTH - (length - (selectionEnd - selectionStart))
                          var pasted = Model.oneLinePaste(raw, room)
                          if (pasted === "") return
                          tidying = true
                          textDocument.modified = false
                          cursorSelection.text = pasted
                          textDocument.modified = false
                          tidyEdits = 0
                          redoEdits = 0
                          tidying = false
                          searchChanged()
                        }
                        Process {
                          id: pasteProc
                          property var target: null
                          stdout: StdioCollector {
                            id: pasteOut
                            waitForEnd: true
                          }
                          onExited: function(exitCode) {
                            var target = pasteProc.target
                            pasteProc.target = null
                            if (exitCode === 0 && target) locationEdit.insertPasted(pasteOut.text, target)
                          }
                        }
                        // The middle button pastes the selection where it
                        // is clicked; held here so TextEdit never sees it.
                        MouseArea {
                          anchors.fill: parent
                          enabled: !root.savingLocation
                          acceptedButtons: Qt.MiddleButton
                          onClicked: function(mouse) {
                            locationEdit.forceActiveFocus()
                            locationEdit.cursorPosition = locationEdit.positionAt(mouse.x, mouse.y)
                            locationEdit.readClipboard(true)
                          }
                        }
                        function undoTidied() {
                          var before = text
                          tidying = true
                          var undone = 0
                          for (; undone <= tidyEdits && canUndo; undone++) undo()
                          // A refused keystroke changed nothing: undo the
                          // edit before it, as the user expects (and redo
                          // only that one).
                          if (text === before && canUndo) {
                            undo()
                            undone = 0
                          }
                          redoEdits = undone
                          tidyEdits = 0
                          tidying = false
                          searchChanged()
                        }
                        function redoTidied() {
                          tidying = true
                          var redone = 0
                          for (; redone < redoEdits && canRedo; redone++) redo()
                          tidyEdits = redone - 1
                          redoEdits = 0
                          tidying = false
                          searchChanged()
                        }
                        Keys.onPressed: function(event) {
                          if (event.key === Qt.Key_Escape) {
                            if (root.hasLocation) root.cancelEditingLocation()
                            else root.close()
                            event.accepted = true
                            return
                          }
                          // While saving, Escape still cancels; everything else is held off.
                          if (root.savingLocation) {
                            event.accepted = true
                            return
                          }
                          // Grouping covers the step right after a tidied
                          // change or its undo; a plain undo or redo in
                          // between leaves the rest to TextEdit, one step
                          // at a time.
                          if (event.matches(StandardKey.Undo)) {
                            if (tidyEdits > 0) {
                              undoTidied()
                              event.accepted = true
                            } else {
                              redoEdits = 0
                            }
                          } else if (event.matches(StandardKey.Redo)) {
                            if (redoEdits > 1) {
                              redoTidied()
                              event.accepted = true
                            } else {
                              redoEdits = 0
                              tidyEdits = 0
                            }
                          } else if (event.matches(StandardKey.Paste)) {
                            readClipboard(false)
                            event.accepted = true
                          } else if (event.key === Qt.Key_Down) {
                            if (root.suggestionIndex < root.dropdownRows.length - 1) root.suggestionIndex++
                            event.accepted = true
                          } else if (event.key === Qt.Key_Delete && root.showingFavorites) {
                            const row = root.dropdownRows[root.suggestionIndex]
                            if (row && root.service) root.service.removeFavorite(row.placeKey)
                            root.suggestionIndex = Math.max(0, Math.min(root.suggestionIndex, root.dropdownRows.length - 1))
                            event.accepted = true
                          } else if (event.key === Qt.Key_Up) {
                            if (root.suggestionIndex > 0) root.suggestionIndex--
                            event.accepted = true
                          } else if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter) {
                            root.commitLocation()
                            event.accepted = true
                          } else if (event.key === Qt.Key_Tab || event.key === Qt.Key_Backtab) {
                            event.accepted = true
                          }
                        }
                      }
                    }
                    Text {
                      x: locationFlick.x
                      anchors.verticalCenter: parent.verticalCenter
                      visible: locationEdit.text === "" && locationEdit.preeditText === ""
                      textFormat: Text.PlainText
                      text: root.t.searchPlaceholder
                      color: Qt.darker(root.fg, 1.6)
                      font: locationEdit.font
                    }
                  }
                }

                // Spinner while a picked place's forecast loads. Only ever
                // shown spinning, so a stopped animation can't leave it tilted.
                Text {
                  width: Style.space(18)
                  anchors.verticalCenter: parent.verticalCenter
                  horizontalAlignment: Text.AlignHCenter
                  visible: root.savingLocation
                  textFormat: Text.PlainText
                  text: "󰦖"
                  font.family: root.fontFamily
                  color: root.dim
                  font.pixelSize: Style.font.bodySmall
                  RotationAnimator on rotation {
                    running: root.savingLocation && !Style.reduceMotion
                    from: 0; to: 360
                    duration: Style.duration(800)
                    loops: Animation.Infinite
                  }
                }
              }
            }

            // Temperature, then the condition with how it feels under it.
            Row {
              id: heroMain
              anchors.left: parent.left
              anchors.leftMargin: Style.space(12)
              anchors.top: placeRow.bottom
              anchors.topMargin: Style.space(8)
              visible: root.view.ready
              spacing: Style.space(12)

              // A tight box (0.95 of the font size) with the digits centred
              // in it, rather than the font's full line spacing, which would
              // leave the hero tall with empty space above and below them.
              Item {
                id: tempBox
                width: tempBig.width + Style.space(2) + tempUnit.width
                height: Math.round(tempBig.font.pixelSize * 0.95)

                TextMetrics {
                  id: tempMetrics
                  font: tempBig.font
                  text: tempBig.text
                }
                Text {
                  id: tempBig
                  // The temperature as it stands; one that changes while
                  // the panel is open (a fresh nowcast just after opening)
                  // fades over rather than jumping.
                  readonly property string current: root.view.current ? String(root.view.current.temp) : "—"
                  property string shown: ""
                  Component.onCompleted: shown = current
                  onCurrentChanged: {
                    if (root.opened && shown !== "—" && current !== "—") {
                      tempFade.restart()
                    } else {
                      tempFade.stop()
                      opacity = 1
                      shown = current
                    }
                  }
                  SequentialAnimation {
                    id: tempFade
                    NumberAnimation {
                      target: tempBig; property: "opacity"; to: 0
                      duration: Style.duration(90); easing.type: Easing.InQuad
                    }
                    ScriptAction { script: tempBig.shown = tempBig.current }
                    NumberAnimation {
                      target: tempBig; property: "opacity"; to: 1
                      duration: Style.duration(150); easing.type: Easing.OutQuad
                    }
                  }
                  textFormat: Text.PlainText
                  text: shown
                  color: root.fg
                  font.family: root.fontFamily
                  // Deliberately outside the Style.font scale, like the glyph.
                  font.pixelSize: 46
                  font.bold: true
                  // Metrics rects are relative to the baseline (y grows downwards).
                  y: Math.round((tempBox.height - tempMetrics.tightBoundingRect.height) / 2
                     - (baselineOffset + tempMetrics.tightBoundingRect.y))
                }
                Text {
                  id: tempUnit
                  anchors.left: tempBig.right
                  anchors.leftMargin: Style.space(2)
                  textFormat: Text.PlainText
                  text: "°C"
                  color: root.fg
                  font.family: root.fontFamily
                  font.pixelSize: Math.round(Style.font.display * 0.75)
                }
              }

              Column {
                anchors.verticalCenter: parent.verticalCenter
                spacing: Style.space(2)

                // Room up to the values, laid out at their smallest gaps. The
                // condition wraps to a second line when it needs to, then
                // steps down one font size, and is elided only past that.
                Text {
                  id: heroCondition
                  readonly property real room: Math.max(Style.space(60), hero.width - root.skyGlyphRoom
                    - statsRow.columnsWidth - Style.space(10) * 2 - Style.space(16)
                    - heroMain.anchors.leftMargin - tempBox.width - heroMain.spacing)
                  readonly property var sizes: [Style.font.subtitle, Style.font.body]
                  // The largest size whose two lines hold the whole text.
                  readonly property int fitSize: {
                    for (let i = 0; i < conditionProbes.count; i++) {
                      const probe = conditionProbes.itemAt(i) as Text
                      if (probe && !probe.truncated) return sizes[i]
                    }
                    return sizes[sizes.length - 1]
                  }
                  width: Math.min(implicitWidth, room)
                  textFormat: Text.PlainText
                  text: root.view.current ? root.view.current.description : ""
                  wrapMode: Text.Wrap
                  maximumLineCount: 2
                  elide: Text.ElideRight
                  color: root.fg
                  font.family: root.fontFamily
                  font.pixelSize: fitSize
                  font.bold: true

                  Repeater {
                    id: conditionProbes
                    model: heroCondition.sizes
                    Text {
                      required property int modelData
                      visible: false
                      width: heroCondition.room
                      textFormat: Text.PlainText
                      text: heroCondition.text
                      wrapMode: Text.Wrap
                      maximumLineCount: 2
                      elide: Text.ElideRight
                      font.family: root.fontFamily
                      font.pixelSize: modelData
                      font.bold: true
                    }
                  }
                }
                Text {
                  textFormat: Text.PlainText
                  visible: !!root.view.current && root.view.current.feelsLike !== null
                  text: root.view.current ? root.t.feels + " " + root.view.current.feelsLike + "°" : ""
                  color: root.dim
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.bodySmall
                }
              }
            }

            // Wind, humidity, pressure, each with its small print under it:
            // the gusts, nothing, and a bar for how high the pressure is.
            // They stop short of the panel's edge, leaving the corner to the
            // sky glyph; the gaps between them shrink (14 down to 10) when wide
            // values would otherwise run into the condition.
            Row {
              id: statsRow
              anchors.right: parent.right
              anchors.rightMargin: root.skyGlyphRoom
              anchors.verticalCenter: heroMain.verticalCenter
              visible: root.view.ready
              readonly property real available: hero.width - root.skyGlyphRoom - (heroMain.x + heroMain.width) - Style.space(16)
              readonly property real columnsWidth: windStat.implicitWidth + humidityStat.implicitWidth + pressureStat.implicitWidth
              spacing: Math.max(Style.space(10), Math.min(Style.space(14), Math.floor((available - columnsWidth) / 2)))

              component StatColumn: Column {
                required property string label
                required property string value
                property string sub: ""
                spacing: Style.space(2)

                Text {
                  textFormat: Text.PlainText
                  text: parent.label.toUpperCase()
                  color: root.dim
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.caption
                  font.letterSpacing: 1
                }
                Text {
                  textFormat: Text.PlainText
                  text: parent.value
                  color: root.fg
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.body
                }
                Text {
                  textFormat: Text.PlainText
                  visible: parent.sub !== ""
                  text: parent.sub
                  color: root.dim
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.caption
                }
              }

              StatColumn {
                id: windStat
                label: root.t.wind
                value: !root.view.current || root.view.current.wind.speed === null ? "—"
                  : root.view.current.wind.speed + " m/s " + root.view.current.wind.arrow
                sub: !root.view.current || root.view.current.wind.gust === null ? ""
                  : root.t.gust + " " + root.view.current.wind.gust
              }

              StatColumn {
                id: humidityStat
                label: root.t.humidity
                value: !root.view.current || root.view.current.humidity === null ? "—"
                  : root.view.current.humidity + "%"
              }

              StatColumn {
                id: pressureStat
                label: root.t.pressure
                value: !root.view.current || root.view.current.pressure === null ? "—"
                  : root.view.current.pressure.value + " hPa " + root.view.current.pressure.arrow

                // Low, normal and high as three segments, the one the
                // pressure is in lit, with a notch at the value; the greys
                // of the day list's range bars, the track a little stronger
                // on the lighter hero. As wide as the widest value, so it
                // holds still as the number changes.
                Item {
                  id: pressureBar
                  readonly property var pressure: root.view.current ? root.view.current.pressure : null
                  readonly property int gap: Style.space(2)
                  readonly property int lowEnd: Math.round(pressure ? pressure.edges[0] * width : 0)
                  readonly property int highStart: Math.round(pressure ? pressure.edges[1] * width : 0)
                  visible: !!pressure
                  width: Math.ceil(pressureWidest.advanceWidth)
                  height: Math.ceil(captionMetrics.height)

                  TextMetrics {
                    id: pressureWidest
                    font.family: root.fontFamily
                    font.pixelSize: Style.font.body
                    text: "0000 hPa \u2192"
                  }
                  FontMetrics {
                    id: captionMetrics
                    font.family: root.fontFamily
                    font.pixelSize: Style.font.caption
                  }

                  Repeater {
                    model: pressureBar.pressure ? [
                      [0, pressureBar.lowEnd - pressureBar.gap / 2],
                      [pressureBar.lowEnd + pressureBar.gap / 2, pressureBar.highStart - pressureBar.gap / 2],
                      [pressureBar.highStart + pressureBar.gap / 2, pressureBar.width]
                    ] : []
                    Rectangle {
                      required property var modelData
                      required property int index
                      x: Math.round(modelData[0])
                      width: Math.round(modelData[1]) - x
                      height: Style.space(3)
                      radius: height / 2
                      y: Math.round((pressureBar.height - height) / 2)
                      color: root.fg
                      opacity: pressureBar.pressure && index === pressureBar.pressure.zone ? 0.6 : 0.14
                    }
                  }
                  Rectangle {
                    visible: !!pressureBar.pressure
                    width: Style.space(2)
                    height: Style.space(8)
                    radius: width / 2
                    x: pressureBar.pressure ? Math.max(0, Math.min(pressureBar.width - width,
                      Math.round(pressureBar.pressure.mark * pressureBar.width - width / 2))) : 0
                    anchors.verticalCenter: parent.verticalCenter
                    color: root.fg
                  }
                }
              }
            }
          }

          // ---- Favourites (empty field) or search suggestions.
          Column {
            id: searchDropdown
            visible: root.editingLocation && !root.savingLocation
              && (root.dropdownRows.length > 0 || (!root.showingFavorites && root.geocodeSearched) || root.locationSaveFailed)
            width: parent.width
            spacing: 0

            Text {
              visible: root.locationSaveFailed
              leftPadding: Style.space(16)
              textFormat: Text.PlainText
              text: root.t.locationSaveFailed
              color: Commons.Color.urgent
              font.family: root.fontFamily
              font.pixelSize: Style.font.bodySmall
            }

            Repeater {
              model: ScriptModel { values: root.dropdownRows; objectProp: "key" }

              Rectangle {
                id: dropdownRow
                required property var modelData
                required property int index
                width: parent.width
                height: suggestionRow.implicitHeight + Style.space(12)
                radius: Style.cornerRadius
                color: index === root.suggestionIndex ? Style.hoverFillFor(root.fg, Commons.Color.accent) : "transparent"

                // Favourite rows: a star first; the current place dimmed.
                readonly property bool favorite: modelData.placeKey !== undefined
                readonly property bool current: favorite && modelData.current

                Row {
                  id: suggestionRow
                  anchors.left: parent.left
                  anchors.leftMargin: Style.space(16)
                  anchors.right: parent.right
                  anchors.rightMargin: Style.space(40)
                  anchors.verticalCenter: parent.verticalCenter
                  spacing: Style.space(8)
                  readonly property real avail: Math.max(0, width - (favStar.visible ? favStar.implicitWidth + spacing : 0))

                  Text {
                    id: favStar
                    visible: dropdownRow.favorite
                    anchors.verticalCenter: parent.verticalCenter
                    text: "\uf005"  // nf-fa-star
                    color: dropdownRow.current ? root.faint : Commons.Color.accent
                    font.family: root.fontFamily
                    font.pixelSize: Style.font.bodySmall
                  }
                  Text {
                    id: suggestionName
                    width: Math.min(implicitWidth, suggestionRow.avail)
                    textFormat: Text.PlainText
                    text: dropdownRow.modelData.name
                    elide: Text.ElideRight
                    color: dropdownRow.current ? root.dim
                      : dropdownRow.index === root.suggestionIndex ? Style.hoverStateColor(root.fg, Commons.Color.accent) : root.fg
                    font.family: root.fontFamily
                    font.pixelSize: Style.font.body
                  }
                  Text {
                    readonly property real room: Math.max(0, suggestionRow.avail - suggestionName.width - suggestionRow.spacing)
                    textFormat: Text.PlainText
                    visible: text !== "" && room > Style.space(24)
                    width: Math.min(implicitWidth, room)
                    text: dropdownRow.modelData.description
                    elide: Text.ElideRight
                    color: root.dim
                    font.family: root.fontFamily
                    font.pixelSize: Style.font.bodySmall
                    anchors.verticalCenter: parent.verticalCenter
                  }
                }

                MouseArea {
                  id: rowArea
                  anchors.fill: parent
                  hoverEnabled: true
                  cursorShape: Qt.PointingHandCursor
                  onPositionChanged: root.suggestionIndex = dropdownRow.index
                  onClicked: dropdownRow.favorite ? root.pickFavorite(dropdownRow.modelData) : root.pickSuggestion(dropdownRow.modelData)
                }
                // Remove a favourite (also Delete on the selected row). Its
                // own MouseArea on top, so the click doesn't pick the row.
                MouseArea {
                  id: removeArea
                  visible: dropdownRow.favorite && (rowArea.containsMouse || containsMouse)
                  anchors.right: parent.right
                  anchors.rightMargin: Style.space(8)
                  anchors.verticalCenter: parent.verticalCenter
                  width: Style.space(24)
                  height: parent.height
                  hoverEnabled: true
                  cursorShape: Qt.PointingHandCursor
                  onClicked: {
                    if (root.service) root.service.removeFavorite(dropdownRow.modelData.placeKey)
                    root.suggestionIndex = Math.max(0, Math.min(root.suggestionIndex, root.dropdownRows.length - 1))
                  }

                  Text {
                    anchors.centerIn: parent
                    text: "\uf00d"  // nf-fa-times
                    color: removeArea.containsMouse ? root.fg : root.dim
                    font.family: root.fontFamily
                    font.pixelSize: Style.font.bodySmall
                  }
                }
                // Search results: \u2606 adds the place as a favourite, \u2605 removes
                // it, without switching to it. A full list takes no more
                // (Model.FAVORITES_MAX).
                MouseArea {
                  id: starArea
                  readonly property bool starred: Model.isFavorite(root.favorites, dropdownRow.modelData)
                  readonly property bool canAdd: root.favorites.length < Model.FAVORITES_MAX
                  visible: !dropdownRow.favorite
                  anchors.right: parent.right
                  anchors.rightMargin: Style.space(8)
                  anchors.verticalCenter: parent.verticalCenter
                  width: Style.space(24)
                  height: parent.height
                  hoverEnabled: true
                  cursorShape: starred || canAdd ? Qt.PointingHandCursor : Qt.ArrowCursor
                  onClicked: if ((starred || canAdd) && root.service) root.service.toggleFavorite(dropdownRow.modelData)

                  Text {
                    anchors.centerIn: parent
                    text: starArea.starred ? "\uf005" : "\uf006"  // nf-fa-star / star_o
                    color: starArea.starred ? Commons.Color.accent
                      : starArea.containsMouse && starArea.canAdd ? root.fg : root.dim
                    opacity: starArea.starred || starArea.canAdd ? 1 : 0.4
                    font.family: root.fontFamily
                    font.pixelSize: Style.font.bodySmall
                  }
                }
              }
            }

            Text {
              visible: !root.showingFavorites && root.geocodeSearched && root.locationSuggestions.length === 0
              leftPadding: Style.space(16)
              text: root.t.noResults
              color: root.dim
              font.family: root.fontFamily
              font.pixelSize: Style.font.bodySmall
              font.italic: true
            }
          }

          // ---- No location yet.
          Column {
            visible: !root.hasLocation
            width: parent.width
            spacing: Style.space(10)

            Text {
              anchors.horizontalCenter: parent.horizontalCenter
              textFormat: Text.PlainText
              text: root.t.noLocation
              color: root.dim
              font.family: root.fontFamily
              font.pixelSize: Style.font.body
            }
            Button {
              anchors.horizontalCenter: parent.horizontalCenter
              visible: !root.editingLocation
              text: root.t.chooseLocation
              onClicked: root.startEditingLocation()
            }
          }

          Text {
            visible: root.hasLocation && !root.view.ready
            leftPadding: Style.space(12)
            text: root.lastError !== "" ? root.t.fetching + " (" + root.lastError + ")" : root.t.fetching
            color: root.dim
            font.family: root.fontFamily
            font.pixelSize: Style.font.bodySmall
            font.italic: true
          }

          // ---- Weather warnings for the location, while there are any.
          Column {
            visible: root.hasLocation && root.warnRows.length > 0
            width: parent.width
            spacing: Style.space(4)

            Repeater {
              model: ScriptModel { values: root.warnRows; objectProp: "key" }
              WarningBand {}
            }
          }

          // ---- Radar nowcast: one sentence + 2-hour precipitation sparkline.
          Item {
            visible: root.view.ready && !!root.view.nowcast
            width: parent.width
            height: Style.space(28)

            Rectangle {
              anchors.fill: parent
              radius: Style.cornerRadius
              color: root.fg
              opacity: root.view.nowcast && root.view.nowcast.wet ? 0.10 : 0.05
            }

            // Up to the outlook line, or the Radar button when that is
            // hidden. A line too long for that (a few Finnish ones) steps
            // down one font size, as the hourly conditions do.
            Text {
              anchors.left: parent.left
              anchors.leftMargin: Style.space(12)
              anchors.right: sparkline.visible ? sparkline.left : radarToggle.left
              anchors.rightMargin: Style.space(10)
              anchors.verticalCenter: parent.verticalCenter
              textFormat: Text.PlainText
              fontSizeMode: Text.HorizontalFit
              minimumPixelSize: Style.font.bodySmall
              elide: Text.ElideRight
              text: "  " + (root.view.nowcast ? root.view.nowcast.summary : "")  // raindrop
              // Muted while MET's radar is down for the place.
              color: root.view.nowcast && root.view.nowcast.unavailable ? root.dim : root.fg
              font.family: root.fontFamily
              font.pixelSize: Style.font.body
            }

            // Radar map toggle.
            Rectangle {
              id: radarToggle
              anchors.right: parent.right
              anchors.rightMargin: Style.space(4)
              anchors.verticalCenter: parent.verticalCenter
              width: radarToggleText.implicitWidth + Style.space(14)
              height: parent.height - Style.space(8)
              radius: Style.cornerRadius
              color: radarToggleArea.containsMouse || root.radarOpen ? Style.hoverFillFor(root.fg, Commons.Color.accent) : "transparent"

              Text {
                id: radarToggleText
                anchors.centerIn: parent
                textFormat: Text.PlainText
                text: root.t.radar + (root.radarOpen ? " ‹" : " ›")
                color: root.fg
                font.family: root.fontFamily
                font.pixelSize: Style.font.bodySmall
              }

              MouseArea {
                id: radarToggleArea
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onEntered: if (!root.radarOpen && root.service) root.service.prepareRadar()
                onClicked: root.toggleRadar()
              }
            }

            // The outlook as bars, only when it holds precipitation: a dry
            // one adds nothing to the line beside it.
            Row {
              id: sparkline
              visible: !!root.view.nowcast && root.view.nowcast.wet
              anchors.right: radarToggle.left
              anchors.rightMargin: Style.space(10)
              anchors.bottom: parent.bottom
              anchors.bottomMargin: Style.space(6)
              height: Style.space(16)
              spacing: 1

              Repeater {
                model: ScriptModel { values: root.view.nowcast ? root.view.nowcast.points : []; objectProp: "key" }

                Rectangle {
                  required property var modelData
                  anchors.bottom: parent.bottom
                  width: Style.space(4)
                  // Scaled to yr.no's "heavy" level (2.7 mm/h).
                  height: Math.max(1, Math.min(1, modelData.rate / 2.7) * sparkline.height)
                  color: root.fg
                  opacity: modelData.rate > 0 ? 0.8 : 0.25
                }
              }
            }
          }

          // ---- Hourly forecast per day.
          Repeater {
            model: ScriptModel { values: root.view.ready ? root.view.days : []; objectProp: "key" }

            Column {
              id: daySection
              required property var modelData
              required property int index
              width: weatherColumn.width
              spacing: Style.space(2)

              PanelSeparator { width: parent.width }

              Item {
                width: parent.width
                height: dayTitle.implicitHeight

                Text {
                  id: dayTitle
                  topPadding: Style.space(6)
                  bottomPadding: Style.space(4)
                  leftPadding: Style.space(8)
                  textFormat: Text.PlainText
                  text: daySection.modelData.title.toUpperCase()
                  color: root.dim
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.caption
                  font.letterSpacing: 1
                  font.bold: true
                }

                // Column icons over temperature, precipitation chance and
                // wind, on the first day only. Column edges as in the rows
                // below (laid out right to left from the row's padding).
                Item {
                  id: columnIcons
                  visible: daySection.index === 0
                  anchors.fill: parent
                  anchors.topMargin: dayTitle.topPadding
                  anchors.bottomMargin: dayTitle.bottomPadding

                  readonly property real charWidth: digitMetrics.advanceWidth
                  readonly property real gap: Style.space(6)
                  readonly property real windX: width - Style.space(8) - root.colWind
                  readonly property real popRight: windX - gap - root.colAmount - gap
                  readonly property real tempRight: popRight - root.colPop - gap
                  readonly property real popCenter: popRight - root.colPop / 2

                  component ColumnIcon: Text {
                    required property real center
                    x: Math.round(center - width / 2)
                    width: Style.space(16)
                    anchors.verticalCenter: parent.verticalCenter
                    horizontalAlignment: Text.AlignHCenter
                    textFormat: Text.PlainText
                    color: root.dim
                    font.family: root.fontFamily
                    font.pixelSize: Style.font.body
                  }
                  // The thermometer over the last digit and the unit, the
                  // precipitation icon over the chance pie.
                  ColumnIcon { center: columnIcons.tempRight - columnIcons.charWidth; text: "\udb81\udd0f" }  // nf-md-thermometer
                  // A raindrop or snowflake, or a faint slashed drop when no
                  // row shows precipitation. Sleet has its own icon below.
                  ColumnIcon {
                    readonly property string kind: daySection.modelData.precipKind
                    center: columnIcons.popCenter
                    visible: kind !== "sleet"
                    color: kind === "" ? root.faint : root.dim
                    text: kind === "snow" ? "" : kind === "rain" ? "" : "\udb81\udd8d"  // snowflake_cold, raindrop, nf-md-water_off
                  }
                  // Sleet: the snowflake in front of the raindrop, cut into
                  // it by a thin gap, as one glyph. Nudged right of its box
                  // centre: the solid drop outweighs the thin snowflake.
                  Item {
                    id: sleetIcon
                    visible: daySection.modelData.precipKind === "sleet"
                    x: Math.round(columnIcons.popCenter - width / 2) + Style.space(1)
                    width: Style.space(20)
                    height: parent.height

                    component SleetGlyph: Text {
                      width: sleetIcon.width
                      height: sleetIcon.height
                      horizontalAlignment: Text.AlignHCenter
                      verticalAlignment: Text.AlignVCenter
                      textFormat: Text.PlainText
                      color: root.dim
                      font.family: root.fontFamily
                    }
                    SleetGlyph {
                      id: sleetDrop
                      x: -Style.space(3)
                      text: ""  // raindrop
                      font.pixelSize: Math.round(Style.font.body * 4 / 3)
                      visible: false
                      layer.enabled: true
                    }
                    // The snowflake with its outline, laid over the drop's
                    // area: the part of the drop cut away.
                    Item {
                      id: sleetGap
                      x: sleetDrop.x
                      width: sleetDrop.width
                      height: sleetDrop.height
                      visible: false
                      layer.enabled: true
                      SleetGlyph {
                        x: sleetFlake.x - sleetDrop.x
                        y: sleetFlake.y - sleetDrop.y
                        text: sleetFlake.text
                        font.pixelSize: sleetFlake.font.pixelSize
                        color: "white"
                        style: Text.Outline
                        styleColor: "white"
                      }
                    }
                    MultiEffect {
                      source: sleetDrop
                      x: sleetDrop.x
                      width: sleetDrop.width
                      height: sleetDrop.height
                      maskEnabled: true
                      maskInverted: true
                      maskSource: sleetGap
                    }
                    SleetGlyph {
                      id: sleetFlake
                      x: Style.space(2)
                      y: Style.space(1)
                      text: ""  // snowflake_cold
                      font.pixelSize: Style.font.body
                    }
                  }
                  // Centred over the speed and arrow.
                  ColumnIcon {
                    center: columnIcons.windX + root.colWind / 2
                    text: "\ue34b"  // strong wind
                  }
                }
              }

              // The hours over their gust shadow.
              Item {
                width: parent.width
                height: dayRows.height

                Shape {
                  id: gustShadow
                  readonly property var outlines: Model.gustShadow(daySection.modelData.rows, root.gustShadowWidth,
                                                                   root.hourRowHeight, root.hourRowHeight + dayRows.spacing)
                  x: parent.width - Style.space(8) - width
                  width: root.gustShadowWidth
                  height: dayRows.height
                  preferredRendererType: Shape.CurveRenderer

                  ShapePath {
                    fillColor: root.gustShadowFill
                    strokeColor: "transparent"
                    PathPolyline { path: gustShadow.outlines.gust.map(p => Qt.point(p.x, p.y)) }
                  }
                  ShapePath {
                    fillColor: root.gustShadowFill
                    strokeColor: "transparent"
                    PathPolyline { path: gustShadow.outlines.mean.map(p => Qt.point(p.x, p.y)) }
                  }
                }

                Column {
                  id: dayRows
                  width: parent.width
                  spacing: daySection.spacing

                  Repeater {
                    model: ScriptModel { values: daySection.modelData.rows; objectProp: "key" }

                    Row {
                      id: hourRow
                      required property var modelData
                      x: Style.space(8)
                      width: weatherColumn.width - Style.space(16)
                      height: root.hourRowHeight
                      spacing: Style.space(6)

                      Text {
                        width: root.colHour
                        anchors.verticalCenter: parent.verticalCenter
                        textFormat: Text.PlainText
                        text: hourRow.modelData.hour
                        color: root.dim
                        font.family: root.fontFamily
                        font.pixelSize: Style.font.body
                      }
                      Text {
                        width: root.colIcon
                        anchors.verticalCenter: parent.verticalCenter
                        horizontalAlignment: Text.AlignHCenter
                        textFormat: Text.PlainText
                        text: hourRow.modelData.icon
                        color: root.fg
                        font.family: root.fontFamily
                        font.pixelSize: Style.font.title
                      }
                      Text {
                        width: parent.width - root.colHour - root.colIcon - root.colTemp - root.colPop - root.colAmount - root.colWind - parent.spacing * 6
                        anchors.verticalCenter: parent.verticalCenter
                        textFormat: Text.PlainText
                        text: hourRow.modelData.description
                        // A long condition steps down one font size before
                        // it is elided.
                        fontSizeMode: Text.HorizontalFit
                        minimumPixelSize: Style.font.bodySmall
                        elide: Text.ElideRight
                        color: root.fg
                        font.family: root.fontFamily
                        font.pixelSize: Style.font.body
                      }
                      Text {
                        width: root.colTemp
                        anchors.verticalCenter: parent.verticalCenter
                        horizontalAlignment: Text.AlignRight
                        textFormat: Text.PlainText
                        text: hourRow.modelData.temp + "°"
                        color: root.fg
                        font.family: root.fontFamily
                        font.pixelSize: Style.font.body
                      }
                      Item {
                        width: root.colPop
                        height: root.pieSize
                        anchors.verticalCenter: parent.verticalCenter

                        ChancePie {
                          anchors.centerIn: parent
                          quarters: hourRow.modelData.precip.quarters
                        }
                      }
                      // Left-aligned, next to the pie it belongs with.
                      Text {
                        width: root.colAmount
                        anchors.verticalCenter: parent.verticalCenter
                        textFormat: Text.PlainText
                        text: hourRow.modelData.precip.text
                        color: root.fg
                        font.family: root.fontFamily
                        font.pixelSize: Style.font.bodySmall
                      }
                      // Speed (right-aligned) and arrow in fixed sub-columns so
                      // each lines up across rows.
                      Row {
                        width: root.colWind
                        anchors.verticalCenter: parent.verticalCenter
                        spacing: root.windGap
                        visible: hourRow.modelData.wind.speed !== null

                        Text {
                          width: root.windSpeedWidth
                          horizontalAlignment: Text.AlignRight
                          textFormat: Text.PlainText
                          text: String(hourRow.modelData.wind.speed)
                          color: root.fg
                          font.family: root.fontFamily
                          font.pixelSize: Style.font.body
                        }
                        Text {
                          width: root.windArrowWidth
                          horizontalAlignment: Text.AlignHCenter
                          textFormat: Text.PlainText
                          text: hourRow.modelData.wind.arrow
                          color: root.fg
                          font.family: root.fontFamily
                          font.pixelSize: Style.font.body
                        }
                      }
                    }
                  }
                }
              }
            }
          }

          // ---- Daily overview with temperature range bars on a shared scale.
          Column {
            visible: root.view.ready && root.view.longRange.length > 0
            width: parent.width
            spacing: Style.space(2)

            PanelSeparator { width: parent.width }

            // Room between the separator and the first day.
            Item { width: 1; height: Style.space(6) }

            Repeater {
              model: ScriptModel { values: root.view.ready ? root.view.longRange : []; objectProp: "key" }

              Row {
                id: dayRow
                required property var modelData
                x: Style.space(8)
                width: weatherColumn.width - Style.space(16)
                height: Style.space(20)
                spacing: Style.space(8)

                readonly property var rangeScale: root.view.longRangeScale
                readonly property real span: Math.max(1, rangeScale.max - rangeScale.min)

                Text {
                  width: Style.space(40)
                  anchors.verticalCenter: parent.verticalCenter
                  textFormat: Text.PlainText
                  text: dayRow.modelData.day
                  color: root.dim
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.body
                }
                Text {
                  width: root.colIcon
                  anchors.verticalCenter: parent.verticalCenter
                  horizontalAlignment: Text.AlignHCenter
                  textFormat: Text.PlainText
                  text: dayRow.modelData.icon
                  color: root.fg
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.title
                }
                Text {
                  width: Style.space(34)
                  anchors.verticalCenter: parent.verticalCenter
                  horizontalAlignment: Text.AlignRight
                  textFormat: Text.PlainText
                  text: dayRow.modelData.min + "°"
                  color: root.dim
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.body
                }
                Item {
                  id: rangeTrack
                  width: dayRow.width - Style.space(40) - root.colIcon - Style.space(34) - rangeMax.width - Style.space(70) - dayRow.spacing * 5
                  height: Style.space(6)
                  anchors.verticalCenter: parent.verticalCenter

                  Rectangle {
                    anchors.fill: parent
                    radius: height / 2
                    color: root.fg
                    opacity: 0.08
                  }
                  Rectangle {
                    readonly property real rawX: (dayRow.modelData.min - dayRow.rangeScale.min) / dayRow.span * rangeTrack.width
                    width: Math.min(rangeTrack.width, Math.max(height, (dayRow.modelData.max - dayRow.modelData.min) / dayRow.span * rangeTrack.width))
                    x: Math.max(0, Math.min(rangeTrack.width - width, rawX))
                    height: parent.height
                    radius: height / 2
                    color: root.fg
                    opacity: 0.6
                  }
                }
                // Right-aligned so the degree signs line up, as wide as the
                // longest max value (at most four characters, "-10°"). A
                // longer value spills left into the gap before the track,
                // about one character wide.
                Text {
                  id: rangeMax
                  width: Math.ceil(digitMetrics.advanceWidth * Math.min(4, dayRow.rangeScale.maxChars))
                  anchors.verticalCenter: parent.verticalCenter
                  horizontalAlignment: Text.AlignRight
                  textFormat: Text.PlainText
                  text: dayRow.modelData.max + "°"
                  color: root.fg
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.body
                }
                Text {
                  width: Style.space(70)
                  anchors.verticalCenter: parent.verticalCenter
                  horizontalAlignment: Text.AlignRight
                  textFormat: Text.PlainText
                  text: dayRow.modelData.precip
                  color: root.fg
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.bodySmall
                }
              }
            }
          }

          // ---- Footer: sun, moon, and a warning when the forecast is stale.
          Column {
            visible: root.view.ready
            width: parent.width
            spacing: Style.space(6)

            PanelSeparator { width: parent.width }

            Item {
              width: parent.width
              height: sunRow.implicitHeight

              Text {
                id: sunRow
                anchors.left: parent.left
                anchors.leftMargin: Style.space(8)
                visible: !!root.view.sun
                textFormat: Text.PlainText
                text: root.view.sun ? " " + root.view.sun.rise + "    " + root.view.sun.set : ""
                color: root.fg
                font.family: root.fontFamily
                font.pixelSize: Style.font.bodySmall
              }

              Text {
                anchors.right: parent.right
                anchors.rightMargin: Style.space(8)
                visible: !!root.view.moon
                textFormat: Text.PlainText
                text: root.view.moon
                  ? root.view.moon.icon + " " + root.view.moon.illumination + "% " + root.view.moon.trend
                  : ""
                color: root.fg
                font.family: root.fontFamily
                font.pixelSize: Style.font.bodySmall
              }
            }

            Item {
              width: parent.width
              height: staleText.implicitHeight
              visible: root.stale

              // Only when the forecast is well past its expiry (offline, or
              // MET down): how old it is. Its parts refresh on their own
              // schedules, so one "updated" time would mislead otherwise.
              Text {
                id: staleText
                anchors.right: parent.right
                anchors.rightMargin: Style.space(8)
                textFormat: Text.PlainText
                text: root.t.stale + (root.view.updatedAt !== "" ? " " + root.t.forecastFrom + " " + root.view.updatedAt : "")
                color: root.fg
                font.family: root.fontFamily
                font.pixelSize: Style.font.caption
              }
            }
          }
        }
      }

      // ---- Radar side panel: yr.no's radar on our own map of the Nordics,
      //      only created while shown.
      Column {
        id: radarPane
        visible: root.radarOpen
        anchors.left: weatherScroll.right
        anchors.leftMargin: root.radarGap
        anchors.top: parent.top
        width: Math.max(0, parent.width - weatherScroll.width - root.radarGap)
        spacing: Style.space(8)

        readonly property real mapScale: Math.min(root.radarFitScale, width / root.radarMapWidth)

        Item {
          id: radarBox
          readonly property real radius: Style.cornerRadius
          readonly property real innerCorner: Math.max(0, radius - 1)
          width: Math.round(root.radarMapWidth * radarPane.mapScale) + 2
          height: Math.round(root.radarMapHeight * radarPane.mapScale) + 2
          clip: true

          // Base map and radar frames, each recoloured by a shader.
          Loader {
            id: yrMapLoader
            anchors.fill: parent
            anchors.margins: 1
            active: root.yrRadarActive
            sourceComponent: yrMapComponent
          }

          // Rounded map corners: Qt Quick clips to a bounding box, not a
          // radius, so mask the four corners in the popup background when
          // Hyprland rounding is non-zero, then draw the rounded border over.
          Repeater {
            model: radarBox.innerCorner > 0 ? [
              { right: false, bottom: false },
              { right: true, bottom: false },
              { right: false, bottom: true },
              { right: true, bottom: true }
            ] : []
            Shape {
              id: mapCornerShape
              required property var modelData
              x: modelData.right ? radarBox.width - 1 - radarBox.innerCorner : 1
              y: modelData.bottom ? radarBox.height - 1 - radarBox.innerCorner : 1
              width: radarBox.innerCorner
              height: radarBox.innerCorner
              preferredRendererType: Shape.CurveRenderer
              transform: Scale {
                origin.x: radarBox.innerCorner / 2
                origin.y: radarBox.innerCorner / 2
                xScale: mapCornerShape.modelData.right ? -1 : 1
                yScale: mapCornerShape.modelData.bottom ? -1 : 1
              }
              ShapePath {
                fillColor: root.mapLand
                strokeColor: "transparent"
                startX: 0; startY: 0
                PathLine { x: radarBox.innerCorner; y: 0 }
                PathArc {
                  x: 0; y: radarBox.innerCorner
                  radiusX: radarBox.innerCorner; radiusY: radarBox.innerCorner
                  direction: PathArc.Counterclockwise
                }
                PathLine { x: 0; y: 0 }
              }
            }
          }

          Rectangle {
            anchors.fill: parent
            radius: radarBox.radius
            color: "transparent"
            border.width: 1
            border.color: Qt.rgba(root.fg.r, root.fg.g, root.fg.b, 0.2)
          }

          // The map needs a place to centre on.
          Text {
            anchors.centerIn: parent
            visible: !root.hasLocation
            textFormat: Text.PlainText
            text: root.t.noLocation
            color: root.dim
            font.family: root.fontFamily
            font.pixelSize: Style.font.bodySmall
            font.italic: true
          }
        }

        // Under the ruler's stamped ticks: how far they are from now. On the
        // right, a status: paused, or a late radar. The exact time of any
        // frame shows while hovering the ruler.
        Item {
          id: stampRow
          width: radarBox.width
          height: radarStatus.implicitHeight
          visible: root.yrRadarActive

          readonly property int count: root.rulerTicks.length
          // The map inside radarBox's 1 px border, as the ruler measures it.
          readonly property real step: count > 1 ? (width - 2 - 2 * root.rulerPad) / (count - 1) : 0

          Repeater {
            model: ScriptModel {
              values: root.rulerTicks.filter(function(t) { return t.stamp !== "" })
              objectProp: "key"
            }

            Text {
              required property var modelData
              x: Math.round(1 + root.rulerPad + modelData.index * stampRow.step - width / 2)
              // Clear of the status text when it shows.
              visible: statusRow.width === 0 || x + width < statusRow.x - Style.space(8)
              textFormat: Text.PlainText
              text: modelData.stamp
              color: modelData.level === 1 ? root.dim : root.faint
              font.family: root.fontFamily
              font.pixelSize: Style.font.caption
            }
          }

          Row {
            id: statusRow
            anchors.right: parent.right
            anchors.rightMargin: Style.space(4)
            spacing: Style.space(6)

            // Frames missing from yr.no's loop (an outage): a warning, with
            // the explanation on hover, so the jumps in time aren't taken
            // for a bug.
            Text {
              id: gapWarning
              readonly property string note: root.yrRadarActive ? Model.radarGapNote(root.yrDisplay.frames, root.lang) : ""
              visible: note !== ""
              textFormat: Text.PlainText
              text: "\uf071"  // nf-fa-warning
              color: gapHover.hovered ? root.fg : root.dim
              font.family: root.fontFamily
              font.pixelSize: Style.font.caption
              HoverHandler { id: gapHover }
              // Right-aligned to the icon: it sits at the panel's right edge,
              // so a centred tooltip would stick out of the panel.
              PanelToolTip {
                x: gapWarning.width - width
                visible: gapHover.hovered
                delay: 0
                text: gapWarning.note
                fontFamily: root.fontFamily
              }
            }
            Text {
              id: radarStatus
              textFormat: Text.PlainText
              // Paused, or else when yr.no's radar runs late ("Radar från
              // 13:15"). Loading shows on the map.
              text: root.yrPlaying && root.yrPaused ? "\uf04c"  // nf-fa-pause
                : Model.radarDelayNote(root.service ? root.service.yrNowMs : 0, root.service ? root.service.yrClockMs : 0, root.lang)
              // The pause sign in the brightest text colour, so it's noticed.
              color: root.yrPlaying && root.yrPaused ? root.fg : root.faint
              font.family: root.fontFamily
              font.pixelSize: Style.font.caption
            }
          }
        }
      }

      // The one place for credits: the forecast (MET Norway), the base map
      // and the radar. Bottom right, level with the footer's sun and moon.
      Text {
        id: credits
        visible: root.radarOpen
        // Right-aligned with the map (which can be narrower than its pane).
        x: radarPane.x + radarBox.width - width - Style.space(4)
        anchors.bottom: parent.bottom
        anchors.bottomMargin: Math.round((sunRow.implicitHeight - implicitHeight) / 2)
        textFormat: Text.PlainText
        text: root.view.attribution + Model.MAP_ATTRIBUTION
        color: root.faint
        font.family: root.fontFamily
        font.pixelSize: Style.font.caption
      }

      Component {
        id: yrMapComponent

        Item {
          id: yrMap
          clip: true

          Rectangle {
            anchors.fill: parent
            color: root.mapLand
          }

          // Base map: mask tiles shipped in map/tiles, coloured by the theme.
          Item {
            id: baseMap
            anchors.fill: parent
            // The window's device pixels per logical pixel (monitor scale).
            readonly property real dpr: Window.window ? Window.window.devicePixelRatio : 1
            layer.enabled: true
            layer.effect: ShaderEffect {
              property color landColor: root.mapLand
              property color waterColor: root.mapWater
              property color roadColor: root.mapRoad
              property color borderColor: root.mapBorder
              fragmentShader: Qt.resolvedUrl("shaders/mapdata.frag.qsb")
            }

            Repeater {
              model: ScriptModel { values: root.yrBaseTiles; objectProp: "key" }

              Image {
                required property var modelData
                x: modelData.left
                y: modelData.top
                width: modelData.size
                height: modelData.size
                asynchronous: true
                // Decoded at the drawn size in device pixels, at most the
                // file's: sharp on scaled monitors, and tiles shown smaller
                // (zoom 5.5, overview) stay sharp without mipmaps.
                readonly property int decodePx: Model.mapTileDecodePx(modelData, baseMap.dpr)
                sourceSize.width: decodePx
                sourceSize.height: decodePx
                source: Qt.resolvedUrl(Model.mapTilePath(modelData))
              }
            }
          }

          // The radar shader samples the frame images directly (no offscreen
          // pass). The old loop stays on screen while a replacement decodes.
          RadarImages {
            id: radarImages
            loop: root.yrImageLoop
            playhead: root.yrPlayhead
            directory: root.tilesDir
            token: root.yrPresentationToken
            onPrepared: function(token, ready) {
              if (root.service) root.service.radarImagesPrepared(token, ready)
            }
            onFailed: function(files, key) { if (root.service) root.service.radarImagesFailed(files, key) }
          }
          // Stands in for a missing image (e.g. right after a zoom): a
          // ShaderEffect warns about any texture property that is null.
          Image {
            id: noRadarImage
            visible: false
          }
          ShaderEffect {
            anchors.fill: parent
            visible: radarImages.current !== null
            property var source: radarImages.current || noRadarImage
            property var coverageMap: radarImages.coverage || noRadarImage
            property real strength: root.radarStrength
            property real dimStrength: root.radarDimStrength
            property real lineStrength: root.radarLineStrength
            property real lineSpacing: root.radarLineSpacing
            property real lineWidth: root.radarLineWidth
            property color lineColor: root.radarLineColor
            property real darkMap: root.mapDarkness
            fragmentShader: Qt.resolvedUrl("shaders/radar.frag.qsb")
          }

          // Lightning (yr.no): strikes from the shown moment's own 5 minutes
          // get a bolt that flares as it appears, those from the 5 minutes
          // before a dimmer one (Model.lightningBolts). Under them, each
          // strike leaves a small dot that fades over
          // Model.LIGHTNING_TRAIL_MS. Dots and dim bolts are drawn once per
          // frame; only the few new bolts are redrawn while they flare.
          Item {
            id: lightning
            anchors.fill: parent
            readonly property var points: root.yrRadarActive && root.mapViewState && root.service
              ? Model.lightningPoints(root.service.lightningStrikes, root.mapViewState, width, height, 30) : []
            readonly property double frameMs: root.yrCurrentFrame ? root.yrCurrentFrame.timeMs : 0
            // The time strikes are shown for; null on forecast frames.
            readonly property var moment: root.service && frameMs && points.length
              ? Model.lightningMoment(frameMs, root.service.yrNowMs, root.service.lightningDataMs) : null
            readonly property var bolts: moment !== null ? Model.lightningBolts(points, moment) : ({ fresh: [], after: [] })
            readonly property color glow: "#ffdf8f"
            readonly property color core: "#fffdf7"
            readonly property color edge: "#0b0d14"
            // 0 → 1 while new bolts flare; 1 at rest.
            property real flash: 1
            property bool flashesPainted: false
            property bool trailPainted: false
            onBoltsChanged: {
              var hasFresh = bolts.fresh.length > 0
              // LIGHTNING_TRAIL_MS === 2 * LIGHTNING_FRAME_MS and lightningBolts()
              // always picks the first in-window strike, so both lists are empty
              // iff nothing lies in the trail window.
              var hasTrail = hasFresh || bolts.after.length > 0
              if (hasFresh) flashAnim.restart()
              else { flashAnim.stop(); flash = 1 }
              if (hasTrail || trailPainted) {
                trailPainted = hasTrail
                trail.requestPaint()
              }
              if (hasFresh || flashesPainted) {
                flashesPainted = hasFresh
                flashes.requestPaint()
              }
            }
            onFlashChanged: if (bolts.fresh.length > 0) flashes.requestPaint()
            NumberAnimation { id: flashAnim; target: lightning; property: "flash"; from: 0; to: 1; duration: Style.duration(220) }

            function traceLine(ctx, p, pts) {
              ctx.moveTo(p.x + pts[0][0], p.y + pts[0][1])
              for (let i = 1; i < pts.length; i++) ctx.lineTo(p.x + pts[i][0], p.y + pts[i][1])
            }
            function strokeBolt(ctx, p, color, width, alpha) {
              ctx.globalAlpha = alpha
              ctx.strokeStyle = String(color)
              ctx.lineWidth = width
              ctx.beginPath()
              traceLine(ctx, p, p.shape.main)
              for (let b = 0; b < p.shape.branches.length; b++) traceLine(ctx, p, p.shape.branches[b])
              ctx.stroke()
            }
            // A dark edge first, so the bolt stands out on blue rain.
            function drawBolt(ctx, p, alpha, flare) {
              strokeBolt(ctx, p, edge, 4, alpha * 0.55)
              strokeBolt(ctx, p, glow, 2.6 + 3 * flare, alpha * (0.45 + 0.4 * flare))
              strokeBolt(ctx, p, core, 1.2, alpha)
            }

            Canvas {
              id: trail
              anchors.fill: parent
              onPaint: {
                var ctx = getContext("2d")
                ctx.reset()
                var moment = lightning.moment
                if (moment === null) return
                ctx.lineJoin = "round"
                ctx.lineCap = "round"
                ctx.fillStyle = String(lightning.glow)
                var points = lightning.points
                for (let i = 0; i < points.length; i++) {
                  const age = moment - points[i].ms
                  if (age < 0 || age >= Model.LIGHTNING_TRAIL_MS) continue
                  ctx.globalAlpha = 0.6 * (1 - age / Model.LIGHTNING_TRAIL_MS)
                  ctx.beginPath()
                  ctx.arc(points[i].x, points[i].y, 1.6, 0, 2 * Math.PI)
                  ctx.fill()
                }
                var after = lightning.bolts.after
                for (let j = 0; j < after.length; j++) lightning.drawBolt(ctx, after[j], 0.35, 0)
                ctx.globalAlpha = 1
              }
            }
            Canvas {
              id: flashes
              anchors.fill: parent
              onPaint: {
                var ctx = getContext("2d")
                ctx.reset()
                var fresh = lightning.bolts.fresh
                if (!fresh.length) return
                ctx.lineJoin = "round"
                ctx.lineCap = "round"
                for (let i = 0; i < fresh.length; i++) lightning.drawBolt(ctx, fresh[i], 1, 1 - lightning.flash)
                ctx.globalAlpha = 1
              }
            }
          }

          // Nearby cities and towns (map/places.json), picked per zoom level.
          Repeater {
            model: ScriptModel { values: root.mapLabels; objectProp: "key" }

            Item {
              id: placeLabel
              required property var modelData
              x: modelData.x
              y: modelData.y

              Rectangle {
                x: -width / 2
                y: -height / 2
                width: placeLabel.modelData.capital ? 5 : 4
                height: width
                radius: width / 2
                color: root.dim
              }
              Text {
                x: 6
                y: -height / 2
                textFormat: Text.PlainText
                text: placeLabel.modelData.text
                color: root.dim
                style: Text.Outline
                styleColor: root.mapLand
                font.family: root.fontFamily
                font.pixelSize: Style.font.bodySmall
                font.bold: placeLabel.modelData.capital
              }
            }
          }

          // The chosen place: centred when possible, but views stay inside
          // the radar coverage, so near its edge the marker moves off-centre.
          Item {
            id: placeMarker
            readonly property real mx: root.mapViewState ? root.mapViewState.markerX : -100
            readonly property real my: root.mapViewState ? root.mapViewState.markerY : -100
            visible: mx >= 0 && mx <= yrMap.width && my >= 0 && my <= yrMap.height
            x: Math.round(mx)
            y: Math.round(my)

            // The header's pin, its tip on the place, with the name's
            // capitals centred on the pin's full height.
            TextMetrics {
              id: pinInk
              font.family: root.fontFamily
              font.pixelSize: Style.font.subtitle
              text: "\uf041"  // nf-fa-map_marker
            }
            TextMetrics {
              id: capInk
              font.family: root.fontFamily
              font.pixelSize: Style.font.body
              text: "H"
            }
            Text {
              x: -Math.round(pinInk.tightBoundingRect.x + pinInk.tightBoundingRect.width / 2)
              y: -Math.round(baselineOffset + pinInk.tightBoundingRect.y + pinInk.tightBoundingRect.height)
              text: pinInk.text
              color: Commons.Color.accent
              style: Text.Outline
              styleColor: root.mapLand
              font: pinInk.font
            }
            Text {
              x: Math.round(pinInk.tightBoundingRect.width / 2) + Style.space(4)
              y: -Math.round(pinInk.tightBoundingRect.height / 2 + baselineOffset + capInk.tightBoundingRect.y / 2)
              textFormat: Text.PlainText
              text: root.location.name
              color: root.fg
              style: Text.Outline
              styleColor: root.mapLand
              font: capInk.font
            }
          }

          // While no rain is drawn yet (a first visit to a zoom level
          // fetches several hundred tiles, then decodes them), or can't be
          // for want of a connection: a message, once the wait has lasted
          // 800 ms, so opens that draw sooner show nothing, and then for at
          // least 300 ms. In the middle, like the map's other messages, or
          // just below the chosen place when it is there; on a plate, as a
          // town's name may lie under it.
          Item {
            id: radarWait
            readonly property bool waiting: radarImages.current === null
            property bool shown: false
            onWaitingChanged: if (!waiting && !minShown.running) shown = false
            Timer {
              interval: 800
              running: radarWait.waiting && !radarWait.shown
              onTriggered: {
                radarWait.shown = true
                minShown.restart()
              }
            }
            Timer {
              id: minShown
              interval: 300
              onTriggered: if (!radarWait.waiting) radarWait.shown = false
            }

            readonly property real centreY: Math.round((yrMap.height - height) / 2)
            // The pin and name as drawn, in the map's coordinates.
            readonly property rect markerBox: Qt.rect(placeMarker.x + placeMarker.childrenRect.x,
              placeMarker.y + placeMarker.childrenRect.y, placeMarker.childrenRect.width, placeMarker.childrenRect.height)
            readonly property bool overMarker: placeMarker.visible
              && x < markerBox.x + markerBox.width && markerBox.x < x + width
              && centreY < markerBox.y + markerBox.height && markerBox.y < centreY + height
            width: waitText.implicitWidth + 2 * Style.space(6)
            height: waitText.implicitHeight + 2 * Style.space(2)
            x: Math.round((yrMap.width - width) / 2)
            y: overMarker ? Math.round(markerBox.y + markerBox.height) + Style.space(4) : centreY
            opacity: shown ? 1 : 0
            visible: opacity > 0
            Behavior on opacity { NumberAnimation { duration: Style.duration(150); easing.type: Easing.OutQuad } }

            Rectangle {
              anchors.fill: parent
              radius: Style.cornerRadius
              color: Qt.rgba(root.mapLand.r, root.mapLand.g, root.mapLand.b, 0.85)
            }
            Text {
              id: waitText
              anchors.centerIn: parent
              textFormat: Text.PlainText
              text: root.offline ? root.t.radarOffline
                : root.yrRadarUnavailable ? root.t.nowcastUnavailable
                : root.t.radarLoading
              color: root.dim
              font.family: root.fontFamily
              font.pixelSize: Style.font.bodySmall
              font.italic: true
            }
          }

          // Accumulate wheel deltas so touchpad / high-res scrolling steps
          // once per 120 units.
          property int wheelAccum: 0
          Timer {
            id: wheelReset
            interval: 250
            onTriggered: yrMap.wheelAccum = 0
          }
          function handleMapWheel(wheel) {
            var dy = wheel.angleDelta.y
            if (dy === 0) return
            if ((wheelAccum > 0 && dy < 0) || (wheelAccum < 0 && dy > 0)) wheelAccum = 0
            wheelAccum += dy
            wheelReset.restart()
            var steps = Math.trunc(wheelAccum / 120)
            if (steps !== 0) {
              wheelAccum -= steps * 120
              root.zoomMap(steps > 0 ? 1 : -1)
            }
          }

          MouseArea {
            anchors.fill: parent
            cursorShape: Qt.PointingHandCursor
            onClicked: root.togglePause()
            onWheel: function(wheel) { yrMap.handleMapWheel(wheel) }
          }

          // Time ruler: one tick per frame, tallest at "now" and shorter
          // further out, with the frame on screen lit (and the ones played
          // before it brighter), so where the loop is in time stays in the
          // corner of the eye while watching the rain. Press or drag to
          // scrub; that pauses, and a click on the map resumes.
          Item {
            id: ruler
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.bottom: parent.bottom
            // Hit and hover area; the ticks sit at its bottom.
            height: Style.space(36)
            visible: count > 1

            readonly property var ticks: root.rulerTicks
            readonly property int count: ticks.length
            readonly property int pad: root.rulerPad
            readonly property real step: count > 1 ? (width - 2 * pad) / (count - 1) : 0
            readonly property int current: Math.min(root.yrFrame, count - 1)
            readonly property int tickMin: Style.space(2)
            readonly property int tickMax: Style.space(20)
            readonly property bool active: rulerArea.containsMouse || rulerArea.pressed
            readonly property int hoverIndex: rulerArea.pressed ? current : indexAt(rulerArea.mouseX)
            // Hovering or scrubbing makes the ruler taller.
            property real grow: active ? 1.5 : 1
            Behavior on grow { NumberAnimation { duration: Style.duration(120); easing.type: Easing.OutCubic } }

            function indexAt(x) {
              return step > 0 ? Math.max(0, Math.min(count - 1, Math.round((x - pad) / step))) : 0
            }

            // A light wash so the ticks read over rain and roads alike.
            Rectangle {
              anchors.left: parent.left
              anchors.right: parent.right
              anchors.bottom: parent.bottom
              height: Math.round(Style.space(22) * ruler.grow)
              gradient: Gradient {
                GradientStop { position: 0; color: Qt.rgba(root.mapLand.r, root.mapLand.g, root.mapLand.b, 0) }
                GradientStop { position: 1; color: Qt.rgba(root.mapLand.r, root.mapLand.g, root.mapLand.b, 0.75) }
              }
            }

            Repeater {
              model: ScriptModel { values: ruler.ticks; objectProp: "key" }

              Rectangle {
                required property var modelData
                required property int index
                readonly property bool isCurrent: index === ruler.current
                readonly property real base: ruler.tickMin + (ruler.tickMax - ruler.tickMin) * modelData.level
                x: Math.round(ruler.pad + index * ruler.step - width / 2)
                anchors.bottom: parent.bottom
                anchors.bottomMargin: Style.space(6)
                width: isCurrent ? 3 : 2
                // The lit tick: at least 18 px, and always a head taller than
                // the tick it stands on.
                height: Math.round((isCurrent ? Math.max(Style.space(18), base + Style.space(6)) : base) * ruler.grow)
                radius: 1
                color: isCurrent && modelData.forecast ? Commons.Color.accent : root.fg
                // Not downloaded yet: barely there. Now and the stamped hours
                // a bit stronger.
                opacity: isCurrent ? 1
                  : modelData.level === 1 ? 0.8
                  : index >= root.yrPlayLimit ? 0.12
                  : (index < ruler.current ? 0.55 : 0.3) + (modelData.stamp !== "" ? 0.15 : 0)
              }
            }

            // The time under the pointer while hovering or scrubbing.
            Text {
              readonly property var frame: root.yrDisplay.frames[ruler.hoverIndex] || null
              visible: ruler.active && frame !== null
              x: Math.max(Style.space(4), Math.min(parent.width - width - Style.space(4),
                Math.round(ruler.pad + ruler.hoverIndex * ruler.step - width / 2)))
              y: parent.height - Style.space(6) - Math.round(ruler.tickMax * 1.5) - Style.space(8) - height
              textFormat: Text.PlainText
              text: Model.mapFrameLabel(frame, root.lang)
              color: frame && frame.forecast ? Commons.Color.accent : root.fg
              style: Text.Outline
              styleColor: root.mapLand
              font.family: root.fontFamily
              font.pixelSize: Style.font.bodySmall
            }

            MouseArea {
              id: rulerArea
              anchors.fill: parent
              hoverEnabled: true
              preventStealing: true
              cursorShape: Qt.PointingHandCursor
              onPressed: function(mouse) { root.seekFrame(ruler.indexAt(mouse.x)) }
              onPositionChanged: function(mouse) { if (pressed) root.seekFrame(ruler.indexAt(mouse.x)) }
              // Zooming with the wheel works over the ruler too.
              onWheel: function(wheel) { yrMap.handleMapWheel(wheel) }
            }
          }

          // Zoom buttons: + and − on one rounded plate so they read over rain
          // and roads; a sign dims when that way can't zoom further.
          Rectangle {
            id: zoomControl
            anchors.right: parent.right
            anchors.top: parent.top
            anchors.margins: Style.space(8)
            readonly property int segmentSize: Style.space(24)
            readonly property int fillInset: Style.space(2)
            readonly property real dpr: Window.window ? Window.window.devicePixelRatio : 1
            readonly property real strokeWidth: Math.max(1, Math.round(Style.spaceReal(1.5) * dpr)) / dpr
            readonly property real armLength: Math.max(2, Math.round(Style.spaceReal(3) * dpr)) / dpr
            readonly property real glyphSize: strokeWidth + 2 * armLength
            width: segmentSize
            height: segmentSize * 2 + 1
            radius: Math.min(width / 2, Math.max(Style.space(6), Style.cornerRadius))
            color: Qt.rgba(root.mapLand.r, root.mapLand.g, root.mapLand.b, 0.85)

            Column {
              anchors.fill: parent
              spacing: 1

              Repeater {
                model: [{ delta: 1 }, { delta: -1 }]

                Item {
                  id: zoomButton
                  required property var modelData
                  readonly property bool enabledStep: modelData.delta > 0
                    ? root.mapStep < Model.MAP_ZOOM_STEPS.length - 1
                    : root.mapStep > 0
                  width: zoomControl.segmentSize
                  height: zoomControl.segmentSize

                  Rectangle {
                    anchors.fill: parent
                    anchors.margins: zoomControl.fillInset
                    radius: Math.max(2, zoomControl.radius - zoomControl.fillInset)
                    color: zoomArea.pressed && zoomArea.containsMouse && zoomButton.enabledStep
                      ? Style.pressedFillFor(root.fg, Commons.Color.accent)
                      : zoomArea.containsMouse && zoomButton.enabledStep
                        ? Style.hoverFillFor(root.fg, Commons.Color.accent)
                        : "transparent"
                  }

                  // Split the vertical arm around the horizontal bar so the
                  // crossing never double-blends when dimmed.
                  Item {
                    x: Math.round((parent.width - width) * zoomControl.dpr / 2) / zoomControl.dpr
                    y: Math.round((parent.height - height) * zoomControl.dpr / 2) / zoomControl.dpr
                    width: zoomControl.glyphSize
                    height: zoomControl.glyphSize
                    opacity: !zoomButton.enabledStep ? 0.22 : zoomArea.containsMouse ? 0.9 : 0.62

                    Rectangle {
                      x: 0
                      y: zoomControl.armLength
                      width: zoomControl.glyphSize
                      height: zoomControl.strokeWidth
                      color: root.fg
                    }
                    Rectangle {
                      visible: zoomButton.modelData.delta > 0
                      x: zoomControl.armLength
                      y: 0
                      width: zoomControl.strokeWidth
                      height: zoomControl.armLength
                      color: root.fg
                    }
                    Rectangle {
                      visible: zoomButton.modelData.delta > 0
                      x: zoomControl.armLength
                      y: zoomControl.armLength + zoomControl.strokeWidth
                      width: zoomControl.strokeWidth
                      height: zoomControl.armLength
                      color: root.fg
                    }
                  }

                  MouseArea {
                    id: zoomArea
                    anchors.fill: parent
                    hoverEnabled: true
                    cursorShape: zoomButton.enabledStep ? Qt.PointingHandCursor : Qt.ArrowCursor
                    onClicked: if (zoomButton.enabledStep) root.zoomMap(zoomButton.modelData.delta)
                  }
                }
              }
            }

            Rectangle {
              anchors.horizontalCenter: parent.horizontalCenter
              y: zoomControl.segmentSize
              width: parent.width - Style.space(12)
              height: 1
              color: Qt.rgba(root.fg.r, root.fg.g, root.fg.b, 0.13)
            }
          }
        }
      }

      // While searching, a right click outside the field and its dropdown
      // cancels, like Escape. It only watches: whatever was clicked still
      // gets the click, and a drag isn't a click.
      Item {
        anchors.fill: parent
        PointHandler {
          enabled: root.editingLocation && root.hasLocation
          acceptedButtons: Qt.RightButton
          property point pressedAt
          onActiveChanged: {
            if (active) {
              pressedAt = point.scenePosition
              return
            }
            var at = point.scenePosition
            if (Math.abs(at.x - pressedAt.x) > Style.space(8) || Math.abs(at.y - pressedAt.y) > Style.space(8)) return
            var inside = function(item) { return item.visible && item.contains(item.mapFromItem(null, at)) }
            if (!inside(locationLoader) && !inside(searchDropdown)) root.cancelEditingLocation()
          }
        }
      }
    }
  }
}
