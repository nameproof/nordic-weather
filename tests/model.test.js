// Run with: npm test  (pins TZ=Europe/Stockholm so local-time output is stable)
const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const os = require("node:os")
const { execFileSync, spawnSync } = require("node:child_process")
const M = require("./load-model.js")
const { withHttpsServer, runCommand } = require("./network.js")

const fixture = (name) => fs.readFileSync(path.join(__dirname, "fixtures", name), "utf8")
const repoFile = (name) => fs.readFileSync(path.join(__dirname, "..", name), "utf8")
const alingsas = M.parseTimeseries(fixture("forecast-alingsas.json"))
const bergen = M.parseTimeseries(fixture("forecast-bergen.json"))
const singapore = M.parseTimeseries(fixture("forecast-singapore.json"))
const nowcastAlingsas = M.parseTimeseries(fixture("nowcast-alingsas.json"))
const moon = M.parseMoon(fixture("moon-alingsas.json"), Date.parse("2026-09-26T10:00:00Z"))
const sun = M.parseSun(fixture("sun-alingsas.json"))
// 14:44 local, just after the Alingsås fixtures were fetched.
const NOW = Date.parse("2026-09-26T12:44:00Z")

test("runs in the expected zone", () => {
  assert.equal(new Date(NOW).getHours(), 14)
})

test("language follows locale, English fallback", () => {
  assert.equal(M.langFor("sv_SE"), "sv")
  assert.equal(M.langFor("sv_FI.UTF-8"), "sv")
  assert.equal(M.langFor("SV"), "sv")
  assert.equal(M.langFor("nb_NO"), "nb")
  assert.equal(M.langFor("nn_NO.UTF-8"), "nb")
  assert.equal(M.langFor("no"), "nb")
  assert.equal(M.langFor("da_DK.UTF-8"), "da")
  assert.equal(M.langFor("fi_FI"), "fi")
  assert.equal(M.langFor("fil_PH"), "en")
  assert.equal(M.langFor("en_US"), "en")
  assert.equal(M.langFor("de_DE"), "en")
  assert.equal(M.langFor("svx"), "en")
  assert.equal(M.langFor("nds_DE"), "en")
  assert.equal(M.langFor(""), "en")
})

test("language: Omarchy's choice when the plugin has it, else the locale", () => {
  assert.equal(M.chooseLang("", "sv_SE.UTF-8"), "sv")       // nothing chosen in Omarchy
  assert.equal(M.chooseLang("sv\n", "en_US.UTF-8"), "sv")   // file content, with its newline
  assert.equal(M.chooseLang("no", "sv_SE"), "nb")           // Omarchy's code for Norwegian
  assert.equal(M.chooseLang("en", "sv_SE"), "en")           // English chosen on purpose
  assert.equal(M.chooseLang("de", "fi_FI"), "fi")           // a language the plugin lacks
  assert.equal(M.chooseLang("de", "de_DE"), "en")
  assert.equal(M.matchLang("de"), "")
})

// Every language has what English has, of the same shape: a new one that
// misses a string or a grammar form fails here, not on screen.
test("languages: every entry is complete", () => {
  // Lists are fixed-size (months, compass points, grammar forms), except
  // how many locale prefixes a language has.
  const shape = (v, key) => Array.isArray(v) ? (key === "locales" ? "array" : "array:" + v.length)
    : typeof v === "object" ? "object" : typeof v
  const walk = (ref, other, where) => {
    for (const key of Object.keys(ref)) {
      assert.ok(key in other, `${where}.${key} missing`)
      assert.equal(shape(other[key], key), shape(ref[key], key), `${where}.${key}`)
      if (shape(ref[key]) === "object") walk(ref[key], other[key], `${where}.${key}`)
    }
    for (const key of Object.keys(other)) assert.ok(key in ref, `${where}.${key} not in English`)
  }
  for (const lang of Object.keys(M.STRINGS)) {
    walk(M.STRINGS.en, M.STRINGS[lang], lang)
    for (const kind of ["rain", "sleet", "snow", "light", "heavy"])
      assert.ok(M.STRINGS[lang].precip[kind].every((w) => w !== ""), `${lang}.precip.${kind}`)
  }
})

test("Norwegian: descriptions, dates and hours", () => {
  assert.equal(M.describeSymbol("clearsky_day", "nb"), "Klarvær")
  assert.equal(M.describeSymbol("lightrain", "nb"), "Lett regn")
  assert.equal(M.describeSymbol("heavyrainshowersandthunder_day", "nb"), "Kraftige regnbyger og torden")
  assert.equal(M.describeSymbol("sleetshowers_night", "nb"), "Sluddbyger")
  assert.equal(M.describeSymbol("lightssnowshowersandthunder_night", "nb"), "Lette snøbyger og torden")
  const today = Date.parse("2026-09-26T00:00:00+02:00")
  assert.equal(M.dayTitle(Date.parse("2026-09-28T00:00:00+02:00"), today, "nb"), "Mandag 28. sep")
  assert.equal(M.dayTitle(today, today, "nb"), "I dag 26. sep")
  assert.ok(M.geocodeUrl("Bergen", "nb").endsWith("&language=no"))
  const frames = [0, 1, 2].map((h) => ({ timeMs: h * 3600000 }))
  assert.deepEqual(M.rulerTicks(frames, 1, "nb").map((t) => t.stamp), ["\u22121 t", "Nå", "+1 t"])
})

test("Danish: descriptions, dates and hours", () => {
  assert.equal(M.describeSymbol("fair_day", "da"), "Let skyet")
  assert.equal(M.describeSymbol("lightrainshowers_day", "da"), "Lette regnbyger")
  assert.equal(M.describeSymbol("heavysleetandthunder", "da"), "Kraftig slud og torden")
  assert.equal(M.describeSymbol("snowshowers_night", "da"), "Snebyger")
  const today = Date.parse("2026-09-26T00:00:00+02:00")
  assert.equal(M.dayTitle(Date.parse("2026-09-28T00:00:00+02:00"), today, "da"), "Mandag 28. sep")
  const frames = [0, 1, 2].map((h) => ({ timeMs: h * 3600000 }))
  assert.deepEqual(M.rulerTicks(frames, 1, "da").map((t) => t.stamp), ["\u22121 t", "Nu", "+1 t"])
})

test("Finnish: partitive descriptions, numeric dates", () => {
  assert.equal(M.describeSymbol("clearsky_day", "fi"), "Selkeää")
  assert.equal(M.describeSymbol("lightrain", "fi"), "Heikkoa vesisadetta")
  assert.equal(M.describeSymbol("rainshowers_day", "fi"), "Sadekuuroja")
  assert.equal(M.describeSymbol("heavysnowshowersandthunder_day", "fi"), "Voimakkaita lumikuuroja ja ukkosta")
  assert.equal(M.describeSymbol("lightssleetshowersandthunder_night", "fi"), "Heikkoja räntäkuuroja ja ukkosta")
  const today = Date.parse("2026-09-26T00:00:00+02:00")
  assert.equal(M.dayTitle(Date.parse("2026-09-28T00:00:00+02:00"), today, "fi"), "Maanantai 28.9.")
  assert.equal(M.dayTitle(today, today, "fi"), "Tänään 26.9.")
  assert.ok(M.geocodeUrl("Oulu", "fi").endsWith("&language=fi"))
})

test("temperatures round without a negative zero", () => {
  assert.equal(M.roundTemp(-0.3), 0)
  assert.ok(!Object.is(M.roundTemp(-0.3), -0))
})

test("time parsing", () => {
  assert.equal(M.parseIsoMs("2026-09-26T12:00:00Z"), Date.UTC(2026, 8, 26, 12))
  assert.equal(M.parseIsoMs("2026-09-26T07:02+02:00"), Date.UTC(2026, 8, 26, 5, 2))
  assert.equal(M.parseHttpDateMs("Sat, 26 Sep 2026 13:14:28 GMT"), Date.UTC(2026, 8, 26, 13, 14, 28))
  assert.ok(Number.isNaN(M.parseIsoMs("nope")))
})

test("sunrise offset follows DST for the date asked about", () => {
  assert.equal(M.utcOffsetString(Date.parse("2026-07-01T12:00:00Z")), "+02:00")
  assert.equal(M.utcOffsetString(Date.parse("2026-12-01T12:00:00Z")), "+01:00")
  // Day after the October switch (Oct 25 2026).
  assert.equal(M.utcOffsetString(Date.parse("2026-10-26T12:00:00Z")), "+01:00")
})

test("coordinates are truncated to 4 decimals in URLs", () => {
  const loc = { name: "Alingsås", latitude: 57.930331, longitude: 12.533452, elevation: 66.4 }
  assert.equal(M.forecastUrl(loc),
    "https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=57.9303&lon=12.5335&altitude=66")
  assert.match(M.sunUrl(loc, NOW), /date=2026-09-26&offset=%2B02%3A00$/)
  assert.ok(!M.forecastUrl({ latitude: 1, longitude: 2 }).includes("altitude"))
})

test("curl command identifies itself and sends If-Modified-Since", () => {
  const cmd = M.curlCommand("https://x", "Sat, 26 Sep 2026 12:44:00 GMT", 10, "agent/1")
  assert.equal(cmd[cmd.indexOf("-A") + 1], "agent/1")
  assert.ok(cmd.includes("If-Modified-Since: Sat, 26 Sep 2026 12:44:00 GMT"))
  assert.ok(!M.curlCommand("https://x", "").includes("-H"))
})

test("every request goes through the response cap", () => {
  const prefix = M.cappedCurl([]).slice(0, 5)  // bash -c <script> bash <max>
  assert.equal(prefix[4], String(M.MAX_RESPONSE_BYTES))
  assert.match(prefix[2], /curl -q --proto =https --globoff "\$@" \| \{\n  head -c "\$max"\n/)
  const fetch = M.curlCommand("https://x", "", 10, "agent/1")
  assert.deepEqual(fetch.slice(0, 5), prefix)
  assert.equal(fetch.at(-1), "https://x")
  const geocode = M.geocodeCommand("Bergen", "nb", "agent/1")
  assert.deepEqual(geocode.slice(0, 5), prefix)
  assert.equal(geocode[geocode.indexOf("-A") + 1], "agent/1")
  assert.equal(geocode.at(-1), M.geocodeUrl("Bergen", "nb"))
})

// A local server for the size limits, run with the real curl:
//   /gz-len, /gz-nolen  4× MAX_RESPONSE_BYTES of zeros, gzipped (~40 KB sent),
//                       with and without Content-Length
//   /endless            uncompressed zeros until the client hangs up
//   /bytes/<n>          exactly n bytes
//   /forecast           the forecast fixture, gzipped
async function withServer(fn) {
  const zlib = require("node:zlib")
  const bomb = zlib.gzipSync(Buffer.alloc(4 * M.MAX_RESPONSE_BYTES, "0"))
  const forecast = fixture("forecast-alingsas.json")
  const chunk = Buffer.alloc(65536, "0")
  return withHttpsServer((req, res) => {
    if (req.url.startsWith("/gz-")) {
      const headers = { "Content-Encoding": "gzip", "Content-Type": "application/json" }
      if (req.url === "/gz-len") headers["Content-Length"] = bomb.length
      res.writeHead(200, headers)
      res.end(bomb)
    } else if (req.url === "/endless") {
      res.writeHead(200, { "Content-Type": "application/json" })
      const pump = () => {
        while (!res.destroyed && res.write(chunk)) {}
        if (!res.destroyed) res.once("drain", pump)
      }
      pump()
    } else if (req.url.startsWith("/bytes/")) {
      res.writeHead(200, { "Content-Type": "application/octet-stream" })
      res.end(Buffer.alloc(parseInt(req.url.slice(7), 10), "b"))
    } else if (req.url === "/forecast") {
      res.writeHead(200, { "Content-Encoding": "gzip", "Content-Type": "application/json",
                           "Expires": "Sat, 26 Sep 2026 13:14:28 GMT" })
      res.end(zlib.gzipSync(forecast))
    } else {
      res.writeHead(404)
      res.end()
    }
  }, fn)
}

const noCurl = !fs.existsSync("/usr/bin/curl") && "curl not installed"

test("an oversized response is cut off at the cap, whatever its kind", { skip: noCurl }, async () => {
  await withServer(async (base, env) => {
    for (const kind of ["/gz-len", "/gz-nolen", "/endless"]) {
      const r = await runCommand(M.curlCommand(base + kind, "", 10, "agent/1"), env)
      assert.equal(r.bytes, M.MAX_RESPONSE_BYTES, kind)
      assert.match(r.stderr, /cut off/, kind)
      assert.ok(r.ms < 5000, kind + " took " + r.ms + " ms")  // stopped, not timed out
    }
  })
})

test("responses up to the cap pass through intact", { skip: noCurl }, async () => {
  await withServer(async (base, env) => {
    const r = await runCommand(M.curlCommand(base + "/forecast", "", 10, "agent/1"), env)
    const response = M.parseHttpResponse(r.stdout)
    assert.equal(response.status, 200)
    assert.equal(response.headers.expires, "Sat, 26 Sep 2026 13:14:28 GMT")
    assert.equal(response.body, fixture("forecast-alingsas.json").toString())
    assert.equal(r.stderr, "")
    // The cap itself: exactly MAX_RESPONSE_BYTES passes, one byte more doesn't.
    const exact = await runCommand(M.cappedCurl(["-fsS", "--url", base + "/bytes/" + M.MAX_RESPONSE_BYTES]), env)
    assert.equal(exact.bytes, M.MAX_RESPONSE_BYTES)
    assert.equal(exact.stderr, "")
    const over = await runCommand(M.cappedCurl(["-fsS", "--url", base + "/bytes/" + (M.MAX_RESPONSE_BYTES + 1)]), env)
    assert.equal(over.bytes, M.MAX_RESPONSE_BYTES)
    assert.match(over.stderr, /cut off/)
  })
})

test("an oversized radar tile is stopped and leaves nothing behind", { skip: noCurl }, async (t) => {
  const os = require("node:os")
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "met-tilecap-"))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  await withServer(async (base, env) => {
    const r = await runCommand(M.radarDownloadCommand(dir, [{ z: 6, x: 1, y: 1 }], [
      { timeMs: 1, template: base + "/bytes/3000" },
      { timeMs: 2, template: base + "/endless" },
      { timeMs: 3, template: base + "/bytes/3001" },
    ], "agent/1"), env)
    assert.equal(r.stdout.trim(), "done 2 1 1")  // two fetched, frame 2 still missing -> prefix 1
    assert.ok(r.ms < 5000, "took " + r.ms + " ms")
    assert.equal(fs.statSync(path.join(dir, "r_1_6_1_1.png")).size, 3000)
    assert.equal(fs.statSync(path.join(dir, "r_3_6_1_1.png")).size, 3001)
    assert.deepEqual(fs.readdirSync(dir).sort(), ["r_1_6_1_1.png", "r_3_6_1_1.png"])
  })
})

