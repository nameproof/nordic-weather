pragma ComponentBehavior: Bound
import QtQuick
import "Model.js" as Model

// Texture providers only: the panel's radar shader draws these Images.
// Three rotating slots decode rain frames ahead of playback; a fourth
// image holds the loop's no-coverage mask. A replacement loop gets its own
// short-lived staging set; the old set stays on screen until the new one's
// images are decoded. A loop that only grew (more of the same frames
// assembled, `base` unchanged) keeps its images.
Item {
  id: root
  visible: false

  property var loop: null
  property var playhead: ({ frame: 0, tick: 0 })
  property string directory: ""
  property string token: ""
  property var front: null
  property var staging: null
  readonly property string snapshotKey: keyOf(loop)

  // Which frames a loop is: a loop that only grew keeps its base.
  function keyOf(l) { return l ? (l.base || l.key) : "" }

  readonly property bool ready: front !== null && front.snapshotKey === snapshotKey && front.imagesReady
    && front.playhead.frame === playhead.frame && front.playhead.tick === playhead.tick
  readonly property var current: front ? front.current : null
  readonly property var upcoming: front ? front.upcoming : null
  // The no-coverage mask for the whole loop, made from its latest
  // observation (Model.radarCoverageIndex).
  readonly property var coverage: front ? front.coverage : null

  signal prepared(string token, bool ready)
  // Frames' image files couldn't be loaded (cleaned from the cache, or
  // not decodable): their names in directory and the loop key they belong to.
  signal failed(var files, string key)

  function report() { prepared(token, ready) }
  onTokenChanged: Qt.callLater(report)
  onReadyChanged: Qt.callLater(report)
  // keyOf(loop), not snapshotKey: that binding may not have caught up yet.
  onLoopChanged: {
    var key = keyOf(loop)
    if (front && front.snapshotKey === key) front.loop = loop
    if (staging && staging.snapshotKey === key) staging.loop = loop
    Qt.callLater(synchronize)
  }
  // A step reaches the drawing at once, in the same update as the ruler and
  // the time label.
  onPlayheadChanged: {
    if (front && front.snapshotKey === snapshotKey) front.playhead = playhead
    if (staging && staging.snapshotKey === snapshotKey) staging.playhead = playhead
    // Only a loop still being staged needs the full pass.
    if (!front || front.snapshotKey !== snapshotKey) Qt.callLater(synchronize)
  }

  function synchronize() {
    if (!loop || !loop.frames.length) {
      if (staging) staging.destroy()
      if (front) front.destroy()
      staging = null
      front = null
      return
    }
    if (front && front.snapshotKey === snapshotKey) {
      if (staging) { staging.destroy(); staging = null }
      front.loop = loop
      front.playhead = playhead
    } else {
      if (staging && staging.snapshotKey !== snapshotKey) { staging.destroy(); staging = null }
      if (!staging) staging = layerComponent.createObject(root, { loop: loop, snapshotKey: snapshotKey, playhead: playhead })
      else staging.playhead = playhead
      promote()
    }
    Qt.callLater(report)
  }

  function promote() {
    if (!staging || staging.snapshotKey !== snapshotKey || !staging.imagesReady) return
    var old = front
    front = staging
    staging = null
    if (old) old.destroy()
    Qt.callLater(report)
  }

  Component {
    id: layerComponent
    Item {
      id: imageSet
      required property var loop
      required property string snapshotKey
      required property var playhead
      readonly property var slots: Model.radarImageSlots(loop.frames, playhead.frame, playhead.tick, loop.ready)
      readonly property var images: [image0, image1, image2]
      readonly property var current: images[slots.current]
      readonly property var upcoming: images[slots.upcoming]
      readonly property alias coverage: coverageImage
      readonly property bool imagesReady: current.status === Image.Ready && upcoming.status === Image.Ready
        && coverageImage.decoded
      onImagesReadyChanged: Qt.callLater(root.promote)
      // Reported once the set's images have all settled, so the one report
      // names every image that failed.
      readonly property bool imagesSettled: images.every(function(i) { return i.status !== Image.Loading })
        && coverageImage.status !== Image.Loading
      readonly property bool imagesFailed: imagesSettled && (current.status === Image.Error
        || upcoming.status === Image.Error || coverageImage.status === Image.Error)
      onImagesFailedChanged: if (imagesFailed) root.failed(failedFiles(), imageSet.snapshotKey)

      function failedFiles() {
        var out = []
        for (let i = 0; i < images.length; i++) {
          const frame = slots.frames[images[i].slot]
          const file = frame ? Model.radarFrameFile(frame, loop.viewKey) : ""
          if (images[i].status === Image.Error && file !== "" && out.indexOf(file) < 0) out.push(file)
        }
        if (coverageImage.status === Image.Error && coverageFrame) out.push(Model.radarMaskFile(coverageFrame, loop.viewKey))
        return out
      }
      function urlFor(frame) {
        return frame ? Model.fileUrl(root.directory + "/" + Model.radarFrameFile(frame, loop.viewKey)) : ""
      }

      // Frames are drawn 1:1, sampled at pixel centres.
      component FrameImage: Image {
        required property int slot
        visible: false
        smooth: false
        cache: false
        asynchronous: true
        retainWhileLoading: true
        source: imageSet.urlFor(imageSet.slots.frames[slot])
      }
      FrameImage { id: image0; slot: 0 }
      FrameImage { id: image1; slot: 1 }
      FrameImage { id: image2; slot: 2 }
      // A loop still being assembled moves its coverage frame along as it
      // grows; the mask before stays drawn until the next one is decoded.
      readonly property var coverageFrame: loop.frames[Model.radarCoverageIndex(loop)] || null
      FrameImage {
        id: coverageImage
        slot: -1
        // A mask is on hand: decoded, or the one before still drawn while
        // the next loads.
        property bool decoded: false
        onStatusChanged: decoded = status === Image.Ready || (decoded && status === Image.Loading)
        source: imageSet.coverageFrame
          ? Model.fileUrl(root.directory + "/" + Model.radarMaskFile(imageSet.coverageFrame, imageSet.loop.viewKey)) : ""
      }
    }
  }
}
