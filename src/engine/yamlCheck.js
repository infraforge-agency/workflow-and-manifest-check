// Two YAML checks that run in the browser: Kubernetes manifests (removed APIs from the Kubernetes deprecation guide,
// fields the API server rejects, and settings Kubernetes's own docs warn about) and GitHub Actions workflows (GitHub's
// security hardening guide and its page on pull_request_target, its workflow syntax reference and changelog for
// retired runners and actions, and the actions/checkout README for its v7 refusal of fork code). Nothing is sent anywhere.
import yaml from "js-yaml"

const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v)
const list = (xs) => (xs.length < 3 ? xs.join(" and ") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`)
const rank = { error: 0, high: 1, warn: 2, info: 3 }
// how much a document holds once its aliases are expanded, counting each value and each 50 characters of text in keys
// and strings, stopping at the cap
function expanded(docs, cap) {
  let n = 0
  const stack = [...docs]
  while (stack.length) {
    const v = stack.pop()
    if (++n > cap) return n
    if (v && typeof v === "object") for (const k of Object.keys(v)) { stack.push(v[k]); n += Math.floor(k.length / 50) }
    else if (typeof v === "string") n += Math.floor(v.length / 50)
  }
  return n
}
// Manifests are read as kubectl reads them, with go-yaml v2 (sigs.k8s.io/yaml): unquoted y, yes, on, n, no and off are
// true or false as well as true and false, and a date stays text
const TRUE_11 = ["y", "Y", "yes", "Yes", "YES", "true", "True", "TRUE", "on", "On", "ON"]
const FALSE_11 = ["n", "N", "no", "No", "NO", "false", "False", "FALSE", "off", "Off", "OFF"]
const BOOL_11 = new yaml.Type("tag:yaml.org,2002:bool", { kind: "scalar", resolve: (s) => TRUE_11.includes(s) || FALSE_11.includes(s), construct: (s) => TRUE_11.includes(s), predicate: (v) => typeof v === "boolean" })
const KUBECTL_SCHEMA = yaml.CORE_SCHEMA.extend({ implicit: [BOOL_11, yaml.types.merge], explicit: [yaml.types.binary, yaml.types.omap, yaml.types.pairs, yaml.types.set] })
// go-yaml also reads \' in a double-quoted string as a quote, which YAML itself doesn't allow (kubectl reads text that
// fails as JSON as YAML too). For manifests, the string js-yaml stops in is read that way to its end and the text is
// read again, up to 20 strings. A key twice in one mapping is read as well, keeping the last, since kubectl keeps one
// of them without a word (sigs.k8s.io/yaml's Unmarshal); the first such key comes back as dup.
function loadAll(text, kubectl) {
  if (!kubectl) return { docs: yaml.loadAll(text) }
  // js-yaml drops a leading BOM, which would move the positions its errors give by one
  text = text.replace(/^﻿/, "")
  let dup = null
  for (let fixes = 0; ; fixes++) {
    try { return { docs: yaml.loadAll(text, null, { schema: KUBECTL_SCHEMA, json: !!dup }), dup } } catch (e) {
      const msg = String(e.message).split("\n")[0]
      if (!dup && /^duplicated mapping key/.test(msg)) { dup = msg; continue }
      const at = e.mark?.position
      if (fixes >= 20 || !/^unknown escape sequence/.test(msg) || text[at] !== "'" || text[at - 1] !== "\\") throw e
      let out = "", k = at
      while (k < text.length && text[k] !== '"') {
        if (text[k] === "\\") { out += text[k + 1] === "'" ? "'" : text.slice(k, k + 2); k += 2 } else out += text[k++]
      }
      text = text.slice(0, at - 1) + out + text.slice(k)
    }
  }
}
function parseAll(text, kubectl = false) {
  if (text.length > 500000) return { error: "That's more than 500 KB of YAML. Check it in parts of 500 KB or less." }
  let docs, dup
  try { ({ docs, dup } = loadAll(text, kubectl)); docs = docs.filter((d) => d !== null && d !== undefined) } catch (e) {
    const msg = String(e.message).split("\n")[0]
    return { error: /duplicated mapping key/i.test(msg) ? `A key appears twice in one mapping (${msg}). GitHub refuses that; keep one.` : `This couldn't be read as YAML: ${msg}` }
  }
  if (expanded(docs, 200000) > 200000) return { error: "This YAML expands to far more than it's written as, through aliases, so it isn't read." }
  return { docs, dup }
}

// ---------------------------------------------------------------------------------------------------------------
// Kubernetes manifests

// API versions removed from Kubernetes, and the release that removed them (Kubernetes deprecated API migration guide)
const REMOVED = [
  [["extensions/v1beta1", "apps/v1beta1", "apps/v1beta2"], ["Deployment", "ReplicaSet"], "1.16", "apps/v1"],
  [["extensions/v1beta1", "apps/v1beta2"], ["DaemonSet"], "1.16", "apps/v1"],
  [["apps/v1beta1", "apps/v1beta2"], ["StatefulSet"], "1.16", "apps/v1"],
  [["authentication.k8s.io/v1beta1"], ["TokenReview"], "1.22", "authentication.k8s.io/v1"],
  [["authorization.k8s.io/v1beta1"], ["LocalSubjectAccessReview", "SelfSubjectAccessReview", "SubjectAccessReview", "SelfSubjectRulesReview"], "1.22", "authorization.k8s.io/v1"],
  [["extensions/v1beta1"], ["NetworkPolicy"], "1.16", "networking.k8s.io/v1"],
  [["extensions/v1beta1"], ["PodSecurityPolicy"], "1.16", "policy/v1beta1, itself removed in 1.25"],
  [["extensions/v1beta1", "networking.k8s.io/v1beta1"], ["Ingress"], "1.22", "networking.k8s.io/v1"],
  [["networking.k8s.io/v1beta1"], ["IngressClass"], "1.22", "networking.k8s.io/v1"],
  [["rbac.authorization.k8s.io/v1beta1"], ["ClusterRole", "ClusterRoleBinding", "Role", "RoleBinding"], "1.22", "rbac.authorization.k8s.io/v1"],
  [["admissionregistration.k8s.io/v1beta1"], ["MutatingWebhookConfiguration", "ValidatingWebhookConfiguration"], "1.22", "admissionregistration.k8s.io/v1"],
  [["apiextensions.k8s.io/v1beta1"], ["CustomResourceDefinition"], "1.22", "apiextensions.k8s.io/v1"],
  [["apiregistration.k8s.io/v1beta1"], ["APIService"], "1.22", "apiregistration.k8s.io/v1"],
  [["certificates.k8s.io/v1beta1"], ["CertificateSigningRequest"], "1.22", "certificates.k8s.io/v1"],
  [["coordination.k8s.io/v1beta1"], ["Lease"], "1.22", "coordination.k8s.io/v1"],
  [["scheduling.k8s.io/v1beta1"], ["PriorityClass"], "1.22", "scheduling.k8s.io/v1"],
  [["storage.k8s.io/v1beta1"], ["CSIDriver", "CSINode", "StorageClass", "VolumeAttachment"], "1.22", "storage.k8s.io/v1"],
  [["batch/v1beta1"], ["CronJob"], "1.25", "batch/v1"],
  [["discovery.k8s.io/v1beta1"], ["EndpointSlice"], "1.25", "discovery.k8s.io/v1"],
  [["events.k8s.io/v1beta1"], ["Event"], "1.25", "events.k8s.io/v1"],
  [["autoscaling/v2beta1"], ["HorizontalPodAutoscaler"], "1.25", "autoscaling/v2"],
  [["policy/v1beta1"], ["PodDisruptionBudget"], "1.25", "policy/v1"],
  [["policy/v1beta1"], ["PodSecurityPolicy"], "1.25", "Pod Security Admission (there's no replacement API)"],
  [["node.k8s.io/v1beta1"], ["RuntimeClass"], "1.25", "node.k8s.io/v1"],
  [["autoscaling/v2beta2"], ["HorizontalPodAutoscaler"], "1.26", "autoscaling/v2"],
  [["flowcontrol.apiserver.k8s.io/v1beta1"], ["FlowSchema", "PriorityLevelConfiguration"], "1.26", "flowcontrol.apiserver.k8s.io/v1, or v1beta3 on clusters older than 1.29"],
  [["storage.k8s.io/v1beta1"], ["CSIStorageCapacity"], "1.27", "storage.k8s.io/v1"],
  [["flowcontrol.apiserver.k8s.io/v1beta2"], ["FlowSchema", "PriorityLevelConfiguration"], "1.29", "flowcontrol.apiserver.k8s.io/v1"],
  [["flowcontrol.apiserver.k8s.io/v1beta3"], ["FlowSchema", "PriorityLevelConfiguration"], "1.32", "flowcontrol.apiserver.k8s.io/v1"],
]
const WORKLOADS = { Deployment: (d) => d.spec?.template, StatefulSet: (d) => d.spec?.template, DaemonSet: (d) => d.spec?.template, ReplicaSet: (d) => d.spec?.template, ReplicationController: (d) => d.spec?.template, Job: (d) => d.spec?.template, CronJob: (d) => d.spec?.jobTemplate?.spec?.template, Pod: (d) => d }
const SECRETISH = /(password|passwd|secret|token|api[_-]?key|private[_-]?key|access[_-]?key)/i
// names that point at a secret or describe one rather than hold it, and values that are settings, not secrets
const SECRET_POINTER = /_(FILE|PATH|URL|URI|ENDPOINT|HOST|DIR|NAME|TTL|SECONDS|MINUTES|HOURS|DAYS|TIMEOUT|EXPIRY|EXPIRE|EXPIRES|EXPIRATION|INTERVAL|LIFETIME|DURATION|LENGTH|TYPE|MODE|ENABLED|ALGORITHM|ISSUER|AUDIENCE)$/i
const SETTING_VALUE = /^(true|false|yes|no|on|off|0|1)$/i
// a value that refers to another variable ($(DB_PASSWORD)) or is a duration, and a number in a variable named as a count
// or limit (MAX_TOKENS, PASSWORD_MIN_LEN)
const REFERENCE_VALUE = /^\$\([A-Za-z_][A-Za-z0-9_.-]*\)$|^\d+(ms|s|m|h|d)$/
const COUNT_NAME = /(^|_)(MAX|MIN|LEN|COUNT|LIMIT|SIZE|TOKENS)(_|$)/i
// capabilities the baseline lets a container add; Pod Security Admission compares the names exactly
const BASELINE_CAPS = ["AUDIT_WRITE", "CHOWN", "DAC_OVERRIDE", "FOWNER", "FSETID", "KILL", "MKNOD", "NET_BIND_SERVICE", "SETFCAP", "SETGID", "SETPCAP", "SETUID", "SYS_CHROOT"]
// volume types the restricted level allows; Pod Security Admission also allows image volumes from 1.33
// (check_restrictedVolumes.go), which the Pod Security Standards page doesn't list yet
const RESTRICTED_VOLUMES = ["configMap", "csi", "downwardAPI", "emptyDir", "ephemeral", "persistentVolumeClaim", "projected", "secret", "image"]
// fields a pod with spec.os.name: windows must not set, at pod and container level; the API server refuses the pod
// if any is set, even to false (Kubernetes's Windows containers page, and validateWindows in its API validation, which
// also refuses hostUsers, supplementalGroupsPolicy and seLinuxChangePolicy)
const WIN_POD_FIELDS = ["seLinuxOptions", "seccompProfile", "appArmorProfile", "fsGroup", "fsGroupChangePolicy", "runAsUser", "runAsGroup", "supplementalGroups", "supplementalGroupsPolicy", "seLinuxChangePolicy"]
const WIN_CONTAINER_FIELDS = ["seLinuxOptions", "seccompProfile", "appArmorProfile", "capabilities", "readOnlyRootFilesystem", "privileged", "allowPrivilegeEscalation", "procMount", "runAsUser", "runAsGroup"]
const isSet = (v) => v !== undefined && v !== null
const setsResources = (r) => isObj(r) && (r.cpu !== undefined || r.memory !== undefined)
// sysctls the Pod Security Standards' baseline allows, each with the release that added it to the list where that's
// recent enough to matter (Pod Security Standards page, read 2026-11-16)
const SAFE_SYSCTLS = { "kernel.shm_rmid_forced": "", "net.ipv4.ip_local_port_range": "", "net.ipv4.ip_unprivileged_port_start": "", "net.ipv4.tcp_syncookies": "", "net.ipv4.ping_group_range": "", "net.ipv4.ip_local_reserved_ports": "", "net.ipv4.tcp_keepalive_time": "", "net.ipv4.tcp_fin_timeout": "", "net.ipv4.tcp_keepalive_intvl": "", "net.ipv4.tcp_keepalive_probes": "", "net.ipv4.tcp_rmem": "1.32", "net.ipv4.tcp_wmem": "1.32", "net.ipv4.tcp_slow_start_after_idle": "1.37", "net.ipv4.tcp_notsent_lowat": "1.37" }
// SELinux types the baseline allows (container_engine_t since 1.31); a custom user or role isn't allowed
const SELINUX_TYPES = ["", "container_t", "container_init_t", "container_kvm_t", "container_engine_t"]
const seLinuxIssues = (o) => (isObj(o) ? [...(o.type !== undefined && !SELINUX_TYPES.includes(String(o.type)) ? [`type ${o.type}`] : []), ...["user", "role"].filter((k) => o[k] !== undefined && o[k] !== "").map((k) => `${k} ${o[k]}`)] : [])
const APPARMOR_TYPES = ["RuntimeDefault", "Localhost"]
// host set in a probe or lifecycle hook, which the baseline forbids from 1.34
const probeHosts = (c) => [
  ...["livenessProbe", "readinessProbe", "startupProbe"].flatMap((p) => ["httpGet", "tcpSocket"].map((k) => [`${p}.${k}.host`, c[p]?.[k]?.host])),
  ...["postStart", "preStop"].flatMap((p) => ["httpGet", "tcpSocket"].map((k) => [`lifecycle.${p}.${k}.host`, c.lifecycle?.[p]?.[k]?.host])),
].filter(([, h]) => h !== undefined && h !== null && h !== "").map(([f]) => f)
const ns = (d) => d.metadata?.namespace || "default"
// an object with no namespace goes to whichever one it's applied to, so it can meet objects in any
const nsOf = (d) => d.metadata?.namespace || ""
// labels Kubernetes adds to the pods it makes (a Job's name and uid, a StatefulSet pod's name and index, revision
// hashes): a selector on one can't be matched against these manifests, so it gets no finding either way
const SET_BY_CONTROLLERS = ["job-name", "batch.kubernetes.io/job-name", "controller-uid", "batch.kubernetes.io/controller-uid", "batch.kubernetes.io/job-completion-index", "statefulset.kubernetes.io/pod-name", "apps.kubernetes.io/pod-index", "controller-revision-hash", "pod-template-hash", "pod-template-generation"]
const setByControllers = (sel) => isObj(sel) && Object.keys(sel).some((k) => SET_BY_CONTROLLERS.includes(k))
// review objects, which the API server answers without storing them, need no name
const REVIEWS = /^(authentication\.k8s\.io\/\S+ (TokenReview|SelfSubjectReview)|authorization\.k8s\.io\/\S+ (SubjectAccessReview|SelfSubjectAccessReview|LocalSubjectAccessReview|SelfSubjectRulesReview))$/
const KUSTOMIZE = /^kustomize\.config\.k8s\.io\//
// configuration files that Kubernetes components and tools read from disk (the API server's admission, audit and
// encryption files, the kubelet's, kubeadm's, kind's, a kubeconfig), which no API server serves
const COMPONENT_CONFIG = /^([a-z0-9-]+\.)+config\.k8s\.io\/|^(apiserver|audit|kubeadm|client\.authentication|eventratelimit\.admission)\.k8s\.io\/|^kind\.x-k8s\.io\/|^k3d\.io\//
// fields the API server takes only as text: a number or true or false in one makes it refuse the object
const unquoted = (m) => (isObj(m) ? Object.keys(m).filter((k) => typeof m[k] === "number" || typeof m[k] === "boolean") : [])
const QUOTE = "The API server takes only text in this field, so it refuses the object when a value there is a number, or true or false. Without quotes, YAML reads 8080 as a number, and true, false, yes, no, on and off as true or false: write \"8080\" or \"true\"."
// kubectl apply without --server-side reads an object's own annotations as text only, and when one isn't, writes them
// back empty before sending it (GetModifiedConfiguration), so the API server never sees them
const QUOTE_ANNOTATIONS = "The API server takes only text in annotations. A number, or true or false, here gets the object refused by kubectl create and kubectl apply --server-side, and kubectl apply without --server-side drops all of its annotations without a word. Without quotes, YAML reads 8080 as a number, and true, false, yes, no, on and off as true or false: write \"8080\" or \"true\"."
const LABEL_SELECTOR_KINDS = ["Deployment", "StatefulSet", "DaemonSet", "ReplicaSet", "Job", "PodDisruptionBudget"]
const isComponentConfig = (d) => COMPONENT_CONFIG.test(String(d.apiVersion)) || (d.apiVersion === "v1" && d.kind === "Config")
// a LabelSelector: matchLabels and matchExpressions (In, NotIn, Exists, DoesNotExist) all have to hold
function selectsAll(sel, labels) {
  const l = isObj(labels) ? labels : {}
  const ml = isObj(sel?.matchLabels) ? sel.matchLabels : {}
  const me = Array.isArray(sel?.matchExpressions) ? sel.matchExpressions : []
  if (!Object.keys(ml).length && !me.length) return false
  if (!Object.entries(ml).every(([k, v]) => l[k] === v)) return false
  return me.every((e) => {
    const has = Object.hasOwn(l, e?.key), vals = Array.isArray(e?.values) ? e.values.map(String) : []
    return e?.operator === "In" ? has && vals.includes(String(l[e.key])) : e?.operator === "NotIn" ? !has || !vals.includes(String(l[e.key])) : e?.operator === "Exists" ? has : e?.operator === "DoesNotExist" ? !has : false
  })
}