test("HTTP response parsing and cache policy", () => {
  const raw = "HTTP/2 200 \r\nexpires: Sat, 26 Sep 2026 13:14:28 GMT\r\nLast-Modified: Sat, 26 Sep 2026 12:44:00 GMT\r\n\r\n{\"a\":1}"
  const r = M.parseHttpResponse(raw)
  assert.equal(r.status, 200)
  assert.equal(r.body, "{\"a\":1}")
  const entry = M.cacheEntryFromResponse(null, "k", r, NOW)
  assert.equal(entry.lastModified, "Sat, 26 Sep 2026 12:44:00 GMT")
  assert.ok(M.isFresh(entry, "k", NOW))
  assert.ok(!M.isFresh(entry, "other", NOW))
  assert.ok(!M.isFresh(entry, "k", Date.UTC(2026, 8, 26, 13, 15)))

  const notModified = M.parseHttpResponse("HTTP/2 304 \r\nexpires: Sat, 26 Sep 2026 13:45:00 GMT\r\n\r\n")
  const renewed = M.cacheEntryFromResponse(entry, "k", notModified, NOW)
  assert.equal(renewed.body, "{\"a\":1}")
  assert.equal(renewed.expiresMs, Date.UTC(2026, 8, 26, 13, 45))

  const unsupported = M.parseHttpResponse("HTTP/2 422 \r\n\r\n" + fixture("nowcast-singapore-422.txt"))
  assert.equal(unsupported.status, 422)
  assert.equal(M.parseTimeseries(unsupported.body), null)
})

test("symbol descriptions in both languages", () => {
  assert.equal(M.describeSymbol("clearsky_day", "sv"), "Klart")
  assert.equal(M.describeSymbol("partlycloudy_night", "en"), "Partly cloudy")
  assert.equal(M.describeSymbol("lightrain", "sv"), "Lätt regn")
  assert.equal(M.describeSymbol("heavyrainshowers_day", "sv"), "Kraftiga regnskurar")
  assert.equal(M.describeSymbol("sleetshowersandthunder_night", "sv"), "Byar av snöblandat regn och åska")
  assert.equal(M.describeSymbol("heavysnow", "en"), "Heavy snow")
  assert.equal(M.describeSymbol("rainshowersandthunder_day", "en"), "Rain showers and thunder")
})

test("MET's misspelled symbol codes map to the real ones", () => {
  assert.equal(M.describeSymbol("lightssleetshowersandthunder_day", "en"), "Light sleet showers and thunder")
  assert.equal(M.describeSymbol("lightssnowshowersandthunder_night", "sv"), "Lätta snöbyar och åska")
  assert.equal(M.iconForSymbol("lightssnowshowersandthunder_night"), M.iconForSymbol("lightsnowshowersandthunder_night"))
})

test("every MET base symbol has a description and a specific icon", () => {
  const bases = ["clearsky", "fair", "partlycloudy", "cloudy", "fog"]
  for (const i of ["light", "", "heavy"])
    for (const k of ["rain", "sleet", "snow"])
      for (const sh of ["", "showers"])
        for (const th of ["", "andthunder"]) bases.push(i + k + sh + th)
  assert.equal(bases.length, 41)
  for (const b of bases) {
    for (const v of ["", "_day", "_night"]) {
      const code = b + v
      for (const lang of ["sv", "en"]) {
        const text = M.describeSymbol(code, lang)
        assert.ok(text.length > 0 && text[0] === text[0].toUpperCase(), code + " " + lang)
        assert.ok(!/^[a-z]+$/.test(text), "untranslated: " + code)
      }
      const icon = M.iconForSymbol(code)
      assert.equal(icon.length, 1, code)
      assert.ok(icon.charCodeAt(0) >= 0xe300 && icon.charCodeAt(0) <= 0xe3ff, code)
    }
  }
})

test("night icons: clear/fair nights use the crescent, never a phase disc", () => {
  assert.equal(M.iconForSymbol("clearsky_night"), "\ue32b")
  assert.equal(M.iconForSymbol("fair_night"), "\ue32b")
  assert.equal(M.iconForSymbol("clearsky_day"), "\ue30d")
  assert.equal(M.iconForSymbol("partlycloudy_night"), "\ue37e")
  assert.equal(M.iconForSymbol("clearsky_polartwilight"), "\ue30d")
})

test("moon phase glyphs (footer only)", () => {
  assert.equal(M.moonGlyph(0), "\ue38d")    // new
  assert.equal(M.moonGlyph(180), "\ue39b")  // full
  assert.equal(M.moonGlyph(90), "\ue394")   // first quarter
  assert.equal(M.moonGlyph(355), "\ue38d")  // wraps to new
})

test("moon illumination", () => {
  const at = (deg) => M.buildView({ moon: { phaseDeg: deg, refMs: NOW },
                                    lang: "sv", nowMs: NOW }).moon.illumination
  assert.equal(at(0), 0)
  assert.equal(at(90), 50)
  assert.equal(at(180), 100)
  assert.equal(at(270), 50)
})

test("moon phase advances between days", () => {
  // MET's phase is for the start of the day's interval.
  assert.equal(moon.refMs, Date.parse("2026-09-25T23:09:00Z"))
  const today = M.moonPhaseAt(moon, moon.refMs)
  const tomorrow = M.moonPhaseAt(moon, moon.refMs + 86400000)
  assert.ok(Math.abs(today - 170.8) < 0.1)
  assert.ok(Math.abs(tomorrow - today - 12.19) < 0.05)
})

test("wind compass and arrow", () => {
  assert.equal(M.windCompass(259, "sv"), "V")
  assert.equal(M.windCompass(259, "en"), "W")
  assert.equal(M.windCompass(45, "sv"), "NO")
  assert.equal(M.windArrow(259), "→")  // from the west, blowing east
  assert.equal(M.windArrow(0), "↓")
})

test("precipitation formatting", () => {
  assert.equal(M.formatPrecip(0, 0, 0), "")
  assert.equal(M.formatPrecip(0.04, 0.04, 0.04), "<1 mm")
  assert.equal(M.formatPrecip(0.4, 0.4, 0.4), "<1 mm")
  assert.equal(M.formatPrecip(2.6), "3 mm")
  assert.equal(M.formatPrecip(0.6, 0.2, 1.4), "0–1 mm")
  assert.equal(M.formatPrecip(0, 0, 0.3), "0–1 mm")  // a trace still reads as a range up to 1
  assert.equal(M.formatPrecip(2.5, 0.8, 4.3), "1–4 mm")
  assert.equal(M.formatPrecip(1, 0.6, 1.2), "1 mm")  // both ends round to 1
})

test("chance of precipitation in quarters", () => {
  assert.equal(M.chanceQuarters(null), 0)
  assert.equal(M.chanceQuarters(0), 0)
  assert.equal(M.chanceQuarters(12), 0)
  assert.equal(M.chanceQuarters(13), 1)
  assert.equal(M.chanceQuarters(37), 1)
  assert.equal(M.chanceQuarters(41), 2)
  assert.equal(M.chanceQuarters(66), 3)
  assert.equal(M.chanceQuarters(89), 4)
  assert.equal(M.chanceQuarters(100), 4)
})

// Runs a bounded read: { code, bytes, ms }.
function boundedRead(file, max) {
  const argv = M.boundedReadCommand(file, max)
  const t0 = Date.now()
  const r = spawnSync(argv[0], argv.slice(1))
  return { code: r.status, bytes: r.stdout.length, out: r.stdout.toString(), ms: Date.now() - t0 }
}

test("bounded reads: at most one byte past the cap, from one plain file, missing told apart", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "nordic-bounded-"))
  try {
    const dir = path.join(home, "settings"), file = path.join(dir, "weather.json")
    fs.mkdirSync(dir)
    // Missing (it, a folder above, or a link's target): exit 2.
    assert.equal(boundedRead(file, 16).code, 2)
    assert.equal(boundedRead(path.join(home, "gone", "weather.json"), 16).code, 2)
    const link = path.join(dir, "link.json")
    fs.symlinkSync(file, link)
    assert.equal(boundedRead(link, 16).code, 2)
    // Up to the cap the whole file; one byte more shows it is larger.
    fs.writeFileSync(file, "x".repeat(16))
    assert.deepEqual([boundedRead(file, 16).code, boundedRead(file, 16).bytes], [0, 16])
    assert.equal(boundedRead(link, 16).out, "x".repeat(16))  // links are followed
    fs.writeFileSync(file, "x".repeat(100000))
    assert.deepEqual([boundedRead(file, 16).code, boundedRead(file, 16).bytes], [0, 17])
    // Not a plain file: exit 3, nothing read.
    assert.deepEqual([boundedRead(dir, 16).code, boundedRead(dir, 16).bytes], [3, 0])
    assert.equal(boundedRead("/dev/zero", 16).code, 3)
    // Out of POSIX mode, and missing only by the message's end, never by a
    // path that holds its words.
    fs.rmSync(file)
    const posix = spawnSync(M.boundedReadCommand(file, 16)[0], M.boundedReadCommand(file, 16).slice(1),
      { env: { ...process.env, POSIXLY_CORRECT: "1" } })
    assert.equal(posix.status, 2)
    assert.equal(boundedRead("/dev/null/No such file or directory/weather.json", 16).code, 3)
    fs.writeFileSync(file, "x".repeat(16))
    // A FIFO with no writer would block the open: timed out.
    const fifo = path.join(dir, "fifo")
    execFileSync("mkfifo", [fifo])
    const stalled = boundedRead(fifo, 16)
    assert.equal(stalled.code, 124)
    assert.ok(stalled.ms < 7000, stalled.ms + " ms")
    if (process.getuid() !== 0) {
      // Unreadable, or behind a folder that can't be searched: there, not
      // missing (exit 3).
      fs.chmodSync(file, 0o000)
      assert.equal(boundedRead(file, 16).code, 3)
      fs.chmodSync(file, 0o644)
      fs.chmodSync(dir, 0o000)
      try { assert.equal(boundedRead(file, 16).code, 3) } finally { fs.chmodSync(dir, 0o755) }
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }

  assert.deepEqual(M.boundedReadResult(0, 3, "abc", 16), { kind: "file", text: "abc" })
  assert.deepEqual(M.boundedReadResult(0, 16, "x", 16).kind, "file")
  assert.deepEqual(M.boundedReadResult(0, 17, "", 16).kind, "toolarge")
  assert.deepEqual(M.boundedReadResult(2, 0, "", 16).kind, "absent")
  for (const code of [1, 3, 124, 137, null]) assert.equal(M.boundedReadResult(code, 0, "", 16).kind, "unknown", String(code))
})

