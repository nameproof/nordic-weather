import QtQuick
import QtTest
import "Model.js" as Model

// Qt's JSON.parse crashes the engine on an array of about 575 000
// elements; Model.parseJson refuses such text first. These run in Qt's own
// engine, where a crash fails the run.
TestCase {
  name: "Json"

  function list(n) {
    var parts = []
    for (var i = 0; i < n; i++) parts.push("1")
    return "[" + parts.join(",") + "]"
  }

  function test_longArrayRefused() {
    compare(Model.parseJson(list(600000)), null)
    compare(Model.parseJson('{"a":' + list(Model.MAX_JSON_ARRAY + 1) + "}"), null)
    compare(Model.parseJson(list(Model.MAX_JSON_ARRAY)).length, Model.MAX_JSON_ARRAY)
  }

  // The warning store at two providers' full budgets, in rings of the
  // largest size, reads back.
  function test_fullWarningStoreReadsBack() {
    var ring = []
    var n = Model.MAX_RING_VERTICES
    for (var i = 0; i < n; i++) ring.push(12 + i / n, 57 + i / n)
    var polygons = []
    for (var k = 0; k < Model.MAX_WARNING_VERTICES / n; k++) polygons.push([ring])
    var warning = { id: "smhi:1:2", level: 2, title: { sv: "Vind" }, advice: {}, startMs: null,
                    endMs: Date.now() + 3600000, areas: [{ name: {}, polygons: polygons }] }
    var text = Model.warningStoreText({
      smhi: { key: "s", etag: "", lastModified: "", warnings: [warning] },
      fmi: { key: "f", etag: "", lastModified: "", ids: [], warnings: [Object.assign({}, warning, { id: "fmi:x" })] }
    })
    compare(Object.keys(Model.parseWarningStore(text)).sort().join(","), "fmi,smhi")
  }

  // The check is one pass over the text: a response at curl's cap stays quick.
  function test_checkIsQuick() {
    var parts = []
    for (var i = 0; i < 200000; i++) parts.push('{"t":"2026-12-04T12:00:00Z","v":[1.5,2.5,3.5]}')
    var text = "[" + parts.join(",") + "]"
    verify(text.length > 8 * 1024 * 1024)
    var t0 = Date.now()
    verify(Model.jsonArraysWithin(text, Model.MAX_JSON_ARRAY))
    var ms = Date.now() - t0
    console.log("checked " + text.length + " chars in " + ms + " ms")
    verify(ms < 2000, ms + " ms")
  }
}
