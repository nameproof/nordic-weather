import QtQuick
import Quickshell
import Quickshell.Io
import "." as Weather

// Saves asked for in quick succession: each file has one save under way at
// a time and ends with the newest text (Service.qml, SavedFile).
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
    blockAllReads: true
    printErrors: false
  }
  FileView {
    id: favoritesOnDisk
    path: service.favoritesPath
    blockAllReads: true
    printErrors: false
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
