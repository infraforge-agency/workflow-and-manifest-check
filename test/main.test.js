import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { annotation, escapeMarkdown, patterns, run, select, walk } from "../src/main.js"

const ENGINE = fs.readFileSync(new URL("../src/engine/yamlCheck.js", import.meta.url), "utf8")
const MAIN = fs.readFileSync(new URL("../src/main.js", import.meta.url), "utf8")

function repo(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wmc-"))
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
  assert.equal(escapeMarkdown("<script>a|b</script> *x* `y`\nz"), "&lt;script&gt;a\\|b&lt;/script&gt; \\*x\\* \\`y\\` z")
  const r = go({ ".github/workflows/t.yml": TARGET.replace("name: Greet",'name: "<img src=x onerror=alert(1)> | **bold**"') })
  assert.doesNotMatch(r.summary, /<img/)
  assert.match(r.summary, /&lt;img src=x onerror=alert\(1\)&gt; \\\| \\\*\\\*bold\\\*\\\*/)
})

test("no match warns, none skips, and ! leaves files out", () => {
  const r = go({ "README.md": "x" })
  assert.match(r.log, /::warning title=No workflow files matched::/)
  assert.equal(r.code, 0)
  const skipped = go({ "README.md": "x" }, { workflows: "none" })
  assert.doesNotMatch(skipped.log, /No workflow files matched/)
  assert.deepEqual(patterns("a/*.yml\n\n# note\n!a/x.yml\n"), ["a/*.yml", "!a/x.yml"])
  assert.deepEqual(select(["a/x.yml", "a/y.yml"], ["a/*.yml", "!a/x.yml"]), ["a/y.yml"])
})

test("templates get a hint, and an empty manifest file is information", () => {
  const helm = go({ "chart/Chart.yaml": "name: c\n", "chart/templates/d.yaml": "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: {{ .Release.Name }}\n" }, { workflows: "none", manifests: "chart/**/*.yaml" })
  assert.match(helm.log, /::notice file=chart\/Chart\.yaml,title=Info%3A A Helm chart%2C not checked::2 files matched in this chart.*helm template/)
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
  assert.match(r.log, /::notice file=app\/kustomization\.yaml,title=Info%3A A kustomization%2C not checked as is::4 files matched here are this kustomization or the patches it lists/)
  assert.doesNotMatch(r.log, /file=app\/(patch|more|overlays\/old)\.yaml/)
  assert.match(r.log, /file=app\/deploy\.yaml,line=6,/)
})

test("annotations can be turned off, and the summary still lists every finding", () => {
  const r = go({ ".github/workflows/t.yml": TARGET }, { annotations: "false" })
  assert.doesNotMatch(r.log, /::error file=/)
  assert.match(r.summary, /Untrusted input in a run script/)
})

test("walk leaves out .git, node_modules and links", () => {
  const root = repo({ "a.yml": "", ".git/config.yml": "", "node_modules/p/x.yml": "", "d/b.yml": "" })
  assert.deepEqual(walk(root), ["a.yml", "d/b.yml"])
})

test("the messages reworded for a log are still in the engine as written", () => {
  const pairs = [...MAIN.matchAll(/^\s*\["([^"]+)", "[^"]+"\],$/gm)].map((m) => m[1])
  assert.equal(pairs.length, 4)
  for (const a of pairs) assert.ok(ENGINE.includes(a), `not in the engine: ${a}`)
})

test("an annotation with no line goes on the file", () => {
  assert.equal(annotation("a,b.yml", { level: "warn", title: "T", text: "x", where: "Workflow" }), "::warning file=a%2Cb.yml,title=Warning%3A T::x")
})
