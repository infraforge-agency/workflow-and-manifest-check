// The action: finds the files the inputs name, checks each one with the engine, and reports what it finds as
// annotations, a job summary and outputs. It reads files only, and sends nothing anywhere.
import fs from "node:fs"
import path from "node:path"
import yaml from "js-yaml"
import { checkManifests, checkWorkflow } from "./engine/yamlCheck.js"
import { manifestLines, workflowLines } from "./locate.js"

export const LEVELS = ["error", "high", "warn", "info"]
const LABEL = { error: "Error", high: "High", warn: "Warning", info: "Info" }
const COMMAND = { error: "error", high: "error", warn: "warning", info: "notice" }
const DEFAULT_WORKFLOWS = ".github/workflows/*.yml\n.github/workflows/*.yaml"
// the engine's checks run in a browser too, and a few of its messages talk about that; these say the same in a log
const REWORD = [
  ["Check it in parts of 500 KB or less.", "Split it into files of 500 KB or less."],
  [" and paste the output", " and check the output"],
  ["check fewer files at a time to see them", "split the file to see them"],
  ["Check the jobs in smaller parts.", "Split the jobs into smaller workflow files."],
]
const MAX_BYTES = 2_000_000
const SUMMARY_BYTES = 900_000
// one place, title or text in the summary is cut at this many characters, so one long name can't crowd out the rest
const CLIP = 2000
const clip = (s) => (s.length > CLIP ? `${s.slice(0, CLIP)} (cut)` : s)
const NOWHERE = new Set(["Workflow", "Manifests", "?"])

export const reword = (s) => REWORD.reduce((t, [a, b]) => t.split(a).join(b), String(s))
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`

// workflow commands read a newline as the end of the command, and : and , as the end of a property, so anything
// taken from a file (a step name, an expression, a path) is escaped before it is written out
export const escapeData = (s) => String(s).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A")
export const escapeProperty = (s) => escapeData(s).replace(/:/g, "%3A").replace(/,/g, "%2C")
// text from a file is shown as text in the summary, never as Markdown, HTML or a link: line breaks become spaces,
// every ASCII punctuation mark is escaped, and a zero-width space keeps addresses from turning into links
export const escapeMarkdown = (s) => String(s)
  .replace(/\r\n|\r|\n|\u2028|\u2029/g, " ")
  .replace(/:\/\//g, ":\u200B//").replace(/www\./gi, (m) => `${m.slice(0, 3)}\u200B.`).replace(/@(?=[A-Za-z0-9-]+\.[A-Za-z])/g, "@\u200B")
  .replace(/[!-/:-@[-`{-~]/g, (c) => (c === "&" || c === "<" || c === ">" ? c : `\\${c}`))
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

export function input(name, env = process.env) {
  return (env[`INPUT_${name.replace(/ /g, "_").toUpperCase()}`] ?? "").trim()
}

// one glob per line; a line starting with ! leaves out what it matches; none or false checks nothing
export function patterns(value) {
  if (/^(none|false)$/i.test(value.trim())) return []
  return value.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"))
}

