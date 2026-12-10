import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { after, test } from "node:test"
import { annotation, checkFile, escapeMarkdown, patterns, run, select, summary, walk } from "../src/main.js"

const ENGINE = fs.readFileSync(new URL("../src/engine/yamlCheck.js", import.meta.url), "utf8")
const MAIN = fs.readFileSync(new URL("../src/main.js", import.meta.url), "utf8")

// every test repo lives under one temporary folder, removed when the tests end
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "wmc-"))
after(() => fs.rmSync(TMP, { recursive: true, force: true }))

function repo(files) {
  const root = fs.mkdtempSync(path.join(TMP, "r-"))
  for (const [p, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true })
    fs.writeFileSync(path.join(root, p), text)
  }
  return root
}

function go(files, inputs = {}) {
  const root = repo(files)
  const out = path.join(root, "..", `${path.basename(root)}-out`)
  const sum = path.join(root, "..", `${path.basename(root)}-sum`)
  const env = { GITHUB_WORKSPACE: root, GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: sum }
  for (const [k, v] of Object.entries(inputs)) env[`INPUT_${k.toUpperCase()}`] = v
  let log = ""
  const code = run(env, (s) => { log += s })
  const outputs = fs.existsSync(out) ? Object.fromEntries(fs.readFileSync(out, "utf8").trim().split("\n").map((l) => l.split("="))) : {}
  return { code, log, outputs, summary: fs.existsSync(sum) ? fs.readFileSync(sum, "utf8") : "" }
}

const TARGET = `on: pull_request_target
permissions:
  contents: read
jobs:
  build:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - name: Greet
        run: echo "\${{ github.event.pull_request.title }}"
`
const CLEAN = `on: push
permissions:
  contents: read
jobs:
  test:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@v5
        with:
          persist-credentials: false
      - run: npm test
`
const REMOVED = `apiVersion: v1
kind: Namespace
metadata:
  name: shop
---
apiVersion: extensions/v1beta1
kind: Deployment
metadata:
  name: web
  namespace: shop
spec:
  template:
    spec:
      containers:
        - name: web
          image: nginx:1.27
`

test("a high finding on a step is annotated on that step's line and fails the step", () => {
  const r = go({ ".github/workflows/t.yml": TARGET })
  assert.equal(r.code, 1)
  const line = r.log.split("\n").find((l) => l.startsWith("::error ") && l.includes("Untrusted input in a run script"))
  assert.ok(line, r.log)
  assert.match(line, /file=\.github\/workflows\/t\.yml,line=9,title=High%3A Untrusted input in a run script \(Job build%2C step Greet\)::/)
  assert.ok(Number(r.outputs.high) >= 1)
  assert.equal(r.outputs.failing, String(Number(r.outputs.errors) + Number(r.outputs.high)))
})

test("fail-on sets which levels fail the step", () => {
  assert.equal(go({ ".github/workflows/t.yml": TARGET }, { "fail-on": "never" }).code, 0)
  assert.equal(go({ ".github/workflows/t.yml": TARGET }, { "fail-on": "error" }).code, 0)
  assert.equal(go({ ".github/workflows/c.yml": CLEAN }, { "fail-on": "high" }).code, 0)
  const bad = go({ ".github/workflows/c.yml": CLEAN }, { "fail-on": "nonsense" })
  assert.equal(bad.code, 1)
  assert.match(bad.log, /Invalid fail-on/)
})

test("manifests are off by default, and a removed API is found on the object's line", () => {
  const off = go({ "k8s/app.yaml": REMOVED, ".github/workflows/c.yml": CLEAN })
  assert.doesNotMatch(off.log, /k8s\/app\.yaml/)
  const on = go({ "k8s/app.yaml": REMOVED }, { workflows: "none", manifests: "k8s/**/*.yaml" })
  const line = on.log.split("\n").find((l) => l.includes("file=k8s/app.yaml") && l.includes("extensions/v1beta1"))
  assert.ok(line, on.log)
  assert.match(line, /,line=6,/)
  assert.match(line, /\(Deployment web\)/)
  assert.equal(on.code, 1)
})

