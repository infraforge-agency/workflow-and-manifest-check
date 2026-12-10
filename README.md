# Workflow and Manifest Check

A GitHub Action that checks your GitHub Actions workflows and Kubernetes manifests on every pull request, and annotates each finding on the line it applies to. It runs inside the job and sends nothing anywhere.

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
- Services whose selector matches no pod in the files, and disruption budgets that allow no disruptions.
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
| `workflows` | `.github/workflows/*.yml` and `.github/workflows/*.yaml` | Glob patterns for the workflow files, one per line. A line starting with `!` leaves files out. `none` skips workflows. |
| `manifests` | empty | Glob patterns for Kubernetes manifest files, one per line, such as `k8s/**/*.yaml`. A line starting with `!` leaves files out. Empty skips manifests. |
| `fail-on` | `high` | The lowest level that fails the step: `error`, `high`, `warn`, `info` or `never`. |
| `annotations` | `true` | Whether to annotate findings on the files. The job summary lists every finding either way. |

Patterns match paths from the repository root. `*` and `**` don't match folders whose names start with a dot, so name `.github` folders in full. `.git` and `node_modules` are never read.

## Levels

| Level | Meaning | Shown as |
|---|---|---|
| Error | GitHub or the Kubernetes API server refuses it | error annotation |
| High | A security problem, or something that breaks | error annotation |
| Warning | Worth fixing | warning annotation |
| Info | Good practice, or something to read | notice |

Annotations are written most serious first, and the job summary lists every finding.

## Outputs

`findings`, `errors`, `high`, `warnings` and `info` are the number of findings in all and at each level. `failing` is how many are at the `fail-on` level or above.

## Helm charts and kustomize

A Helm chart's templates and its own files (`Chart.yaml`, `values.yaml`) aren't Kubernetes YAML until the chart is rendered, so they are left out, with one note for each chart. A kustomization file and the patches it lists are left out the same way, and the resources it lists are checked as they are. To check what will be applied, render it in an earlier step (`helm template` or `kustomize build`) to a file, and point `manifests` at that file.

## Limits

- Files over 500 KB aren't checked. Split them.
- Up to 300 findings are shown for each file.
- The workflow check doesn't follow a value through a shell script (from one variable into another, through a file or a command's output). Where a step might fetch a pull request's code that way, it says so as a warning, so read that step.
- Expressions are read as written. A value that only exists at run time isn't known.

## The same checks in a browser

The checks also run in the browser at [infraforge.agency/tools/github-actions-check](https://infraforge.agency/tools/github-actions-check/) and [infraforge.agency/tools/kubernetes-manifest-check](https://infraforge.agency/tools/kubernetes-manifest-check/), for a single file.

## Reporting a problem

If the check gets something wrong or misses something, open an issue with the smallest YAML that shows it and what you expected.

## Licence

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE). The packages bundled into `dist/index.cjs` and their licences are listed in [dist/licenses.txt](dist/licenses.txt).

Maintained by [InfraForge](https://infraforge.agency/).