// every file under the root, leaving out .git, node_modules and symbolic links. Names are read as bytes, so a name
// that isn't valid UTF-8 is still found, and marked odd rather than read under a name that isn't its own.
export function walk(root) {
  const out = []
  const base = Buffer.from(root)
  const slash = Buffer.from("/")
  const stack = [Buffer.alloc(0)]
  while (stack.length) {
    const rel = stack.pop()
    let entries
    try {
      entries = fs.readdirSync(rel.length ? Buffer.concat([base, slash, rel]) : base, { withFileTypes: true, encoding: "buffer" })
    } catch {
      continue
    }
    for (const e of entries) {
      const raw = rel.length ? Buffer.concat([rel, slash, e.name]) : e.name
      if (e.isSymbolicLink()) continue
      const name = raw.toString("utf8")
      if (e.isDirectory()) {
        const n = e.name.toString("utf8")
        if (n !== ".git" && n !== "node_modules") stack.push(raw)
      } else if (e.isFile()) out.push({ name, raw, odd: !Buffer.from(name, "utf8").equals(raw) })
    }
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

const fullPath = (root, entry) => Buffer.concat([Buffer.from(root), Buffer.from("/"), entry.raw])

export function select(entries, globs) {
  const take = globs.filter((g) => !g.startsWith("!")).map((g) => g.replace(/^\.\//, ""))
  const leave = globs.filter((g) => g.startsWith("!")).map((g) => g.slice(1).replace(/^\.\//, ""))
  return entries.filter((e) => take.some((g) => path.posix.matchesGlob(e.name, g)) && !leave.some((g) => path.posix.matchesGlob(e.name, g)))
}

// the Helm chart a file belongs to, if it is one of the chart's own files (Chart.yaml, Chart.lock, values*.yaml),
// a test values file under ci/, or a template under templates/, none of which is Kubernetes YAML until the chart is
// rendered
export function chartOf(root, file) {
  const parts = file.split("/")
  const has = (dir) => fs.existsSync(path.join(root, dir, "Chart.yaml"))
  const dir = parts.slice(0, -1).join("/")
  if (/^(Chart\.ya?ml|Chart\.lock|values[^/]*\.ya?ml)$/.test(parts.at(-1)) && has(dir)) return dir || "."
  if (parts.length >= 2 && parts.at(-2) === "ci") {
    const up = parts.slice(0, -2).join("/")
    if (has(up)) return up || "."
  }
  for (let i = parts.length - 2; i >= 0; i--) {
    const up = parts.slice(0, i).join("/")
    if (parts[i] === "templates" && has(up)) return up || "."
  }
  return null
}

const KUSTOMIZATION = /(^|\/)(kustomization\.ya?ml|Kustomization)$/
// the files a kustomization takes as input that are less than whole objects: the kustomization itself (its
// apiVersion and kind are optional), the patches it lists (a patch holds only what it changes), and its generators'
// files, configurations, replacements, transformers, validators, CRDs, OpenAPI schema and Helm values files
export function kustomizeInputs(doc) {
  const paths = []
  const str = (v) => typeof v === "string" && v && !v.includes("\n")
  const list = (v) => (Array.isArray(v) ? v : [])
  for (const p of list(doc.patchesStrategicMerge)) if (str(p)) paths.push(p)
  for (const key of ["patches", "patchesJson6902", "replacements"]) for (const p of list(doc[key])) {
    if (str(p)) paths.push(p)
    else if (p && str(p.path)) paths.push(p.path)
  }
  for (const key of ["configurations", "crds", "transformers", "generators", "validators"]) for (const p of list(doc[key])) if (str(p)) paths.push(p)
  for (const key of ["configMapGenerator", "secretGenerator"]) for (const g of list(doc[key])) {
    for (const f of list(g?.files)) if (str(f)) paths.push(f.includes("=") ? f.slice(f.indexOf("=") + 1) : f)
    for (const f of list(g?.envs)) if (str(f)) paths.push(f)
    if (str(g?.env)) paths.push(g.env)
  }
  if (doc.openapi && str(doc.openapi.path)) paths.push(doc.openapi.path)
  for (const h of list(doc.helmCharts)) {
    if (str(h?.valuesFile)) paths.push(h.valuesFile)
    for (const f of list(h?.additionalValuesFiles)) if (str(f)) paths.push(f)
  }
  return paths
}

// for the kustomizations among the matched files, which file belongs to which
export function kustomizeOwners(root, matched) {
  const owner = new Map()
  for (const k of matched.filter((e) => KUSTOMIZATION.test(e.name) && !e.odd)) {
    const dir = path.posix.dirname(k.name)
    owner.set(k.name, k.name)
    let doc
    try {
      const full = fullPath(root, k)
      if (fs.statSync(full).size > MAX_BYTES) continue
      doc = yaml.load(fs.readFileSync(full, "utf8"))
    } catch {
      continue
    }
    if (!doc || typeof doc !== "object") continue
    for (const p of kustomizeInputs(doc)) {
      const full = path.posix.normalize(path.posix.join(dir === "." ? "" : dir, p))
      if (!full.startsWith("../") && full !== ".." && !path.posix.isAbsolute(full) && !/^[A-Za-z]:/.test(full) && !owner.has(full)) owner.set(full, k.name)
    }
  }
  return owner
}

// a file is empty if every line is blank, a comment or a document marker; tested line by line, so a large file
// can't make the test slow
const isEmpty = (text) => text.split(/\r\n|\r|\n/).every((l) => /^[ \t]*(#[\s\S]*|---[ \t]*|\.\.\.[ \t]*)?$/.test(l))

export function checkFile(root, entry, kind) {
  try {
    if (entry.odd) return [{ level: "error", title: "Couldn't read this file", text: "Its name isn't valid UTF-8, so it can't be read or annotated under its own name. Rename it." }]
    const full = fullPath(root, entry)
    const size = fs.statSync(full).size
    if (size > MAX_BYTES) return [{ level: "error", title: "File too large to check", text: `This file is ${Math.round(size / 1000)} KB, more than this check reads. Split it into files of 500 KB or less.` }]
    const text = fs.readFileSync(full, "utf8")
    if (kind === "manifest" && isEmpty(text)) return [{ level: "info", title: "No manifest in this file", text: "The file is empty, or holds only comments." }]
    let result
    try {
      result = kind === "workflow" ? checkWorkflow(text) : checkManifests(text)
    } catch {
      result = { error: "The check couldn't finish on this file." }
    }
    if (result.error) {
      const hint = kind === "manifest" && /\{\{/.test(text) ? " If this is a template, such as a Helm chart, check its rendered output instead (helm template)." : ""
      return [{ level: "error", title: "Couldn't check this file", text: reword(result.error) + hint }]
    }
    const lines = kind === "workflow" ? workflowLines(text) : manifestLines(text)
    return result.findings.map((f) => ({ level: f.level, title: reword(f.title), text: reword(f.text), where: f.where, line: lines.get(f.where), cut: !!f.cut }))
  } catch (e) {
    return [{ level: "error", title: "Couldn't read this file", text: `Reading it failed (${e?.code || "an error"}).` }]
  }
}

const place = (f) => (f.where && !NOWHERE.has(f.where) ? f.where : null)

export function annotation(file, f) {
  const props = [`file=${escapeProperty(file)}`]
  if (f.line) props.push(`line=${f.line}`)
  props.push(`title=${escapeProperty(`${LABEL[f.level]}: ${f.title}${place(f) ? ` (${place(f)})` : ""}`)}`)
  return `::${COMMAND[f.level]} ${props.join(",")}::${escapeData(f.text)}`
}

const countWords = (counts) => LEVELS.filter((l) => counts[l]).map((l) => (l === "warn" ? plural(counts[l], "warning", "warnings") : l === "error" ? plural(counts[l], "error", "errors") : `${counts[l]} ${l}`))

export function summary(results, counts, failOn, failing, notes = []) {
  const files = results.filter((r) => !r.skipped).length
  const parts = countWords(counts)
  const verdict = failOn === "never" ? "Set not to fail." : `Fails on ${LABEL[failOn].toLowerCase()} and above, and ${failing ? `${plural(failing, "finding is", "findings are")} at or above that level.` : "nothing is at or above that level."}`
  // one running count of bytes covers everything added, and SUMMARY_BYTES sits far enough under GitHub's 1 MiB for
  // one step that the closing lines, which are always added, fit too
  let out = ""
  let bytes = 0
  const fits = (s) => bytes + Buffer.byteLength(s) <= SUMMARY_BYTES
  const add = (s) => {
    out += s
    bytes += Buffer.byteLength(s)
  }
  add(`## Workflow and manifest check\n\nChecked ${plural(files, "file", "files")}: ${parts.length ? parts.join(", ") : "nothing found"}. ${verdict}\n\n`)
  for (const n of notes) add(`- ${clip(escapeMarkdown(n))}\n`)
  if (notes.length) add("\n")
  // the findings first, the files with the most serious findings ahead of the rest, so they are cut only when their
  // own findings don't fit: a file whose findings don't fit is named at the end, and the files after it still get
  // theirs
  const omitted = []
  let omittedFailing = 0
  const failsAt = failOn === "never" ? -1 : LEVELS.indexOf(failOn)
  const worst = (r) => Math.min(...r.findings.map((f) => LEVELS.indexOf(f.level)))
  const ordered = results.filter((r) => !r.skipped && r.findings.length).map((r) => [worst(r), r]).sort((a, b) => a[0] - b[0]).map(([, r]) => r)
  for (const { file, kind, findings } of ordered) {
    let block = `### ${clip(escapeMarkdown(file))} (${kind})\n\n`
    for (const f of findings) {
      const at = [place(f) ? clip(escapeMarkdown(place(f))) : null, f.line ? `line ${f.line}` : null].filter(Boolean).join(", ")
      block += `- **${LABEL[f.level]}**${at ? ` (${at})` : ""}: **${clip(escapeMarkdown(f.title))}**. ${clip(escapeMarkdown(f.text))}\n`
    }
    block += "\n"
    if (fits(block)) add(block)
    else {
      omitted.push(file)
      omittedFailing += findings.filter((f) => !f.cut && LEVELS.indexOf(f.level) <= failsAt).length
    }
  }
  // then each chart and kustomization, with every file it left out on a line of its own, as far as there is room
  let unnamed = 0
  for (const { file, kind, findings, files: left } of results.filter((r) => r.skipped)) {
    const head = `### ${clip(escapeMarkdown(file))} (${kind})\n\n- **Info**: **${escapeMarkdown(findings[0].title)}**. ${clip(escapeMarkdown(findings[0].text))}\n`
    if (!fits(head)) {
      unnamed += left.length
      continue
    }
    add(head)
    for (let i = 0; i < left.length; i++) {
      const line = `  - ${escapeMarkdown(left[i])}\n`
      if (!fits(line)) {
        unnamed += left.length - i
        break
      }
      add(line)
    }
    if (fits("\n")) add("\n")
  }
  // what didn't fit, said last and always
  if (omitted.length) {
    // as many names as fit in 2,000 characters, then a count of the rest
    const names = []
    let length = 0
    for (const f of omitted) {
      const e = escapeMarkdown(f)
      const n = e.length > 300 ? `${e.slice(0, 300)} (cut)` : e
      if (length + n.length > 2000) break
      names.push(n)
      length += n.length + 2
    }
    const rest = omitted.length - names.length
    const list = names.length ? `: ${names.join(", ")}${rest ? ` and ${rest} more` : ""}` : ""
    add(`- The findings for ${plural(omitted.length, "file are", "files are")} left out of this summary, which has a size limit${list}. Check ${omitted.length === 1 ? "that file" : "those files"} in smaller parts.\n`)
  }
  if (unnamed) add(`- ${plural(unnamed, "file", "files")} that a chart or a kustomization left out ${unnamed === 1 ? "isn't" : "aren't"} named in this summary, which has no room for them.\n`)
  return { text: out, omitted: omitted.length, omittedFailing, unnamed }
}

// a note for a chart or a kustomization: its annotation names the files only while it stays well under GitHub's
// 4,096-character cut, and the summary lists them as far as its size limit allows
function leftOut(file, kind, title, names, reason) {
  const list = names.join(", ")
  const text = `${plural(names.length, "file", "files")} left out${list.length <= 3000 ? `: ${list}` : ""}. The job summary lists them, up to its size limit. ${reason}`
  return { file, kind, skipped: true, files: names, findings: [{ level: "info", title, text }] }
}

export function run(env = process.env, write = (s) => process.stdout.write(s)) {
  const root = env.GITHUB_WORKSPACE || process.cwd()
  let failOn = (input("fail-on", env) || "high").toLowerCase()
  if (failOn === "warning") failOn = "warn"
  if (![...LEVELS, "never"].includes(failOn)) {
    write(`::error title=Invalid fail-on::fail-on is ${escapeData(failOn)}. Use error, high, warn, info or never.\n`)
    return 1
  }
  const annotate = !/^false$/i.test(input("annotations", env) || "true")
  // an empty workflows value (an unset variable, for example) means the default; none or false skips workflows
  const raw = { workflow: input("workflows", env) || DEFAULT_WORKFLOWS, manifest: input("manifests", env) }
  const globs = { workflow: patterns(raw.workflow), manifest: patterns(raw.manifest) }
  const notes = []
  const warn = (title, text) => {
    write(`::warning title=${escapeProperty(title)}::${escapeData(text)}\n`)
    notes.push(`${title}: ${text}`)
  }
  if (!globs.workflow.length && !globs.manifest.length) warn("Nothing to check", "Neither the workflows input nor the manifests input names any files, so no file was checked.")
  const all = globs.workflow.length || globs.manifest.length ? walk(root) : []
  const results = []
  for (const kind of ["workflow", "manifest"]) {
    if (!globs[kind].length) continue
    let files = select(all, globs[kind])
    if (!files.length) warn(`No ${kind} files matched`, `No file matched the ${kind}s input (${globs[kind].join(", ")}).`)
    if (kind === "manifest") {
      // a Helm chart's files are left out, with one note for each chart that names them
      const charts = new Map()
      files = files.filter((e) => {
        const c = e.odd ? null : chartOf(root, e.name)
        if (c !== null) {
          if (!charts.has(c)) charts.set(c, [])
          charts.get(c).push(e.name)
        }
        return c === null
      })
      for (const [c, names] of charts) results.push(leftOut(c === "." ? "Chart.yaml" : `${c}/Chart.yaml`, kind, "A Helm chart, not checked", names, "A chart's templates and its own settings are only Kubernetes YAML once the chart is rendered. Check the output of helm template instead."))
      // a kustomization the patterns match, and the inputs it lists, are left out too, with one note that names them
      const owner = kustomizeOwners(root, files)
      const kusts = new Map()
      files = files.filter((e) => {
        if (!owner.has(e.name)) return true
        const k = owner.get(e.name)
        if (!kusts.has(k)) kusts.set(k, [])
        kusts.get(k).push(e.name)
        return false
      })
      for (const [k, names] of kusts) results.push(leftOut(k, kind, "A kustomization, not checked as is", names, "A kustomization and the patches and inputs it lists are built into whole objects by kustomize, so check the output of kustomize build for those. The resources it lists are checked as they are."))
    }
    for (const e of files) results.push({ file: e.name, kind, findings: checkFile(root, e, kind).sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level)) })
  }
  // the engine's note that it cut a file's findings at 300 is shown, but not counted as a finding
  const counts = Object.fromEntries(LEVELS.map((l) => [l, 0]))
  for (const r of results) for (const f of r.findings) if (!f.cut) counts[f.level]++
  const failing = failOn === "never" ? 0 : LEVELS.slice(0, LEVELS.indexOf(failOn) + 1).reduce((n, l) => n + counts[l], 0)
  // the most serious first, in case GitHub shows only some of them. Every line that carries text from a file is a
  // workflow command, which the runner reads as one command and nothing else. With annotations off, nothing from
  // the files is written to the log, since a plain line could still be read as the runner's older ##[ commands or
  // matched by a problem matcher
  if (annotate) {
    const flat = results.flatMap((r) => r.findings.map((f) => [r.file, f])).sort((a, b) => LEVELS.indexOf(a[1].level) - LEVELS.indexOf(b[1].level))
    for (const [file, f] of flat) write(annotation(file, f) + "\n")
  }
  const sum = summary(results, counts, failOn, failing, notes)
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, sum.text)
  if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `findings=${LEVELS.reduce((n, l) => n + counts[l], 0)}\nerrors=${counts.error}\nhigh=${counts.high}\nwarnings=${counts.warn}\ninfo=${counts.info}\nfailing=${failing}\n`)
  // files a chart or a kustomization left out that the summary has no room to name are said in a warning, with
  // nothing from the files in it
  if (sum.unnamed) write(`::warning title=Files left out and not named::${plural(sum.unnamed, "file", "files")} that a chart or a kustomization left out ${sum.unnamed === 1 ? "isn't" : "aren't"} named in the job summary, which has no room for them. Check fewer files at a time.\n`)
  const checked = results.filter((r) => !r.skipped).length
  write(`Checked ${plural(checked, "file", "files")}: ${plural(counts.error, "error", "errors")}, ${counts.high} high, ${plural(counts.warn, "warning", "warnings")}, ${counts.info} info.\n`)
  if (failing) {
    const where = sum.omittedFailing ? "The job summary was cut for its size, so it doesn't list them all." : sum.omitted ? "The job summary lists them, though it was cut for its size." : "The job summary lists them."
    write(`::error title=Workflow and manifest check::${plural(failing, "finding is", "findings are")} at ${escapeData(failOn)} or above. ${where}\n`)
    return 1
  }
  return 0
}
