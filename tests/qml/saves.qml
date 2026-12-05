import QtQuick
import Quickshell
import Quickshell.Io
import "." as Weather

// Saves asked for in quick succession: each file has one save under way at
// a time and ends with the newest text (Service.qml, BoundedFile). A
// favourites file changed elsewhere is read and still saved over; one too
// large, like the too-large cache the test starts with, is not taken in.
Scope {
  id: test
  property int stage: 0
  property double started: Date.now()
  property double since: Date.now()

  Weather.Service {
    id: service
    location: ({ name: "Test", latitude: 58, longitude: 12 })
    function maybeFetch(force) {}
    function setLocationIfChanged(next) {}
    function detectLocation() {}
  }
  FileView {
    id: cacheOnDisk
    path: service.cacheDir + "/cache.json"
    preload: false
    blockAllReads: true
    printErrors: false
  }
  FileView {
    id: favoritesOnDisk
    path: service.favoritesPath
    preload: false
    blockAllReads: true
    printErrors: false
  }

  Process {
    id: shell
    onExited: test.busy = false
  }
  property bool busy: false
  function sh(script) {
    busy = true
    shell.command = ["bash", "-c", script, "bash", service.favoritesPath]
    shell.running = true
  }

  function place(i) { return { name: "P" + i, description: "", latitude: 58 + i / 100, longitude: 12 } }

  Timer {
    interval: 50
    running: true
    repeat: true
    onTriggered: {
      try {
        if (Date.now() - test.started > 8000) throw new Error("timed out at stage " + test.stage)
        if (test.stage === 0) {
          if (!service.cacheReady || !service.cacheLoaded) return
          if (service.cache.prefs) throw new Error("a cache file past its cap was taken in")
          for (var i = 0; i < 20; i++) {
            service.cache = Object.assign({}, service.cache, { prefs: { mapStep: i % 3, n: i } })
            service.writeCache()
            service.setFavorites([test.place(i)])
          }
          test.stage = 1
          test.since = Date.now()
        } else if (test.stage === 1 && Date.now() - test.since > 1500) {
          cacheOnDisk.reload()
          favoritesOnDisk.reload()
          var cache = JSON.parse(cacheOnDisk.text())
          var favorites = JSON.parse(favoritesOnDisk.text())
          if (cache.prefs.n !== 19) throw new Error("cache ends with save " + cache.prefs.n + ", not the newest")
          if (favorites.length !== 1 || favorites[0].name !== "P19") throw new Error("favourites end with " + JSON.stringify(favorites))
          // Saving the text the file already holds (FileView skips it
          // without a signal) must not hold up the next save.
          service.setFavorites([test.place(19)])
          service.setFavorites([test.place(20)])
          test.stage = 2
          test.since = Date.now()
        } else if (test.stage === 2 && Date.now() - test.since > 800) {
          favoritesOnDisk.reload()
          var after = JSON.parse(favoritesOnDisk.text())
          if (after[0].name !== "P20") throw new Error("a save after an unchanged one never landed: " + JSON.stringify(after))
          // Changed elsewhere: read in.
          test.sh('printf \'[{"name":"Elsewhere","latitude":61,"longitude":12}]\' > "$1"')
          test.stage = 3
          test.since = Date.now()
        } else if (test.stage === 3 && !test.busy) {
          if (service.favorites.length !== 1 || service.favorites[0].name !== "Elsewhere") return
          // Saving the list last saved here writes it over the other one.
          service.setFavorites([test.place(20)])
          test.stage = 4
          test.since = Date.now()
        } else if (test.stage === 4 && Date.now() - test.since > 800) {
          favoritesOnDisk.reload()
          var saved = JSON.parse(favoritesOnDisk.text())
          if (saved[0].name !== "P20") throw new Error("a save of the list saved before was skipped: " + JSON.stringify(saved))
          // Past its cap: not taken in, the list kept.
          test.sh('{ printf \'[{"name":"Big","latitude":62,"longitude":12,"pad":"\'; head -c 70000 /dev/zero | tr "\\0" x; printf \'"}]\'; } > "$1"')
          test.stage = 5
          test.since = Date.now()
        } else if (test.stage === 5 && !test.busy && Date.now() - test.since > 800) {
          if (service.favorites.length !== 1 || service.favorites[0].name !== "P20")
            throw new Error("a favourites file past its cap changed the list: " + JSON.stringify(service.favorites))
          // A change elsewhere read while a save of ours is under way (saves
          // take 0.3 s here) does not replace the list being saved.
          service.setFavorites([test.place(21)])
          test.sh('printf \'[{"name":"Meanwhile","latitude":63,"longitude":12}]\' > "$1"')
          test.stage = 6
          test.since = Date.now()
        } else if (test.stage === 6) {
          if (service.favorites[0].name !== "P21") throw new Error("a read during a save replaced the list: " + JSON.stringify(service.favorites))
          if (Date.now() - test.since < 1500) return
          favoritesOnDisk.reload()
          if (JSON.parse(favoritesOnDisk.text())[0].name !== "P21") throw new Error("the save under way did not land")
          console.log("SAVES_PASS")
          Qt.exit(0)
        }
      } catch (error) {
        console.error("SAVES_FAIL: " + error)
        Qt.exit(1)
      }
    }
  }
}
