import QtQuick
import Quickshell
import Quickshell.Io
import "." as Weather

// The display language through Omarchy's I18n, which reads and watches the
// language file (OMARCHY_LANGUAGE_FILE here): Swedish from the file, then
// English when it is switched, then the locale (Finnish) once it is gone.
Scope {
  id: test
  property int stage: 0
  property double started: Date.now()

  Weather.Service {
    id: service
    location: ({ name: "Test", latitude: 58, longitude: 12 })
    function maybeFetch(force) {}
    function setLocationIfChanged(next) {}
    function detectLocation() {}
  }
  Process {
    id: shell
    command: ["bash", "-c", "printf en > \"$OMARCHY_LANGUAGE_FILE\""]
  }

  Timer {
    interval: 50
    running: true
    repeat: true
    onTriggered: {
      try {
        if (Date.now() - test.started > 8000) throw new Error("timed out at stage " + test.stage + ", lang " + service.lang)
        if (test.stage === 0 && service.lang === "sv") {
          test.stage = 1
          shell.running = true
        } else if (test.stage === 1 && service.lang === "en") {
          test.stage = 2
          shell.command = ["bash", "-c", "rm -f \"$OMARCHY_LANGUAGE_FILE\""]
          shell.running = true
        } else if (test.stage === 2 && service.lang === "fi") {
          console.log("LANGUAGE_PASS")
          Qt.exit(0)
        }
      } catch (error) {
        console.error("LANGUAGE_FAIL: " + error)
        Qt.exit(1)
      }
    }
  }
}