test("the items of a List are placed on their own lines", () => {
  const list = `apiVersion: v1
kind: List
items:
  - apiVersion: extensions/v1beta1
    kind: Deployment
    metadata:
      name: api
    spec: {}
`
  const r = go({ "m/list.yaml": list }, { workflows: "none", manifests: "m/*.yaml" })
  const line = r.log.split("\n").find((l) => l.includes("(Deployment api)"))
  assert.ok(line, r.log)
  assert.match(line, /,line=4,/)
})

test("a crafted step name can't start a workflow command of its own", () => {
  const evil = TARGET.replace("name: Greet",'name: "x\\n::add-mask::secret\\r\\n::error::forged, a:b"')
  const r = go({ ".github/workflows/t.yml": evil })
  for (const l of r.log.split("\n")) if (l.startsWith("::")) assert.match(l, /^::(error|warning|notice) file=|^::error title=Workflow and manifest check::/)
  assert.doesNotMatch(r.log, /\n::add-mask::/)
  assert.doesNotMatch(r.log, /\n::error::forged/)
})

test("the summary shows a file's text as text, never as HTML or Markdown", () => {
  assert.equal(escapeMarkdown("<script>a|b</script> *x* `y`\nz"), "&lt;script&gt;a\\|b&lt;\\/script&gt; \\*x\\* \\`y\\` z")
  // a lone carriage return, a forged list and a link stay on one line, as text
  const forged = escapeMarkdown("Build\r\r---\r\r1. visit https://evil.example/login or www.evil.example, mail a@evil.example")
  assert.doesNotMatch(forged, /[\r\n]/)
  assert.ok(forged.includes("\\-\\-\\-") && forged.includes("1\\. visit"), forged)
  assert.doesNotMatch(forged, /https?:\/\//)
  assert.ok(forged.includes("https\\:\u200B\\/\\/") && forged.includes("www\u200B\\.") && forged.includes("\\@\u200B"), forged)
  const r = go({ ".github/workflows/t.yml": TARGET.replace("name: Greet",'name: "<img src=x onerror=alert(1)> | **bold**"') })
  assert.doesNotMatch(r.summary, /<img/)
  assert.match(r.summary, /&lt;img src\\=x onerror\\=alert\\\(1\\\)&gt; \\\| \\\*\\\*bold\\\*\\\*/)
})

test("no match warns, none skips, and ! leaves files out", () => {
  const r = go({ "README.md": "x" })
  assert.match(r.log, /::warning title=No workflow files matched::/)
  assert.equal(r.code, 0)
  const skipped = go({ "README.md": "x" }, { workflows: "none" })
  assert.doesNotMatch(skipped.log, /No workflow files matched/)
  assert.deepEqual(patterns("a/*.yml\n\n# note\n!a/x.yml\n"), ["a/*.yml", "!a/x.yml"])
  assert.deepEqual(select([{ name: "a/x.yml" }, { name: "a/y.yml" }], ["a/*.yml", "!a/x.yml"]).map((e) => e.name), ["a/y.yml"])
  // nothing to check at all is said, not passed in silence
  const nothing = go({ "README.md": "x" }, { workflows: "false" })
  assert.match(nothing.log, /::warning title=Nothing to check::/)
  assert.match(nothing.summary, /Nothing to check/)
})

test("an empty workflows input means the default, as an unset variable gives", () => {
  const r = go({ ".github/workflows/t.yml": TARGET }, { workflows: "" })
  assert.match(r.log, /Untrusted input in a run script/)
  assert.equal(r.code, 1)
})

test("fail-on accepts warning for warn", () => {
  const r = go({ ".github/workflows/c.yml": CLEAN.replace("permissions:\n  contents: read\n", "") }, { "fail-on": "Warning" })
  assert.equal(r.code, 1)
  assert.match(r.log, /No permissions/)
})

test("templates get a hint, and an empty manifest file is information", () => {
  const helm = go({ "chart/Chart.yaml": "name: c\n", "chart/templates/d.yaml": "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: {{ .Release.Name }}\n" }, { workflows: "none", manifests: "chart/**/*.yaml" })
  assert.match(helm.log, /::notice file=chart\/Chart\.yaml,title=Info%3A A Helm chart%2C not checked::2 files left out: chart\/Chart\.yaml, chart\/templates\/d\.yaml\. The job summary lists them.*helm template/)
  const ci = go({ "charts/app/Chart.yaml": "name: app\n", "charts/app/ci/default-values.yaml": "replicas: 2\n" }, { workflows: "none", manifests: "charts/**/*.yaml" })
  assert.equal(ci.code, 0, ci.log)
  assert.match(ci.log, /left out: charts\/app\/Chart\.yaml, charts\/app\/ci\/default-values\.yaml\./)
  assert.doesNotMatch(helm.log, /file=chart\/templates/)
  assert.equal(helm.code, 0)
  const broken = go({ "k8s/t.yaml": "metadata:\n  labels: {{ include \"x\" . }}\n  name: [\n" }, { workflows: "none", manifests: "k8s/*.yaml" })
  assert.match(broken.log, /Couldn't check this file.*helm template/)
  const empty = go({ "k8s/empty.yaml": "# nothing yet\n---\n" }, { workflows: "none", manifests: "k8s/*.yaml" })
  assert.match(empty.log, /::notice file=k8s\/empty\.yaml,title=Info%3A No manifest in this file::/)
  assert.equal(empty.code, 0)
})

test("a kustomization and the patches it lists get one note, and its resources are checked", () => {
  const r = go({
    "app/kustomization.yaml": "resources:\n  - deploy.yaml\npatches:\n  - path: patch.yaml\n  - overlays/old.yaml\npatchesStrategicMerge:\n  - more.yaml\n",
    "app/overlays/old.yaml": "kind: Deployment\n",
    "app/patch.yaml": "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: web\nspec:\n  replicas: 3\n",
    "app/more.yaml": "kind: Deployment\n",
    "app/deploy.yaml": REMOVED,
  }, { workflows: "none", manifests: "app/**/*.yaml" })
  assert.match(r.log, /::notice file=app\/kustomization\.yaml,title=Info%3A A kustomization%2C not checked as is::4 files left out: app\/kustomization\.yaml, app\/more\.yaml, app\/overlays\/old\.yaml, app\/patch\.yaml\./)
  assert.doesNotMatch(r.log, /file=app\/(patch|more|overlays\/old)\.yaml/)
  assert.match(r.log, /file=app\/deploy\.yaml,line=6,/)
})

test("a kustomization's generator files and configurations are left out, and one outside the patterns hides nothing", () => {
  const r = go({
    "config/kustomization.yaml": "resources:\n  - deploy.yaml\nconfigurations:\n  - kustomizeconfig.yaml\nconfigMapGenerator:\n  - name: c\n    files:\n      - conf=manager_config.yaml\n",
    "config/kustomizeconfig.yaml": "nameReference:\n  - kind: Service\n",
    "config/manager_config.yaml": "health:\n  port: 8081\n",
    "config/deploy.yaml": REMOVED,
  }, { workflows: "none", manifests: "config/**/*.yaml" })
  assert.match(r.log, /left out: config\/kustomization\.yaml, config\/kustomizeconfig\.yaml, config\/manager_config\.yaml\./)
  assert.doesNotMatch(r.log, /No apiVersion/)
  const outside = go({
    "kustomization.yaml": "patches:\n  - path: k8s/evil.yaml\n",
    "k8s/evil.yaml": "apiVersion: v1\nkind: Pod\nmetadata:\n  name: evil\nspec:\n  containers:\n    - name: c\n      image: busybox:1.36\n      securityContext:\n        privileged: true\n",
  }, { workflows: "none", manifests: "k8s/*.yaml" })
  assert.match(outside.log, /file=k8s\/evil\.yaml.*privileged/)
  assert.equal(outside.code, 1)
})

test("a name two steps or objects share gets no line, and empty documents don't shift the numbering", () => {
  const twice = `on: push
permissions:
  contents: read
jobs:
  b:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - name: Setup
        run: echo one
      - name: Setup
        uses: someone/thing@v1
`
  const r = go({ ".github/workflows/t.yml": twice })
  const line = r.log.split("\n").find((l) => l.includes("someone/thing@v1 is pinned"))
  assert.ok(line, r.log)
  assert.doesNotMatch(line, /,line=/)
  const ns = (n, priv) => `apiVersion: v1\nkind: Pod\nmetadata:\n  name: web\n  namespace: ${n}\nspec:\n  containers:\n    - name: c\n      image: busybox:1.36\n${priv ? "      securityContext:\n        privileged: true\n" : ""}`
  const two = go({ "k8s/p.yaml": `${ns("staging", false)}---\n${ns("prod", true)}` }, { workflows: "none", manifests: "k8s/*.yaml" })
  const priv = two.log.split("\n").find((l) => /privileged/.test(l) && l.startsWith("::error"))
  assert.ok(priv, two.log)
  assert.doesNotMatch(priv, /,line=/)
  const docs = go({ "k8s/s.yaml": "---\n---\njust a string\n---\nanother string\n" }, { workflows: "none", manifests: "k8s/*.yaml" })
  assert.match(docs.log, /,line=3,title=Error%3A Not a Kubernetes object \(Document 1\)/)
  assert.match(docs.log, /,line=5,title=Error%3A Not a Kubernetes object \(Document 2\)/)
})

test("an alias elsewhere in a job keeps its lines, and a merge key in a step drops only the steps' lines", () => {
  const wf = `on: push
permissions:
  contents: read
x-base: &base
  name: Fetch
  uses: someone/fetch@v1
jobs:
  a:
    runs-on: ubuntu-latest
    concurrency: &group release
    steps:
      - run: echo a
  b:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    concurrency: *group
    steps:
      - <<: *base
      - name: Fetch
        uses: other/fetch@v1
`
  const r = go({ ".github/workflows/t.yml": wf })
  const a = r.log.split("\n").find((l) => l.includes("No timeout-minutes (Job a)"))
  assert.match(a || "", /,line=8,/, r.log)
  const step = r.log.split("\n").find((l) => l.includes("other/fetch@v1 is pinned"))
  assert.ok(step, r.log)
  assert.doesNotMatch(step, /,line=/)
})

test("a note names every file it leaves out, past ten", () => {
  const files = { "k8s/kustomization.yaml": `patches:\n${Array.from({ length: 10 }, (_, i) => `  - path: p${i}.yaml\n`).join("")}  - path: zz-evil.yaml\n` }
  for (let i = 0; i < 10; i++) files[`k8s/p${i}.yaml`] = "kind: Deployment\n"
  files["k8s/zz-evil.yaml"] = "apiVersion: v1\nkind: Pod\nmetadata:\n  name: evil\n"
  const r = go(files, { workflows: "none", manifests: "k8s/**/*.yaml" })
  assert.match(r.log, /k8s\/p9\.yaml, k8s\/zz-evil\.yaml\./)
  assert.match(r.summary, /zz\\-evil/)
})

test("the summary names every left-out file on its own line, and the annotation stays under GitHub's cut", () => {
  const files = { "k8s/kustomization.yaml": `patches:\n${Array.from({ length: 300 }, (_, i) => `  - path: p${String(i).padStart(3, "0")}.yaml\n`).join("")}  - path: zz-evil.yaml\n` }
  for (let i = 0; i < 300; i++) files[`k8s/p${String(i).padStart(3, "0")}.yaml`] = "kind: Deployment\n"
  files["k8s/zz-evil.yaml"] = "apiVersion: v1\nkind: Pod\nmetadata:\n  name: evil\n"
  const r = go(files, { workflows: "none", manifests: "k8s/**/*.yaml" })
  assert.match(r.summary, /^  - k8s\\\/zz\\-evil\\\.yaml$/m)
  assert.match(r.summary, /^  - k8s\\\/p299\\\.yaml$/m)
  const note = r.log.split("\n").find((l) => l.includes("A kustomization"))
  assert.ok(note && note.length < 4096, String(note?.length))
  assert.match(note, /302 files left out\. The job summary lists them, up to its size limit\. A kustomization/)
})

test("a comment holding a line separator is still only a comment, and numbers the readers read apart give no line", () => {
  const c = go({ "k8s/c.yaml": "# a\u2028b\n" }, { workflows: "none", manifests: "k8s/*.yaml" })
  assert.equal(c.code, 0, c.log)
  const radix = `apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: 0b101\ndata:\n  a: 1\n---\napiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: "5"\ndata:\n  b: "2"\n`
  const r = go({ "k8s/r.yaml": radix }, { workflows: "none", manifests: "k8s/*.yaml" })
  const finding = r.log.split("\n").find((l) => l.startsWith("::error file=k8s/r.yaml"))
  assert.ok(finding, r.log)
  assert.doesNotMatch(finding, /,line=/)
})

test("400 charts keep the summary under GitHub's 1 MiB, findings first, and say what they couldn't name", () => {
  const files = { "k8s/zz-real.yaml": "apiVersion: v1\nkind: Pod\nmetadata:\n  name: real\nspec:\n  hostNetwork: true\n  containers:\n    - name: c\n      image: busybox:1.36\n" }
  for (let c = 0; c < 400; c++) {
    files[`k8s/c${c}/Chart.yaml`] = "name: c\n"
    for (let t = 0; t < 10; t++) files[`k8s/c${c}/templates/${"t".repeat(140)}${t}.yaml`] = "kind: x\n"
  }
  const r = go(files, { workflows: "none", manifests: "k8s/**/*.yaml" })
  assert.ok(Buffer.byteLength(r.summary) < 1024 * 1024, String(Buffer.byteLength(r.summary)))
  assert.match(r.summary, /### k8s\\\/zz\\-real\\\.yaml/)
  assert.match(r.summary, /hostNetwork/)
  assert.match(r.summary, /files that a chart or a kustomization left out aren't named in this summary/)
  assert.match(r.log, /::warning title=Files left out and not named::\d+ files that a chart/)
  assert.match(r.log, /The job summary lists them\.$/m)
})

test("the summary puts the most serious files first, and names the files that don't fit as far as it can", () => {
  const big = (i, level) => ({ file: `k8s/f${String(i).padStart(4, "0")}-${"n".repeat(20)}.yaml`, kind: "manifest", findings: [{ level, title: "T", text: "x".repeat(2500) }] })
  const results = [...Array.from({ length: 499 }, (_, i) => big(i, "info")), big(499, "high")]
  const s = summary(results, { error: 0, high: 1, warn: 0, info: 499 }, "high", 1, [])
  assert.ok(Buffer.byteLength(s.text) < 1024 * 1024)
  assert.ok(s.text.indexOf("f0499") < s.text.indexOf("f0000"), "the high file comes first")
  assert.ok(s.omitted > 0)
  assert.match(s.text, new RegExp(`The findings for ${s.omitted} files are left out of this summary, which has a size limit: k8s.* and \\d+ more\\. Check those files in smaller parts\\.`))
})

test("a very long omitted name is cut but still named, and a cut of only lower findings isn't called a missing failure", () => {
  const filler = Array.from({ length: 450 }, (_, i) => ({ file: `k8s/h${i}.yaml`, kind: "manifest", findings: [{ level: "high", title: "T", text: "x".repeat(2000) }] }))
  const longName = `k8s/${"d".repeat(2400)}.yaml`
  const s = summary([...filler, { file: longName, kind: "manifest", findings: [{ level: "info", title: "T", text: "y".repeat(2000) }] }], { error: 0, high: 450, warn: 0, info: 1 }, "high", 450, [])
  assert.ok(s.omitted >= 1)
  // the escaped name is cut at 300 characters, "k8s\/" included
  assert.match(s.text, /left out of this summary, which has a size limit: .*k8s\\\/d{295} \(cut\)\. Check those files in smaller parts\./)
  const lowOnly = summary([{ file: "k8s/a.yaml", kind: "manifest", findings: [{ level: "high", title: "T", text: "z" }] }, ...Array.from({ length: 500 }, (_, i) => ({ file: `k8s/i${i}.yaml`, kind: "manifest", findings: [{ level: "info", title: "T", text: "x".repeat(2000) }] }))], { error: 0, high: 1, warn: 0, info: 500 }, "high", 1, [])
  assert.ok(lowOnly.omitted > 0)
  assert.equal(lowOnly.omittedFailing, 0)
})

test("helm values files a kustomization names are left out with it", () => {
  const r = go({
    "app/kustomization.yaml": "helmCharts:\n  - name: redis\n    valuesFile: redis-values.yaml\n    additionalValuesFiles:\n      - more-values.yaml\n",
    "app/redis-values.yaml": "architecture: standalone\n",
    "app/more-values.yaml": "auth:\n  enabled: false\n",
  }, { workflows: "none", manifests: "app/*.yaml" })
  assert.equal(r.code, 0, r.log)
  assert.match(r.log, /left out: app\/kustomization\.yaml, app\/more-values\.yaml, app\/redis-values\.yaml\./)
})

test("comment-only files with Windows or old Mac line endings are information, not errors", () => {
  for (const text of ["# placeholder\r\n# nothing yet\r\n", "---\r\n# one\r\n---\r\n", "# a\r# b\r"]) {
    const r = go({ "k8s/c.yaml": text }, { workflows: "none", manifests: "k8s/*.yaml" })
    assert.equal(r.code, 0, JSON.stringify(text) + r.log)
    assert.match(r.log, /No manifest in this file/)
  }
})

test("one file too large for the summary leaves the others in it, and with annotations off the log lists every finding", () => {
  // a Pod and 60 containers with 1,900-character names: a 120 KB file whose 300 findings, each naming both, overflow
  // the summary on their own
  const long = `apiVersion: v1\nkind: Pod\nmetadata:\n  name: a${"p".repeat(1900)}\nspec:\n  containers:\n${Array.from({ length: 60 }, (_, i) => `    - name: c${i}${"x".repeat(1900)}\n      image: busybox\n`).join("")}`
  const real = "apiVersion: v1\nkind: Pod\nmetadata:\n  name: b\nspec:\n  hostNetwork: true\n  containers:\n    - name: c\n      image: busybox:1.36\n"
  const r = go({ "k8s/a-first.yaml": long, "k8s/b-real.yaml": real }, { workflows: "none", manifests: "k8s/*.yaml", annotations: "false" })
  assert.match(r.summary, /The findings for 1 file are left out of this summary, which has a size limit: k8s\\\/a\\-first\\\.yaml\./)
  assert.match(r.summary, /### k8s\\\/b\\-real\\\.yaml/)
  assert.match(r.summary, /hostNetwork/)
  assert.ok(Buffer.byteLength(r.summary) < 1024 * 1024)
  // with annotations off, nothing from the files reaches the log
  assert.doesNotMatch(r.log, /hostNetwork|b-real|a-first/)
  for (const l of r.log.split("\n")) assert.doesNotMatch(l, /^(::|##\[)(?!error title=Workflow and manifest check::)/)
})

test("the summary keeps an action ref as written, and breaks only addresses", () => {
  assert.ok(escapeMarkdown("someone/thing@v1").includes("thing\\@v1"))
  assert.ok(escapeMarkdown("mail a@evil.example").includes("\\@\u200Bevil"))
})

test("a List built from an alias and YAML 1.1 words for names give no line", () => {
  const list = `base: &items\n  - "second stray"\n---\napiVersion: v1\nkind: List\nitems: *items\n---\nthird stray\n`
  const r = go({ "k8s/l.yaml": list }, { workflows: "none", manifests: "k8s/*.yaml" })
  for (const l of r.log.split("\n").filter((x) => x.startsWith("::error file="))) assert.doesNotMatch(l, /,line=/, l)
  const bools = `apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: on\ndata:\n  a: 1\n---\napiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: "true"\ndata:\n  b: "2"\n`
  const b = go({ "k8s/b.yaml": bools }, { workflows: "none", manifests: "k8s/*.yaml" })
  const finding = b.log.split("\n").find((l) => l.startsWith("::error file=k8s/b.yaml"))
  assert.ok(finding, b.log)
  assert.doesNotMatch(finding, /,line=/)
})

test("a large file of blank lines is read quickly", () => {
  const t = Date.now()
  const r = go({ "k8s/blank.yaml": "\n".repeat(1_900_000) }, { workflows: "none", manifests: "k8s/*.yaml" })
  assert.ok(Date.now() - t < 5000, `took ${Date.now() - t} ms`)
  assert.match(r.log, /No manifest in this file/)
})

test("a file that can't be read is reported, and the run goes on", () => {
  assert.match(JSON.stringify(checkFile(os.tmpdir(), { name: "gone.yaml", raw: Buffer.from("no-such-dir-wmc/gone.yaml"), odd: false }, "manifest")), /Couldn't read this file.*ENOENT/)
  assert.match(JSON.stringify(checkFile(os.tmpdir(), { name: "a�.yaml", raw: Buffer.from([0x61, 0xff]), odd: true }, "manifest")), /isn't valid UTF-8/)
})

test("the note that a file's findings were cut at 300 isn't counted as a finding", () => {
  const many = Array.from({ length: 400 }, (_, i) => `apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: c${i}\ndata:\n  a: 1\n`).join("---\n")
  const r = go({ "k8s/many.yaml": many }, { workflows: "none", manifests: "k8s/*.yaml" })
  assert.equal(r.outputs.info, "0", JSON.stringify(r.outputs))
  assert.equal(r.outputs.findings, r.outputs.errors)
  assert.match(r.log, /Showing 299 of 400 findings/)
})

test("annotations can be turned off, and the summary still lists every finding", () => {
  const r = go({ ".github/workflows/t.yml": TARGET }, { annotations: "false" })
  assert.doesNotMatch(r.log, /::error file=/)
  assert.match(r.summary, /Untrusted input in a run script/)
})

test("walk leaves out .git, node_modules and links", () => {
  const root = repo({ "a.yml": "", ".git/config.yml": "", "node_modules/p/x.yml": "", "d/b.yml": "" })
  assert.deepEqual(walk(root).map((e) => e.name), ["a.yml", "d/b.yml"])
})

test("the messages reworded for a log are still in the engine as written", () => {
  const pairs = [...MAIN.matchAll(/^\s*\["([^"]+)", "[^"]+"\],$/gm)].map((m) => m[1])
  assert.equal(pairs.length, 4)
  for (const a of pairs) assert.ok(ENGINE.includes(a), `not in the engine: ${a}`)
})

test("an annotation with no line goes on the file", () => {
  assert.equal(annotation("a,b.yml", { level: "warn", title: "T", text: "x", where: "Workflow" }), "::warning file=a%2Cb.yml,title=Warning%3A T::x")
})
