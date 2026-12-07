import QtQuick
import Quickshell
import Quickshell.Io
import "." as Weather
import "Model.js" as Model

// Real-scheduler integration test: does NOT override maybeDownloadYrTiles or
// maybeComposeYrFrames. Uses a fake curl on PATH to serve valid PNG tiles and
// index JSONs so the production streaming downloader, composer, cancellation,
// disk-only backoff scan, background pipelining and prepareRadar() all run.
Scope {
  id: test
  property int stage: 0
  property double started: Date.now()
  property double since: Date.now()
  property double base: Number(Quickshell.env("RADAR_TEST_BASE"))
  property bool sawFirstCap3: false
  property bool sawZoomCap3: false
  property int diskScanStarts: 0
  property bool trackingDiskScans: false
  property bool sawPartialDuringRefresh: false
  property bool sawBackgroundCompose: false
  property string refreshKey: ""
  property string shownBeforeRefresh: ""

  Weather.Service {
    id: service
    location: ({ name: "Test", latitude: 57.93, longitude: 12.53 })
    function setLocationIfChanged(next) {}
    function detectLocation() {}
    // Keep only radar index/tile fetches active; skip MET forecast/warnings.
    function maybeFetchWarnings(force) {}
  }

  Weather.RadarImages {
    id: images
    loop: service.yrImageLoop
    playhead: service.yrShownValid ? service.yrPlayhead : ({ frame: 0, tick: 0 })
    directory: service.tilesDir
    token: service.yrPresentationToken
    onPrepared: function(token, ready) { service.radarImagesPrepared(token, ready) }
    onFailed: function(files, key) { service.radarImagesFailed(files, key) }
  }

  Connections {
    target: service.radarDownloadProc
    function onRunningChanged() {
      if (test.trackingDiskScans && service.radarDownloadProc.running) test.diskScanStarts++
    }
  }

  function check(ok, msg) { if (!ok) throw new Error(msg) }
  function next() { stage++; since = Date.now() }
  function viewer(open) { service.updateViewer("stream", { open: open, radarOpen: open, width: 256, height: 192 }) }
  function setObsIndex(offsets) {
    var now = Date.now()
    service.cache = Object.assign({}, service.cache, {
      yrObs: {
        key: Model.YR_RADAR_OBS_INDEX,
        body: JSON.stringify({ times: offsets.map(function(t) {
          return { time: new Date(test.base + t).toISOString(), tiles: { png: "https://tiles.yr.no/test/" + t + "/{z}/{x}/{y}.png" } }
        }) }),
        lastModified: "",
        expiresMs: now + 600000,
        fetchedMs: now
      },
      yrNow: {
        key: Model.YR_RADAR_NOWCAST_INDEX,
        body: JSON.stringify({ times: [] }),
        lastModified: "",
        expiresMs: now + 600000,
        fetchedMs: now
      }
    })
  }

  function step() {
    if (Date.now() - started > 20000) throw new Error("timeout at stage " + stage)

    if (stage === 0 && service.cacheLoaded && service.cacheReady && service.warnStoreLoaded) {
      // 1. Hover prepareRadar() fetches due yrObs/yrNow while radar is closed.
      service.prepareRadar()
      next()
    } else if (stage === 1 && service.cache.yrObs && service.cache.yrObs.body) {
      check(!service.yrRadarActive, "prepareRadar fetched index without opening radar")
      // 2. Open radar with 5 observations; production streaming downloader fetches tiles
      //    and first compose caps to 3 frames before completing all 5.
      service.cache = Object.assign({}, service.cache, { prefs: { mapStep: 1 } })
      setObsIndex([0, 300000, 600000, 900000, 1200000])
      viewer(true)
      next()
    } else if (stage === 2) {
      if (service.yrShownValid && service.yrPlayLimit === 3 && service.yrShown.partial && images.coverage) {
        sawFirstCap3 = true
        check(String(images.coverage.source).indexOf("f_mask_" + (test.base + 600000) + "_") >= 0,
              "first 3-frame partial loop must load frame 2 mask, got " + images.coverage.source)
      }
      if (service.yrShownValid && !service.yrShown.partial && service.yrPlayLimit === 5 && service.yrImagesReady) {
        check(sawFirstCap3, "first publish must cap at 3 frames before completing 5")
        check(service.yrRetryCount === 0, "clean streaming load leaves retry count at 0")
        // 3. Background refresh while complete loop plays: frame at offset 1500000
        //    is delayed by fake curl so frames 0..3 compose in the background
        //    while the previous complete loop stays on screen.
        shownBeforeRefresh = service.yrShown.base
        setObsIndex([300000, 600000, 900000, 1200000, 1500000])
        refreshKey = service.yrRadarKey
        next()
      }
    } else if (stage === 3) {
      if (service.yrShownValid && service.yrShown.partial) sawPartialDuringRefresh = true
      if (service.yrComposedKey === refreshKey && service.yrComposedCount >= 3 && service.yrComposedCount < 5
          && service.yrShownValid && service.yrShown.base === shownBeforeRefresh) {
        sawBackgroundCompose = true
      }
      if (service.yrShownValid && service.yrShown.base === refreshKey && !service.yrShown.partial && service.yrImagesReady) {
        check(!sawPartialDuringRefresh, "background refresh must never publish a partial loop over a complete one")
        check(sawBackgroundCompose, "background refresh must compose partial prefix before final tile arrives")
        // 4. Zoom step 1 -> step 2 (all z6 tiles already on disk!): first compose
        //    still caps to 3 frames before finishing all 5, with 0 retries.
        service.setMapStep(2)
        next()
      }
    } else if (stage === 4) {
      if (service.yrShownValid && service.yrShown.base === service.yrRadarKey && service.yrPlayLimit === 3 && service.yrShown.partial) {
        sawZoomCap3 = true
      }
      if (service.yrShownValid && service.yrShown.base === service.yrRadarKey && !service.yrShown.partial && service.yrPlayLimit === 5 && service.yrImagesReady) {
        check(sawZoomCap3, "first visit to zoom 2 with all tiles cached must compose first 3 frames first")
        check(service.yrRetryCount === 0, "zoom switch leaves retry count at 0")
        // 5. Backoff (429) with partial cache on step 0 (z5, only 2 frames on disk):
        //    must run EXACTLY ONE disk-only scan and never tight-loop.
        service.backoffUntil = Object.assign({}, service.backoffUntil, { yr: Date.now() + 600000 })
        trackingDiskScans = true
        diskScanStarts = 0
        service.setMapStep(0)
        next()
      }
    } else if (stage === 5 && Date.now() - since > 600) {
      check(diskScanStarts === 1, "disk-only scan under backoff must run exactly once, got " + diskScanStarts)
      check(service.yrDiskScannedKey === service.yrRadarKey, "yrDiskScannedKey records terminal disk-only scan")
      check(service.yrShownValid && service.yrPlayLimit === 2, "cached 2-frame prefix composes and plays under 429 backoff")
      // 6. Backoff clears / reconnects: network download resumes and completes all 5 frames.
      trackingDiskScans = false
      service.backoffUntil = Object.assign({}, service.backoffUntil, { yr: 0 })
      service.yrDiskScannedKey = ""
      service.maybeDownloadYrTiles()
      next()
    } else if (stage === 6 && service.yrShownValid && !service.yrShown.partial && service.yrPlayLimit === 5 && service.yrImagesReady) {
      // 7. Exhausted repairs (yrRadarFailed) must prevent the production maybeDownloadYrTiles from restarting.
      service.yrRadarDoneKey = ""
      service.yrDiskScannedKey = ""
      service.yrRadarFailed = true
      var genBefore = service.yrDownloadGen
      service.maybeDownloadYrTiles()
      check(service.yrDownloadGen === genBefore && !service.radarDownloadProc.running,
            "production maybeDownloadYrTiles must not restart when yrRadarFailed is true")
      service.yrRadarFailed = false
      viewer(false)
      console.log("RADAR_STREAM_PASS")
      Qt.quit()
    }
  }

  Timer {
    interval: 10
    running: true
    repeat: true
    onTriggered: {
      try { test.step() } catch (e) {
        console.error("RADAR_STREAM_FAIL " + e)
        Qt.quit()
      }
    }
  }
}