export function checkManifests(text) {
  const parsed = parseAll(text, true)
  if (parsed.error) return parsed
  const docs = parsed.docs.flatMap((d) => (isObj(d) && d.kind === "List" && Array.isArray(d.items) ? d.items : [d]))
  if (!docs.length) return { error: "There's no manifest here." }
  const findings = []
  if (parsed.dup) findings.push({ level: "warn", title: "A key appears twice in one mapping", text: `YAML doesn't allow that (${parsed.dup}), but kubectl applies the file and keeps only one of them, without a word. This check read the last one. Keep one.`, where: "Manifests" })
  const objects = []
  docs.forEach((d, i) => {
    const where = isObj(d) ? `${d.kind || "?"}${d.metadata?.name ? ` ${d.metadata.name}` : ""}` : `Document ${i + 1}`
    const add = (level, title, text) => findings.push({ level, title, text, where })
    if (!isObj(d)) { add("error", "Not a Kubernetes object", "Each YAML document should be one object with apiVersion, kind and metadata."); return }
    if (KUSTOMIZE.test(String(d.apiVersion))) { add("info", "A kustomization file", "This is a kustomize file, not an object the API server applies. Run \"kustomize build\" (or \"kubectl kustomize\") and paste the output."); return }
    if (isComponentConfig(d)) { add("info", "A configuration file, not an object", "This configures a Kubernetes component or tool, such as the API server, the kubelet, kubeadm, kind, k3d or kubectl, from a file. It isn't an object you apply to a cluster, so it isn't checked here."); return }
    objects.push({ d, where })
    for (const k of ["apiVersion", "kind"]) if (typeof d[k] !== "string" || !d[k]) add("error", `No ${k}`, `Every object needs ${k}; the API server refuses one without it.`)
    if (!d.metadata?.name && !d.metadata?.generateName && !REVIEWS.test(`${d.apiVersion} ${d.kind}`)) add("error", "No metadata.name", "Every object needs metadata.name (or generateName); the API server refuses one without it.")
    for (const [versions, kinds, release, use] of REMOVED) if (versions.includes(d.apiVersion) && kinds.includes(d.kind)) add("error", `${d.apiVersion} ${d.kind} was removed in Kubernetes ${release}`, `Clusters on ${release} or later refuse it. Use ${use}.`)
    const quote = (field, m, text = QUOTE) => { const keys = unquoted(m); if (keys.length) add("error", `Quote the ${keys.length === 1 ? "value" : "values"} of ${list(keys)} in ${field}`, text) }
    quote("metadata.labels", d.metadata?.labels)
    quote("metadata.annotations", d.metadata?.annotations, QUOTE_ANNOTATIONS)
    if (d.apiVersion === "v1" && (d.kind === "ConfigMap" || d.kind === "Secret")) for (const f of d.kind === "ConfigMap" ? ["data", "binaryData"] : ["data", "stringData"]) quote(f, d[f])
    if (d.apiVersion === "v1" && (d.kind === "Service" || d.kind === "ReplicationController")) quote("spec.selector", d.spec?.selector)
    if (LABEL_SELECTOR_KINDS.includes(d.kind)) quote("spec.selector.matchLabels", d.spec?.selector?.matchLabels)
    if (d.kind === "NetworkPolicy") quote("spec.podSelector.matchLabels", d.spec?.podSelector?.matchLabels)

    const workload = typeof d.kind === "string" && Object.hasOwn(WORKLOADS, d.kind)
    const template = workload ? WORKLOADS[d.kind](d) : undefined
    // the pod template's labels, annotations and node selector, at the path each kind keeps the template
    const at = d.kind === "Pod" ? "" : d.kind === "CronJob" ? "spec.jobTemplate.spec.template." : "spec.template."
    if (d.kind === "CronJob") for (const f of ["labels", "annotations"]) quote(`spec.jobTemplate.metadata.${f}`, d.spec?.jobTemplate?.metadata?.[f])
    if (workload && at) for (const f of ["labels", "annotations"]) quote(`${at}metadata.${f}`, template?.metadata?.[f])
    // a ReplicationController's selector is a plain map, and one left out is set from the template's labels
    if (d.kind === "ReplicationController" && d.apiVersion === "v1" && isObj(d.spec?.selector) && Object.keys(d.spec.selector).length && !selectsAll({ matchLabels: d.spec.selector }, template?.metadata?.labels)) add("error", "The selector doesn't match the pod labels", "spec.selector must match spec.template.metadata.labels; the API server refuses the ReplicationController with \"`selector` does not match template `labels`\".")
    if (workload && d.kind !== "Pod" && d.kind !== "CronJob" && d.kind !== "Job" && String(d.apiVersion).startsWith("apps/")) {
      const sel = d.spec?.selector
      const empty = isObj(sel) && !Object.keys(sel.matchLabels || {}).length && !(sel.matchExpressions || []).length
      if (d.apiVersion === "apps/v1" && !isObj(sel)) add("error", "No spec.selector", `In apps/v1 a ${d.kind} must set spec.selector, and it must match the pod template's labels.`)
      else if (empty) add("error", "An empty selector", `An apps/v1 ${d.kind} needs a selector with at least one label; the API server refuses an empty one.`)
      else if (isObj(sel) && !selectsAll(sel, template?.metadata?.labels)) add("error", "The selector doesn't match the pod labels", `spec.selector must match spec.template.metadata.labels; the API server refuses the ${d.kind} with "\`selector\` does not match template \`labels\`".`)
    }
    const spec = template?.spec
    if (!isObj(spec)) return
    quote(`${at}spec.nodeSelector`, spec.nodeSelector)
    // Windows pods: the Linux-only fields are refused outright, and the restricted level's Linux-only rules don't apply
    const win = spec.os?.name === "windows"
    if (win) {
      const psc = isObj(spec.securityContext) ? spec.securityContext : {}
      const set = [...WIN_POD_FIELDS.filter((f) => isSet(psc[f])).map((f) => `securityContext.${f}`), ...(Array.isArray(psc.sysctls) && psc.sysctls.length ? ["securityContext.sysctls"] : []), ...["hostPID", "hostIPC"].filter((f) => spec[f] === true), ...["shareProcessNamespace", "hostUsers"].filter((f) => isSet(spec[f]))]
      if (set.length) add("error", `A Windows pod can't set ${list(set)}`, "With spec.os.name: windows the API server refuses a pod that sets these Linux-only fields, even to false. Remove them.")
    }
    if (spec.hostNetwork === true) add("high", "hostNetwork: true", "The pod shares the node's network stack, so it can reach anything the node can and bind the node's ports.")
    if (!win && (spec.hostPID === true || spec.hostIPC === true)) add("high", `${spec.hostPID ? "hostPID" : "hostIPC"}: true`, "The pod can see the node's processes or shared memory. Kubernetes's Pod Security Standards forbid this at the baseline level.")
    for (const v of Array.isArray(spec.volumes) ? spec.volumes : []) {
      if (!isObj(v)) continue
      if (isObj(v.hostPath)) add("warn", `hostPath volume ${v.name || ""}`.trim(), `It mounts ${v.hostPath.path || "a path"} from the node. Kubernetes's Pod Security Standards forbid hostPath volumes at the baseline level; use a PersistentVolume instead.`)
      else if (!RESTRICTED_VOLUMES.some((t) => isSet(v[t]))) {
        // a volume with no source set, or one set to null, becomes emptyDir before admission (SetDefaults_Volume)
        const type = Object.keys(v).find((k) => k !== "name" && isSet(v[k]))
        if (type) add("info", `${type} volume ${v.name || ""}`.trim(), `The restricted level allows only ${list(RESTRICTED_VOLUMES.slice(0, -1))} volumes, and image volumes from Kubernetes 1.33; a PersistentVolumeClaim can reach other storage.`)
      }
    }
    if (!win) for (const sc of Array.isArray(spec.securityContext?.sysctls) ? spec.securityContext.sysctls : []) {
      if (!sc?.name) continue
      const name = String(sc.name)
      if (!Object.hasOwn(SAFE_SYSCTLS, name)) add("warn", `sysctl ${name}`, "The Pod Security Standards' baseline level allows only a short list of safe sysctls; this isn't on it.")
      else if (SAFE_SYSCTLS[name]) add("info", `sysctl ${name} needs Kubernetes ${SAFE_SYSCTLS[name]}`, `The baseline level allows it from Kubernetes ${SAFE_SYSCTLS[name]}; on older clusters that enforce baseline the pod is refused.`)
    }
    if (!win && spec.securityContext?.seccompProfile?.type === "Unconfined") add("warn", "seccomp Unconfined for the pod", "The baseline level forbids an Unconfined seccomp profile.")
    const podAppArmor = spec.securityContext?.appArmorProfile?.type
    if (!win && podAppArmor !== undefined && !APPARMOR_TYPES.includes(podAppArmor)) add("warn", `AppArmor ${podAppArmor} for the pod`, "The baseline level allows only RuntimeDefault or Localhost AppArmor profiles.")
    const podSeLinux = win ? [] : seLinuxIssues(spec.securityContext?.seLinuxOptions)
    if (podSeLinux.length) add("warn", `SELinux ${list(podSeLinux)} for the pod`, "The baseline level allows only the container_t, container_init_t, container_kvm_t and container_engine_t types, and no custom SELinux user or role.")
    if (spec.securityContext?.windowsOptions?.hostProcess === true) add("high", "hostProcess: true for the pod", "A Windows HostProcess pod runs with privileged access to the node. The baseline level forbids it.")
    const containers = [...(Array.isArray(spec.initContainers) ? spec.initContainers : []).map((c) => [c, true]), ...(Array.isArray(spec.containers) ? spec.containers : []).map((c) => [c, false])]
    const podSeccomp = spec.securityContext?.seccompProfile?.type
    const podRunAsUser = spec.securityContext?.runAsUser
    if (!(Array.isArray(spec.containers) && spec.containers.length)) add("error", "No containers", "A pod needs at least one container in spec.containers.")
    const podRunAsNonRoot = spec.securityContext?.runAsNonRoot === true
    // a pod gets traffic only once all its containers are ready, so a readiness probe on any of them holds it back
    const podReadiness = containers.some(([c, init]) => isObj(c) && isObj(c.readinessProbe) && (!init || c.restartPolicy === "Always"))
    for (const [c, init] of containers) {
      if (!isObj(c)) continue
      const name = c.name || "(unnamed)"
      const cadd = (level, title, text) => findings.push({ level, title: `${name}: ${title}`, text, where })
      if (!c.name) cadd("error", "no name", "Every container needs a name.")
      const envKeys = (Array.isArray(c.env) ? c.env : []).filter((e) => isObj(e) && (typeof e.value === "number" || typeof e.value === "boolean")).map((e) => String(e.name))
      if (envKeys.length) cadd("error", `quote the ${envKeys.length === 1 ? "value" : "values"} of ${list(envKeys)} in env`, QUOTE)
      for (const f of ["command", "args"]) {
        const items = (Array.isArray(c[f]) ? c[f] : []).filter((x) => typeof x === "number" || typeof x === "boolean")
        if (items.length) cadd("error", `quote ${list(items.map(String))} in ${f}`, QUOTE)
      }
      if (typeof c.image !== "string" || !c.image) cadd("error", "no image", "Every container needs an image.")
      else {
        const ref = c.image.split("@")[0]
        const tag = ref.slice(ref.lastIndexOf("/") + 1).includes(":") ? ref.slice(ref.lastIndexOf(":") + 1) : null
        if (!c.image.includes("@") && (!tag || tag === "latest")) cadd("warn", `image ${c.image} has no fixed version`, `${tag ? ":latest" : "With no tag, Kubernetes pulls :latest, which"} can change under you, so pods started at different times can run different code. Kubernetes also defaults imagePullPolicy to Always for it. Use a version tag or a digest.`)
      }
      const sc = isObj(c.securityContext) ? c.securityContext : {}
      if (win) {
        const set = WIN_CONTAINER_FIELDS.filter((f) => isSet(sc[f]))
        if (set.length) cadd("error", `a Windows pod can't set ${list(set)}`, "With spec.os.name: windows the API server refuses a pod whose containers set these Linux-only fields in securityContext, even to false. Remove them.")
      }
      if (!win && sc.privileged === true) cadd("high", "privileged: true", "A privileged container has almost the same access as processes on the node. The Pod Security Standards forbid it at the baseline level.")
      if (!win && Array.isArray(sc.capabilities?.add)) {
        const risky = sc.capabilities.add.map(String).filter((x) => !BASELINE_CAPS.includes(x))
        const spelled = risky.filter((x) => BASELINE_CAPS.includes(x.toUpperCase().replace(/^CAP_/, "")))
        if (risky.length) cadd("warn", `adds ${list(risky)}`, `The Pod Security Standards' baseline level allows adding only a short list of capabilities; these aren't on it.${spelled.length ? ` It matches names exactly, so write ${list(spelled.map((x) => `${x.toUpperCase().replace(/^CAP_/, "")} rather than ${x}`))}.` : ""}`)
        // the restricted level lets a container add back only NET_BIND_SERVICE
        const extra = sc.capabilities.add.map(String).filter((x) => BASELINE_CAPS.includes(x) && x !== "NET_BIND_SERVICE")
        if (extra.length) cadd("info", `adds ${list(extra)}`, "The restricted level allows adding back only NET_BIND_SERVICE.")
      }
      for (const p of Array.isArray(c.ports) ? c.ports : []) if (p?.hostPort) cadd("warn", `hostPort ${p.hostPort}`, "The baseline level forbids host ports; use a Service instead.")
      // the API server takes an unmasked proc mount only in a user namespace, where the baseline allows it from 1.35
      if (!win && sc.procMount === "Unmasked") spec.hostUsers === false ? cadd("info", "procMount: Unmasked", "The baseline level allows an unmasked proc mount in a pod with hostUsers: false from Kubernetes 1.35; older clusters that enforce baseline refuse the pod.") : cadd("error", "procMount: Unmasked needs hostUsers: false", "The API server refuses an unmasked proc mount unless the pod sets hostUsers: false.")
      if (!win && sc.seccompProfile?.type === "Unconfined") cadd("warn", "seccomp Unconfined", "The baseline level forbids an Unconfined seccomp profile.")
      const aaType = win ? undefined : sc.appArmorProfile?.type
      const aaNote = template?.metadata?.annotations?.[`container.apparmor.security.beta.kubernetes.io/${c.name}`]
      if ((aaType !== undefined && !APPARMOR_TYPES.includes(aaType)) || (aaNote !== undefined && aaNote !== "runtime/default" && !String(aaNote).startsWith("localhost/"))) cadd("warn", `AppArmor ${aaType ?? aaNote}`, "The baseline level allows only the RuntimeDefault or Localhost AppArmor profiles (runtime/default or localhost/ in the older annotation).")
      const cSeLinux = win ? [] : seLinuxIssues(sc.seLinuxOptions)
      if (cSeLinux.length) cadd("warn", `SELinux ${list(cSeLinux)}`, "The baseline level allows only the container_t, container_init_t, container_kvm_t and container_engine_t types, and no custom SELinux user or role.")
      if (sc.windowsOptions?.hostProcess === true) cadd("high", "hostProcess: true", "A Windows HostProcess container runs with privileged access to the node. The baseline level forbids it.")
      const hosts = probeHosts(c)
      if (hosts.length) cadd("warn", `host set in ${list(hosts)}`, "From Kubernetes 1.34 the baseline level forbids host in probes and lifecycle hooks: the kubelet makes those requests from the node, so a host there can point it at any address the node reaches. Leave host unset so they go to the pod.")
      // the restricted level's privilege escalation, capabilities and seccomp rules are Linux-only
      if (!win && sc.allowPrivilegeEscalation !== false) cadd("info", "allowPrivilegeEscalation isn't false", "The restricted Pod Security Standard requires allowPrivilegeEscalation: false.")
      const nonRoot = sc.runAsNonRoot ?? (podRunAsNonRoot ? true : undefined)
      // from 1.35 the restricted level lets a pod with hostUsers: false run as any user, root included, in its namespace
      const userns = spec.hostUsers === false ? " From Kubernetes 1.35 it doesn't ask this of a pod with hostUsers: false, as this one sets." : ""
      if (nonRoot !== true) cadd("info", sc.runAsNonRoot === false ? "runAsNonRoot: false overrides the pod" : "may run as root", `The restricted Pod Security Standard requires runAsNonRoot: true, set on the pod or the container, with no container setting it false.${userns}`)
      if (!win && (sc.runAsUser ?? podRunAsUser) === 0) cadd("info", "runAsUser: 0", `The restricted level forbids running as user 0.${userns}`)
      const drop = Array.isArray(sc.capabilities?.drop) ? sc.capabilities.drop.map(String) : []
      if (!win && !drop.includes("ALL")) cadd("info", "capabilities not dropped", `The restricted level requires every container to drop ALL capabilities (adding back only NET_BIND_SERVICE)${drop.some((x) => x.toUpperCase() === "ALL") ? ", and it matches only ALL in capitals" : ""}.`)
      if (!win && !["RuntimeDefault", "Localhost"].includes(sc.seccompProfile?.type ?? podSeccomp)) cadd("info", "no seccomp profile", "The restricted level requires a RuntimeDefault or Localhost seccomp profile on the pod or the container.")
      // a limit with no request becomes the request (Kubernetes copies it), and the pod's own resources (spec.resources,
      // on by default from Kubernetes 1.34) cover all its containers
      if (!(init && c.restartPolicy !== "Always") && ![c.resources?.requests, c.resources?.limits, spec.resources?.requests, spec.resources?.limits].some(setsResources)) cadd("warn", "no resource requests", "Without CPU and memory requests the scheduler can't place the pod on a node with room for it, and a HorizontalPodAutoscaler can't compute utilization.")
      else if (c.resources?.limits?.memory === undefined && spec.resources?.limits?.memory === undefined) cadd("info", "no memory limit", "Without a memory limit, one leaking container can use the node's memory until the kubelet starts evicting pods.")
      if (!init && ["Deployment", "StatefulSet", "DaemonSet", "ReplicationController"].includes(d.kind) && Array.isArray(c.ports) && c.ports.length && !podReadiness) cadd("warn", "no readiness probe", "Without a readiness probe a pod gets traffic as soon as its container starts, before the app is ready, which shows as errors during every deploy.")
      for (const e of Array.isArray(c.env) ? c.env : []) if (isObj(e) && typeof e.value === "string" && e.value && !SETTING_VALUE.test(e.value) && !REFERENCE_VALUE.test(e.value) && !(COUNT_NAME.test(String(e.name)) && /^\d+$/.test(e.value)) && SECRETISH.test(String(e.name)) && !SECRET_POINTER.test(String(e.name))) cadd("warn", `${e.name} is set in plain text`, "If this is the secret itself, not the name of one or a setting, anyone who can read the manifest or the object can read it. Put it in a Secret and use valueFrom.secretKeyRef.")
    }
  })

  // across objects: Services that select nothing, Ingress paths without pathType, budgets that block every drain
  // the workloads, and objects of other kinds with a pod template (an Argo Rollout, say), whose pods a Service or a
  // budget can select; another kind's replica count isn't read. An object a controller owns (a ReplicaSet from kubectl
  // get) names its owner, so a budget counts the owner's pods rather than its own.
  const known = (d) => typeof d.kind === "string" && Object.hasOwn(WORKLOADS, d.kind)
  const pods = objects.filter(({ d }) => known(d) || (isObj(d.spec?.template?.metadata?.labels) && Array.isArray(d.spec.template.spec?.containers))).map(({ d }) => ({ ns: nsOf(d), name: d.metadata?.name, labels: (known(d) ? WORKLOADS[d.kind](d) : d.spec.template)?.metadata?.labels || {}, replicas: known(d) ? d.spec?.replicas ?? (["Deployment", "StatefulSet", "ReplicaSet", "ReplicationController"].includes(d.kind) ? 1 : undefined) : undefined, kind: d.kind, owners: (Array.isArray(d.metadata?.ownerReferences) ? d.metadata.ownerReferences : []).filter((o) => o?.controller === true).map((o) => `${o.kind}/${o.name}`) }))
  // a HorizontalPodAutoscaler owns its target's replica count; its minReplicas (1 when unset) is the floor
  const hpaMin = new Map(objects.filter(({ d }) => d.kind === "HorizontalPodAutoscaler" && isObj(d.spec?.scaleTargetRef)).map(({ d }) => [`${ns(d)}/${d.spec.scaleTargetRef.kind}/${d.spec.scaleTargetRef.name}`, typeof d.spec.minReplicas === "number" ? d.spec.minReplicas : 1]))
  // a label map as "key\0type\0value" strings, read once per map (aliases share one), so matching compares strings and
  // never walks the parsed objects again. A value that is itself a map or list never equals another, so it's left out
  // and a selector holding one matches nothing.
  const labelCache = new WeakMap()
  const labelsOf = (o) => {
    if (!isObj(o)) return { keys: [], set: new Set(), whole: false, id: "" }
    let l = labelCache.get(o)
    if (!l) {
      const all = Object.keys(o)
      const keys = all.filter((k) => o[k] === null || typeof o[k] !== "object").map((k) => `${k}\0${typeof o[k]}\0${o[k]}`)
      l = { keys, set: new Set(keys), whole: keys.length === all.length, id: [...keys].sort().join("\u0001") }
      labelCache.set(o, l)
    }
    return l
  }
  // pods by namespace and label, and by label alone ("*") for a selector with no namespace, so a selector is matched only
  // against the pods that carry its least common label
  const byLabel = new Map()
  for (const p of pods) p.set = labelsOf(p.labels).set
  for (const p of pods) for (const k of labelsOf(p.labels).keys) for (const key of [`${p.ns}\0${k}`, `*\0${k}`]) {
    if (!byLabel.has(key)) byLabel.set(key, [])
    byLabel.get(key).push(p)
  }
  // the pods a selector matches: those in its namespace and those with none, or all of them for a selector with none.
  // Each selector is matched once per namespace, and the label lookups in all are capped, so a paste of many selectors
  // whose labels are each common can't stall the page; past the cap a selector reads as unchecked and gets no finding.
  const UNCHECKED = {}
  const matched = new Map()
  let budget = 1000000, unchecked = 0
  const matches = (namespace, sel) => {
    const s = labelsOf(sel)
    if (!s.keys.length || !s.whole) return []
    const key = `${namespace}\0${s.id}`
    if (matched.has(key)) return matched.get(key)
    let found = []
    for (const space of namespace ? [namespace, ""] : ["*"]) {
      let fewest = null
      for (const k of s.keys) {
        const c = byLabel.get(`${space}\0${k}`) || []
        if (!fewest || c.length < fewest.length) fewest = c
        if (!c.length) break
      }
      const cost = fewest.length * s.keys.length
      if (cost > budget) { found = UNCHECKED; unchecked++; break }
      budget -= cost
      for (const p of fewest) if (s.keys.every((k) => p.set.has(k))) found.push(p)
    }
    matched.set(key, found)
    return found
  }
  for (const { d, where } of objects) {
    const add = (level, title, text) => findings.push({ level, title, text, where })
    if (d.kind === "Service" && isObj(d.spec?.selector) && pods.length && !setByControllers(d.spec.selector)) {
      const hits = matches(nsOf(d), d.spec.selector)
      if (Array.isArray(hits) && !hits.length) add("warn", "The selector matches no pods here", "No workload in these manifests has all of this Service's selector labels. Unless pods get them some other way, from an operator or a controller that labels pods as it runs, say, it will have no endpoints.")
    }
    if (d.kind === "Ingress" && d.apiVersion === "networking.k8s.io/v1") for (const rule of Array.isArray(d.spec?.rules) ? d.spec.rules : []) for (const p of Array.isArray(rule?.http?.paths) ? rule.http.paths : []) if (isObj(p) && !p.pathType) add("error", `Path ${p.path || "/"} has no pathType`, "In networking.k8s.io/v1 every path needs pathType: Prefix, Exact or ImplementationSpecific; the API server refuses the Ingress without it.")
    if (d.kind === "PodDisruptionBudget" && isObj(d.spec?.selector?.matchLabels)) {
      const min = d.spec.minAvailable, max = d.spec.maxUnavailable
      if ((max === 0 || max === "0%") || min === "100%") add("warn", "This budget allows no disruptions", "With no pod allowed to go, a node drain waits on it for ever, which blocks node upgrades and scale-down.")
      else if (typeof min === "number" && !setByControllers(d.spec.selector.matchLabels)) {
        // Kubernetes counts every pod the selector matches, so the counts of the workloads it matches are added, each at
        // its autoscaler's minimum where one owns it, and an owned object is counted through its owner. When a match
        // has no count here, or its owner isn't among the matches, the budget isn't read. A workload scaled to 0 has no
        // pods for a drain to wait on.
        const hits = matches(nsOf(d), d.spec.selector.matchLabels)
        const here = new Set(Array.isArray(hits) ? hits.map((p) => `${p.kind}/${p.name}`) : [])
        const counted = Array.isArray(hits) && hits.every((p) => p.owners.every((o) => here.has(o))) ? hits.filter((p) => !p.owners.length) : []
        const floors = counted.map((p) => hpaMin.get(`${p.ns || "default"}/${p.kind}/${p.name}`))
        const counts = counted.map((p, i) => floors[i] ?? p.replicas)
        const total = counts.reduce((a, b) => a + b, 0)
        if (counted.length && counts.every((c) => typeof c === "number") && total > 0 && min >= total) {
          add("warn", "This budget allows no disruptions", !floors.some((f) => f !== undefined) ? "With no pod allowed to go, a node drain waits on it for ever, which blocks node upgrades and scale-down." : counted.length === 1 ? `minAvailable ${min} with the autoscaler's minimum of ${total} ${total === 1 ? "pod" : "pods"}: once it scales down to its minimum no pod may go, and a node drain waits on it for ever, which blocks node upgrades and scale-down.` : `minAvailable ${min} with ${total} ${total === 1 ? "pod" : "pods"} across the workloads it selects, each at its autoscaler's minimum where one has an autoscaler: once they scale down to that no pod may go, and a node drain waits on it for ever, which blocks node upgrades and scale-down.`)
        }
      }
    }
  }
  const notes = unchecked ? [{ level: "info", title: `${unchecked} ${unchecked === 1 ? "selector wasn't" : "selectors weren't"} matched to pods`, text: "There are too many pods with the same labels to compare every Service and budget against them here, so these got no finding either way.", where: "Manifests" }] : []
  return { objects: objects.map(({ where }) => where), findings: shown(findings, notes, "Manifests") }
}

