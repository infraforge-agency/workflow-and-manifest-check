# Workflow and Manifest Check

A GitHub Action that checks your GitHub Actions workflows and Kubernetes manifests on every pull request, and annotates each finding on the job, step or object it names. It runs inside the job and sends nothing anywhere.

## What it checks

**GitHub Actions workflows**, against GitHub's security hardening guide, its pages on `pull_request_target` and workflow syntax, and its changelog:

- Script injection: an issue or pull request title, a branch name or a comment written into a `run:` script or a `github-script`.
- A contributor's code run with your secrets: a pull request's code checked out or fetched under `pull_request_target`, `workflow_run` or `issue_comment`, and artifacts taken from the triggering run.
- Third-party actions, reusable workflows and Docker images not pinned to a commit or digest.
- `GITHUB_TOKEN` permissions left at the default, or set to `write-all`.
- Runners and actions GitHub has retired, and workflow commands it has disabled or deprecated.
- Workflows GitHub won't run: no `on:`, no `jobs:`, a job with no `runs-on` or steps, a step with both `uses` and `run`.

**Kubernetes manifests**, read the way kubectl reads them:

- API versions removed in a Kubernetes release, with the version that replaces each one.
- Objects the API server refuses: missing `apiVersion`, `kind` or `metadata.name`, a Deployment with no selector or one that doesn't match its pod labels, containers with no image.
- Services whose selector matches no pod in the same file, and disruption budgets that allow no disruptions.
- Pod security settings Kubernetes's own docs warn about: privileged containers, `hostNetwork`, `hostProcess`, `seccomp` set to `Unconfined`, privilege escalation, running as root, capabilities not dropped.
- Images with no fixed version, and containers with no resource requests or readiness probe.

## Use it

```yaml
name: Check workflows and manifests
on:
  pull_request:
permissions:
  contents: read
jobs:
  check:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@v7
        with:
          persist-credentials: false
      - uses: infraforge-agency/workflow-and-manifest-check@v1
        with:
          manifests: |
            k8s/**/*.yaml
```

The check itself warns about `@v1` here, since a tag can be moved. To pin, use the full commit SHA of a release, with the tag as a comment, as GitHub's hardening guide recommends.

The job needs only `contents: read`. The action reads the checked-out files, writes annotations and a job summary, and makes no network requests.

## Inputs

| Input | Default | What it does |
|---|---|---|
| `workflows` | `.github/workflows/*.yml` and `.github/workflows/*.yaml` | Glob patterns for the workflow files, one per line. A line starting with `!` leaves files out. An empty value uses the default. `none` or `false` skips workflows. |
| `manifests` | empty | Glob patterns for Kubernetes manifest files, one per line, such as `k8s/**/*.yaml`. A line starting with `!` leaves files out. Empty, `none` or `false` skips manifests. |
| `fail-on` | `high` | The lowest level that fails the step: `error`, `high`, `warn` (or `warning`), `info` or `never`. |
| `annotations` | `true` | Whether to annotate findings on the files. With `false`, the findings are in the job summary only, and nothing from the files is written to the log. |

Patterns match paths from the workspace folder (`GITHUB_WORKSPACE`). If `actions/checkout` puts the repository in a subfolder with `path:`, start the patterns with that folder. `*` and `**` don't match files or folders whose names start with a dot, so name `.github` in full. On Windows and macOS runners, matching ignores case. `.git` and `node_modules` are never read, and symbolic links aren't followed. A warning in the log and the summary says so when a pattern matches no file, or when there is nothing to check.

## Levels

| Level | Meaning | Shown as |
|---|---|---|
| Error | GitHub or the Kubernetes API server refuses it, or the file couldn't be checked | error annotation |
| High | A security problem, or something that breaks | error annotation |
| Warning | Worth fixing | warning annotation |
| Info | Good practice, or something to read | notice |

Annotations are written most serious first. GitHub shows a limited number of annotations for each step, and the job summary lists the findings in full, up to its own size limit. Files with errors or high findings go in first, so they are cut only when their own findings don't fit. Files whose findings don't fit are named at its end instead, as many as 2,000 characters hold, and the rest are counted. Very long names and messages are cut short.

## Outputs

`findings`, `errors`, `high`, `warnings` and `info` are the number of findings in all and at each level, counted over the findings shown (up to 300 for each file). `failing` is how many are at the `fail-on` level or above.

## Helm charts and kustomize

A Helm chart's templates and its own files (`Chart.yaml`, `values*.yaml`, and test values under `ci/`) aren't Kubernetes YAML until the chart is rendered, so they are left out. A kustomization the patterns match is left out the same way, with the patches, generator files, configurations, Helm values files and other inputs it lists, and the resources it lists are checked as they are. A kustomization file named `Kustomization`, with no extension, needs a pattern of its own, such as `k8s/**/Kustomization`.

The job summary lists each chart and kustomization with every file it left out, each on its own line, after the findings, so a pull request that adds a `Chart.yaml` or a kustomization to leave a file out shows up there. If the summary runs out of room, it says how many left-out files it couldn't name, and a warning in the log says the same.

To check what will be applied, render it in an earlier step (`helm template` or `kustomize build`) to a file, and point `manifests` at that file.

## Limits

- A file over 500 KB, a workflow whose run scripts and `with:` inputs hold over 300 KB, and YAML whose aliases expand to far more than it's written as aren't checked. Each is reported as an error, which fails the step under the default `fail-on`. Split them.
- A file whose name isn't valid UTF-8 isn't read, and is reported as an error.
- Up to 300 findings are shown for each file.
- Each file is checked on its own, so a Service and the workload it selects, or a disruption budget and its pods, are matched only within one file.
- The workflow check doesn't follow a value through a shell script (from one variable into another, through a file or a command's output). Where a step might fetch a pull request's code that way, it says so as a warning, so read that step.
- Expressions are read as written. A value that only exists at run time isn't known.
- A finding whose job, step or object shares its name with another, or is built with an alias or a merge key, is annotated on the file rather than a line.

## The same checks in a browser

The checks also run in the browser at [infraforge.agency/tools/github-actions-check](https://infraforge.agency/tools/github-actions-check/) and [infraforge.agency/tools/kubernetes-manifest-check](https://infraforge.agency/tools/kubernetes-manifest-check/), for a single file.

## Releases and changes

Releases are tagged from `main` as `vX.Y.Z`, and `v1` points at the latest 1.x release. Changes land on `dev` first.

If the check gets something wrong or misses something, open an issue with the smallest YAML that shows it and what you expected. For a change to the checks themselves, open an issue first: the same engine runs the checks on infraforge.agency, and both change together. Security problems go to the address in [SECURITY.md](https://github.com/infraforge-agency/.github/blob/main/SECURITY.md), not to an issue.

## Licence

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE). The packages bundled into `dist/index.cjs` and their licences are listed in [dist/licenses.txt](dist/licenses.txt).

Maintained by [InfraForge](https://infraforge.agency/).
