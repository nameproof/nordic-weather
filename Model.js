.pragma library
// Pure logic for the MET Norway weather widget: request URLs, HTTP/cache
// policy, parsing, and the view model the QML binds to. No QML dependencies,
// so `node --test tests/` exercises it directly (see module.exports below;
// tests/load-model.js strips the pragma line, which node can't parse).
//
// `.pragma library`: the engine loads this once and shares it between all
// importers (one Panel per monitor). That is only allowed because it keeps
// no state and never touches QML objects or `Qt` — keep it that way.
//
// Times: API timestamps are absolute (UTC); everything shown to the user is
// local wall-clock time, which comes from the JS engine's zone (the system
// zone inside the shell, TZ=... under node).

var PLUGIN_ID = "io.github.nameproof.nordic-weather"
// Identifies us to MET and yr.no (MET's terms ask for it): id and version
// from the manifest the shell hands the service, plus where to reach us.
function userAgent(manifest) {
  var version = manifest && manifest.version ? manifest.version : "dev"
  return PLUGIN_ID + "/" + version + " github.com/nameproof/nordic-weather"
}
var MET_BASE = "https://api.met.no/weatherapi"
var HOUR_MS = 3600 * 1000
var DAY_MS = 24 * HOUR_MS
var SYNODIC_DEG_PER_DAY = 360 / 29.530589
var NOWCAST_MAX_AGE_MS = 30 * 60000
// Background nowcast cadence while the panel is closed (it follows the
// ~5 min Expires while open).
var NOWCAST_BACKGROUND_MS = 15 * 60000

// ---------------------------------------------------------------- strings

// One entry per language: its text, plus what differs beyond text.
//   locales:  locale-name prefixes that pick it (the first entry matching
//             Qt.locale().name wins; English is the fallback)
//   dayDate:  a day's date in titles ({day}; {month} from months, or
//             {monthNumber} 1–12)
//   hour:     the hour unit in short texts ("−1 h")
//   geocode:  language code for place search (Open-Meteo)
//   precip:   precipitation descriptions (describeSymbol): nouns per kind as
//             [plain, showers], the light/heavy words to put before them
//             (also [plain, showers], for agreement), and the thunder suffix
// A new language is one more entry; tests check it has every key.
var STRINGS = {
  sv: {
    locales: ["sv"],
    dayDate: "{day} {month}",
    hour: "h",
    geocode: "sv",
    precip: {
      rain: ["regn", "regnskurar"],
      sleet: ["snöblandat regn", "byar av snöblandat regn"],
      snow: ["snöfall", "snöbyar"],
      light: ["lätt", "lätta"],
      heavy: ["kraftigt", "kraftiga"],
      thunder: " och åska"
    },
    today: "Idag",
    tomorrow: "Imorgon",
    months: ["jan", "feb", "mar", "apr", "maj", "jun", "jul", "aug", "sep", "okt", "nov", "dec"],
    weekdays: ["Söndag", "Måndag", "Tisdag", "Onsdag", "Torsdag", "Fredag", "Lördag"],
    weekdaysShort: ["Sön", "Mån", "Tis", "Ons", "Tor", "Fre", "Lör"],
    compass: ["N", "NO", "O", "SO", "S", "SV", "V", "NV"],
    feels: "Känns som",
    wind: "Vind",
    humidity: "Fukt",
    pressure: "Tryck",
    gust: "byar",
    forecastFrom: "prognos från",
    stale: "Inaktuell",
    fetching: "Hämtar prognos…",
    searchPlaceholder: "Sök plats",
    noResults: "Inga platser hittades",
    locationSaveFailed: "Kunde inte spara platsen",
    noLocation: "Välj en plats för att se vädret",
    chooseLocation: "Välj plats",
    precipitation: "Nederbörd",
    rain: "Regn",
    sleet: "Snöblandat regn",
    snow: "Snö",
    nowcastDry: "Uppehåll",
    nowcastUnavailable: "Radar otillgänglig",
    nowcastStopping: "{kind} upphör om {when}",
    nowcastStarting: "{kind} om {when}",
    nowcastMinutes: "{n} min",
    nowcastHours: ["en timme", "1½ timme", "två timmar"],
    radar: "Radar",
    radarLoading: "Hämtar radar…",
    radarOffline: "Ingen anslutning",
    radarNow: "Nu",
    radarFrom: "Radar från {time}",
    radarGaps: "Luckor i yr.no:s radar – tiden kan hoppa mellan bilder",
    forecastWord: "Prognos",
    warnLevels: ["Gul varning", "Orange varning", "Röd varning"],
    warnUntil: "till {time}",
    symbols: {
      clearsky: "Klart",
      fair: "Vackert",
      partlycloudy: "Växlande",
      cloudy: "Mulet",
      fog: "Dimma"
    }
  },
  // Bokmål, also for Nynorsk and plain "no" locales.
  nb: {
    locales: ["nb", "nn", "no"],
    dayDate: "{day}. {month}",
    hour: "t",
    geocode: "no",
    precip: {
      rain: ["regn", "regnbyger"],
      sleet: ["sludd", "sluddbyger"],
      snow: ["snø", "snøbyger"],
      light: ["lett", "lette"],
      heavy: ["kraftig", "kraftige"],
      thunder: " og torden"
    },
    today: "I dag",
    tomorrow: "I morgen",
    months: ["jan", "feb", "mar", "apr", "mai", "jun", "jul", "aug", "sep", "okt", "nov", "des"],
    weekdays: ["Søndag", "Mandag", "Tirsdag", "Onsdag", "Torsdag", "Fredag", "Lørdag"],
    weekdaysShort: ["Søn", "Man", "Tir", "Ons", "Tor", "Fre", "Lør"],
    compass: ["N", "NØ", "Ø", "SØ", "S", "SV", "V", "NV"],
    feels: "Føles som",
    wind: "Vind",
    humidity: "Fukt",
    pressure: "Trykk",
    gust: "kast",
    forecastFrom: "prognose fra",
    stale: "Utdatert",
    fetching: "Henter prognose…",
    searchPlaceholder: "Søk etter sted",
    noResults: "Fant ingen steder",
    locationSaveFailed: "Kunne ikke lagre stedet",
    noLocation: "Velg et sted for å se været",
    chooseLocation: "Velg sted",
    precipitation: "Nedbør",
    rain: "Regn",
    sleet: "Sludd",
    snow: "Snø",
    nowcastDry: "Opphold",
    nowcastUnavailable: "Radar utilgjengelig",
    nowcastStopping: "{kind} gir seg om {when}",
    nowcastStarting: "{kind} om {when}",
    nowcastMinutes: "{n} min",
    nowcastHours: ["en time", "1½ time", "to timer"],
    radar: "Radar",
    radarLoading: "Henter radar…",
    radarOffline: "Ingen tilkobling",
    radarNow: "Nå",
    radarFrom: "Radar fra {time}",
    radarGaps: "Hull i yr.no-radaren – tiden kan hoppe mellom bildene",
    forecastWord: "Prognose",
    warnLevels: ["Gult farevarsel", "Oransje farevarsel", "Rødt farevarsel"],
    warnUntil: "til {time}",
    symbols: {
      clearsky: "Klarvær",
      fair: "Lettskyet",
      partlycloudy: "Delvis skyet",
      cloudy: "Skyet",
      fog: "Tåke"
    }
  },
  da: {
    locales: ["da"],
    dayDate: "{day}. {month}",
    hour: "t",
    geocode: "da",
    precip: {
      rain: ["regn", "regnbyger"],
      sleet: ["slud", "sludbyger"],
      snow: ["sne", "snebyger"],
      light: ["let", "lette"],
      heavy: ["kraftig", "kraftige"],
      thunder: " og torden"
    },
    today: "I dag",
    tomorrow: "I morgen",
    months: ["jan", "feb", "mar", "apr", "maj", "jun", "jul", "aug", "sep", "okt", "nov", "dec"],
    weekdays: ["Søndag", "Mandag", "Tirsdag", "Onsdag", "Torsdag", "Fredag", "Lørdag"],
    weekdaysShort: ["Søn", "Man", "Tir", "Ons", "Tor", "Fre", "Lør"],
    compass: ["N", "NØ", "Ø", "SØ", "S", "SV", "V", "NV"],
    feels: "Føles som",
    wind: "Vind",
    humidity: "Fugt",
    pressure: "Tryk",
    gust: "stød",
    forecastFrom: "prognose fra",
    stale: "Forældet",
    fetching: "Henter prognose…",
    searchPlaceholder: "Søg sted",
    noResults: "Ingen steder fundet",
    locationSaveFailed: "Kunne ikke gemme stedet",
    noLocation: "Vælg et sted for at se vejret",
    chooseLocation: "Vælg sted",
    precipitation: "Nedbør",
    rain: "Regn",
    sleet: "Slud",
    snow: "Sne",
    nowcastDry: "Tørvejr",
    nowcastUnavailable: "Radar utilgængelig",
    nowcastStopping: "{kind} stopper om {when}",
    nowcastStarting: "{kind} om {when}",
    nowcastMinutes: "{n} min",
    nowcastHours: ["en time", "1½ time", "to timer"],
    radar: "Radar",
    radarLoading: "Henter radar…",
    radarOffline: "Ingen forbindelse",
    radarNow: "Nu",
    radarFrom: "Radar fra {time}",
    radarGaps: "Huller i yr.no's radar – tiden kan springe mellem billederne",
    forecastWord: "Prognose",
    warnLevels: ["Gult varsel", "Orange varsel", "Rødt varsel"],
    warnUntil: "til {time}",
    symbols: {
      clearsky: "Klart",
      fair: "Let skyet",
      partlycloudy: "Delvis skyet",
      cloudy: "Skyet",
      fog: "Tåge"
    }
  },
  // Finnish. The precipitation words are partitive ("Heikkoa vesisadetta",
  // "Voimakkaita lumikuuroja"), the nowcast kinds nominative ("Vesisade
  // alkaa…").
  fi: {
    locales: ["fi"],
    dayDate: "{day}.{monthNumber}.",
    hour: "h",
    geocode: "fi",
    precip: {
      rain: ["vesisadetta", "sadekuuroja"],
      sleet: ["räntäsadetta", "räntäkuuroja"],
      snow: ["lumisadetta", "lumikuuroja"],
      light: ["heikkoa", "heikkoja"],
      heavy: ["voimakasta", "voimakkaita"],
      thunder: " ja ukkosta"
    },
    today: "Tänään",
    tomorrow: "Huomenna",
    months: ["tammi", "helmi", "maalis", "huhti", "touko", "kesä", "heinä", "elo", "syys", "loka", "marras", "joulu"],
    weekdays: ["Sunnuntai", "Maanantai", "Tiistai", "Keskiviikko", "Torstai", "Perjantai", "Lauantai"],
    weekdaysShort: ["Su", "Ma", "Ti", "Ke", "To", "Pe", "La"],
    compass: ["P", "KO", "I", "KA", "E", "LO", "L", "LU"],
    feels: "Tuntuu kuin",
    wind: "Tuuli",
    humidity: "Kosteus",
    pressure: "Paine",
    gust: "puuskat",
    forecastFrom: "ennuste klo",
    stale: "Vanhentunut",
    fetching: "Haetaan ennustetta…",
    searchPlaceholder: "Hae paikkaa",
    noResults: "Paikkoja ei löytynyt",
    locationSaveFailed: "Paikan tallennus epäonnistui",
    noLocation: "Valitse paikka nähdäksesi sään",
    chooseLocation: "Valitse paikka",
    precipitation: "Sade",
    rain: "Vesisade",
    sleet: "Räntäsade",
    snow: "Lumisade",
    nowcastDry: "Poutaa",
    nowcastUnavailable: "Tutka ei käytettävissä",
    nowcastStopping: "{kind} loppuu {when}",
    nowcastStarting: "{kind} alkaa {when}",
    nowcastMinutes: "{n} min kuluttua",
    nowcastHours: ["tunnin kuluttua", "1½ tunnin kuluttua", "kahden tunnin kuluttua"],
    radar: "Tutka",
    radarLoading: "Ladataan tutkaa…",
    radarOffline: "Ei yhteyttä",
    radarNow: "Nyt",
    radarFrom: "Tutka klo {time}",
    radarGaps: "Aukkoja yr.no:n tutkassa – aika voi hypätä kuvien välillä",
    forecastWord: "Ennuste",
    warnLevels: ["Keltainen varoitus", "Oranssi varoitus", "Punainen varoitus"],
    warnUntil: "{time} asti",
    symbols: {
      clearsky: "Selkeää",
      fair: "Melko selkeää",
      partlycloudy: "Puolipilvistä",
      cloudy: "Pilvistä",
      fog: "Sumua"
    }
  },
  en: {
    locales: ["en"],
    dayDate: "{month} {day}",
    hour: "h",
    geocode: "en",
    precip: {
      rain: ["rain", "rain showers"],
      sleet: ["sleet", "sleet showers"],
      snow: ["snow", "snow showers"],
      light: ["light", "light"],
      heavy: ["heavy", "heavy"],
      thunder: " and thunder"
    },
    today: "Today",
    tomorrow: "Tomorrow",
    months: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
    weekdays: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
    weekdaysShort: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
    compass: ["N", "NE", "E", "SE", "S", "SW", "W", "NW"],
    feels: "Feels like",
    wind: "Wind",
    humidity: "Humidity",
    pressure: "Pressure",
    gust: "gusts",
    forecastFrom: "forecast from",
    stale: "Stale",
    fetching: "Fetching forecast…",
    searchPlaceholder: "Search place",
    noResults: "No places found",
    locationSaveFailed: "Couldn't save the place",
    noLocation: "Choose a place to see the weather",
    chooseLocation: "Choose place",
    precipitation: "Precipitation",
    rain: "Rain",
    sleet: "Sleet",
    snow: "Snow",
    nowcastDry: "Dry",
    nowcastUnavailable: "Radar unavailable",
    nowcastStopping: "{kind} stops in {when}",
    nowcastStarting: "{kind} in {when}",
    nowcastMinutes: "{n} min",
    nowcastHours: ["an hour", "1½ hours", "two hours"],
    radar: "Radar",
    radarLoading: "Loading radar…",
    radarOffline: "No connection",
    radarNow: "Now",
    radarFrom: "Radar from {time}",
    radarGaps: "Gaps in yr.no's radar: expect time jumps between frames",
    forecastWord: "Forecast",
    warnLevels: ["Yellow warning", "Orange warning", "Red warning"],
    warnUntil: "until {time}",
    symbols: {
      clearsky: "Clear sky",
      fair: "Fair",
      partlycloudy: "Partly cloudy",
      cloudy: "Cloudy",
      fog: "Fog"
    }
  }
}

// The language whose locales match a locale name ("sv_SE.UTF-8" → "sv"),
// English otherwise.
function langFor(localeName) {
  return matchLang(localeName) || "en"
}

// The plugin's language for a locale or language code, "" when it has none.
function matchLang(localeName) {
  var name = String(localeName || "").trim().toLowerCase()
  for (var lang in STRINGS) {
    var prefixes = STRINGS[lang].locales
    for (var i = 0; i < prefixes.length; i++) {
      var p = prefixes[i]
      if (name.indexOf(p) === 0 && (name.length === p.length || /[_.@-]/.test(name.charAt(p.length)))) return lang
    }
  }
  return ""
}

// The language chosen in Omarchy (Setup > Language, the code in
// ~/.config/omarchy/language) when the plugin has it, else the system
// locale's. Without a choice there, Omarchy itself shows English, but the
// locale still says what the user reads.
function chooseLang(omarchyLanguage, localeName) {
  return matchLang(omarchyLanguage) || langFor(localeName)
}

function strings(lang) {
  return STRINGS[lang] || STRINGS.en
}

function fill(template, values) {
  return String(template).replace(/\{(\w+)\}/g, function(_, key) {
    return values[key] === undefined ? "" : String(values[key])
  })
}

// ---------------------------------------------------------------- numbers / time

function isNum(value) {
  return typeof value === "number" && isFinite(value)
}

// A table's own entry for a key from provider data: "constructor" or
// "__proto__" must not reach Object.prototype.
function ownValue(table, key) {
  return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined
}

// A provider value as text: strings as they are, finite numbers in decimal,
// anything else "". String() itself can throw on an object.
function scalarText(value) {
  return typeof value === "string" ? value : isNum(value) ? String(value) : ""
}

// A time in this century: dates from providers and stored timestamps
// outside it are unreadable (a year far off makes Date methods misbehave).
var EARLIEST_MS = Date.UTC(2000, 0, 1)
var LATEST_MS = Date.UTC(2100, 0, 1)

function plausibleTime(ms) {
  return isNum(ms) && ms >= EARLIEST_MS && ms < LATEST_MS
}

function roundTemp(value) {
  if (!isNum(value)) return null
  var r = Math.round(value)
  return r === 0 ? 0 : r  // no "-0°"
}

function pad2(n) {
  return (n < 10 ? "0" : "") + n
}

// ISO 8601 as the APIs send it: "2026-09-26T12:00:00Z", "2026-09-26T07:02+02:00".
function parseIsoMs(value) {
  var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/.exec(scalarText(value))
  if (!m) return NaN
  // Out-of-range parts ("02-31", "25:00") would roll over into another
  // time, so they make the value unreadable instead.
  var day = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]))
  if (day.getUTCMonth() !== +m[2] - 1 || day.getUTCDate() !== +m[3] || +m[4] > 23 || +m[5] > 59 || +(m[6] || 0) > 59)
    return NaN
  var ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0))
  if (m[7] !== "Z") {
    var offH = parseInt(m[7].slice(1, 3), 10), offM = parseInt(m[7].slice(4, 6), 10)
    if (offH > 23 || offM > 59) return NaN
    ms -= (m[7][0] === "-" ? -1 : 1) * (offH * 60 + offM) * 60000
  }
  return plausibleTime(ms) ? ms : NaN
}

// RFC 1123 dates from HTTP headers: "Sat, 26 Sep 2026 13:14:28 GMT".
function parseHttpDateMs(value) {
  var m = /(\d{1,2}) (\w{3}) (\d{4}) (\d{2}):(\d{2}):(\d{2})/.exec(scalarText(value))
  if (!m) return NaN
  var month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].indexOf(m[2])
  if (month < 0) return NaN
  var ms = Date.UTC(+m[3], month, +m[1], +m[4], +m[5], +m[6])
  return plausibleTime(ms) ? ms : NaN
}

function localDateKey(ms) {
  var d = new Date(ms)
  return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate())
}

function localHour(ms) {
  return new Date(ms).getHours()
}

function localClock(ms) {
  var d = new Date(ms)
  return pad2(d.getHours()) + ":" + pad2(d.getMinutes())
}

// Local midnight `offset` days after the day containing `ms`.
function localDayStart(ms, offset) {
  var d = new Date(ms)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + (offset || 0)).getTime()
}

// "+02:00" for the local zone on the given day (the sunrise API wants the
// offset of the date asked about, not of today).
function utcOffsetString(ms) {
  var d = new Date(ms)
  var minutes = -new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12).getTimezoneOffset()
  var sign = minutes < 0 ? "-" : "+"
  minutes = Math.abs(minutes)
  return sign + pad2(Math.floor(minutes / 60)) + ":" + pad2(minutes % 60)
}

function dayTitle(dayStartMs, todayStartMs, lang) {
  var s = strings(lang)
  var d = new Date(dayStartMs)
  var diff = Math.round((dayStartMs - todayStartMs) / DAY_MS)
  var name = diff === 0 ? s.today : diff === 1 ? s.tomorrow : s.weekdays[d.getDay()]
  return name + " " + fill(s.dayDate, { day: d.getDate(), month: s.months[d.getMonth()], monthNumber: d.getMonth() + 1 })
}

function dayShortName(dayStartMs, todayStartMs, lang) {
  var s = strings(lang)
  if (Math.round((dayStartMs - todayStartMs) / DAY_MS) === 0) return s.today
  return s.weekdaysShort[new Date(dayStartMs).getDay()]
}

// ---------------------------------------------------------------- requests

function roundCoord(value) {
  return Math.round(Number(value) * 10000) / 10000
}

function hasCoordinates(location) {
  return !!location && isNum(Number(location.latitude)) && isNum(Number(location.longitude))
    && location.latitude !== null && location.longitude !== null
    && location.latitude !== "" && location.longitude !== ""
}

function coordQuery(location) {
  return "lat=" + roundCoord(location.latitude) + "&lon=" + roundCoord(location.longitude)
}

function forecastUrl(location) {
  var url = MET_BASE + "/locationforecast/2.0/complete?" + coordQuery(location)
  if (plausibleElevation(location.elevation)) url += "&altitude=" + Math.round(location.elevation)
  return url
}

// Metres above sea level that exist on Earth; anything else is not sent.
function plausibleElevation(value) {
  return isNum(value) && value >= -500 && value <= 9000
}

