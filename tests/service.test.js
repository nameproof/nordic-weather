const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const os = require("node:os")
const { spawnSync, execFileSync } = require("node:child_process")
const M = require("./load-model")

test("Quickshell: service publishes, pauses, replaces loops, loads progressively and bounds retries", {
  skip: !fs.existsSync("/usr/bin/qs") || !fs.existsSync("/usr/share/omarchy/shell/Commons")
    || !fs.existsSync("/usr/bin/magick") ? "Quickshell, Omarchy and ImageMagick required" : false
}, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nordic-radar-service-"))
  try {
    for (const file of ["Service.qml", "RadarImages.qml", "Model.js"])
      fs.copyFileSync(path.join(__dirname, "..", file), path.join(dir, file))
    fs.copyFileSync(path.join(__dirname, "qml", "service.qml"), path.join(dir, "shell.qml"))
    fs.symlinkSync("/usr/share/omarchy/shell/Commons", path.join(dir, "Commons"))
    const cache = path.join(dir, "cache")
    const tiles = path.join(cache, M.PLUGIN_ID, "tiles")
    fs.mkdirSync(tiles, { recursive: true })
    const view = M.mapView(1, 57.93, 12.53, 256, 192)
    const key = M.mapViewKey(view, 256, 192)
    for (let k = 0; k < 4; k++) {
      const pixels = Buffer.alloc(256 * 192 * 3)
      for (let y = 0; y < 192; y++) for (let x = 0; x < 256; x++) {
        const u = x - 4 * k
        if ((u - 128) ** 2 + (y - 96) ** 2 <= 80 ** 2)
          pixels[(y * 256 + x) * 3 + 2] = Math.round(120 + 90 * Math.sin(u / 9.2) * Math.cos(y / 12.4))
      }
      execFileSync("magick", ["-size", "256x192", "-depth", "8", "rgb:-",
        path.join(tiles, M.radarFrameFile({ timeMs: k * 300000 }, key))], { input: pixels })
      execFileSync("magick", ["-size", "256x192", "xc:black", "-type", "Grayscale",
        path.join(tiles, M.radarMaskFile({ timeMs: k * 300000 }, key))])
    }
    const tile = path.join(dir, "tile.png")
    execFileSync("magick", ["-size", "256x256", "xc:blue", tile])
    // Index times in the harness are offsets from a recent base (older
    // radar isn't shown); the harness reads it from RADAR_TEST_BASE.
    const base = Math.floor(Date.now() / 300000) * 300000 - 1800000
    for (const timeMs of [1200000, 1500000])
      for (const t of M.viewTiles(M.radarView(view), 256, 192))
        fs.copyFileSync(tile, path.join(tiles, M.radarTileFile(t, { timeMs: base + timeMs })))
    const runtime = path.join(dir, "runtime")
    fs.mkdirSync(runtime, { mode: 0o700 })
    const result = spawnSync("qs", ["-p", path.join(dir, "shell.qml"), "--no-color"], {
      encoding: "utf8", timeout: 20000,
      env: { ...process.env, QT_QPA_PLATFORM: "offscreen", QT_QUICK_BACKEND: "software",
        HOME: path.join(dir, "home"), XDG_RUNTIME_DIR: runtime, XDG_CACHE_HOME: cache,
        QML_DISABLE_DISK_CACHE: "1", RADAR_TEST_BASE: String(base) }
    })
    const output = (result.stdout || "") + (result.stderr || "")
    assert.equal(result.status, 0, (result.error || "") + output)
    assert.match(output, /RADAR_SERVICE_PASS/, output)
    assert.match(output, /SECURITY_SERVICE_PASS/, output)
    assert.doesNotMatch(output, /RADAR_SERVICE_FAIL|ReferenceError|TypeError|Binding loop/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("Quickshell: linked cache directories are neither loaded nor written", {
  skip: !fs.existsSync("/usr/bin/qs") || !fs.existsSync("/usr/share/omarchy/shell/Commons")
    ? "Quickshell and Omarchy required" : false
}, () => {
  for (const linked of ["root", "tiles"]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nordic-cache-service-"))
    try {
      for (const file of ["Service.qml", "Model.js"])
        fs.copyFileSync(path.join(__dirname, "..", file), path.join(dir, file))
      fs.copyFileSync(path.join(__dirname, "qml", "cache.qml"), path.join(dir, "shell.qml"))
      fs.symlinkSync("/usr/share/omarchy/shell/Commons", path.join(dir, "Commons"))
      const outside = path.join(dir, "outside"), cache = path.join(dir, "cache")
      const root = path.join(cache, M.PLUGIN_ID)
      fs.mkdirSync(outside)
      fs.mkdirSync(cache)
      if (linked === "root") fs.symlinkSync(outside, root)
      else {
        fs.mkdirSync(root)
        fs.symlinkSync(outside, path.join(root, "tiles"))
      }
      const cachedFile = path.join(root, "cache.json")
      const original = '{"prefs":{"mustNotLoad":true}}\n'
      fs.writeFileSync(cachedFile, original)
      const runtime = path.join(dir, "runtime")
      fs.mkdirSync(runtime, { mode: 0o700 })
      const result = spawnSync("qs", ["-p", path.join(dir, "shell.qml"), "--no-color"], {
        encoding: "utf8", timeout: 5000,
        env: { ...process.env, HOME: path.join(dir, "home"), QT_QPA_PLATFORM: "offscreen",
          QT_QUICK_BACKEND: "software", XDG_RUNTIME_DIR: runtime, XDG_CACHE_HOME: cache, QML_DISABLE_DISK_CACHE: "1" }
      })
      const output = (result.stdout || "") + (result.stderr || "")
      assert.equal(result.status, 0, (result.error || "") + output)
      assert.match(output, /CACHE_GUARD_PASS/)
      assert.match(output, /cache directory unavailable/)
      assert.doesNotMatch(output, /CACHE_GUARD_FAIL|ReferenceError|TypeError|Binding loop/)
      assert.equal(fs.readFileSync(cachedFile, "utf8"), original)
      assert.deepEqual(fs.readdirSync(outside), linked === "root" ? ["cache.json"] : [])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

test("Quickshell: IP lookup only when weather.json is missing or names no place", {
  skip: !fs.existsSync("/usr/bin/qs") || !fs.existsSync("/usr/share/omarchy/shell/Commons")
    || !fs.existsSync("/usr/share/omarchy/bin/omarchy-weather-location") || !fs.existsSync("/usr/bin/jq")
    ? "Quickshell, Omarchy and jq required" : false
}, (t) => {
  for (const [mode, initial] of [["", '{"name":"Fixed","latitude":58,"longitude":12}\n'], ["cold", '{"name":"Cut'], ["nofolder", null]]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nordic-location-service-"))
    try {
      for (const file of ["Service.qml", "Model.js"])
        fs.copyFileSync(path.join(__dirname, "..", file), path.join(dir, file))
      fs.copyFileSync(path.join(__dirname, "qml", "location.qml"), path.join(dir, "shell.qml"))
      fs.symlinkSync("/usr/share/omarchy/shell/Commons", path.join(dir, "Commons"))
      const settings = path.join(dir, "home", ".local", "state", "omarchy", "settings")
      if (initial === null) {
        fs.mkdirSync(path.join(dir, "home"))
      } else {
        fs.mkdirSync(settings, { recursive: true })
        fs.writeFileSync(path.join(settings, "weather.json"), initial)
      }
      // Stand-in curl: logs the request, then answers a new place.
      const bin = path.join(dir, "bin"), log = path.join(dir, "geo.log")
      fs.mkdirSync(bin)
      fs.writeFileSync(log, "")
      fs.writeFileSync(path.join(bin, "curl"), `#!/bin/bash
n=$(( $(grep -c geo.omarchy.org "$GEO_LOG") + 1 ))
echo "$*" >> "$GEO_LOG"
sleep 0.4
printf '{"name":"Stubby%d","latitude":59,"longitude":18}' "$n"
`, { mode: 0o755 })
      // Stand-in stat: logs that it was asked, then the real answer 0.6 s late.
      fs.writeFileSync(path.join(bin, "stat"), `#!/bin/bash
out=$(/usr/bin/stat "$@" 2>&1 >/dev/null); rc=$?
echo "$rc" >> "$STAT_LOG"
sleep 0.6
[ -n "$out" ] && printf '%s\\n' "$out" >&2
exit $rc
`, { mode: 0o755 })
      const runtime = path.join(dir, "runtime")
      fs.mkdirSync(runtime, { mode: 0o700 })
      const result = spawnSync("qs", ["-p", path.join(dir, "shell.qml"), "--no-color"], {
        encoding: "utf8", timeout: 45000,
        env: { ...process.env, HOME: path.join(dir, "home"), PATH: `${bin}:/usr/share/omarchy/bin:${process.env.PATH}`,
          GEO_LOG: log, STAT_LOG: path.join(dir, "stat.log"), LOCATION_TEST_MODE: mode, QT_QPA_PLATFORM: "offscreen", QT_QUICK_BACKEND: "software",
          XDG_RUNTIME_DIR: runtime, XDG_CACHE_HOME: path.join(dir, "cache"), QML_DISABLE_DISK_CACHE: "1",
          QT_LOGGING_RULES: "quickshell.io.fileview.debug=true" }
      })
      const output = (result.stdout || "") + (result.stderr || "")
      if (/LOCATION_SERVICE_OFFLINE/.test(output)) {
        t.skip("offline: lookups can't be exercised")
        return
      }
      assert.equal(result.status, 0, (result.error || "") + output)
      assert.match(output, /LOCATION_SERVICE_PASS/, output)
      // weather.json is watched, never read whole by a FileView.
      assert.match(output, /Creating watcher for [^\n]*weather\.json/, "FileView debug log not captured")
      assert.doesNotMatch(output, /Starting async load for [^\n]*weather\.json|Reader started for [^\n]*weather\.json/)
      assert.doesNotMatch(output, /LOCATION_SERVICE_FAIL|ReferenceError|TypeError|Binding loop/)
    } finally {
      // A failed run may leave the settings folder unsearchable.
      try { fs.chmodSync(path.join(dir, "home", ".local", "state", "omarchy", "settings"), 0o755) } catch {}
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

test("Quickshell: quick successive saves end with the newest text", {
  skip: !fs.existsSync("/usr/bin/qs") || !fs.existsSync("/usr/share/omarchy/shell/Commons")
    ? "Quickshell and Omarchy required" : false
}, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nordic-saves-service-"))
  try {
    for (const file of ["Service.qml", "Model.js"])
      fs.copyFileSync(path.join(__dirname, "..", file), path.join(dir, file))
    fs.copyFileSync(path.join(__dirname, "qml", "saves.qml"), path.join(dir, "shell.qml"))
    fs.symlinkSync("/usr/share/omarchy/shell/Commons", path.join(dir, "Commons"))
    // A cache one byte past its cap, valid JSON with a preference in it.
    const cacheDir = path.join(dir, "cache", "io.github.nameproof.nordic-weather")
    fs.mkdirSync(cacheDir, { recursive: true })
    const head = '{"prefs":{"mapStep":1},"pad":"', tail = '"}'
    fs.writeFileSync(path.join(cacheDir, "cache.json"),
      head + "x".repeat(M.CACHE_FILE_MAX_BYTES + 1 - head.length - tail.length) + tail)
    // Saves (written through cat) take 0.3 s, so a read can end during one.
    const bin = path.join(dir, "bin")
    fs.mkdirSync(bin)
    fs.writeFileSync(path.join(bin, "cat"), "#!/bin/bash\nsleep 0.3\nexec /usr/bin/cat \"$@\"\n", { mode: 0o755 })
    const runtime = path.join(dir, "runtime")
    fs.mkdirSync(runtime, { mode: 0o700 })
    const result = spawnSync("qs", ["-p", path.join(dir, "shell.qml"), "--no-color"], {
      encoding: "utf8", timeout: 15000,
      env: { ...process.env, HOME: path.join(dir, "home"), PATH: `${bin}:${process.env.PATH}`, QT_QPA_PLATFORM: "offscreen", QT_QUICK_BACKEND: "software",
        XDG_RUNTIME_DIR: runtime, XDG_CACHE_HOME: path.join(dir, "cache"), QML_DISABLE_DISK_CACHE: "1",
        QT_LOGGING_RULES: "quickshell.io.fileview.debug=true" }
    })
    const output = (result.stdout || "") + (result.stderr || "")
    assert.equal(result.status, 0, (result.error || "") + output)
    assert.match(output, /SAVES_PASS/, output)
    // No FileView reads or writes the plugin's files whole (the harness's
    // own checks read synchronously, which logs no async load).
    assert.match(output, /Creating watcher for/, "FileView debug log not captured")
    assert.doesNotMatch(output, /Starting async (load|save) for [^\n]*(cache|warnings|favorites|weather)\.json/)
    assert.doesNotMatch(output, /SAVES_FAIL|ReferenceError|TypeError|Binding loop/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// Omarchy 4.6 reads the language file through a WatchedFile (a `text`
// property); earlier versions through a FileView (text()). Both run.
for (const shape of ["WatchedFile", "FileView"]) {
  test(`Quickshell: the language follows Omarchy's language file, else the locale (${shape})`, {
    skip: !fs.existsSync("/usr/bin/qs") || !fs.existsSync("/usr/share/omarchy/shell/Commons")
      ? "Quickshell and Omarchy required" : false
  }, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nordic-language-service-"))
    try {
      for (const file of ["Service.qml", "Model.js"])
        fs.copyFileSync(path.join(__dirname, "..", file), path.join(dir, file))
      fs.copyFileSync(path.join(__dirname, "qml", "language.qml"), path.join(dir, "shell.qml"))
      const commons = "/usr/share/omarchy/shell/Commons"
      if (shape === "WatchedFile") {
        fs.symlinkSync(commons, path.join(dir, "Commons"))
      } else {
        // The installed Commons with I18n swapped for the FileView one.
        fs.mkdirSync(path.join(dir, "Commons"))
        for (const file of fs.readdirSync(commons))
          if (file !== "I18n.qml") fs.symlinkSync(path.join(commons, file), path.join(dir, "Commons", file))
        fs.copyFileSync(path.join(__dirname, "qml", "I18nFileView.qml"), path.join(dir, "Commons", "I18n.qml"))
      }
      const runtime = path.join(dir, "runtime")
      fs.mkdirSync(runtime, { mode: 0o700 })
      const result = spawnSync("qs", ["-p", path.join(dir, "shell.qml"), "--no-color"], {
        encoding: "utf8", timeout: 15000,
        env: { ...process.env, HOME: path.join(dir, "home"), OMARCHY_LANGUAGE_FILE: path.join(dir, "language"),
          LC_ALL: "sv_SE.UTF-8", LANG: "sv_SE.UTF-8",
          QT_QPA_PLATFORM: "offscreen", QT_QUICK_BACKEND: "software", XDG_RUNTIME_DIR: runtime,
          XDG_CACHE_HOME: path.join(dir, "cache"), QML_DISABLE_DISK_CACHE: "1" }
      })
      const output = (result.stdout || "") + (result.stderr || "")
      assert.equal(result.status, 0, (result.error || "") + output)
      assert.match(output, /LANGUAGE_PASS/, output)
      assert.doesNotMatch(output, /LANGUAGE_FAIL|ReferenceError|TypeError|Binding loop/)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
}

test("Quickshell: production streaming radar scheduler, zoom cap, background pipeline, hover prefetch and backoff disk scan", {
  skip: !fs.existsSync("/usr/bin/qs") || !fs.existsSync("/usr/share/omarchy/shell/Commons")
    || !fs.existsSync("/usr/bin/magick") ? "Quickshell, Omarchy and ImageMagick required" : false
}, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nordic-stream-service-"))
  try {
    for (const file of ["Service.qml", "RadarImages.qml", "Model.js"])
      fs.copyFileSync(path.join(__dirname, "..", file), path.join(dir, file))
    fs.copyFileSync(path.join(__dirname, "qml", "radar-stream.qml"), path.join(dir, "shell.qml"))
    fs.symlinkSync("/usr/share/omarchy/shell/Commons", path.join(dir, "Commons"))
    const cache = path.join(dir, "cache")
    const tiles = path.join(cache, M.PLUGIN_ID, "tiles")
    fs.mkdirSync(tiles, { recursive: true })
    const sampleTile = path.join(dir, "sample.png")
    execFileSync("magick", ["-size", "256x256", "xc:blue", sampleTile])
    const base = Math.floor(Date.now() / 300000) * 300000 - 1800000
    // Pre-populate only the first 2 frames at step 0 (z5) for the partial-cache
    // backoff disk-only scan check in stage 5.
    const view0 = M.mapView(0, 57.93, 12.53, 256, 192)
    for (const offset of [300000, 600000])
      for (const t of M.viewTiles(M.radarView(view0), 256, 192))
        fs.copyFileSync(sampleTile, path.join(tiles, M.radarTileFile(t, { timeMs: base + offset })))
    // Fake curl supporting both -K curl.cfg (tile stream) and --url (index prefetch).
    const bin = path.join(dir, "bin")
    fs.mkdirSync(bin)
    const obsBody = JSON.stringify({ times: [{ time: new Date(base).toISOString(), tiles: { png: "https://tiles.yr.no/test/0/{z}/{x}/{y}.png" } }] })
    fs.writeFileSync(path.join(bin, "curl"), `#!/bin/bash
cfg=""
url=""
prev=""
for a in "$@"; do
  if [[ $prev == -K ]]; then cfg=$a
  elif [[ $prev == --url ]]; then url=$a
  fi
  prev=$a
done
if [[ -n $cfg ]]; then
  unum=0
  url=""
  while IFS= read -r line; do
    if [[ $line == 'url = "'*'"' ]]; then
      url=\${line#'url = "'}; url=\${url%'"'}
    elif [[ $line == 'output = "'*'"' ]]; then
      out=\${line#'output = "'}; out=\${out%'"'}
      if [[ $url == */1500000/* ]]; then sleep 0.35; fi
      cp "${sampleTile}" "$out"
      printf '0\\t%d\\t200\\n' "$unum"
      unum=$((unum + 1))
    fi
  done < "$cfg"
elif [[ $url == *precipitation-observations* ]]; then
  printf 'HTTP/2 200\\r\\ncontent-type: application/json\\r\\n\\r\\n%s' '${obsBody}'
elif [[ $url == *precipitation-nowcast* ]]; then
  printf 'HTTP/2 200\\r\\ncontent-type: application/json\\r\\n\\r\\n{"times":[]}'
else
  printf 'HTTP/2 404\\r\\n\\r\\n'
fi
`, { mode: 0o755 })
    const runtime = path.join(dir, "runtime")
    fs.mkdirSync(runtime, { mode: 0o700 })
    const result = spawnSync("qs", ["-p", path.join(dir, "shell.qml"), "--no-color"], {
      encoding: "utf8", timeout: 25000,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, QT_QPA_PLATFORM: "offscreen",
        QT_QUICK_BACKEND: "software", HOME: path.join(dir, "home"), XDG_RUNTIME_DIR: runtime,
        XDG_CACHE_HOME: cache, QML_DISABLE_DISK_CACHE: "1", RADAR_TEST_BASE: String(base) }
    })
    const output = (result.stdout || "") + (result.stderr || "")
    assert.equal(result.status, 0, (result.error || "") + output)
    assert.match(output, /RADAR_STREAM_PASS/, output)
    assert.doesNotMatch(output, /RADAR_STREAM_FAIL|ReferenceError|TypeError|Binding loop/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
