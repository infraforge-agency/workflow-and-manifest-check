// Copies the check engine in from the source it is maintained in, and says whether it changed.
//   node scripts/sync-engine.mjs <path to yamlCheck.js>
import fs from "node:fs"

const from = process.argv[2]
if (!from) {
  console.error("usage: node scripts/sync-engine.mjs <path to yamlCheck.js>")
  process.exit(1)
}
const to = new URL("../src/engine/yamlCheck.js", import.meta.url)
const next = fs.readFileSync(from, "utf8")
const prev = fs.existsSync(to) ? fs.readFileSync(to, "utf8") : ""
if (next === prev) {
  console.log("The engine is already the same.")
} else {
  fs.writeFileSync(to, next)
  console.log("The engine changed. Run npm run check, and read the reworded messages in src/main.js against it.")
}