function nowcastUrl(location) {
  return MET_BASE + "/nowcast/2.0/complete?" + coordQuery(location)
}

function sunUrl(location, ms) {
  return MET_BASE + "/sunrise/3.0/sun?" + coordQuery(location) + "&date=" + localDateKey(ms)
    + "&offset=" + encodeURIComponent(utcOffsetString(ms))
}

function moonUrl(location, ms) {
  return MET_BASE + "/sunrise/3.0/moon?" + coordQuery(location) + "&date=" + localDateKey(ms)
    + "&offset=" + encodeURIComponent(utcOffsetString(ms))
}

// Place search text as sent: trimmed, at most MAX_SEARCH_LENGTH UTF-16
// units (the unit the location field counts in; place names are far
// shorter), and well-formed, since encodeURIComponent throws on a lone
// surrogate (one half of a pair cut at the limit, or malformed input).
var MAX_SEARCH_LENGTH = 100

function searchQuery(text) {
  var cut = String(text || "").trim().slice(0, MAX_SEARCH_LENGTH)
  var out = ""
  for (var i = 0; i < cut.length; i++) {
    var c = cut.charCodeAt(i)
    if (c >= 0xd800 && c <= 0xdbff) {
      var next = i + 1 < cut.length ? cut.charCodeAt(i + 1) : 0
      if (next >= 0xdc00 && next <= 0xdfff) out += cut.charAt(i) + cut.charAt(++i)
    } else if (c < 0xdc00 || c > 0xdfff) {
      out += cut.charAt(i)
    }
  }
  return out.trim()
}

// The location field's paste, read outside the shell: wl-paste asks for
// plain text (what TextEdit's own paste takes), the whole read has one
// second and stops at PASTE_MAX_BYTES (MAX_SEARCH_LENGTH UTF-16 units are
// at most 300 bytes of UTF-8), and pipefail makes a timed-out or failed
// read exit non-zero. timeout signals its whole process group, so wl-paste
// and the cat it forks end in time even when the shell kills the bash
// above them.
var PASTE_MAX_BYTES = 1024

function pasteCommand(primary) {
  var read = "wl-paste --no-newline" + (primary ? " --primary" : "") + " --type "
  return ["bash", "-o", "pipefail", "-c",
          "timeout 1 sh -c '" + read + "\"text/plain;charset=utf-8\" 2>/dev/null || " + read
          + "text/plain 2>/dev/null' | head -c " + PASTE_MAX_BYTES]
}

// Pasted text as one line for the location field: each line break (CRLF
// as one) and tab becomes a space, then it is cut to the room left
// without splitting a surrogate pair.
function oneLinePaste(raw, room) {
  var line = String(raw || "").replace(/\r\n/g, " ").replace(/[\t\r\n\u2028\u2029]/g, " ")
  var cut = line.slice(0, Math.max(0, room))
  var last = cut.charCodeAt(cut.length - 1)
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut
}

function geocodeUrl(query, lang) {
  return "https://geocoding-api.open-meteo.com/v1/search?name=" + encodeURIComponent(searchQuery(query))
    + "&count=6&format=json&language=" + strings(lang).geocode
}

// Size limits. API responses are collected in the shell's memory, so no
// response may hand over more than MAX_RESPONSE_BYTES, whatever the server
// sends: a small compressed response can expand to gigabytes, and a stream
// may never end. Real responses stay far below: the forecast is ~90 KB, the
// rest a few KB, and lightning grows with the strikes of the last two
// hours. Radar tiles (~3 KB) go to disk and have their own limit. Both are
// enforced outside curl, so they hold with any curl version (its own
// --max-filesize covers decompressed data only since curl 8.20).
var MAX_RESPONSE_BYTES = 8 * 1024 * 1024
var MAX_TILE_BYTES = 1024 * 1024

// argv running curl with `args` that passes on at most MAX_RESPONSE_BYTES
// of its output: head stops reading at the limit, then one more byte tells
// whether anything was cut off; once the pipe closes, curl ends on its next
// write. A cut-off body fails to parse like any other broken response.
function cappedCurl(args) {
  var script = 'max=$1; shift\n'
    + 'curl -q --proto =https --globoff "$@" | {\n'
    + '  head -c "$max"\n'
    + '  if (( $(head -c 1 | wc -c) )); then echo "response over $max bytes, cut off" >&2; fi\n'
    + '}\n'
  return ["bash", "-c", script, "bash", String(MAX_RESPONSE_BYTES)].concat(args)
}

// Which service a request kind goes to: yr.no's radar and lightning, SMHI
// and FMI warnings, or MET's API (forecast, nowcast, sun, moon, warnings).
// Throttling is per service.
function requestService(kind) {
  return kind === "yrObs" || kind === "yrNow" || kind === "lightning" ? "yr"
    : kind === "warnSmhi" ? "smhi" : kind === "warnFmiRss" || kind === "warnFmiAtom" ? "fmi" : "met"
}

// HTTP conditional request validators (ETag / Last-Modified): single-line
// printable text within a modest cap, never control characters (CR/LF would
// inject headers into curl -H).
var MAX_HTTP_VALIDATOR_CHARS = 1024

function validHttpValidator(value) {
  return typeof value === "string" && value.length <= MAX_HTTP_VALIDATOR_CHARS && !/[\x00-\x1f\x7f]/.test(value)
}

// argv for one request. `-D -` puts the response headers ahead of the body
// on stdout so Expires / Last-Modified / ETag reach parseHttpResponse; a
// proxy's CONNECT reply is left out of them. With both validators the
// server goes by the ETag (RFC 9110).
function curlCommand(url, lastModified, maxTime, agent, etag) {
  var args = ["-sS", "--compressed", "--max-time", String(maxTime || 10), "-A", agent, "-D", "-", "--suppress-connect-headers"]
  if (etag && validHttpValidator(etag)) args.push("-H", "If-None-Match: " + etag)
  if (lastModified && validHttpValidator(lastModified)) args.push("-H", "If-Modified-Since: " + lastModified)
  args.push("--url", url)
  return cappedCurl(args)
}

// argv for a place search: the body only, nothing on HTTP errors.
function geocodeCommand(query, lang, agent) {
  return cappedCurl(["-fsS", "--max-time", "5", "-A", agent, "--url", geocodeUrl(query, lang)])
}

// curl's -D - output → { status, headers, body }. Interim 1xx header blocks
// come before the response's own (curlCommand leaves out a proxy's CONNECT
// reply); everything after those is body, even if it looks like headers.
function parseHttpResponse(raw) {
  var rest = String(raw || "")
  var result = { status: 0, headers: {}, body: "" }
  var more = true
  while (more && /^HTTP\/[\d.]+ \d{3}/.test(rest)) {
    var sep = rest.indexOf("\r\n\r\n")
    var sepLen = 4
    if (sep < 0) { sep = rest.indexOf("\n\n"); sepLen = 2 }
    var block = sep < 0 ? rest : rest.slice(0, sep)
    rest = sep < 0 ? "" : rest.slice(sep + sepLen)
    var lines = block.split(/\r?\n/)
    result.status = parseInt(/^HTTP\/[\d.]+ (\d{3})/.exec(lines[0])[1], 10)
    more = result.status < 200
    result.headers = {}
    for (var i = 1; i < lines.length; i++) {
      var colon = lines[i].indexOf(":")
      if (colon > 0) {
        var hName = lines[i].slice(0, colon).trim().toLowerCase()
        var hVal = lines[i].slice(colon + 1).trim()
        if ((hName !== "etag" && hName !== "last-modified") || validHttpValidator(hVal))
          result.headers[hName] = hVal
      }
    }
  }
  result.body = rest
  return result
}

// Cache entry for one endpoint: what the next request needs plus the body.
//   { key, body, lastModified, expiresMs, fetchedMs }
// `key` identifies the request (coordinates, date) so a location change
// never reuses another place's data.
function isFresh(entry, key, nowMs) {
  return !!entry && entry.key === key && isNum(entry.expiresMs) && nowMs < entry.expiresMs
}

// Null for a 304 without a stored entry for the same key to renew. An
// Expires further ahead than MAX_CACHE_TTL_MS is cut to it, so one response
// cannot stop refreshes.
var MAX_CACHE_TTL_MS = 24 * 3600000

function cacheEntryFromResponse(previous, key, response, nowMs, fallbackTtlMs) {
  var expires = parseHttpDateMs(response.headers.expires)
  if (!isNum(expires)) expires = nowMs + (fallbackTtlMs || 30 * 60000)
  expires = Math.min(expires, nowMs + MAX_CACHE_TTL_MS)
  if (response.status === 304) {
    if (!previous || previous.key !== key) return null
    return { key: key, body: previous.body, lastModified: previous.lastModified,
             expiresMs: expires, fetchedMs: nowMs }
  }
  return { key: key, body: response.body, lastModified: response.headers["last-modified"] || "",
           expiresMs: expires, fetchedMs: nowMs }
}

// cache.json as loaded: what is kept is as the service itself stores it.
// A response entry needs its fields and a body that still reads as usable
// (an empty nowcast body records a place outside the radar area, HTTP 422);
// anything else is dropped and fetched again. Unknown keys go too.
var CACHE_RESPONSE_KINDS = ["forecast", "nowcast", "sun", "moon", "yrObs", "yrNow"]

function usableCacheEntry(kind, entry, nowMs) {
  if (!entry || typeof entry !== "object" || typeof entry.key !== "string" || typeof entry.body !== "string"
      || !plausibleTime(entry.expiresMs) || !plausibleTime(entry.fetchedMs)
      || (entry.lastModified !== undefined && !validHttpValidator(entry.lastModified))) return false
  if (kind === "nowcast" && entry.body === "") return true
  if (kind === "forecast" || kind === "nowcast") return usableTimeseries(kind, parseTimeseries(entry.body), nowMs)
  if (kind === "sun") return parseSun(entry.body, entry.fetchedMs) !== null
  if (kind === "moon") return parseMoon(entry.body, entry.fetchedMs) !== null
  return parseTileIndex(entry.body, nowMs).length > 0
}

function usableCache(parsed, nowMs) {
  var out = {}
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return out
  for (var i = 0; i < CACHE_RESPONSE_KINDS.length; i++) {
    var kind = CACHE_RESPONSE_KINDS[i]
    var entry = ownValue(parsed, kind)
    if (usableCacheEntry(kind, entry, nowMs))
      out[kind] = { key: entry.key, body: entry.body, lastModified: entry.lastModified || "",
                    expiresMs: entry.expiresMs, fetchedMs: entry.fetchedMs }
  }
  var elevations = ownValue(parsed, "elevations")
  if (elevations && typeof elevations === "object" && !Array.isArray(elevations)) {
    out.elevations = {}
    for (var place in elevations)
      if (place !== "__proto__" && place.length <= 64 && plausibleElevation(elevations[place])) out.elevations[place] = elevations[place]
  }
  var prefs = ownValue(parsed, "prefs")
  if (prefs && typeof prefs === "object" && !Array.isArray(prefs) && isNum(prefs.mapStep)) out.prefs = { mapStep: prefs.mapStep }
  return out
}

// The cache as written, within maxBytes: the largest responses are left out
// until it fits (they are fetched again), and the elevations only after all
// of them, so the preferences always stay.
function cacheText(cache, maxBytes) {
  var out = Object.assign({}, cache)
  var text = JSON.stringify(out) + "\n"
  if (fitsBytes(text, maxBytes)) return text
  var kinds = largestFirst(out, CACHE_RESPONSE_KINDS.filter(function(kind) { return !!out[kind] }))
  kinds.push("elevations")
  for (var i = 0; !fitsBytes(text, maxBytes) && i < kinds.length; i++) {
    delete out[kinds[i]]
    text = JSON.stringify(out) + "\n"
  }
  return text
}

// MET asks clients not to fire in sync; spread refreshes out a little.
function jitterMs(random) {
  return Math.floor((random === undefined ? Math.random() : random) * 120000)
}

// ---------------------------------------------------------------- symbols

// MET symbol codes are "<base>[_day|_night|_polartwilight]". Two bases are
// misspelled in the API itself ("lightssleet…", "lightssnow…").
function splitSymbol(code) {
  var s = scalarText(code)
  var m = /^([\s\S]*?)(?:_(day|night|polartwilight))?$/.exec(s)
  var base = m[1].replace(/^lights(?=s)/, "light")
  return { base: base, variant: m[2] || "" }
}

function parsePrecipBase(base) {
  var m = /^(light|heavy)?(rain|sleet|snow)(showers)?(andthunder)?$/.exec(base)
  if (!m) return null
  return { intensity: m[1] || "", kind: m[2], showers: !!m[3], thunder: !!m[4] }
}

function describeSymbol(code, lang) {
  var s = strings(lang)
  var base = splitSymbol(code).base
  var name = ownValue(s.symbols, base)
  if (name) return name
  var p = parsePrecipBase(base)
  if (!p) return base ? base.charAt(0).toUpperCase() + base.slice(1) : ""

  var g = s.precip
  var form = p.showers ? 1 : 0
  var text = (p.intensity ? g[p.intensity][form] + " " : "") + g[p.kind][form] + (p.thunder ? g.thunder : "")
  return text.charAt(0).toUpperCase() + text.slice(1)
}

// Precipitation family of a symbol ("rain", "sleet", "snow") or "".
function precipKind(code) {
  var p = parsePrecipBase(splitSymbol(code).base)
  return p ? p.kind : ""
}

// Nerd Font "weather" glyphs (Weather Icons). The 28 moon phases are
// contiguous from U+E38D (new) through U+E3A8 (waning crescent 6).
function moonGlyph(phaseDeg) {
  if (!isNum(phaseDeg)) return ""  // night_clear
  var index = Math.round((((phaseDeg % 360) + 360) % 360) / 360 * 28) % 28
  return String.fromCharCode(0xe38d + index)
}

// Clear and fair nights use the crescent, not the moon-phase glyphs: near
// full or new moon those are a plain disc or ring, which reads as a glitch in
// the bar. The phase glyph is shown in the footer.
function iconForSymbol(code) {
  var sym = splitSymbol(code)
  var night = sym.variant === "night"
  switch (sym.base) {
  case "clearsky":
  case "fair":
    if (night) return "\ue32b"  // night_clear
    return sym.base === "clearsky" ? "" : ""  // day_sunny / day_sunny_overcast
  case "partlycloudy":
    return night ? "" : ""  // night_alt_cloudy / day_cloudy
  case "cloudy":
    return ""
  case "fog":
    return ""
  }

  var p = parsePrecipBase(sym.base)
  if (!p) return ""
  if (p.showers) {
    if (p.kind === "rain") return p.thunder ? (night ? "" : "") : (night ? "" : "")
    if (p.kind === "sleet") return p.thunder ? (night ? "" : "") : (night ? "" : "")
    return p.thunder ? (night ? "" : "") : (night ? "" : "")
  }
  if (p.thunder) return ""  // thunderstorm
  if (p.kind === "rain") return p.intensity === "light" ? "" : ""  // sprinkle / rain
  if (p.kind === "sleet") return ""
  return ""  // snow
}

// The hero's sky colour for a symbol code: blue by a clear night, warm by a
// clear day, grey when overcast, cooler blues for rain and snow. Fixed like
// the radar's water tint; the panel mixes it into the theme's background.
var SKY_COLORS = {
  clearNight: "#4b5fc4", clearDay: "#f2a541", partlyNight: "#5b6699", partlyDay: "#c59b5a",
  cloudy: "#8a93a6", fog: "#9aa1a9", rain: "#3f86b8", sleet: "#6f9cc0", snow: "#a9c7e8", thunder: "#6a5aa8"
}
function skyColor(code) {
  var sym = splitSymbol(code)
  var night = sym.variant === "night"
  switch (sym.base) {
  case "clearsky":
  case "fair": return night ? SKY_COLORS.clearNight : SKY_COLORS.clearDay
  case "partlycloudy": return night ? SKY_COLORS.partlyNight : SKY_COLORS.partlyDay
  case "cloudy": return SKY_COLORS.cloudy
  case "fog": return SKY_COLORS.fog
  }
  var p = parsePrecipBase(sym.base)
  if (!p) return SKY_COLORS.cloudy
  if (p.thunder) return SKY_COLORS.thunder
  return SKY_COLORS[p.kind] || SKY_COLORS.cloudy
}

// CIELAB lightness (0–100) of a colour with r, g, b in 0–1 (a QML color).
function lightness(c) {
  var lin = function(v) { return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4) }
  var y = 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b)
  return y > 216 / 24389 ? 116 * Math.cbrt(y) - 16 : y * 24389 / 27
}

// Opacity for a faint mark in the text colour that lifts the background by
// the same lightness (7 L*) whatever the theme's contrast: about 7 % on a
// near-white-on-black theme, more on softer ones.
function faintGlyphAlpha(fg, bg) {
  var contrast = Math.abs(lightness(fg) - lightness(bg))
  return Math.max(0.05, Math.min(0.16, contrast > 0 ? 7 / contrast : 0.16))
}

// ---------------------------------------------------------------- wind

function compassIndex(deg) {
  return Math.round((((deg % 360) + 360) % 360) / 45) % 8
}

function windCompass(deg, lang) {
  return isNum(deg) ? strings(lang).compass[compassIndex(deg)] : ""
}

// MET gives the direction the wind blows *from*; the arrow shows where it goes.
function windArrow(deg) {
  return isNum(deg) ? ["↓", "↙", "←", "↖", "↑", "↗", "→", "↘"][compassIndex(deg)] : ""
}

// ---------------------------------------------------------------- precipitation

// Whole millimetres. A range rounds each end, with the upper end at least 1
// ("0–1 mm" for a trace), and collapses to one number when both ends round
// to the same value. A single amount under half a millimetre is "<1 mm".
function formatPrecip(amount, min, max) {
  if (!isNum(amount) || amount <= 0) {
    if (isNum(max) && max > 0) amount = 0
    else return ""
  }
  if (isNum(min) && isNum(max) && max > min) {
    var lo = Math.max(0, Math.round(min))
    var hi = Math.max(1, Math.round(max))
    return (lo < hi ? lo + "–" + hi : hi) + " mm"
  }
  var mm = Math.round(amount)
  return (mm < 1 ? "<1" : mm) + " mm"
}

// Chance of precipitation in quarters, 0–4, for the hourly pie: rounded to
// the nearest quarter, so under 13 % shows nothing.
function chanceQuarters(probability) {
  return isNum(probability) ? Math.max(0, Math.min(4, Math.round(probability / 25))) : 0
}

// The lit part of a `size` px chance pie with 1–3 quarters lit, clockwise
// from twelve o'clock, as whole-pixel rectangles {x, y, width, height}; the
// pie clips its disc to them, so the slice's straight edges stay sharp. At an
// odd size the middle column and row belong to the unlit disc.
function pieSlices(size, quarters) {
  var lo = Math.floor(size / 2)
  var hi = Math.ceil(size / 2)
  var right = { x: hi, y: 0, width: size - hi, height: size }
  if (quarters === 1) return [{ x: hi, y: 0, width: size - hi, height: lo }]
  if (quarters === 2) return [right]
  if (quarters === 3) return [right, { x: 0, y: hi, width: hi, height: size - hi }]
  return []
}

// The gust shadow behind a day's wind column in the hourly list: two
// outlines, the mean wind and the gust, each growing leftwards from the right
// edge on a 0–GUST_SHADOW_MAX m/s scale across `width`. Rows are `rowHeight`
// tall and `pitch` apart; an outline passes through the row centres and runs
// straight up and down to the top and bottom edges. A row without a gust
// (MET leaves it out a few days ahead) contributes only its mean.
var GUST_SHADOW_MAX = 30

function gustShadow(rows, width, rowHeight, pitch) {
  if (!rows || rows.length === 0 || !(width > 0)) return { mean: [], gust: [] }
  var height = (rows.length - 1) * pitch + rowHeight
  var x = function(speed) { return width - Math.min(speed, GUST_SHADOW_MAX) / GUST_SHADOW_MAX * width }
  var outline = function(speeds) {
    var points = [{ x: width, y: 0 }, { x: x(speeds[0]), y: 0 }]
    for (var i = 0; i < speeds.length; i++) points.push({ x: x(speeds[i]), y: i * pitch + rowHeight / 2 })
    points.push({ x: x(speeds[speeds.length - 1]), y: height }, { x: width, y: height })
    return points
  }
  var means = rows.map(function(r) { var s = r.wind ? r.wind.speed : null; return isNum(s) && s > 0 ? s : 0 })
  var gusts = rows.map(function(r, i) { var g = r.wind ? r.wind.gust : null; return isNum(g) ? Math.max(g, means[i]) : means[i] })
  return { mean: outline(means), gust: outline(gusts) }
}

// ---------------------------------------------------------------- parsing

// The byte ceiling also needs bounds on the objects and labels built from
// a response. MET's ten-day forecast and two-hour nowcast fit in 256 steps.
var MAX_TIMESERIES_STEPS = 256
var MAX_PLACE_NAME_CHARS = 256
var MAX_GEOCODE_RESULTS = 6

