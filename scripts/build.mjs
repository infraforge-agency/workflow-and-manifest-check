// Bundles the action into dist/index.cjs, the file action.yml runs, and writes the licences of the packages bundled
// into it to dist/licenses.txt. dist is committed, because GitHub runs the action from the repository as it is, with
// no install step.
import fs from "node:fs"
import { build } from "esbuild"

const BUNDLED = ["js-yaml", "yaml"]

await build({
  entryPoints: ["src/index.js"],
  bundle: true,
  platform: "node",
  target: "node22",
  format: "cjs",
  outfile: "dist/index.cjs",
  legalComments: "none",
  logLevel: "warning",
})

const notices = BUNDLED.map((name) => {
  const pkg = JSON.parse(fs.readFileSync(`node_modules/${name}/package.json`, "utf8"))
  const licence = fs.readFileSync(`node_modules/${name}/LICENSE`, "utf8").trim()
  return `${name} ${pkg.version} (${pkg.license})\n\n${licence}\n`
})
fs.writeFileSync("dist/licenses.txt", `The packages bundled into dist/index.cjs, and their licences.\n\n${notices.join("\n---\n\n")}`)
