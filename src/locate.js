// Finds the line each finding points at. The engine names a place ("Job build, step Checkout", "Deployment web",
// "Document 3") rather than a line, so the file is read a second time with a parser that keeps positions, and each
// name is worked out the same way the engine works it out. A name that can't be placed with certainty (two places
// share it, or an alias or merge key could change it) gets no line, and its annotation goes on the file as a whole:
// no line is better than a wrong one.
import { LineCounter, isAlias, isMap, isScalar, isSeq, parseAllDocuments } from "yaml"

const UNSURE = Symbol("unsure")

function read(text) {
  const lines = new LineCounter()
  let docs
  try {
    docs = parseAllDocuments(text.replace(/^\uFEFF/, ""), { lineCounter: lines, uniqueKeys: false, strict: false, prettyErrors: false })
  } catch {
    return null
  }
  if (!Array.isArray(docs)) return null
  const line = (node) => (node?.range ? lines.linePos(node.range[0]).line : undefined)
  return { docs, line }
}

// a node that is an alias, or a mapping with a merge key (<<), can hold keys this reader doesn't see
const merges = (node) => isAlias(node) || (isMap(node) && node.items.some((p) => isScalar(p.key) && p.key.value === "<<"))

// unquoted words that manifests, read as kubectl reads them (YAML 1.1), take as true or false, and this reader
// (YAML 1.2) takes as text
const BOOL_11 = /^(y|Y|yes|Yes|YES|n|N|no|No|NO|on|On|ON|off|Off|OFF)$/
// unquoted numbers with a sign and a 0b, 0o or 0x prefix, numbers that start with a dot, and dates, which the two
// readers turn into different text
const READ_APART = /^[-+]?0[bxo]|^[-+]?\.|^\d{4}-\d\d?-\d\d?/i

// the value of a key as the engine reads it: the last of two equal keys wins (kubectl keeps the last), and a value
// that a merge or an alias could supply, or that YAML 1.1 reads differently when yaml11 is set, is unsure
function value(node, key, yaml11 = false) {
  if (!isMap(node)) return undefined
  if (merges(node)) return UNSURE
  let found
  for (const p of node.items) if (isScalar(p.key) && p.key.value === key) found = p.value
  if (found === undefined || found === null) return undefined
  if (isAlias(found)) return UNSURE
  if (isScalar(found)) {
    if (found.type === "PLAIN" && typeof found.source === "string" && READ_APART.test(found.source)) return UNSURE
    return yaml11 && found.type === "PLAIN" && typeof found.value === "string" && BOOL_11.test(found.value) ? UNSURE : found.value
  }
  return found
}

// a label that names more than one place, or one that is unsure, gets no line
function placer() {
  const map = new Map()
  const unsure = new Set()
  return {
    put(label, line) {
      if (label === UNSURE) return
      if (map.has(label)) map.set(label, undefined)
      else map.set(label, line)
    },
    // every label that starts with the prefix gets no line, and "*" means every label
    spoil(prefix) { unsure.add(prefix) },
    done() {
      for (const p of unsure) for (const k of map.keys()) if (p === "*" || k.startsWith(p)) map.set(k, undefined)
      return map
    },
  }
}

const label = (v) => (v === UNSURE ? UNSURE : v)

// a workflow: "Job <id>" and "Job <id>, step <name, id or number>"
export function workflowLines(text) {
  const out = placer()
  const r = read(text)
  const docs = r ? r.docs.filter((d) => d.contents !== null) : []
  if (docs.length !== 1) return out.done()
  const root = docs[0].contents
  if (merges(root)) return out.done()
  const jobs = value(root, "jobs")
  if (!isMap(jobs) || merges(jobs)) return out.done()
  for (const pair of jobs.items) {
    if (!isScalar(pair.key)) continue
    const job = `Job ${pair.key.value}`
    out.put(job, r.line(pair.key))
    // a job's steps that an alias or a merge key could change get no line, and the job keeps its own
    const steps = value(pair.value, "steps")
    if (steps === UNSURE) { out.spoil(`${job}, step `); continue }
    if (!isSeq(steps)) continue
    steps.items.forEach((st, i) => {
      if (merges(st)) { out.spoil(`${job}, step `); return }
      const name = value(st, "name")
      const id = value(st, "id")
      // a name or id that is a list or a mapping is written out by the engine in a way this reader can't match
      if (name === UNSURE || id === UNSURE || isMap(name) || isSeq(name) || isMap(id) || isSeq(id)) { out.spoil(`${job}, step `); return }
      const shown = (name !== undefined && !isMap(name) && !isSeq(name) ? name : null) || (id !== undefined && !isMap(id) && !isSeq(id) ? id : null) || i + 1
      out.put(`${job}, step ${shown}`, r.line(st))
    })
  }
  return out.done()
}

// manifests: "<kind> <name>", "<kind>" or "Document <n>", leaving out empty documents and counting the items of a
// List as the engine does
export function manifestLines(text) {
  const out = placer()
  const r = read(text)
  if (!r) return out.done()
  const nodes = []
  for (const doc of r.docs) {
    const c = doc.contents
    if (c === null || (isScalar(c) && (c.value === null || c.value === undefined))) continue
    if (merges(c)) { out.spoil("*"); continue }
    const kind = isMap(c) ? value(c, "kind", true) : undefined
    const items = kind === "List" ? value(c, "items") : null
    // a List whose items an alias gives can't be counted the way the engine counts them
    if (kind === UNSURE || items === UNSURE) { out.spoil("*"); continue }
    if (isSeq(items)) nodes.push(...items.items)
    else nodes.push(c)
  }
  nodes.forEach((node, i) => {
    if (isAlias(node) || merges(node)) { out.spoil("*"); return }
    let name = `Document ${i + 1}`
    if (isMap(node)) {
      const kind = value(node, "kind", true)
      const meta = value(node, "metadata")
      if (kind === UNSURE || meta === UNSURE || merges(meta)) { out.spoil("*"); return }
      const n = isMap(meta) ? value(meta, "name", true) : undefined
      if (n === UNSURE) { out.spoil("*"); return }
      name = `${kind || "?"}${n ? ` ${n}` : ""}`
    }
    out.put(label(name), r.line(node))
  })
  return out.done()
}