// at most 300 findings, worst first; notes about what wasn't checked or shown go first among the notes, so a cut never
// hides them
// the findings and notes sorted by level, past 300 cut to 299 with a note saying so, which carries in cut how many
// there were in all, for the page to count what it doesn't show
function shown(findings, notes, where) {
  findings.sort((a, b) => rank[a.level] - rank[b.level])
  let out = findings
  if (out.length + notes.length > 300) {
    const keep = 299 - notes.length
    notes = [...notes, { level: "info", title: `Showing ${keep} of ${out.length} findings`, text: "The rest are cut off; check fewer files at a time to see them.", where, cut: out.length + notes.length }]
    out = out.slice(0, keep)
  }
  const i = out.findIndex((f) => f.level === "info")
  return i < 0 ? [...out, ...notes] : [...out.slice(0, i), ...notes, ...out.slice(i)]
}

export const MANIFEST_SAMPLE = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 2
  selector:
    matchLabels:
      app: web
  template:
    metadata:
      labels:
        app: web
    spec:
      containers:
        - name: web
          image: example/web:latest
          ports:
            - containerPort: 8080
          env:
            - name: DB_PASSWORD
              value: hunter2
---
apiVersion: networking.k8s.io/v1beta1
kind: Ingress
metadata:
  name: web
