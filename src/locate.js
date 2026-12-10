// Finds the line each finding points at. The engine names a place ("Job build, step Checkout", "Deployment web",
// "Document 3") rather than a line, so the file is read a second time with a parser that keeps positions, and each
// name is worked out the same way the engine works it out. A name that can't be placed gets no line, and its
// annotation goes on the file as a whole: no line is better than a wrong one.
import { LineCounter, isMap, isSeq, parseAllDocuments } from "yaml"

function read(text) {
  const lines = new LineCounter()
  let docs
  try {
    docs = parseAllDocuments(text.replace(/^﻿/, ""), { lineCounter: lines, uniqueKeys: false, strict: false, prettyErrors: false })
  } catch {
    return null
  }
  if (!Array.isArray(docs)) return null
  const line = (node) => (node?.range ? lines.linePos(node.range[0]).line : undefined)
  return { docs, line }
}

const value = (node, key) => {
  if (!isMap(node)) return undefined
  const v = node.get(key, true)
  return v && "value" in v && !isMap(v) && !isSeq(v) ? v.value : v
}

// a workflow: "Job <id>" and "Job <id>, step <name, id or number>"
export function workflowLines(text) {
  const map = new Map()
  const r = read(text)
  const jobs = r && r.docs.length === 1 ? r.docs[0].contents?.get?.("jobs", true) : null
  if (!isMap(jobs)) return map
  for (const pair of jobs.items) {
    const id = pair.key && "value" in pair.key ? String(pair.key.value) : null
    if (id === null) continue
    const job = `Job ${id}`
    if (!map.has(job)) map.set(job, r.line(pair.key))
    const steps = isMap(pair.value) ? pair.value.get("steps", true) : null
    if (!isSeq(steps)) continue
    steps.items.forEach((st, i) => {
      const label = `${job}, step ${value(st, "name") || value(st, "id") || i + 1}`
      if (!map.has(label)) map.set(label, r.line(st))
    })
  }
  return map
}

// manifests: "<kind> <name>", "<kind>" or "Document <n>", counting the items of a List as the engine does
export function manifestLines(text) {
  const map = new Map()
  const r = read(text)
  if (!r) return map
  const nodes = []
  for (const doc of r.docs) {
    const c = doc.contents
    const items = isMap(c) && value(c, "kind") === "List" ? c.get("items", true) : null
    if (isSeq(items)) nodes.push(...items.items)
    else nodes.push(c)
  }
  nodes.forEach((node, i) => {
    let label = `Document ${i + 1}`
    if (isMap(node)) {
      const kind = value(node, "kind")
      const meta = node.get("metadata", true)
      const name = isMap(meta) ? value(meta, "name") : undefined
      label = `${kind || "?"}${name ? ` ${name}` : ""}`
    }
    if (!map.has(label)) map.set(label, r.line(node))
  })
  return map
}