test("atomic writes: whole or not at all, replacing a link rather than writing through it", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "nordic-atomic-"))
  const write = (file, text, bytes = Buffer.byteLength(text)) => {
    const argv = M.atomicWriteCommand(file, bytes)
    return spawnSync(argv[0], argv.slice(1), { input: text }).status
  }
  try {
    const file = path.join(home, "cache.json")
    assert.equal(write(file, "one"), 0)
    assert.equal(fs.readFileSync(file, "utf8"), "one")
    assert.equal(write(file, "två"), 0)
    assert.equal(fs.readFileSync(file, "utf8"), "två")
    // Cut short (the writer gone before the end): the file stays as it was.
    assert.notEqual(write(file, '{"prefs":', 20), 0)
    assert.equal(fs.readFileSync(file, "utf8"), "två")
    const target = path.join(home, "elsewhere")
    fs.writeFileSync(target, "keep")
    const link = path.join(home, "linked.json")
    fs.symlinkSync(target, link)
    assert.equal(write(link, "new"), 0)
    assert.equal(fs.readFileSync(target, "utf8"), "keep")
    assert.ok(!fs.lstatSync(link).isSymbolicLink())
    // A folder in the file's place: the rename fails and no temporary file stays.
    const blocked = path.join(home, "blocked")
    fs.mkdirSync(path.join(blocked, "inner"), { recursive: true })
    assert.notEqual(write(blocked, "x"), 0)
    assert.deepEqual(fs.readdirSync(home).filter((f) => f.startsWith("blocked.")), [])
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test("UTF-8 lengths, and stores written within their caps", () => {
  for (const text of ["", "abc", "Alingsås", "€", "😀x", "\ud800", "a\udc00b", "日本語"])
    assert.equal(M.utf8Length(text), Buffer.byteLength(text), JSON.stringify(text))

  // The cache drops its largest responses first, the preferences never.
  const entry = (n) => ({ key: "k", body: "b".repeat(n), lastModified: "", expiresMs: 1, fetchedMs: 1 })
  const cache = { forecast: entry(5000), nowcast: entry(300), sun: entry(100), elevations: { "1,2": 3 }, prefs: { mapStep: 2 } }
  assert.equal(M.cacheText(cache, 100000), JSON.stringify(cache) + "\n")
  const fitted = JSON.parse(M.cacheText(cache, 2000))
  assert.deepEqual(Object.keys(fitted).sort(), ["elevations", "nowcast", "prefs", "sun"])
  assert.deepEqual(Object.keys(JSON.parse(M.cacheText(cache, 30))), ["prefs"])
  assert.ok(Buffer.byteLength(M.cacheText(cache, 2000)) <= 2000)

  // The warning store drops its largest provider first.
  const sources = { smhi: { warnings: ["x".repeat(4000)] }, fmi: { warnings: ["y"] } }
  assert.deepEqual(Object.keys(JSON.parse(M.warningStoreTextWithin(sources, 1000)).sources), ["fmi"])
  assert.equal(M.warningStoreTextWithin(sources, 100000), M.warningStoreText(sources))

  // Ranked by bytes as written: tabs, escaped, take twice their length.
  const padded = { forecast: entry(7000), nowcast: { ...entry(0), body: "\t".repeat(6000) }, sun: entry(4500) }
  assert.deepEqual(Object.keys(JSON.parse(M.cacheText(padded, 13000))).sort(), ["forecast", "sun"])

  // The largest favourites list and picked place written fit their caps:
  // names and descriptions at their longest, of the characters that take
  // the most bytes per character once written (three).
  const worst = "界".repeat(1000)
  const places = M.parseFavorites(JSON.stringify(Array.from({ length: 20 }, (_, i) =>
    ({ name: worst, description: worst, latitude: 10 + i, longitude: 10, elevation: 100 }))))
  assert.equal(places.length, M.FAVORITES_MAX)
  assert.equal(places[0].name.length, M.MAX_PLACE_NAME_CHARS)
  assert.equal(places[0].description.length, 2 * M.MAX_PLACE_NAME_CHARS + 2)
  assert.ok(Buffer.byteLength(JSON.stringify(places, null, 2) + "\n") <= M.FAVORITES_FILE_MAX_BYTES)
  const picked = JSON.stringify({ name: worst.slice(0, M.MAX_PLACE_NAME_CHARS), latitude: -89.123456789, longitude: -179.123456789, country: "SE" })
  assert.ok(Buffer.byteLength(picked) <= M.LOCATION_FILE_MAX_BYTES)
})

test("chance pie slices are whole pixels; an odd pie's middle line stays unlit", () => {
  const r = (x, y, width, height) => ({ x, y, width, height })
  assert.deepEqual(M.pieSlices(11, 1), [r(6, 0, 5, 5)])
  assert.deepEqual(M.pieSlices(11, 2), [r(6, 0, 5, 11)])
  assert.deepEqual(M.pieSlices(11, 3), [r(6, 0, 5, 11), r(0, 6, 6, 5)])
  assert.deepEqual(M.pieSlices(10, 1), [r(5, 0, 5, 5)])
  assert.deepEqual(M.pieSlices(10, 2), [r(5, 0, 5, 10)])
  assert.deepEqual(M.pieSlices(10, 3), [r(5, 0, 5, 10), r(0, 5, 5, 5)])
  assert.deepEqual(M.pieSlices(11, 0), [])
  assert.deepEqual(M.pieSlices(11, 4), [])
})

test("gust shadow outlines", () => {
  const row = (speed, gust) => ({ wind: { speed, gust } })
  assert.deepEqual(M.gustShadow([], 60, 20, 22), { mean: [], gust: [] })
  assert.deepEqual(M.gustShadow([row(3, 6)], 0, 20, 22), { mean: [], gust: [] })

  // Two rows on a 60 px scale (2 px per m/s): right edge, flat top, row centres, flat bottom.
  const s = M.gustShadow([row(6, 12), row(15, 26)], 60, 20, 22)
  assert.deepEqual(s.mean, [{ x: 60, y: 0 }, { x: 48, y: 0 }, { x: 48, y: 10 }, { x: 30, y: 32 }, { x: 30, y: 42 }, { x: 60, y: 42 }])
  assert.deepEqual(s.gust.map((p) => p.x), [60, 36, 36, 8, 8, 60])

  // Past the scale, the outline stops at the left edge; a missing gust falls back to the mean, a
  // gust below the mean (rounding) never pulls inside it, and a missing speed counts as calm.
  const t = M.gustShadow([row(20, 40), row(5, null), row(7, 6), row(null, null)], 60, 20, 22)
  assert.deepEqual(t.gust.slice(2, 6).map((p) => p.x), [0, 50, 46, 60])
  assert.deepEqual(t.mean.slice(2, 6).map((p) => p.x), [20, 50, 46, 60])
})

test("forecast parsing keeps periods", () => {
  assert.equal(alingsas.steps.length, 86)
  assert.equal(alingsas.steps[0].period1.symbol, "clearsky_day")
  assert.equal(alingsas.steps[0].period6.details.air_temperature_max, 15.2)
  const lastHourly = alingsas.steps.filter((s) => s.period1).pop()
  assert.ok(lastHourly.ms > NOW + 48 * 3600000)
})

test("current conditions: values from the nearest step, the symbol from the hour now is in", () => {
  const c = M.buildCurrent(alingsas, null, NOW, "sv")
  const nearest = alingsas.steps.find((s) => s.ms === Date.parse("2026-09-26T13:00:00Z"))
  const hour = alingsas.steps.find((s) => s.ms === Date.parse("2026-09-26T12:00:00Z"))
  assert.equal(c.temp, Math.round(nearest.instant.air_temperature))
  assert.equal(c.description, M.describeSymbol(hour.period1.symbol, "sv"))
  assert.equal(c.wind.dirLabel, M.windCompass(nearest.instant.wind_from_direction, "sv"))
  // 18:31, before the 18:58 sunset: the 18–19 hour is clear day; the
  // nearest step's (19–20) is clear night.
  // The values stay the nearest step's (19:00: 13°, wind from 255°; the
  // 18:00 step has 14° and 261°).
  const evening = M.buildCurrent(alingsas, null, Date.parse("2026-09-26T16:31:00Z"), "sv")
  assert.equal(evening.icon, M.iconForSymbol("clearsky_day"))
  assert.equal(evening.temp, 13)
  assert.equal(evening.wind.dirDeg, 255)
})

test("current conditions prefer a fresh nowcast", () => {
  const nc = M.parseTimeseries(fixture("nowcast-alingsas.json"))
  const at = nc.steps[0].ms
  const c = M.buildCurrent(alingsas, nc, at, "en")
  assert.equal(c.temp, Math.round(nc.steps[0].instant.air_temperature))
  // Only the first step carries temperature; it stays in use for 30 min
  // (the bar refetches every 15), then the model takes over again.
  const modelTempAt = (ms) => Math.round(alingsas.steps.reduce((a, b) => Math.abs(b.ms - ms) < Math.abs(a.ms - ms) ? b : a).instant.air_temperature)
  const ncTemp = 23.4  // distinct from the model so the source is unambiguous
  const tweaked = JSON.parse(JSON.stringify(nc))
  tweaked.steps[0].instant.air_temperature = ncTemp
  assert.equal(M.buildCurrent(alingsas, tweaked, at + 14 * 60000, "en").temp, 23)
  assert.equal(M.buildCurrent(alingsas, tweaked, at + 29 * 60000, "en").temp, 23)
  assert.equal(M.buildCurrent(alingsas, tweaked, at + 31 * 60000, "en").temp, modelTempAt(at + 31 * 60000))
  // A stale nowcast (hours later) is ignored.
  const later = M.buildCurrent(alingsas, nc, at + 5 * 3600000, "en")
  const step = alingsas.steps.reduce((a, b) => Math.abs(b.ms - (at + 5 * 3600000)) < Math.abs(a.ms - (at + 5 * 3600000)) ? b : a)
  assert.equal(later.temp, Math.round(step.instant.air_temperature))
})

test("pressure: now, its forecast change over 3 hours, and where it stands", () => {
  const step = (h, p) => ({ ms: h * 3600000, instant: { air_pressure_at_sea_level: p } })
  const fc = { steps: [step(0, 1010), step(1, 1011), step(2, 1012), step(3, 1013), step(4, 1013.4)] }
  assert.equal(M.pressureAt(fc.steps, 1.5 * 3600000), 1011.5)
  assert.equal(M.pressureAt(fc.steps, 5 * 3600000), null)
  const edges = [20 / 66, 45 / 66]
  // 1010.5 → 1013.2: rising, not yet steep; normal.
  assert.deepEqual(M.buildPressure(fc, 0.5 * 3600000),
    { value: 1011, arrow: "\u2197", zone: 1, mark: 31 / 66, edges })
  // Past the forecast's end there's no change to show.
  assert.deepEqual(M.buildPressure(fc, 3 * 3600000),
    { value: 1013, arrow: "", zone: 1, mark: 0.5, edges })
  assert.equal(M.buildPressure({ steps: [step(0, 1020), step(3, 1016.5)] }, 0).arrow, "\u2193")
  assert.equal(M.buildPressure({ steps: [step(0, 1020), step(3, 1020.4)] }, 0).arrow, "\u2192")
  // Zones by the shown value: 1025 is still normal, 999 low.
  const at = (p) => M.buildPressure({ steps: [step(0, p), step(3, p)] }, 0)
  assert.equal(at(1025.4).zone, 1)
  assert.equal(at(1025.6).zone, 2)
  assert.equal(at(1000).zone, 1)
  assert.equal(at(999.4).zone, 0)
  // Past the scale's ends the notch stays at the end.
  assert.equal(at(960).mark, 0)
  assert.equal(at(1060).mark, 1)
  // From the fixture: a plausible sea-level pressure.
  const p = M.buildCurrent(alingsas, null, NOW, "sv").pressure
  assert.ok(p.value > 950 && p.value < 1060 && p.arrow !== "")
})

test("hourly days: 3 h steps, then 6 h steps past the hourly range", () => {
  const days = M.buildHourlyDays(alingsas, NOW, 3, 3, "sv")
  assert.deepEqual(days.map((d) => d.title), ["Idag 26 sep", "Imorgon 27 sep", "Måndag 28 sep"])
  assert.deepEqual(days[0].rows.map((r) => r.hour), ["15", "18", "21"])
  assert.deepEqual(days[1].rows.map((r) => r.hour), ["00", "03", "06", "09", "12", "15", "18", "21"])
  for (const day of days) for (const r of day.rows) assert.ok(r.ms >= Date.parse("2026-09-26T12:00:00Z"))
  // Upcoming times only: the 15 row shows until 15:00 local, then goes.
  const today = (iso) => M.buildHourlyDays(alingsas, Date.parse(iso), 3, 3, "sv")[0].rows.map((r) => r.hour)
  assert.deepEqual(today("2026-09-26T12:57:00Z"), ["15", "18", "21"])
  assert.deepEqual(today("2026-09-26T13:00:00Z"), ["18", "21"])
  assert.deepEqual(today("2026-09-26T13:57:00Z"), ["18", "21"])
  // The day after tomorrow is always 6-hour rows, even when a later
  // forecast run covers it hourly (simulated: every step gets a 1 h period).
  const allHourly = { steps: alingsas.steps.map((st) => Object.assign({}, st, { period1: st.period1 || st.period6 })) }
  const later = M.buildHourlyDays(allHourly, NOW, 3, 3, "sv")
  assert.equal(later[1].sixHour, false)
  assert.equal(later[2].sixHour, true)
  assert.deepEqual(later[2].rows.map((r) => r.hour), ["02–08", "08–14", "14–20", "20–02"])
  // Hourly data runs out on Monday evening, so all of Monday is 6-hour rows.
  assert.equal(days[1].sixHour, false)
  assert.equal(days[2].sixHour, true)
  // A 6-hour row names its span.
  assert.deepEqual(days[2].rows.map((r) => r.hour), ["02–08", "08–14", "14–20", "20–02"])
  assert.ok(days[2].rows.every((r) => r.periodHours === 6))
  // The 6-hour row uses the 6-hour period even where hourly data exists.
  const mon02 = alingsas.steps.find((s) => s.ms === Date.parse("2026-09-28T00:00:00Z"))
  assert.equal(days[2].rows[0].description, M.describeSymbol(mon02.period6.symbol, "sv"))
  assert.equal(M.buildHourlyDays(alingsas, NOW, 3, 3, "en")[2].title, "Monday Sep 28")
})

test("day precipitation column kind follows the most likely kind", () => {
  const row = (kind, probability, temp, text) => ({ temp: temp, precip: { kind: kind, probability: probability,
    quarters: M.chanceQuarters(probability), text: text || "" } })
  assert.equal(M.precipColumnKind([row("", 0, 5), row("rain", 40, 3)]), "rain")
  assert.equal(M.precipColumnKind([row("rain", 20, 1), row("snow", 60, -1)]), "snow")
  assert.equal(M.precipColumnKind([row("sleet", 50, 1), row("snow", 30, 0)]), "sleet")
  // No precipitation symbol: snow only when every row is frozen.
  assert.equal(M.precipColumnKind([row("", 0, -4), row("", 20, -1)]), "snow")
  assert.equal(M.precipColumnKind([row("", 0, -4), row("", 20, 1)]), "rain")
  assert.equal(M.precipColumnKind([row("", 0, null, "0-1 mm")]), "rain")
  // No row with a pie or an amount: no kind.
  assert.equal(M.precipColumnKind([row("", 0, -4), row("", 10, -1), row("", null, 2)]), "")
  // The icon over the first day covers every day shown, not just that one.
  const days = M.buildHourlyDays(alingsas, NOW, 3, 3, "sv")
  const all = days.flatMap((d) => d.rows)
  assert.ok(days.every((d) => d.precipKind === M.precipColumnKind(all)))
  const dryFirst = all.map((r, i) => i < days[0].rows.length
    ? { ...r, precip: { ...r.precip, kind: "", probability: 0, quarters: 0, text: "" } }
    : { ...r, temp: -2, precip: { ...r.precip, kind: "", probability: 0, quarters: 0, text: "" } })
  dryFirst[dryFirst.length - 1] = { ...dryFirst[dryFirst.length - 1], precip: { kind: "snow", probability: 30, quarters: 1, text: "" } }
  assert.equal(M.precipColumnKind(dryFirst.slice(0, days[0].rows.length)), "")
  assert.equal(M.precipColumnKind(dryFirst), "snow")
})

test("hourly rows carry precipitation and wind", () => {
  const days = M.buildHourlyDays(bergen, bergen.steps[0].ms, 1, 3, "sv")
  const rows = days.flatMap((d) => d.rows)
  const wet = rows.find((r) => r.precip.text !== "")
  assert.ok(wet, "Bergen fixture should have precipitation")
  assert.match(wet.precip.text, /mm$/)
  assert.ok(rows.every((r) => r.wind.arrow.length === 1))
})

test("long range: one row per day, sane values", () => {
  // Today's 12 h blocks all start after midday (it is 14:44), so it has no
  // daytime block left and is left out. The forecast ends on 6 Oct at 14:00,
  // so that day isn't whole and is left out too: Sunday to Monday 5 Oct.
  const days = M.buildLongRange(alingsas, NOW, 12, "sv")
  assert.equal(days[0].day, "Sön")
  assert.equal(days.length, 9)
  assert.equal(new Date(days[days.length - 1].start).getDate(), 5)
  assert.equal(new Set(days.map((d) => d.start)).size, days.length)
  for (const d of days) {
    assert.ok(d.min <= d.max, JSON.stringify(d))
    assert.equal(d.icon.length, 1)
  }
  const wet = M.buildLongRange(singapore, singapore.steps[0].ms, 10, "en")
  assert.ok(wet.some((d) => d.precip !== ""), "Singapore fixture should have precipitation")
  for (const d of [...days, ...wet]) assert.match(d.precip, /^(|<1 mm|[1-9]\d* mm)$/)
})

// A day of steps from 08:00 local: [hour, period1 mm, period6 mm] (null for
// no period of that length). The first step carries the day's 12 h block; a
// dry 6 h period from 18:00 takes the data to midnight.
function precipDay(steps) {
  const base = new Date(2026, 8, 26, 8).getTime()
  const period = (hours, mm) => mm === null ? null
    : { hours, symbol: "rain", details: { precipitation_amount: mm } }
  return { steps: steps.map(([h, p1, p6], i) => ({
    ms: base + h * 3600000,
    instant: { air_temperature: 10 },
    period1: period(1, p1),
    period6: period(6, p6),
    period12: i === 0 ? { hours: 12, symbol: "rain", details: {} } : null
  })).concat([{ ms: new Date(2026, 8, 26, 18).getTime(), instant: { air_temperature: 10 },
    period1: null, period6: period(6, 0), period12: null }]) }
}

// The day icon is MET's 12 h daytime block. On 3 Oct (summer time, steps at
// 02, 08, 14, 20) the 6 h block 08–14 and the 12 h block 02–14 are cloudy,
// but the 12 h block 08–20, the one centred nearest midday, is partly cloudy.
test("long range icon: the 12 h block centred nearest midday", () => {
  const oct3 = M.buildLongRange(alingsas, NOW, 10, "sv").find((d) => new Date(d.start).getDate() === 3)
  assert.equal(oct3.icon, M.iconForSymbol("partlycloudy_day"))
  assert.notEqual(oct3.icon, M.iconForSymbol("cloudy"))
})

// A winter forecast's later days: steps at 01, 07, 13, 19 local (00, 06, 12,
// 18 UTC), each [hour, 6 h symbol, 12 h symbol or null], over 1–2 Dec.
function winterSteps(steps) {
  const base = new Date(2026, 11, 1, 0).getTime()
  const period = (hours, symbol) => symbol ? { hours, symbol, details: { precipitation_amount: 0 } } : null
  return { steps: steps.map(([h, s6, s12]) => ({
    ms: base + h * 3600000,
    instant: { air_temperature: 3 },
    period1: null,
    period6: period(6, s6),
    period12: period(12, s12)
  })) }
}

test("long range icon in winter: 07–19; a day without a daytime block is left out", () => {
  // 1 Dec: rain in the morning, a drier afternoon; MET's 07–19 says light rain.
  // 2 Dec: the forecast ends with the 01–07 block, so no daytime block.
  const fc = winterSteps([[1, "cloudy", "cloudy"], [7, "rain", "lightrain"], [13, "cloudy", "cloudy"],
                          [19, "cloudy", null], [25, "cloudy", null], [31, null, null]])
  const days = M.buildLongRange(fc, fc.steps[0].ms, 10, "en")
  assert.equal(days.length, 1)
  assert.equal(days[0].icon, M.iconForSymbol("lightrain_day"))
})

test("long range precipitation does not double count overlapping periods", () => {
  // A 6 h period at 08 covers the hourly ones at 09–13; 14 is past it.
  const fc = precipDay([[0, null, 6], [1, 1, null], [2, 1, null], [3, 1, null], [4, 1, null], [5, 1, null], [6, 1, null]])
  assert.equal(M.buildLongRange(fc, fc.steps[0].ms, 1, "en")[0].precip, "7 mm")
})

// A summer day in Finland (UTC+3): MET's later steps at 03, 09, 15, 21
// local. The 03–15 and 09–21 blocks are both centred 3 h from midday; the
// later, daytime one gives the icon. Needs its own zone, so it runs node.
test("long range icon: a tie goes to the later block (Finnish summer time)", () => {
  const script = `
    const M = require(${JSON.stringify(require.resolve("./load-model.js"))})
    const base = Date.parse("2026-07-14T00:00:00Z")
    const steps = []
    for (let i = 0; i < 12; i++) {
      const ms = base + i * 6 * 3600000, local = new Date(ms).getHours()
      steps.push({ ms, instant: { air_temperature: 15 }, period1: null,
        period6: { hours: 6, symbol: "cloudy", details: { precipitation_amount: 0 } },
        period12: { hours: 12, symbol: local === 9 ? "fair_day" : "rain", details: {} } })
    }
    const start = new Date(2026, 6, 15).getTime()
    const day = M.buildLongRange({ steps }, start, 1, "en", start)[0]
    process.stdout.write(day.icon === M.iconForSymbol("fair_day") ? "09-21" : "other")`
  const out = require("node:child_process").execFileSync(process.execPath, ["-e", script],
    { env: { ...process.env, TZ: "Europe/Helsinki" }, encoding: "utf8" })
  assert.equal(out, "09-21")
})

test("long range: a day is whole when either period of its last step reaches midnight", () => {
  const fc = precipDay([[0, 1, null]])
  const last = fc.steps[fc.steps.length - 1]
  last.period1 = { hours: 1, symbol: "cloudy", details: { precipitation_amount: 0 } }
  assert.equal(M.buildLongRange(fc, fc.steps[0].ms, 1, "en").length, 1)
  last.period6 = null
  assert.equal(M.buildLongRange(fc, fc.steps[0].ms, 1, "en").length, 0)
})

test("long range precipitation: the day's sum in whole millimetres", () => {
  const sum = (amounts) => {
    const fc = precipDay(amounts.map((mm, i) => [i, mm, null]))
    return M.buildLongRange(fc, fc.steps[0].ms, 1, "en")[0].precip
  }
  // 0.6 + 0.7 + 0.2 is 1.4999… in floating point; the day has 1.5 mm.
  assert.equal(sum([0.6, 0.7, 0.2]), "2 mm")
  assert.equal(sum([0.1, 0.2]), "<1 mm")
  assert.equal(sum([0, 0]), "")
})

test("nowcast summary", () => {
  const dry = M.buildNowcast(nowcastAlingsas, nowcastAlingsas.steps[0].ms, "sv")
  assert.equal(dry.summary, "Uppehåll")
  assert.equal(dry.wet, false)

  const wetLater = JSON.parse(JSON.stringify(nowcastAlingsas))
  wetLater.steps[4].instant.precipitation_rate = 0.5
  wetLater.steps[4].period1 = { hours: 1, symbol: "lightrain", details: {} }
  assert.equal(M.buildNowcast(wetLater, wetLater.steps[0].ms, "sv").summary, "Regn om 20 min")

  const stopping = JSON.parse(JSON.stringify(nowcastAlingsas))
  for (let i = 0; i < 3; i++) stopping.steps[i].instant.precipitation_rate = 1.2
  assert.equal(M.buildNowcast(stopping, stopping.steps[0].ms, "en").summary, "Precipitation stops in 15 min")

  // Minutes under an hour, then the nearest half hour in words.
  const when = (lang) => [5, 55, 60, 70, 75, 100, 105, 115].map((m) => M.nowcastWhen(m, lang))
  assert.deepEqual(when("sv"), ["5 min", "55 min", "en timme", "en timme", "1½ timme", "1½ timme", "två timmar", "två timmar"])
  assert.deepEqual(when("en"), ["5 min", "55 min", "an hour", "an hour", "1½ hours", "1½ hours", "two hours", "two hours"])
  assert.equal(M.nowcastWhen(0, "sv"), "5 min")
  for (const lang of ["nb", "da", "fi"]) assert.ok(when(lang).every((text) => text && !text.includes("undefined")), lang)
  const later = JSON.parse(JSON.stringify(nowcastAlingsas))
  later.steps[17].instant.precipitation_rate = 0.5
  later.steps[17].period1 = { hours: 1, symbol: "lightrain", details: {} }
  assert.equal(M.buildNowcast(later, later.steps[0].ms, "sv").summary, "Regn om 1½ timme")
  assert.equal(M.buildNowcast(later, later.steps[0].ms, "fi").summary, "Vesisade alkaa 1½ tunnin kuluttua")

  const wetAll = JSON.parse(JSON.stringify(nowcastAlingsas))
  for (const st of wetAll.steps) {
    st.instant.precipitation_rate = 0.8
    st.period1 = { hours: 1, symbol: "snow", details: {} }
  }
  const allWet = M.buildNowcast(wetAll, wetAll.steps[0].ms, "sv")
  assert.equal(allWet.summary, "Snö")
  assert.equal(allWet.wet, true)

  // MET's radar down for the place: the row stays (with the radar button),
  // saying only that; notification and summary leave it out.
  const down = M.parseTimeseries(fixture("nowcast-alingsas-unavailable.json"))
  const unavailable = M.buildNowcast(down, down.steps[0].ms, "sv")
  assert.deepEqual(unavailable, { summary: "Radar otillgänglig", wet: false, points: [], unavailable: true })
  const view = M.buildView({ forecast: alingsas, nowcast: down, location: { name: "Alingsås", latitude: 57.93, longitude: 12.53 },
                             lang: "sv", nowMs: down.steps[0].ms, settings: {} })
  assert.ok(view.nowcast.unavailable)
  assert.match(M.summaryText(view), /^Alingsås · .* · Vind \d+ m\/s \S+$/)

  const noCoverage = JSON.parse(JSON.stringify(nowcastAlingsas))
  noCoverage.meta.radar_coverage = "no coverage"
  assert.equal(M.buildNowcast(noCoverage, noCoverage.steps[0].ms, "sv"), null)
})

test("sun and moon", () => {
  const view = M.buildView({ forecast: alingsas, sun, moon, location: { name: "Alingsås", latitude: 57.93, longitude: 12.53 },
                             lang: "sv", nowMs: NOW, settings: {} })
  assert.deepEqual(view.sun, { rise: "07:03", set: "18:58" })
  assert.equal(view.moon.illumination, 99)  // 171°
  assert.equal(view.moon.trend, "\u2191")   // still waxing, just before full
  assert.equal(M.buildView({ moon: { phaseDeg: 270, refMs: NOW }, lang: "sv", nowMs: NOW }).moon.trend, "\u2193")
})

test("full view model", () => {
  const view = M.buildView({ forecast: alingsas, nowcast: nowcastAlingsas, sun, moon,
                             location: { name: "Alingsås", latitude: 57.93, longitude: 12.53 },
                             lang: "sv", nowMs: NOW, settings: { hourStep: 3, hourlyDays: 3, longRangeDays: 10 } })
  assert.equal(view.ready, true)
  assert.equal(view.location.set, true)
  assert.equal(view.bar.text, view.current.icon + " " + view.current.temp + "°")
  assert.equal(view.days.length, 3)
  // The overview continues where the hourly sections stop (Tue 29 Sep).
  assert.equal(view.longRange[0].day, "Tis")
  const hourlyStarts = view.days.map((d) => d.start)
  assert.ok(view.longRange.every((d) => !hourlyStarts.includes(d.start)))
  assert.ok(view.longRange.length >= 7 && view.longRange.length <= 10)
  const twoHourly = M.buildView({ forecast: alingsas, location: { name: "A", latitude: 57.93, longitude: 12.53 },
                                  lang: "sv", nowMs: NOW, settings: { hourlyDays: 2 } })
  assert.equal(twoHourly.longRange[0].day, "Mån")
  // Late in the evening today has no hourly rows left, and isn't listed in
  // the overview either: the hourly sections are Sun and Mon, then Tue.
  const late = M.buildView({ forecast: alingsas, location: { name: "A", latitude: 57.93, longitude: 12.53 },
                             lang: "sv", nowMs: Date.parse("2026-09-26T20:30:00Z"), settings: { hourlyDays: 3 } })
  assert.deepEqual(late.days.map((d) => d.title.split(" ")[0]), ["Imorgon", "Måndag"])
  assert.equal(late.longRange[0].day, "Tis")
  assert.ok(view.longRangeScale.min <= view.longRangeScale.max)
  assert.equal(view.updatedAt, "14:30")
  const note = M.notification(view)
  assert.match(note.headline, /^Alingsås {2}· {2}Klart \d+°$/)
  assert.match(note.body, /^Vind \d+ m\/s \S+ {2}· {2}Uppehåll/)
  assert.equal(note.glyph, view.current.icon)
})

test("day list max column is as wide as its longest max value", () => {
  const days = (maxes) => maxes.map((max) => ({ min: max - 3, max: max }))
  assert.equal(M.longRangeScale(days([2, 0, 9])).maxChars, 2)
  assert.equal(M.longRangeScale(days([2, -1, 5])).maxChars, 3)
  assert.equal(M.longRangeScale(days([12, 3])).maxChars, 3)
  assert.equal(M.longRangeScale(days([-10, 2])).maxChars, 4)
  assert.equal(M.longRangeScale([]).maxChars, 2)
})

test("summary line for scripts", () => {
  const view = M.buildView({ forecast: alingsas, nowcast: nowcastAlingsas, sun, moon,
                             location: { name: "Alingsås", latitude: 57.93, longitude: 12.53 },
                             lang: "sv", nowMs: NOW, settings: {} })
  assert.match(M.summaryText(view), /^Alingsås · Klart \d+° · Vind \d+ m\/s \S+ · Uppehåll/)
  assert.equal(M.summaryText(M.buildView({ lang: "en", nowMs: NOW, location: { name: "", latitude: null, longitude: null } })),
    "Choose a place to see the weather")
  assert.equal(M.summaryText(M.buildView({ lang: "sv", nowMs: NOW, location: { name: "A", latitude: 57.9, longitude: 12.5 } })),
    "Hämtar prognos…")
})

test("view without forecast or location", () => {
  const view = M.buildView({ lang: "en", nowMs: NOW, location: { name: "", latitude: null, longitude: null } })
  assert.equal(view.ready, false)
  assert.equal(view.location.set, false)
  assert.equal(view.bar.text, "")
  assert.equal(M.notification(view), null)
})

test("location file and geocoding", () => {
  assert.deepEqual(M.parseLocationFile('{"name":"Alingsås","latitude":57.93033,"longitude":12.53345}'),
    { name: "Alingsås", latitude: 57.93033, longitude: 12.53345 })
  assert.deepEqual(M.parseLocationFile('{"name":"Malibu"}'), { name: "Malibu", latitude: null, longitude: null })
  assert.deepEqual(M.parseLocationFile('{"name":"Oslo","latitude":"59.91","longitude":"10.75","country":"NO"}'),
    { name: "Oslo", latitude: 59.91, longitude: 10.75 })  // coordinates as text, extra keys ignored

  // No place set: a missing file (unsetLocation), or a valid one naming none.
  for (const raw of ["{}", '{"name":""}', '{"name":null,"latitude":null,"longitude":null}', '{"other":1}'])
    assert.deepEqual(M.parseLocationFile(raw), M.unsetLocation(), raw)

  // Unknown, never "no place set": empty or cut off (mid-write), not an
  // object, a name that is not text, coordinates not both valid.
  for (const raw of ["", " ", "{", '{"name":"Alingsås","latitude":57.9', "garbage", "[]", "null", "42", '"Oslo"',
    '{"name":7}', '{"name":["Oslo"]}', '{"latitude":57.9}', '{"longitude":12.5}', '{"name":"X","latitude":null,"longitude":12}',
    '{"latitude":"abc","longitude":12}', '{"latitude":91,"longitude":12}', '{"latitude":57,"longitude":181}',
    '{"name":"X","latitude":{},"longitude":12}'])
    assert.equal(M.parseLocationFile(raw), null, raw)

  // No place set: the plugin reports for where geo.omarchy.org puts the network.
  const unset = M.unsetLocation()
  const set = { name: "Alingsås", latitude: 57.93, longitude: 12.53 }
  const geo = M.parseGeoLocation('{"name":"Gothenburg","latitude":57.7072,"longitude":11.9668,"country":"SE","timezone":"Europe/Stockholm"}')
  assert.deepEqual(geo, { name: "Gothenburg", latitude: 57.7072, longitude: 11.9668 })
  assert.ok(M.isAutoLocation(unset))
  assert.ok(!M.isAutoLocation(set))
  assert.ok(!M.isAutoLocation({ name: "Malibu", latitude: null, longitude: null }))  // named: not automatic
  assert.equal(M.effectiveLocation(unset, geo), geo)
  assert.equal(M.effectiveLocation(set, geo), set)
  assert.equal(M.effectiveLocation(unset, null), unset)
  for (const bad of ["", "<html>", '{"name":"X"}', '{"name":"X","latitude":91,"longitude":12}', '{"latitude":57,"longitude":181}'])
    assert.equal(M.parseGeoLocation(bad), null, bad)
  const cmd = M.geoCommand("agent/1")
  assert.deepEqual(cmd.slice(0, 5), M.cappedCurl([]).slice(0, 5))  // capped, HTTPS only
  assert.deepEqual(cmd.slice(-2), ["--url", "https://geo.omarchy.org/"])

  const results = M.parseGeocodingResults(fixture("geocode-alings.json"))
  assert.equal(results[0].name, "Alingsås")
  assert.equal(results[0].description, "Västra Götalands län, Sverige")
  assert.equal(typeof results[0].elevation, "number")
  assert.deepEqual(M.parseGeocodingResults(fixture("geocode-empty.json")), [])
  assert.equal(M.geocodeUrl("Göte borg", "sv"),
    "https://geocoding-api.open-meteo.com/v1/search?name=G%C3%B6te%20borg&count=6&format=json&language=sv")

  assert.equal(M.locationCommit("alings", results, 0), results[0])
  assert.equal(M.locationCommit("alings", results, 99), results[results.length - 1])
  assert.equal(M.locationCommit("", results, 0), null)
  assert.equal(M.locationCommit("x", [], 0), null)
})

test("tile maths matches the Web Mercator scheme", () => {
  const t = M.worldTile(57.9303, 12.5335, 6)
  assert.ok(Math.abs(t.x - 34.228) < 0.001 && Math.abs(t.y - 19.2995) < 0.001)
  // Zoom 7 is exactly twice zoom 6.
  const t7 = M.worldTile(57.9303, 12.5335, 7)
  assert.ok(Math.abs(t7.x - 2 * t.x) < 1e-9 && Math.abs(t7.y - 2 * t.y) < 1e-9)
})

const W = 659, H = 761
const ALINGSAS = [57.9303, 12.5335]

// The view's pixel box, in tile units at its zoom.
const viewBox = (v) => ({ x0: v.left / v.px, y0: v.top / v.px, x1: (v.left + W) / v.px, y1: (v.top + H) / v.px })

test("views never leave the radar coverage", () => {
  M.MAP_ZOOM_STEPS.forEach((step, i) => {
    for (const [lat, lon] of [ALINGSAS, [55.4, 13.0] /* Skåne */, [69.65, 18.96] /* Tromsø */, [60.17, 24.94] /* Helsinki */]) {
      const v = M.mapView(i, lat, lon, W, H)
      const b = M.coverageTiles(v.z)
      const box = viewBox(v)
      const eps = 1 / v.px
      if (b.x1 - b.x0 >= W / v.px) assert.ok(box.x0 >= b.x0 - eps && box.x1 <= b.x1 + eps, `step ${i} ${lat},${lon} x`)
      if (b.y1 - b.y0 >= H / v.px) assert.ok(box.y0 >= b.y0 - eps && box.y1 <= b.y1 + eps, `step ${i} ${lat},${lon} y`)
      assert.ok(Number.isInteger(v.left) && Number.isInteger(v.top))
    }
  })
})

test("overview frames the whole coverage; closer steps centre on the place when they can", () => {
  const o = M.mapView(0, ...ALINGSAS, W, H)
  const b = M.coverageTiles(o.z)
  const box = viewBox(o)
  assert.ok(box.x0 <= b.x0 && box.x1 >= b.x1 && box.y0 <= b.y0 && box.y1 >= b.y1, "coverage fits")
  assert.ok(o.px <= 256)
  // Same overview wherever you are.
  assert.deepEqual([o.left, o.top], [M.mapView(0, 69.65, 18.96, W, H).left, M.mapView(0, 69.65, 18.96, W, H).top])
  // Zoomed in on Alingsås: centred.
  const v = M.mapView(3, ...ALINGSAS, W, H)
  assert.ok(Math.abs(v.markerX - W / 2) <= 1 && Math.abs(v.markerY - H / 2) <= 1)
  // Zoomed in on Skåne: pushed north to stay in coverage, so the marker sits low.
  const sk = M.mapView(2, 55.4, 13.0, W, H)
  assert.ok(sk.markerY > H / 2 + 50, `marker at ${sk.markerY}`)
  assert.ok(sk.markerX >= 0 && sk.markerX <= W && sk.markerY >= 0 && sk.markerY <= H)
})

test("view tiles cover the view without gaps, and radar lines up", () => {
  M.MAP_ZOOM_STEPS.forEach((step, i) => {
    const v = M.mapView(i, ...ALINGSAS, W, H)
    const base = M.viewTiles(v, W, H)
    for (const [px, py] of [[0, 0], [W - 1, 0], [0, H - 1], [W - 1, H - 1], [W / 2, H / 2]]) {
      const hits = base.filter((t) => px >= t.left && px < t.left + t.size && py >= t.top && py < t.top + t.size)
      assert.equal(hits.length, 1, `step ${i} pixel ${px},${py}`)
    }
    const r = M.radarView(v)
    const f = Math.pow(2, v.z - r.z)
    for (const rt of M.viewTiles(r, W, H)) {
      const b = base.find((t) => t.x === rt.x * f && t.y === rt.y * f)
      if (b) assert.deepEqual([b.left, b.top], [rt.left, rt.top], `step ${i}`)
    }
  })
})

test("map maths never loops or divides by zero on odd box sizes", () => {
  // A tile size of 0 would make viewTiles loop forever and hang the shell.
  // Each case runs in a child process, so such a loop can't hang the tests.
  const { execFileSync } = require("node:child_process")
  const script = `
    const M = require(${JSON.stringify(path.join(__dirname, "load-model.js"))})
    for (const [w, h] of [[0, 0], [1, 1], [3, 3], [63, 700], [NaN, 500], [-5, 10], [659, 761]])
      for (let step = 0; step < M.MAP_ZOOM_STEPS.length; step++) {
        const v = M.mapView(step, 57.93, 12.53, w, h)
        const tiles = M.viewTiles(v, w, h)
        M.viewTiles(M.radarView(v), w, h)
        M.mapLabels({ fields: ["name", "name_sv", "name_en", "lat", "lon", "population", "flags"],
                     places: [["A", "A", "A", 57.9, 12.5, 1e6, 3]] }, v, w, h, "sv", 7, "X")
        if (w < 64 || !(w >= 64)) { if (v !== null || tiles.length) throw new Error("view for tiny box " + w) }
        else if (!tiles.length) throw new Error("no tiles for " + w + "x" + h)
      }
    // Hostile views are refused rather than looped over.
    for (const v of [{ z: 5, px: 0, left: -1, top: -1 }, { z: 5, px: NaN, left: 0, top: 0 },
                     { z: 5, px: 1, left: 0, top: 0 }, null])
      M.viewTiles(v, 659, 761)
    console.log("ok")`
  const out = execFileSync(process.execPath, ["-e", script], { timeout: 5000 }).toString().trim()
  assert.equal(out, "ok")
})

test("map zoom steps", () => {
  assert.equal(M.clampMapStep("9"), M.MAP_ZOOM_STEPS.length - 1)
  assert.equal(M.clampMapStep(-2), 0)
  assert.equal(M.clampMapStep(undefined), M.MAP_DEFAULT_STEP)
  assert.deepEqual(M.radarView({ z: 7, px: 256, left: 1, top: 2 }), { z: 6, px: 512, left: 1, top: 2 })
  assert.deepEqual(M.radarView({ z: 6, px: 181, left: 1, top: 2 }), { z: 6, px: 181, left: 1, top: 2 })
  assert.equal(M.mapTilePath({ z: 6, x: 34, y: 19 }), "map/tiles/6/34/19.webp")
  // The build script uses the same coverage box and zoom steps.
  const script = fs.readFileSync(path.join(__dirname, "..", "scripts", "build-basemap.py"), "utf8")
  const c = M.RADAR_COVERAGE
  assert.ok(script.includes(`COVERAGE = (${c.west}, ${c.south}, ${c.east}, ${c.north})`), "COVERAGE out of sync")
  const zooms = [...new Set(M.MAP_ZOOM_STEPS.map((s) => s.z))].join(", ")
  assert.ok(script.includes(`ZOOMS = (${zooms})`), "ZOOMS out of sync")
  const filePx = Object.entries(M.MAP_TILE_FILE_PX).map(([z, px]) => `${z}: ${px}`).join(", ")
  assert.ok(script.includes(`TILE_FILE_PX = {${filePx}}`), "TILE_FILE_PX out of sync")
})

test("map tile decode size: drawn size in device pixels, at most the file's", () => {
  assert.equal(M.mapTileDecodePx({ z: 7, size: 256 }, 1), 256)
  assert.equal(M.mapTileDecodePx({ z: 7, size: 256 }, 1.25), 320)
  assert.equal(M.mapTileDecodePx({ z: 6, size: 181 }, 1.25), 227)
  assert.equal(M.mapTileDecodePx({ z: 6, size: 181 }, 1.5), 272)
  assert.equal(M.mapTileDecodePx({ z: 7, size: 256 }, 2), 512)
  assert.equal(M.mapTileDecodePx({ z: 7, size: 256 }, 3), 512)
  assert.equal(M.mapTileDecodePx({ z: 5, size: 196 }, 2), 392)
  assert.equal(M.mapTileDecodePx({ z: 7, size: 256 }, undefined), 256)
  // At the panel's map box (MAP_BOX in the build script) every zoom step's
  // tiles are drawn at most half their file's size, so scale 2 stays sharp.
  for (let step = 0; step < M.MAP_ZOOM_STEPS.length; step++) {
    const v = M.mapView(step, 59.33, 18.07, 659, 761)
    assert.ok(v.px * 2 <= M.MAP_TILE_FILE_PX[v.z], `step ${step}: ${v.px} px of ${M.MAP_TILE_FILE_PX[v.z]}`)
  }
})

test("radar frames: observations then nowcast, with the now marker", () => {
  const reference = Date.parse("2026-09-26T16:45:00Z")
  const { frames, nowIndex } = M.radarFrames(fixture("yr-radar-observations.json"), fixture("yr-radar-nowcast.json"), reference)
  assert.equal(nowIndex, 17)
  assert.equal(frames[nowIndex].forecast, false)
  assert.equal(frames[nowIndex + 1].forecast, true)
  assert.ok(frames.every((f, i) => i === 0 || f.timeMs > frames[i - 1].timeMs))
  assert.equal(frames.length, 18 + 24)
  assert.match(frames[0].template, /\{z\}\/\{x\}\/\{y\}\.png$/)
  // Nowcast frames at or before the last observation are dropped.
  const overlap = M.radarFrames(fixture("yr-radar-observations.json"), fixture("yr-radar-observations.json"), reference)
  assert.equal(overlap.frames.length, 18)
  assert.deepEqual(M.radarFrames("", ""), { frames: [], nowIndex: -1 })
  // Every frame knows its run; runs differ between observations and nowcast
  // (and between successive nowcasts), so caches keyed by run never mix them.
  assert.match(frames[0].runId, /^[0-9a-f]{32}$/)
  assert.notEqual(frames[nowIndex].runId, frames[nowIndex + 1].runId)
  assert.ok(frames.slice(nowIndex + 1).every((f) => f.runId === frames[nowIndex + 1].runId))
  const a = M.radarTileFile({ z: 6, x: 1, y: 1 }, { timeMs: 5, runId: "run1", forecast: true })
  const b = M.radarTileFile({ z: 6, x: 1, y: 1 }, { timeMs: 5, runId: "run2", forecast: true })
  assert.notEqual(a, b, "same time, different forecast runs → different cache files")
  // An observation is the same image in every run: one cache file.
  assert.equal(M.radarTileFile({ z: 6, x: 1, y: 1 }, { timeMs: 5, runId: "run1", forecast: false }),
    M.radarTileFile({ z: 6, x: 1, y: 1 }, { timeMs: 5, runId: "run2", forecast: false }))
  assert.equal(M.radarFrameFile(frames[0], "v"), M.radarFrameFile(Object.assign({}, frames[0], { runId: "other" }), "v"))
  assert.notEqual(M.radarFrameFile(frames[nowIndex + 1], "v"),
    M.radarFrameFile(Object.assign({}, frames[nowIndex + 1], { runId: "other" }), "v"))
  assert.equal(M.tileRunId("https://tiles.yr.no/api/precipitation-nowcast/01a0df3c-6d8e-71b9-8dd0-69864ef18745/202609261935/tiles/{z}/{x}/{y}.png"),
    "01a0df3c6d8e71b98dd069864ef18745")
  assert.equal(M.tileRunId("https://x/{z}/{x}/{y}.png"), "")
  // 16:45 UTC observed = 18:45 local; the first nowcast frame is labelled as forecast.
  assert.equal(M.mapFrameLabel(frames[nowIndex], "sv"), "18:45")
  assert.equal(M.mapFrameLabel(frames[nowIndex + 1], "sv"), "Prognos 19:05")
  assert.equal(M.mapFrameLabel(frames[nowIndex + 1], "en"), "Forecast 19:05")
  assert.equal(M.mapFrameLabel(null, "sv"), "")
})

test("radar frames: a nowcast a little behind the observations is joined where it starts", () => {
  const index = (kind, run, isoTimes) => JSON.stringify({ times: isoTimes.map((time) => ({ time,
    tiles: { png: `https://tiles.yr.no/api/precipitation-${kind}/${run}/x/tiles/{z}/{x}/{y}.png` } })) })
  const at = (hhmm) => `2026-12-05T${hhmm}:00Z`
  const steps = (from, n) => Array.from({ length: n }, (_, i) =>
    new Date(Date.parse(at(from)) + i * 300000).toISOString().replace(".000", ""))
  const obs = index("observations", "01a24699-646e-710e-9459-e0e7f434b12d", steps("13:00", 18))  // to 14:25
  const nowMs = Date.parse(at("14:27"))
  const run = "01a24699-3d46-7ac1-9919-b0eeca6c8313"
  const times = (r) => r.frames.map((f) => new Date(f.timeMs).toISOString().slice(11, 16))
  // In step: the nowcast starts at the newest observation.
  const inStep = M.radarFrames(obs, index("nowcast", run, steps("14:25", 24)), nowMs)
  assert.equal(times(inStep)[inStep.nowIndex], "14:25")
  assert.equal(times(inStep)[inStep.nowIndex + 1], "14:30")
  // The nowcast from 14:20 while the 14:25 observation is already out:
  // the loop ends its observations at 14:20 and the forecast follows on.
  const behind = M.radarFrames(obs, index("nowcast", run, steps("14:20", 24)), nowMs)
  assert.equal(times(behind)[behind.nowIndex], "14:20")
  assert.equal(times(behind)[behind.nowIndex + 1], "14:25")
  assert.equal(behind.frames[behind.nowIndex + 1].forecast, true)
  assert.equal(behind.nowIndex, 16)
  // Up to 15 min behind is still joined; further behind, the nowcast is
  // stale and every observation stays.
  const late = M.radarFrames(obs, index("nowcast", run, steps("14:10", 24)), nowMs)
  assert.equal(times(late)[late.nowIndex], "14:10")
  const stale = M.radarFrames(obs, index("nowcast", run, steps("14:05", 24)), nowMs)
  assert.equal(times(stale)[stale.nowIndex], "14:25")
  assert.equal(times(stale)[stale.nowIndex + 1], "14:30")
  // A nowcast ahead of the observations takes nothing away.
  const ahead = M.radarFrames(obs, index("nowcast", run, steps("14:30", 24)), nowMs)
  assert.equal(times(ahead)[ahead.nowIndex], "14:25")
  assert.equal(times(ahead)[ahead.nowIndex + 1], "14:30")
  // No nowcast at all: every observation.
  assert.equal(M.radarFrames(obs, "", nowMs).frames.length, 18)
  // Joined only at an observation the nowcast starts from, and only when
  // it runs past the newest one: otherwise every observation stays.
  const lone = index("observations", "01a24699-646e-710e-9459-e0e7f434b12d", [at("14:25")])
  const unjoined = M.radarFrames(lone, index("nowcast", run, steps("14:20", 24)), nowMs)
  assert.equal(times(unjoined)[unjoined.nowIndex], "14:25")
  const short = M.radarFrames(obs, index("nowcast", run, steps("14:20", 2)), nowMs)
  assert.equal(short.frames.length, 18)
  assert.equal(times(short)[short.nowIndex], "14:25")
  // A nowcast with a gap where observations are: they stay.
  const gappy = M.radarFrames(obs, index("nowcast", run, [at("14:15"), at("14:30"), at("14:35")]), nowMs)
  assert.deepEqual(times(gappy).slice(-4), ["14:20", "14:25", "14:30", "14:35"])
  assert.equal(times(gappy)[gappy.nowIndex], "14:25")
})

test("radar tile urls and cache names", () => {
  assert.equal(M.tileUrl("https://tiles.yr.no/{z}/{x}/{y}.png", 6, 34, 19), "https://tiles.yr.no/6/34/19.png")
  assert.equal(M.radarTileFile({ z: 6, x: 34, y: 19 }, { timeMs: 123, runId: "abc", forecast: true }), "r_abc_123_6_34_19.png")
  assert.equal(M.radarTileFile({ z: 6, x: 34, y: 19 }, { timeMs: 123, runId: "abc", forecast: false }), "r_123_6_34_19.png")
  assert.equal(M.radarTileFile({ z: 6, x: 34, y: 19 }, { timeMs: 123, runId: "", forecast: true }), "r_123_6_34_19.png")
})

test("frame files load from any cache folder name", () => {
  assert.equal(M.fileUrl("/home/u/.cache/nw/tiles/f_1_v.png"), "file:///home/u/.cache/nw/tiles/f_1_v.png")
  // "#" and "?" stay in the path instead of starting a fragment or query.
  assert.equal(M.fileUrl("/tmp/a#b/c?d/f_1_v.png"), "file:///tmp/a%23b/c%3Fd/f_1_v.png")
  assert.equal(new URL(M.fileUrl("/tmp/a#b/f 1.png")).pathname, "/tmp/a%23b/f%201.png")
})

test("tile download fetches only missing tiles and never keeps failures", (t) => {
  const { execFileSync } = require("node:child_process")
  const os = require("node:os")
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "met-tiles-"))
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "met-fakecurl-"))
  t.after(() => { for (const d of [dir, bin]) fs.rmSync(d, { recursive: true, force: true }) })
  const log = path.join(bin, "calls")
  // Fake curl: parses -K curl.cfg; logs limits, flags and URLs; writes each
  // output target unless the URL contains "missing", emitting -w records.
  fs.writeFileSync(path.join(bin, "curl"), `#!/bin/bash
cfg=""
echo "fsize $(ulimit -f)" >> "${log}"
(( 0x$(awk '/^SigIgn/ {print $2}' /proc/$$/status) >> 24 & 1 )) && echo "xfsz ignored" >> "${log}"
prev=""
for a in "$@"; do
  [[ $a == --remove-on-error ]] && echo "remove-on-error" >> "${log}"
  if [[ $prev == -K ]]; then cfg=$a; fi
  prev=$a
done
unum=0
url=""
while IFS= read -r line; do
  if [[ $line == 'url = "'*'"' ]]; then
    url=\${line#'url = "'}; url=\${url%'"'}
  elif [[ $line == 'output = "'*'"' ]]; then
    out=\${line#'output = "'}; out=\${out%'"'}
    echo "$url" >> "${log}"
    if [[ $url == *missing* ]]; then
      printf '22\\t%d\\t404\\n' "$unum"
    else
      printf 'PNG' > "$out"
      printf '0\\t%d\\t200\\n' "$unum"
    fi
    unum=$((unum + 1))
  fi
done < "$cfg"
`, { mode: 0o755 })
  const tiles = [{ z: 6, x: 1, y: 1 }]
  const run = (frames, opts) => {
    const cmd = M.radarDownloadCommand(dir, tiles, frames, "agent/1", opts)
    return execFileSync(cmd[0], cmd.slice(1), { env: { ...process.env, PATH: bin + ":" + process.env.PATH } }).toString().trim()
  }
  fs.writeFileSync(path.join(dir, "r_0_6_1_1.png"), "cached")
  // Left by a download that was killed, three hours ago: pruned.
  fs.writeFileSync(path.join(dir, "r_9_6_1_1.png.part"), "partial")
  const old = new Date(Date.now() - 3 * 3600 * 1000)
  fs.utimesSync(path.join(dir, "r_9_6_1_1.png.part"), old, old)
  // A tile from three hours ago that is still wanted: pruned first, then
  // fetched again, not counted as there and then deleted.
  fs.writeFileSync(path.join(dir, "r_3_6_1_1.png"), "stale")
  fs.utimesSync(path.join(dir, "r_3_6_1_1.png"), old, old)
  const out = run([
    { timeMs: 0, template: "https://tiles.yr.no/cached/{z}/{x}/{y}" },
    { timeMs: 1, template: "https://tiles.yr.no/r1/{z}/{x}/{y}" },
    { timeMs: 2, template: "https://tiles.yr.no/missing/{z}/{x}/{y}" },
    { timeMs: 3, template: "https://tiles.yr.no/old/{z}/{x}/{y}" },
  ])
  assert.equal(out, "ready 1\ndone 2 1 2")  // frame 0 cached, r1+old fetched, frame 2 missing -> prefix 2
  // Each file is limited to MAX_TILE_BYTES (in 1 KiB blocks); a write past it
  // fails instead of killing curl, and the partial file is removed.
  assert.deepEqual(fs.readFileSync(log, "utf8").trim().split("\n"),
                   ["fsize " + M.MAX_TILE_BYTES / 1024, "xfsz ignored", "remove-on-error",
                    "https://tiles.yr.no/r1/6/1/1", "https://tiles.yr.no/missing/6/1/1", "https://tiles.yr.no/old/6/1/1"])
  assert.equal(fs.readFileSync(path.join(dir, "r_0_6_1_1.png"), "utf8"), "cached")
  assert.equal(fs.readFileSync(path.join(dir, "r_1_6_1_1.png"), "utf8"), "PNG")
  assert.equal(fs.readFileSync(path.join(dir, "r_3_6_1_1.png"), "utf8"), "PNG")
  assert.ok(!fs.existsSync(path.join(dir, "r_2_6_1_1.png")))
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith(".part")), [])

  // With prune: false, old tiles are kept untouched.
  fs.writeFileSync(path.join(dir, "r_8_6_1_1.png"), "old-kept")
  fs.utimesSync(path.join(dir, "r_8_6_1_1.png"), old, old)
  const kept = run([{ timeMs: 8, template: "https://tiles.yr.no/r8/{z}/{x}/{y}" }], { prune: false })
  assert.equal(kept, "ready 1\ndone 0 0 1")
  assert.equal(fs.readFileSync(path.join(dir, "r_8_6_1_1.png"), "utf8"), "old-kept")
})

