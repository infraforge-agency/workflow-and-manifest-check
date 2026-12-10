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
// the engine's checks run in a browser too, and a few of its messages talk about that; these say the same in a log
const REWORD = [
  ["Check it in parts of 500 KB or less.", "Split it into files of 500 KB or less."],
  [" and paste the output", " and check the output"],
  ["check fewer files at a time to see them", "split the file to see them"],
  ["Check the jobs in smaller parts.", "Split the jobs into smaller workflow files."],
]
const MAX_BYTES = 2_000_000
const SUMMARY_LIMIT = 900_000

export const reword = (s) => REWORD.reduce((t, [a, b]) => t.split(a).join(b), String(s))

// workflow commands read a newline as the end of the command, and : and , as the end of a property, so anything
// taken from a file (a step name, an expression, a path) is escaped before it is written out
export const escapeData = (s) => String(s).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A")
export const escapeProperty = (s) => escapeData(s).replace(/:/g, "%3A").replace(/,/g, "%2C")
// text from a file is shown as text in the summary, never as Markdown or HTML
export const escapeMarkdown = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/([\\`*_[\]|~#])/g, "\\$1").replace(/\r?\n/g, " ")

export function input(name, env = process.env) {
  return (env[`INPUT_${name.replace(/ /g, "_").toUpperCase()}`] ?? "").trim()
}

// one glob per line; a line starting with ! leaves out what it matches; none, false or an empty value checks nothing
export function patterns(value) {
  if (/^(none|false)$/i.test(value.trim())) return []
  return value.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"))
}

// every file under the root, as a path with forward slashes, leaving out .git, node_modules and symbolic links
export function walk(root) {
  const out = []
  const stack = [""]
  while (stack.length) {
    const rel = stack.pop()
    let entries
    try {
      entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries) {
      const p = rel ? `${rel}/${e.name}` : e.name
      if (e.isSymbolicLink()) continue
      if (e.isDirectory()) {
        if (e.name !== ".git" && e.name !== "node_modules") stack.push(p)
      } else if (e.isFile()) out.push(p)
    }
  }
  return out.sort()
}

export function select(files, globs) {
  const take = globs.filter((g) => !g.startsWith("!")).map((g) => g.replace(/^\.\//, ""))
  const leave = globs.filter((g) => g.startsWith("!")).map((g) => g.slice(1).replace(/^\.\//, ""))
  return files.filter((f) => take.some((g) => path.posix.matchesGlob(f, g)) && !leave.some((g) => path.posix.matchesGlob(f, g)))
}

// the Helm chart a file belongs to, if it is one of the chart's own files (Chart.yaml, Chart.lock, values*.yaml) or
// a template under its templates/, none of which is Kubernetes YAML until the chart is rendered
export function chartOf(root, file) {
  const parts = file.split("/")
  const base = parts.at(-1)
  const dir = parts.slice(0, -1).join("/")
  if (/^(Chart\.ya?ml|Chart\.lock|values[^/]*\.ya?ml)$/.test(base) && fs.existsSync(path.join(root, dir, "Chart.yaml"))) return dir || "."
  for (let i = parts.length - 2; i >= 0; i--) {
    const up = parts.slice(0, i).join("/")
    if (parts[i] === "templates" && fs.existsSync(path.join(root, up, "Chart.yaml"))) return up || "."
  }
  return null
}

const KUSTOMIZATION = /(^|\/)(kustomization\.ya?ml|Kustomization)$/
// the kustomization a file belongs to, if it is the kustomization itself or a patch it lists: kustomize allows both
// to be less than a whole object (a kustomization's apiVersion and kind are optional, a patch holds only what it changes)
export function kustomizePatches(root, files) {
  const owner = new Map()
  for (const k of files.filter((f) => KUSTOMIZATION.test(f))) {
    const dir = path.posix.dirname(k)
    owner.set(k, dir)
    let doc
    try {
      doc = yaml.load(fs.readFileSync(path.join(root, k), "utf8"))
    } catch {
      continue
    }
    if (!doc || typeof doc !== "object") continue
    const listed = []
    for (const p of Array.isArray(doc.patchesStrategicMerge) ? doc.patchesStrategicMerge : []) if (typeof p === "string" && !p.includes("\n")) listed.push(p)
    for (const key of ["patches", "patchesJson6902"]) for (const p of Array.isArray(doc[key]) ? doc[key] : []) {
      if (typeof p === "string" && !p.includes("\n")) listed.push(p)
      else if (p && typeof p.path === "string") listed.push(p.path)
    }
    for (const p of listed) {
      const full = path.posix.normalize(path.posix.join(dir === "." ? "" : dir, p))
      if (!full.startsWith("../") && !path.posix.isAbsolute(full) && !owner.has(full)) owner.set(full, dir)
    }
  }
  return owner
}

export function checkFile(root, file, kind) {
  const full = path.join(root, file)
  const size = fs.statSync(full).size
  if (size > MAX_BYTES) return [{ level: "error", title: "File too large to check", text: `This file is ${Math.round(size / 1000)} KB, more than this check reads. Split it into files of 500 KB or less.` }]
  const text = fs.readFileSync(full, "utf8")
  if (kind === "manifest" && !text.replace(/^\s*#.*$/gm, "").replace(/^\s*---\s*$/gm, "").trim()) return [{ level: "info", title: "No manifest in this file", text: "The file is empty, or holds only comments." }]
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
  return result.findings.map((f) => ({ level: f.level, title: reword(f.title), text: reword(f.text), where: f.where, line: lines.get(f.where) }))
}

export function annotation(file, f) {
  const props = [`file=${escapeProperty(file)}`]
  if (f.line) props.push(`line=${f.line}`)
  const where = f.where && !/^(Workflow|Manifests)$/.test(f.where) ? ` (${f.where})` : ""
  props.push(`title=${escapeProperty(`${LABEL[f.level]}: ${f.title}${where}`)}`)
  return `::${COMMAND[f.level]} ${props.join(",")}::${escapeData(f.text)}`
}

export function summary(results, counts, failOn, failing) {
  const files = results.filter((r) => !r.skipped).length
  const total = LEVELS.reduce((n, l) => n + counts[l], 0)
  const parts = LEVELS.filter((l) => counts[l]).map((l) => `${counts[l]} ${l === "warn" ? (counts[l] === 1 ? "warning" : "warnings") : l === "error" ? (counts[l] === 1 ? "error" : "errors") : l}`)
  const head = [
    "## Workflow and manifest check",
    "",
    `Checked ${files} ${files === 1 ? "file" : "files"}: ${total ? parts.join(", ") : "nothing found"}. ${failOn === "never" ? "Set not to fail." : `Fails on ${LABEL[failOn].toLowerCase()} and above${failing ? `, and ${failing} ${failing === 1 ? "finding is" : "findings are"} at that level.` : ", and nothing is at that level."}`}`,
    "",
  ]
  let out = head.join("\n")
  for (const { file, kind, findings } of results) {
    if (!findings.length) continue
    let block = `### ${escapeMarkdown(file)} (${kind})\n\n`
    for (const f of findings) {
      const at = [f.where && !/^(Workflow|Manifests)$/.test(f.where) ? escapeMarkdown(f.where) : null, f.line ? `line ${f.line}` : null].filter(Boolean).join(", ")
      block += `- **${LABEL[f.level]}**${at ? ` (${at})` : ""}: **${escapeMarkdown(f.title)}**. ${escapeMarkdown(f.text)}\n`
    }
    block += "\n"
    if (out.length + block.length > SUMMARY_LIMIT) {
      out += "The rest of the findings are left out of this summary, which has a size limit. The annotations and the step's log list them.\n"
      break
    }
    out += block
  }
  return out
}

