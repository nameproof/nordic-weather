pragma ComponentBehavior: Bound
import QtQuick
import Quickshell
import Quickshell.Io
import Quickshell.Networking
import qs.Commons
import "Model.js" as Model

// The one data source behind the weather pill and panel. Omarchy mounts a
// service once, however many monitors (and so bar widgets and panels) there
// are, following Quickshell's guidance to keep processes and timers out of
// per-screen components: widgets and panels only present what is here.
// Model.js holds the pure logic.
//
// Panels report what they show (open, radar open, map size) with
// updateViewer(); the radar only downloads while some panel shows it.
Scope {
  id: root

  // Injected by the Omarchy shell: a scoped API (summon/hide/toggle for this
  // plugin) and our manifest.
  property var shell: null
  property var manifest: null
  readonly property string userAgent: Model.userAgent(manifest)

  readonly property string pluginId: Model.PLUGIN_ID

  Component.onCompleted: console.log("nordic-weather: service started")

  // ---------------------------------------------------------------- settings

  // Omarchy's display language when one is chosen there (Setup > Language;
  // Omarchy's I18n reads and watches the file, so a switch shows at once),
  // else the system locale's (Model.chooseLang). The raw file text, not
  // I18n.language, which is "en" when none is chosen.
  readonly property string lang: Model.chooseLang(fileText(I18n.languageFile), Qt.locale().name)

  // A watched file's text: a `text` property on a WatchedFile (Omarchy 4.6
  // and later), FileView's text() before that.
  function fileText(file) {
    return typeof file.text === "function" ? file.text() : file.text
  }
  readonly property var t: Model.strings(lang)
  onLangChanged: rebuild()

  // From the bar entry in shell.json (BarWidget passes them on).
  property int hourStep: 3
  property int hourlyDays: 3
  property int longRangeDays: 10
  onHourStepChanged: rebuild()
  onHourlyDaysChanged: rebuild()
  onLongRangeDaysChanged: rebuild()

  function setDisplaySettings(settings) {
    var s = settings || {}
    var step = parseInt(s.hourStep, 10)
    var days = parseInt(s.hourlyDays, 10)
    var range = parseInt(s.longRangeDays, 10)
    hourStep = isNaN(step) ? 3 : Math.max(1, Math.min(6, step))
    hourlyDays = isNaN(days) ? 3 : Math.max(1, Math.min(3, days))
    longRangeDays = isNaN(range) ? 10 : Math.max(0, Math.min(10, range))
  }

  readonly property string cacheDir: (Quickshell.env("XDG_CACHE_HOME") || (Quickshell.env("HOME") + "/.cache"))
    + "/" + Model.PLUGIN_ID
  readonly property string tilesDir: cacheDir + "/tiles"

  // ---------------------------------------------------------------- viewers

  // What the panels show, by panel: { open, radarOpen, width, height }.
  property var viewers: ({})
  readonly property bool anyOpen: {
    for (const k in viewers) if (viewers[k].open) return true
    return false
  }
  // The panel showing the radar (at most one popout is open at a time).
  readonly property var radarViewer: {
    for (const k in viewers) if (viewers[k].open && viewers[k].radarOpen) return viewers[k]
    return null
  }

  function updateViewer(id, state) {
    var next = Object.assign({}, viewers)
    next[id] = state
    viewers = next
  }

  function removeViewer(id) {
    if (!(id in viewers)) return
    var next = Object.assign({}, viewers)
    delete next[id]
    viewers = next
  }

  // The pointer is on a bar widget, so its panel may open next: check what
  // opening would (the nowcast at the open cadence), so a fresh value is
  // often in before the click.
  function prepareOpen() {
    if (!anyOpen) maybeFetch(false, true)
  }

  // The pointer is on the panel's Radar button: refresh only the two small
  // index JSONs ahead of the click (no tiles or composition).
  function prepareRadar() {
    if (!Model.hasCoordinates(location) || !cacheLoaded || offline || yrRadarActive) return
    var now = Date.now()
    if (now < backoffUntil.yr) return
    startFetch(yrObsProc, "yrObs", Model.YR_RADAR_OBS_INDEX, isDue("yrObs", Model.YR_RADAR_OBS_INDEX, now))
    startFetch(yrNowProc, "yrNow", Model.YR_RADAR_NOWCAST_INDEX, isDue("yrNow", Model.YR_RADAR_NOWCAST_INDEX, now))
  }

  onAnyOpenChanged: if (anyOpen) {
    openedMs = Date.now()
    readLocation()
    rebuild()
    Qt.callLater(maybeFetch, false)
  }

  // ---------------------------------------------------------------- state

  // Shared with the built-in widget and omarchy-weather-location.
  property var location: ({ name: "", latitude: null, longitude: null })
  readonly property bool hasLocation: Model.hasCoordinates(location)

  // { forecast, nowcast, sun, moon, yrObs, yrNow: cache entries (see
  //   Model.isFresh), elevations: { "lat,lon": metres }, prefs: { mapStep } }
  property var cache: ({})
  property bool cacheLoaded: false
  property bool cacheReady: false

  property var view: Model.buildView({ lang: root.lang, nowMs: Date.now(), location: root.location })
  property bool stale: false
  property string lastError: ""

  // Spread refreshes out after each Expires (MET asks for no synchronised
  // traffic). Fixed per session so it doesn't drift per tick.
  readonly property int refreshJitterMs: Model.jitterMs()
  // After a 429, requests to that service ("met" or "yr", Model.requestService)
  // pause until this time.
  property var backoffUntil: ({ met: 0, yr: 0, smhi: 0, fmi: 0 })
  property var failures: ({})

  // Parsed bodies, reused until the cached body changes.
  property var parsedMemo: ({})

  // Network state from NetworkManager (Quickshell.Networking; Omarchy's own
  // network widget uses it too). Offline, requests are skipped rather than
  // failed, so the back-off doesn't grow; when the connection comes back,
  // everything due is fetched at once instead of after the back-off.
  // Without NetworkManager this stays Unknown and nothing changes.
  readonly property int connectivity: Networking.connectivity
  readonly property bool offline: connectivity === NetworkConnectivity.None
    || connectivity === NetworkConnectivity.Limited || connectivity === NetworkConnectivity.Portal
  onConnectivityChanged: {
    console.log("nordic-weather: connectivity " + connectivity)
    if (connectivity === NetworkConnectivity.None || connectivity === NetworkConnectivity.Limited
        || connectivity === NetworkConnectivity.Portal) {
      if (yrRadarProc.running && yrRadarProc.allowNetwork) cancelYrDownload()
    } else if (connectivity === NetworkConnectivity.Full) {
      failures = ({})
      yrDiskScannedKey = ""
      // Later: `offline` (derived from connectivity) may not have caught up
      // yet in this handler, and would skip the fetch (e.g. after a wake).
      Qt.callLater(maybeFetch, false)
      // A new network may be somewhere else.
      Qt.callLater(detectLocation)
    }
  }

  onLocationChanged: {
    rebuild()
    maybeFetch(false)
  }

  function locationForRequests() {
    var key = Model.roundCoord(location.latitude) + "," + Model.roundCoord(location.longitude)
    var elevations = cache.elevations || {}
    return {
      name: location.name,
      latitude: location.latitude,
      longitude: location.longitude,
      elevation: typeof elevations[key] === "number" ? elevations[key] : null
    }
  }

  // Both read `location` itself rather than hasLocation: they run from
  // onLocationChanged, where that derived value may not have caught up.
  function requestUrls() {
    if (!Model.hasCoordinates(location)) return null
    var loc = locationForRequests()
    var now = Date.now()
    return {
      forecast: Model.forecastUrl(loc),
      nowcast: Model.nowcastUrl(loc),
      sun: Model.sunUrl(loc, now),
      moon: Model.moonUrl(loc, now)
    }
  }

  function parsedFor(kind, url) {
    var entry = cache[kind]
    if (!entry || entry.key !== url || !entry.body) return null
    var memo = parsedMemo[kind]
    if (memo && memo.key === url && memo.body === entry.body) return memo.value
    var value = kind === "sun" ? Model.parseSun(entry.body, entry.fetchedMs)
      : kind === "moon" ? Model.parseMoon(entry.body, entry.fetchedMs)
      : Model.parseTimeseries(entry.body)
    var next = Object.assign({}, parsedMemo)
    next[kind] = { key: url, body: entry.body, value: value }
    parsedMemo = next
    return value
  }

  function rebuild() {
    var urls = requestUrls()
    var now = Date.now()
    var forecast = urls ? parsedFor("forecast", urls.forecast) : null
    // While a new place's forecast loads, keep showing the previous view
    // (the search field stays open with a spinner) rather than flashing empty;
    // only the warnings follow the new place at once.
    if (urls && !forecast && forecastProc.running && view.ready) {
      view = Object.assign({}, view, { warnings: Model.buildWarnings(warningInput(), now, lang) })
      return
    }

    view = Model.buildView({
      forecast: forecast,
      nowcast: urls ? parsedFor("nowcast", urls.nowcast) : null,
      sun: urls ? parsedFor("sun", urls.sun) : null,
      moon: urls ? parsedFor("moon", urls.moon) : null,
      location: location,
      warnings: warningInput(),
      lang: lang,
      nowMs: now,
      settings: { hourStep: hourStep, hourlyDays: hourlyDays, longRangeDays: longRangeDays }
    })
    var entry = cache.forecast
    stale = !!entry && !!urls && entry.key === urls.forecast && now > entry.expiresMs + 60 * 60000
  }

  // ---------------------------------------------------------------- fetching

  // Cached responses; lightning lives in memory (see lightningEntry).
  function entryFor(kind) {
    return kind === "lightning" ? lightningEntry : cache[kind]
  }

  // openSoon: a panel is about to open (prepareOpen).
  function isDue(kind, url, now, openSoon) {
    var entry = entryFor(kind)
    var failure = failures[kind]
    if (failure && failure.key === url && now < failure.nextMs) return false
    if (!entry || entry.key !== url) return true
    // Sun and moon are keyed by date; one fetch per day is plenty.
    if (kind === "sun" || kind === "moon") return false
    // Nowcast keeps the bar's "now" fresh: every 15 min in the background,
    // as often as Expires allows (~5 min) while a panel is open or about to
    // be. The
    // minimum gaps also guard against an Expires that is already in the
    // past on arrival (seen from MET's cache), which would otherwise mean a
    // request on every tick.
    if (kind === "nowcast")
      return now >= Math.max(entry.expiresMs, entry.fetchedMs
        + (anyOpen || openSoon ? 2 * 60000 : Model.NOWCAST_BACKGROUND_MS))
    // Radar indexes and lightning: only polled while the radar is on screen.
    if (kind === "yrObs" || kind === "yrNow")
      return now >= Math.max(entry.expiresMs, entry.fetchedMs + 2 * 60000)
    if (kind === "lightning")
      return now >= Math.max(entry.expiresMs, entry.fetchedMs + 60000)
    return now >= Math.max(entry.expiresMs + refreshJitterMs, entry.fetchedMs + 5 * 60000)
  }

  // force: middle click / IPC refresh. Skips the Expires wait, but still
  // sends If-Modified-Since, so an unchanged forecast costs a 304.
  // openSoon: from prepareOpen (the nowcast at the open cadence).
  function maybeFetch(force, openSoon) {
    maybeFetchWarnings(force)
    if (!Model.hasCoordinates(location) || !cacheLoaded || offline) return
    var now = Date.now()
    var urls = requestUrls()
    if (now >= backoffUntil.met) {
      startFetch(forecastProc, "forecast", urls.forecast, force || isDue("forecast", urls.forecast, now))
      startFetch(sunProc, "sun", urls.sun, isDue("sun", urls.sun, now))
      startFetch(moonProc, "moon", urls.moon, isDue("moon", urls.moon, now))
      // A cached 422 (outside radar coverage) has an empty body; forcing won't change that.
      const nowcastCovered = !cache.nowcast || cache.nowcast.key !== urls.nowcast || cache.nowcast.body !== ""
      startFetch(nowcastProc, "nowcast", urls.nowcast, (force && nowcastCovered) || isDue("nowcast", urls.nowcast, now, openSoon === true))
    }
    if (yrRadarActive && now >= backoffUntil.yr) {
      startFetch(yrObsProc, "yrObs", Model.YR_RADAR_OBS_INDEX, force || isDue("yrObs", Model.YR_RADAR_OBS_INDEX, now))
      startFetch(yrNowProc, "yrNow", Model.YR_RADAR_NOWCAST_INDEX, force || isDue("yrNow", Model.YR_RADAR_NOWCAST_INDEX, now))
      startFetch(lightningProc, "lightning", Model.YR_LIGHTNING_URL, force || isDue("lightning", Model.YR_LIGHTNING_URL, now))
    }
    if (yrRadarActive) maybeDownloadYrTiles()
  }

  function startFetch(proc, kind, url, due) {
    if (!due || proc.running) return
    var entry = entryFor(kind)
    var lastModified = entry && entry.key === url ? entry.lastModified : ""
    proc.url = url
    proc.didStart = false
    proc.command = Model.curlCommand(url, lastModified, kind === "forecast" ? 15 : 10, userAgent)
    proc.running = true
  }

  function refresh(force) {
    failures = ({})
    maybeFetch(force === true)
  }

  function recordFailure(kind, url, message) {
    var next = Object.assign({}, failures)
    var previous = next[kind] && next[kind].key === url ? next[kind].count : 0
    var count = previous + 1
    // 15 s, 30 s, 60 s … capped at 15 min; the tick picks it up again.
    next[kind] = { key: url, count: count, nextMs: Date.now() + Math.min(15 * 60000, 15000 * Math.pow(2, count - 1)) }
    failures = next
    if (kind === "forecast") lastError = message
  }

  function handleResponse(kind, url, raw) {
    if (kind.indexOf("warn") === 0) return handleWarningResponse(kind, url, raw)
    var now = Date.now()
    var response = Model.parseHttpResponse(raw)
    var urls = requestUrls()
    var current = urls && urls[kind] === url

    console.log("nordic-weather: " + kind + " HTTP " + (response.status || "failed")
      + (response.headers.expires ? ", expires " + response.headers.expires : ""))
    if (response.status === 203)
      console.warn("nordic-weather: " + kind + " API version is deprecated: " + url)
    if (response.status === 200 || response.status === 203 || response.status === 304) {
      let parsedBody = null
      if (response.status !== 304) {
        if (kind === "forecast" || kind === "nowcast") parsedBody = Model.parseTimeseries(response.body)
        else if (kind === "sun") parsedBody = Model.parseSun(response.body, now)
        else if (kind === "moon") parsedBody = Model.parseMoon(response.body, now)
        else if (kind === "yrObs" || kind === "yrNow") parsedBody = Model.parseTileIndex(response.body, now)
        else if (kind === "lightning") parsedBody = Model.parseLightning(response.body, now)
      }
      // Checked before anything is stored: what is cached stays usable.
      const unreadable = response.status !== 304 && (parsedBody === null
        || ((kind === "yrObs" || kind === "yrNow") && !parsedBody.length)
        || ((kind === "forecast" || kind === "nowcast") && !Model.usableTimeseries(kind, parsedBody, now)))
      const fallbackTtl = kind === "yrObs" || kind === "yrNow" || kind === "lightning" ? 60000
        : kind === "nowcast" ? 5 * 60000 : kind === "forecast" ? 30 * 60000 : 24 * 3600000
      const entry = unreadable ? null : Model.cacheEntryFromResponse(entryFor(kind), url, response, now, fallbackTtl)
      if (unreadable) {
        recordFailure(kind, url, "unreadable response")
      } else if (!entry) {
        recordFailure(kind, url, "304 without a stored response")
      } else {
        if (kind === "lightning") {
          entry.strikes = response.status === 304 ? lightningStrikes : parsedBody
          lightningEntry = entry
        } else setCacheEntry(kind, entry)
        const cleared = Object.assign({}, failures)
        delete cleared[kind]
        failures = cleared
        if (kind === "forecast") lastError = ""
      }
    } else if (response.status === 422 && kind === "nowcast") {
      // Outside the Nordic radar area: remember that for a day.
      setCacheEntry(kind, { key: url, body: "", lastModified: "", expiresMs: now + 24 * 3600000, fetchedMs: now })
    } else if (response.status === 429) {
      const service = Model.requestService(kind)
      console.warn("nordic-weather: throttled by " + service + " (429), pausing its requests for 10 min")
      const next = Object.assign({}, backoffUntil)
      next[service] = now + 10 * 60000
      backoffUntil = next
      if (service === "yr" && yrRadarProc.running && yrRadarProc.allowNetwork) cancelYrDownload()
      recordFailure(kind, url, "HTTP 429")
    } else {
      if (response.status === 403) console.warn("nordic-weather: 403 Forbidden for " + url)
      recordFailure(kind, url, response.status ? "HTTP " + response.status : "network error")
    }

    if (kind === "forecast" && current) {
      forecastAnswered = url
      finishSavingLocation()
    }
    // The location moved on while this request was out, which held off
    // the request for the new one: ask for it now.
    if (urls && urls[kind] !== undefined && !current) Qt.callLater(maybeFetch, false)
    // An awaited radar index is answered only once it is stored: ended
    // earlier, the radar would briefly count as usable with the old index
    // and start loading from it.
    if ((kind === "yrObs" || kind === "yrNow") && yrAwaiting[kind]) {
      const awaiting = Object.assign({}, yrAwaiting)
      awaiting[kind] = false
      yrClockMs = now
      yrAwaiting = awaiting
    }
    rebuild()
  }

  function setCacheEntry(kind, entry) {
    var next = Object.assign({}, cache)
    next[kind] = entry
    cache = next
    writeCache()
  }

  function setPref(name, value) {
    var next = Object.assign({}, cache)
    var prefs = Object.assign({}, cache.prefs || {})
    prefs[name] = value
    next.prefs = prefs
    cache = next
    writeCache()
  }

  function writeCache() {
    if (!cacheLoaded || !cacheReady) return
    cacheFile.save(Model.cacheText(cache, Model.CACHE_FILE_MAX_BYTES))
  }


  // ---------------------------------------------------------------- warnings

  // Yellow/orange/red weather warnings for the location (Model.js, "weather
  // warnings"). Only the panel shows them, so they are checked only while
  // one is open (warnDue for how often); nothing in the background or at
  // startup.
  // Each check is conditional (ETag / Last-Modified), so an unchanged feed
  // costs a 304. The parsed sources and their validators live in
  // warnings.json, written only when a source changes; when each was last
  // checked is kept in memory, so the first opening after a restart checks.

  // Country outlines for picking the provider (map/countries.json, static).
  property var countryOutlines: null
  FileView {
    path: decodeURIComponent(String(Qt.resolvedUrl("map/countries.json")).replace(/^file:\/\//, ""))
    printErrors: false
    onLoaded: {
      root.countryOutlines = Model.parseJson(text())
      root.rebuild()
      Qt.callLater(root.maybeFetch, false)
    }
  }

  // { smhi|met|fmi: { key, etag, lastModified, warnings, ids? } } (Model.parseWarningStore)
  property var warnStore: ({})
  property bool warnStoreLoaded: false
  // By request kind: { key, ms, expiresMs } of the last answered check.
  property var warnChecked: ({})
  property double openedMs: 0
  // FMI's RSS answer while its Atom feed is fetched: { key, etag, lastModified, ids }.
  property var fmiPending: null
  property var warnRouteMemo: ({ key: "", providers: [] })

  // Providers ("smhi", "met", "fmi") for the location: usually one.
  function warningProviders() {
    if (!countryOutlines || !Model.hasCoordinates(location)) return []
    var key = Model.roundCoord(location.latitude) + "," + Model.roundCoord(location.longitude)
    if (warnRouteMemo.key !== key) {
      const countries = Model.warningCountries(countryOutlines, Number(location.latitude), Number(location.longitude))
      warnRouteMemo = { key: key, providers: countries.map(function(c) { return Model.WARNING_PROVIDERS[c] }) }
    }
    return warnRouteMemo.providers
  }

  function metWarningsUrl() {
    return Model.metAlertsUrl(locationForRequests(), lang)
  }

  // For Model.buildWarnings; MET's answer only when it is for this point and language.
  function warningInput() {
    if (!Model.hasCoordinates(location)) return null
    var providers = warningProviders()
    var sources = {}
    for (let i = 0; i < providers.length; i++) {
      const stored = warnStore[providers[i]]
      if (stored && (providers[i] !== "met" || stored.key === metWarningsUrl())) sources[providers[i]] = stored
    }
    return { sources: sources, providers: providers, latitude: location.latitude, longitude: location.longitude }
  }

  // SMHI's terms allow at most 5 minutes between a warning being published
  // and shown: on opening when the last check is 3+ min old, then every 3
  // min while open, whatever Expires says (the minute tick and the request
  // stay within 5). The others: on opening when 10+ min old, then every 15.
  function warnDue(kind, url, now, force) {
    var failure = failures[kind]
    if (failure && failure.key === url && now < failure.nextMs) return false
    var checked = warnChecked[kind]
    if (force || !checked || checked.key !== url) return true
    if (kind === "warnSmhi") return now >= checked.ms + 3 * 60000
    var gap = now - openedMs < 2 * 60000 ? 10 * 60000 : 15 * 60000
    return now >= Math.max(checked.expiresMs, checked.ms + gap)
  }

  function maybeFetchWarnings(force) {
    if (!anyOpen || !warnStoreLoaded || offline || !Model.hasCoordinates(location)) return
    var now = Date.now()
    var providers = warningProviders()
    if (providers.indexOf("smhi") >= 0 && now >= backoffUntil.smhi)
      startWarnFetch(warnSmhiProc, "warnSmhi", Model.SMHI_WARNINGS_URL, warnDue("warnSmhi", Model.SMHI_WARNINGS_URL, now, force))
    if (providers.indexOf("met") >= 0 && now >= backoffUntil.met) {
      const metUrl = metWarningsUrl()
      startWarnFetch(warnMetProc, "warnMet", metUrl, warnDue("warnMet", metUrl, now, force))
    }
    if (providers.indexOf("fmi") >= 0 && now >= backoffUntil.fmi && !fmiPending && !warnFmiAtomProc.running)
      startWarnFetch(warnFmiRssProc, "warnFmiRss", Model.FMI_RSS_URL, warnDue("warnFmiRss", Model.FMI_RSS_URL, now, force))
  }

  function warnProvider(kind) {
    return kind === "warnSmhi" ? "smhi" : kind === "warnMet" ? "met" : "fmi"
  }

  // Validators only for the request the stored source came from; the Atom
  // feed goes unconditionally (it is only asked for when the RSS changed).
  function startWarnFetch(proc, kind, url, due) {
    if (!due || proc.running) return
    var stored = warnStore[warnProvider(kind)]
    var same = kind !== "warnFmiAtom" && stored && stored.key === url
    proc.url = url
    proc.didStart = false
    proc.command = Model.curlCommand(url, same ? stored.lastModified : "", kind === "warnFmiAtom" ? 30 : 10,
                                     userAgent, same ? stored.etag : "")
    proc.running = true
  }

  function markWarnChecked(kind, url, now, response) {
    var next = Object.assign({}, warnChecked)
    var expires = Model.parseHttpDateMs(response.headers.expires)
    next[kind] = { key: url, ms: now, expiresMs: isNaN(expires) ? 0 : Math.min(expires, now + Model.MAX_CACHE_TTL_MS) }
    warnChecked = next
    var cleared = Object.assign({}, failures)
    delete cleared[kind]
    failures = cleared
  }

  // An RSS answer that wasn't followed through: the next chance asks again
  // (after the failure back-off, if one was recorded) rather than waiting
  // out the gap after the previous successful check.
  function forgetWarnCheck(kind) {
    if (!warnChecked[kind]) return
    var next = Object.assign({}, warnChecked)
    delete next[kind]
    warnChecked = next
  }

  // The ETag when there is one, else Last-Modified, verbatim. SMHI's
  // Last-Modified moves on every regeneration, so keeping it next to an
  // ETag would only cause needless writes.
  function warnValidators(response) {
    var etag = response.headers.etag || ""
    return { etag: etag, lastModified: etag ? "" : (response.headers["last-modified"] || "") }
  }

  // The file is rewritten only when the warnings change. New validators
  // alone (MET answers 200 whenever its Last-Modified moved) are kept in
  // memory for the next check; after a restart the stored ones cost at
  // most one full answer.
  function setWarnSource(provider, entry) {
    var old = warnStore[provider]
    if (JSON.stringify(old) === JSON.stringify(entry)) return
    var next = Object.assign({}, warnStore)
    next[provider] = entry
    warnStore = next
    var sameContent = !!old && old.key === entry.key && JSON.stringify(old.warnings) === JSON.stringify(entry.warnings)
      && JSON.stringify(old.ids) === JSON.stringify(entry.ids)
    if (!sameContent) writeWarnStore()
  }

  function writeWarnStore() {
    if (cacheReady) warnFile.save(Model.warningStoreTextWithin(warnStore, Model.WARNINGS_FILE_MAX_BYTES))
  }

  function handleWarningResponse(kind, url, raw) {
    var now = Date.now()
    var response = Model.parseHttpResponse(raw)
    var provider = warnProvider(kind)
    console.log("nordic-weather: " + kind + " HTTP " + (response.status || "failed"))
    if (response.status === 203)
      console.warn("nordic-weather: " + kind + " API version is deprecated: " + url)
    if (response.status === 304 && kind !== "warnFmiAtom") {
      const stored = warnStore[provider]
      const v = warnValidators(response)
      if (!stored || stored.key !== url) {
        recordFailure(kind, url, "304 without a stored response")
      } else {
        if (v.etag && v.etag !== stored.etag) setWarnSource(provider, Object.assign({}, stored, v))
        markWarnChecked(kind, url, now, response)
      }
    } else if (response.status === 200 || response.status === 203) {
      handleWarningBody(kind, url, now, response)
    } else if (kind === "warnFmiAtom") {
      // The RSS check that asked for it counts as failed too, so the pair
      // backs off together instead of re-asking every minute.
      if (fmiPending) recordFailure("warnFmiRss", fmiPending.key, "Atom feed: HTTP " + (response.status || "failed"))
      forgetWarnCheck("warnFmiRss")
      fmiPending = null
      if (response.status === 429) backoffUntil = Object.assign({}, backoffUntil, { fmi: now + 10 * 60000 })
    } else if (response.status === 429) {
      const service = Model.requestService(kind)
      console.warn("nordic-weather: throttled by " + service + " (429), pausing its requests for 10 min")
      const nextBackoff = Object.assign({}, backoffUntil)
      nextBackoff[service] = now + 10 * 60000
      backoffUntil = nextBackoff
      recordFailure(kind, url, "HTTP 429")
    } else {
      recordFailure(kind, url, response.status ? "HTTP " + response.status : "network error")
    }
    rebuild()
    // The location may have moved on while this request was out.
    Qt.callLater(maybeFetch, false)
  }

  // An unreadable body never replaces what is stored.
  function handleWarningBody(kind, url, now, response) {
    var v = warnValidators(response)
    if (kind === "warnSmhi" || kind === "warnMet") {
      const parsed = kind === "warnSmhi" ? Model.parseSmhiWarnings(response.body)
        : Model.parseMetAlerts(response.body, url.indexOf("lang=no") >= 0 ? "nb" : "en")
      if (!parsed) return recordFailure(kind, url, "unreadable response")
      setWarnSource(warnProvider(kind), { key: url, etag: v.etag, lastModified: v.lastModified, warnings: parsed.warnings })
      markWarnChecked(kind, url, now, response)
    } else if (kind === "warnFmiRss") {
      const rss = Model.parseFmiRss(response.body)
      if (!rss) return recordFailure(kind, url, "unreadable response")
      if (!rss.needsAtom) {
        setWarnSource("fmi", { key: url, etag: v.etag, lastModified: v.lastModified, ids: rss.ids, warnings: [] })
        markWarnChecked(kind, url, now, response)
      } else if (!anyOpen || offline || warningProviders().indexOf("fmi") < 0) {
        // Closed, or moved out of Finland, while the RSS was on its way: no
        // Atom download now; the next check in Finland asks again.
        forgetWarnCheck(kind)
        return
      } else {
        fmiPending = { key: url, etag: v.etag, lastModified: v.lastModified, ids: rss.ids, response: response }
        startWarnFetch(warnFmiAtomProc, "warnFmiAtom", Model.FMI_ATOM_URL, true)
      }
    } else if (kind === "warnFmiAtom") {
      const pending = fmiPending
      fmiPending = null
      if (!pending) return
      const atom = Model.parseFmiAtom(response.body)
      if (!atom) {
        forgetWarnCheck("warnFmiRss")
        return recordFailure("warnFmiRss", pending.key, "unreadable Atom feed")
      }
      // The two feeds are published seconds apart: when the Atom feed isn't
      // the publication the RSS listed yet, keep its warnings but not the
      // RSS validators, and look again shortly.
      const inStep = Model.sameFmiIds(pending.ids, atom.ids)
      setWarnSource("fmi", { key: pending.key, etag: inStep ? pending.etag : "", lastModified: inStep ? pending.lastModified : "",
                             ids: atom.ids, warnings: atom.warnings })
      if (inStep) markWarnChecked("warnFmiRss", pending.key, now, pending.response)
      else {
        forgetWarnCheck("warnFmiRss")
        recordFailure("warnFmiRss", pending.key, "FMI feeds out of step")
      }
    }
  }

  // Only this service writes it, so there is nothing to watch. Anything
  // but a file within WARNINGS_FILE_MAX_BYTES starts an empty store.
  BoundedFile {
    id: warnFile
    maxBytes: Model.WARNINGS_FILE_MAX_BYTES
    skipUnchanged: true
    onReadFinished: function(kind, text) {
      if (kind === "file") {
        root.warnStore = Model.parseWarningStore(text)
        root.rebuild()
      }
      root.warnStoreLoaded = true
      root.maybeFetch(false)
    }
  }

  // ---------------------------------------------------------------- location search

  property var locationSuggestions: []
  property bool geocodeSearched: false
  property bool savingLocation: false
  // The last picked place could not be saved; the picker says so.
  property bool locationSaveFailed: false
  property string geocodePendingQuery: ""
  property string geocodeActiveQuery: ""

  // A picked place's forecast has arrived (or failed): panels close the search.
  signal locationSaved()

  // One request at a time; if the query moved on while a request was in
  // flight, the latest query is fetched right after. (Panels debounce typing.)
  function search(text) {
    // A pick being saved holds the picker until it is done.
    if (savingLocation) return
    locationSaveFailed = false
    var query = Model.searchQuery(text)
    if (query.length < 2) {
      clearSearch()
      return
    }
    geocodePendingQuery = query
    if (!geocodeProc.running) startGeocode()
  }

  function clearSearch() {
    geocodePendingQuery = ""
    locationSuggestions = []
    geocodeSearched = false
    savingLocation = false
    locationSaveFailed = false
  }

  function searchBusy() {
    return geocodeProc.running
  }

  function startGeocode() {
    geocodeActiveQuery = geocodePendingQuery
    geocodeProc.command = Model.geocodeCommand(geocodeActiveQuery, root.lang, root.userAgent)
    geocodeProc.running = true
  }

  // The setting to go back to if a pick's save fails: from before the
  // first of picks in a row, then from the last one saved.
  property var prePick: null
  // The forecast URL a response last answered (or failed) for.
  property string forecastAnswered: ""

  function pickSuggestion(suggestion) {
    if (!suggestion) return
    if (prePick === null) prePick = { configured: configuredLocation, setting: locationSetting, location: location }
    savingLocation = true
    locationSaveFailed = false
    if (typeof suggestion.elevation === "number") {
      const next = Object.assign({}, cache)
      const elevations = Object.assign({}, next.elevations || {})
      elevations[Model.roundCoord(suggestion.latitude) + "," + Model.roundCoord(suggestion.longitude)] = suggestion.elevation
      next.elevations = elevations
      cache = next
      writeCache()
    }
    location = { name: suggestion.name, latitude: suggestion.latitude, longitude: suggestion.longitude }
    // Fixed from now, ahead of the file: a running lookup must not land,
    // nor a read of the file from before the pick.
    configuredLocation = location
    locationSetting = "fixed"
    locationEpoch++
    persistLocation(["--set", suggestion.name, suggestion.latitude + "," + suggestion.longitude], location)
  }

  // The shown place's forecast is there to show: cached, answered (or
  // failed) since, or not to be asked for right now (offline, throttled,
  // or backing off after a failure for this URL).
  function forecastSettled() {
    var urls = requestUrls()
    if (!urls || offline) return true
    var now = Date.now()
    if (now < backoffUntil.met) return true
    var failure = failures.forecast
    if (failure && failure.key === urls.forecast && now < failure.nextMs) return true
    return forecastAnswered === urls.forecast || (!!cache.forecast && cache.forecast.key === urls.forecast)
  }

  // Done once the pick is saved and its forecast is settled.
  function finishSavingLocation() {
    if (!savingLocation || locationSaving || !cacheLoaded || !forecastSettled()) return
    clearSearch()
    locationSaved()
  }

  // ---------------------------------------------------------------- favourites

  // Model.parseFavorites; this plugin's own file, next to the shared
  // weather.json.
  readonly property string favoritesPath: Quickshell.env("HOME") + "/.local/state/omarchy/settings/nordic-weather-favorites.json"
  property var favorites: []

  function setFavorites(list) {
    favorites = list
    favoritesFile.save(JSON.stringify(list, null, 2) + "\n")
  }

  // Star or unstar a search result (it keeps its description and elevation).
  function toggleFavorite(place) {
    setFavorites(Model.toggleFavorite(favorites, place))
  }

  function removeFavorite(key) {
    setFavorites(Model.removeFavorite(favorites, key))
  }

  // Next or previous favourite (IPC, for a keybind).
  function stepFavorite(step) {
    var next = Model.stepFavorite(favorites, location, step)
    if (next) pickSuggestion(next)
  }

  // One save at a time; the newest asked for meanwhile follows it. Bounded
  // in time: the CLI writes through a FIFO in the file's place.
  // locationSaving: from a save's start until its end is handled.
  // place: what the save sets, for prePick once it is saved.
  property bool locationSaving: false
  property var locationSaveCode: null
  property var locationSavePlace: null
  property var pendingLocationSave: null
  function persistLocation(args, place) {
    if (locationSaving) {
      pendingLocationSave = { args: args, place: place }
      return
    }
    locationSaving = true
    locationSaveCode = null
    locationSavePlace = place
    locationSaveProc.command = ["timeout", "5", "omarchy-weather-location"].concat(args)
    locationSaveProc.running = true
  }

  // ---------------------------------------------------------------- notification

  function notify() {
    rebuild()
    var note = Model.notification(view)
    if (!note) {
      Util.execArgv(["omarchy-notification-send", hasLocation ? t.fetching : t.noLocation])
      return
    }
    var argv = ["omarchy-notification-send", "-g", note.glyph, note.headline]
    if (note.body) argv.push(note.body)
    Util.execArgv(argv)
  }

  // ---------------------------------------------------------------- radar

  // The radar side panel: yr.no's radar frames on our own base map. Only
  // downloaded and animated while some panel shows it.
  readonly property bool yrRadarActive: radarViewer !== null && hasLocation && cacheReady
  onYrRadarActiveChanged: {
    yrRetry.stop()
    yrRetryCount = 0
    if (!yrRadarActive) {
      cancelYrWork()
      return
    }
    yrPlayhead = { frame: 0, tick: yrPlayhead.tick }
    yrPaused = false
    var now = Date.now()
    yrClockMs = now
    // Index refreshes due now are waited for before anything shows, so a
    // loop from before (minutes or a night ago) never plays first. Decided
    // before any request starts, so nothing loads from the old index.
    var canFetch = !offline && cacheLoaded && now >= backoffUntil.yr
    yrAwaiting = { yrObs: canFetch && yrIndexDue("yrObs", now), yrNow: canFetch && yrIndexDue("yrNow", now) }
    if (yrAwaiting.yrObs || yrAwaiting.yrNow) yrAwaitTimeout.restart()
    if (!yrRadarUsable) dropYrLoops()
    // Later: the map view derived from this panel may not have caught up.
    Qt.callLater(maybeFetch, false)
    Qt.callLater(maybeDownloadYrTiles)
    Qt.callLater(maybeComposeYrFrames)
  }

  function yrIndexDue(kind, now) {
    return isDue(kind, kind === "yrObs" ? Model.YR_RADAR_OBS_INDEX : Model.YR_RADAR_NOWCAST_INDEX, now)
  }

  // Radar index refreshes awaited since the radar opened (see above). A
  // response of any kind ends the wait; so does the timeout, so a hung
  // request can't keep the radar empty.
  property var yrAwaiting: ({ yrObs: false, yrNow: false })
  Timer {
    id: yrAwaitTimeout
    interval: 8000
    onTriggered: root.yrAwaiting = { yrObs: false, yrNow: false }
  }
  // Wall-clock time for the radar's age check (Model.radarUsable), set on
  // opening, when an awaited index arrives and every minute.
  property double yrClockMs: Date.now()
  readonly property bool yrRadarUsable: Model.radarUsable(yrIndex, yrClockMs, yrAwaiting.yrObs || yrAwaiting.yrNow,
                                                            cache.yrObs ? cache.yrObs.fetchedMs : NaN)
  // True when the radar can't load right now (repairs gave up, yr.no is
  // failing or throttling, or repeated tile downloads failed), so the map
  // shows an unavailable message.
  readonly property bool yrRadarUnavailable: yrRadarFailed
    || (!yrRadarUsable && !yrAwaiting.yrObs && !yrAwaiting.yrNow && !yrObsProc.running && !yrNowProc.running
        && (!!failures.yrObs || yrClockMs < backoffUntil.yr))
    || (!yrShownValid && !yrRadarProc.running && !yrFramesProc.running && !frameRemoveProc.running
        && (yrRetryCount >= 3 || (yrRadarKey !== "" && yrDiskScannedKey === yrRadarKey && yrClockMs < backoffUntil.yr)))
  onYrRadarUsableChanged: if (!yrRadarUsable) dropYrLoops()

  // Also forgets what was assembled, so the loops are built again from
  // disk (instant where the frames are there) once the radar is usable:
  // the refreshed index is often the very same frames.
  function dropYrLoops() {
    yrShown = null
    yrPending = null
    yrComposedKey = ""
    yrComposedCount = 0
    yrComposedMaskFile = ""
  }

  // Monotonic generations and cancellation helpers so stale download,
  // compose or repair processes never mutate state for a newer view/key.
  property int yrDownloadGen: 0
  property int yrComposeGen: 0
  property int yrRepairGen: 0
  // Tracks the key whose offline/backoff disk-only scan has completed, so
  // partial caches don't re-scan in a tight loop until state changes.
  property string yrDiskScannedKey: ""
  property double yrLastTilePruneMs: 0
  property double yrLastFramePruneMs: 0
  readonly property int yrPruneIntervalMs: 15 * 60000

  function cancelYrDownload() {
    yrDownloadGen++
    if (yrRadarProc.running) {
      yrRadarProc.cancelled = true
      yrRadarProc.running = false
    }
  }

  function cancelYrCompose() {
    yrComposeGen++
    if (yrFramesProc.running) {
      yrFramesProc.cancelled = true
      yrFramesProc.running = false
    }
  }

  function cancelYrWork() {
    cancelYrDownload()
    cancelYrCompose()
  }

  // Frames of a loop couldn't load: gone from disk (cleaned up) or not
  // decodable. The named frame files are deleted (only composed frames,
  // f_*.png in tilesDir), then the loops built on them dropped and tiles and
  // frames checked again, so they are made anew rather than held or reused.
  // At most three times per radar (yrRadarKey): if a frame still fails,
  // the radar is dropped and not assembled again (yrRadarFailed), so
  // nothing that can't load is held and the next radar shows at once.
  property int yrRepairCount: 0
  property bool yrRadarFailed: false
  function radarImagesFailed(files, key) {
    if (key && key !== yrRadarKey) {
      // An older displayed loop broke while a newer key is loading/pending:
      // drop it and publish any ready replacement instead of deadlocking on
      // !yrImagesReady, without cancelling the newer key's work.
      if (yrShownValid && loopBase(yrShown) === key) {
        yrShown = null
        if (!publishYrLoop(false)) Qt.callLater(maybeComposeYrFrames)
      }
      return
    }
    if (frameRemoveProc.running) return
    if (yrRepairCount >= 3) {
      console.warn("nordic-weather: radar frames still fail to load, waiting for the next radar")
      yrRadarFailed = true
      cancelYrWork()
      dropYrLoops()
      return
    }
    yrRepairCount++
    console.warn("nordic-weather: radar frame images failed to load, making them again (" + yrRepairCount + "/3)")
    cancelYrWork()
    frameRemoveProc.key = yrRadarKey
    frameRemoveProc.gen = ++yrRepairGen
    frameRemoveProc.command = Model.frameRemoveCommand(tilesDir, files)
    frameRemoveProc.running = true
  }
  function frameRemoveEnded() {
    if (frameRemoveProc.running) return
    if (frameRemoveProc.key === yrRadarKey && frameRemoveProc.gen === yrRepairGen) {
      dropYrLoops()
      yrRadarDoneKey = ""
      yrDiskScannedKey = ""
    }
    Qt.callLater(maybeDownloadYrTiles)
    Qt.callLater(maybeComposeYrFrames)
  }
  Process {
    id: frameRemoveProc
    property string key: ""
    property int gen: 0
    onRunningChanged: if (!running) Qt.callLater(root.frameRemoveEnded)
  }

  // ---------------------------------------------------------------- radar: yr.no map

  // Our own base map (map/, from OpenStreetMap) with yr.no's radar tiles on
  // top. The view never leaves the radar coverage (Model.mapView).
  readonly property int mapStep: Model.clampMapStep(cache.prefs ? cache.prefs.mapStep : undefined)

  function zoomMap(delta) {
    var step = Model.clampMapStep(mapStep + delta)
    if (step !== mapStep) setPref("mapStep", step)
  }

  function setMapStep(step) {
    zoomMap(step - mapStep)
  }

  // Place labels come from map/places.json (read once, static).
  property var mapPlaces: null
  FileView {
    path: decodeURIComponent(String(Qt.resolvedUrl("map/places.json")).replace(/^file:\/\//, ""))
    printErrors: false
    onLoaded: {
      root.mapPlaces = Model.parseJson(text())
    }
  }

  // Lightning strikes (yr.no, polled while the radar is open). Kept in
  // memory only: it is short-lived, and the cache file is rewritten on
  // every change.
  property var lightningEntry: null
  readonly property var lightningStrikes: lightningEntry
    ? (lightningEntry.strikes || Model.parseLightning(lightningEntry.body, lightningEntry.fetchedMs) || []) : []
  readonly property double lightningDataMs: lightningEntry ? lightningEntry.fetchedMs : 0
  // The newest radar observation's time: "now" on the map.
  readonly property double yrNowMs: yrDisplay.frames.length && yrDisplay.nowIndex >= 0
    ? yrDisplay.frames[yrDisplay.nowIndex].timeMs : 0

  // The radar indexes as cached, and what may be shown of them: nothing
  // while too old or while their refresh is awaited (yrRadarUsable).
  readonly property var yrIndex: Model.radarFrames(cache.yrObs ? cache.yrObs.body : "", cache.yrNow ? cache.yrNow.body : "", yrClockMs)
  readonly property var yrRadar: yrRadarUsable ? yrIndex : ({ frames: [], nowIndex: -1 })
  // The map's real pixel size, from the panel showing it.
  readonly property int yrMapWidth: radarViewer ? radarViewer.width : 0
  readonly property int yrMapHeight: radarViewer ? radarViewer.height : 0
  readonly property var mapViewState: hasLocation
    ? Model.mapView(mapStep, location.latitude, location.longitude, yrMapWidth, yrMapHeight) : null
  readonly property var yrBaseTiles: mapViewState ? Model.viewTiles(mapViewState, yrMapWidth, yrMapHeight) : []
  readonly property var yrRadarTiles: mapViewState
    ? Model.viewTiles(Model.radarView(mapViewState), yrMapWidth, yrMapHeight) : []
  // Frames stream in playback order over one HTTP/2 session; this many
  // frames (a contiguous prefix) of yrRadarDoneKey are on disk. Emitting
  // every 3 frames avoids stalls on medium links while keeping each compose
  // wave within 4 jobs (3 frames + 1 mask).
  property string yrRadarDoneKey: ""
  property int yrRadarDoneCount: 0
  readonly property int yrFirstBatchFrames: 3
  readonly property int yrStreamStepFrames: 3
  readonly property int yrBatchFrames: 6

  // Animation: 250 ms per 5-minute frame, looping straight from the last
  // forecast frame back to the first. Click the map to pause.
  // Playback position: the frame on screen, and how many steps playback
  // has made. One object, so what derives from both (the image slots
  // below) changes once per step: an image whose source flickered to
  // another frame and back would decode twice, or show nothing meanwhile.
  property var yrPlayhead: ({ frame: 0, tick: 0 })
  readonly property int yrFrame: yrPlayhead.frame
  property bool yrPaused: false

  function togglePause() {
    yrPaused = !yrPaused
  }

  // Scrubbing (the ruler on the map, or , and .): show a frame and pause.
  // Only frames that are downloaded can be shown. A step to the next frame
  // advances the tick as playback does, onto the image already decoded
  // for it.
  function seekFrame(index) {
    var n = Math.min(yrDisplay.frames.length, yrPlayLimit)
    if (n <= 0) return
    var frame = Math.max(0, Math.min(n - 1, index))
    yrPlayhead = { frame: frame, tick: yrPlayhead.tick + (frame === yrPlayhead.frame + 1 ? 1 : 0) }
    yrPaused = true
  }

  function stepFrame(delta) {
    seekFrame(Math.min(yrFrame, yrDisplay.frames.length - 1) + delta)
  }

  // The panel reports when the images for this exact loop and frame are
  // decoded; until then playback holds rather than skipping a frame. A loop
  // that only grew (more of the same frames assembled) keeps its token.
  readonly property string yrPresentationToken: (yrShownValid ? loopBase(yrShown) : "") + "|" + yrPlayhead.frame + "|" + yrPlayhead.tick
  property string yrReadyToken: ""
  property bool yrReadyImages: false
  readonly property bool yrImagesReady: yrReadyToken === yrPresentationToken && yrReadyImages

  function radarImagesPrepared(token, ready) {
    if (token !== yrPresentationToken) return
    yrReadyToken = token
    yrReadyImages = ready
  }

  // Identifies the full tile set: the map view (which tiles) and every
  // frame (Model.radarFrameId). Nothing shows until the first batch of
  // frames is assembled; it then plays from the loop's start (a still of
  // the newest frame first would jump back 1½ h once playback began).
  readonly property string yrRadarKey: yrRadar.frames.length && yrViewKey !== "" && yrRadarTiles.length
    ? yrViewKey + "|" + Model.radarFramesKey(yrRadar.frames) : ""
  // Later, not at once: the key changes while other values derived from
  // the same index (yrRadar, …) may still hold the old ones.
  onYrRadarKeyChanged: {
    yrRetry.stop()
    yrRetryCount = 0
    yrRepairCount = 0
    yrRadarFailed = false
    yrDiskScannedKey = ""
    yrRepairGen++
    if (yrPending && yrPending.base !== yrRadarKey) {
      if (yrComposedKey === yrPending.base) {
        yrComposedKey = ""
        yrComposedCount = 0
        yrComposedMaskFile = ""
      }
      yrPending = null
    }
    cancelYrWork()
    Qt.callLater(maybeDownloadYrTiles)
    Qt.callLater(maybeComposeYrFrames)
  }
  // A batch counts as downloaded only once all its tiles are on disk; until
  // then it is retried with a growing delay, which starts over once frames
  // are assembled (or the radar changes).
  property int yrRetryCount: 0
  Timer {
    id: yrRetry
    interval: Math.min(60000, 5000 * Math.pow(2, Math.max(0, root.yrRetryCount - 1)))
    onTriggered: root.maybeDownloadYrTiles()
  }
  readonly property int yrRadarReadyCount: yrRadarKey !== "" && yrRadarDoneKey === yrRadarKey ? yrRadarDoneCount : 0

  // Published loops are immutable. A complete loop replacing a working one
  // is published at a frame boundary. On a first open or new zoom nothing
  // works yet, so frames are assembled batch by batch as their tiles
  // arrive and play as they come: a partial loop, of which the first
  // `ready` frames are assembled; playback waits on the newest until the
  // next batch extends it.
  property var yrShown: null
  property var yrPending: null
  readonly property bool yrShownValid: yrShown !== null && yrShown.viewKey === yrViewKey
  readonly property var yrDisplay: yrShownValid ? yrShown : yrRadar
  readonly property var yrImageLoop: yrShownValid ? yrShown : null
  readonly property int yrPlayLimit: yrShownValid ? loopReady(yrShown) : 0
  readonly property bool yrPlaying: yrShownValid && yrPlayLimit > 1
  readonly property var yrCurrentFrame: yrShownValid ? yrShown.frames[Math.min(yrFrame, yrPlayLimit - 1)] : null

  function loopReady(loop) {
    return loop.ready === undefined ? loop.frames.length : loop.ready
  }

  function loopBase(loop) {
    return loop.base || loop.key
  }

  function publishYrLoop(boundary, nextFrame) {
    var loop = yrPending
    if (!loop || loop.viewKey !== yrViewKey || (yrRadarKey !== "" && loop.base !== undefined && loop.base !== yrRadarKey)) return false
    // A complete loop on screen changes only at a frame boundary; a partial
    // one at once, since it may be waiting on its newest frame.
    if (yrShownValid && !yrShown.partial && yrShown.frames.length > 1 && !boundary) return false
    // The same frames, more of them assembled: nothing on screen changes,
    // playback just has more to go on. New data: carry on at the same
    // time, not back at the start.
    var grown = yrShownValid && loopBase(yrShown) === loopBase(loop)
    var frame = 0
    if (yrShownValid) {
      const at = Math.min(nextFrame === undefined ? yrFrame : nextFrame, yrShown.frames.length - 1)
      frame = grown ? at : Model.radarFrameAt(loop.frames, yrShown.frames[at].timeMs)
      frame = Math.min(frame, loopReady(loop) - 1)
    }
    yrShown = loop
    yrPending = null
    if (!grown || frame !== yrFrame) yrPlayhead = { frame: frame, tick: yrPlayhead.tick + 1 }
    return true
  }

  // Pre-assembled frames (Model.frameComposeCommand): each frame becomes
  // one map-sized image, so playback decodes one image per frame instead of
  // 20–25 tiles, and the loop's coverage frame also gets its no-coverage
  // mask. Assembled in download order, as batches arrive, while
  // nothing complete of this view is on screen; otherwise once all of a
  // loop's tiles are there.
  readonly property string yrViewKey: Model.mapViewKey(mapViewState, yrMapWidth, yrMapHeight)
  // How many frames (a prefix) of the loop yrComposedKey are assembled,
  // and which coverage mask file was already built for it.
  property string yrComposedKey: ""
  property int yrComposedCount: 0
  property string yrComposedMaskFile: ""

  function maybeComposeYrFrames() {
    if (!yrRadarActive || yrViewKey === "" || yrFramesProc.running || frameRemoveProc.running || yrRadarFailed) return
    var n = yrRadar.frames.length
    var sameKey = yrComposedKey === yrRadarKey
    var composed = sameKey ? yrComposedCount : 0
    var composedMask = sameKey ? yrComposedMaskFile : ""
    var progressive = !(yrShownValid && !yrShown.partial)
    var ready = yrRadarReadyCount
    if (ready === 0) return
    // On a fresh view with nothing shown yet, compose the first 3 frames
    // first (even if all 41 tile sets are already on disk, e.g. zooming from
    // step 1 to step 2) so playback starts promptly before the backlog.
    var target = ready
    if (ready <= composed) target = composed
    else if (!yrShownValid && composed === 0) target = Math.min(ready, yrFirstBatchFrames)
    else if (progressive) target = Math.min(ready, composed + yrBatchFrames)
    var key = yrRadarKey + (target < n ? "|" + target : "")
    var rv = Model.radarView(mapViewState)
    var loop = { frames: yrRadar.frames, ready: target, partial: target < n, base: yrRadarKey,
                 nowIndex: yrRadar.nowIndex, viewKey: yrViewKey, key: key }
    var wantMask = progressive || target > yrRadar.nowIndex
    var coverageFrame = wantMask ? yrRadar.frames[Model.radarCoverageIndex(loop)] : null
    var maskFile = coverageFrame ? Model.radarMaskFile(coverageFrame, yrViewKey) : ""
    if (maskFile !== "" && maskFile === composedMask) coverageFrame = null
    var newFrames = ready > composed ? yrRadar.frames.slice(composed, target) : []
    if (!newFrames.length && !coverageFrame) {
      // A previously composed background prefix (already with its required
      // mask) can be published directly if the old displayed loop went away.
      if (!yrShownValid && sameKey && composed > 0 && wantMask && maskFile !== "" && maskFile === composedMask) {
        yrPending = loop
        publishYrLoop(false)
      }
      return
    }
    var shouldPrune = Date.now() - yrLastFramePruneMs >= yrPruneIntervalMs
    yrFramesProc.key = key
    yrFramesProc.gen = ++yrComposeGen
    yrFramesProc.loop = loop
    yrFramesProc.maskFile = maskFile !== "" ? maskFile : composedMask
    yrFramesProc.pruned = shouldPrune
    yrFramesProc.cancelled = false
    yrFramesProc.didStart = false
    yrFramesProc.command = Model.frameComposeCommand(tilesDir, yrMapWidth, yrMapHeight, rv.px,
      Model.frameComposeSpecs(yrRadarTiles, newFrames, yrViewKey, coverageFrame),
      shouldPrune)
    yrFramesProc.running = true
  }

  function maybeDownloadYrTiles() {
    if (!yrRadarActive || yrRadarKey === "" || !yrRadar.frames.length || yrRadarProc.running || yrRetry.running
        || frameRemoveProc.running || yrRadarFailed) return
    if (yrRadarReadyCount >= yrRadar.frames.length) {
      maybeComposeYrFrames()
      return
    }
    var allowNet = !offline && Date.now() >= backoffUntil.yr
    if (!allowNet && yrDiskScannedKey === yrRadarKey) return
    var shouldPrune = Date.now() - yrLastTilePruneMs >= yrPruneIntervalMs
    yrRadarProc.key = yrRadarKey
    yrRadarProc.gen = ++yrDownloadGen
    yrRadarProc.expectedFrames = yrRadar.frames.length
    yrRadarProc.allowNetwork = allowNet
    yrRadarProc.pruned = shouldPrune
    yrRadarProc.cancelled = false
    yrRadarProc.gotDone = false
    yrRadarProc.didStart = false
    yrRadarProc.command = Model.radarDownloadCommand(tilesDir, yrRadarTiles, yrRadar.frames, userAgent, {
      firstEmit: yrFirstBatchFrames,
      stepEmit: yrStreamStepFrames,
      prune: shouldPrune,
      allowNetwork: allowNet
    })
    yrRadarProc.running = true
  }

  // ---------------------------------------------------------------- IPC

  // Keeps the built-in widget's target, so `omarchy-shell omarchy.weather …`
  // keybinds keep working. Opening goes through the shell, which picks the
  // bar widget on the focused monitor; commands for the panel itself (radar,
  // edit) are handed to whichever panel opens (takePendingAction).
  property string pendingAction: ""
  signal panelCommand(string name)

  function takePendingAction() {
    var action = pendingAction
    pendingAction = ""
    return action
  }

  function openPanelWith(action) {
    if (shell && shell.isPluginOpen(pluginId)) {
      panelCommand(action)
      return
    }
    pendingAction = action
    if (shell) shell.summon(pluginId)
  }

  IpcHandler {
    target: "omarchy.weather"
    function open(): void { if (root.shell) root.shell.summon(root.pluginId) }
    function show(): void { if (root.shell) root.shell.summon(root.pluginId) }
    function close(): void { if (root.shell) root.shell.hide(root.pluginId) }
    function hide(): void { if (root.shell) root.shell.hide(root.pluginId) }
    function toggle(): void { if (root.shell) root.shell.toggle(root.pluginId) }
    function edit(): void { root.openPanelWith("edit") }
    function radar(): void { root.openPanelWith("radar") }
    function refresh(): void { root.refresh(true) }
    function mapZoom(step: int): void { root.setMapStep(step) }
    // Switch to the next or previous favourite place.
    function favorite(direction: string): void { root.stepFavorite(direction === "previous" ? -1 : 1) }
    // For scripts: "Alingsås · Klart 12° · Vind 2 m/s S · …" and "12°".
    function summary(): string { return Model.summaryText(root.view) }
    function temperature(): string {
      return root.view.ready && root.view.current.temp !== null ? root.view.current.temp + "°" : ""
    }
  }

  // ---------------------------------------------------------------- files

  // Watches weather.json; never reads it (preload off, text() unused), as
  // a FileView reads a whole file. Reads go through locationReader.
  FileView {
    id: locationFile
    path: Quickshell.env("HOME") + "/.local/state/omarchy/settings/weather.json"
    preload: false
    watchChanges: true
    printErrors: false
    // Unknown until the change is read (locationSettle): nothing may start
    // a lookup on the setting from before it.
    onFileChanged: {
      root.locationEpoch++
      root.locationSetting = "unknown"
      root.locationRetries = 0
      locationSettle.restart()
    }
  }

  // Counts what can make a read of weather.json out of date: a change to
  // it, a picked place and the end of saving one.
  property int locationEpoch: 0
  property int locationReadEpoch: -1
  property bool locationReadAgain: false

  // One read at a time (Model.boundedReadCommand, at most
  // LOCATION_FILE_MAX_BYTES); one asked for meanwhile follows it. None
  // while a picked place is saved: the save's end reads the file.
  function readLocation() {
    if (locationSaving) return
    if (locationReader.reading) {
      locationReadAgain = true
      return
    }
    locationReadEpoch = locationEpoch
    locationReader.load()
  }

  // A read's answer counts only while nothing has made it out of date and
  // no newer read is due (locationSettle, a save); a newer read follows
  // whatever dropped it. A missing file (or dangling link) is no place
  // set; too large, unreadable or anything else is unknown.
  BoundedFile {
    id: locationReader
    path: locationFile.path
    maxBytes: Model.LOCATION_FILE_MAX_BYTES
    onReadFinished: function(kind, text) {
      if (root.locationReadAgain) {
        root.locationReadAgain = false
        root.readLocation()
        return
      }
      if (root.locationReadEpoch !== root.locationEpoch || locationSettle.running || root.locationSaving) return
      root.readLocationSetting(kind === "absent" ? Model.unsetLocation() : kind === "file" ? Model.parseLocationFile(text) : null)
    }
  }

  // weather.json's place. With none set there, the location comes from
  // geo.omarchy.org instead (Model.effectiveLocation): looked up when the
  // setting becomes automatic, again every 30 minutes and on a new
  // connection, so a laptop that moves follows along. A failed lookup keeps
  // the last place.
  //
  // locationSetting: "fixed" (a place is set), "auto" (the file is missing,
  // or valid and names none) or "unknown" (not read yet, or the last read
  // failed or found the file invalid, as while omarchy-weather-location
  // rewrites it). Unknown keeps the place shown, starts no lookup and lets
  // none land, and reads the file again shortly.
  property var configuredLocation: Model.unsetLocation()
  property var detectedLocation: null
  property string locationSetting: "unknown"
  readonly property bool autoLocation: locationSetting === "auto"
  property int locationRetries: 0

  // parsed: Model.parseLocationFile's answer, null when unknown.
  function readLocationSetting(parsed) {
    // While a picked place is being saved, the file may still hold the
    // place before it. The save's end reads the file again.
    if (locationSaving) return
    if (!parsed) {
      locationSetting = "unknown"
      if (locationRetries < 8) {
        locationRetries++
        locationSettle.restart()
      }
      return
    }
    locationRetries = 0
    var wasAuto = autoLocation
    configuredLocation = parsed
    locationSetting = Model.isAutoLocation(parsed) ? "auto" : "fixed"
    setLocationIfChanged(Model.effectiveLocation(configuredLocation, detectedLocation))
    // Becoming automatic (at start, or after `--clear`) looks the place up
    // afresh, as does a reread while no lookup has succeeded yet.
    if (autoLocation && (!wasAuto || !detectedLocation)) detectLocation()
  }

  function setLocationIfChanged(next) {
    if (next.name === location.name && next.latitude === location.latitude && next.longitude === location.longitude) return
    location = next
  }

  function detectLocation() {
    if (!autoLocation || offline || geoProc.running) return
    geoProc.command = Model.geoCommand(userAgent)
    geoProc.running = true
  }

  Process {
    id: geoProc
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: {
        // The setting may have changed while the lookup ran.
        if (!root.autoLocation) return
        var place = Model.parseGeoLocation(text)
        if (!place) return
        root.detectedLocation = place
        root.setLocationIfChanged(Model.effectiveLocation(root.configuredLocation, place))
      }
    }
  }

  Timer {
    interval: 30 * 60000
    running: root.autoLocation
    repeat: true
    onTriggered: root.detectLocation()
  }

  // Reads weather.json a moment after a change (a read already under way
  // would take in a change that arrives during it, without reading it) and
  // after an unknown result, up to eight times in a row; after that the
  // next change, panel opening or save reads it.
  Timer {
    id: locationSettle
    interval: 250
    onTriggered: root.readLocation()
  }

  // The first read can race shell startup (seen with the built-in); one
  // delayed reload self-corrects and is a no-op otherwise.
  Timer {
    interval: 1500
    running: true
    onTriggered: root.readLocation()
  }

  // Watches the favourites file; favoritesFile reads it.
  FileView {
    id: favoritesWatch
    path: root.favoritesPath
    preload: false
    watchChanges: true
    printErrors: false
    onFileChanged: favoritesFile.load()
  }

  // A read that ends while a save of ours is under way may hold the list
  // from before it: it is dropped, and the file is read again once the
  // saves are done. Only a file that is there changes the list.
  BoundedFile {
    id: favoritesFile
    path: root.favoritesPath
    maxBytes: Model.FAVORITES_FILE_MAX_BYTES
    onReadFinished: function(kind, text) {
      if (!saving && kind === "file") root.favorites = Model.parseFavorites(text)
    }
    onSaveFinished: if (!saving) load()
  }

  Process {
    id: mkdirProc
    property var code: null
    // The settings folder too, for the favourites file.
    command: Model.cacheSetupCommand(root.cacheDir, Quickshell.env("HOME") + "/.local/state/omarchy/settings")
    running: true
    onExited: (exitCode) => { code = exitCode }
    // Also when it fails to start, which signals nothing else.
    onRunningChanged: if (!running) Qt.callLater(root.setupEnded)
  }

  function setupEnded() {
    // The settings folder may be new: a watch on a folder that was missing
    // sees nothing, so both watch afresh before the first reads.
    locationFile.reload()
    favoritesWatch.reload()
    readLocation()
    favoritesFile.load()
    if (mkdirProc.code === 0) {
      cacheReady = true
      cacheFile.path = cacheDir + "/cache.json"
      warnFile.path = cacheDir + "/warnings.json"
      cacheFile.load()
      warnFile.load()
    } else {
      console.warn("nordic-weather: cache directory unavailable")
      cacheLoaded = true
      warnStoreLoaded = true
      rebuild()
      maybeFetch(false)
      finishSavingLocation()
    }
  }

  // Only this service writes it, so there is nothing to watch. Anything
  // but a file within CACHE_FILE_MAX_BYTES starts an empty cache.
  BoundedFile {
    id: cacheFile
    maxBytes: Model.CACHE_FILE_MAX_BYTES
    skipUnchanged: true
    onReadFinished: function(kind, text) {
      root.cache = kind === "file" ? Model.usableCache(Model.parseJson(text), Date.now()) : ({})
      root.cacheLoaded = true
      root.rebuild()
      root.maybeFetch(false)
      root.finishSavingLocation()
    }
  }

  // ---------------------------------------------------------------- processes

  // Inline components can use this file's ids (Quickshell guide).
  // A file read and written outside the shell, where a FileView would read
  // all of it into the shell and wait on the shell's GUI thread for a save
  // under way. A read takes in at most maxBytes + 1 bytes
  // (Model.boundedReadCommand); one asked for while one runs follows it,
  // and the earlier answer is dropped. A save replaces the file whole
  // (Model.atomicWriteCommand), one at a time; of those asked for
  // meanwhile only the newest is written, once the current one ends.
  component BoundedFile: QtObject {
    id: bounded
    property string path: ""
    property int maxBytes: 0
    // Skips a save of the text last written: for a file only this service
    // writes.
    property bool skipUnchanged: false
    property var reader: null
    property bool readAgain: false
    property var writing: null
    property var pending: null
    property var written: null
    property var writeCode: null
    readonly property bool reading: reader !== null
    readonly property bool saving: writing !== null
    signal readFinished(string kind, string text)
    signal saveFinished(bool ok)

    function load() {
      if (path === "") return
      if (reader !== null) {
        readAgain = true
        return
      }
      reader = boundedReader.createObject(bounded, { file: bounded, command: Model.boundedReadCommand(path, maxBytes), running: true })
    }
    function readEnded(answer) {
      reader = null
      if (readAgain) {
        readAgain = false
        load()
        return
      }
      readFinished(answer.kind, answer.text)
    }

    function save(text) {
      if (path === "") return
      if (writing !== null) {
        pending = text
        return
      }
      if (skipUnchanged && text === written) return
      writing = text
      writeCode = null
      writer.stdinEnabled = true
      writer.command = Model.atomicWriteCommand(path, Model.utf8Length(text))
      writer.running = true
    }
    function saveEnded() {
      if (writer.running || writing === null) return
      const ok = writeCode === 0
      if (!ok) console.warn("nordic-weather: saving " + path + " failed (" + writeCode + ")")
      written = ok ? writing : null
      writing = null
      if (pending !== null) {
        const next = pending
        pending = null
        save(next)
      }
      saveFinished(ok)
    }

    property Process writer: Process {
      onStarted: {
        write(bounded.writing)
        stdinEnabled = false
      }
      onExited: function(exitCode) { bounded.writeCode = exitCode }
      // Also when it fails to start, which signals nothing else.
      onRunningChanged: if (!running) Qt.callLater(bounded.saveEnded)
    }
  }

  // One read of a BoundedFile, gone once it has answered (so its output
  // isn't kept): the file's text, or why there is none.
  Component {
    id: boundedReader
    Process {
      id: readProc
      property var file: null
      property var answer: null
      stdout: StdioCollector {
        id: readOut
        waitForEnd: true
      }
      onExited: function(exitCode) {
        var bytes = readOut.data.byteLength
        var max = readProc.file.maxBytes
        readProc.answer = Model.boundedReadResult(exitCode, bytes, bytes > max ? "" : readOut.text, max)
      }
      // Also when it fails to start, which signals nothing else.
      onRunningChanged: if (!running) Qt.callLater(readProc.finish)
      function finish() {
        if (running) return
        var file = readProc.file
        var answer = readProc.answer || { kind: "unknown", text: "" }
        destroy()
        file.readEnded(answer)
      }
    }
  }

  component FetchProcess: Process {
    id: fetchProc
    property string kind: ""
    property string url: ""
    property bool didStart: false
    onStarted: didStart = true
    // Also when it fails to start, which signals nothing else.
    onRunningChanged: if (!running) Qt.callLater(fetchProc.checkFailedStart)
    function checkFailedStart() {
      if (running || didStart || url === "") return
      didStart = true
      root.handleResponse(fetchProc.kind, fetchProc.url, "")
    }
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: root.handleResponse(fetchProc.kind, fetchProc.url, text)
    }
    stderr: StdioCollector {
      waitForEnd: true
      onStreamFinished: if (text.trim() !== "") console.warn("nordic-weather/" + fetchProc.kind + ": " + text.trim())
    }
  }

  FetchProcess { id: forecastProc; kind: "forecast" }
  FetchProcess { id: nowcastProc; kind: "nowcast" }
  FetchProcess { id: sunProc; kind: "sun" }
  FetchProcess { id: moonProc; kind: "moon" }
  FetchProcess { id: yrObsProc; kind: "yrObs" }
  FetchProcess { id: yrNowProc; kind: "yrNow" }
  FetchProcess { id: lightningProc; kind: "lightning" }
  FetchProcess { id: warnSmhiProc; kind: "warnSmhi" }
  FetchProcess { id: warnMetProc; kind: "warnMet" }
  FetchProcess { id: warnFmiRssProc; kind: "warnFmiRss" }
  FetchProcess { id: warnFmiAtomProc; kind: "warnFmiAtom" }
  readonly property var fmiAtomProc: warnFmiAtomProc

  // Frame composition prints "<images> <images on disk>" (Model.frameComposeCommand).
  // The next step starts once the process has exited: its output can end while
  // it still counts as running. A failed start signals nothing else, so it
  // reports failure before going idle unless it was explicitly cancelled.
  component TileProcess: Process {
    id: tileProc
    property string key: ""
    property int gen: 0
    property bool cancelled: false
    property bool didStart: false
    signal finished(string key, bool ok, int first, int second)
    signal idle()
    onStarted: didStart = true
    onRunningChanged: if (!running) Qt.callLater(tileProc.settle)
    function settle() {
      if (running) return
      if (!cancelled && !didStart && key !== "") {
        didStart = true
        finished(key, false, 0, 0)
      }
      idle()
    }
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: {
        if (tileProc.cancelled) return
        var n = text.trim().split(/\s+/)
        tileProc.finished(tileProc.key, n.length === 2, parseInt(n[0], 10) || 0, parseInt(n[1], 10) || 0)
      }
    }
  }

  // Streaming radar tile downloader (Model.radarDownloadCommand): reads
  // "ready <prefix>", "throttled", and "done <fetched> <missing> <prefix>"
  // line by line while curl keeps one HTTP/2 session open.
  Process {
    id: yrRadarProc
    property string key: ""
    property int gen: 0
    property int expectedFrames: 0
    property bool allowNetwork: true
    property bool pruned: false
    property bool cancelled: false
    property bool gotDone: false
    property bool didStart: false
    onStarted: didStart = true
    onRunningChanged: if (!running) Qt.callLater(yrRadarProc.settle)
    function handleLine(line) {
      if (cancelled || gen !== root.yrDownloadGen || key !== root.yrRadarKey) return
      var parts = String(line).trim().split(/\s+/)
      if (!parts.length) return
      if (parts[0] === "throttled") {
        console.warn("nordic-weather: throttled by yr radar tiles (429), pausing yr requests for 10 min")
        const next = Object.assign({}, root.backoffUntil)
        next.yr = Date.now() + 10 * 60000
        root.backoffUntil = next
        return
      }
      if (parts[0] === "ready" && parts.length === 2) {
        const count = parseInt(parts[1], 10)
        if (isNaN(count) || count < 1 || count > expectedFrames) return
        root.yrRadarDoneCount = key === root.yrRadarDoneKey ? Math.max(root.yrRadarDoneCount, count) : count
        root.yrRadarDoneKey = key
        Qt.callLater(root.maybeComposeYrFrames)
      } else if (parts[0] === "done" && parts.length === 4) {
        const fetched = parseInt(parts[1], 10)
        const missing = parseInt(parts[2], 10)
        const prefix = parseInt(parts[3], 10)
        if (isNaN(fetched) || isNaN(missing) || isNaN(prefix)
            || fetched < 0 || missing < 0 || prefix < 0 || prefix > expectedFrames
            || (missing === 0) !== (prefix === expectedFrames)) return
        gotDone = true
        if (pruned) root.yrLastTilePruneMs = Date.now()
        const now = Date.now()
        if (!allowNetwork || root.offline || now < root.backoffUntil.yr) root.yrDiskScannedKey = key
        console.log("nordic-weather: yr radar tiles, " + fetched + " fetched" + (missing ? ", " + missing + " missing" : ""))
        root.yrRadarDoneCount = prefix
        root.yrRadarDoneKey = key
        if (prefix > 0) Qt.callLater(root.maybeComposeYrFrames)
        if (missing > 0 && allowNetwork && !root.offline && now >= root.backoffUntil.yr) {
          root.yrRetryCount++
          yrRetry.restart()
        }
      }
    }
    function settle() {
      if (running) return
      if (!cancelled && !gotDone && gen === root.yrDownloadGen && key !== "" && key === root.yrRadarKey) {
        const now = Date.now()
        if (allowNetwork && !root.offline && now >= root.backoffUntil.yr) {
          root.yrRetryCount++
          yrRetry.restart()
        } else {
          root.yrDiskScannedKey = key
        }
      }
      root.maybeDownloadYrTiles()
    }
    stdout: SplitParser {
      onRead: function(line) { yrRadarProc.handleLine(line) }
    }
  }
  readonly property var radarDownloadProc: yrRadarProc

  TileProcess {
    id: yrFramesProc
    property var loop: null
    property string maskFile: ""
    property bool pruned: false
    onFinished: (key, ok, total, made) => {
      if (cancelled || gen !== root.yrComposeGen) return
      console.log("nordic-weather: yr radar images assembled, " + made + "/" + total)
      if (ok && made === total) {
        if (!loop || loop.base !== root.yrRadarKey || loop.viewKey !== root.yrViewKey) return
        root.yrComposedKey = loop.base
        root.yrComposedCount = loop.ready
        root.yrComposedMaskFile = maskFile
        if (pruned) root.yrLastFramePruneMs = Date.now()
        root.yrRetryCount = 0
        // Partial loops stand in only while nothing complete plays, and only
        // once the exact coverage mask required by this loop has been built
        // (an unpublished background batch may have skipped its mask).
        const requiredMask = Model.radarMaskFile(loop.frames[Model.radarCoverageIndex(loop)], loop.viewKey)
        if (maskFile === requiredMask && (!loop.partial || !(root.yrShownValid && !root.yrShown.partial))) {
          root.yrPending = loop
          root.publishYrLoop(false)
        }
      } else if (loop && loop.base === root.yrRadarKey) {
        // A tile went missing or failed validation: stop any active download
        // stream so it can't re-advertise the broken prefix, then retry.
        root.cancelYrDownload()
        root.yrRadarDoneKey = ""
        root.yrDiskScannedKey = ""
        root.yrRetryCount++
        yrRetry.restart()
      }
    }
    // The view may have changed or more frames may be ready while this ran.
    onIdle: root.maybeComposeYrFrames()
  }
  readonly property var radarComposeProc: yrFramesProc

  Process {
    id: geocodeProc
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: {
        var searching = root.geocodePendingQuery !== ""
        root.locationSuggestions = searching ? Model.parseGeocodingResults(text) : []
        root.geocodeSearched = searching
        if (searching && root.geocodePendingQuery !== root.geocodeActiveQuery) Qt.callLater(root.startGeocode)
      }
    }
  }

  Process {
    id: locationSaveProc
    onExited: function(exitCode) {
      root.locationSaveCode = exitCode
      if (exitCode !== 0) console.warn("nordic-weather: omarchy-weather-location failed (" + exitCode + ")")
    }
    // Also when it fails to start, which signals nothing else.
    onRunningChanged: if (!running) Qt.callLater(root.locationSaveEnded)
  }

  // A read from before the save's end is out of date; the file is read
  // after a settle, as its change may still be on its way. A save that
  // failed (or never started) leaves the setting as the file still holds
  // it: the one from before the pick comes back, with no lookup to replace
  // the place shown when that was automatic, and the picker says so.
  function locationSaveEnded() {
    locationSaving = false
    locationEpoch++
    if (locationSaveCode === 0 && prePick !== null)
      prePick = { configured: locationSavePlace, setting: "fixed", location: locationSavePlace }
    if (pendingLocationSave !== null) {
      const next = pendingLocationSave
      pendingLocationSave = null
      persistLocation(next.args, next.place)
      return
    }
    const before = prePick
    prePick = null
    if (locationSaveCode === 0) {
      finishSavingLocation()
    } else if (before) {
      configuredLocation = before.configured
      locationSetting = before.setting
      setLocationIfChanged(before.location)
      savingLocation = false
      locationSaveFailed = true
    }
    locationSettle.restart()
  }

  // ---------------------------------------------------------------- timers

  // Every minute, on the minute (SystemClock updates within 50 ms of the
  // wall clock): rebuild so hour rows roll over exactly on the hour, and
  // fetch whatever is due (cheap: no request unless Expires has passed).
  SystemClock {
    precision: SystemClock.Minutes
    onDateChanged: {
      root.yrClockMs = Date.now()
      if (root.yrDiskScannedKey !== "" && !root.offline && root.yrClockMs >= root.backoffUntil.yr)
        root.yrDiskScannedKey = ""
      // Fetching first: a rebuild that fails must not stop the request
      // that could replace what it failed on.
      root.maybeFetch(false)
      root.rebuild()
    }
  }

  // The radar animation (one frame counter for every panel): one frame per
  // tick, 250 ms each. A frame whose images are still decoding holds
  // instead of being skipped.
  Timer {
    interval: 250
    repeat: true
    running: root.yrRadarActive && root.yrPlaying && !root.yrPaused
    onTriggered: {
      if (!root.yrImagesReady) return
      var next = Model.radarStep(root.yrFrame, root.yrPlayhead.tick, root.yrShown.frames.length, root.yrPlayLimit)
      if (next.tick === root.yrPlayhead.tick) return
      if (root.publishYrLoop(true, next.frame)) return
      root.yrPlayhead = next
    }
  }
}