test("radar frames are assembled with each tile in its place", { skip: !fs.existsSync("/usr/bin/magick") && "ImageMagick not installed" }, (t) => {
  const { execFileSync } = require("node:child_process")
  const os = require("node:os")
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "met-frames-"))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  // Two 256 px tiles as yr.no draws them: rain (red here) with outside
  // coverage (white) on its right half, and rain (blue) over 129 columns,
  // dry (black) after. The view puts them at (-100, 10) and (28, 10)
  // scaled to 128 px, on a 200×150 map.
  execFileSync("magick", ["-size", "256x256", "xc:#ff0000", "-fill", "white", "-draw", "rectangle 128,0 255,255",
    path.join(dir, "r_1_6_1_1.png")])
  execFileSync("magick", ["-size", "256x256", "xc:black", "-fill", "#0000ff", "-draw", "rectangle 0,0 128,255",
    path.join(dir, "r_1_6_2_1.png")])
  const tiles = [{ z: 6, x: 1, y: 1, left: -100, top: 10, size: 128 }, { z: 6, x: 2, y: 1, left: 28, top: 10, size: 128 }]
  const specs = M.frameComposeSpecs(tiles, [{ timeMs: 1 }, { timeMs: 2 }], "v", { timeMs: 1 })
  assert.deepEqual(specs[0].split("|"), ["f_rain_1_v.png", "r_1_6_1_1.png:-100:10", "r_1_6_2_1.png:28:10"])
  assert.deepEqual(specs[2].split("|"), ["f_mask_1_v.png", "r_1_6_1_1.png:-100:10", "r_1_6_2_1.png:28:10"])
  assert.equal(M.frameComposeSpecs(tiles, [{ timeMs: 1 }], "v").length, 1)
  const cmd = M.frameComposeCommand(dir, 200, 150, 128, specs)
  assert.equal(execFileSync(cmd[0], cmd.slice(1)).toString().trim(), "3 2")  // three images, two made
  const rgba = (file, x, y) => execFileSync("magick", [path.join(dir, file), "-format",
    ["r", "g", "b", "a"].map((c) => `%[fx:round(255*p{${x},${y}}.${c})]`).join(","), "info:"]).toString()
  const rain = (x, y) => rgba("f_rain_1_v.png", x, y)
  assert.equal(rain(10, 50).split(",")[3], "0")  // outside coverage: transparent
  assert.equal(rain(60, 50), "0,0,255,255")      // rain, in its own colour
  assert.match(rain(92, 50), /^0,0,255,12[78]$/) // half rain: the colour kept, half alpha
  assert.equal(rain(120, 50).split(",")[3], "0") // dry: transparent
  assert.equal(rain(100, 5).split(",")[3], "0")  // above the tiles: transparent
  // The mask: outside coverage alone, one grey channel.
  const mask = (x, y) => rgba("f_mask_1_v.png", x, y).split(",")[0]
  assert.equal(mask(10, 50), "255")
  assert.equal(mask(60, 50), "0")
  assert.equal(mask(120, 50), "0")
  assert.equal(mask(100, 5), "0")
  assert.equal(execFileSync("magick", [path.join(dir, "f_mask_1_v.png"), "-format", "%[type]", "info:"]).toString(), "Grayscale")
  // Frame 2 has no tiles on disk: left out, never an empty frame.
  assert.ok(!fs.existsSync(path.join(dir, "f_rain_2_v.png")))
  // Enlarged 2x, each tile pixel becomes exactly 2x2 pixels.
  execFileSync("magick", ["-size", "256x256", "xc:black", "-fill", "#0000ff", "-draw", "point 1,0",
    path.join(dir, "r_3_6_1_1.png")])
  const big = M.frameComposeCommand(dir, 8, 4, 512,
    M.frameComposeSpecs([{ z: 6, x: 1, y: 1, left: 0, top: 0, size: 512 }], [{ timeMs: 3 }], "v"))
  assert.equal(execFileSync(big[0], big.slice(1)).toString().trim(), "1 1")
  const cells = []
  for (let x = 0; x < 6; x++) cells.push(rgba("f_rain_3_v.png", x, 1).split(",")[3])
  assert.deepEqual(cells, ["0", "0", "255", "255", "0", "0"])
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith(".part")), [])
  assert.equal(M.mapViewKey({ z: 6, px: 181, left: 5, top: -3 }, 633, 738), "6_181_5_-3_633_738")
  assert.equal(M.mapViewKey(null, 1, 1), "")
})