export function run(env = process.env, write = (s) => process.stdout.write(s)) {
  const root = env.GITHUB_WORKSPACE || process.cwd()
  const failOn = (input("fail-on", env) || "high").toLowerCase()
  if (![...LEVELS, "never"].includes(failOn)) {
    write(`::error title=Invalid fail-on::fail-on is ${escapeData(failOn)}. Use error, high, warn, info or never.\n`)
    return 1
  }
  const annotate = !/^false$/i.test(input("annotations", env) || "true")
  const raw = { workflow: env["INPUT_WORKFLOWS"] === undefined ? ".github/workflows/*.yml\n.github/workflows/*.yaml" : input("workflows", env), manifest: input("manifests", env) }
  const all = walk(root)
  const results = []
  for (const kind of ["workflow", "manifest"]) {
    const globs = patterns(raw[kind])
    if (!globs.length) continue
    let files = select(all, globs)
    if (!files.length) write(`::warning title=No ${kind} files matched::No file matched the ${kind}s input (${escapeData(globs.join(", "))}).\n`)
    if (kind === "manifest") {
      // a Helm chart's files are left out, with one note for each chart
      const charts = new Map()
      files = files.filter((f) => {
        const c = chartOf(root, f)
        if (c !== null) charts.set(c, (charts.get(c) || 0) + 1)
        return c === null
      })
      for (const [c, n] of charts) results.push({ file: c === "." ? "Chart.yaml" : `${c}/Chart.yaml`, kind, skipped: true, findings: [{ level: "info", title: "A Helm chart, not checked", text: `${n} ${n === 1 ? "file" : "files"} matched in this chart ${n === 1 ? "is one of its templates or its own settings, which are" : "are its templates or its own settings, which are"} only Kubernetes YAML once the chart is rendered. Check the output of helm template instead.` }] })
      // a kustomization and the patches it lists are left out too, with one note for each kustomization
      const owner = kustomizePatches(root, all)
      const kusts = new Map()
      files = files.filter((f) => {
        if (!owner.has(f)) return true
        const k = owner.get(f)
        if (!kusts.has(k)) kusts.set(k, { n: 0, file: all.find((x) => KUSTOMIZATION.test(x) && path.posix.dirname(x) === k) })
        kusts.get(k).n++
        return false
      })
      for (const [, { n, file }] of kusts) results.push({ file, kind, skipped: true, findings: [{ level: "info", title: "A kustomization, not checked as is", text: `${n} ${n === 1 ? "file" : "files"} matched here ${n === 1 ? "is" : "are"} this kustomization or the patches it lists, which kustomize builds into whole objects. Check the output of kustomize build for those. The resources it lists are checked as they are.` }] })
    }
    for (const file of files) results.push({ file, kind, findings: checkFile(root, file, kind).sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level)) })
  }
  const counts = Object.fromEntries(LEVELS.map((l) => [l, 0]))
  for (const r of results) for (const f of r.findings) counts[f.level]++
  const failing = failOn === "never" ? 0 : LEVELS.slice(0, LEVELS.indexOf(failOn) + 1).reduce((n, l) => n + counts[l], 0)
  if (annotate) {
    // the most serious first, in case GitHub shows only some of them
    const flat = results.flatMap((r) => r.findings.map((f) => [r.file, f])).sort((a, b) => LEVELS.indexOf(a[1].level) - LEVELS.indexOf(b[1].level))
    for (const [file, f] of flat) write(annotation(file, f) + "\n")
  }
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, summary(results, counts, failOn, failing))
  if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `findings=${LEVELS.reduce((n, l) => n + counts[l], 0)}\nerrors=${counts.error}\nhigh=${counts.high}\nwarnings=${counts.warn}\ninfo=${counts.info}\nfailing=${failing}\n`)
  const checked = results.filter((r) => !r.skipped).length
  write(`Checked ${checked} ${checked === 1 ? "file" : "files"}: ${counts.error} errors, ${counts.high} high, ${counts.warn} warnings, ${counts.info} info.\n`)
  if (failing) {
    write(`::error title=Workflow and manifest check::${failing} ${failing === 1 ? "finding is" : "findings are"} at ${escapeData(failOn)} or above. The job summary lists them.\n`)
    return 1
  }
  return 0
}
