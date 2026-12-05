import QtQuick
import Quickshell
import Quickshell.Io
import "." as Weather

// The location setting through the real service and weather.json, with
// omarchy-weather-location doing the writes and a stand-in curl answering
// geo.omarchy.org (service.test.js sets up HOME, PATH and GEO_LOG). Each
// stand-in answer is a new place ("Stubby1", "Stubby2", …) after 0.4 s.
Scope {
  id: test
  readonly property string mode: Quickshell.env("LOCATION_TEST_MODE")
  readonly property string file: Quickshell.env("HOME") + "/.local/state/omarchy/settings/weather.json"
  property int stage: 0
  property double started: Date.now()
  property double since: Date.now()
  property bool busy: false
  property int statsBefore: 0

  Weather.Service {
    id: service
    function maybeFetch(force) {}
    onLocationSettingChanged: test.settings.push(locationSetting)
    onLocationSaved: test.saved++
  }
  property int saved: 0
  property var settings: []
  FileView {
    id: geoLog
    path: Quickshell.env("GEO_LOG")
    blockAllReads: true
    printErrors: false
  }
  Process {
    id: shell
    onExited: test.busy = false
  }

  FileView {
    id: statLog
    path: Quickshell.env("STAT_LOG")
    preload: false
    blockAllReads: true
    printErrors: false
  }
  // stat calls that found nothing (the reader asks it only then).
  function missingStats() {
    statLog.reload()
    return statLog.text().split("\n").filter(function(line) { return line !== "" && line !== "0" }).length
  }

  function lookups() {
    geoLog.reload()
    return geoLog.text().split("\n").filter(function(line) { return line.indexOf("geo.omarchy.org") >= 0 }).length
  }
  // Runs a shell script with the settings file as $1.
  function sh(script) {
    busy = true
    shell.command = ["bash", "-c", script, "bash", file]
    shell.running = true
  }
  function next() { stage++; since = Date.now() }
  function waited(ms) { return Date.now() - since >= ms }
  function check(ok, description) {
    if (!ok) throw new Error(description)
  }
  function shown() { return service.location.name }
  // Answers the shown place's forecast request (failed, as offline).
  function answerForecast() { service.handleResponse("forecast", service.requestUrls().forecast, "HTTP/2 503\r\n\r\n") }

  function cold() {
    // weather.json cut off from the start: nothing is known, so nothing is
    // looked up, even when asked to, and no place is shown.
    if (!waited(2800)) return false
    check(service.locationSetting === "unknown", "invalid file is unknown")
    check(shown() === "", "no place without a valid setting")
    service.detectLocation()
    check(lookups() === 0, "no lookup while unknown")
    return true
  }

  function noFolder() {
    // No settings folder at start: the setting is automatic; the folder the
    // service then makes is watched, so a place set long after is seen.
    switch (stage) {
    case 0:
      if (service.locationSetting !== "auto" || shown() !== "Stubby1" || !waited(2500)) return false
      next()
      sh('omarchy-weather-location --set Later 59,11')
      return false
    case 1:
      return service.locationSetting === "fixed" && shown() === "Later"
    }
    return false
  }

  function step() {
    switch (stage) {
    case 0:  // A fixed place: no lookup.
      if (service.locationSetting !== "fixed" || shown() !== "Fixed") return false
      check(lookups() === 0, "fixed place looks nothing up")
      if (service.offline) {
        console.log("LOCATION_SERVICE_OFFLINE")
        Qt.exit(0)
        return false
      }
      next()
      sh('printf "" > "$1"')
      return false
    case 1:  // Emptied (as mid-write): unknown, the place kept, lookups refused.
      if (service.locationSetting !== "unknown") return false
      check(shown() === "Fixed", "unknown keeps the place shown")
      service.detectLocation()
      next()
      return false
    case 2:
      if (!waited(600)) return false
      check(lookups() === 0, "no lookup while unknown")
      check(shown() === "Fixed", "place kept while unknown")
      next()
      sh('omarchy-weather-location --set Fixed2 59,11')
      return false
    case 3:  // Rewritten by the CLI (emptied, then written): read in full.
      if (service.locationSetting !== "fixed" || shown() !== "Fixed2") return false
      check(lookups() === 0, "a new fixed place looks nothing up")
      next()
      sh('chmod 000 "$1"')
      return false
    case 4:  // Unreadable: unknown, the place kept, lookups refused.
      if (service.locationSetting !== "unknown") return false
      check(shown() === "Fixed2", "an unreadable file keeps the place shown")
      service.detectLocation()
      check(lookups() === 0, "no lookup while unreadable")
      next()
      sh('chmod 644 "$1"')
      return false
    case 5:  // Readable again: fixed, read without a change to its content.
      if (service.locationSetting !== "fixed" || shown() !== "Fixed2") return false
      check(lookups() === 0, "no lookup for a fixed place")
      next()
      // The folder can't be searched: Quickshell sees no file, stat knows why.
      sh('chmod 000 "$(dirname "$1")"')
      return false
    case 6:
      if (!waited(1500)) return false
      check(service.locationSetting === "unknown", "a hidden file is unknown, not missing")
      check(shown() === "Fixed2", "a hidden file keeps the place shown")
      check(lookups() === 0, "no lookup for a hidden file")
      next()
      sh('chmod 755 "$(dirname "$1")"')
      return false
    case 7:
      if (service.locationSetting !== "fixed" || shown() !== "Fixed2") return false
      next()
      // Cleared, then set again while stat (0.6 s late here) still answers
      // for the cleared file: that answer is out of date.
      sh('omarchy-weather-location --clear; sleep 0.15; omarchy-weather-location --set Fixed3 61,16')
      return false
    case 8:
      if (service.locationSetting !== "fixed" || shown() !== "Fixed3") return false
      next()
      return false
    case 9:
      if (!waited(1000)) return false
      check(service.locationSetting === "fixed" && shown() === "Fixed3", "a late missing answer does not undo a newer place")
      check(lookups() === 0, "no lookup from a late missing answer")
      next()
      sh('omarchy-weather-location --clear')
      return false
    case 10:  // Cleared: automatic, looked up afresh.
      if (service.locationSetting !== "auto" || shown() !== "Stubby1") return false
      check(lookups() === 1, "one lookup on becoming automatic")
      next()
      // A lookup under way when the file turns invalid must not land.
      service.detectLocation()
      sh('printf "{" > "$1"')
      return false
    case 11:
      if (service.locationSetting !== "unknown" || lookups() !== 2) return false
      service.detectLocation()
      next()
      return false
    case 12:
      if (!waited(900)) return false
      check(shown() === "Stubby1", "a lookup finishing while unknown does not land")
      check(lookups() === 2, "no lookup while unknown")
      next()
      sh('printf "{}" > "$1"')
      return false
    case 13:  // Valid and naming no place: automatic again, looked up afresh.
      if (service.locationSetting !== "auto" || lookups() !== 3) return false
      // A place picked while that lookup runs wins over it.
      service.pickSuggestion({ name: "Picked", latitude: 60, longitude: 15 })
      check(service.locationSetting === "fixed", "a pick is fixed at once")
      service.search("")
      check(service.savingLocation, "a search while a pick is saved leaves it saving")
      // A read from before the pick, answering while the pick is saved.
      service.readLocationSetting({ name: "", latitude: null, longitude: null })
      check(service.locationSetting === "fixed", "a stale read does not undo a pick")
      next()
      return false
    case 14:
      if (!waited(900)) return false
      check(shown() === "Picked", "a lookup finishing after a pick does not land")
      check(service.locationSetting === "fixed" && service.configuredLocation.name === "Picked", "the pick is read back")
      check(lookups() === 3, "no lookup for a picked place")
      check(service.savingLocation && test.saved === 0, "a saved pick waits for its forecast")
      answerForecast()
      check(!service.savingLocation && test.saved === 1, "a pick finishes once its forecast is answered")
      next()
      // A dangling link is missing (to Quickshell and stat alike): automatic.
      sh('rm -f "$1"; ln -s "$1.gone" "$1"')
      return false
    case 15:
      if (service.locationSetting !== "auto" || shown() !== "Stubby4") return false
      check(lookups() === 4, "one lookup for a dangling link")
      next()
      // Replaced whole (renamed into place, never empty): the setting is
      // unknown from the change until the new place is read.
      test.settings = []
      sh('printf \'{"name":"Atomic","latitude":61,"longitude":17}\' > "$1.new" && mv -f "$1.new" "$1"')
      return false
    case 16:
      if (service.locationSetting !== "fixed" || shown() !== "Atomic") return false
      check(test.settings.indexOf("unknown") >= 0 && test.settings.indexOf("auto") < 0, "unknown between auto and fixed: " + test.settings)
      check(lookups() === 4, "no lookup while the change is read")
      next()
      sh('omarchy-weather-location --clear')
      return false
    case 17:
      if (service.locationSetting !== "auto" || shown() !== "Stubby5") return false
      next()
      // A read that has found the file missing (its stat answers 0.6 s
      // late), then a pick saved before it answers: the answer is out of date.
      test.statsBefore = missingStats()
      service.readLocation()
      return false
    case 18:
      if (missingStats() === test.statsBefore) return false
      service.pickSuggestion({ name: "Late", latitude: 62, longitude: 15 })
      // Its forecast already cached: done once saved.
      service.cache = Object.assign({}, service.cache, { forecast: { key: service.requestUrls().forecast,
        body: '{"properties":{"timeseries":[]}}', lastModified: "", expiresMs: 0, fetchedMs: 0 } })
      next()
      return false
    case 19:
      if (!waited(1500)) return false
      check(service.locationSetting === "fixed" && shown() === "Late", "a read from before a pick does not undo it")
      check(lookups() === 5, "no lookup from a read before a pick")
      check(test.saved === 2, "a pick with its forecast cached finishes once saved")
      next()
      // Past its cap, though its first bytes would read as a place (a valid
      // object, then spaces): unknown, the place kept.
      sh('{ printf \'{"name":"Big","latitude":63,"longitude":15}\'; head -c 20000 /dev/zero | tr "\\0" " "; } > "$1"')
      return false
    case 20:
      if (service.locationSetting !== "unknown") return false
      next()
      return false
    case 21:
      if (!waited(1500)) return false
      check(service.locationSetting === "unknown" && shown() === "Late", "a file past its cap keeps the place shown")
      check(lookups() === 5, "no lookup for a file past its cap")
      check(test.saved === 2, "each saved pick finishes: " + test.saved)
      next()
      sh('omarchy-weather-location --clear')
      return false
    case 22:
      if (service.locationSetting !== "auto" || shown() !== "Stubby6") return false
      next()
      // The settings folder can't be written: the pick's save fails.
      sh('chmod 555 "$(dirname "$1")"')
      return false
    case 23:
      service.pickSuggestion({ name: "Unsaved", latitude: 64, longitude: 16 })
      next()
      return false
    case 24:
      if (!waited(1500)) return false
      check(service.locationSaveFailed && !service.savingLocation, "the picker is told the place wasn't saved")
      check(service.locationSetting === "auto" && shown() === "Stubby6", "a failed save goes back to the setting before it")
      check(lookups() === 6, "no lookup after a failed save")
      check(test.saved === 2, "a failed save does not finish the pick")
      next()
      sh('chmod 755 "$(dirname "$1")"')
      return false
    case 25:
      // Two picks in a row, the second refused by the CLI (latitude 999):
      // back to the first, which was saved, not to the place before both.
      service.pickSuggestion({ name: "Queued", latitude: 65, longitude: 17 })
      service.pickSuggestion({ name: "Refused", latitude: 999, longitude: 17 })
      next()
      return false
    case 26:
      if (!service.locationSaveFailed) return false
      check(shown() === "Queued" && service.locationSetting === "fixed", "a failed save after a saved one goes back to the saved one")
      return true
    }
    return false
  }

  Timer {
    interval: 50
    running: true
    repeat: true
    onTriggered: {
      if (test.busy) return
      try {
        if (Date.now() - test.started > 40000) throw new Error("timed out")
        if (test.mode === "cold" ? test.cold() : test.mode === "nofolder" ? test.noFolder() : test.step()) {
          console.log("LOCATION_SERVICE_PASS")
          Qt.exit(0)
        }
      } catch (error) {
        console.error("LOCATION_SERVICE_FAIL: stage " + test.stage + ": " + error + " (setting " + service.locationSetting
                      + ", shown " + JSON.stringify(service.location) + ", lookups " + test.lookups() + ")")
        Qt.exit(1)
      }
    }
  }
}
