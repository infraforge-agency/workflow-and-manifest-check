import { escapeData, run } from "./main.js"

// anything run() didn't catch is reported as one escaped error, never as Node's raw stack, which can carry a file
// name with a newline in it into the log, where the runner would read it as a command
try {
  process.exitCode = run()
} catch (e) {
  process.stdout.write(`::error title=Workflow and manifest check::The check stopped: ${escapeData(e?.message || e)}\n`)
  process.exitCode = 1
}
