import QtQuick
import Quickshell
import Quickshell.Io
import "." as Weather

// The display language through Omarchy's I18n, which reads and watches the
// language file (OMARCHY_LANGUAGE_FILE here), under a Swedish locale: the
// locale while there is no file, then each language the file names, the
// locale again for a code the plugin has no strings for and once the file is
// gone, and the file's language when it comes back.
Scope {
  id: test
  property int stage: 0
  property double started: Date.now()

  // Each step: a shell command on the language file, then the language
  // the service must reach.
  readonly property var steps: [
    { run: "", lang: "sv" },
    { run: "printf en > \"$OMARCHY_LANGUAGE_FILE\"", lang: "en" },
    { run: "printf xx > \"$OMARCHY_LANGUAGE_FILE\"", lang: "sv" },
    { run: "printf fi > \"$OMARCHY_LANGUAGE_FILE\"", lang: "fi" },
    { run: "rm \"$OMARCHY_LANGUAGE_FILE\"", lang: "sv" },
    { run: "printf fi > \"$OMARCHY_LANGUAGE_FILE\"", lang: "fi" }
  ]

  Weather.Service {
    id: service
    location: ({ name: "Test", latitude: 58, longitude: 12 })
    function maybeFetch(force) {}
    function setLocationIfChanged(next) {}
    function detectLocation() {}
  }
  Process {
    id: shell
  }

  Timer {
    interval: 50
    running: true
    repeat: true
    onTriggered: {
      try {
        if (Date.now() - test.started > 10000) throw new Error("timed out at step " + test.stage + ", lang " + service.lang)
        if (shell.running || service.lang !== test.steps[test.stage].lang) return
        test.stage++
        if (test.stage === test.steps.length) {
          console.log("LANGUAGE_PASS")
          Qt.exit(0)
          return
        }
        shell.command = ["bash", "-c", test.steps[test.stage].run]
        shell.running = true
      } catch (error) {
        console.error("LANGUAGE_FAIL: " + error)
        Qt.exit(1)
      }
    }
  }
}