// Control characters and the Unicode line and paragraph separators (which
// a regex "." does not match) become spaces.
function boundedText(value, max) {
  return typeof value === "string" ? value.slice(0, max).replace(/[\x00-\x1f\x7f\u2028\u2029]/g, " ").trim() : ""
}

// Larger than any weather measurement: past it, arithmetic on the values
// (interpolation, ranges) could overflow to Infinity or NaN.
var MAX_MEASUREMENT = 1e6

// Keep scalar weather measurements, never arbitrary nested API objects.
function numericDetails(details) {
  var out = {}, count = 0
  if (!details || typeof details !== "object" || Array.isArray(details)) return out
  for (var key in details) {
    if (key.length > 64 || !isNum(details[key]) || Math.abs(details[key]) > MAX_MEASUREMENT) continue
    out[key] = details[key]
    if (++count >= 32) break
  }
  return out
}

// Qt 6.12's JSON.parse crashes the QML engine, and with it the whole shell,
// on an array of about 575 000 elements or more (large objects and deep
// nesting are fine). parseJson refuses text holding a longer array than
// this. Text too short to hold one (every element takes a character and a
// comma; real responses are under 100 KB), or with fewer commas than that
// in all, needs no closer look; otherwise one pass counts each array's
// commas, stepping over strings with indexOf.
var MAX_JSON_ARRAY = 250000

function jsonArraysWithin(text, max) {
  if (text.length <= 2 * max) return true
  var total = 0
  for (var at = text.indexOf(","); at >= 0 && total < max; at = text.indexOf(",", at + 1)) total++
  if (total < max) return true
  var commas = []
  for (var i = 0; i < text.length; i++) {
    var c = text.charCodeAt(i)
    if (c === 34) {                         // a string: to its closing quote
      var end = i
      do {
        end = text.indexOf('"', end + 1)
        if (end < 0) return true            // unterminated: JSON.parse refuses it
        var slashes = 0
        while (text.charCodeAt(end - 1 - slashes) === 92) slashes++
      } while (slashes % 2)
      i = end
    } else if (c === 91) {                  // [ counts its commas
      commas.push(0)
    } else if (c === 123) {                 // { doesn't
      commas.push(-1)
    } else if (c === 93 || c === 125) {
      commas.pop()
    } else if (c === 44 && commas.length && commas[commas.length - 1] >= 0) {
      if (++commas[commas.length - 1] >= max) return false
    }
  }
  return true
}

function parseJson(text) {
  try {
    var raw = String(text || "")
    if (!jsonArraysWithin(raw, MAX_JSON_ARRAY)) return null
    var parsed = JSON.parse(raw)
    return parsed && typeof parsed === "object" ? parsed : null
  } catch (e) {
    return null
  }
}

// Forecast/nowcast body → { updatedMs, steps: [{ ms, instant, period1, period6, period12 }], meta }
function parseTimeseries(text) {
  var data = parseJson(text)
  var series = data && data.properties && data.properties.timeseries
  if (!Array.isArray(series)) return null
  var steps = [], seen = {}
  for (var i = 0; i < series.length && steps.length < MAX_TIMESERIES_STEPS; i++) {
    var ts = series[i]
    if (!ts || typeof ts.time !== "string" || ts.time.length > 64) continue
    var ms = parseIsoMs(ts.time)
    if (!isNum(ms) || !ts.data || seen[ms]) continue
    seen[ms] = true
    steps.push({
      ms: ms,
      instant: numericDetails(ts.data.instant && ts.data.instant.details),
      period1: periodOf(ts.data.next_1_hours, 1),
      period6: periodOf(ts.data.next_6_hours, 6),
      period12: periodOf(ts.data.next_12_hours, 12)
    })
  }
  steps.sort(function(a, b) { return a.ms - b.ms })
  var meta = data.properties.meta || {}
  return { updatedMs: parseIsoMs(boundedText(meta.updated_at, 64)), steps: steps,
           meta: { radar_coverage: boundedText(meta.radar_coverage, 64) } }
}

// Whether a parsed forecast or nowcast says enough at nowMs to replace what
// is stored. A forecast's nearest step (the one the hero shows) needs a
// temperature and to be within three hours of now. A nowcast with radar
// coverage needs at least two steps from now on (as buildNowcast), starting
// about now and none beyond three hours, each with a precipitation rate,
// since a missing one would read as dry; MET's two other coverage states
// carry no rates and are shown as such.
var NOWCAST_COVERAGE = ["ok", "temporarily unavailable", "no coverage"]

function usableTimeseries(kind, parsed, nowMs) {
  if (!parsed || !Array.isArray(parsed.steps) || !isNum(nowMs)) return false
  if (kind === "forecast") {
    var nearest = nearestStep(parsed.steps, nowMs)
    return !!nearest && isNum(nearest.instant.air_temperature) && Math.abs(nearest.ms - nowMs) <= 3 * HOUR_MS
  }
  if (kind !== "nowcast") return false
  var coverage = parsed.meta ? parsed.meta.radar_coverage : ""
  if (NOWCAST_COVERAGE.indexOf(coverage) < 0) return false
  if (coverage !== "ok") return true
  // The radar's next two hours or so: from about now, nothing far ahead.
  var ahead = parsed.steps.filter(function(s) { return s.ms >= nowMs - 5 * 60000 })
  return ahead.length >= 2 && ahead[0].ms <= nowMs + 30 * 60000
    && ahead.every(function(s) { return isNum(s.instant.precipitation_rate) && s.ms <= nowMs + 3 * HOUR_MS })
}

function periodOf(block, hours) {
  if (!block) return null
  return {
    hours: hours,
    symbol: boundedText(block.summary && block.summary.symbol_code, 64),
    details: numericDetails(block.details)
  }
}

// The shortest period a step carries (1 h in the hourly range, else 6 h).
function stepPeriod(step) {
  return step.period1 || step.period6 || step.period12 || null
}

function nearestStep(steps, nowMs) {
  var best = null
  var bestDiff = Infinity
  for (var i = 0; i < steps.length; i++) {
    var diff = Math.abs(steps[i].ms - nowMs)
    if (diff < bestDiff) { best = steps[i]; bestDiff = diff }
  }
  return best
}

// The moon API answers for one date; the phase advances ~12.2°/day, which is
// accurate enough to pick glyphs for the next few nights.
function moonPhaseAt(moon, ms) {
  if (!moon || !isNum(moon.phaseDeg)) return NaN
  var days = (ms - moon.refMs) / DAY_MS
  return (((moon.phaseDeg + days * SYNODIC_DEG_PER_DAY) % 360) + 360) % 360
}

function parseMoon(text, dateMs) {
  var data = parseJson(text)
  var p = data && data.properties
  if (!p || !isNum(p.moonphase) || p.moonphase < 0 || p.moonphase > 360) return null
  // MET gives the phase at the start of the day's interval.
  var interval = data.when && Array.isArray(data.when.interval) ? data.when.interval : []
  var startMs = parseIsoMs(interval[0])
  return {
    phaseDeg: p.moonphase,
    refMs: isNum(startMs) ? startMs : localDayStart(dateMs, 0)
  }
}

// An event that doesn't happen that day (polar night, midnight sun) comes
// as { time: null }; null is taken the same way. Missing fields, malformed
// dates and other values are not valid events.
function validCelestialEvent(event) {
  if (event === null) return true
  if (!event || typeof event !== "object") return false
  return event.time === null
    || (typeof event.time === "string" && event.time.length <= 64 && isNum(parseIsoMs(event.time)))
}

// The answer for the day asked about at refMs (when given): a sunrise or
// sunset more than two days from it belongs to some other day.
function parseSun(text, refMs) {
  var data = parseJson(text)
  var p = data && data.properties
  if (!p || !validCelestialEvent(p.sunrise) || !validCelestialEvent(p.sunset)) return null
  var sun = {
    riseMs: p.sunrise ? parseIsoMs(p.sunrise.time) : NaN,
    setMs: p.sunset ? parseIsoMs(p.sunset.time) : NaN
  }
  if (isNum(refMs) && [sun.riseMs, sun.setMs].some(function(ms) { return isNum(ms) && Math.abs(ms - refMs) > 2 * 24 * HOUR_MS }))
    return null
  return sun
}

// ---------------------------------------------------------------- location

// A coordinate as a number or a string that is only a decimal number
// ("57.93"), else NaN: "58north" is not 58.
function coordinate(value) {
  if (isNum(value)) return value
  return typeof value === "string" && /^\s*-?\d{1,3}(\.\d{1,12})?\s*$/.test(value) ? Number(value) : NaN
}

// weather.json holds {"name", "latitude", "longitude"} (owned by
// omarchy-weather-location, shared with the built-in widget). Other keys are
// ignored. Null when the text is not such an object (empty or cut off, as
// while the file is being written), the name is not text, or the
// coordinates are not both absent or both valid: the setting is then
// unknown, never "no place set".
function parseLocationFile(raw) {
  var data = parseJson(raw)
  if (!data || Array.isArray(data)) return null
  if (data.name !== undefined && data.name !== null && typeof data.name !== "string") return null
  var latitude = null, longitude = null
  var hasLat = data.latitude !== undefined && data.latitude !== null
  var hasLon = data.longitude !== undefined && data.longitude !== null
  if (hasLat || hasLon) {
    latitude = coordinate(data.latitude)
    longitude = coordinate(data.longitude)
    if (!isNum(latitude) || !isNum(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null
  }
  return { name: boundedText(data.name, MAX_PLACE_NAME_CHARS), latitude: latitude, longitude: longitude }
}

// weather.json missing: no place set.
function unsetLocation() {
  return { name: "", latitude: null, longitude: null }
}

// The most each of these files may hold. A read takes in one byte more, so
// a larger file is seen as too large rather than cut short. Each covers the
// largest file written to it: omarchy-weather-location's for a picked
// place, FAVORITES_MAX places, and the cache and warning store, which are
// kept within theirs when written (cacheText, warningStoreTextWithin; two
// warning providers at their full MAX_WARNING_VERTICES take about 27 MB).
var LOCATION_FILE_MAX_BYTES = 16 * 1024
var FAVORITES_FILE_MAX_BYTES = 64 * 1024
var CACHE_FILE_MAX_BYTES = 16 * 1024 * 1024
var WARNINGS_FILE_MAX_BYTES = 32 * 1024 * 1024

// argv reading a file outside the shell, so no more than maxBytes + 1 bytes
// reach it: opened once, following links as Quickshell's FileView does, it
// must be a plain file, and head takes the bytes from what was opened.
// Exits 0 with them on stdout; 2 when the file is missing (ENOENT for it,
// its link target or a folder above: stat tells this apart from a folder
// that can't be searched; only its message's end is matched, never the
// path in it); 3 for anything else; and timeout's 124 when opening or
// reading stalls, as on a FIFO. Out of POSIX mode (POSIXLY_CORRECT), where
// a failed open would end the script.
function boundedReadCommand(path, maxBytes) {
  var script = 'set +o posix\nexport LC_ALL=C\n'
    + 'exec 2>/dev/null 3<"$1" || {\n'
    + '  if out=$(stat -L -- "$1" 2>&1 >/dev/null); then exit 3; fi\n'
    + '  case $out in *": No such file or directory") exit 2 ;; *) exit 3 ;; esac\n'
    + '}\n'
    + '[ -f /dev/fd/3 ] || exit 3\n'
    + 'exec head -c "$(($2 + 1))" <&3\n'
  return ["timeout", "5", "bash", "-c", script, "bash", String(path), String(maxBytes)]
}

// What a bounded read found: { kind, text } with kind "file" (text is the
// file's), "absent", "toolarge" or "unknown". bytes: its output's length.
function boundedReadResult(exitCode, bytes, text, maxBytes) {
  if (exitCode === 2) return { kind: "absent", text: "" }
  if (exitCode !== 0) return { kind: "unknown", text: "" }
  if (bytes > maxBytes) return { kind: "toolarge", text: "" }
  return { kind: "file", text: String(text) }
}

// argv writing stdin, `bytes` long, to a file whole or not at all: into a
// new file beside it, renamed into place only once all of it is there (a
// writer that stops early, as when the shell exits, leaves the file as it
// was), so a reader never sees part of it and a link in its place is
// replaced, not written through. Exits 0 once it is there.
function atomicWriteCommand(path, bytes) {
  var script = 'tmp=$(mktemp -- "$1.XXXXXX") || exit 1\n'
    + 'trap \'rm -f -- "$tmp"\' EXIT\n'
    + 'cat > "$tmp" && [[ $(stat -c %s -- "$tmp") == "$2" ]] && mv -fT -- "$tmp" "$1" && trap - EXIT\n'
  return ["timeout", "30", "bash", "-c", script, "bash", String(path), String(bytes)]
}

// Bytes of text as UTF-8 (a lone surrogate counts as the 3 bytes Qt writes
// in its place).
function utf8Length(text) {
  var s = String(text), n = 0
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i)
    if (c < 0x80) n += 1
    else if (c < 0x800) n += 2
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      n += 4
      i++
    } else n += 3
  }
  return n
}

function fitsBytes(text, maxBytes) {
  return text.length * 3 <= maxBytes || utf8Length(text) <= maxBytes
}

// keys of object, the largest as written (JSON, UTF-8) first.
function largestFirst(object, keys) {
  var size = {}
  keys.forEach(function(key) { size[key] = utf8Length(JSON.stringify(object[key])) })
  return keys.slice().sort(function(a, b) { return size[b] - size[a] })
}

// True when weather.json names no place (no name, no coordinates): the
// plugin then reports for wherever geo.omarchy.org places this network.
function isAutoLocation(location) {
  var l = location || {}
  return String(l.name || "") === "" && (l.latitude === null || l.latitude === undefined)
}

// The place to report for: weather.json's, or with none set there, the
// detected one (never saved, so the setting stays automatic).
function effectiveLocation(configured, detected) {
  return isAutoLocation(configured) && detected ? detected : configured
}

// Omarchy's geo service, which the built-in weather widget uses too. It
// answers in weather.json's shape: {"name", "latitude", "longitude", …}.
var GEO_URL = "https://geo.omarchy.org/"

function geoCommand(agent) {
  return cappedCurl(["-fsS", "--max-time", "4", "-A", agent, "--url", GEO_URL])
}

// geo.omarchy.org's answer → a location, or null when it holds no usable place.
function parseGeoLocation(raw) {
  var place = parseLocationFile(raw)
  if (!hasCoordinates(place) || Math.abs(place.latitude) > 90 || Math.abs(place.longitude) > 180) return null
  return place
}

function parseGeocodingResults(raw) {
  var data = parseJson(raw)
  var results = data && data.results
  if (!Array.isArray(results)) return []
  // Unique keys: the panel lists these in a ScriptModel, which needs them.
  var out = [], seen = {}
  for (var i = 0; i < results.length && out.length < MAX_GEOCODE_RESULTS; i++) {
    var r = results[i]
    if (!r || !isNum(r.latitude) || !isNum(r.longitude)
        || Math.abs(r.latitude) > 90 || Math.abs(r.longitude) > 180) continue
    var name = boundedText(r.name, MAX_PLACE_NAME_CHARS)
    if (!name) continue
    var key = name + "@" + r.latitude + "," + r.longitude
    if (seen[key]) continue
    seen[key] = true
    out.push({
      name: name,
      description: [boundedText(r.admin1, MAX_PLACE_NAME_CHARS), boundedText(r.country, MAX_PLACE_NAME_CHARS)]
        .filter(function(part) { return !!part }).join(", "),
      latitude: r.latitude,
      longitude: r.longitude,
      elevation: plausibleElevation(r.elevation) ? r.elevation : null,
      key: key
    })
  }
  return out
}

function locationCommit(text, suggestions, selectedIndex) {
  var name = String(text || "").trim()
  if (name === "") return null
  var choices = suggestions || []
  if (!choices.length) return null
  var index = Math.max(0, Math.min(parseInt(selectedIndex, 10) || 0, choices.length - 1))
  return choices[index]
}

// ---------------------------------------------------------------- favourites

// Favourite places, in the order added: { name, description, latitude,
// longitude, elevation }, the same shape as a search result. Stored in a
// file of this plugin's own (the current place lives in the shared
// weather.json). A place is identified by its rounded coordinates.
var FAVORITES_MAX = 8

function placeKey(place) {
  return place && hasCoordinates(place) ? roundCoord(place.latitude) + "," + roundCoord(place.longitude) : ""
}