spec:
  rules:
    - http:
        paths:
          - path: /
            backend:
              serviceName: web
              servicePort: 80
`

// ---------------------------------------------------------------------------------------------------------------
// GitHub Actions workflows

// event fields an outside contributor controls (GitHub's security hardening guide, "Understanding the risk of
// script injections", plus the committer and wiki page title fields beside the ones it lists); toJSON of the event, or
// of the part of it holding these fields, carries them too. Expression function and property names ignore case, so the
// match does too. Every pattern here is bounded, so a long or hostile line can't make one slow.
const UNTRUSTED = /github\.event\.(issue\.(title|body)|pull_request\.(title|body|head\.ref|head\.label|head\.repo\.default_branch)|comment\.body|review\.body|review_comment\.body|pages(\[[^\]\s]{0,20}\]|\.\*)?\.(page_name|title)|commits(\[[^\]\s]{0,20}\]|\.\*)?\.(message|(author|committer)\.(email|name))|head_commit\.(message|(author|committer)\.(email|name))|discussion\.(title|body)|workflow_run\.(head_branch|head_commit\.(message|(author|committer)\.(email|name))|display_title))|github\.head_ref|tojson\(\s{0,5}github(\.event(\.(issue|pull_request(\.head(\.repo)?)?|comment|review|review_comment|discussion|head_commit(\.(author|committer))?|commits(\[[^\]\s]{0,20}\]|\.\*)?(\.(author|committer))?|pages(\[[^\]\s]{0,20}\]|\.\*)?|workflow_run(\.head_commit(\.(author|committer))?)?))?)?\s{0,5}\)/i
// github['head_ref'] and github.event['pull_request']['title'] read the same as the dotted form
const dotted = (e) => !e.includes("[") ? e : e.replace(/\[\s{0,5}(['"])([A-Za-z_][\w-]{0,60})\1\s{0,5}\]/g, ".$2")
// an expression that only tests a value returns true or false, which can't carry injected text
const BOOLEAN_ONLY = (e) => /^\s*(!\s*)?(startsWith|endsWith|contains)\s*\([^()]*\)\s*$/i.test(e)
const untrusted = (e) => { const d = dotted(e); return UNTRUSTED.test(d) && !BOOLEAN_ONLY(d) }
// the pull request's or triggering run's own code, named in a checkout's inputs (github.event.after is the head commit
// on synchronize; the head user's login names the fork)
const PR_CODE = /refs\/pull\/|pull_request\.head\.(sha|ref|repo|user)|pull_request\.merge_commit_sha|pull_request\.number|github\.head_ref|github\.event\.after\b|workflow_run\.head_(sha|branch|repository|commit\.id)/i
// a pull request ref written out in a command, pull/<number>, pull/"$PR", pull/{}, pull/%PR% (not "pull/ requests")
const PULL_REF = /\bpull\/\S/
// what checkout, switch and downloads name when they get the pull request's own commits: its head, merge commit or a
// pull ref, not its number alone (a backport branch, a comment)
const PR_HEAD = /refs\/pull\/|pull_request\.head\.(sha|ref|repo)|pull_request\.merge_commit_sha|github\.head_ref|github\.event\.after\b|workflow_run\.head_(sha|branch|repository|commit\.id)/i
// a pull request's head or merge ref written out, pull/<number>/head as in an archive or codeload URL (tested on text
// with its expressions folded, since ${{ }} holds spaces). The number between holds no /, so a long run of pull/ is read
// once rather than up to 200 characters from each.
const PULL_HEAD = /\bpull\/[^\s\/]{1,200}\/(head|merge)\b/
// shell expansions with no space in them straight after pull/, up to eight together, each quoted or not, such as
// ${PR_URL##*/}, "${PR_URL##*/}", ${A}"${B}" or $(<file), read as the number PULL_HEAD looks for, since they can hold a /.
// The text as written is read too, so an expansion that holds /head itself (${REF:-1/head}) still names it, and one
// anywhere else (after /head, or holding the whole URL) doesn't hide it. A third reading takes only the first expansion
// as the number, so the ones after it can still hold /head (pull/"${N##*/}""${S:-/head}").
const PULL_EXPANSION = /\bpull\/(?:(["']?)(?:\$\{[^{}\s]{1,200}\}|\$\([^()\s]{1,200}\))\1?){1,8}/g
const PULL_FIRST_EXPANSION = /\bpull\/(["']?)(?:\$\{[^{}\s]{1,200}\}|\$\([^()\s]{1,200}\))\1?/g
const pullHead = (s) => {
  if (!s.includes("pull/")) return false
  const f = fold(s)
  return PULL_HEAD.test(f) || PULL_HEAD.test(f.replace(PULL_EXPANSION, "pull/N")) || PULL_HEAD.test(f.replace(PULL_FIRST_EXPANSION, "pull/N"))
}
// what a run script's fetch or clone names when it gets the pull request's own commits: its head (by commit, branch,
// repository or the fork owner's login), its merge commit or a pull ref, not its number alone (a backport branch, a
// directory named for it)
const PR_GETS = /refs\/pull\/|pull_request\.head\.(sha|ref|repo|user)|pull_request\.merge_commit_sha|github\.head_ref|github\.event\.after\b|workflow_run\.head_(sha|branch|repository|commit\.id)/i
// a branch, tag or remote-tracking name of the repository fetched from, with any ${{ }} in it: a branch name can't
// make one of these a pull request's ref
const OWN_REFS = /refs\/(heads|tags|remotes)\/(?:\$\{\{[^}]{0,300}\}\}|[^\s:'"])*/g
// each ${{ ... }} replaced by E, in one pass (an unclosed one, and what follows it, stay)
function fold(s) {
  if (!s.includes("${{")) return s
  let out = "", at = 0
  for (;;) {
    const i = s.indexOf("${{", at)
    if (i < 0) break
    const j = s.indexOf("}}", i + 3)
    if (j < 0) break
    out += s.slice(at, i) + "E"
    at = j + 2
  }
  return out + s.slice(at)
}
// a step's or job's output, other than one named as a token, secret or password (a credential, not a ref)
const RUNTIME_REF = /\b(steps|needs)\.[\w-]+\.outputs\.(?![\w-]*(token|secret|password)\b)/i
// the triggering run's id, which a workflow_run job passes to download that run's artifacts
const RUN_ID = /workflow_run\.id\b/i
// an if: that stops a fork's code reaching the job or step: the head repository is this one, or the triggering run came
// from a push. Under any other event these compare a missing value and are false, so the job doesn't run there either.
const FORK_GUARD = /(github\.event\.pull_request\.head\.repo\.full_name|github\.event\.workflow_run\.head_repository\.full_name)\s{0,5}==\s{0,5}github\.repository\b|\bgithub\.repository\s{0,5}==\s{0,5}github\.event\.(pull_request\.head\.repo|workflow_run\.head_repository)\.full_name\b|github\.event\.workflow_run\.event\s{0,5}==\s{0,5}'push'/i
const FORK_GUARD_ALONE = new RegExp(`^(?:${FORK_GUARD.source})$`, "i")
// parentheses outside quoted strings close in order, so "(a) == (b)" isn't read as one group
function balanced(s) {
  let depth = 0, quoted = false
  for (const ch of s) {
    if (quoted) { if (ch === "'") quoted = false; continue }
    if (ch === "'") quoted = true
    else if (ch === "(") depth++
    else if (ch === ")" && --depth < 0) return false
  }
  return depth === 0 && !quoted
}
// the parts of an expression joined by && outside parentheses and quoted strings
function conjuncts(c) {
  const parts = []
  let depth = 0, quoted = false, start = 0
  for (let i = 0; i < c.length; i++) {
    const ch = c[i]
    if (quoted) { if (ch === "'") quoted = false; continue }
    if (ch === "'") quoted = true
    else if (ch === "(") depth++
    else if (ch === ")") depth--
    else if (depth === 0 && ch === "&" && c[i + 1] === "&") { parts.push(c.slice(start, i)); start = i + 2; i++ }
  }
  return [...parts, c.slice(start)]
}
// whether an expression has || outside parentheses and quoted strings
function orAtTop(c) {
  let depth = 0, quoted = false
  for (let i = 0; i < c.length; i++) {
    const ch = c[i]
    if (quoted) { if (ch === "'") quoted = false; continue }
    if (ch === "'") quoted = true
    else if (ch === "(") depth++
    else if (ch === ")") depth--
    else if (depth === 0 && ch === "|" && c[i + 1] === "|") return true
  }
  return false
}
// where the ${{ expression starting at i ends, just past the first }} outside a quoted string in it, or -1
function exprEnd(s, i) {
  let quoted = false
  for (let j = i + 3; j < s.length - 1; j++) {
    if (s[j] === "'") quoted = !quoted
    else if (!quoted && s[j] === "}" && s[j + 1] === "}") return j + 2
  }
  return -1
}
// it counts only when the guard is a whole part of the expression joined to the rest by && (in parentheses or not),
// with no || beside it at its own level or any level around it: then nothing can turn it off, while a guard compared
// again, negated or inside an || can be ((x == github.repository) == false runs only for forks). Other parts, such as
// draft == false or (a || b), don't matter. An if:
// with ${{ }} in it is an expression only when one ${{ }} is the whole of it; any text around one, even a space or the
// newline a | block ends with, makes it a string, which is always true.
function guarded(cond) {
  if (typeof cond !== "string" || cond.length > 2000) return false
  let c = dotted(cond)
  if (c.includes("${{")) {
    if (!c.startsWith("${{") || exprEnd(c, 0) !== c.length) return false
    c = c.slice(3, -2)
  }
  const holds = (expr, depth) => !orAtTop(expr) && conjuncts(expr).some((p) => {
    const t = p.trim()
    if (FORK_GUARD_ALONE.test(t)) return true
    return depth < 20 && t.startsWith("(") && t.endsWith(")") && balanced(t.slice(1, -1)) && holds(t.slice(1, -1), depth + 1)
  })
  return holds(c, 0)
}
// git with any options before the command (git -C dir fetch, git -c k=v fetch, git -c http.extraheader="..." fetch):
// fetch, pull, clone and remote add get commits from elsewhere; checkout and switch move to one, or make a branch. -c
// and -C always take the next word, which doesn't start with -, so each option is read one way only.
const GIT_OPTS = String.raw`\bgit(\s+-[cC]\s+([^\s"'-]|"[^"\n]{0,200}"|'[^'\n]{0,200}')([^\s"']|"[^"\n]{0,200}"|'[^'\n]{0,200}')*|\s+--?(?![cC](?:\s|$))[A-Za-z][\w-]*(=\S*)?){0,8}\s+`
const GIT_GET = new RegExp(GIT_OPTS + String.raw`(fetch|pull|clone|remote\s+(add|update))\b`)
const GIT_MOVE = new RegExp(GIT_OPTS + String.raw`(checkout|switch)\b`)
const REMOTE_ADD = new RegExp(GIT_OPTS + String.raw`remote\s+add\b`)
// a command that applies a patch: git apply or git am (not git apply that only checks or reports, with --check, --stat,
// --numstat or --summary and no --apply)
const GIT_APPLY = new RegExp(GIT_OPTS + String.raw`(apply|am)\b`)
const applies = (c) => GIT_APPLY.test(c) && (!/\s--(check|stat|numstat|summary)\b/.test(c) || /\s--apply\b/.test(c))
// patch as the program of a part of a pipe
const PATCH_PROGRAM = /^\s*(?:sudo\s+)?(?:[\w.\/-]*\/)?patch(?![\w.-])/
// patch as a word in a command, read on the blanked command so not inside quotes (not pr.patch, --patch,
// format-patch, patch-package, a variable such as $patch or patch=, or a case pattern patch))
const PATCH_WORD = /(?<![\w.${}-])patch(?![\w.=})-])/
// a command that gets the pull request's diff: gh pr diff (not its list of file names), or a download of its .diff or
// .patch, its diff_url or patch_url, or a .diff or .patch up to its head commit (c is the command as the shell runs it,
// for the program words, raw as written, for the URL)
const getsDiff = (c, raw) => (raw.includes("diff") || raw.includes("patch")) && ((/\bgh\s+pr\s+diff\b/.test(c) && !/--name-(only|status)\b|--web\b/.test(c)) || (/\b(curl|wget)\b/.test(c) && (/\bpull\/\S{1,200}?\.(diff|patch)\b/.test(fold(raw)) || /pull_request\.(diff|patch)_url/i.test(raw) || (PR_HEAD.test(raw) && /\.(diff|patch)\b/.test(raw)))))
// the URL of a commit's archive or files, for curl and wget, and gh api's tarball, zipball and contents paths (read with
// expressions folded, since ${{ github.repository }} holds spaces)
const ARCHIVE_URL = /\/archive\/|\/tarball\/|\/zipball\/|raw\.githubusercontent\.com|codeload\.github\.com|\/contents\//
const API_DOWNLOAD = /\brepos\/\S{1,200}\/(tarball|zipball|contents)\//
// where a $( ) or `...` starting at i ends, just past it (the end of the line if it doesn't close)
function substEnd(s, i) {
  if (s[i] === "`") { const e = s.indexOf("`", i + 1); return e < 0 ? s.length : e + 1 }
  let depth = 0, quote = null
  for (let j = i + 1; j < s.length; j++) {
    const ch = s[j]
    if (ch === "$" && s.startsWith("${{", j)) { const e = exprEnd(s, j); if (e < 0) return s.length; j = e - 1; continue }
    if (quote) { if (ch === quote) quote = null; else if (ch === "\\" && quote === '"') j++; continue }
    if (ch === "\\") j++
    else if (ch === "'" || ch === '"') quote = ch
    else if (ch === "(") depth++
    else if (ch === ")" && --depth === 0) return j + 1
  }
  return s.length
}
// a line's separate commands: split at &&, || and ; outside quotes (a single | stays, so a pipe's input reaches the
// command it feeds), with a shell comment (# at the start or after a space, outside quotes) left out. A ${{ }}
// expression is replaced before the shell runs, so && and || inside one are the expression's; a $( ) or `...` belongs
// to the command it's in.
function commands(line) {
  const out = []
  let quote = null, start = 0, i = 0
  for (; i < line.length; i++) {
    const ch = line[i]
    if (ch === "$" && line.startsWith("${{", i)) { const e = exprEnd(line, i); if (e < 0) { i = line.length; break } i = e - 1; continue }
    if (quote === "'") { if (ch === "'") quote = null; continue }
    if (ch === "\\") { i++; continue }
    if (ch === "`" || (ch === "$" && line[i + 1] === "(")) { i = substEnd(line, i) - 1; continue }
    if (quote) { if (ch === quote) quote = null; continue }
    if (ch === "'" || ch === '"') quote = ch
    else if (ch === "#" && (i === 0 || /\s/.test(line[i - 1]))) break
    else if (ch === ";" || ((ch === "&" || ch === "|") && line[i + 1] === ch)) { out.push(line.slice(start, i)); if (ch !== ";") i++; start = i + 1 }
  }
  out.push(line.slice(start, Math.min(i, line.length)))
  return out.filter((c) => c.trim())
}
// where the shell word starting at i ends: at whitespace outside quotes, with ${{ }}, $( ) and backticks kept whole
function wordEnd(s, i) {
  let quote = null
  for (; i < s.length; i++) {
    const ch = s[i]
    if (ch === "$" && s.startsWith("${{", i)) { const e = exprEnd(s, i); if (e < 0) return s.length; i = e - 1; continue }
    if (quote === "'") { if (ch === "'") quote = null; continue }
    if (ch === "\\") { i++; continue }
    if (ch === "`" || (ch === "$" && s[i + 1] === "(")) { i = substEnd(s, i) - 1; continue }
    if (quote) { if (ch === quote) quote = null; continue }
    if (ch === "'" || ch === '"') quote = ch
    else if (ch === " " || ch === "\t") return i
  }
  return s.length
}
// the command with quoted text, ${{ }} expressions, $( ) substitutions and backticks blanked to _ (same length), so
// what is left is the shell's own syntax: words, pipes and redirections, at the same positions as in the command
function blank(cmd) {
  let out = "", quote = null, i = 0
  while (i < cmd.length) {
    const ch = cmd[i]
    let to = i + 1
    if (ch === "$" && cmd.startsWith("${{", i)) { const e = exprEnd(cmd, i); to = e < 0 ? cmd.length : e }
    else if (quote === "'") { if (ch === "'") quote = null }
    else if (ch === "\\") to = Math.min(i + 2, cmd.length)
    else if (ch === "`" || (ch === "$" && cmd[i + 1] === "(")) to = substEnd(cmd, i)
    else if (quote) { if (ch === quote) quote = null }
    else if (ch === "'" || ch === '"') quote = ch
    else { out += ch; i++; continue }
    out += "_".repeat(to - i)
    i = to
  }
  return out
}
// the command as the shell runs it: blanked like blank(), except that what a $( ) or `...` runs is kept and read the
// same way (eight deep), so a program word left in it is one the shell runs, not text in quotes. $(( )) is arithmetic,
// which runs nothing, and is blanked.
function codeOf(cmd, depth = 0) {
  let out = "", quote = null, i = 0
  while (i < cmd.length) {
    const ch = cmd[i]
    let to = i + 1
    if (ch === "$" && cmd.startsWith("${{", i)) { const e = exprEnd(cmd, i); to = e < 0 ? cmd.length : e }
    else if (quote === "'") { if (ch === "'") quote = null }
    else if (ch === "\\") to = Math.min(i + 2, cmd.length)
    else if (ch === "$" && cmd.startsWith("$((", i)) to = substEnd(cmd, i)
    else if (ch === "`" || (ch === "$" && cmd[i + 1] === "(")) {
      const e = substEnd(cmd, i), open = ch === "`" ? 1 : 2
      const close = e > i + open && cmd[e - 1] === (ch === "`" ? "`" : ")") ? 1 : 0
      if (depth < 8) { out += " ".repeat(open) + codeOf(cmd.slice(i + open, e - close), depth + 1) + " ".repeat(close); i = e; continue }
      to = e
    }
    else if (quote) { if (ch === quote) quote = null }
    else if (ch === "'" || ch === '"') quote = ch
    else { out += ch; i++; continue }
    out += "_".repeat(to - i)
    i = to
  }
  return out
}
// the parts of a pipe, as [start, end] in the command, read on its blanked form so a | in quotes or a substitution
// doesn't split it
function stages(b) {
  const out = []
  let s = 0
  for (let i = b.indexOf("|"); i >= 0; i = b.indexOf("|", i + 1)) { out.push([s, i]); s = b[i + 1] === "&" ? i + 2 : i + 1 }
  out.push([s, b.length])
  return out
}
const NAME_EQ = /([A-Za-z_]\w*)=/y
const STARTER = /^(?:if|then|else|elif|do|while|until|!|time)$/
// the variables a command sets with NAME=value, each with its value's text. In each part of a pipe, past the words
// that start a command (if, then, else, elif, do, while, until, !, time, a ( or {, a case pattern such as push), the
// NAME=value words (several, and after export, declare, local, readonly or typeset and their options). NAME= inside a
// quoted string sets nothing. Words are read on the blanked command, so quotes and substitutions stay whole and the
// work stays linear.
const wordEndAt = (b, i, e) => { while (i < e && b[i] !== " " && b[i] !== "\t") i++; return i }
const skipSpaceAt = (b, i, e) => { while (i < e && (b[i] === " " || b[i] === "\t")) i++; return i }
function assigns(cmd) {
  // a command of one word: NAME=value (after a subshell's ( ), or nothing
  const t = cmd.trim()
  if (!/\s/.test(t)) { const m = /^\(*([A-Za-z_]\w*)=/.exec(t); return m ? [[m[1], t.slice(m[0].length)]] : [] }
  const out = []
  // a command with no quote, escape, substitution or expression in it is its own blanked form
  const b = /["'`\\]|\$\(|\$\{\{/.test(cmd) ? blank(cmd) : cmd
  const wordEnd = (i, e) => wordEndAt(b, i, e), skipSpace = (i, e) => skipSpaceAt(b, i, e)
  for (let s = 0; s <= b.length; ) {
    let e = b.indexOf("|", s)
    if (e < 0) e = b.length
    let i = s
    for (let n = 0; n < 20; n++) {
      while (i < e && /[\s({]/.test(b[i])) i++
      const j = wordEnd(i, e), w = b.slice(i, j)
      if (STARTER.test(w) || /^[^=\s]+\)$/.test(w)) { i = j; continue }
      if (/^(?:export|declare|local|readonly|typeset)$/.test(w)) { i = skipSpace(j, e); while (b[i] === "-") i = skipSpace(wordEnd(i, e), e); }
      break
    }
    for (;;) {
      i = skipSpace(i, e)
      NAME_EQ.lastIndex = i
      const m = NAME_EQ.exec(b)
      if (!m || i + m[0].length > e) break
      const end = wordEnd(i + m[0].length, e)
      out.push([m[1], cmd.slice(i + m[0].length, end)])
      i = end
    }
    s = e + 1
  }
  return out
}
// a git checkout or switch with the name a new branch gets (-b, -B, -c, -C, --orphan, --create or --force-create
// NAME) blanked out, since that name isn't code it moves to. Words are read on the blanked command, so a quoted name
// or one with ${{ }} in it is one word.
function newBranchOut(cmd) {
  if (!/\s-[bBcC]|\s--(orphan|create|force-create)/.test(cmd)) return cmd
  const b = blank(cmd)
  let out = "", at = 0
  for (const m of b.matchAll(/\s(?:-[bBcC]|--orphan|--create|--force-create)(?:[ \t]+|=)/g)) {
    const s = m.index + m[0].length
    if (s < at) continue
    const e = wordEndAt(b, s, b.length)
    out += cmd.slice(at, s) + " ".repeat(e - s)
    at = e
  }
  return out + cmd.slice(at)
}
// a variable a script uses: $NAME or ${NAME}, PowerShell's $env:NAME (the default shell on Windows runners), cmd's
// %NAME%, or env.NAME in an expression
const VAR_REF = /\$\{?env:[A-Za-z_]\w*|\$\{?[A-Za-z_]\w*|%[A-Za-z_]\w*%|\benv\.[A-Za-z_][\w-]*/g
// a reference's name: past $, ${, $env:, ${env:, % or env., and before a closing %
const varName = (r) => r.startsWith("%") ? r.slice(1, -1) : r.startsWith("env.") ? r.slice(4) : r.replace(/^\$\{?(?:env:)?/, "")
// events whose workflows run with the base repository's secrets and a token that can write
const PRIVILEGED = ["pull_request_target", "workflow_run", "issue_comment"]
const RUNTIME_NOTE = "This uses a ref or repository that an earlier step or job worked out. If it's the pull request's head, the contributor's code can run with the base repository's secrets and a token that can write unless permissions: limits it. If that's intended, after a maintainer's go-ahead, use the commit SHA that was reviewed rather than the branch, so nothing pushed later runs."
const ARTIFACT_NOTE = "Under workflow_run this downloads what the triggering run uploaded, and that run can be a fork's pull request, so the files are the contributor's. Treat them as data: don't run them, and check any value read from them before it reaches a command, $GITHUB_ENV or $GITHUB_OUTPUT."
// GitHub-hosted runner images that GitHub has retired (each from its changelog)
const RETIRED_RUNNERS = { "ubuntu-16.04": "September 2021", "ubuntu-18.04": "April 2023", "ubuntu-20.04": "April 15, 2025", "macos-10.15": "December 2022", "macos-11": "June 2024", "macos-12": "December 2024", "macos-13": "December 2025", "macos-13-large": "December 2025", "macos-13-xlarge": "December 2025", "macos-14": "November 2, 2026", "macos-14-large": "November 2, 2026", "macos-14-xlarge": "November 2, 2026", "windows-2016": "March 2022", "windows-2019": "June 30, 2025" }
// action versions GitHub has switched off
// version tags of the cache and artifact actions that GitHub has switched off; a bare major tag follows its latest
// release, so v3 and v4 of actions/cache are fine while a pin below 3.4.0 or 4.2.0 isn't
const semver = (ref) => { const m = String(ref).match(/^v(\d+)(?:\.(\d+))?(?:\.(\d+))?/); return m ? [Number(m[1]), m[2] === undefined ? null : Number(m[2]), m[3] === undefined ? null : Number(m[3])] : null }
const below = ([a, b, c], [x, y, z]) => a < x || (a === x && ((b ?? 0) < y || ((b ?? 0) === y && (c ?? 0) < z)))
function retiredAction(u) {
  // owner and repository names ignore case on GitHub
  const [name, ref] = [u.slice(0, u.lastIndexOf("@")).toLowerCase(), u.slice(u.lastIndexOf("@") + 1)]
  const v = semver(ref)
  if (!v) return null
  if (/^actions\/(upload|download)-artifact$/.test(name)) {
    if (v[0] <= 2) return "v1 and v2 of the artifact actions stopped working on June 30, 2024. Use v4."
    if (v[0] === 3) return "The v3 line of the artifact actions stopped working on January 30, 2025. Use v4."
  }
  if (name === "actions/cache") {
    if (v[0] <= 2) return "actions/cache v1 and v2 stopped working in early 2025, when GitHub retired its old cache service. Use v4."
    if ((v[0] === 3 && v[1] !== null && below(v, [3, 4, 0])) || (v[0] === 4 && v[1] !== null && below(v, [4, 2, 0]))) return `${ref} is older than 3.4.0 or 4.2.0, which actions/cache says workflows need since GitHub retired its old cache service in early 2025. Use v4.`
  }
  return null
}
const DEPRECATED_COMMANDS = [[/::set-output\s/, "::set-output", "warn", "Write to the GITHUB_OUTPUT file instead: echo \"name=value\" >> \"$GITHUB_OUTPUT\"."], [/::save-state\s/, "::save-state", "warn", "Write to the GITHUB_STATE file instead."], [/::set-env\s/, "::set-env", "error", "GitHub disabled it in 2020. Write to the GITHUB_ENV file instead."], [/::add-path::/, "::add-path", "error", "GitHub disabled it in 2020. Write to the GITHUB_PATH file instead."]]
const SHA = /^[0-9a-f]{40}$/
// actions/checkout releases that refuse a fork's pull request code under pull_request_target and pull-request-triggered
// workflow_run unless allow-unsafe-pr-checkout is true: v7.0.0 on, and the backports of July 20, 2026 (v2.8.0, v3.7.0,
// v4.4.0, v5.1.0, v6.1.0), which the major tags v2 to v7 point at. The same backports and v7.0.1 also stopped trimming
// a leading BOM off the ref (#2521); v7.0.0 didn't. A bare major tag follows its latest release.
const CHECKOUT_GUARD = { 2: [2, 8, 0], 3: [3, 7, 0], 4: [4, 4, 0], 5: [5, 1, 0], 6: [6, 1, 0], 7: [7, 0, 0] }
const CHECKOUT_BOM_FIX = { ...CHECKOUT_GUARD, 7: [7, 0, 1] }
const hasRelease = (v, table) => !!v && (v[0] > 7 || (Object.hasOwn(table, v[0]) && (v[1] === null || !below(v, table[v[0]]))))
const CHECKOUT_GUARDED = "actions/checkout from v7.0.0, and its July 2026 releases v2.8.0, v3.7.0, v4.4.0, v5.1.0 and v6.1.0 (which the major tags v2 to v7 point at),"
const CHECKOUT_FIXED = "v7.0.1 and later, the July 2026 releases v2.8.0, v3.7.0, v4.4.0, v5.1.0 and v6.1.0, and the major tags v2 to v7"
// the ${{ }} expressions in a string, found by scanning once (an unclosed one ends the scan)
function exprs(s) {
  const out = []
  if (typeof s !== "string") return out
  for (let at = s.indexOf("${{"); at >= 0; at = s.indexOf("${{", at)) {
    const end = s.indexOf("}}", at + 3)
    if (end < 0) break
    out.push(s.slice(at + 3, end))
    at = end + 2
  }
  return out
}
// names the text (already dotted) uses as $NAME, ${NAME} or env.NAME, for which has() holds
const usesVar = (text, has) => (text.match(VAR_REF) || []).some((r) => has(varName(r)))
// what a value holds: a reference to the pull request's code for fetch, pull and clone (pr), its head or merge commit
// for checkouts and downloads (head), or a ref an earlier step or job worked out (runtime)
const refInfo = (s) => ({ pr: PR_GETS.test(s) || PULL_REF.test(s), head: PR_HEAD.test(s) || pullHead(s), runtime: RUNTIME_REF.test(s) })
const NOTHING = { pr: false, head: false, runtime: false }
// what names the pull request in a step besides a reference to its code: the event's number, the issue's number or
// pull request under issue_comment, its URLs (the API's, the page's, its diff, patch and commits), or gh pr checkout
// or gh pr diff, which find it themselves
const NAMES_PR = /github\.event\.number\b|issue\.(number|pull_request)\b|pull_request\.(url|html_url|diff_url|patch_url|commits_url)\b|\bgh\s+pr\s+(checkout|diff)\b/i
const namesPr = (s) => PR_CODE.test(s) || PULL_REF.test(s) || NAMES_PR.test(s)
// curl, wget or gh api sending data, as an API call such as posting a comment does: a POST, PUT, PATCH or DELETE
// method; for curl an upload, or data it doesn't turn into a query string with -G; for wget --post-data, --post-file,
// --body-data or --body-file (its -d is debug output and -T a timeout); for gh api fields or input, which make it a
// POST unless --method GET is given. Read on the program's own part of a pipe, the flags outside quotes and
// substitutions (b is that part blanked), so a -d of date or cut, or a -X POST of another curl, in a $( ) isn't this
// program's; a method's value is read as written (raw), quoted or not. Short flags can be combined, as in -sd or -sXPOST.
const METHOD_FLAG = /\s(?:-[A-Za-z]*X\s*|--request[ \t=]+|--method[ \t=]+)/g
const SENDING = /^["']?(?:P(?:OST|UT|ATCH)|DELETE|p(?:ost|ut|atch)|delete)\b/
const methodIs = (raw, b, re) => { for (const m of b.matchAll(METHOD_FLAG)) if (re.test(raw.slice(m.index + m[0].length, m.index + m[0].length + 12))) return true; return false }
function sends(prog, raw, b) {
  if (methodIs(raw, b, SENDING)) return true
  if (prog === "wget") return /\s--(?:post|body)-(?:data|file)(?=[\s=_]|$)/.test(b)
  if (prog === "gh") return /\s(?:-[fF]|--field|--raw-field|--input)(?=[\s=_]|$)/.test(b) && !methodIs(raw, b, /^["']?GET\b/i)
  // -G turns -d into a query string; written so the run of letters before G can't hold a G, which keeps it linear
  return /\s(?:-[A-Za-z]*T|--upload-file)(?=[\s=_]|$)/.test(b) || (/\s(?:-[A-Za-z]*[dF]|--data[\w-]*|--form[\w-]*|--json)(?=[\s=@_]|$)/.test(b) && !/\s(?:--get|-[A-FH-Za-z]*G[A-Za-z]*)(?=\s|$)/.test(b))
}
// the program a part of a pipe gets or applies code with: git (fetch, pull, clone, remote add or update, checkout,
// switch, apply, am), gh (pr checkout, pr diff, repo clone, an api download), curl or wget unless it sends data, or
// patch; else null. c is the text its program words are read in, raw the part as written, b its blanked form.
function getter(c, raw, b, patch) {
  if (c.includes("git") && (GIT_GET.test(c) || GIT_MOVE.test(c) || GIT_APPLY.test(c) || GIT_GET.test(b) || GIT_MOVE.test(b) || GIT_APPLY.test(b) || gitLoose(c))) return "git"
  if (/\bgh\s+(pr\s+(checkout|diff)|repo\s+clone)\b/.test(c) || (/\bgh\s+api\b/.test(c) && API_DOWNLOAD.test(fold(raw)) && !sends("gh", raw, b))) return "gh"
  const m = c.match(/\b(curl|wget)\b/)
  if (m && !sends(m[1], raw, b)) return m[1]
  return patch && c.includes("patch") && PATCH_WORD.test(b) ? "patch" : null
}
// git whose command, the first word after it that isn't an option, an option's value (-c, -C, --git-dir, --work-tree,
// --namespace and the like), a variable or a blanked quote, gets, moves to or applies code: what GIT_OPTS can't read,
// such as $GIT_FLAGS, "${opts[@]}", --work-tree DIR or more than eight options. Only the first git and its first 40
// words are read, so the work stays linear.
const GIT_VALUE = /^(?:-[cC]|--(?:git-dir|work-tree|namespace|exec-path|config-env|super-prefix))$/
function gitLoose(c) {
  const i = c.search(/(?:^|[\s(])git\s/)
  if (i < 0) return false
  const ws = c.slice(i + 4, i + 2004).split(/\s+/).filter(Boolean)
  for (let k = 0; k < ws.length && k < 40; k++) {
    const w = ws[k]
    if (w.startsWith("-")) { if (GIT_VALUE.test(w)) k++; continue }
    if (w.startsWith("$") || /^_+$/.test(w)) continue
    return /^(?:fetch|pull|clone|checkout|switch|apply|am)$/.test(w)
  }
  return false
}
// git written as "git", 'git', \git or git.exe where a command starts (at the start, or after a pipe, a ( or a
// backtick), rewritten to git at the same length so it is read as git. The spaces before it are matched forward from
// the start or the mark, never looked back over, so a long run of spaces stays linear.
const asGit = (cmd) => cmd.includes("git") ? cmd.replace(/(^|[|(`])(\s*)(\\git|(["'])git\4|git\.exe)(?=[\s;|&)]|$)/g, (m, mark, sp, word) => mark + sp + (word.length === 4 ? " git" : word.length === 5 ? " git " : "git    ")) : cmd
// standard output named as a file
const STDOUT = String.raw`(?:-|\/dev\/stdout|\/dev\/fd\/1)(?=\s|$)`
// whether a part of a pipe writes what it gets into the pipe: its standard output isn't redirected with > (2> is its
// errors), curl isn't given -o FILE or -O, and wget is given -O - or -O /dev/stdout (it writes to a file by default)
function toPipe(prog, b) {
  if (/(?<![2>])>(?!&1)/.test(b)) return false
  if (prog === "wget") return new RegExp(String.raw`\s(?:-[A-Za-z]*O\s*|--output-document[ \t=]+)` + STDOUT).test(b)
  if (prog === "curl") return !/\s(?:-[A-Za-z]*O|--remote-name[\w-]*)(?=[\s=]|$)/.test(b) && !new RegExp(String.raw`\s(?:-[A-Za-z]*o|--output)(?:[ \t]+|=)(?!` + STDOUT + ")").test(b)
  return true
}
// whether a part of a pipe applies a patch it reads from the pipe: git apply or git am, or patch without --dry-run or
// -i FILE, with no < FILE in place of the pipe (< /dev/stdin is the pipe)
const FROM_FILE = /(?:^|\s)\d*<(?![(<])(?!\s*\/dev\/(?:stdin|fd\/0)(?:\s|$))/
function appliesPiped(c, b) {
  if (FROM_FILE.test(b)) return false
  return applies(c) || applies(b) || (PATCH_PROGRAM.test(c) && !/\s(?:--dry-run|-[A-Za-z]*i|--input)(?=[\s=]|$)/.test(b))
}
// whether a part of a pipe applies a diff it gets in the same part, through <( ) or <<<: git apply or git am (they read
// a <( ) as the patch file), or patch given it as its input (< <( ), <<< or -i <( ), with -i - or -i /dev/stdin read as
// its input too), not --dry-run, and not -i FILE. patch's first file argument is the file to change, so patch <( )
// doesn't apply the diff.
const INPUT_FILE = new RegExp(String.raw`\s(?:-[A-Za-z]*i|--input)(?:[ \t]+|=|(?![ \t=]))(?!<\(|(?:-|\/dev\/stdin|\/dev\/fd\/0)(?:\s|$))\S`)
function appliesInPlace(c) {
  if (applies(c)) return true
  if (!PATCH_PROGRAM.test(c) || /\s--dry-run(?=[\s=]|$)/.test(c)) return false
  if (INPUT_FILE.test(c)) return false
  return /<\s*<\(|<<<|\s(?:-[A-Za-z]*i|--input)(?:[ \t]+|=)?<\(/.test(c)
}
// a line can only matter here if it sets a variable or runs one of these
const WORTH = /=|\b(git|gh|curl|wget|patch)\b/
// a command that runs text it's given: a shell with -c, eval, ssh, GNU parallel, or an exec into a container
const RUNS_TEXT = /(?:^|[\s(|])(?:[\w.-]*\/)*(?:ba|z|da|k)?sh\s+(?:-\w+\s+)*-\w*c(?=\s|$)|(?:^|[\s(|])(?:eval|ssh|parallel)(?=\s|$)|\bexec\b/
// a shell reading its input, so a heredoc fed to it runs: bash, sh, zsh, dash or ksh, by path too, or ssh
const SHELL = /(?:^|[\s(|])(?:[\w.-]*\/)*(?:(?:ba|z|da|k)?sh|ssh)(?=[\s)]|$)/g
// whether a command (as the shell runs it) has a shell that reads its input as commands: bash, sh, zsh, dash or ksh
// given no script (only options and their values, -s, or /dev/stdin as the script; a lone - ends the options, as --
// does), or ssh given a host and no command, or a command that is itself such a shell (ssh host 'bash -s'). A script,
// or -c and its text, makes the input that program's data. b is the command as the shell runs it and raw as written, at
// the same positions. The words read are those up to a |, ;, &, <, > or ) and within 300 characters, for the first
// eight shell words only, and only the first ssh given a command has it read, for its first shell word, so the work
// stays linear.
const SHELL_VALUE = /^(?:[-+][A-Za-z]*[oO]|--(?:rcfile|init-file))$/
const STDIN_SCRIPT = /^(?:\/dev\/stdin|\/dev\/fd\/0)$/
function readsCommands(b, raw, depth = 0) {
  let seen = 0, nested = false, resume = 0
  for (const m of b.matchAll(SHELL)) {
    // a shell word among the words a shell before it read (its options and their values, its host or its script) is
    // one of those, not a shell of its own, so each word is read once
    if (m.index < resume) continue
    if (++seen > (depth ? 1 : 8)) break
    const ssh = m[0].endsWith("ssh"), at = m.index + m[0].length
    const part = b.slice(at, at + 300).match(/^[^|;&<>)]*/)[0]
    let args = 0, stdin = false, command = -1, skip = false, end = at
    for (const x of part.matchAll(/\S+/g)) {
      const w = x[0]
      end = at + x.index + w.length
      if (skip) { skip = false; continue }
      if (!/^[-+]/.test(w) || (!ssh && STDIN_SCRIPT.test(w))) {
        if (!ssh && STDIN_SCRIPT.test(w)) { stdin = true; break }
        if (!ssh) { args = 1; break }
        if (++args === 2) { command = x.index; break }
      }
      else if (ssh) skip = /^-[BbcDEeFIiJLlmOoPpQRSWw]$/.test(w)
      else if (/^-[A-Za-z]*c/.test(w)) { args = 2; break }
      else if (/^-[A-Za-z]*s/.test(w)) stdin = true
      else skip = SHELL_VALUE.test(w)
    }
    if (stdin || args <= (ssh ? 1 : 0)) return true
    // the words up to ssh's command, whose first word can be a shell the next turn reads
    resume = command >= 0 ? at + command - 1 : end
    if (command >= 0 && !depth && !nested) {
      nested = true
      const from = at + command
      const text = " " + [...part.slice(command).matchAll(/\S+/g)].map((x) => raw.slice(from + x.index, from + x.index + x[0].length).replace(/^(["'])(.*)\1$/, "$2")).join(" ")
      if (readsCommands(codeOf(text), text, 1)) return true
    }
  }
  return false
}
// a heredoc's delimiter after << or <<-, quoted or not, read at the start of the text
const HEREDOC = /^<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|\\?([^\s;&|<>()'"`]+))/
// a line that goes on with the next: it ends in an odd run of backslashes that isn't in a comment
// (the backslashes are counted back from the end, since a regex anchored only at the end retries every start in a long
// run of them)
const continues = (l) => { let k = l.length; while (k > 0 && l[k - 1] === "\\") k--; if ((l.length - k) % 2 === 0) return false; const cs = commands(l); return cs.length > 0 && l.endsWith(cs.at(-1)) }
// the commands in each $( ) and `...` of text the shell expands but doesn't otherwise run, such as a heredoc's body
// (not $(( )), which is arithmetic)
function substitutions(s) {
  const out = []
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (ch === "\\") { i++; continue }
    if (ch === "$" && s.startsWith("${{", i)) { const e = exprEnd(s, i); if (e < 0) break; i = e - 1; continue }
    if (ch !== "`" && !(ch === "$" && s[i + 1] === "(")) continue
    const e = substEnd(s, i), open = ch === "`" ? 1 : 2
    if (!s.startsWith("$((", i)) out.push(s.slice(i + open, e > i + open && s[e - 1] === (ch === "`" ? "`" : ")") ? e - 1 : e))
    i = e - 1
  }
  return out
}
// the name and URL git remote add is given, from the words after it (past -f, --tags, -t BRANCH, -m HEAD and the like)
function remoteAdded(raw, b, from) {
  const ws = [...b.slice(from).matchAll(/\S+/g)].map((m) => raw.slice(from + m.index, from + m.index + m[0].length))
  let i = 0
  while (i < ws.length && ws[i].startsWith("-")) i += /^-[tm]$/.test(ws[i]) ? 2 : 1
  return [ws[i]?.replace(/["']/g, ""), ws.slice(i + 1).join(" ")]
}
// the remotes a git fetch or pull names: the first word after the command that isn't an option or an option's value,
// or every such word with --multiple; for git remote update, every remote or group it names, or * (all of them) when
// it names none. A redirection and its file (> /dev/null, 2>&1) aren't names, and a & ends them. Only the words
// within 2000 characters of the command are read, as in gitLoose, so a long line of names stays fast.
const REDIRECT = /^(?:\d*(?:[<>]|>>|>\||<>|[<>]&)|&>>?)$/
const FETCH_VALUE = /^(?:--(?:depth|deepen|shallow-since|shallow-exclude|jobs|upload-pack|server-option|negotiation-tip|refmap|filter|recurse-submodules-default|strategy|strategy-option)|-[josX])$/
function remotesNamed(raw, b) {
  const m = b.match(/\s(?:fetch|pull|remote\s+update)(?=\s|$)/)
  if (!m) return []
  const from = m.index + m[0].length
  const ws = []
  let file = false
  for (const x of b.slice(from, from + 2000).matchAll(/\S+/g)) {
    // a & that isn't part of a redirection ends the names, written apart or against the last one
    const bg = x[0].endsWith("&") && !/[<>]/.test(x[0]), w = bg ? x[0].slice(0, -1) : x[0]
    if (w) {
      if (file) file = false
      else if (REDIRECT.test(w)) file = true
      else if (!/[<>]/.test(w)) ws.push(raw.slice(from + x.index, from + x.index + w.length))
    }
    if (bg) break
  }
  if (/update$/.test(m[0])) { const names = ws.filter((w) => !w.startsWith("-")).map((w) => w.replace(/["']/g, "")); return names.length ? names : ["*"] }
  const out = [], multiple = ws.includes("--multiple")
  for (let k = 0; k < ws.length; k++) {
    if (ws[k].startsWith("-")) { if (FETCH_VALUE.test(ws[k])) k++; continue }
    out.push(ws[k].replace(/["']/g, ""))
    if (!multiple) break
  }
  return out
}
// what a run script does with the pull request's code. fetch: a command the shell runs (not text in quotes) fetches,
// checks out, downloads or applies it and names it in its own part of a pipe, itself or through a variable set straight
// from a reference to it (in env:, or NAME=value earlier in the script with no $( ) or backticks in the value); or
// fetches a remote added for the fork, naming it as the repository (or with --all, or git remote update naming it or
// no remote at all); or pipes the
// pull request's diff from a part that writes it into the pipe into git apply, git am or patch reading the pipe, or
// feeds it to one that applies it through <( ) or <<<; or
// runs gh pr checkout. A fetch or clone names the code by its head, merge commit or a pull ref (its number alone is a
// backport branch or a directory name); a refs/heads/, refs/tags/ or refs/remotes/ name is a branch or tag of the
// repository fetched from. runtime: a fetch names a ref an earlier step or job worked out, the same ways. may: when
// neither holds, the programs (git, gh, curl, wget, patch) a step that names the pull request gets code with, git
// written in a way GIT_OPTS can't read included, or git in a step that fetches, clones or checks out with an earlier
// step's or job's output somewhere in it. A shell script can carry a value in more ways than this reads (one variable
// into another, a file, read, a loop, a command's output), so that is a warning to read the step, not a finding that it
// fetches. Commands in quoted text count only toward the warning, and only in a command with a shell with -c, eval, ssh,
// parallel or exec in it; commands in a heredoc count only toward it too, unless the heredoc is fed to a shell that
// reads it as commands, while what its $( ) and backticks run counts as run when its delimiter isn't quoted. Each line
// is read on its own, so a quote that runs over several lines isn't followed onto the next, and a PowerShell <# #>
// block is read as commands. As in the shell, a line ending in a backslash goes on with the next.
function scanRun(run, env) {
  const local = new Map(), remotes = new Set()
  const holds = (k, what) => (local.get(k) ?? env(k))?.[what]
  // whether the text names what re looks for, itself or through a variable holding it, outside refs/heads/ and the like
  const names = (raw, what, re) => { const t = raw.includes("refs/") ? raw.replace(OWN_REFS, " ") : raw; return re(t) || usesVar(t, (k) => holds(k, what)) }
  const getsPr = (t) => PR_GETS.test(t) || PULL_REF.test(t)
  const isHead = (t) => PR_HEAD.test(t) || pullHead(t)
  let runtime = false, namesIt = false, usesOutput = false, gitGets = false
  const getters = new Set()
  // the heredocs still open, innermost last: each one's delimiter, whether tabs before it are stripped, whether its body
  // runs, and whether its $( ) and backticks run (its delimiter isn't quoted)
  const open = []
  // the heredocs a command opens, in a $( ) too (<< not inside quotes or arithmetic), in order. One opened in the body
  // of a <<- heredoc a shell runs has its tabs stripped too, since that body reaches the shell without them.
  const heredocs = (cmd, into) => {
    const b = codeOf(cmd), arith = b.indexOf("((")
    let runs
    for (const m of b.matchAll(/(?<!<)<<(?!<)/g)) {
      if (arith >= 0 && arith < m.index) continue
      const h = cmd.slice(m.index, m.index + 300).match(HEREDOC)
      if (h) into.push({ tabs: h[1] === "-" || !!open.at(-1)?.tabs, word: h[2] ?? h[3] ?? h[4], runs: runs ??= readsCommands(b, cmd), expands: h[4] !== undefined && !h[0].includes("\\") })
    }
  }
  const lines = run.split("\n")
  // whether line k is the delimiter that closes the innermost open heredoc
  const closes = (k) => { const h = open.at(-1); return !!h && (h.tabs ? lines[k].replace(/^\t+/, "") : lines[k]).replace(/\r$/, "") === h.word }
  for (let n = 0; n < lines.length; n++) {
    let raw = lines[n], data = false
    if (open.length) {
      if (closes(n)) { open.pop(); continue }
      data = !open.at(-1).runs
    }
    if (!data) {
      // a backslash at the end goes on with the next line, as in the shell, joined once so the work stays linear
      if (n + 1 < lines.length && raw.endsWith("\\") && continues(raw)) {
        const parts = [raw.slice(0, -1)]
        while (++n + 1 < lines.length && lines[n].endsWith("\\") && continues(lines[n])) parts.push(lines[n].slice(0, -1))
        parts.push(lines[n])
        raw = parts.join("")
      }
    }
    const l = dotted(raw)
    const worth = WORTH.test(l)
    let cmds = data ? null : worth || l.includes("#") || l.includes("<<") ? commands(l) : null
    // the line without a shell comment: what it names, itself or through an env: variable it uses
    const code = cmds ? cmds.join(" ; ") : l
    const vars = code.includes("$") || code.includes("env.") || code.includes("%")
    if (!namesIt && (namesPr(code) || (vars && usesVar(code, (k) => env(k)?.names)))) namesIt = true
    if (!usesOutput && (RUNTIME_REF.test(code) || (vars && usesVar(code, (k) => env(k)?.runtime)))) usesOutput = true
    if (data) {
      // a heredoc line that isn't run (a comment's text, a file written for later, a prompt): its commands count only
      // toward the warning, except what its $( ) and backticks run when the delimiter isn't quoted
      const g = worth && getter(l, l, l, false)
      if (g) getters.add(g)
      if (!worth || !open.at(-1).expands || !(l.includes("$(") || l.includes("`"))) continue
      cmds = substitutions(l).flatMap(commands)
    } else {
      // heredocs this line opens, read before the rest of one it is itself the body of; the first one opened is read
      // first, so it goes on top
      if (cmds && l.includes("<<")) { const fresh = []; for (const cmd of cmds) if (cmd.includes("<<")) heredocs(cmd, fresh); for (let k = fresh.length - 1; k >= 0; k--) open.push(fresh[k]) }
      if (!worth) continue
    }
    for (const written of cmds) {
      const cmd = asGit(written)
      if (cmd.includes("=")) for (const [k, value] of assigns(cmd)) local.set(k, value.includes("$(") || value.includes("`") ? NOTHING : refInfo(value))
      if (!/\b(git|gh|curl|wget|patch)\b/.test(cmd)) continue
      const b = blank(cmd), c = codeOf(cmd), parts = stages(b)
      // the pull request's diff from a part that writes it into the pipe, applied by a later part that reads the pipe,
      // or read through <( ) or <<< by the part that applies it
      if (cmd.includes("diff") || cmd.includes("patch")) {
        let piped = false
        for (let k = 0; k < parts.length; k++) {
          const [s, e] = parts[k], pc = c.slice(s, e), pb = b.slice(s, e)
          if (piped && appliesPiped(pc, pb)) return { fetch: true }
          if (!getsDiff(pc, /^\s*xargs\b/.test(pb) && k > 0 ? cmd.slice(parts[k - 1][0], e) : cmd.slice(s, e))) continue
          if ((pc.includes("<(") || pc.includes("<<<")) && appliesInPlace(pc)) return { fetch: true }
          piped = toPipe(/\bgh\s/.test(pc) ? "gh" : (pc.match(/\b(curl|wget)\b/) || [])[1], pb)
        }
      }
      const quoted = RUNS_TEXT.test(b)
      let prev = 0
      for (const [s, e] of parts) {
        const from = prev
        prev = s
        const part = cmd.slice(s, e), pc = c.slice(s, e), pb = b.slice(s, e)
        const g = getter(pc, part, pb, true)
        if (!g) { const q = quoted && getter(part, part, part, false); if (q) getters.add(q); continue }
        getters.add(g)
        if (/\bgh\s+pr\s+checkout\b/.test(pc)) return { fetch: true }
        const added = g === "git" ? pc.match(REMOTE_ADD) ?? pb.match(REMOTE_ADD) : null
        const get = (g === "git" && (GIT_GET.test(pc) || GIT_GET.test(pb)) && (!added || /\s(-f|--fetch)(?=\s|$)/.test(pb))) || (g === "gh" && /\bgh\s+repo\s+clone\b/.test(pc))
        const dl = g === "gh" ? /\bgh\s+api\b/.test(pc) : (g === "curl" || g === "wget") && ARCHIVE_URL.test(fold(part))
        const mv = g === "git" && (GIT_MOVE.test(pc) || GIT_MOVE.test(pb))
        // a fetch from a remote added for the fork: one it names as the repository, --all, or git remote update
        const fromFork = remotes.size > 0 && get && (/\s--all(?=\s|$)/.test(pb) || remotesNamed(part, pb).some((r) => r === "*" || remotes.has(r)))
        // where the code is named: this part of the pipe, and for one run by xargs the part that feeds it too
        const scope = /^\s*xargs\b/.test(pb) ? cmd.slice(from, e) : part
        if (get && (names(scope, "pr", getsPr) || fromFork)) return { fetch: true }
        // a download names the pull request's code by its head, or by pull/N/head in an archive or codeload URL (a pull
        // request's address passed along as an argument isn't its code)
        if (dl && names(scope, "head", isHead)) return { fetch: true }
        if (mv && names(newBranchOut(scope), "head", (t) => PR_HEAD.test(t))) return { fetch: true }
        // a remote added for the fork's repository, which a later fetch of it gets
        if (added && !get) { const [name, url] = remoteAdded(part, pb, added.index + added[0].length); if (name && names(url, "pr", getsPr)) remotes.add(name) }
        if (get && (RUNTIME_REF.test(part) || usesVar(part, (k) => holds(k, "runtime")))) runtime = true
        if (get || mv || added) gitGets = true
      }
    }
  }
  const may = !getters.size ? null : namesIt ? [...getters] : gitGets && usesOutput ? ["git"] : null
  return { fetch: false, runtime, may }
}

export function checkWorkflow(text) {
  const parsed = parseAll(text)
  if (parsed.error) return parsed
  if (parsed.docs.length !== 1 || !isObj(parsed.docs[0])) return { error: "A workflow file is one YAML document with on: and jobs:." }
  const w = parsed.docs[0]
  const findings = []
  const add = (level, title, text, where = "Workflow") => findings.push({ level, title, text, where })
  const on = w.on ?? w.true
  if (on === undefined) add("error", "No on:", "A workflow needs on: to say which events run it.")
  if (!isObj(w.jobs) || !Object.keys(w.jobs).length) { add("error", "No jobs:", "A workflow needs at least one job under jobs:."); return { findings, jobs: [] } }
  // the run scripts and with: inputs the steps hold, counting what aliases repeat; past 300 KB (the largest of 813 public
  // workflows read holds 177 KB) they aren't read, which keeps the time the check takes bounded
  let script = 0
  for (const job of Object.values(w.jobs)) if (isObj(job) && Array.isArray(job.steps)) for (const st of job.steps) {
    if (typeof st?.run === "string") script += st.run.length
    if (isObj(st?.with)) for (const v of Object.values(st.with)) if (typeof v === "string") script += v.length
  }
  if (script > 300000) return { error: "This workflow's steps hold over 300 KB of run scripts and with: inputs, counting what aliases repeat, which is more than this check reads. Check the jobs in smaller parts." }
  const events = typeof on === "string" ? [on] : Array.isArray(on) ? on.map(String) : isObj(on) ? Object.keys(on) : []
  const privileged = PRIVILEGED.filter((e) => events.includes(e))
  const risky = privileged.length ? list(privileged) : null
  const runs = privileged.length > 1 ? "run" : "runs"
  if (events.includes("pull_request_target")) add("info", "pull_request_target is blocked by default from December 2, 2026", "From December 2, 2026 GitHub blocks pull_request_target in public repositories that have no Actions event policy allowing it. If this workflow needs it, allow it in a policy; if it doesn't, use pull_request.")
  // what each env: block holds: whether a value names the pull request's code, carries untrusted input, or holds the
  // triggering run's id. A step reads its own env first, then its job's, then the workflow's. Each value is read once,
  // since an alias can repeat one, or a block of them, on every step.
  const values = new Map()
  const valueInfo = (s) => {
    let r = values.get(s)
    if (!r) {
      const es = exprs(s)
      r = { ...refInfo(dotted(s)), names: namesPr(dotted(s)), taint: es.some(untrusted), run: es.some((e) => RUN_ID.test(dotted(e))), runtime: RUNTIME_REF.test(s) }
      values.set(s, r)
    }
    return r
  }
  const envInfo = (o) => {
    const m = new Map()
    if (isObj(o?.env)) for (const [k, v] of Object.entries(o.env)) m.set(k, valueInfo(String(v)))
    return m
  }
  // an if: is read once, since an alias can repeat one on every step
  const ifs = new Map()
  const isGuarded = (c) => {
    if (typeof c !== "string") return false
    let r = ifs.get(c)
    if (r === undefined) { r = guarded(c); ifs.set(c, r) }
    return r
  }
  const workflowEnv = envInfo(w)
  // the version written in a comment after a commit pin (uses: actions/checkout@<sha> # v7.0.0), read from the text
  // because YAML drops comments
  const pinned = new Map()
  for (const m of text.matchAll(/uses:[ \t]*['"]?([\w.\/-]{1,200}@[0-9a-f]{40})['"]?[ \t]*#[ \t]*(v?\d{1,4}(\.\d{1,4}){0,2})/g)) pinned.set(m[1], m[2].startsWith("v") ? m[2] : `v${m[2]}`)
  const jobIds = Object.keys(w.jobs)
  const jobSet = new Set(jobIds)
  for (const id of jobIds) if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(id)) add("error", `Job id "${id}" isn't allowed`, "A job id starts with a letter or _ and uses only letters, digits, - and _.", `Job ${id}`)
  const workflowPerms = w.permissions !== undefined
  if (!workflowPerms && jobIds.some((id) => isObj(w.jobs[id]) && w.jobs[id].permissions === undefined)) add("warn", "No permissions: set", "Without permissions:, the GITHUB_TOKEN gets the repository's or organization's default. That's read and write for repositories in personal accounts, and for organizations and enterprises, created before February 2, 2023, unless someone changed it; an organization's repositories take its setting. Set the least each job needs, such as permissions: contents: read.")
  if (w.permissions === "write-all") add("warn", "permissions: write-all", "Every job's GITHUB_TOKEN can write to everything the token can reach. Grant only the scopes each job needs.")

  for (const id of jobIds) {
    const job = w.jobs[id]
    const where = `Job ${id}`
    if (!isObj(job)) { add("error", "Not a job", "Each job is a mapping with runs-on and steps, or uses for a reusable workflow.", where); continue }
    for (const need of Array.isArray(job.needs) ? job.needs : job.needs ? [job.needs] : []) if (!jobSet.has(String(need))) add("error", `needs: ${need} isn't a job here`, "needs: names other jobs in this workflow by their ids.", where)
    if (job.uses) {
      if (typeof job.uses === "string" && /@/.test(job.uses) && !job.uses.startsWith("./") && !SHA.test(job.uses.split("@").pop())) add("info", `${job.uses} isn't pinned to a commit`, "A reusable workflow named by a tag or branch can change without your workflow changing. Pin it to a full commit SHA.", where)
      continue
    }
    // runs-on as a string, a list, a group with labels, or a matrix value, which can be a label or a list of labels.
    // A matrix key is read once however often runs-on names it, and the include entries once for all keys, since
    // runs-on and the matrix can be long together.
    const ro = job["runs-on"]
    const written = typeof ro === "string" ? [ro] : Array.isArray(ro) ? ro.map(String) : isObj(ro) && Array.isArray(ro.labels) ? ro.labels.map(String) : isObj(ro) && typeof ro.labels === "string" ? [ro.labels] : []
    const runsOn = new Set(), keys = new Set(), mx = job.strategy?.matrix
    const label = (x) => { for (const y of Array.isArray(x) ? x : [x]) runsOn.add(String(y)) }
    let included = null
    for (const r of written) {
      const m = r.match(/^\$\{\{\s*matrix\.([\w-]+)\s*\}\}$/)
      if (!m) { runsOn.add(r); continue }
      if (keys.has(m[1])) continue
      keys.add(m[1])
      if (Array.isArray(mx?.[m[1]])) mx[m[1]].forEach((x) => label(x))
      if (Array.isArray(mx?.include)) {
        if (!included) {
          included = new Map()
          for (const x of mx.include) if (isObj(x)) for (const [k, v] of Object.entries(x)) {
            const vs = included.get(k)
            if (vs) vs.push(v)
            else included.set(k, [v])
          }
        }
        for (const v of included.get(m[1]) ?? []) label(v)
      }
    }
    const selfHosted = runsOn.has("self-hosted")
    if (job["runs-on"] === undefined) add("error", "No runs-on", "A job needs runs-on, the runner it runs on.", where)
    if (!selfHosted) for (const r of runsOn) if (Object.hasOwn(RETIRED_RUNNERS, r)) add("error", `runs-on: ${r} has been retired`, `GitHub retired the ${r} runner image (${RETIRED_RUNNERS[r]}), so the job waits for a runner and fails. Use a current image such as ubuntu-24.04 or ubuntu-latest.`, where)
    if (job["timeout-minutes"] === undefined) add("info", "No timeout-minutes", "A stuck job runs until GitHub's default of 360 minutes, using runner time all the while. Set a timeout that fits the job.", where)
    const steps = Array.isArray(job.steps) ? job.steps : []
    if (!steps.length) add("error", "No steps", "A job that isn't a reusable workflow call needs steps.", where)
    const ids = new Map()
    const jobEnv = envInfo(job)
    const jobGuarded = isGuarded(job.if)
    steps.forEach((st, i) => {
      const swhere = `${where}, step ${st?.name || st?.id || i + 1}`
      if (!isObj(st)) { add("error", "Not a step", "Each step is a mapping with uses or run.", swhere); return }
      const stepEnv = envInfo(st)
      const env = (k) => stepEnv.get(k) ?? jobEnv.get(k) ?? workflowEnv.get(k)
      // a fork's code can reach this step under a privileged event unless an if: on the job or step rules it out
      const exposed = risky && !jobGuarded && !isGuarded(st.if)
      if (st.id) { if (ids.has(st.id)) add("error", `Step id ${st.id} is used twice`, "Step ids must be unique within a job.", swhere); ids.set(st.id, true) }
      if (st.uses && st.run) add("error", "uses and run together", "A step either runs an action (uses) or a script (run), not both.", swhere)
      if (typeof st.uses === "string") {
        const u = st.uses
        if (u.startsWith("./") || u.startsWith("docker://")) {
          if (u.startsWith("docker://") && !u.includes("@sha256:")) add("info", `${u} isn't pinned to a digest`, "A Docker image named by tag can change. Pin it to an @sha256 digest.", swhere)
        } else {
          const ref = u.includes("@") ? u.slice(u.lastIndexOf("@") + 1) : ""
          const owner = u.split("/")[0].toLowerCase()
          if (!ref) add("error", `${u} has no version`, "An action needs @ followed by a tag, branch or commit SHA.", swhere)
          else if (!SHA.test(ref)) {
            const firstParty = ["actions", "github"].includes(owner)
            if (/^(main|master|dev|develop|latest)$/.test(ref)) add("warn", `${u} follows a branch`, "Whatever is pushed to that branch runs in your workflow next time. Pin to a full commit SHA.", swhere)
            else if (!firstParty) add("warn", `${u} is pinned to a tag, not a commit`, "A tag can be moved to point at other code, so whoever controls the action can change what runs in your workflow. Pin it to a full-length commit SHA, which can't move.", swhere)
          }
          const gone = retiredAction(u)
          if (gone) add("error", `${u} no longer works`, gone, swhere)
        }
        const w = isObj(st.with) ? st.with : {}
        if (exposed && /^actions\/checkout@/i.test(u)) {
          const at = u.slice(u.lastIndexOf("@") + 1)
          // a commit pin doesn't move, so only a full version in its comment says which release it is (# v4 could be any
          // v4); a tag is read as a version only when it is one (v6-beta isn't); the main branch follows the latest
          // release and releases/vN its major tag
          const ver = SHA.test(at) ? (/^v\d+\.\d+\.\d+$/.test(pinned.get(u) || "") ? pinned.get(u) : null) : /^v\d+(\.\d+){0,2}$/.test(at) ? at : at === "main" ? "main" : (at.match(/^releases\/(v\d+)$/) || [])[1] || null
          const v = ver === "main" ? [99, 0, 0] : ver ? semver(ver) : null
          const unread = `Its version can't be read from ${SHA.test(at) ? "the commit pin" : `@${at}`}`
          // the opt-in is read in any case; one written as an expression is decided at run time and may come out true
          const opt = String(w["allow-unsafe-pr-checkout"])
          const optExpr = opt.includes("${{")
          const optIn = opt.toUpperCase() === "TRUE" || optExpr
          const hasGuard = hasRelease(v, CHECKOUT_GUARD)
          const refuses = hasGuard && !optIn
          const bomFixed = hasRelease(v, CHECKOUT_BOM_FIX)
          // only the ref and repository decide what is fetched (not path or token)
          const ref = dotted(String(w.ref ?? "")), repo = dotted(String(w.repository ?? ""))
          // this repository: unset, written out, or named from the event as the base, by its full name or as owner/name
          const ownRepo = w.repository === undefined || !repo.includes("${{") || /^\s*\$\{\{\s*(github\.repository|github\.event\.pull_request\.base\.repo\.full_name|github\.event\.repository\.full_name|github\.event\.workflow_run\.repository\.full_name)\s*\}\}\s*$/i.test(repo) || /^\s*\$\{\{\s*(github\.repository_owner|github\.event\.(repository|pull_request\.base\.repo|workflow_run\.repository)\.owner\.login)\s*\}\}\/\$\{\{\s*github\.event\.(repository|pull_request\.base\.repo|workflow_run\.repository)\.name\s*\}\}\s*$/i.test(repo)
          // what the refusal recognizes (unsafe-pr-checkout-helper.ts): the head or merge commit, a pull request ref, or
          // the head repository by its full name, which its owner's login and its name together also give
          const recognized = /refs\/pull\/|pull_request\.head\.sha|pull_request\.merge_commit_sha|workflow_run\.head_sha|workflow_run\.head_commit\.id|github\.event\.after\b/i.test(ref) || /pull_request\.head\.repo\.full_name|workflow_run\.head_repository\.full_name/i.test(repo) || /^\s*\$\{\{\s*github\.event\.(pull_request\.head\.(repo\.owner|user)\.login\s*\}\}\/\$\{\{\s*github\.event\.pull_request\.head\.repo|workflow_run\.head_repository\.owner\.login\s*\}\}\/\$\{\{\s*github\.event\.workflow_run\.head_repository)\.name\s*\}\}\s*$/i.test(repo)
          // ref: a branch name from the event (the pull request's under pull_request_target, the triggering run's under
          // workflow_run), looked up in this repository rather than the fork. The contributor picks that name, and a
          // crafted one can be read as a pull request ref, or as a commit (a leading BOM before 40 hex digits was
          // trimmed off, #2521); releases with both fixes refuse those. Under issue_comment, and under the other event,
          // the name is empty and the default branch is checked out. Written as refs/heads/..., it is only ever a branch.
          const branch = ownRepo && /^\s*\$\{\{[^}]{0,300}\}\}\s*$/.test(ref) && /\b(github\.head_ref|pull_request\.head\.ref|workflow_run\.head_branch)\b/i.test(ref) && !/refs\/pull|\.sha\b|merge_commit_sha|\.number\b|head\.repo|github\.event\.after\b/i.test(ref)
          const branchSet = branch && ((/\b(github\.head_ref|pull_request\.head\.ref)\b/i.test(ref) && events.includes("pull_request_target")) || (/\bworkflow_run\.head_branch\b/i.test(ref) && events.includes("workflow_run")))
          if (ownRepo && /^\s*refs\/heads\//i.test(ref)) {
            // a branch of this repository
          } else if (branch) {
            if (branchSet && !(refuses && bomFixed)) add("high", `A branch name from the event is checked out under ${risky}`, `${risky} ${runs} with the base repository's secrets. This looks the branch name up in this repository rather than the fork, but the contributor picks the name, and a crafted one can be read as a pull request ref or as their commit.${optIn && hasGuard ? ` ${optExpr ? "An allow-unsafe-pr-checkout expression that comes out true" : "allow-unsafe-pr-checkout: true"} turns off actions/checkout's refusal of those; remove it.` : refuses ? ` ${ver} refuses a pull request ref but can still read a crafted name as their commit; ${CHECKOUT_FIXED} refuse both.` : v ? ` ${ver} doesn't refuse those; ${CHECKOUT_FIXED} do.` : ` ${unread}; ${CHECKOUT_FIXED} refuse those, and earlier releases don't.${optIn ? " allow-unsafe-pr-checkout turns that refusal off." : ""}`}`, swhere)
          } else if (PR_CODE.test(ref) || PR_CODE.test(repo)) {
            // releases with the guard refuse a fork's pull request code under pull_request_target and workflow_run unless
            // allow-unsafe-pr-checkout is true; the guard doesn't cover issue_comment
            const ic = privileged.includes("issue_comment")
            if (refuses && !ic && recognized) add("warn", "actions/checkout refuses this for pull requests from forks", `${CHECKOUT_GUARDED} won't check out a fork's pull request code under pull_request_target or workflow_run unless allow-unsafe-pr-checkout: true is set, so this step fails for those pull requests. Use pull_request for anything that builds or runs that code.`, swhere)
            else {
              const why = ic ? ""
                : !recognized ? " actions/checkout's refusal, in the releases that have it, looks for the head commit, a pull request ref or the head repository by name, and this names the contributor's code another way."
                : optIn && hasGuard ? (optExpr ? " allow-unsafe-pr-checkout is set by an expression, so actions/checkout's own refusal is off whenever it comes out true." : " allow-unsafe-pr-checkout: true turns off actions/checkout's own refusal.")
                : v ? ` ${ver} doesn't refuse this, while ${CHECKOUT_GUARDED} refuses it.`
                : ` ${unread}; ${CHECKOUT_GUARDED} refuses this for forks' pull requests, and earlier releases don't.${optIn ? " allow-unsafe-pr-checkout turns that refusal off." : ""}`
              add("high", `Untrusted code checked out under ${risky}`, `${risky} ${runs} with the base repository's secrets, and the token can write unless permissions: limits it; checking out the contributor's code there lets that code run with both.${why} Use pull_request for anything that builds or runs that code.`, swhere)
            }
          } else if (RUNTIME_REF.test(ref) || RUNTIME_REF.test(repo)) add("warn", `A ref worked out at run time is checked out under ${risky}`, RUNTIME_NOTE, swhere)
        }
        // under workflow_run, the triggering run's artifacts can come from a fork's pull request
        if (exposed && events.includes("workflow_run") && /download-artifact@/i.test(u) && Object.values(w).some((v) => typeof v === "string" && RUN_ID.test(dotted(v)))) add("warn", "Artifacts from the triggering run", ARTIFACT_NOTE, swhere)
        if (/^actions\/github-script@/i.test(u) && exprs(w.script).some(untrusted)) add("high", "Untrusted input in a github-script", "An expression from an issue, pull request or comment is pasted into the script before it runs, so its author can inject code. Pass it through env instead.", swhere)
      }
      if (typeof st.run === "string") {
        // env variables, at workflow, job or step level, that hold a reference to the pull request's code
        const scan = exposed ? scanRun(st.run, env) : {}
        if (scan.fetch) add("high", `Untrusted code fetched under ${risky}`, `This step fetches the pull request's code in a ${risky} workflow, which ${runs} with the base repository's secrets and a token that can write unless permissions: limits it. actions/checkout's own refusal doesn't cover git, gh or download commands. Use pull_request for anything that builds or runs that code.`, swhere)
        else if (scan.runtime) add("warn", `A ref worked out at run time is fetched under ${risky}`, RUNTIME_NOTE, swhere)
        else if (scan.may) add("warn", `Can't tell if this step gets the pull request's code under ${risky}`, `It names the pull request, or a value an earlier step or job worked out, and runs ${list(scan.may)}. This check doesn't follow a value through a shell script (from one variable into another, through a file, read, a loop or a command's output), so read the step. ${risky} ${runs} with the base repository's secrets and a token that can write unless permissions: limits it. If this step fetches, checks out, downloads or applies the contributor's code, that code runs with both. Use pull_request for anything that builds or runs it.`, swhere)
        if (exposed && events.includes("workflow_run") && st.run.split("\n").some((l) => /\bgh\s+run\s+download\b/.test(l) && (RUN_ID.test(dotted(l)) || usesVar(dotted(l), (k) => env(k)?.run)))) add("warn", "Artifacts from the triggering run", ARTIFACT_NOTE, swhere)
        // env values that carry untrusted input, at workflow, job or step level, used back through ${{ env.X }}
        const bad = exprs(st.run).filter((e) => untrusted(e) || (dotted(e).match(/\benv\.[A-Za-z_][\w-]*/g) || []).some((m) => env(m.slice(4))?.taint))
        if (bad.length) add("high", "Untrusted input in a run script", `${list(bad.map((e) => `\${{${e}}}`))} is written into the script before the shell sees it, so whoever wrote it (a pull request title, a branch name, a comment) can inject commands. Put it in env: and use the variable, quoted, in the script.`, swhere)
        for (const [re, cmd, level, fix] of DEPRECATED_COMMANDS) if (re.test(st.run)) add(level, `${cmd} is ${level === "error" ? "disabled" : "deprecated"}`, fix, swhere)
      }
    })
  }
  return { jobs: jobIds, events, findings: shown(findings, [], "Workflow") }
}

export const WORKFLOW_SAMPLE = `name: CI
on:
  pull_request_target:
jobs:
  test:
    runs-on: ubuntu-20.04
    steps:
      - uses: actions/checkout@v4.2.2
        with:
          ref: \${{ github.event.pull_request.head.sha }}
      - uses: some-org/setup-tool@v2
      - run: echo "Testing \${{ github.event.pull_request.title }}"
      - uses: actions/upload-artifact@v3
        with:
          name: results
          path: out/
`
