const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const os = require("node:os")
const { spawnSync, execFileSync } = require("node:child_process")

test("Qt: radar image readiness, loop replacement and coverage", {
  skip: !fs.existsSync("/usr/lib/qt6/bin/qmltestrunner") || !fs.existsSync("/usr/bin/magick")
    ? "Qt Quick Test and ImageMagick required" : false
}, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nordic-radar-qml-"))
  try {
    const input = path.join(dir, "tests", "qml")
    const frames = path.join(input, "frames")
    fs.mkdirSync(frames, { recursive: true })
    for (const file of ["RadarImages.qml", "Model.js"])
      fs.copyFileSync(path.join(__dirname, "..", file), path.join(dir, file))
    for (let i = 0; i < 5; i++) {
      execFileSync("magick", ["-size", "16x16", `xc:rgba(${i * 40},100,200,0.8)`, path.join(frames, `f_rain_${i}_test.png`)])
      execFileSync("magick", ["-size", "16x16", `xc:gray(${i * 40})`, "-type", "Grayscale", path.join(frames, `f_mask_${i}_test.png`)])
    }
    // A rain frame without its mask, and a frame file that isn't an image.
    execFileSync("magick", ["-size", "16x16", "xc:rgba(0,85,255,0.8)", path.join(frames, "f_rain_7_test.png")])
    fs.writeFileSync(path.join(frames, "f_rain_95_test.png"), "not a png")
    fs.copyFileSync(path.join(__dirname, "qml", "tst_Radar.qml"), path.join(input, "tst_Radar.qml"))
    const runtime = path.join(dir, "runtime")
    fs.mkdirSync(runtime, { mode: 0o700 })
    const result = spawnSync("/usr/lib/qt6/bin/qmltestrunner", ["-input", input], {
      encoding: "utf8", timeout: 30000,
      env: { ...process.env, QT_QPA_PLATFORM: "offscreen", QT_QUICK_BACKEND: "software",
        XDG_RUNTIME_DIR: runtime, XDG_CACHE_HOME: path.join(dir, "cache"), QML_DISABLE_DISK_CACHE: "1" }
    })
    assert.equal(result.status, 0, (result.error || "") + result.stdout + result.stderr)
    assert.doesNotMatch(result.stdout + result.stderr, /ReferenceError|TypeError|Binding loop/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("Qt: every base map tile loads", {
  skip: !fs.existsSync("/usr/lib/qt6/bin/qmltestrunner") ? "Qt Quick Test required" : false
}, () => {
  const M = require("./load-model.js")
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nordic-tiles-qml-"))
  try {
    const tiles = path.join(__dirname, "..", "map", "tiles")
    const list = fs.readdirSync(tiles, { recursive: true })
      .filter((f) => f.endsWith(".webp"))
      .map((f) => [path.join(tiles, f), M.MAP_TILE_FILE_PX[Number(f.split(path.sep)[0])]])
    // 5/15/6 is open sea (west of Norway): its masks are water only.
    const sea = path.join(tiles, "5", "15", "6.webp")
    fs.writeFileSync(path.join(dir, "tiles.js"), ".pragma library\nvar list = " + JSON.stringify(list) +
      "\nvar sea = " + JSON.stringify(sea) + "\n")
    fs.copyFileSync(path.join(__dirname, "qml", "tst_BaseTiles.qml"), path.join(dir, "tst_BaseTiles.qml"))
    const runtime = path.join(dir, "runtime")
    fs.mkdirSync(runtime, { mode: 0o700 })
    const result = spawnSync("/usr/lib/qt6/bin/qmltestrunner", ["-input", dir], {
      encoding: "utf8", timeout: 60000,
      env: { ...process.env, QT_QPA_PLATFORM: "offscreen", QT_QUICK_BACKEND: "software",
        XDG_RUNTIME_DIR: runtime, XDG_CACHE_HOME: path.join(dir, "cache"), QML_DISABLE_DISK_CACHE: "1" }
    })
    assert.equal(result.status, 0, (result.error || "") + result.stdout + result.stderr)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("Qt: JSON too long for Qt's parser is refused, a full warning store reads back", {
  skip: !fs.existsSync("/usr/lib/qt6/bin/qmltestrunner") ? "Qt Quick Test required" : false
}, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nordic-json-qml-"))
  try {
    fs.copyFileSync(path.join(__dirname, "..", "Model.js"), path.join(dir, "Model.js"))
    fs.copyFileSync(path.join(__dirname, "qml", "tst_Json.qml"), path.join(dir, "tst_Json.qml"))
    const runtime = path.join(dir, "runtime")
    fs.mkdirSync(runtime, { mode: 0o700 })
    const result = spawnSync("/usr/lib/qt6/bin/qmltestrunner", ["-input", dir], {
      encoding: "utf8", timeout: 60000,
      env: { ...process.env, QT_QPA_PLATFORM: "offscreen", XDG_RUNTIME_DIR: runtime, QML_DISABLE_DISK_CACHE: "1" }
    })
    assert.equal(result.status, 0, (result.error || "") + result.stdout + result.stderr)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