test("Model.js is a shared, stateless QML library", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "Model.js"), "utf8")
  assert.equal(source.split("\n")[0], ".pragma library")
  // A .pragma library can't reach QML objects or the Qt global.
  assert.doesNotMatch(source.replace(/\/\/.*$/gm, ""), /\bQt\.|\bQuickshell\b|\broot\./)
})

test("radar frame-list keys follow the frames' images", () => {
  const obs = (runId, timeMs) => ({ runId, timeMs, forecast: false })
  const fc = (runId, timeMs) => ({ runId, timeMs, forecast: true })
  const a = [obs("obs1", 1), obs("obs1", 2), fc("now1", 3)]
  assert.equal(M.radarFramesKey(a), M.radarFramesKey(a.map((x) => ({ ...x }))))
  // A new observation index alone changes nothing: same images.
  assert.equal(M.radarFramesKey(a), M.radarFramesKey([obs("obs2", 1), obs("obs2", 2), fc("now1", 3)]))
  // A new forecast run, or a frame more or less, does.
  assert.notEqual(M.radarFramesKey(a), M.radarFramesKey([obs("obs1", 1), obs("obs1", 2), fc("now2", 3)]))
  assert.notEqual(M.radarFramesKey(a), M.radarFramesKey([obs("obs1", 1), fc("now1", 3)]))
  assert.equal(M.radarFramesKey([]), "")
})