function parseFavorites(text) {
  var data = parseJson(text)
  var list = Array.isArray(data) ? data : []
  var out = [], seen = {}
  for (var i = 0; i < list.length && out.length < FAVORITES_MAX; i++) {
    var f = list[i]
    if (!f || typeof f.name !== "string" || f.name.trim() === "") continue
    var lat = coordinate(f.latitude), lon = coordinate(f.longitude)
    if (!isNum(lat) || !isNum(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue
    var place = {
      name: boundedText(f.name, MAX_PLACE_NAME_CHARS),
      description: boundedText(f.description, 2 * MAX_PLACE_NAME_CHARS + 2),
      latitude: lat,
      longitude: lon,
      elevation: plausibleElevation(f.elevation) ? f.elevation : null
    }
    var key = placeKey(place)
    if (key === "" || seen[key]) continue
    seen[key] = true
    out.push(place)
  }
  return out
}

function isFavorite(favorites, place) {
  var key = placeKey(place)
  if (key === "") return false
  for (var i = 0; i < favorites.length; i++) if (placeKey(favorites[i]) === key) return true
  return false
}

function removeFavorite(favorites, key) {
  return favorites.filter(function(f) { return placeKey(f) !== key })
}

// Adds the place, or removes it if it is a favourite. A new place with a
// full list leaves the list unchanged.
function toggleFavorite(favorites, place) {
  if (isFavorite(favorites, place)) return removeFavorite(favorites, placeKey(place))
  if (!hasCoordinates(place) || favorites.length >= FAVORITES_MAX) return favorites
  return favorites.concat([{
    name: place.name,
    description: place.description || "",
    latitude: Number(place.latitude),
    longitude: Number(place.longitude),
    elevation: isNum(place.elevation) ? place.elevation : null
  }])
}

// Rows for the search dropdown while the field is empty: every favourite,
// the current place marked (shown dimmed).
function favoriteRows(favorites, location) {
  var current = placeKey(location)
  return favorites.map(function(f) {
    var key = placeKey(f)
    return Object.assign({}, f, { key: "fav@" + key, placeKey: key, current: key === current })
  })
}

// The favourite after (step 1) or before (step −1) the current place,
// wrapping; the first one when the current place isn't a favourite. Null
// when there is nowhere else to go.
function stepFavorite(favorites, location, step) {
  if (!favorites.length) return null
  var key = placeKey(location), at = -1
  for (var i = 0; i < favorites.length; i++) if (placeKey(favorites[i]) === key) at = i
  if (at < 0) return favorites[0]
  if (favorites.length === 1) return null
  var n = favorites.length
  return favorites[((at + (step < 0 ? -1 : 1)) % n + n) % n]
}

// ---------------------------------------------------------------- view model

// Sea-level pressure at `ms`, linear between the forecast steps around it;
// null outside them.
function pressureAt(steps, ms) {
  for (var i = 0; i + 1 < steps.length; i++) {
    var a = steps[i], b = steps[i + 1]
    if (ms < a.ms || ms > b.ms) continue
    var pa = a.instant.air_pressure_at_sea_level, pb = b.instant.air_pressure_at_sea_level
    if (!isNum(pa) || !isNum(pb)) return null
    return pa + (pb - pa) * (ms - a.ms) / (b.ms - a.ms)
  }
  return null
}

// The pressure bar's scale: 980–1046 hPa, the standard 1013 in the middle,
// low under 1000 and high over 1025.
var PRESSURE_SCALE = [980, 1046]
var PRESSURE_ZONES = [1000, 1025]

// Where `hpa` falls on the pressure bar's scale, 0–1.
function pressureFraction(hpa) {
  var f = (hpa - PRESSURE_SCALE[0]) / (PRESSURE_SCALE[1] - PRESSURE_SCALE[0])
  return Math.max(0, Math.min(1, f))
}

// Pressure now, where it stands, and its forecast change over the next 3
// hours. The arrow is flat under 1 hPa, and steep from 3 hPa. zone is 0 low,
// 1 normal, 2 high; mark is the value on the bar, edges where the zones meet.
function buildPressure(forecast, nowMs) {
  var now = pressureAt(forecast.steps, nowMs)
  if (now === null) return null
  var later = pressureAt(forecast.steps, nowMs + 3 * HOUR_MS)
  var change = later === null ? null : Math.round((later - now) * 10) / 10
  var arrow = change === null ? "" : Math.abs(change) < 1 ? "\u2192"
    : change > 0 ? (change >= 3 ? "\u2191" : "\u2197") : (change <= -3 ? "\u2193" : "\u2198")
  var value = Math.round(now)
  return {
    value: value,
    arrow: arrow,
    zone: value < PRESSURE_ZONES[0] ? 0 : value > PRESSURE_ZONES[1] ? 2 : 1,
    mark: pressureFraction(value),
    edges: [pressureFraction(PRESSURE_ZONES[0]), pressureFraction(PRESSURE_ZONES[1])]
  }
}

// The 1-hour forecast block `nowMs` falls in, or null.
function hourPeriodAt(steps, nowMs) {
  for (var i = steps.length - 1; i >= 0; i--) {
    var s = steps[i]
    if (s.period1 && s.ms <= nowMs && nowMs < s.ms + HOUR_MS) return s.period1
  }
  return null
}

// Values from the nearest step; the symbol from the hour now is in (the
// nearest step's own period when there is none), so from half past it still
// describes the present rather than the next hour.
function buildCurrent(forecast, nowcast, nowMs, lang) {
  var step = nearestStep(forecast.steps, nowMs)
  if (!step) return null
  var d = step.instant
  var period = hourPeriodAt(forecast.steps, nowMs) || stepPeriod(step)
  var symbol = period ? period.symbol : ""

  var values = {
    temp: d.air_temperature,
    feelsLike: d.apparent_air_temperature,
    windSpeed: d.wind_speed,
    windGust: d.wind_speed_of_gust,
    windDir: d.wind_from_direction,
    humidity: d.relative_humidity
  }

  // Nowcast's first step is an analysis at fetch time and the only one with
  // temperature, wind and humidity (later steps carry precipitation only).
  // It beats the hourly model while recent; older than NOWCAST_MAX_AGE_MS
  // (e.g. fetching has been failing) falls back to the model.
  var observed = nowcast && nowcast.steps.length ? nowcast.steps[0] : null
  if (observed && isNum(observed.instant.air_temperature)
      && nowMs - observed.ms <= NOWCAST_MAX_AGE_MS && observed.ms - nowMs <= 10 * 60000) {
    var n = observed.instant
    if (isNum(n.air_temperature)) values.temp = n.air_temperature
    if (isNum(n.apparent_air_temperature)) values.feelsLike = n.apparent_air_temperature
    if (isNum(n.wind_speed)) values.windSpeed = n.wind_speed
    if (isNum(n.wind_speed_of_gust)) values.windGust = n.wind_speed_of_gust
    if (isNum(n.wind_from_direction)) values.windDir = n.wind_from_direction
    if (isNum(n.relative_humidity)) values.humidity = n.relative_humidity
  }

  return {
    icon: iconForSymbol(symbol),
    sky: skyColor(symbol),
    description: describeSymbol(symbol, lang),
    temp: roundTemp(values.temp),
    feelsLike: roundTemp(values.feelsLike),
    wind: {
      speed: isNum(values.windSpeed) ? Math.round(values.windSpeed) : null,
      gust: isNum(values.windGust) ? Math.round(values.windGust) : null,
      dirDeg: isNum(values.windDir) ? values.windDir : null,
      dirLabel: windCompass(values.windDir, lang),
      arrow: windArrow(values.windDir)
    },
    humidity: isNum(values.humidity) ? Math.round(values.humidity) : null,
    pressure: buildPressure(forecast, nowMs)
  }
}

function buildRow(step, lang, sixHour) {
  var d = step.instant
  var period = sixHour ? step.period6 : stepPeriod(step)
  var pd = period ? period.details : {}
  var probability = isNum(pd.probability_of_precipitation) ? Math.round(pd.probability_of_precipitation) : null
  return {
    ms: step.ms,
    // A 6 h row names its span ("01–07"); other rows are a moment.
    hour: period && period.hours === 6 ? pad2(localHour(step.ms)) + "–" + pad2(localHour(step.ms + 6 * HOUR_MS))
      : pad2(localHour(step.ms)),
    periodHours: period ? period.hours : 1,
    icon: iconForSymbol(period ? period.symbol : ""),
    description: describeSymbol(period ? period.symbol : "", lang),
    temp: roundTemp(d.air_temperature),
    precip: {
      probability: probability,
      quarters: chanceQuarters(probability),
      text: formatPrecip(pd.precipitation_amount, pd.precipitation_amount_min, pd.precipitation_amount_max),
      kind: precipKind(period ? period.symbol : "")
    },
    wind: {
      speed: isNum(d.wind_speed) ? Math.round(d.wind_speed) : null,
      gust: isNum(d.wind_speed_of_gust) ? Math.round(d.wind_speed_of_gust) : null,
      dirDeg: isNum(d.wind_from_direction) ? d.wind_from_direction : null,
      arrow: windArrow(d.wind_from_direction)
    }
  }
}

// Kind ("rain", "sleet", "snow") for the precipitation column icon over the
// hourly rows: that of their most likely precipitation. With none in any
// symbol, snow when every row is at or below 0°, otherwise rain. "" when no
// row shows a chance pie or an amount.
function precipColumnKind(rows) {
  if (rows.every(function(row) { return row.precip.quarters === 0 && row.precip.text === "" })) return ""
  var best = null
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i]
    if (r.precip.kind && (best === null || (r.precip.probability || 0) > (best.precip.probability || 0))) best = r
  }
  var frozen = rows.length > 0 && rows.every(function(row) { return row.temp !== null && row.temp <= 0 })
  return best ? best.precip.kind : frozen ? "snow" : "rain"
}

// Sections for today and the following days. Today and tomorrow get rows
// every `hourStep` hours. The day after tomorrow, and any day where the
// hourly data (≈54–60 h, varies per run) runs out part-way, is shown
// entirely as 6-hour rows on MET's 6-hour steps (00/06/12/18 UTC, e.g.
// 02/08/14/20 in CEST), so a day never mixes the two and doesn't flip
// between layouts from one forecast run to the next.
function buildHourlyDays(forecast, nowMs, hourStep, dayCount, lang) {
  var step = Math.max(1, hourStep || 3)
  var todayStart = localDayStart(nowMs, 0)
  var lastHourlyMs = -Infinity
  for (var h = 0; h < forecast.steps.length; h++)
    if (forecast.steps[h].period1) lastHourlyMs = Math.max(lastHourlyMs, forecast.steps[h].ms)

  var days = []
  for (var offset = 0; offset < dayCount; offset++) {
    var start = localDayStart(nowMs, offset)
    var end = localDayStart(nowMs, offset + 1)
    var sixHour = offset >= 2 || lastHourlyMs < end - HOUR_MS
    var rows = []
    for (var i = 0; i < forecast.steps.length; i++) {
      var s = forecast.steps[i]
      // Upcoming times only: a row goes once its time is reached (the
      // hero shows the present).
      if (s.ms < start || s.ms >= end || s.ms <= nowMs) continue
      if (sixHour) {
        if (!s.period6 || new Date(s.ms).getUTCHours() % 6 !== 0) continue
      } else {
        if (!s.period1 || localHour(s.ms) % step !== 0) continue
      }
      rows.push(buildRow(s, lang, sixHour))
    }
    if (rows.length) days.push({ start: start, title: dayTitle(start, todayStart, lang), sixHour: sixHour, rows: rows })
  }
  // One icon heads the column (over the first day) for every day shown.
  var kind = precipColumnKind([].concat.apply([], days.map(function(day) { return day.rows })))
  days.forEach(function(day) { day.precipKind = kind })
  return days
}

// One row per local day. Precipitation sums non-overlapping periods (1 h
// where available, then 6 h). Temperatures span instants plus 6-hour
// min/max. The icon is MET's 12-hour symbol for the daytime: of the 12 h
// blocks inside the day, the one centred nearest midday (in Sweden 07–19 in
// winter and 08–20 in summer, as MET's later steps are at 00, 06, 12 and
// 18 UTC), the later of two as near (Finnish summer time: 09–21, not 03–15). A day without one, or that the forecast doesn't cover to its
// end (the last day, cut off part-way), is left out.
// Days from the local day start `fromStart` on (today when left out).
function buildLongRange(forecast, nowMs, dayCount, lang, fromStart) {
  var todayStart = localDayStart(nowMs, 0)
  var byDay = {}
  var order = []
  var coveredUntil = -Infinity
  // Where the forecast's periods end: a day ending later is cut off.
  var dataEnd = -Infinity
  for (var e = 0; e < forecast.steps.length; e++) {
    var st = forecast.steps[e]
    if (st.period1) dataEnd = Math.max(dataEnd, st.ms + HOUR_MS)
    if (st.period6) dataEnd = Math.max(dataEnd, st.ms + 6 * HOUR_MS)
  }

  function dayFor(ms) {
    var key = localDateKey(ms)
    if (!byDay[key]) {
      var d = new Date(ms)
      byDay[key] = { start: localDayStart(ms, 0), end: localDayStart(ms, 1),
                     midday: new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12).getTime(),
                     min: Infinity, max: -Infinity, precipTenths: 0, symbol: "", symbolDist: Infinity }
      order.push(key)
    }
    return byDay[key]
  }

  for (var i = 0; i < forecast.steps.length; i++) {
    var s = forecast.steps[i]
    if (s.ms < todayStart) continue
    var day = dayFor(s.ms)
    var t = s.instant.air_temperature
    if (isNum(t)) { day.min = Math.min(day.min, t); day.max = Math.max(day.max, t) }

    if (s.period6) {
      var d6 = s.period6.details
      if (isNum(d6.air_temperature_min)) day.min = Math.min(day.min, d6.air_temperature_min)
      if (isNum(d6.air_temperature_max)) day.max = Math.max(day.max, d6.air_temperature_max)
    }

    // In real time, so half-hour zones and clock changes are measured right.
    if (s.period12 && s.period12.symbol && s.ms + 12 * HOUR_MS <= day.end) {
      var dist = Math.abs(s.ms + 6 * HOUR_MS - day.midday)  // centre of the 12 h block vs midday
      // Steps are in time order, so on a tie the later block wins.
      if (dist <= day.symbolDist) { day.symbolDist = dist; day.symbol = s.period12.symbol }
    }

    var period = s.period1 || s.period6
    if (period && s.ms >= coveredUntil) {
      var amount = period.details.precipitation_amount
      // In whole tenths, MET's precision, so the sum is exact.
      if (isNum(amount)) day.precipTenths += Math.round(amount * 10)
      coveredUntil = s.ms + period.hours * HOUR_MS
    }
  }

  var out = []
  for (var k = 0; k < order.length && out.length < dayCount; k++) {
    var entry = byDay[order[k]]
    if (!entry.symbol || !isFinite(entry.min) || entry.end > dataEnd) continue
    if (isNum(fromStart) && entry.start < fromStart) continue
    out.push({
      start: entry.start,
      day: dayShortName(entry.start, todayStart, lang),
      // The day variant: the row stands for the day.
      icon: iconForSymbol(splitSymbol(entry.symbol).base + "_day"),
      min: roundTemp(entry.min),
      max: roundTemp(entry.max),
      // In whole millimetres as the hourly rows are ("<1 mm" for a trace).
      precip: entry.precipTenths > 0 ? formatPrecip(entry.precipTenths / 10) : ""
    })
  }
  return out
}

// The day list's shared temperature range for its bars, and maxChars: the
// longest max value with its degree sign, in characters (at least 2), which
// sizes the max column.
function longRangeScale(days) {
  var lo = Infinity
  var hi = -Infinity
  var maxChars = 2
  for (var i = 0; i < days.length; i++) {
    if (isNum(days[i].min)) lo = Math.min(lo, days[i].min)
    if (isNum(days[i].max)) {
      hi = Math.max(hi, days[i].max)
      maxChars = Math.max(maxChars, String(days[i].max).length + 1)
    }
  }
  if (!isFinite(lo)) return { min: 0, max: 1, maxChars: 2 }
  return { min: lo, max: Math.max(hi, lo + 1), maxChars: maxChars }
}

function kindWord(kind, lang) {
  var s = strings(lang)
  return kind === "rain" ? s.rain : kind === "sleet" ? s.sleet : kind === "snow" ? s.snow : s.precipitation
}

// When a change in the radar outlook comes, as said: minutes under an hour
// (at least 5, the radar's step), then the nearest half hour, "en timme",
// "1½ timme", "två timmar" (halves round up, so 75 min is 1½ hours and
// 105 min two hours; the outlook ends near two). The ½ keeps the longest
// line short enough for the radar row.
function nowcastWhen(minutes, lang) {
  var s = strings(lang)
  var m = Math.max(5, minutes)
  if (m < 60) return fill(s.nowcastMinutes, { n: m })
  var halfHours = Math.min(4, Math.round(m / 30))
  return s.nowcastHours[halfHours - 2]
}

// Radar nowcast → one sentence plus points for a sparkline. While MET's
// radar is down for the place, only that is said (unavailable, no points),
// so the row and its radar map button stay. Null when the place has no
// radar coverage or the data is too old to say anything.
function buildNowcast(nowcast, nowMs, lang) {
  if (!nowcast || !nowcast.meta) return null
  if (nowcast.meta.radar_coverage === "temporarily unavailable")
    return { summary: strings(lang).nowcastUnavailable, wet: false, points: [], unavailable: true }
  if (nowcast.meta.radar_coverage !== "ok") return null
  var points = []
  for (var i = 0; i < nowcast.steps.length; i++) {
    var s = nowcast.steps[i]
    if (s.ms < nowMs - 5 * 60000) continue
    var rate = s.instant.precipitation_rate
    points.push({
      minutes: Math.max(0, Math.round((s.ms - nowMs) / 60000)),
      rate: isNum(rate) ? rate : 0,
      kind: s.period1 ? precipKind(s.period1.symbol) : "",
      key: s.ms + ":" + (isNum(rate) ? rate : 0)
    })
  }
  if (points.length < 2) return null

  var s2 = strings(lang)
  var firstWet = -1
  for (var w = 0; w < points.length; w++) if (points[w].rate > 0) { firstWet = w; break }

  var summary
  if (firstWet < 0) {
    summary = s2.nowcastDry
  } else {
    var kind = kindWord(points[firstWet].kind, lang)
    if (firstWet === 0) {
      var firstDry = -1
      for (var d = 1; d < points.length; d++) if (points[d].rate <= 0) { firstDry = d; break }
      summary = firstDry < 0
        ? kind
        : fill(s2.nowcastStopping, { kind: kind, when: nowcastWhen(points[firstDry].minutes, lang) })
    } else {
      summary = fill(s2.nowcastStarting, { kind: kind, when: nowcastWhen(points[firstWet].minutes, lang) })
    }
  }

  return { summary: summary, wet: firstWet >= 0, points: points }
}

function buildSun(sun) {
  if (!sun) return null
  return { rise: isNum(sun.riseMs) ? localClock(sun.riseMs) : "—",
           set: isNum(sun.setMs) ? localClock(sun.setMs) : "—" }
}

function buildMoon(moon, nowMs, lang) {
  if (!moon) return null
  var phase = moonPhaseAt(moon, nowMs)
  return {
    icon: moonGlyph(phase),
    // Share of the disc that is lit: 0 % at new moon, 100 % at full.
    // Rounded down so "100 %" means actually full, not a day early.
    illumination: Math.floor((1 - Math.cos(phase * Math.PI / 180)) / 2 * 100 + 1e-9),
    // Up while waxing (lit share growing), down while waning.
    trend: phase < 180 ? "\u2191" : "\u2193"
  }
}

// Keys for the panel's lists (Quickshell ScriptModel, objectProp "key"),
// which keep a delegate only while its key is unchanged. A ScriptModel does
// not update a kept delegate's data, so the key must cover the content: a
// changed row gets a new key and is rebuilt, unchanged rows are left alone
// (a plain array rebuilds every row on every update).
function contentKey(item) {
  return JSON.stringify(item, function(name, value) { return name === "key" ? undefined : value })
}

function addListKeys(view) {
  for (var d = 0; d < view.days.length; d++) {
    var day = view.days[d]
    for (var r = 0; r < day.rows.length; r++) day.rows[r].key = contentKey(day.rows[r])
    day.key = contentKey(day)
  }
  for (var l = 0; l < view.longRange.length; l++) view.longRange[l].key = contentKey(view.longRange[l])
}

// Everything the QML shows, from parsed inputs:
//   { forecast, nowcast, sun, moon }  parsed with parseTimeseries/parseSun/parseMoon
//   location                          { name, latitude, longitude }
//   lang, nowMs, settings             { hourStep, hourlyDays, longRangeDays }
function buildView(input) {
  var lang = input.lang || "en"
  var settings = input.settings || {}
  var nowMs = input.nowMs
  var view = {
    lang: lang,
    ready: false,
    location: { name: input.location ? input.location.name || "" : "",
                set: hasCoordinates(input.location) },
    updatedAt: "",
    current: null,
    bar: { icon: "", text: "" },
    nowcast: null,
    days: [],
    longRange: [],
    longRangeScale: { min: 0, max: 1, maxChars: 2 },
    sun: buildSun(input.sun),
    moon: buildMoon(input.moon, nowMs, lang),
    // Not tied to the forecast: shown as soon as the location is known.
    warnings: buildWarnings(input.warnings, nowMs, lang),
    attribution: "\uf004 MET Norway"  // nf-fa-heart
  }
  var forecast = input.forecast
  if (!forecast || !forecast.steps.length) return view

  view.current = buildCurrent(forecast, input.nowcast, nowMs, lang)
  if (!view.current) return view
  view.ready = true
  view.updatedAt = isNum(forecast.updatedMs) ? localClock(forecast.updatedMs) : ""
  view.bar = {
    icon: view.current.icon,
    text: view.current.temp === null ? view.current.icon : view.current.icon + " " + view.current.temp + "°"
  }
  view.nowcast = buildNowcast(input.nowcast, nowMs, lang)
  // The first hourlyDays calendar days (from today) are hourly sections,
  // the days after them the overview: one split in time, so a day is in
  // one or the other whatever its rows (today has none left late in the
  // evening, and is then in neither).
  var hourlyDays = settings.hourlyDays || 3
  view.days = buildHourlyDays(forecast, nowMs, settings.hourStep || 3, hourlyDays, lang)
  view.longRange = buildLongRange(forecast, nowMs, settings.longRangeDays === undefined ? 10 : settings.longRangeDays, lang,
                                  localDayStart(nowMs, hourlyDays))
  view.longRangeScale = longRangeScale(view.longRange)
  addListKeys(view)
  return view
}

// ---------------------------------------------------------------- weather warnings

// Yellow, orange and red warnings for the location, from the national
// service of the country it is in: SMHI (Sweden), MET Norway, FMI (Finland).
// Fetched only while a panel is open (Service.qml); every check is
// conditional, so an unchanged feed costs a 304.
//   SMHI: all of Sweden as JSON with an outline per warning area. Its
//         Last-Modified changes on every regeneration, so only the ETag
//         gets a 304.
//   MET:  the server matches the point; only nb ("no") and English exist.
//   FMI:  the Atom feed carries every CAP message inline (≈400 KB gzipped)
//         and is republished with all of them several times a day. The RSS
//         index (≈1.5 KB) is checked first: when it lists only sea warnings
//         or none, the Atom feed isn't needed.
// Parsed warnings keep every language the provider has, so a language
// change re-reads them without a request. Sea warnings are dropped when
// parsing; SMHI's "Meddelande" level is never shown.
var SMHI_WARNINGS_URL = "https://opendata-download-warnings.smhi.se/ibww/api/version/1/warning.json"
var FMI_RSS_URL = "https://alerts.fmi.fi/cap/feed/rss_en-GB.rss"
var FMI_ATOM_URL = "https://alerts.fmi.fi/cap/feed/atom_en-GB.xml"
var WARNING_PROVIDERS = { SE: "smhi", NO: "met", FI: "fmi" }
var WARNING_PROVIDER_NAMES = { smhi: "SMHI", met: "MET Norway", fmi: "FMI" }
// SMHI events that only concern the sea (metadata/events.json). Anything
// else, including codes added later, goes through point matching.
var SMHI_SEA_EVENTS = ["WIND_SEA", "ICE_ACCRETION"]
var WARNING_LEVELS = { yellow: 1, orange: 2, red: 3 }
var MAX_WARNINGS = 64
// Per provider, all rings together. Real rings have hundreds of vertices
// (SMHI's and FMI's largest about 730 in December 2026).
var MAX_WARNING_VERTICES = 400000
// Per ring: a ring is stored as one list of coordinates, twice this long,
// which parseJson must be able to read back (MAX_JSON_ARRAY).
var MAX_RING_VERTICES = 100000
var MAX_WARNING_TEXT_CHARS = 1500
// Country outlines (map/countries.json, scripts/build-countries.py): a point
// within errorKm + this of a shared border is in both countries, since the
// source data itself is about that accurate.
var COUNTRY_MARGIN_KM = 1
// A point outside every outline (an outer island the source data lacks, a
// fjord shore the simplified coast cuts off) goes to the nearest country
// this close, and to any other within the margin of that distance; open sea
// further out gets no warnings. Røst, Norway's outermost inhabited island,
// is 43 km out; Tallinn is 64 km from Finland and stays out. Places across
// the Russian border (Sortavala, 33 km) are in reach, which is harmless:
// FMI's warnings are matched against their own areas.
var COUNTRY_SNAP_KM = 50

