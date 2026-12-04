// The compiled .qsb files must match their GLSL source: run
// scripts/build-shaders (scripts/dev-sync does it automatically).
// The source fingerprint check runs anywhere; the byte comparison against a
// fresh compile needs qsb (qt6-shadertools) and skips without it, unless
// QSB_REQUIRED=1 (CI, .github/workflows/shaders.yml), which fails instead.
// The comparison reports the compiler and the SHA-256 of the source, the
// shipped .qsb and the fresh build.
const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const crypto = require("node:crypto")
const { spawnSync } = require("node:child_process")

const dir = path.join(__dirname, "..", "shaders")
const qsb = process.env.QSB || "/usr/lib/qt6/bin/qsb"
const qsbFound = (() => { try { fs.accessSync(qsb, fs.constants.X_OK); return true } catch { return false } })()
const qsbRequired = process.env.QSB_REQUIRED === "1"
const sha256 = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex")

for (const src of fs.readdirSync(dir).filter((f) => f.endsWith(".frag"))) {
  test(`${src}.qsb is built from the current source`, () => {
    const sum = sha256(path.join(dir, src))
    assert.ok(fs.existsSync(path.join(dir, src + ".qsb")), `${src}.qsb missing: run scripts/build-shaders`)
    const recorded = fs.readFileSync(path.join(dir, src + ".sha256"), "utf8").trim()
    assert.equal(recorded, sum, `${src} changed since its .qsb was built: run scripts/build-shaders`)
  })

  test(`${src}.qsb is what qsb compiles from the source`,
    { skip: !qsbFound && !qsbRequired && `shader binaries NOT verified: ${qsb} not found (qt6-shadertools)` }, (t) => {
      assert.ok(qsbFound, `${qsb} not found (qt6-shadertools), and QSB_REQUIRED=1`)
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nordic-qsb-"))
      try {
        const out = path.join(tmp, src + ".qsb")
        const shipped = path.join(dir, src + ".qsb")
        const run = spawnSync(qsb, ["--qt6", "-o", out, path.join(dir, src)], { encoding: "utf8" })
        const version = spawnSync(qsb, ["--version"], { encoding: "utf8" }).stdout.trim()
        assert.equal(run.status, 0, `${version} failed on ${src}:\n${run.stderr}${run.error || ""}`)
        t.diagnostic(`compiler: ${qsb} (${version}), qsb --qt6`)
        t.diagnostic(`source  ${sha256(path.join(dir, src))}  shaders/${src}`)
        t.diagnostic(`shipped ${sha256(shipped)}  shaders/${src}.qsb`)
        t.diagnostic(`fresh   ${sha256(out)}  (built now)`)
        assert.ok(fs.readFileSync(out).equals(fs.readFileSync(shipped)),
          `${src}.qsb differs from what ${version} builds: run scripts/build-shaders --force`)
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
      }
    })
}