test("time ruler: tallest at now, falling off to both ends, stamped at whole hours from now", () => {
  const t0 = Date.parse("2026-09-27T07:50:00Z")  // 09:50 local
  const frames = Array.from({ length: 7 }, (_, i) => ({ timeMs: t0 + i * 300000, forecast: i > 2 }))
  const ticks = M.rulerTicks(frames, 2, "sv")
  assert.deepEqual(ticks.map((t) => t.level), [0.5, 0.75, 1, 0.75, 0.5, 0.25, 0])
  assert.deepEqual(ticks.map((t) => t.stamp), ["", "", "Nu", "", "", "", ""])
  assert.deepEqual(ticks.map((t) => t.forecast), [false, false, false, true, true, true, true])
  assert.equal(new Set(ticks.map((t) => t.key)).size, ticks.length)
  // A new "now" changes the levels, so the keys change too (ScriptModel).
  assert.notEqual(M.rulerTicks(frames, 3, "sv")[0].key, ticks[0].key)
  // No observations: the ruler peaks at the first frame.
  assert.equal(M.rulerTicks(frames, -1, "sv")[0].level, 1)
  assert.deepEqual(M.rulerTicks([], 0, "sv"), [])
  assert.deepEqual(M.rulerTicks([frames[0]], 0, "en").map((t) => t.stamp), ["Now"])
  // A loop like yr.no's: 17 observations up to now, 23 forecast frames.
  // Stamps sit a whole number of hours from now, whatever the clock says.
  const now = Date.parse("2026-09-27T08:07:00Z") - 7 * 60000 + 300000   // 10:05 local, not a full hour
  const loop = Array.from({ length: 41 }, (_, i) => ({ timeMs: now + (i - 17) * 300000, forecast: i > 17 }))
  const stamps = M.rulerTicks(loop, 17, "en").map((t, i) => [i, t.stamp]).filter(([, s]) => s)
  assert.deepEqual(stamps, [[5, "\u22121 h"], [17, "Now"], [29, "+1 h"]])
})