function metAlertsUrl(location, lang) {
  return MET_BASE + "/metalerts/2.0/current.json?" + coordQuery(location)
    + "&lang=" + (lang === "nb" ? "no" : "en") + "&geographicDomain=land"
}

// [lon, lat, lon, lat, …] ring, closed or not.
function inRing(ring, lon, lat) {
  var inside = false
  var n = ring.length
  for (var i = 0, j = n - 2; i < n; j = i, i += 2) {
    var xi = ring[i], yi = ring[i + 1], xj = ring[j], yj = ring[j + 1]
    if ((yi > lat) !== (yj > lat) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

// polygons: [[outer ring, hole, …], …]
function inPolygons(polygons, lon, lat) {
  for (var p = 0; p < polygons.length; p++) {
    var rings = polygons[p]
    if (!rings.length || !inRing(rings[0], lon, lat)) continue
    var hole = false
    for (var h = 1; h < rings.length && !hole; h++) hole = inRing(rings[h], lon, lat)
    if (!hole) return true
  }
  return false
}

// Shortest distance in km from the point to any ring edge.
function distanceToPolygonsKm(polygons, lon, lat) {
  var kx = 111.32 * Math.cos(lat * Math.PI / 180), ky = 111.32
  var best = Infinity
  for (var p = 0; p < polygons.length; p++) {
    for (var r = 0; r < polygons[p].length; r++) {
      var ring = polygons[p][r], n = ring.length
      for (var i = 0, j = n - 2; i < n; j = i, i += 2) {
        var ax = (ring[j] - lon) * kx, ay = (ring[j + 1] - lat) * ky
        var bx = (ring[i] - lon) * kx, by = (ring[i + 1] - lat) * ky
        var dx = bx - ax, dy = by - ay
        var len = dx * dx + dy * dy
        var t = len > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len)) : 0
        var ex = ax + t * dx, ey = ay + t * dy
        var d = ex * ex + ey * ey
        if (d < best) best = d
      }
    }
  }
  return Math.sqrt(best)
}

// Countries ("SE", "NO", "FI") whose provider to ask for the point: usually
// one; two near a shared border; none out at sea or elsewhere in the world.
function warningCountries(outlines, lat, lon) {
  var countries = outlines && outlines.countries
  if (!countries || !isNum(lat) || !isNum(lon)) return []
  var margin = (isNum(outlines.errorKm) ? outlines.errorKm : 0) + COUNTRY_MARGIN_KM
  var inside = [], dist = {}
  // Every outline counts for where the point is (Denmark is there so its
  // places aren't handed to Sweden); only those with a provider are asked.
  var codes = Object.keys(countries)
  for (var i = 0; i < codes.length; i++) {
    var polys = countries[codes[i]]
    if (!Array.isArray(polys)) continue
    if (inPolygons(polys, lon, lat)) inside.push(codes[i])
    else dist[codes[i]] = distanceToPolygonsKm(polys, lon, lat)
  }
  var out = inside.slice()
  var nearest = Infinity
  for (var c in dist) nearest = Math.min(nearest, dist[c])
  var reach = inside.length ? margin : (nearest <= COUNTRY_SNAP_KM ? nearest + margin : -1)
  for (var code in dist) if (dist[code] <= reach) out.push(code)
  return Object.keys(WARNING_PROVIDERS).filter(function(c) { return out.indexOf(c) >= 0 })
}

function warningText(value) {
  return boundedText(value, MAX_WARNING_TEXT_CHARS)
}

// { sv: "…", en: "…" } from a provider's multilingual object, known keys only.
function warningTexts(obj, langs) {
  var out = {}
  if (!obj || typeof obj !== "object") return out
  for (var i = 0; i < langs.length; i++) {
    var text = warningText(obj[langs[i]])
    if (text) out[langs[i]] = text
  }
  return out
}

// Picks a language from warningTexts, falling back to English, then any.
function warningTextFor(texts, lang) {
  if (!texts) return ""
  if (texts[lang]) return texts[lang]
  if (texts.en) return texts.en
  for (var k in texts) return texts[k]
  return ""
}

// GeoJSON Polygon / MultiPolygon / GeometryCollection → [[ring, hole…], …]
// with flat rings; counts vertices into budget.left and gives up past it.
function geoJsonPolygons(geometry, budget) {
  var out = []
  var addPolygon = function(rings) {
    if (!Array.isArray(rings)) return
    var poly = []
    for (var r = 0; r < rings.length; r++) {
      var ring = rings[r]
      if (!Array.isArray(ring) || ring.length < 4 || ring.length > MAX_RING_VERTICES || (budget.left -= ring.length) < 0) return
      var flatRing = []
      for (var k = 0; k < ring.length; k++) {
        var pt = ring[k]
        if (!Array.isArray(pt) || !isNum(pt[0]) || !isNum(pt[1])) return
        flatRing.push(Math.round(pt[0] * 1e5) / 1e5, Math.round(pt[1] * 1e5) / 1e5)
      }
      poly.push(flatRing)
    }
    if (poly.length) out.push(poly)
  }
  var walk = function(g, depth) {
    if (!g || typeof g !== "object" || depth > 3) return
    if (g.type === "Feature") walk(g.geometry, depth + 1)
    else if (g.type === "Polygon") addPolygon(g.coordinates)
    else if (g.type === "MultiPolygon" && Array.isArray(g.coordinates)) g.coordinates.forEach(addPolygon)
    else if (g.type === "GeometryCollection" && Array.isArray(g.geometries))
      g.geometries.forEach(function(s) { walk(s, depth + 1) })
  }
  walk(geometry, 0)
  return out
}

// A parsed warning, whatever the provider:
//   { id, level 1–3, title, advice: { lang: text }, startMs, endMs (null
//     when open-ended), areas: [{ name: { lang: text }, polygons }] }
// MET's warnings come already matched to the point and have areas: [].
// A parsed source: { warnings: […] }, or null when the body is unreadable.

function parseSmhiWarnings(text) {
  var data = parseJson(text)
  if (!Array.isArray(data)) return null
  var langs = ["sv", "en"]
  var budget = { left: MAX_WARNING_VERTICES }
  var warnings = []
  for (var i = 0; i < data.length && warnings.length < MAX_WARNINGS; i++) {
    var w = data[i]
    // Not a warning at all: the response is malformed, not empty.
    if (!w || typeof w !== "object") return null
    if (!w.event || SMHI_SEA_EVENTS.indexOf(w.event.code) >= 0 || !Array.isArray(w.warningAreas)) continue
    for (var a = 0; a < w.warningAreas.length && warnings.length < MAX_WARNINGS; a++) {
      var area = w.warningAreas[a]
      var level = area && area.warningLevel ? ownValue(WARNING_LEVELS, scalarText(area.warningLevel.code).toLowerCase()) : 0
      if (!level) continue
      var polygons = geoJsonPolygons(area.area, budget)
      if (!polygons.length) continue
      var advice = {}
      var descriptions = Array.isArray(area.descriptions) ? area.descriptions : []
      for (var d = 0; d < descriptions.length; d++) {
        var desc = descriptions[d]
        if (desc && desc.title && desc.title.code === "AFFECT") advice = warningTexts(desc.text, langs)
      }
      var endMs = parseIsoMs(area.approximateEnd)
      // One SMHI warning holds several areas, nested or one after the other
      // (an orange core inside a yellow area, a later phase): each is a row.
      warnings.push({
        id: "smhi:" + scalarText(w.id) + ":" + scalarText(area.id),
        level: level,
        title: warningTexts(area.eventDescription, langs),
        advice: advice,
        startMs: parseIsoMs(area.approximateStart),
        endMs: isNum(endMs) ? endMs : null,
        areas: [{ name: warningTexts(area.areaName, langs), polygons: polygons }]
      })
      var published = parseIsoMs(area.published)
      if (isNum(published)) warnings[warnings.length - 1].publishedMs = published
    }
  }
  return { warnings: warnings }
}

function metLevel(props) {
  var color = (scalarText(props.riskMatrixColor) || scalarText(props.awareness_level).split(";")[1] || "").trim().toLowerCase()
  return ownValue(WARNING_LEVELS, color) || 0
}

// The body is in one language, the one asked for in the URL.
function parseMetAlerts(text, lang) {
  var data = parseJson(text)
  if (!data || !Array.isArray(data.features)) return null
  var key = lang === "nb" ? "nb" : "en"
  var warnings = []
  for (var i = 0; i < data.features.length && warnings.length < MAX_WARNINGS; i++) {
    var f = data.features[i]
    if (!f || typeof f !== "object") return null
    var p = f.properties
    if (!p || p.geographicDomain === "marine") continue
    var level = metLevel(p)
    if (!level) continue
    var interval = f.when && Array.isArray(f.when.interval) ? f.when.interval : []
    var endMs = parseIsoMs(p.eventEndingTime || interval[1])
    var titles = {}, advice = {}, names = {}
    titles[key] = warningText([p.eventAwarenessName, p.description].map(warningText).filter(Boolean).join(": "))
    advice[key] = warningText([p.consequences, p.instruction].map(warningText).filter(Boolean).join(" "))
    names[key] = warningText(p.area)
    warnings.push({
      id: "met:" + warningText(p.id),
      level: level,
      title: titles,
      advice: advice,
      startMs: parseIsoMs(interval[0]),
      endMs: isNum(endMs) ? endMs : null,
      areas: [{ name: names, polygons: [] }]
    })
  }
  return { warnings: warnings }
}

// CDATA sections unwrapped in one pass (an unclosed one is kept as it is),
// then entities decoded.
function xmlText(value) {
  var text = String(value || ""), out = "", pos = 0
  for (;;) {
    var start = text.indexOf("<![CDATA[", pos)
    if (start < 0) break
    var end = text.indexOf("]]>", start + 9)
    if (end < 0) break
    out += text.slice(pos, start) + text.slice(start + 9, end)
    pos = end + 3
  }
  return (out + text.slice(pos))
    .replace(/&#x([0-9a-fA-F]+);/g, function(_, h) { return String.fromCharCode(parseInt(h, 16)) })
    .replace(/&#(\d+);/g, function(_, d) { return String.fromCharCode(parseInt(d, 10)) })
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
}

// Every <tag>…</tag> in xml (any prefix, attributes allowed), as inner text.
// One pass over xml: every search only moves forward (the end of an opening
// tag is the next ">", found once for all tags before it). An opening tag
// with no closing tag after it throws: the document is cut off or malformed,
// and the FMI parsers then read it as unreadable rather than as fewer items.
function xmlAll(xml, tag) {
  var open = new RegExp("<(?:\\w+:)?" + tag + "(?=[\\s/>])", "g")
  var close = new RegExp("</(?:\\w+:)?" + tag + ">", "g")
  var out = [], m, gt = -1
  while ((m = open.exec(xml)) !== null) {
    if (gt < open.lastIndex) gt = xml.indexOf(">", open.lastIndex)
    if (gt < 0) throw new Error("unclosed <" + tag + ">")
    if (xml.charAt(gt - 1) === "/") {  // <tag/>, <tag attr="…" />: empty
      out.push("")
      open.lastIndex = gt + 1
      continue
    }
    close.lastIndex = gt + 1
    var c = close.exec(xml)
    if (c === null) throw new Error("unclosed <" + tag + ">")
    out.push(xml.slice(gt + 1, c.index))
    open.lastIndex = close.lastIndex
  }
  return out
}

function xmlFirst(xml, tag) {
  var all = xmlAll(xml, tag)
  return all.length ? all[0] : ""
}

// FMI's RSS index: { ids: [CAP identifier], needsAtom }. needsAtom is false
// only when there are no items or every title is one of the sea-warning
// titles seen in the feed; anything unexpected fetches the Atom feed.
var FMI_SEA_TITLE = /^(Yellow|Orange|Red) [a-z ]+ warning for sea area: /
// Far more than FMI publishes at once; a longer feed is unreadable.
// A feed is read only whole (a cut-off one could read as having no
// warnings), with at most MAX_FMI_ENTRIES entries and ids of at most
// MAX_FMI_ID_CHARS.
var MAX_FMI_ENTRIES = 1000
var MAX_FMI_ID_CHARS = 256

function completeFeed(xml, root) {
  return new RegExp("<" + root + "[\\s>]").test(xml) && new RegExp("</(?:\\w+:)?" + root + ">\\s*$").test(xml)
}

function parseFmiRss(text) {
  try { return readFmiRss(text) } catch (e) { return null }
}

function readFmiRss(text) {
  var xml = String(text || "")
  if (!completeFeed(xml, "rss")) return null
  var items = xmlAll(xml, "item")
  if (items.length > MAX_FMI_ENTRIES) return null
  var ids = [], needsAtom = false
  for (var i = 0; i < items.length; i++) {
    var guid = xmlText(xmlFirst(items[i], "guid")).trim()
    if (guid.length > MAX_FMI_ID_CHARS) return null
    ids.push(guid)
    if (!FMI_SEA_TITLE.test(xmlText(xmlFirst(items[i], "title")).trim())) needsAtom = true
  }
  return { ids: ids, needsAtom: needsAtom }
}

var FMI_LANGS = { "fi-FI": "fi", "sv-FI": "sv", "en-GB": "en" }

// CAP polygon "lat,lon lat,lon …" → flat [lon, lat, …] ring, or null.
function capRing(text, budget) {
  var pairs = String(text).trim().split(/\s+/)
  if (pairs.length < 4 || pairs.length > MAX_RING_VERTICES || (budget.left -= pairs.length) < 0) return null
  var ring = []
  for (var i = 0; i < pairs.length; i++) {
    var ll = pairs[i].split(",")
    var lat = parseFloat(ll[0]), lon = parseFloat(ll[1])
    if (!isNum(lat) || !isNum(lon)) return null
    ring.push(Math.round(lon * 1e4) / 1e4, Math.round(lat * 1e4) / 1e4)
  }
  return ring
}

// FMI's Atom feed → { ids, warnings }. Each entry is a CAP alert with one
// <info> per language; land areas only (sea areas carry a METAREA geocode).
function parseFmiAtom(text) {
  try { return readFmiAtom(text) } catch (e) { return null }
}

function readFmiAtom(text) {
  var xml = String(text || "")
  if (!completeFeed(xml, "feed")) return null
  var budget = { left: MAX_WARNING_VERTICES }
  var ids = [], warnings = []
  var entries = xmlAll(xml, "entry")
  if (entries.length > MAX_FMI_ENTRIES) return null
  for (var e = 0; e < entries.length; e++) {
    var alert = xmlFirst(entries[e], "alert")
    var id = xmlText(xmlFirst(alert, "identifier")).trim()
    if (id.length > MAX_FMI_ID_CHARS) return null
    ids.push(id)
    if (warnings.length >= MAX_WARNINGS || xmlText(xmlFirst(alert, "status")).trim() !== "Actual"
        || xmlText(xmlFirst(alert, "msgType")).trim() === "Cancel") continue
    var infos = xmlAll(alert, "info")
    var title = {}, advice = {}, names = [], level = 0, startMs = NaN, endMs = NaN, areaPolys = null
    for (var i = 0; i < infos.length; i++) {
      var lang = ownValue(FMI_LANGS, xmlText(xmlFirst(infos[i], "language")).trim())
      if (!lang) continue
      var params = xmlAll(infos[i], "parameter")
      var impacts = ""
      for (var p = 0; p < params.length; p++) {
        var name = xmlText(xmlFirst(params[p], "valueName")).trim()
        var value = xmlText(xmlFirst(params[p], "value")).trim()
        if (name === "color") level = ownValue(WARNING_LEVELS, value.toLowerCase()) || level
        else if (name === "typicalImpacts") impacts = value
      }
      title[lang] = warningText(xmlText(xmlFirst(infos[i], "description")))
      advice[lang] = warningText(impacts)
      if (!isNum(startMs)) startMs = parseIsoMs(xmlText(xmlFirst(infos[i], "onset")).trim())
      if (!isNum(endMs)) endMs = parseIsoMs(xmlText(xmlFirst(infos[i], "expires")).trim())
      var areas = xmlAll(infos[i], "area")
      var collect = areaPolys === null
      if (collect) areaPolys = []
      for (var a = 0; a < areas.length; a++) {
        var land = !/<(?:\w+:)?valueName>\s*METAREA\s*</.test(areas[a])
        if (!names[a]) names[a] = {}
        names[a][lang] = warningText(xmlText(xmlFirst(areas[a], "areaDesc")))
        if (!collect) continue
        var rings = []
        if (land) {
          var polys = xmlAll(areas[a], "polygon")
          for (var r = 0; r < polys.length; r++) {
            var ring = capRing(xmlText(polys[r]), budget)
            if (ring) rings.push([ring])
          }
        }
        areaPolys.push(rings)
      }
    }
    if (!level || !areaPolys) continue
    var kept = []
    for (var k = 0; k < areaPolys.length; k++)
      if (areaPolys[k].length) kept.push({ name: names[k] || {}, polygons: areaPolys[k] })
    if (!kept.length) continue
    warnings.push({ id: "fmi:" + id, level: level, title: title, advice: advice,
                    startMs: startMs, endMs: isNum(endMs) ? endMs : null, areas: kept })
  }
  return { ids: ids, warnings: warnings }
}

// Whether FMI's RSS index and Atom feed list the same alerts, each as often.
function sameFmiIds(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
  var counts = Object.create(null)
  for (var i = 0; i < b.length; i++) {
    if (typeof b[i] !== "string") return false
    counts[b[i]] = (counts[b[i]] || 0) + 1
  }
  for (var j = 0; j < a.length; j++) {
    if (typeof a[j] !== "string" || !counts[a[j]]) return false
    counts[a[j]]--
  }
  return true
}

// warnings.json in the cache folder: the parsed sources with the validators
// for their next check, written only when a source changes.
//   { version, sources: { smhi|met|fmi: { key, etag, lastModified, warnings, ids? } } }
var WARNING_STORE_VERSION = 2

function warningStoreText(sources) {
  return JSON.stringify({ version: WARNING_STORE_VERSION, sources: sources }) + "\n"
}

// The warning store as written, within maxBytes: the largest providers'
// sources are left out until it fits (they are fetched again in full).
function warningStoreTextWithin(sources, maxBytes) {
  var out = Object.assign({}, sources)
  var text = warningStoreText(out)
  if (fitsBytes(text, maxBytes)) return text
  var providers = largestFirst(out, Object.keys(out))
  for (var i = 0; !fitsBytes(text, maxBytes) && i < providers.length; i++) {
    delete out[providers[i]]
    text = warningStoreText(out)
  }
  return text
}

// → the sources, or {} when the file is missing, from another version or
// not what it should be.
// Sources as the parsers above produce them, each within the parsers' own
// bounds. A source with any field or warning of another shape is left out
// whole, validators included, so it is fetched again in full rather than
// kept with warnings missing.
function parseWarningStore(text) {
  var data = parseJson(text)
  var out = {}
  if (!data || data.version !== WARNING_STORE_VERSION || !data.sources || typeof data.sources !== "object") return out
  for (var provider in WARNING_PROVIDER_NAMES) {
    var src = ownValue(data.sources, provider)
    if (!src || typeof src !== "object" || typeof src.key !== "string" || !Array.isArray(src.warnings)) continue
    if ((src.etag !== undefined && !validHttpValidator(src.etag))
        || (src.lastModified !== undefined && !validHttpValidator(src.lastModified))) continue
    if (src.ids !== undefined && !(Array.isArray(src.ids) && src.ids.length <= MAX_FMI_ENTRIES
        && src.ids.every(function(id) { return typeof id === "string" && id.length <= MAX_FMI_ID_CHARS }))) continue
    if (src.warnings.length > MAX_WARNINGS) continue
    var budget = { left: MAX_WARNING_VERTICES }
    var warnings = src.warnings.map(function(w) { return storedWarning(w, budget) })
    if (warnings.indexOf(null) >= 0) continue
    var clean = { key: src.key, etag: src.etag || "", lastModified: src.lastModified || "", warnings: warnings }
    if (src.ids !== undefined) clean.ids = src.ids.slice()
    out[provider] = clean
  }
  return out
}

function storedTexts(obj) {
  var out = {}
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return out
  for (var lang in obj) {
    var text = lang.length <= 8 && lang !== "__proto__" ? warningText(obj[lang]) : ""
    if (text) out[lang] = text
  }
  return out
}

function storedWarning(w, budget) {
  if (!w || typeof w !== "object" || typeof w.id !== "string" || w.id.length > 2 * MAX_FMI_ID_CHARS
      || [1, 2, 3].indexOf(w.level) < 0 || !Array.isArray(w.areas)) return null
  var time = function(v) { return v === null || plausibleTime(v) }
  if (!time(w.startMs) || !time(w.endMs)) return null
  var areas = []
  for (var a = 0; a < w.areas.length; a++) {
    var area = w.areas[a]
    if (!area || typeof area !== "object" || !Array.isArray(area.polygons)) return null
    var polygons = []
    for (var p = 0; p < area.polygons.length; p++) {
      var rings = area.polygons[p]
      if (!Array.isArray(rings)) return null
      for (var r = 0; r < rings.length; r++) {
        var ring = rings[r]
        if (!Array.isArray(ring) || ring.length < 8 || ring.length % 2 || ring.length > 2 * MAX_RING_VERTICES
            || (budget.left -= ring.length / 2) < 0
            || !ring.every(isNum)) return null
      }
      polygons.push(rings.map(function(ring) { return ring.slice() }))
    }
    areas.push({ name: storedTexts(area.name), polygons: polygons })
  }
  var out = { id: w.id, level: w.level, title: storedTexts(w.title), advice: storedTexts(w.advice),
              startMs: w.startMs, endMs: w.endMs, areas: areas }
  // As parsed: only SMHI's warnings have it.
  if (plausibleTime(w.publishedMs)) out.publishedMs = w.publishedMs
  return out
}

// When a warning was published: "14:05" today, "tis 14:05" in the past
// week, its date ("3 nov") before that.
function publishedClock(ms, nowMs, lang) {
  var s = strings(lang)
  var d = new Date(ms)
  var days = Math.round((localDayStart(nowMs) - localDayStart(ms)) / DAY_MS)
  if (days <= 0) return localClock(ms)
  if (days < 7) {
    var day = s.weekdaysShort[d.getDay()]
    return (lang === "en" ? day : day.toLowerCase()) + " " + localClock(ms)
  }
  return fill(s.dayDate, { day: d.getDate(), month: s.months[d.getMonth()], monthNumber: d.getMonth() + 1 })
}

// "18", "18:30", or with the weekday when it isn't today ("sön 06").
function warningClock(ms, nowMs, lang) {
  var d = new Date(ms)
  var clock = d.getMinutes() ? pad2(d.getHours()) + ":" + pad2(d.getMinutes()) : pad2(d.getHours())
  if (localDayStart(ms) === localDayStart(nowMs)) return clock
  var day = strings(lang).weekdaysShort[d.getDay()]
  // Weekdays are lower case mid-sentence in every language but English.
  return (lang === "en" ? day : day.toLowerCase()) + " " + clock
}

// The band's rows: warnings covering the point that haven't ended, worst
// first, then soonest. sources: { smhi, met, fmi } parsed sources (met only
// when it is for this point); providers: which of them apply here.
//   → [{ id, level, label, title, when, advice, area, provider, published, key }]
// (key: content key for the panel's list, as addListKeys)
function buildWarnings(input, nowMs, lang) {
  if (!input || !input.sources || !Array.isArray(input.providers)) return []
  var lat = Number(input.latitude), lon = Number(input.longitude)
  var s = strings(lang)
  var rows = []
  for (var p = 0; p < input.providers.length; p++) {
    var provider = input.providers[p]
    var source = input.sources[provider]
    var list = source && Array.isArray(source.warnings) ? source.warnings : []
    for (var i = 0; i < list.length; i++) {
      var w = list[i]
      if (isNum(w.endMs) && w.endMs <= nowMs) continue
      var area = null
      for (var a = 0; a < w.areas.length && !area; a++)
        if (provider === "met" || inPolygons(w.areas[a].polygons, lon, lat)) area = w.areas[a]
      if (!area || rows.some(function(r) { return r.id === w.id })) continue
      var started = !isNum(w.startMs) || w.startMs <= nowMs
      var when = !isNum(w.endMs) ? (started ? "" : warningClock(w.startMs, nowMs, lang))
        : started ? fill(s.warnUntil, { time: warningClock(w.endMs, nowMs, lang) })
        : warningClock(w.startMs, nowMs, lang) + " – " + warningClock(w.endMs, nowMs, lang)
      rows.push({
        id: w.id,
        level: w.level,
        label: s.warnLevels[w.level - 1],
        title: warningTextFor(w.title, lang),
        when: when,
        advice: warningTextFor(w.advice, lang),
        area: warningTextFor(area.name, lang),
        provider: WARNING_PROVIDER_NAMES[provider],
        // SMHI's publication time, which its terms ask to be shown.
        published: isNum(w.publishedMs) ? publishedClock(w.publishedMs, nowMs, lang) : "",
        startMs: isNum(w.startMs) ? w.startMs : 0
      })
    }
  }
  rows.sort(function(x, y) { return y.level - x.level || x.startMs - y.startMs })
  for (var k = 0; k < rows.length; k++) rows[k].key = contentKey(rows[k])
  return rows
}

// ---------------------------------------------------------------- radar map

// ---------------------------------------------------------------- lightning

// Lightning strikes in the Nordics from yr.no's lightning map (undocumented,
// like its radar tiles): the last 2 hours, which covers the radar loop's past
// plus the time a strike stays on the map.
var YR_LIGHTNING_URL = "https://www.yr.no/api/v0/lightning-events?fromHours=2"
// A strike's bolt shows in the frame it falls in, and dimmer in the next;
// a small dot marks it for this long.
var LIGHTNING_FRAME_MS = 5 * 60000
var LIGHTNING_TRAIL_MS = 10 * 60000
// Each kept strike gets a bolt shape; a big storm keeps its newest strikes.
var MAX_LIGHTNING_STRIKES = 8192

// yr.no's body: { historicalData: "[[time (s), lon, lat, …], …]" } (a JSON
// string inside JSON). → [{ ms, lat, lon, shape }] oldest first, or null
// when unreadable. Keeps the strikes the map can show: from the last two
// hours (the body may hold older ones), inside the coverage (any zoom
// step), at most MAX_LIGHTNING_STRIKES of the newest.
function parseLightning(text, nowMs) {
  if (!isNum(nowMs)) nowMs = Date.now()
  var data = parseJson(text)
  if (!data || typeof data.historicalData !== "string") return null
  var events = parseJson(data.historicalData)
  if (!Array.isArray(events)) return null
  var shown = []
  for (var i = 0; i < events.length; i++) {
    var e = events[i]
    if (Array.isArray(e) && isNum(e[0]) && isNum(e[1]) && isNum(e[2])
        && e[0] * 1000 >= nowMs - 2 * HOUR_MS && e[0] * 1000 <= nowMs + LIGHTNING_FRAME_MS
        && e[1] >= RADAR_COVERAGE.west - 1 && e[1] <= RADAR_COVERAGE.east + 1
        && e[2] >= RADAR_COVERAGE.south - 1 && e[2] <= RADAR_COVERAGE.north + 1) shown.push(i)
  }
  // Oldest first, strikes of the same second in yr.no's order.
  shown.sort(function(a, b) { return events[a][0] - events[b][0] || a - b })
  var out = [], seen = {}
  for (var j = shown.length - 1; j >= 0 && out.length < MAX_LIGHTNING_STRIKES; j--) {
    var s = events[shown[j]]
    var key = s[0] + "," + s[1] + "," + s[2]
    if (seen[key]) continue
    seen[key] = true
    out.push({ ms: s[0] * 1000, lon: s[1], lat: s[2], shape: lightningShape(lightningSeed(s[0], s[1], s[2])) })
  }
  return out.reverse()
}

// Which moment the map shows strikes for at a radar frame, or null for a
// forecast frame (strikes can't be forecast). Past frames: the frame's
// time. The newest observation ("now"): the latest strike data, which runs
// ahead of the radar.
function lightningMoment(frameMs, nowFrameMs, dataMs) {
  if (frameMs > nowFrameMs) return null
  return frameMs < nowFrameMs ? frameMs : Math.max(nowFrameMs, isNum(dataMs) ? dataMs : 0)
}

// Which strikes get a bolt at a moment (ms), from lightningPoints:
// { fresh, after }. Fresh: the moment's own 5 minutes; after: the 5
// minutes before (drawn dimmer). Newest first, a bolt within 10 px of one
// already chosen is left out, so a dense cell reads as separate bolts.
function lightningBolts(points, moment) {
  var fresh = [], after = [], chosen = []
  for (var i = points.length - 1; i >= 0; i--) {
    var p = points[i]
    var age = moment - p.ms
    if (age < 0) continue
    if (age >= 2 * LIGHTNING_FRAME_MS) break
    var near = false
    for (var d = 0; d < chosen.length && !near; d++)
      near = Math.abs(chosen[d].x - p.x) < 10 && Math.abs(chosen[d].y - p.y) < 10
    if (near) continue
    chosen.push(p)
    if (age < LIGHTNING_FRAME_MS) fresh.push(p)
    else after.push(p)
  }
  return { fresh: fresh, after: after }
}

// A bolt's shape in px, ending at the strike (0, 0): a jagged main channel
// from above, sometimes forking once or twice partway down. The same seed
// always gives the same bolt.
function lightningRandom(seed) {
  var a = seed >>> 0
  return function() {
    a = (a + 0x6D2B79F5) >>> 0
    var t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// Midpoint displacement: each pass kinks every segment sideways by up to
// `spread` of its length, so the zigzags come in several sizes.
function lightningJagged(rand, x0, y0, x1, y1, passes, spread) {
  var pts = [[x0, y0], [x1, y1]]
  for (var d = 0; d < passes; d++) {
    var next = [pts[0]]
    for (var i = 1; i < pts.length; i++) {
      var a = pts[i - 1], b = pts[i]
      var dx = b[0] - a[0], dy = b[1] - a[1]
      var len = Math.sqrt(dx * dx + dy * dy) || 1
      var off = (rand() - 0.5) * spread * len
      next.push([(a[0] + b[0]) / 2 - dy / len * off, (a[1] + b[1]) / 2 + dx / len * off])
      next.push(b)
    }
    pts = next
  }
  return pts
}

function lightningShape(seed) {
  var rand = lightningRandom(seed)
  var h = 13 + rand() * 9
  var main = lightningJagged(rand, (rand() - 0.5) * 8, -h, 0, 0, 3, 0.75)
  var branches = []
  var count = rand() < 0.5 ? (rand() < 0.3 ? 2 : 1) : 0
  for (var k = 0; k < count; k++) {
    var from = main[1 + Math.floor(rand() * Math.floor(main.length * 0.55))]
    var side = rand() < 0.5 ? -1 : 1
    var len = h * (0.3 + rand() * 0.35)
    var angle = (25 + rand() * 35) * Math.PI / 180
    branches.push(lightningJagged(rand, from[0], from[1],
      from[0] + side * Math.sin(angle) * len, from[1] + Math.cos(angle) * len, 2, 0.8))
  }
  return { main: main, branches: branches }
}

// A seed from a strike's time (s) and place, stable across views.
function lightningSeed(timeS, lon, lat) {
  return (Math.imul(timeS | 0, 2654435761) ^ Math.imul(Math.round(lon * 1e4), 40503) ^ Math.round(lat * 1e4)) >>> 0
}

// Strikes in a view's pixels, oldest first, dropping those more than
// `margin` px outside the width×height map.
function lightningPoints(strikes, view, width, height, margin) {
  var out = []
  if (!view) return out
  for (var i = 0; i < strikes.length; i++) {
    var w = worldTile(strikes[i].lat, strikes[i].lon, view.z)
    var x = w.x * view.px - view.left, y = w.y * view.px - view.top
    if (x < -margin || y < -margin || x > width + margin || y > height + margin) continue
    out.push({ x: x, y: y, ms: strikes[i].ms, shape: strikes[i].shape })
  }
  out.sort(function(a, b) { return a.ms - b.ms })
  return out
}

// ---------------------------------------------------------------- yr.no radar map

// A radar map like yr.no's: our own base map (tiles rendered from
// OpenStreetMap data by scripts/build-basemap.py, shipped in map/) with
// yr.no's radar tiles on top, in 5-minute steps: past observations followed
// by a 2-hour nowcast. The radar tiles come from yr.no's undocumented tile
// server. Everything uses the standard Web Mercator XYZ tile scheme.
var YR_TILES = "https://tiles.yr.no"
var YR_RADAR_OBS_INDEX = YR_TILES + "/api/precipitation-observations/available.json"
var YR_RADAR_NOWCAST_INDEX = YR_TILES + "/api/precipitation-nowcast/available.json"
// The radar tiles stop at zoom 6; at 7 they are drawn scaled up.
var YR_RADAR_ZOOM = 6
var MAP_TILE_PX = 256
// Pixels per base-map tile file, per zoom: twice the largest drawn size, so
// tiles stay sharp at monitor scale 2 (zoom 5 is drawn at most 196 px). As
// TILE_FILE_PX in scripts/build-basemap.py.
var MAP_TILE_FILE_PX = { 5: 392, 6: 512, 7: 512 }
// Credited after MET Norway, under the radar map.
var MAP_ATTRIBUTION = " · OpenStreetMap · yr.no"
// Zoom steps: which tiles, drawn at how many px per tile. Step 1 draws the
// zoom-6 tiles at 181 px (≈ zoom 5.5: shrinking keeps them sharp). Across
// the 659 px map: ≈1700 km, 1200 km, 850 km, 425 km. Their zooms are the
// ZOOMS that scripts/build-basemap.py renders.
var MAP_ZOOM_STEPS = [
  { z: 5, px: 0, overview: true, minPop: 150000 },  // px: fitted to the coverage
  { z: 6, px: 181, minPop: 70000 },
  { z: 6, px: 256, minPop: 40000 },
  { z: 7, px: 256, minPop: 10000 }
]
var MAP_DEFAULT_STEP = 1

// Where yr.no's radar has data (the Nordic radar network), measured from
// its tiles, which are white outside coverage. Views never leave this box,
// so the map never shows land where rain could not appear. Keep in sync
// with COVERAGE in scripts/build-basemap.py.
var RADAR_COVERAGE = { west: 0.5, south: 54.2, east: 35.5, north: 72.8 }

// The coverage box in tile units at zoom z.
function coverageTiles(z) {
  var nw = worldTile(RADAR_COVERAGE.north, RADAR_COVERAGE.west, z)
  var se = worldTile(RADAR_COVERAGE.south, RADAR_COVERAGE.east, z)
  return { x0: nw.x, y0: nw.y, x1: se.x, y1: se.y }
}

// Centre on c but keep a view of ±half inside [lo, hi]; centre the box if
// the view is bigger than it.
function clampCenter(c, lo, hi, half) {
  if (hi - lo <= 2 * half) return (lo + hi) / 2
  return Math.max(lo + half, Math.min(hi - half, c))
}

// What a width×height map shows at a zoom step:
//   { z, px, left, top, markerX, markerY, minPop }
// left/top: integer world-pixel offset of the view (world pixels = tile
// units × px). The overview frames the whole coverage; closer steps centre
// on the location, shifted as needed to stay inside the coverage, so the
// marker is not always in the middle.
// Boxes smaller than this (a panel mid-layout) get no view at all.
var MAP_MIN_BOX_PX = 64

function mapView(step, lat, lon, width, height) {
  if (!(width >= MAP_MIN_BOX_PX && height >= MAP_MIN_BOX_PX) || !isNum(lat) || !isNum(lon)) return null
  var s = MAP_ZOOM_STEPS[clampMapStep(step)]
  var b = coverageTiles(s.z)
  var px = s.overview
    ? Math.max(1, Math.min(MAP_TILE_PX, Math.floor(Math.min(width / (b.x1 - b.x0), height / (b.y1 - b.y0)))))
    : s.px
  var loc = worldTile(lat, lon, s.z)
  var cx = s.overview ? (b.x0 + b.x1) / 2 : clampCenter(loc.x, b.x0, b.x1, width / px / 2)
  var cy = s.overview ? (b.y0 + b.y1) / 2 : clampCenter(loc.y, b.y0, b.y1, height / px / 2)
  var left = Math.round(cx * px - width / 2)
  var top = Math.round(cy * px - height / 2)
  return { z: s.z, px: px, left: left, top: top,
           markerX: loc.x * px - left, markerY: loc.y * px - top, minPop: s.minPop }
}

function clampMapStep(step) {
  var n = parseInt(step, 10)
  if (isNaN(n)) return MAP_DEFAULT_STEP
  return Math.max(0, Math.min(MAP_ZOOM_STEPS.length - 1, n))
}

// Radar tiles for a view: their zoom (≤ 6) and px per radar tile. They share
// the view's world-pixel space, so left/top stay the same.
function radarView(view) {
  if (!view) return null
  var z = Math.min(view.z, YR_RADAR_ZOOM)
  return { z: z, px: view.px * Math.pow(2, view.z - z), left: view.left, top: view.top }
}

// Pixels to decode a base map tile at: its drawn size in device pixels
// (dpr = monitor scale), at most the file's size.
function mapTileDecodePx(tile, dpr) {
  var scale = isNum(dpr) && dpr > 0 ? dpr : 1
  return Math.min(Math.ceil(tile.size * scale), MAP_TILE_FILE_PX[tile.z])
}

// Base map tile, relative to the plugin folder.
function mapTilePath(tile) {
  return "map/tiles/" + tile.z + "/" + tile.x + "/" + tile.y + ".webp"
}

// Position in tile units at zoom z.
function worldTile(lat, lon, z) {
  var n = Math.pow(2, z)
  var latRad = lat * Math.PI / 180
  return {
    x: (lon + 180) / 360 * n,
    y: (1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2 * n
  }
}

// Tiles covering a width×height view ({ z, px, left, top }, as from mapView
// or radarView). left/top are integers, so neighbouring tiles meet without
// seams, and zoom levels drawn at matching scales (e.g. base z7 @256 px,
// radar z6 @512 px) line up exactly.
// Guarded against looping forever: a tile size of 0 makes both loop bounds
// -Infinity (and -Infinity + 1 is still -Infinity), which would hang the shell.
var MAP_MAX_TILES = 400

function viewTiles(view, width, height) {
  if (!view || !(view.px >= 1) || !isNum(view.left) || !isNum(view.top)
      || !(width >= 1) || !(height >= 1)) return []
  var z = view.z
  var tilePx = view.px
  var n = Math.pow(2, z)
  var left = view.left
  var top = view.top
  var x0 = Math.floor(left / tilePx), x1 = Math.floor((left + width - 1) / tilePx)
  var y0 = Math.floor(top / tilePx), y1 = Math.floor((top + height - 1) / tilePx)
  if ((x1 - x0 + 1) * (y1 - y0 + 1) > MAP_MAX_TILES) return []
  var tiles = []
  for (var tx = x0; tx <= x1; tx++) {
    for (var ty = y0; ty <= y1; ty++) {
      if (ty < 0 || ty >= n) continue
      var tile = { z: z, x: ((tx % n) + n) % n, y: ty, left: tx * tilePx - left, top: ty * tilePx - top, size: tilePx }
      tile.key = [tile.z, tile.x, tile.y, tile.left, tile.top, tile.size].join("/")
      tiles.push(tile)
    }
  }
  return tiles
}

// An index may only refer back to yr.no's HTTPS tile origin. Check again
// when building a download command, including for older cached indexes.
function isTileUrl(url) {
  return typeof url === "string" && url.length <= 1024 && url.indexOf(YR_TILES + "/") === 0
    && !/[\x00-\x20\x7f"\\]/.test(url)
}

function tileUrl(template, z, x, y) {
  return isTileUrl(template) ? template.replace("{z}", z).replace("{x}", x).replace("{y}", y) : ""
}

// Cache file name of a radar tile of a frame ({ timeMs, runId, forecast }).
function radarTileFile(tile, frame) {
  return "r_" + radarFrameId(frame) + "_" + tile.z + "_" + tile.x + "_" + tile.y + ".png"
}

// What makes a frame's images unique. Every index update has its own run id
// in the tile URL (…/<run id>/<time>/tiles/…). A forecast for the same time
// differs between runs, so forecast frames are keyed by run and time (or a
// loop would stitch different forecasts together, visible as rain jumping
// back and forth). An observation is the same image in every run, so it is
// keyed by time alone and stays cached across updates: only the newest
// observation and the new forecast need fetching.
function radarFrameId(frame) {
  return (frame.forecast && frame.runId ? frame.runId + "_" : "") + frame.timeMs
}

// Each run's id, from a tile URL template.
function tileRunId(template) {
  var m = /\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\//i.exec(String(template || ""))
  return m ? m[1].replace(/-/g, "").toLowerCase() : ""
}

var MAX_RADAR_INDEX_ENTRIES = 512
var MAX_RADAR_OBSERVATIONS = 36
var MAX_RADAR_FORECASTS = 24
// The counts above bound the work. Times further than this from now are no
// loop to show; a late radar within it still shows, with its delay note
// (radarDelayNote gives only the time of day, so this stays under a day).
var RADAR_WINDOW_MS = 12 * HOUR_MS

// Tile index body → [{ timeMs, template, runId }], oldest first. A valid
// loop covers recent observations and a two-hour forecast, not arbitrary
// history or thousands of nearly simultaneous frames.
function parseTileIndex(text, nowMs) {
  if (!isNum(nowMs)) nowMs = Date.now()
  var data = parseJson(text)
  var times = data && Array.isArray(data.times) ? data.times : []
  if (times.length > MAX_RADAR_INDEX_ENTRIES) return []
  var out = [], seen = {}
  for (var i = 0; i < times.length; i++) {
    if (!times[i] || typeof times[i].time !== "string" || times[i].time.length > 64) continue
    var ms = parseIsoMs(times[i].time)
    var template = times[i].tiles && times[i].tiles.png
    if (!isNum(ms) || Math.abs(ms - nowMs) > RADAR_WINDOW_MS || seen[ms] || !isTileUrl(template)) continue
    seen[ms] = true
    out.push({ timeMs: ms, template: template, runId: tileRunId(template) })
  }
  // Keep the nearest times before constructing a loop. The combined loop
  // below is separately bounded to 36 observations + 24 forecasts.
  out.sort(function(a, b) { return Math.abs(a.timeMs - nowMs) - Math.abs(b.timeMs - nowMs) })
  out = out.slice(0, MAX_RADAR_OBSERVATIONS + MAX_RADAR_FORECASTS)
  out.sort(function(a, b) { return a.timeMs - b.timeMs })
  return out
}

// How long ago our copy of the radar index may have been fetched for its
// loop to be shown. An older copy (the computer slept, the network is
// down) is worse than an empty map: it looks current but isn't. What
// counts is our fetch, not the newest observation: when yr.no itself runs
// late, the index just fetched is still the freshest radar there is.
var RADAR_MAX_AGE_MS = 30 * 60000
// yr.no's newest observation older than this is shown as late
// (radarDelayNote).
var RADAR_LATE_MS = 15 * 60000

// Whether a frame list (radarFrames) may be shown at nowMs: its index was
// fetched (fetchedMs) no more than RADAR_MAX_AGE_MS ago, it has an
// observation, and no refresh is still awaited (awaiting: the radar opened
// with a refresh under way).
function radarUsable(radar, nowMs, awaiting, fetchedMs) {
  if (awaiting || !radar || radar.nowIndex < 0 || !radar.frames.length) return false
  return isNum(fetchedMs) && nowMs - fetchedMs <= RADAR_MAX_AGE_MS
}

// A note when frames are missing from yr.no's loop (neighbours more than
// 1.5 steps apart, e.g. an outage), so the jumps in time aren't taken for a
// bug; "" otherwise.
function radarGapNote(frames, lang) {
  for (var i = 1; i < (frames || []).length; i++)
    if (frames[i].timeMs - frames[i - 1].timeMs > 1.5 * 5 * 60000) return strings(lang).radarGaps
  return ""
}

// "Radar från 13:15" when yr.no's newest observation (newestMs) is more than
// RADAR_LATE_MS old, so the ruler's "now" isn't taken for the present;
// "" otherwise.
function radarDelayNote(newestMs, nowMs, lang) {
  if (!isNum(newestMs) || !(newestMs > 0) || nowMs - newestMs <= RADAR_LATE_MS) return ""
  return fill(strings(lang).radarFrom, { time: localClock(newestMs) })
}

// A nowcast starts at the observation it was made from (its first frame is
// that observation). The two indexes can update at different times, so a
// fetch may bring observations newer than the nowcast's start. When the
// nowcast starts at most this long before the newest observation, with
// that observation among them, and its frames take the place of every
// newer observation and run past the newest, the loop leaves those
// observations out, so the forecast follows on from the frame it was made
// from. Otherwise no observation is left out for the nowcast.
var RADAR_NOWCAST_LAG_MS = 15 * 60000

// Observations, then nowcast frames after the last observation.
// nowIndex is the last observed frame (-1 without observations).
function radarFrames(obsText, nowcastText, nowMs) {
  if (!isNum(nowMs)) nowMs = Date.now()
  var nowcast = parseTileIndex(nowcastText, nowMs)
  var start = nowcast.length ? nowcast[0].timeMs : Infinity
  var obs = parseTileIndex(obsText, nowMs).filter(function(f) { return f.timeMs <= nowMs + LIGHTNING_FRAME_MS })
  var newest = obs.length ? obs[obs.length - 1].timeMs : -Infinity
  if (newest > start && newest - start <= RADAR_NOWCAST_LAG_MS && obs.some(function(f) { return f.timeMs === start })) {
    var forecastTimes = {}
    nowcast.slice(1, 1 + MAX_RADAR_FORECASTS).forEach(function(f) { forecastTimes[f.timeMs] = true })
    var replaced = obs.filter(function(f) { return f.timeMs > start })
    var lastForecast = nowcast[Math.min(nowcast.length - 1, MAX_RADAR_FORECASTS)].timeMs
    if (lastForecast > newest && replaced.every(function(f) { return forecastTimes[f.timeMs] }))
      obs = obs.filter(function(f) { return f.timeMs <= start })
  }
  obs = obs.slice(-MAX_RADAR_OBSERVATIONS)
  var lastObs = obs.length ? obs[obs.length - 1].timeMs : -Infinity
  var frames = []
  for (var i = 0; i < obs.length; i++)
    frames.push({ timeMs: obs[i].timeMs, template: obs[i].template, runId: obs[i].runId, forecast: false })
  var forecastCount = 0
  for (var j = 0; j < nowcast.length && forecastCount < MAX_RADAR_FORECASTS; j++) {
    if (nowcast[j].timeMs > lastObs) {
      frames.push({ timeMs: nowcast[j].timeMs, template: nowcast[j].template, runId: nowcast[j].runId, forecast: true })
      forecastCount++
    }
  }
  return { frames: frames, nowIndex: obs.length - 1 }
}

// The frame whose no-coverage areas the whole loop uses: its latest
// observation, or while the loop is still being assembled and that frame
// isn't yet, the newest one that is.
function radarCoverageIndex(loop) {
  var ready = loop.ready === undefined ? loop.frames.length : loop.ready
  return Math.max(0, Math.min(loop.nowIndex, ready - 1))
}

// Three rotating image slots give the next frame a whole source-frame
// interval to load before it is sampled. Two-frame loops use two slots.
// `ready`: of a loop still loading, the frames assembled so far (a prefix);
// slots never point past them.
function radarImageSlots(frames, frame, tick, ready) {
  var slots = [null, null, null]
  var n = Math.min(frames.length, ready === undefined ? frames.length : ready)
  var count = Math.min(3, n)
  if (!count) return { frames: slots, current: 0, upcoming: 0 }
  var current = tick % count
  frame = Math.min(frame, n - 1)
  for (var i = 0; i < count; i++) slots[(current + i) % count] = frames[(frame + i) % n]
  return { frames: slots, current: current, upcoming: (current + 1) % count }
}

// The radar loop's next position, one frame per timer tick: the next frame,
// or the first after the last. A loop still loading (`ready` of its frames
// assembled) waits on its newest frame instead, until more arrive; a frame
// left over from another, longer loop restarts at the first.
function radarStep(frame, tick, count, ready) {
  var n = ready === undefined ? count : Math.min(ready, count)
  if (count < 2 || n < 1) return { frame: 0, tick: tick }
  if (frame >= n) return { frame: 0, tick: tick + 1 }
  if (frame + 1 < n) return { frame: frame + 1, tick: tick + 1 }
  return n < count ? { frame: frame, tick: tick } : { frame: 0, tick: tick + 1 }
}

// Where a replacement loop carries on: the first of its frames at or after
// timeMs (loops shift by a frame or so per update), else the start.
function radarFrameAt(frames, timeMs) {
  for (var i = 0; i < frames.length; i++) if (frames[i].timeMs >= timeMs) return i
  return 0
}

// The time ruler on the yr.no map: one tick per frame. level is 1 at "now"
// (the last observed frame) and falls off linearly towards both ends. Ticks
// a whole number of hours from now get a stamp under the map ("−1 h", "Nu",
// "+1 h") and are drawn a little stronger. The key covers everything a tick
// draws, since a ScriptModel keeps a delegate with an unchanged key as it is.
function rulerTicks(frames, nowIndex, lang) {
  var n = (frames || []).length
  var now = Math.max(0, Math.min(n - 1, nowIndex))
  var reach = Math.max(now, n - 1 - now, 1)
  var out = []
  for (var i = 0; i < n; i++) {
    var level = Math.round((1 - Math.abs(i - now) / reach) * 1000) / 1000
    var offset = frames[i].timeMs - frames[now].timeMs
    var stamp = offset % HOUR_MS !== 0 ? ""
      : offset === 0 ? strings(lang).radarNow
      : (offset < 0 ? "\u2212" : "+") + Math.abs(offset) / HOUR_MS + " " + strings(lang).hour
    var forecast = !!frames[i].forecast
    out.push({ index: i, level: level, stamp: stamp, forecast: forecast,
               key: frames[i].timeMs + "|" + level + "|" + stamp + "|" + forecast })
  }
  return out
}

// "18:45" for an observed frame, "Prognos 19:15" for a nowcast frame.
function mapFrameLabel(frame, lang) {
  if (!frame) return ""
  return (frame.forecast ? strings(lang).forecastWord + " " : "") + localClock(frame.timeMs)
}

// Identifies a frame list by its frames' ids (radarFrameId), so two lists
// share a key only when they show the same images.
function radarFramesKey(frames) {
  var parts = []
  for (var i = 0; i < (frames || []).length; i++) parts.push(radarFrameId(frames[i]))
  return parts.join(",")
}

// ---- Pre-assembled radar frames. Decoding 20–25 tiles per frame, 4 times
// a second, is costly; one image the size of the map decodes ≈3× faster.
// ImageMagick (in Omarchy's base packages) assembles each frame once, in the
// background, after its tiles are downloaded.
//
// yr.no's tiles use a few flat colours: black (dry), white (outside
// coverage) and the rain palette. Scaled as they are, those would blend at
// every edge into colours that are none of them (rain fading into white
// reads as pale rain). So each frame is split before scaling: a rain image
// (palette colour, with dry and no-coverage transparent) and, for the
// loop's coverage frame, a mask (white outside coverage, black inside).
// Both are scaled by area averaging, so an edge pixel holds how much of it
// is rain or outside coverage, and the shader draws exactly that.

// Identifies a map view's geometry, so frames are rebuilt for a new view.
function mapViewKey(view, width, height) {
  return view ? [view.z, view.px, view.left, view.top, width, height].join("_") : ""
}

function radarFrameFile(frame, viewKey) {
  return "f_rain_" + radarFrameId(frame) + "_" + viewKey + ".png"
}

function radarMaskFile(frame, viewKey) {
  return "f_mask_" + radarFrameId(frame) + "_" + viewKey + ".png"
}

// A composed frame's file name, as the compose step accepts them: nothing
// else in the tiles folder is ever deleted by name.
function isRadarFrameFile(name) {
  return typeof name === "string" && /^f_[A-Za-z0-9_-]+\.png$/.test(name)
}

// Deletes composed frames by name from the tiles folder dir, behind the
// same guard as composing them (cacheGuardScript), so a folder linked
// elsewhere since startup is left alone.
function frameRemoveCommand(dir, names) {
  var script = 'set -euo pipefail\n'
    + 'dir=$1; cache=${dir%/*}; shift\n'
    + cacheGuardScript()
    + 'for f in "$@"; do rm -f -- "$dir/$f"; done\n'
  return ["bash", "-c", script, "bash", String(dir)].concat((names || []).filter(isRadarFrameFile))
}

// A file:// URL for an absolute path, each segment encoded, so a "#" or "?"
// in a folder name stays part of the path.
function fileUrl(path) {
  return "file://" + String(path).split("/").map(encodeURIComponent).join("/")
}

// One argument per image: "imageFile|tileFile:left:top|…" (the radar
// view's tiles for that frame). A rain image for each frame, then, given
// coverageFrame, the mask of that frame.
function frameComposeSpecs(radarTiles, frames, viewKey, coverageFrame) {
  var spec = function(file, frame) {
    var parts = [file]
    for (var i = 0; i < radarTiles.length; i++) {
      var t = radarTiles[i]
      parts.push(radarTileFile(t, frame) + ":" + t.left + ":" + t.top)
    }
    return parts.join("|")
  }
  var specs = []
  for (var f = 0; f < frames.length; f++) specs.push(spec(radarFrameFile(frames[f], viewKey), frames[f]))
  if (coverageFrame) specs.push(spec(radarMaskFile(coverageFrame, viewKey), coverageFrame))
  return specs
}

// Assemble missing images in a bounded worker pool (up to 6 on multi-core
// hosts), scaling tiles to the view's tile size by area averaging (-scale:
// exact pixel overlap; a 2x enlargement repeats each pixel). A rain image
// (f_rain_*) keeps the palette colours and makes dry and no-coverage
// transparent, on a transparent background. A mask (f_mask_*) keeps only
// no-coverage, white, with the rest black, as one grey channel. An image
// with a tile missing is left out rather than drawn with a hole. Only decode
// PNG tiles of at most 256x256, with a bounded canvas and pixel cache.
// Temporary output lives in a fresh private directory, never a planted .part
// link. When prune is enabled (default true), images and work folders older
// than 2 h are pruned first, so an image still wanted is assembled again
// rather than counted and then deleted. Runs in its own session (setsid) so
// SIGTERM cleanly kills all workers and ImageMagick children.
// Prints "<images> <images on disk>".
function frameComposeCommand(dir, width, height, tilePx, specs, prune) {
  if (!(width >= 1 && width <= 1024 && height >= 1 && height <= 1024 && tilePx >= 1 && tilePx <= 512))
    return ["false"]
  var pruneFlag = prune === false ? "0" : "1"
  var script = 'set -euo pipefail\n'
    + 'dir=$1; w=$2; h=$3; px=$4; prune=$5; cache=${dir%/*}; shift 5\n'
    + cacheGuardScript()
    + [
      'mkdir -p -- "$dir"',
      'work=""',
      'cleanup() {',
      '  trap "" TERM INT',
      '  kill -TERM -- -$$ 2>/dev/null || true',
      '  wait 2>/dev/null || true',
      '  [[ -n $work ]] && rm -rf -- "$work"',
      '}',
      'trap cleanup EXIT',
      'trap \'exit 143\' TERM INT',
      'if [[ $prune == 1 ]]; then',
      '  find "$dir" -maxdepth 1 -name "f_*.png" -mmin +120 -delete 2>/dev/null & wait $! 2>/dev/null || true',
      '  find "$dir" -maxdepth 1 -type d -name ".nw-frames.*" -mmin +120 -exec rm -rf -- {} + 2>/dev/null & wait $! 2>/dev/null || true',
      'fi',
      'work=$(mktemp -d "$dir/.nw-frames.XXXXXXXX")',
      'compose() {',
      '  local IFS="|"; local parts; read -ra parts <<< "$1"',
      '  [[ ${parts[0]} =~ ^f_[[:alnum:]_-]+[.]png$ ]] || return 1',
      '  local out="$dir/${parts[0]}" tmp="$work/${parts[0]}"',
      '  [[ -f $out && -s $out && ! -L $out ]] && return 0',
      '  local canvas=none split=(-transparent black -transparent white) opts=() kind=PNG32',
      '  if [[ ${parts[0]} == f_mask_* ]]; then',
      '    canvas=black split=(-fill black +opaque white)',
      '    opts=(-colorspace Gray -depth 8 -define png:color-type=0) kind=PNG',
      '  fi',
      '  local args=(-size "${w}x${h}" "xc:$canvas") p f l t geom',
      '  for p in "${parts[@]:1}"; do',
      '    IFS=: read -r f l t <<< "$p"',
      '    [[ $f =~ ^r_[[:alnum:]_-]+[.]png$ ]] || return 1',
      '    [[ -f $dir/$f && -s $dir/$f && ! -L $dir/$f ]] || return 0',
      '    printf -v geom "%+d%+d" "$l" "$t"',
      '    args+=("(" -limit width 256 -limit height 256 "png:$dir/$f"',
      '      -limit width 1024 -limit height 1024 "${split[@]}" -scale "${px}x${px}!" ")"',
      '      -geometry "$geom" -composite)',
      '  done',
      '  if magick -limit thread 1 -limit time 10 -limit width 1024 -limit height 1024 \\',
      '    -limit memory 128MiB -limit map 0 -limit disk 0 -limit list-length 2 \\',
      '    "${args[@]}" "${opts[@]}" -define png:compression-level=1 "$kind:$tmp" 2>/dev/null; then',
      '    mv -fT -- "$tmp" "$out"',
      '  else',
      '    rm -f -- "$tmp"',
      '    if command -v magick >/dev/null 2>&1; then',
      '      for p in "${parts[@]:1}"; do',
      '        IFS=: read -r f _ _ <<< "$p"',
      '        [[ -f $dir/$f && ! -L $dir/$f ]] || continue',
      '        magick -limit thread 1 -limit time 5 -limit width 256 -limit height 256 \\',
      '          -limit memory 64MiB -limit map 0 -limit disk 0 -limit list-length 1 \\',
      '          "png:$dir/$f" null: 2>/dev/null || rm -f -- "$dir/$f"',
      '      done',
      '    fi',
      '  fi',
      '}',
      'cpus=$(nproc 2>/dev/null || echo 4)',
      '[[ $cpus =~ ^[0-9]+$ ]] || cpus=4',
      'if (( cpus <= 4 )); then',
      '  workers=$cpus',
      'else',
      '  workers=$(( 4 + (cpus - 4) / 4 ))',
      '  if (( workers > 6 )); then workers=6; fi',
      'fi',
      'if (( workers < 1 )); then workers=1; fi',
      'active=0',
      'for spec in "$@"; do',
      '  out_name=${spec%%|*}',
      '  if [[ ! $out_name =~ ^f_[[:alnum:]_-]+[.]png$ ]]; then continue; fi',
      '  if [[ -f $dir/$out_name && -s $dir/$out_name && ! -L $dir/$out_name ]]; then continue; fi',
      '  if (( active >= workers )); then',
      '    finished=""',
      '    wait -n -p finished 2>/dev/null || true',
      '    if [[ -n ${finished:-} ]]; then active=$((active - 1)); else active=0; fi',
      '  fi',
      '  compose "$spec" &',
      '  active=$((active + 1))',
      'done',
      'wait || true',
      'made=0',
      'for spec in "$@"; do',
      '  out_name=${spec%%|*}',
      '  if [[ $out_name =~ ^f_[[:alnum:]_-]+[.]png$ && -f $dir/$out_name && -s $dir/$out_name && ! -L $dir/$out_name ]]; then made=$((made + 1)); fi',
      'done',
      'echo "$# $made"'
    ].join("\n") + "\n"
  return ["setsid", "bash", "-c", script, "bash", dir, String(width), String(height), String(tilePx), pruneFlag].concat(specs)
}

// Place labels for a map view. places.json names its columns in `fields`:
// the local name, one name_<lang> per label language, lat, lon, population
// and flags (1 capital, 2 city); rows most important first. A language
// without its own column gets the English names. Picks what the zoom level
// warrants and skips labels that would overlap each other or the marker's
// own label.
// charPx: average character width of the label font.
function mapLabels(places, view, width, height, lang, charPx, markerName) {
  if (!view || !(view.px >= 1) || !(charPx > 0)) return []
  var rows = places && Array.isArray(places.places) ? places.places : []
  var fields = places && Array.isArray(places.fields) ? places.fields : []
  var col = function(name) { return fields.indexOf(name) }
  var nameCol = [col("name_" + lang), col("name_en"), col("name")].filter(function(i) { return i >= 0 })[0]
  var latCol = col("lat"), lonCol = col("lon"), popCol = col("population"), flagsCol = col("flags")
  if (nameCol === undefined || latCol < 0 || lonCol < 0 || popCol < 0 || flagsCol < 0) return []
  var z = view.z
  var left = view.left
  var top = view.top
  var minPop = view.minPop
  var lineH = Math.round(charPx * 2.2)
  var taken = [{ x: view.markerX - 10, y: view.markerY - lineH / 2,
                 w: 24 + String(markerName || "").length * charPx, h: lineH }]
  var out = []
  for (var i = 0; i < rows.length && out.length < 40; i++) {
    var r = rows[i]
    var flags = r[flagsCol]
    if (!(flags & 1) && r[popCol] < minPop) continue
    var t = worldTile(r[latCol], r[lonCol], z)
    var x = t.x * view.px - left
    var y = t.y * view.px - top
    var name = r[nameCol]
    var w = 10 + name.length * charPx
    if (x < 4 || y < lineH || x + w > width - 4 || y > height - lineH) continue
    var box = { x: x - 4, y: y - lineH / 2, w: w + 4, h: lineH }
    var clash = false
    for (var k = 0; k < taken.length && !clash; k++) {
      var o = taken[k]
      clash = box.x < o.x + o.w && o.x < box.x + box.w && box.y < o.y + o.h && o.y < box.y + box.h
    }
    if (clash) continue
    taken.push(box)
    out.push({ text: name, x: Math.round(x), y: Math.round(y), capital: (flags & 1) === 1,
               key: name + "@" + Math.round(x) + "," + Math.round(y) })
  }
  return out
}

// Both the plugin cache root and its tiles child must be real directories.
// Parents above the plugin root may still be redirected by a dotfiles setup.
function cacheGuardScript() {
  return 'if [[ -L $cache || -L $dir || ( -e $cache && ! -d $cache ) || ( -e $dir && ! -d $dir ) ]]; then\n'
    + '  echo "nordic-weather: refusing a linked or invalid cache directory" >&2; exit 1\n'
    + 'fi\n'
}

// The cache files are this plugin's own: a link in their place is never
// ours, and a read would follow it to wherever it points. Such a link is
// removed before anything is read; anything else that isn't a plain file
// refuses the cache.
function cacheSetupCommand(cacheDir, settingsDir) {
  var script = 'set -euo pipefail\ncache=$1; dir="$cache/tiles"\nmkdir -p -- "$2"\n'
    + cacheGuardScript() + 'mkdir -p -- "$dir"\n'
    + 'for f in "$cache/cache.json" "$cache/warnings.json"; do\n'
    + '  if [[ -L $f ]]; then rm -f -- "$f"\n'
    + '  elif [[ -e $f && ! -f $f ]]; then echo "nordic-weather: refusing $f, not a file" >&2; exit 1; fi\n'
    + 'done\n'
  return ["bash", "-c", script, "bash", cacheDir, settingsDir]
}

// Stream missing radar tiles for a loop over one persistent HTTP/2 curl
// session (24 parallel transfers, per-transfer deadline 20 s, connect
// timeout 10 s) into a fresh private folder, moving each completed tile
// atomically into place (never writing through planted symlinks or .part
// files). Already-cached tiles are scanned first so warm reopens, zoom
// switches and offline/429 disk-only checks emit ready prefixes immediately.
// Only validated yr.no tile URLs (isTileUrl) and ASCII basenames enter
// curl.cfg; ulimit -f caps each tile to MAX_TILE_BYTES.
// Streams:
//   "ready <prefix>"                as contiguous frame prefixes finish
//   "throttled"                     immediately on HTTP 429 (stopping curl)
//   "done <fetched> <missing> <prefix>"  authoritative final disk scan
function radarDownloadCommand(dir, radarTiles, frames, agent, options) {
  var opts = options || {}
  var firstEmit = Math.max(1, parseInt(opts.firstEmit, 10) || 3)
  var stepEmit = Math.max(1, parseInt(opts.stepEmit, 10) || 3)
  var pruneFlag = opts.prune === false ? "0" : "1"
  var allowNet = opts.allowNetwork === false ? "0" : "1"
  var tiles = Array.isArray(radarTiles) ? radarTiles : []
  var list = Array.isArray(frames) ? frames : []
  var script = 'set -euo pipefail\n'
    + 'dir=$1; ua=$2; max=$3; first=$4; step=$5; prune=$6; allow_net=$7; tcount=$8; cache=${dir%/*}; shift 8\n'
    + cacheGuardScript()
    + [
      'mkdir -p -- "$dir"',
      'work=""',
      'cleanup() {',
      '  trap "" TERM INT',
      '  kill -TERM -- -$$ 2>/dev/null || true',
      '  wait 2>/dev/null || true',
      '  [[ -n $work ]] && rm -rf -- "$work"',
      '}',
      'trap cleanup EXIT',
      'trap \'exit 143\' TERM INT',
      'if [[ $prune == 1 ]]; then',
      '  find "$dir" -maxdepth 1 \\( -name "r_*.png" -o -name "r_*.png.part" \\) -mmin +120 -delete 2>/dev/null & wait $! 2>/dev/null || true',
      '  find "$dir" -maxdepth 1 -type d -name ".nw-tiles.*" -mmin +120 -exec rm -rf -- {} + 2>/dev/null & wait $! 2>/dev/null || true',
      'fi',
      'work=$(mktemp -d "$dir/.nw-tiles.XXXXXXXX")',
      '[[ $tcount =~ ^[0-9]+$ ]] || exit 1',
      '(( $# >= tcount )) || exit 1',
      'tz=(); tx=(); ty=()',
      'for (( ti = 0; ti < tcount; ti++ )); do',
      '  IFS=: read -r z x y <<< "$1"',
      '  [[ $z =~ ^[0-9]+$ && $x =~ ^[0-9]+$ && $y =~ ^[0-9]+$ ]] || exit 1',
      '  tz[ti]=$z; tx[ti]=$x; ty[ti]=$y',
      '  shift',
      'done',
      '(( $# % 2 == 0 )) || exit 1',
      'fcount=$(( $# / 2 ))',
      'if (( fcount == 0 || tcount == 0 )); then',
      '  printf "done 0 0 0\\n"',
      '  exit 0',
      'fi',
      'frame_ids=(); rem=(); req_file=(); req_frame=(); req_seen=(); req_n=0; fetched=0',
      'exec 3>"$work/curl.cfg"',
      'fi=0',
      'while (( $# >= 2 )); do',
      '  fid=$1; tmpl=$2; shift 2',
      '  [[ $fid =~ ^[[:alnum:]_-]+$ ]] || exit 1',
      '  frame_ids[fi]=$fid',
      '  rem[fi]=0',
      '  for (( ti = 0; ti < tcount; ti++ )); do',
      '    f="r_${fid}_${tz[ti]}_${tx[ti]}_${ty[ti]}.png"',
      '    [[ $f =~ ^r_[[:alnum:]_-]+[.]png$ ]] || exit 1',
      '    if [[ ! ( -f $dir/$f && -s $dir/$f && ! -L $dir/$f ) ]]; then',
      '      rem[fi]=$((rem[fi] + 1))',
      '      if [[ $allow_net == 1 && -n $tmpl ]]; then',
      '        u=${tmpl//\\{z\\}/${tz[ti]}}',
      '        u=${u//\\{x\\}/${tx[ti]}}',
      '        u=${u//\\{y\\}/${ty[ti]}}',
      '        printf \'url = "%s"\\noutput = "%s"\\n\' "$u" "$f" >&3',
      '        req_file[req_n]=$f',
      '        req_frame[req_n]=$fi',
      '        req_seen[req_n]=0',
      '        req_n=$((req_n + 1))',
      '      fi',
      '    fi',
      '  done',
      '  fi=$((fi + 1))',
      'done',
      'exec 3>&-',
      'prefix=0',
      'while (( prefix < fcount && rem[prefix] == 0 )); do prefix=$((prefix + 1)); done',
      'emitted=0',
      'if (( prefix > 0 )); then',
      '  printf "ready %d\\n" "$prefix"',
      '  emitted=$prefix',
      'fi',
      'if (( req_n > 0 )) && [[ $allow_net == 1 ]]; then',
      '  exec {fd}< <(',
      '    cd "$work" || exit 1',
      '    trap "" XFSZ',
      '    ulimit -f $((max / 1024)) || exit 1',
      '    exec setpriv --pdeathsig TERM stdbuf -oL curl -q --proto =https --globoff -sS --fail \\',
      '      --parallel --parallel-max 24 --connect-timeout 10 --max-time 20 --remove-on-error \\',
      '      -A "$ua" -K curl.cfg -w \'%{exitcode}\\t%{urlnum}\\t%{response_code}\\n\' 2>/dev/null || true',
      '  )',
      '  curl_pid=$!',
      '  while IFS=$\'\\t\' read -r ec unum code <&"$fd"; do',
      '    if [[ $code == 429 ]]; then',
      '      printf "throttled\\n"',
      '      kill -TERM "$curl_pid" 2>/dev/null || true',
      '      break',
      '    fi',
      '    [[ $unum =~ ^[0-9]+$ ]] || continue',
      '    (( unum >= 0 && unum < req_n )) || continue',
      '    (( req_seen[unum] == 0 )) || continue',
      '    req_seen[unum]=1',
      '    if [[ $ec == 0 ]]; then',
      '      f=${req_file[unum]}',
      '      if [[ -s $work/$f ]]; then',
      '        mv -fT -- "$work/$f" "$dir/$f"',
      '        fetched=$((fetched + 1))',
      '        fi=${req_frame[unum]}',
      '        if (( rem[fi] > 0 )); then rem[fi]=$((rem[fi] - 1)); fi',
      '        while (( prefix < fcount && rem[prefix] == 0 )); do prefix=$((prefix + 1)); done',
      '        if (( prefix > emitted )); then',
      '          if (( emitted < first && prefix >= first )) || (( emitted >= first && prefix - emitted >= step )) || (( prefix == fcount )); then',
      '            printf "ready %d\\n" "$prefix"',
      '            emitted=$prefix',
      '          fi',
      '        fi',
      '      fi',
      '    fi',
      '  done',
      '  exec {fd}<&-',
      '  wait "$curl_pid" 2>/dev/null || true',
      'fi',
      'missing=0',
      'final_prefix=0',
      'prefix_open=1',
      'for (( fi = 0; fi < fcount; fi++ )); do',
      '  fid=${frame_ids[fi]}',
      '  fmiss=0',
      '  for (( ti = 0; ti < tcount; ti++ )); do',
      '    f="r_${fid}_${tz[ti]}_${tx[ti]}_${ty[ti]}.png"',
      '    if [[ ! ( -f $dir/$f && -s $dir/$f && ! -L $dir/$f ) ]]; then',
      '      missing=$((missing + 1))',
      '      fmiss=1',
      '    fi',
      '  done',
      '  if (( prefix_open == 1 && fmiss == 0 )); then',
      '    final_prefix=$((final_prefix + 1))',
      '  else',
      '    prefix_open=0',
      '  fi',
      'done',
      'printf "done %d %d %d\\n" "$fetched" "$missing" "$final_prefix"'
    ].join("\n") + "\n"
  var cmd = ["setsid", "bash", "-c", script, "bash", dir, agent, String(MAX_TILE_BYTES),
             String(firstEmit), String(stepEmit), pruneFlag, allowNet, String(tiles.length)]
  for (var i = 0; i < tiles.length; i++)
    cmd.push(tiles[i].z + ":" + tiles[i].x + ":" + tiles[i].y)
  for (var j = 0; j < list.length; j++) {
    var tmpl = isTileUrl(list[j].template) ? list[j].template : ""
    cmd.push(radarFrameId(list[j]), tmpl)
  }
  return cmd
}

// One line for scripts (`omarchy-shell omarchy.weather summary`):
// "Alingsås · Klart 12° · Vind 2 m/s S · Uppehåll".
// Before there is data: the "fetching" / "choose a place" text.
function summaryText(view) {
  var note = notification(view)
  if (!note) {
    var s = strings(view ? view.lang : "en")
    return view && view.location && view.location.set ? s.fetching : s.noLocation
  }
  return note.headline.replace(/ {2}· {2}/g, " · ") + (note.body ? " · " + note.body.replace(/ {2}· {2}/g, " · ") : "")
}

// Right-click notification: headline "Alingsås · Klart 15°", body with wind
// and the radar outlook when known. Null until there is data.
function notification(view) {
  if (!view || !view.ready) return null
  var s = strings(view.lang)
  var c = view.current
  var headline = (view.location.name ? view.location.name + "  ·  " : "") + c.description + " " + c.temp + "°"
  // omarchy-notification-send parses options before its headline. This
  // boundary also covers a dash-leading fallback weather symbol.
  headline = headline.replace(/^-+/, "")
  var body = []
  if (c.wind.speed !== null) body.push(s.wind + " " + c.wind.speed + " m/s " + c.wind.dirLabel)
  if (view.nowcast && !view.nowcast.unavailable) body.push(view.nowcast.summary)
  return { glyph: c.icon, headline: headline, body: body.join("  ·  ") }
}

if (typeof module !== "undefined") {
  module.exports = {
    PLUGIN_ID: PLUGIN_ID,
    YR_RADAR_OBS_INDEX: YR_RADAR_OBS_INDEX,
    YR_RADAR_NOWCAST_INDEX: YR_RADAR_NOWCAST_INDEX,
    YR_RADAR_ZOOM: YR_RADAR_ZOOM,
    MAP_TILE_PX: MAP_TILE_PX,
    MAP_TILE_FILE_PX: MAP_TILE_FILE_PX,
    mapTileDecodePx: mapTileDecodePx,
    MAP_ATTRIBUTION: MAP_ATTRIBUTION,
    MAP_ZOOM_STEPS: MAP_ZOOM_STEPS,
    MAP_DEFAULT_STEP: MAP_DEFAULT_STEP,
    clampMapStep: clampMapStep,
    RADAR_COVERAGE: RADAR_COVERAGE,
    coverageTiles: coverageTiles,
    mapView: mapView,
    radarView: radarView,
    mapTilePath: mapTilePath,
    mapLabels: mapLabels,
    worldTile: worldTile,
    viewTiles: viewTiles,
    tileUrl: tileUrl,
    isTileUrl: isTileUrl,
    radarTileFile: radarTileFile,
    radarFrameId: radarFrameId,
    RADAR_MAX_AGE_MS: RADAR_MAX_AGE_MS,
    radarUsable: radarUsable,
    radarDelayNote: radarDelayNote,
    radarGapNote: radarGapNote,
    parseTileIndex: parseTileIndex,
    radarFrames: radarFrames,
    tileRunId: tileRunId,
    mapFrameLabel: mapFrameLabel,
    radarFramesKey: radarFramesKey,
    rulerTicks: rulerTicks,
    radarImageSlots: radarImageSlots,
    radarCoverageIndex: radarCoverageIndex,
    radarStep: radarStep,
    radarFrameAt: radarFrameAt,
    mapViewKey: mapViewKey,
    radarFrameFile: radarFrameFile,
    radarMaskFile: radarMaskFile,
    isRadarFrameFile: isRadarFrameFile,
    frameRemoveCommand: frameRemoveCommand,
    fileUrl: fileUrl,
    frameComposeSpecs: frameComposeSpecs,
    frameComposeCommand: frameComposeCommand,
    cacheSetupCommand: cacheSetupCommand,
    radarDownloadCommand: radarDownloadCommand,
    NOWCAST_BACKGROUND_MS: NOWCAST_BACKGROUND_MS,
    SMHI_WARNINGS_URL: SMHI_WARNINGS_URL,
    FMI_RSS_URL: FMI_RSS_URL,
    FMI_ATOM_URL: FMI_ATOM_URL,
    WARNING_PROVIDERS: WARNING_PROVIDERS,
    metAlertsUrl: metAlertsUrl,
    inPolygons: inPolygons,
    warningCountries: warningCountries,
    parseSmhiWarnings: parseSmhiWarnings,
    parseMetAlerts: parseMetAlerts,
    parseFmiRss: parseFmiRss,
    parseFmiAtom: parseFmiAtom,
    sameFmiIds: sameFmiIds,
    MAX_FMI_ENTRIES: MAX_FMI_ENTRIES,
    buildWarnings: buildWarnings,
    publishedClock: publishedClock,
    skyColor: skyColor,
    faintGlyphAlpha: faintGlyphAlpha,
    warningStoreText: warningStoreText,
    warningStoreTextWithin: warningStoreTextWithin,
    parseWarningStore: parseWarningStore,
    userAgent: userAgent,
    STRINGS: STRINGS,
    langFor: langFor,
    matchLang: matchLang,
    chooseLang: chooseLang,
    isAutoLocation: isAutoLocation,
    effectiveLocation: effectiveLocation,
    GEO_URL: GEO_URL,
    geoCommand: geoCommand,
    parseGeoLocation: parseGeoLocation,
    strings: strings,
    roundTemp: roundTemp,
    parseIsoMs: parseIsoMs,
    parseHttpDateMs: parseHttpDateMs,
    localDateKey: localDateKey,
    localDayStart: localDayStart,
    utcOffsetString: utcOffsetString,
    dayTitle: dayTitle,
    roundCoord: roundCoord,
    hasCoordinates: hasCoordinates,
    forecastUrl: forecastUrl,
    nowcastUrl: nowcastUrl,
    sunUrl: sunUrl,
    moonUrl: moonUrl,
    MAX_SEARCH_LENGTH: MAX_SEARCH_LENGTH,
    MAX_JSON_ARRAY: MAX_JSON_ARRAY,
    MAX_WARNING_VERTICES: MAX_WARNING_VERTICES,
    MAX_RING_VERTICES: MAX_RING_VERTICES,
    jsonArraysWithin: jsonArraysWithin,
    parseJson: parseJson,
    PASTE_MAX_BYTES: PASTE_MAX_BYTES,
    pasteCommand: pasteCommand,
    oneLinePaste: oneLinePaste,
    searchQuery: searchQuery,
    geocodeUrl: geocodeUrl,
    geocodeCommand: geocodeCommand,
    MAX_RESPONSE_BYTES: MAX_RESPONSE_BYTES,
    MAX_TILE_BYTES: MAX_TILE_BYTES,
    MAX_TIMESERIES_STEPS: MAX_TIMESERIES_STEPS,
    MAX_PLACE_NAME_CHARS: MAX_PLACE_NAME_CHARS,
    MAX_GEOCODE_RESULTS: MAX_GEOCODE_RESULTS,
    MAX_RADAR_OBSERVATIONS: MAX_RADAR_OBSERVATIONS,
    MAX_RADAR_FORECASTS: MAX_RADAR_FORECASTS,
    cappedCurl: cappedCurl,
    curlCommand: curlCommand,
    requestService: requestService,
    parseHttpResponse: parseHttpResponse,
    isFresh: isFresh,
    cacheEntryFromResponse: cacheEntryFromResponse,
    usableCache: usableCache,
    cacheText: cacheText,
    MAX_CACHE_TTL_MS: MAX_CACHE_TTL_MS,
    plausibleElevation: plausibleElevation,
    jitterMs: jitterMs,
    splitSymbol: splitSymbol,
    describeSymbol: describeSymbol,
    precipKind: precipKind,
    moonGlyph: moonGlyph,
    iconForSymbol: iconForSymbol,
    windCompass: windCompass,
    windArrow: windArrow,
    formatPrecip: formatPrecip,
    chanceQuarters: chanceQuarters,
    pieSlices: pieSlices,
    GUST_SHADOW_MAX: GUST_SHADOW_MAX,
    gustShadow: gustShadow,
    parseTimeseries: parseTimeseries,
    usableTimeseries: usableTimeseries,
    parseSun: parseSun,
    parseMoon: parseMoon,
    moonPhaseAt: moonPhaseAt,
    parseLocationFile: parseLocationFile,
    unsetLocation: unsetLocation,
    LOCATION_FILE_MAX_BYTES: LOCATION_FILE_MAX_BYTES,
    FAVORITES_FILE_MAX_BYTES: FAVORITES_FILE_MAX_BYTES,
    CACHE_FILE_MAX_BYTES: CACHE_FILE_MAX_BYTES,
    WARNINGS_FILE_MAX_BYTES: WARNINGS_FILE_MAX_BYTES,
    boundedReadCommand: boundedReadCommand,
    boundedReadResult: boundedReadResult,
    atomicWriteCommand: atomicWriteCommand,
    utf8Length: utf8Length,
    parseGeocodingResults: parseGeocodingResults,
    locationCommit: locationCommit,
    buildCurrent: buildCurrent,
    buildHourlyDays: buildHourlyDays,
    pressureAt: pressureAt,
    FAVORITES_MAX: FAVORITES_MAX,
    placeKey: placeKey,
    parseFavorites: parseFavorites,
    isFavorite: isFavorite,
    removeFavorite: removeFavorite,
    toggleFavorite: toggleFavorite,
    favoriteRows: favoriteRows,
    stepFavorite: stepFavorite,
    YR_LIGHTNING_URL: YR_LIGHTNING_URL,
    LIGHTNING_FRAME_MS: LIGHTNING_FRAME_MS,
    LIGHTNING_TRAIL_MS: LIGHTNING_TRAIL_MS,
    MAX_LIGHTNING_STRIKES: MAX_LIGHTNING_STRIKES,
    parseLightning: parseLightning,
    lightningMoment: lightningMoment,
    lightningBolts: lightningBolts,
    lightningPoints: lightningPoints,
    lightningShape: lightningShape,
    lightningSeed: lightningSeed,
    buildPressure: buildPressure,
    pressureFraction: pressureFraction,
    precipColumnKind: precipColumnKind,
    buildLongRange: buildLongRange,
    longRangeScale: longRangeScale,
    buildNowcast: buildNowcast,
    nowcastWhen: nowcastWhen,
    buildView: buildView,
    notification: notification,
    summaryText: summaryText,
    contentKey: contentKey
  }
}
