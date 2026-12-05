pragma Singleton
import QtQuick
import Quickshell
import Quickshell.Io

// Omarchy's I18n before 4.6, as far as the plugin reads it: the language
// file as a FileView, its text through text().
QtObject {
  property FileView languageFile: FileView {
    path: Quickshell.env("OMARCHY_LANGUAGE_FILE")
    watchChanges: true
    printErrors: false
    blockLoading: true
    onFileChanged: reload()
  }
}