test("radar: rotating slots retain decoded endpoints across advancement and wrap", () => {
  const frames = Array.from({ length: 5 }, (_, i) => ({ timeMs: i * 300000 }))
  let prev = M.radarImageSlots(frames, 0, 0)
  for (let tick = 1; tick <= 12; tick++) {
    const next = M.radarImageSlots(frames, tick % frames.length, tick)
    assert.equal(next.current, prev.upcoming)
    assert.equal(next.frames[next.current], prev.frames[prev.upcoming])
    assert.equal(next.frames.filter((f, i) => f !== prev.frames[i]).length, 1)
    prev = next
  }
  for (const n of [1, 2]) {
    const a = M.radarImageSlots(frames.slice(0, n), 0, 0)
    const b = M.radarImageSlots(frames.slice(0, n), 1 % n, 1)
    assert.deepEqual(a.frames, b.frames)
  }
  assert.deepEqual(M.radarImageSlots([], 0, 0).frames, [null, null, null])
})

test("radar: one frame per tick, wrapping, and waiting on the newest frame while loading", () => {
  const frames = Array.from({ length: 10 }, (_, i) => ({ timeMs: i * 300000 }))
  // Six of ten assembled: slots stay within them, wrapping inside the prefix.
  const slots = M.radarImageSlots(frames, 5, 5, 6)
  assert.ok(slots.frames.every((f) => f === null || f.timeMs < 6 * 300000))
  assert.equal(slots.frames[slots.current], frames[5])
  assert.deepEqual(M.radarStep(3, 3, 10, 6), { frame: 4, tick: 4 })
  assert.deepEqual(M.radarStep(5, 5, 10, 6), { frame: 5, tick: 5 })     // newest assembled: wait
  assert.deepEqual(M.radarStep(5, 5, 10, 8), { frame: 6, tick: 6 })     // more arrived: on
  assert.deepEqual(M.radarStep(9, 9, 10, 10), { frame: 0, tick: 10 })   // complete: wrap
  assert.deepEqual(M.radarStep(9, 9, 10), { frame: 0, tick: 10 })
  assert.deepEqual(M.radarStep(7, 7, 5, 5), { frame: 0, tick: 8 })      // from a longer loop
  assert.deepEqual(M.radarStep(0, 2, 1), { frame: 0, tick: 2 })         // a single frame
})

test("radar: a replacement loop carries on at the same time", () => {
  const frames = [300000, 600000, 900000].map((timeMs) => ({ timeMs }))
  assert.equal(M.radarFrameAt(frames, 600000), 1)
  assert.equal(M.radarFrameAt(frames, 450000), 1)   // between frames: the next one
  assert.equal(M.radarFrameAt(frames, 0), 0)        // dropped off the start
  assert.equal(M.radarFrameAt(frames, 1200000), 0)  // past the end: from the start
  assert.equal(M.radarFrameAt([], 0), 0)
})

test("list keys: unique, stable for unchanged content, new for changed content", () => {
  const build = (nowMs) => M.buildView({ forecast: alingsas, nowcast: nowcastAlingsas, sun, moon,
    location: { name: "Alingsås", latitude: 57.93, longitude: 12.53 }, lang: "sv", nowMs, settings: {} })
  const a = build(NOW), b = build(NOW + 60000)
  const rowKeys = (v) => v.days.flatMap((d) => d.rows.map((r) => r.key))
  for (const keys of [rowKeys(a), a.days.map((d) => d.key), a.longRange.map((d) => d.key)])
    assert.equal(new Set(keys).size, keys.length, "keys must be unique (ScriptModel requirement)")
  // A minute later nothing in the rows changed: same keys, so no rebuilds.
  assert.deepEqual(rowKeys(b), rowKeys(a))
  assert.deepEqual(b.longRange.map((d) => d.key), a.longRange.map((d) => d.key))
  // Changed content → changed key.
  const changed = JSON.parse(JSON.stringify(a.days[0].rows[0])); changed.temp += 1
  assert.notEqual(M.contentKey ? M.contentKey(changed) : null, a.days[0].rows[0].key)
  // Tiles, labels, suggestions and nowcast points carry keys too.
  const v = M.mapView(1, 57.93, 12.53, 659, 761)
  const tiles = M.viewTiles(v, 659, 761)
  assert.equal(new Set(tiles.map((t) => t.key)).size, tiles.length)
  assert.ok(M.parseGeocodingResults(fixture("geocode-alings.json")).every((r) => typeof r.key === "string"))
  assert.ok(a.nowcast.points.every((p) => typeof p.key === "string"))
})

test("lightning: yr.no's events, oldest first, each with a stable bolt", () => {
  const reference = 1785943095000 + 2 * 3600000
  const strikes = M.parseLightning(fixture("yr-lightning.json"), reference)
  assert.equal(strikes.length, 40)
  assert.deepEqual([strikes[0].ms, strikes[0].lon, strikes[0].lat], [1785943095000, 11.4935, 58.1638])
  assert.ok(strikes.every((s, i) => i === 0 || strikes[i - 1].ms <= s.ms))
  assert.deepEqual(M.parseLightning(fixture("yr-lightning.json"), reference)[5].shape, strikes[5].shape)
  // No strikes is a valid answer; anything else unreadable is not.
  assert.deepEqual(M.parseLightning('{"historicalData":"[]","status":{"code":"Ok"}}'), [])
  assert.equal(M.parseLightning("<html>"), null)
  assert.equal(M.parseLightning('{"historicalData":"oops"}'), null)
  // Extra fields per event are ignored; broken events are skipped.
  assert.equal(M.parseLightning('{"historicalData":"[[1785943095,12,58,4,5],[\\"x\\",2,3]]"}', reference).length, 1)
})

test("lightning bolt: ends at the strike, above it, sometimes forked", () => {
  let forked = 0
  for (let seed = 1; seed <= 400; seed++) {
    const b = M.lightningShape(seed * 7919)
    assert.deepEqual(b.main[b.main.length - 1], [0, 0])
    assert.equal(b.main.length, 9)
    const top = b.main[0]
    assert.ok(top[1] <= -13 && top[1] >= -22 && Math.abs(top[0]) <= 4)
    assert.ok(b.branches.length <= 2)
    for (const branch of b.branches) assert.ok(b.main.some((p) => p[0] === branch[0][0] && p[1] === branch[0][1]))
    if (b.branches.length) forked++
  }
  assert.ok(forked > 120 && forked < 280, String(forked))
})

test("lightning moment: frame time, then the latest data, none ahead", () => {
  const now = 1000 * 60000
  assert.equal(M.lightningMoment(now - 5 * 60000, now, now + 3 * 60000), now - 5 * 60000)
  assert.equal(M.lightningMoment(now, now, now + 3 * 60000), now + 3 * 60000)
  assert.equal(M.lightningMoment(now, now, 0), now)
  assert.equal(M.lightningMoment(now + 5 * 60000, now, now + 3 * 60000), null)
})

test("lightning points: in view pixels, like the location marker", () => {
  const view = M.mapView(2, 57.93, 12.53, W, H)
  const strikes = [{ ms: 2, lat: 57.93, lon: 12.53, shape: null }, { ms: 1, lat: 40, lon: 12.53, shape: null }]
  const points = M.lightningPoints(strikes, view, W, H, 30)
  assert.equal(points.length, 1)
  assert.ok(Math.abs(points[0].x - view.markerX) < 1e-9 && Math.abs(points[0].y - view.markerY) < 1e-9)
  assert.deepEqual(M.lightningPoints(strikes, null, W, H, 30), [])
})

test("radar coverage: the latest observation, or the newest assembled frame", () => {
  const frames = [0, 1, 2, 3, 4].map((t) => ({ timeMs: t }))
  assert.equal(M.radarCoverageIndex({ frames, nowIndex: 3 }), 3)
  assert.equal(M.radarCoverageIndex({ frames, nowIndex: 3, ready: 2 }), 1)
  assert.equal(M.radarCoverageIndex({ frames, nowIndex: 3, ready: 4 }), 3)
  assert.equal(M.radarCoverageIndex({ frames, nowIndex: -1 }), 0)
})

test("lightning bolts: new and after-image, thinned newest first", () => {
  const m = 100 * 60000
  const at = (x, y, minutesAgo) => ({ x, y, ms: m - minutesAgo * 60000 })
  const points = [at(0, 0, 12), at(50, 50, 7), at(55, 55, 6), at(0, 0, 2), at(5, 5, 1), at(100, 0, 0), at(0, 0, -1)]
  const bolts = M.lightningBolts(points, m)
  // Newest first: (100,0), (5,5); (0,0) at 2 min is within 10 px of (5,5).
  assert.deepEqual(bolts.fresh.map((p) => [p.x, p.y]), [[100, 0], [5, 5]])
  // 5–10 min: (55,55) then (50,50), which is too close to it. 12 min: none.
  assert.deepEqual(bolts.after.map((p) => [p.x, p.y]), [[55, 55]])
  assert.deepEqual(M.lightningBolts([], m), { fresh: [], after: [] })
})

test("favourites: parsed, keyed by coordinates, capped", () => {
  const text = JSON.stringify([
    { name: "Alingsås", description: "Västra Götaland, Sverige", latitude: 57.93033, longitude: 12.53345, elevation: 58 },
    { name: "Alingsås again", latitude: 57.93034, longitude: 12.53346 },  // same place, rounded
    { name: "", latitude: 1, longitude: 2 },
    { name: "Nowhere" },
    { name: " Göteborg ", latitude: "57.70716", longitude: "11.96679" }
  ])
  const favs = M.parseFavorites(text)
  assert.deepEqual(favs.map((f) => f.name), ["Alingsås", "Göteborg"])
  assert.deepEqual(favs[1], { name: "Göteborg", description: "", latitude: 57.70716, longitude: 11.96679, elevation: null })
  assert.deepEqual(M.parseFavorites("oops"), [])
  const many = Array.from({ length: 12 }, (_, i) => ({ name: "P" + i, latitude: 60 + i, longitude: 10 }))
  assert.equal(M.parseFavorites(JSON.stringify(many)).length, M.FAVORITES_MAX)
})

test("favourites: toggle, remove, rows and stepping", () => {
  const a = { name: "Alingsås", latitude: 57.9303, longitude: 12.5335 }
  const g = { name: "Göteborg", description: "Västra Götaland, Sverige", latitude: 57.7072, longitude: 11.9668, elevation: 12 }
  const b = { name: "Borås", latitude: 57.721, longitude: 12.9401 }
  let favs = M.toggleFavorite([], a)
  favs = M.toggleFavorite(favs, g)
  assert.deepEqual(favs.map((f) => f.name), ["Alingsås", "Göteborg"])
  assert.equal(favs[1].elevation, 12)
  assert.ok(M.isFavorite(favs, { name: "renamed", latitude: 57.93031, longitude: 12.53349 }))
  assert.deepEqual(M.toggleFavorite(favs, a).map((f) => f.name), ["Göteborg"])
  assert.deepEqual(M.removeFavorite(favs, M.placeKey(g)).map((f) => f.name), ["Alingsås"])
  assert.deepEqual(M.toggleFavorite(favs, { name: "No place" }), favs)
  const full = Array.from({ length: M.FAVORITES_MAX }, (_, i) => ({ name: "P" + i, latitude: 60 + i, longitude: 10 }))
  assert.equal(M.toggleFavorite(full, a), full)
  // Rows: the current place marked.
  const rows = M.favoriteRows(favs, a)
  assert.deepEqual(rows.map((r) => r.current), [true, false])
  assert.equal(rows[1].placeKey, M.placeKey(g))
  assert.notEqual(rows[0].key, rows[1].key)
  // Stepping wraps; from a place that isn't a favourite, the first one.
  const three = favs.concat([b])
  assert.equal(M.stepFavorite(three, a, 1).name, "Göteborg")
  assert.equal(M.stepFavorite(three, a, -1).name, "Borås")
  assert.equal(M.stepFavorite(three, b, 1).name, "Alingsås")
  assert.equal(M.stepFavorite(three, { name: "X", latitude: 1, longitude: 1 }, 1).name, "Alingsås")
  assert.equal(M.stepFavorite([a], a, 1), null)
  assert.equal(M.stepFavorite([], a, 1), null)
})

// The User-Agent (MET's terms) carries the manifest's id and version; the
// plugin id is also a constant (it names the cache before the manifest
// arrives), so it must match.
test("user agent and id come from the manifest", () => {
  const manifest = JSON.parse(repoFile("manifest.json"))
  assert.equal(M.PLUGIN_ID, manifest.id)
  assert.equal(M.userAgent(manifest), manifest.id + "/" + manifest.version + " github.com/nameproof/nordic-weather")
  assert.ok(M.userAgent(null).startsWith(manifest.id + "/dev "))
})

test("requests are throttled per service", () => {
  for (const kind of ["forecast", "nowcast", "sun", "moon"]) assert.equal(M.requestService(kind), "met")
  for (const kind of ["yrObs", "yrNow", "lightning"]) assert.equal(M.requestService(kind), "yr")
})

test("radar is shown only while our copy is recent and not awaiting a refresh", () => {
  const now = Date.parse("2026-09-29T08:30:00Z")
  const radar = { nowIndex: 1, frames: [{ timeMs: now - 3000000 }, { timeMs: now - 2700000 }, { timeMs: now + 300000 }] }
  const min = 60000
  assert.equal(M.radarUsable(radar, now, false, now - 5 * min), true)
  assert.equal(M.radarUsable(radar, now, false, now - 30 * min), true)
  // Last night's copy after a sleep, or offline for long: not shown.
  assert.equal(M.radarUsable(radar, now, false, now - 31 * min), false)
  assert.equal(M.radarUsable(radar, now, false, now - 600 * min), false)
  assert.equal(M.radarUsable(radar, now, false, NaN), false)
  // yr.no running late (newest observation 45 min old) but just fetched: shown.
  assert.equal(M.radarUsable(radar, now, false, now - min), true)
  // Waiting for the refresh started on opening: nothing yet.
  assert.equal(M.radarUsable(radar, now, true, now), false)
  assert.equal(M.radarUsable({ frames: [], nowIndex: -1 }, now, false, now), false)
  assert.equal(M.radarUsable(null, now, false, now), false)
})

test("radar delay note: only when yr.no's newest observation is late", () => {
  const now = Date.parse("2026-09-29T11:57:00Z")
  assert.equal(M.radarDelayNote(now - 10 * 60000, now, "sv"), "")
  assert.equal(M.radarDelayNote(Date.parse("2026-09-29T11:15:00Z"), now, "sv"), "Radar från 13:15")
  assert.equal(M.radarDelayNote(Date.parse("2026-09-29T11:15:00Z"), now, "en"), "Radar from 13:15")
  assert.equal(M.radarDelayNote(0, now, "sv"), "")
})

test("place search: duplicate results are dropped (list keys must be unique)", () => {
  const r = { name: "Göteborg", latitude: 57.70716, longitude: 11.96679, admin1: "Västra Götaland", country: "Sverige" }
  const out = M.parseGeocodingResults(JSON.stringify({ results: [r, r, Object.assign({}, r, { latitude: 57.8 })] }))
  assert.equal(out.length, 2)
  assert.equal(new Set(out.map((x) => x.key)).size, 2)
})

test("radar gap note: only when frames are missing from the loop", () => {
  const at = (minutes) => minutes.map((m) => ({ timeMs: m * 60000 }))
  assert.equal(M.radarGapNote(at([0, 5, 10, 15]), "en"), "")
  // yr.no's outage: 13:15 → 13:55 with nothing between.
  assert.equal(M.radarGapNote(at([0, 5, 10, 50, 55]), "en"), "Gaps in yr.no's radar: expect time jumps between frames")
  assert.equal(M.radarGapNote(at([0, 5, 10, 50]), "sv"), "Luckor i yr.no:s radar – tiden kan hoppa mellan bilder")
  assert.equal(M.radarGapNote([], "en"), "")
})

test("hero sky: colour follows the weather, the glyph is equally faint in every theme", () => {
  assert.equal(M.skyColor("clearsky_night"), "#4b5fc4")
  assert.equal(M.skyColor("clearsky_day"), "#f2a541")
  assert.equal(M.skyColor("fair_polartwilight"), "#f2a541")
  assert.equal(M.skyColor("partlycloudy_night"), "#5b6699")
  assert.equal(M.skyColor("cloudy"), "#8a93a6")
  assert.equal(M.skyColor("lightrain"), "#3f86b8")
  assert.equal(M.skyColor("heavysnowshowers_day"), "#a9c7e8")
  assert.equal(M.skyColor("rainandthunder"), "#6a5aa8")
  assert.equal(M.skyColor(""), "#8a93a6")
  assert.match(M.buildCurrent(alingsas, null, NOW, "sv").sky, /^#[0-9a-f]{6}$/)
  const rgb = (hex) => ({ r: parseInt(hex.slice(1, 3), 16) / 255, g: parseInt(hex.slice(3, 5), 16) / 255, b: parseInt(hex.slice(5, 7), 16) / 255 })
  const alpha = (fg, bg) => M.faintGlyphAlpha(rgb(fg), rgb(bg))
  assert.ok(Math.abs(alpha("#fafcfb", "#0c0b0c") - 0.073) < 0.002)   // Last Horizon
  assert.ok(alpha("#9fa7c8", "#020408") > alpha("#fafcfb", "#0c0b0c")) // softer contrast: stronger
  assert.equal(alpha("#808080", "#808080"), 0.16)                      // no contrast: the cap
})
