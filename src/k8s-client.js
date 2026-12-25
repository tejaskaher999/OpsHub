'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const { parseYamlDocuments, toYaml } = require('./yaml');

const SA_DIR = '/var/run/secrets/kubernetes.io/serviceaccount';

function hashStr(input) {
  return crypto.createHash('sha1').update(String(input)).digest('hex').slice(0, 9);
}

function randSuffix(len = 5) {
  const chars = 'bcdfghjklmnpqrstvwxz2456789';
  const bytes = crypto.randomBytes(len);
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
}

function validK8sName(name) {
  return /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(String(name || '')) && String(name).length <= 63;
}

function nowIso() {
  return new Date().toISOString();
}

function formatAgeMs(ts) {
  const sec = Math.max(0, Math.floor((Date.now() - new Date(ts).getTime()) / 1000));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

function parseK8sCpuToCores(raw) {
  const s = String(raw || '').trim();
  if (!s) return 0;
  if (s.endsWith('n')) return Number(s.slice(0, -1)) / 1e9;
  if (s.endsWith('u')) return Number(s.slice(0, -1)) / 1e6;
  if (s.endsWith('m')) return Number(s.slice(0, -1)) / 1000;
  return Number(s) || 0;
}

function parseK8sMemToMi(raw) {
  const s = String(raw || '').trim();
  if (!s) return 0;
  const units = { Ki: 1 / 1024, Mi: 1, Gi: 1024, Ti: 1024 * 1024, K: 1e3 / (1024 * 1024), M: 1e6 / (1024 * 1024), G: 1e9 / (1024 * 1024) };
  for (const [suffix, mult] of Object.entries(units)) {
    if (s.endsWith(suffix)) return (Number(s.slice(0, -suffix.length)) || 0) * mult;
  }
  return (Number(s) || 0) / (1024 * 1024);
}

function readCpuTimesSnapshot() {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    idle += cpu.times.idle;
    total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.idle + cpu.times.irq;
  }
  return { idle, total, cores: cpus.length || 1 };
}

function defaultSimState() {
  const tOld = new Date(Date.now() - 68 * 60_000).toISOString();
  const tMid = new Date(Date.now() - 13 * 60_000).toISOString();
  const tSys = new Date(Date.now() - 5 * 24 * 3600_000).toISOString();

  return {
    clusterName: 'homelab-sim-k3s',
    clusterVersion: 'v1.31.2+k3s1',
    namespaces: [
      { name: 'default', status: 'Active', createdAt: tSys, labels: { 'kubernetes.io/metadata.name': 'default' } },
      { name: 'opshub', status: 'Active', createdAt: tOld, labels: { 'app.kubernetes.io/part-of': 'homelab' } },
      { name: 'monitoring', status: 'Active', createdAt: tSys, labels: { 'kubernetes.io/metadata.name': 'monitoring' } },
      { name: 'kube-system', status: 'Active', createdAt: tSys, labels: { 'kubernetes.io/metadata.name': 'kube-system' } },
    ],
    nodes: [
      {
        name: 'homelab-node-01',
        status: 'Ready',
        roles: ['control-plane', 'master', 'worker'],
        version: 'v1.31.2+k3s1',
        internalIP: '192.168.0.133',
        os: 'Ubuntu 24.04.1 LTS',
        cpuCapacity: '4',
        memoryCapacity: '16Gi',
        createdAt: tSys,
      },
      {
        name: 'homelab-worker-02',
        status: 'Ready',
        roles: ['worker'],
        version: 'v1.31.2+k3s1',
        internalIP: '192.168.0.134',
        os: 'Ubuntu 24.04.1 LTS',
        cpuCapacity: '4',
        memoryCapacity: '8Gi',
        createdAt: tSys,
      },
    ],
    persistentVolumes: [
      {
        name: 'pv-opshub-data',
        capacity: '1Gi',
        accessModes: ['ReadWriteOnce'],
        reclaimPolicy: 'Retain',
        status: 'Bound',
        claim: 'opshub/opshub-data',
        storageClass: 'local-path',
        createdAt: tOld,
      },
      {
        name: 'pv-prom-tsdb',
        capacity: '20Gi',
        accessModes: ['ReadWriteOnce'],
        reclaimPolicy: 'Delete',
        status: 'Bound',
        claim: 'monitoring/prometheus-data',
        storageClass: 'local-path',
        createdAt: tSys,
      },
    ],
    deployments: [
      {
        name: 'hello-dotnet',
        namespace: 'default',
        replicas: 4,
        image: 'mcr.microsoft.com/dotnet/samples:aspnetapp',
        port: 8080,
        labels: { run: 'hello-dotnet' },
        env: { ASPNETCORE_ENVIRONMENT: 'Production' },
        resources: { requests: { cpu: '50m', memory: '64Mi' }, limits: { cpu: '250m', memory: '256Mi' } },
        annotations: {},
        createdAt: tOld,
        revision: 2,
        restartedAt: null,
        probePath: '/',
        nonRoot: true,
        pvcName: null,
      },
      {
        name: 'opshub',
        namespace: 'opshub',
        replicas: 1,
        image: 'opshub:1.0.0',
        port: 8080,
        labels: { 'app.kubernetes.io/name': 'opshub' },
        env: { APP_ENV: 'production', LOG_LEVEL: 'info' },
        resources: { requests: { cpu: '50m', memory: '64Mi' }, limits: { cpu: '500m', memory: '256Mi' } },
        annotations: {},
        createdAt: tOld,
        revision: 1,
        restartedAt: null,
        probePath: '/healthz',
        nonRoot: true,
        pvcName: 'opshub-data',
      },
      {
        name: 'prometheus-server',
        namespace: 'monitoring',
        replicas: 1,
        image: 'prom/prometheus:v2.54.1',
        port: 9090,
        labels: { app: 'prometheus' },
        env: {},
        resources: { requests: { cpu: '100m', memory: '256Mi' }, limits: { cpu: '500m', memory: '1Gi' } },
        annotations: {},
        createdAt: tSys,
        revision: 1,
        restartedAt: null,
        probePath: '/-/ready',
        nonRoot: true,
        pvcName: 'prometheus-data',
      },
    ],
    replicaSets: [
      {
        name: 'hello-dotnet-3465792815',
        namespace: 'default',
        deployment: 'hello-dotnet',
        replicas: 0,
        ready: 0,
        hash: '3465792815',
        image: 'mcr.microsoft.com/dotnet/samples:aspnetapp',
        labels: { run: 'hello-dotnet', 'pod-template-hash': '3465792815' },
        createdAt: tOld,
      },
      {
        name: 'hello-dotnet-3547188528',
        namespace: 'default',
        deployment: 'hello-dotnet',
        replicas: 4,
        ready: 4,
        hash: '3547188528',
        image: 'mcr.microsoft.com/dotnet/samples:aspnetapp',
        labels: { run: 'hello-dotnet', 'pod-template-hash': '3547188528' },
        createdAt: tMid,
      },
      {
        name: 'opshub-7f9a4c21b0',
        namespace: 'opshub',
        deployment: 'opshub',
        replicas: 1,
        ready: 1,
        hash: '7f9a4c21b0',
        image: 'opshub:1.0.0',
        labels: { 'app.kubernetes.io/name': 'opshub', 'pod-template-hash': '7f9a4c21b0' },
        createdAt: tOld,
      },
      {
        name: 'prometheus-server-8d32fa1104',
        namespace: 'monitoring',
        deployment: 'prometheus-server',
        replicas: 1,
        ready: 1,
        hash: '8d32fa1104',
        image: 'prom/prometheus:v2.54.1',
        labels: { app: 'prometheus', 'pod-template-hash': '8d32fa1104' },
        createdAt: tSys,
      },
    ],
    pods: [
      makeSimPod('hello-dotnet', 'default', '3547188528', 'mcr.microsoft.com/dotnet/samples:aspnetapp', '10.0.0.9', 0.012, 24.6, tMid, 'homelab-node-01'),
      makeSimPod('hello-dotnet', 'default', '3547188528', 'mcr.microsoft.com/dotnet/samples:aspnetapp', '10.0.1.9', 0.008, 24.7, tMid, 'homelab-worker-02'),
      makeSimPod('hello-dotnet', 'default', '3547188528', 'mcr.microsoft.com/dotnet/samples:aspnetapp', '10.0.1.8', 0.017, 19.4, tMid, 'homelab-worker-02'),
      makeSimPod('hello-dotnet', 'default', '3547188528', 'mcr.microsoft.com/dotnet/samples:aspnetapp', '10.0.0.8', 0.064, 21.8, tMid, 'homelab-node-01'),
      makeSimPod('opshub', 'opshub', '7f9a4c21b0', 'opshub:1.0.0', '10.0.0.14', 0.009, 46.2, tOld, 'homelab-node-01'),
      makeSimPod('prometheus-server', 'monitoring', '8d32fa1104', 'prom/prometheus:v2.54.1', '10.0.0.21', 0.042, 184.5, tSys, 'homelab-node-01'),
    ],
    jobs: [
      {
        name: 'nightly-state-backup',
        namespace: 'opshub',
        completions: '1/1',
        duration: '14s',
        status: 'Succeeded',
        image: 'busybox:1.36',
        createdAt: tOld,
      },
    ],
    services: [
      {
        name: 'hello-dotnet',
        namespace: 'default',
        type: 'NodePort',
        clusterIP: '10.96.42.18',
        ports: [{ name: 'http', port: 80, targetPort: 8080, nodePort: 30080, protocol: 'TCP' }],
        selector: { run: 'hello-dotnet' },
        createdAt: tOld,
      },
      {
        name: 'opshub',
        namespace: 'opshub',
        type: 'ClusterIP',
        clusterIP: '10.96.18.101',
        ports: [{ name: 'http', port: 80, targetPort: 8080, protocol: 'TCP' }],
        selector: { 'app.kubernetes.io/name': 'opshub' },
        createdAt: tOld,
      },
      {
        name: 'prometheus-server',
        namespace: 'monitoring',
        type: 'ClusterIP',
        clusterIP: '10.96.112.44',
        ports: [{ name: 'http', port: 9090, targetPort: 9090, protocol: 'TCP' }],
        selector: { app: 'prometheus' },
        createdAt: tSys,
      },
    ],
    ingresses: [
      {
        name: 'opshub',
        namespace: 'opshub',
        className: 'nginx',
        hosts: ['opshub.local'],
        service: 'opshub',
        port: 80,
        createdAt: tOld,
      },
    ],
    pvcs: [
      {
        name: 'opshub-data',
        namespace: 'opshub',
        status: 'Bound',
        volume: 'pv-opshub-data',
        capacity: '1Gi',
        accessModes: ['ReadWriteOnce'],
        storageClass: 'local-path',
        createdAt: tOld,
      },
      {
        name: 'prometheus-data',
        namespace: 'monitoring',
        status: 'Bound',
        volume: 'pv-prom-tsdb',
        capacity: '20Gi',
        accessModes: ['ReadWriteOnce'],
        storageClass: 'local-path',
        createdAt: tSys,
      },
    ],
    configMaps: [
      {
        name: 'opshub-config',
        namespace: 'opshub',
        data: { APP_NAME: 'OpsHub', APP_ENV: 'production', LOG_LEVEL: 'info', PORT: '8080' },
        createdAt: tOld,
      },
    ],
    secrets: [
      {
        name: 'opshub-tls',
        namespace: 'opshub',
        type: 'kubernetes.io/tls',
        keys: ['tls.crt', 'tls.key'],
        data: { 'tls.crt': 'REDACTED', 'tls.key': 'REDACTED' },
        createdAt: tOld,
      },
    ],
    events: [
      { time: tMid, namespace: 'default', type: 'Normal', reason: 'ScalingReplicaSet', object: 'Deployment/hello-dotnet', message: 'Scaled up replica set hello-dotnet-3547188528 to 4' },
      { time: tMid, namespace: 'default', type: 'Normal', reason: 'Scheduled', object: 'Pod/hello-dotnet-3547188528', message: 'Successfully assigned default/hello-dotnet pods to homelab nodes' },
      { time: tOld, namespace: 'opshub', type: 'Normal', reason: 'Started', object: 'Pod/opshub-7f9a4c21b0', message: 'Started container opshub' },
    ],
  };
}

function makeSimPod(depName, ns, hash, image, ip, cpu, memMi, createdAt, nodeName = 'homelab-node-01') {
  const podName = `${depName}-${hash}-${randSuffix(5)}`;
  return {
    name: podName,
    namespace: ns,
    deployment: depName,
    replicaSet: `${depName}-${hash}`,
    status: 'Running',
    phase: 'Running',
    ready: '1/1',
    restarts: 0,
    clusterIP: ip,
    nodeName,
    image,
    cpuCores: cpu,
    memoryMi: memMi,
    createdAt,
    containers: [depName],
    logs: [
      `${createdAt} [INFO] Starting container ${depName} (${image})`,
      `${createdAt} [INFO] Binding HTTP listener on 0.0.0.0:8080`,
      `${createdAt} [INFO] Liveness & readiness probes healthy`,
      `${nowIso()} [INFO] Pod ${podName} serving traffic (IP ${ip})`,
    ],
  };
}

function loadLiveConfig() {
  // 1. In-cluster Kubernetes ServiceAccount config
  const tokenPath = path.join(SA_DIR, 'token');
  const caPath = path.join(SA_DIR, 'ca.crt');
  if (process.env.KUBERNETES_SERVICE_HOST && fs.existsSync(tokenPath)) {
    const port = process.env.KUBERNETES_SERVICE_PORT || '443';
    return {
      source: 'in-cluster',
      server: `https://${process.env.KUBERNETES_SERVICE_HOST}:${port}`,
      token: fs.readFileSync(tokenPath, 'utf8').trim(),
      ca: fs.existsSync(caPath) ? fs.readFileSync(caPath) : undefined,
      context: 'in-cluster',
    };
  }

  // 2. KUBECONFIG / ~/.kube/config
  const kubeconfigPath = process.env.KUBECONFIG
    ? process.env.KUBECONFIG.split(path.delimiter)[0]
    : path.join(os.homedir(), '.kube', 'config');

  if (!fs.existsSync(kubeconfigPath)) return null;
  try {
    const docs = parseYamlDocuments(fs.readFileSync(kubeconfigPath, 'utf8'));
    const cfg = docs[0];
    if (!cfg || !cfg['current-context']) return null;
    const ctxName = cfg['current-context'];
    const ctxEntry = (cfg.contexts || []).find((c) => c.name === ctxName);
    if (!ctxEntry) return null;
    const clusterEntry = (cfg.clusters || []).find((c) => c.name === ctxEntry.context.cluster);
    const userEntry = (cfg.users || []).find((u) => u.name === ctxEntry.context.user);
    if (!clusterEntry || !clusterEntry.cluster?.server) return null;

    const baseDir = path.dirname(kubeconfigPath);
    const readRef = (data, filePath) => {
      if (data) return Buffer.from(data, 'base64');
      if (filePath) {
        const resolved = path.isAbsolute(filePath) ? filePath : path.resolve(baseDir, filePath);
        if (fs.existsSync(resolved)) return fs.readFileSync(resolved);
      }
      return undefined;
    };

    return {
      source: 'kubeconfig',
      server: clusterEntry.cluster.server.replace(/\/+$/, ''),
      ca: readRef(clusterEntry.cluster['certificate-authority-data'], clusterEntry.cluster['certificate-authority']),
      insecureSkipTlsVerify: Boolean(clusterEntry.cluster['insecure-skip-tls-verify']),
      cert: userEntry ? readRef(userEntry.user?.['client-certificate-data'], userEntry.user?.['client-certificate']) : undefined,
      key: userEntry ? readRef(userEntry.user?.['client-key-data'], userEntry.user?.['client-key']) : undefined,
      token: userEntry?.user?.token || undefined,
      context: ctxName,
    };
  } catch {
    return null;
  }
}

function k8sHttpRequest(liveCfg, method, apiPath, body = null, contentType = 'application/json') {
  return new Promise((resolve, reject) => {
    const url = new URL(apiPath, liveCfg.server);
    const isHttps = url.protocol === 'https:';
    const client = isHttps ? https : http;
    const payload = body === null ? null : typeof body === 'string' ? body : JSON.stringify(body);
    const headers = {
      Accept: 'application/json, text/plain;q=0.9',
      ...(liveCfg.token ? { Authorization: `Bearer ${liveCfg.token}` } : {}),
      ...(payload !== null
        ? { 'Content-Type': contentType, 'Content-Length': Buffer.byteLength(payload) }
        : {}),
    };

    const req = client.request(
      url,
      {
        method,
        headers,
        timeout: 4500,
        ca: liveCfg.ca,
        cert: liveCfg.cert,
        key: liveCfg.key,
        rejectUnauthorized: !liveCfg.insecureSkipTlsVerify,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          const status = res.statusCode || 0;
          if (status >= 400) {
            let msg = text;
            try {
              const parsed = JSON.parse(text);
              msg = parsed.message || text;
            } catch {
              // keep raw
            }
            return reject(Object.assign(new Error(msg || `K8s API HTTP ${status}`), { statusCode: status }));
          }
          if ((res.headers['content-type'] || '').includes('application/json')) {
            try {
              return resolve(JSON.parse(text));
            } catch {
              return resolve(text);
            }
          }
          resolve(text);
        });
      }
    );

    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Kubernetes API timeout'));
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function buildDeploymentManifest(spec) {
  const name = spec.name;
  const ns = spec.namespace || 'default';
  const labels = { app: name, 'app.kubernetes.io/name': name, ...(spec.labels || {}) };
  const envEntries = Object.entries(spec.env || {}).map(([k, v]) => ({ name: k, value: String(v) }));
  const container = {
    name,
    image: spec.image,
    ports: [{ name: 'http', containerPort: Number(spec.port) || 8080, protocol: 'TCP' }],
    ...(envEntries.length ? { env: envEntries } : {}),
    resources: {
      requests: { cpu: spec.cpuReq || '50m', memory: spec.memReq || '64Mi' },
      limits: { cpu: spec.cpuLim || '250m', memory: spec.memLim || '256Mi' },
    },
    ...(spec.probePath
      ? {
          readinessProbe: { httpGet: { path: spec.probePath, port: 'http' }, initialDelaySeconds: 3, periodSeconds: 10 },
          livenessProbe: { httpGet: { path: spec.probePath, port: 'http' }, initialDelaySeconds: 10, periodSeconds: 15 },
        }
      : {}),
    ...(spec.nonRoot
      ? {
          securityContext: {
            allowPrivilegeEscalation: false,
            readOnlyRootFilesystem: false,
            capabilities: { drop: ['ALL'] },
          },
        }
      : {}),
  };

  return {
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    metadata: { name, namespace: ns, labels },
    spec: {
      replicas: Math.max(0, Number(spec.replicas ?? 1)),
      selector: { matchLabels: { app: name } },
      template: {
        metadata: { labels },
        spec: {
          ...(spec.nonRoot ? { securityContext: { runAsNonRoot: true, runAsUser: 1000 } } : {}),
          containers: [container],
        },
      },
    },
  };
}

function buildServiceManifest(spec) {
  const name = spec.name;
  const ns = spec.namespace || 'default';
  const port = Number(spec.servicePort || spec.port) || 8080;
  const targetPort = Number(spec.port) || 8080;
  return {
    apiVersion: 'v1',
    kind: 'Service',
    metadata: { name, namespace: ns, labels: { app: name, 'app.kubernetes.io/name': name } },
    spec: {
      type: spec.serviceType || 'ClusterIP',
      selector: { app: name },
      ports: [{ name: 'http', port, targetPort, protocol: 'TCP' }],
    },
  };
}

function buildIngressManifest(spec) {
  return {
    apiVersion: 'networking.k8s.io/v1',
    kind: 'Ingress',
    metadata: { name: spec.name, namespace: spec.namespace || 'default', labels: { app: spec.name } },
    spec: {
      ingressClassName: spec.ingressClassName || 'nginx',
      rules: [
        {
          host: spec.ingressHost,
          http: {
            paths: [
              {
                path: '/',
                pathType: 'Prefix',
                backend: {
                  service: { name: spec.name, port: { number: Number(spec.servicePort || spec.port) || 8080 } },
                },
              },
            ],
          },
        },
      ],
    },
  };
}

function createK8sPortal(dataDir, logger, authStore = null) {
  const simPath = path.join(dataDir, 'k8s-sim-state.json');
  const preferredMode = String(process.env.K8S_PORTAL_MODE || 'auto').toLowerCase();
  let liveCfg = null;
  let mode = 'simulation';
  let fallbackReason = 'No cluster config detected';
  let simState = defaultSimState();
  let persistent = false;

  // Load persisted simulator state
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    if (fs.existsSync(simPath)) {
      const parsed = JSON.parse(fs.readFileSync(simPath, 'utf8'));
      if (parsed && Array.isArray(parsed.deployments) && Array.isArray(parsed.pods)) {
        simState = parsed;
      }
    } else {
      fs.writeFileSync(simPath, JSON.stringify(simState, null, 2), 'utf8');
    }
    persistent = true;
  } catch {
    persistent = false;
  }

  function saveSim() {
    if (!persistent) return;
    try {
      const tmp = `${simPath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(simState, null, 2), 'utf8');
      fs.renameSync(tmp, simPath);
    } catch (err) {
      logger.warn('Failed to persist k8s simulator state', { error: err.message });
    }
  }

  function pushEvent(namespace, type, reason, object, message) {
    simState.events.unshift({ time: nowIso(), namespace, type, reason, object, message });
    if (simState.events.length > 80) simState.events.length = 80;
  }

  function resolveEffectiveLiveConfig() {
    const baseCfg = loadLiveConfig();
    const override = authStore?.getActiveK8sOverride?.() || null;
    if (!override) return baseCfg;
    if (override.server) {
      return {
        source: `user-profile:${override.username}`,
        server: override.server.replace(/\/+$/, ''),
        token: override.token || baseCfg?.token || undefined,
        ca: baseCfg?.ca,
        insecureSkipTlsVerify: baseCfg?.insecureSkipTlsVerify ?? false,
        cert: override.token ? undefined : baseCfg?.cert,
        key: override.token ? undefined : baseCfg?.key,
        context: override.context || override.username,
      };
    }
    if (baseCfg && override.token) {
      return {
        ...baseCfg,
        source: `user-profile:${override.username}`,
        token: override.token,
        cert: undefined,
        key: undefined,
        context: override.context || baseCfg.context,
      };
    }
    return baseCfg;
  }

  async function detectMode(forceLiveCheck = false) {
    if (preferredMode === 'simulation' && !forceLiveCheck) {
      mode = 'simulation';
      liveCfg = null;
      fallbackReason = 'Forced simulation mode (K8S_PORTAL_MODE=simulation)';
      return getStatus();
    }
    const cfg = resolveEffectiveLiveConfig();
    if (!cfg) {
      mode = 'simulation';
      liveCfg = null;
      fallbackReason = 'No in-cluster ServiceAccount or kubeconfig found';
      return getStatus();
    }
    try {
      await k8sHttpRequest(cfg, 'GET', '/version');
      liveCfg = cfg;
      mode = 'live';
      fallbackReason = null;
      logger.info('Connected to live Kubernetes cluster', { server: cfg.server, context: cfg.context });
    } catch (err) {
      liveCfg = null;
      mode = 'simulation';
      fallbackReason = `Cluster unreachable (${err.code || err.message})`;
      logger.warn('Falling back to Kubernetes simulation mode', { error: err.message });
    }
    return getStatus();
  }

  // Initial detection happens asynchronously so server starts instantly
  const initPromise = detectMode(false);

  function getStatus(actorProfile = null) {
    const activeUser = actorProfile || authStore?.getActiveProfile?.() || null;
    return {
      mode,
      clusterName: mode === 'live' ? liveCfg?.context || 'live-cluster' : simState.clusterName,
      server: mode === 'live' ? liveCfg?.server : 'simulated://local-cluster',
      source: mode === 'live' ? liveCfg?.source : 'simulation-engine',
      reason: fallbackReason,
      storageMode: persistent ? 'persistent' : 'in-memory',
      namespacesCount: simState.namespaces.length,
      requiresSuperuserSetup: Boolean(authStore?.requiresSuperuserSetup?.()),
      activeUser: activeUser
        ? { id: activeUser.id, username: activeUser.username, role: activeUser.role, label: activeUser.label }
        : null,
    };
  }

  let prevCpuSnap = readCpuTimesSnapshot();
  const realMetricsHistory = { cpu: [], memory: [] };

  function sampleHostMetrics() {
    const cur = readCpuTimesSnapshot();
    const totalDiff = cur.total - prevCpuSnap.total;
    const idleDiff = cur.idle - prevCpuSnap.idle;
    prevCpuSnap = cur;
    let cpuCoresUsed = 0;
    if (totalDiff > 0) {
      cpuCoresUsed = Math.max(0, ((totalDiff - idleDiff) / totalDiff) * cur.cores);
    } else {
      cpuCoresUsed = os.loadavg()[0] || 0;
    }
    const memUsedMi = Math.max(0, (os.totalmem() - os.freemem()) / (1024 * 1024));
    return {
      cpuCores: Number(cpuCoresUsed.toFixed(3)),
      memoryMi: Number(memUsedMi.toFixed(1)),
    };
  }

  function recordMetricsSample(cpuVal, memVal, source) {
    const now = new Date();
    const label = now.toTimeString().slice(0, 8);
    const ts = now.toISOString();
    realMetricsHistory.cpu.push({ time: label, timestamp: ts, value: Number(Number(cpuVal).toFixed(3)) });
    realMetricsHistory.memory.push({ time: label, timestamp: ts, value: Number(Number(memVal).toFixed(1)) });
    if (realMetricsHistory.cpu.length > 30) realMetricsHistory.cpu.shift();
    if (realMetricsHistory.memory.length > 30) realMetricsHistory.memory.shift();
    return {
      cpuHistory: realMetricsHistory.cpu,
      memoryHistory: realMetricsHistory.memory,
      source,
      liveMetricsAvailable: true,
    };
  }

  function ensureNs(ns) {
    if (!simState.namespaces.some((n) => n.name === ns)) {
      simState.namespaces.push({
        name: ns,
        status: 'Active',
        createdAt: nowIso(),
        labels: { 'kubernetes.io/metadata.name': ns },
      });
      pushEvent(ns, 'Normal', 'Created', `Namespace/${ns}`, `Created namespace ${ns}`);
    }
  }

  function matchNs(item, ns) {
    if (!ns || ns === 'all' || ns === '*') return true;
    return item.namespace === ns;
  }

  function mapLiveDeployment(d) {
    const c = d.spec?.template?.spec?.containers?.[0] || {};
    return {
      name: d.metadata.name,
      namespace: d.metadata.namespace,
      replicas: d.spec?.replicas ?? 0,
      ready: d.status?.readyReplicas ?? 0,
      available: d.status?.availableReplicas ?? 0,
      image: c.image || '',
      labels: d.metadata.labels || {},
      createdAt: d.metadata.creationTimestamp,
      age: formatAgeMs(d.metadata.creationTimestamp),
      restartedAt: d.spec?.template?.metadata?.annotations?.['kubectl.kubernetes.io/restartedAt'] || null,
    };
  }

  function mapLiveRs(r) {
    const c = r.spec?.template?.spec?.containers?.[0] || {};
    return {
      name: r.metadata.name,
      namespace: r.metadata.namespace,
      replicas: r.spec?.replicas ?? 0,
      ready: r.status?.readyReplicas ?? 0,
      image: c.image || '',
      labels: r.metadata.labels || {},
      createdAt: r.metadata.creationTimestamp,
      age: formatAgeMs(r.metadata.creationTimestamp),
    };
  }

  function mapLivePod(p) {
    const statuses = p.status?.containerStatuses || [];
    const initStatuses = p.status?.initContainerStatuses || [];
    const readyCount = statuses.filter((s) => s.ready).length;
    const totalCount = (p.spec?.containers || []).length;
    const restarts = statuses.reduce((sum, s) => sum + (s.restartCount || 0), 0);

    let derivedStatus = p.status?.phase || 'Unknown';
    if (p.metadata?.deletionTimestamp) {
      derivedStatus = 'Terminating';
    } else {
      for (const cs of [...initStatuses, ...statuses]) {
        if (cs.state?.waiting?.reason) {
          derivedStatus = cs.state.waiting.reason;
          break;
        }
        if (cs.state?.terminated?.reason && cs.state.terminated.exitCode !== 0) {
          derivedStatus = cs.state.terminated.reason;
          break;
        }
        if (!cs.ready && cs.lastState?.terminated?.reason && cs.restartCount > 0) {
          derivedStatus = cs.lastState.terminated.reason;
        }
      }
    }

    return {
      name: p.metadata.name,
      namespace: p.metadata.namespace,
      status: derivedStatus,
      ready: `${readyCount}/${totalCount}`,
      restarts,
      clusterIP: p.status?.podIP || '—',
      nodeName: p.spec?.nodeName || '—',
      image: p.spec?.containers?.[0]?.image || '',
      containers: (p.spec?.containers || []).map((c) => c.name),
      cpuCores: 0,
      memoryMi: 0,
      createdAt: p.metadata.creationTimestamp,
      age: formatAgeMs(p.metadata.creationTimestamp),
    };
  }

  function summarizeNodes(nodeItems) {
    const total = nodeItems.length;
    let ready = 0;
    let workerCount = 0;
    let readyWorkerCount = 0;
    for (const n of nodeItems) {
      const isReady = String(n.status || '').toLowerCase() === 'ready';
      if (isReady) ready++;
      const roles = (n.roles || []).map((r) => String(r).toLowerCase());
      const isControlPlane = roles.includes('control-plane') || roles.includes('master');
      if (!isControlPlane) {
        workerCount++;
        if (isReady) readyWorkerCount++;
      }
    }
    return {
      total,
      ready,
      workerCount,
      readyWorkerCount,
      onlyControlPlane: total <= 1 || readyWorkerCount === 0,
    };
  }

  async function getOverview(namespace = 'all') {
    await initPromise;
    if (mode === 'live') {
      const nsSeg = namespace && namespace !== 'all' ? `/namespaces/${encodeURIComponent(namespace)}` : '';
      const [nsRes, depRes, rsRes, podRes, svcRes, evRes, podMetricsRes, nodeRes] = await Promise.all([
        k8sHttpRequest(liveCfg, 'GET', '/api/v1/namespaces'),
        k8sHttpRequest(liveCfg, 'GET', `/apis/apps/v1${nsSeg}/deployments`),
        k8sHttpRequest(liveCfg, 'GET', `/apis/apps/v1${nsSeg}/replicasets`),
        k8sHttpRequest(liveCfg, 'GET', `/api/v1${nsSeg}/pods`),
        k8sHttpRequest(liveCfg, 'GET', `/api/v1${nsSeg}/services`),
        k8sHttpRequest(liveCfg, 'GET', `/api/v1${nsSeg}/events?limit=80`).catch(() => ({ items: [] })),
        k8sHttpRequest(liveCfg, 'GET', `/apis/metrics.k8s.io/v1beta1${nsSeg}/pods`).catch(() => null),
        k8sHttpRequest(liveCfg, 'GET', '/api/v1/nodes').catch(() => ({ items: [] })),
      ]);

      const mappedNodes = (nodeRes.items || []).map((n) => {
        const readyCond = n.status?.conditions?.find((c) => c.type === 'Ready');
        const roles = Object.keys(n.metadata?.labels || {})
          .filter((k) => k.startsWith('node-role.kubernetes.io/'))
          .map((k) => k.slice('node-role.kubernetes.io/'.length) || 'worker');
        return {
          name: n.metadata?.name,
          status: readyCond?.status === 'True' ? 'Ready' : 'NotReady',
          roles,
        };
      });

      const mappedPods = (podRes.items || []).map(mapLivePod);
      let metricsPayload;
      if (podMetricsRes && Array.isArray(podMetricsRes.items)) {
        const usageByPod = new Map();
        let totalPodCpu = 0;
        let totalPodMem = 0;
        for (const pm of podMetricsRes.items) {
          let cpu = 0;
          let mem = 0;
          for (const c of pm.containers || []) {
            cpu += parseK8sCpuToCores(c.usage?.cpu);
            mem += parseK8sMemToMi(c.usage?.memory);
          }
          usageByPod.set(`${pm.metadata.namespace}/${pm.metadata.name}`, {
            cpuCores: Number(cpu.toFixed(3)),
            memoryMi: Number(mem.toFixed(1)),
          });
          totalPodCpu += cpu;
          totalPodMem += mem;
        }
        for (const p of mappedPods) {
          const u = usageByPod.get(`${p.namespace}/${p.name}`);
          if (u) {
            p.cpuCores = u.cpuCores;
            p.memoryMi = u.memoryMi;
          }
        }
        metricsPayload = recordMetricsSample(totalPodCpu, totalPodMem, 'Kubernetes Metrics Server (metrics.k8s.io)');
      } else {
        const hostSample = sampleHostMetrics();
        metricsPayload = recordMetricsSample(hostSample.cpuCores, hostSample.memoryMi, 'Host System Telemetry (Real CPU & RAM)');
      }

      return {
        status: getStatus(),
        namespace,
        namespaces: (nsRes.items || []).map((n) => n.metadata.name),
        deployments: (depRes.items || []).map(mapLiveDeployment),
        replicaSets: (rsRes.items || []).map(mapLiveRs),
        pods: mappedPods,
        servicesCount: (svcRes.items || []).length,
        nodesSummary: summarizeNodes(mappedNodes),
        events: (evRes.items || []).slice(0, 80).map((e) => ({
          time: e.lastTimestamp || e.eventTime || e.metadata?.creationTimestamp,
          namespace: e.metadata?.namespace,
          type: e.type,
          reason: e.reason,
          object: `${e.involvedObject?.kind || ''}/${e.involvedObject?.name || ''}`,
          message: e.message,
        })),
        metrics: metricsPayload,
      };
    }

    const deployments = simState.deployments
      .filter((d) => matchNs(d, namespace))
      .map((d) => {
        const pods = simState.pods.filter((p) => p.namespace === d.namespace && p.deployment === d.name);
        const ready = pods.filter((p) => p.status === 'Running').length;
        return {
          ...d,
          ready,
          available: ready,
          age: formatAgeMs(d.createdAt),
        };
      });

    const replicaSets = simState.replicaSets
      .filter((r) => matchNs(r, namespace))
      .map((r) => {
        const pods = simState.pods.filter((p) => p.namespace === r.namespace && p.replicaSet === r.name);
        return {
          ...r,
          ready: pods.filter((p) => p.status === 'Running').length,
          age: formatAgeMs(r.createdAt),
        };
      });

    const pods = simState.pods
      .filter((p) => matchNs(p, namespace))
      .map((p) => ({
        name: p.name,
        namespace: p.namespace,
        deployment: p.deployment,
        replicaSet: p.replicaSet,
        status: p.status,
        ready: p.ready,
        restarts: p.restarts,
        clusterIP: p.clusterIP,
        nodeName: p.nodeName,
        image: p.image,
        containers: p.containers,
        cpuCores: Number((p.cpuCores + (Math.random() - 0.5) * 0.004).toFixed(3)),
        memoryMi: Number((p.memoryMi + (Math.random() - 0.5) * 1.2).toFixed(1)),
        createdAt: p.createdAt,
        age: formatAgeMs(p.createdAt),
      }));

    const hostSample = sampleHostMetrics();

    return {
      status: getStatus(),
      namespace,
      namespaces: simState.namespaces.map((n) => n.name),
      deployments,
      replicaSets,
      pods,
      servicesCount: simState.services.filter((s) => matchNs(s, namespace)).length,
      nodesSummary: summarizeNodes(simState.nodes),
      events: simState.events.filter((e) => matchNs(e, namespace)).slice(0, 80),
      metrics: recordMetricsSample(hostSample.cpuCores, hostSample.memoryMi, 'Host System Telemetry (Real CPU & RAM)'),
    };
  }

  async function listResources(kind, namespace = 'all') {
    await initPromise;
    const k = String(kind).toLowerCase();

    if (mode === 'live') {
      const nsSeg = namespace && namespace !== 'all' ? `/namespaces/${encodeURIComponent(namespace)}` : '';
      const map = {
        namespaces: '/api/v1/namespaces',
        nodes: '/api/v1/nodes',
        persistentvolumes: '/api/v1/persistentvolumes',
        deployments: `/apis/apps/v1${nsSeg}/deployments`,
        replicasets: `/apis/apps/v1${nsSeg}/replicasets`,
        jobs: `/apis/batch/v1${nsSeg}/jobs`,
        pods: `/api/v1${nsSeg}/pods`,
        services: `/api/v1${nsSeg}/services`,
        ingresses: `/apis/networking.k8s.io/v1${nsSeg}/ingresses`,
        persistentvolumeclaims: `/api/v1${nsSeg}/persistentvolumeclaims`,
        configmaps: `/api/v1${nsSeg}/configmaps`,
        secrets: `/api/v1${nsSeg}/secrets`,
      };
      if (!map[k]) throw Object.assign(new Error(`Unsupported resource kind: ${kind}`), { statusCode: 400 });
      const res = await k8sHttpRequest(liveCfg, 'GET', map[k]);
      return (res.items || []).map((item) => {
        if (k === 'deployments') return mapLiveDeployment(item);
        if (k === 'replicasets') return mapLiveRs(item);
        if (k === 'pods') return mapLivePod(item);
        if (k === 'secrets') {
          const keys = Object.keys(item.data || {});
          return {
            name: item.metadata.name,
            namespace: item.metadata.namespace,
            type: item.type,
            keys,
            age: formatAgeMs(item.metadata.creationTimestamp),
          };
        }
        return {
          name: item.metadata.name,
          namespace: item.metadata.namespace || '',
          type: item.spec?.type || item.spec?.ingressClassName || item.status?.phase || '',
          clusterIP: item.spec?.clusterIP || '',
          ports: item.spec?.ports || [],
          hosts: (item.spec?.rules || []).map((r) => r.host).filter(Boolean),
          capacity: item.spec?.capacity?.storage || item.status?.capacity?.storage || '',
          accessModes: item.spec?.accessModes || [],
          status:
            k === 'nodes'
              ? item.status?.conditions?.find((c) => c.type === 'Ready')?.status === 'True'
                ? 'Ready'
                : 'NotReady'
              : item.status?.phase ||
                (item.status?.conditions?.find((c) => c.type === 'Ready')?.status === 'True' ? 'Ready' : 'Active'),
          roles:
            k === 'nodes'
              ? Object.keys(item.metadata?.labels || {})
                  .filter((lbl) => lbl.startsWith('node-role.kubernetes.io/'))
                  .map((lbl) => lbl.slice('node-role.kubernetes.io/'.length) || 'worker')
              : undefined,
          version: item.status?.nodeInfo?.kubeletVersion || '',
          os: item.status?.nodeInfo?.osImage || '',
          internalIP: (item.status?.addresses || []).find((a) => a.type === 'InternalIP')?.address || '',
          cpuCapacity: item.status?.capacity?.cpu || '',
          memoryCapacity: item.status?.capacity?.memory || '',
          data: k === 'configmaps' ? item.data || {} : undefined,
          keys: k === 'configmaps' ? Object.keys(item.data || {}) : undefined,
          storageClass: item.spec?.storageClassName || '',
          volume: item.spec?.volumeName || '',
          claim: item.spec?.claimRef ? `${item.spec.claimRef.namespace}/${item.spec.claimRef.name}` : '',
          reclaimPolicy: item.spec?.persistentVolumeReclaimPolicy || '',
          completions: k === 'jobs' ? `${item.status?.succeeded || 0}/${item.spec?.completions || 1}` : undefined,
          labels: item.metadata.labels || {},
          age: formatAgeMs(item.metadata.creationTimestamp),
        };
      });
    }

    const tables = {
      namespaces: () => simState.namespaces.map((x) => ({ ...x, age: formatAgeMs(x.createdAt) })),
      nodes: () => simState.nodes.map((x) => ({ ...x, age: formatAgeMs(x.createdAt) })),
      persistentvolumes: () => simState.persistentVolumes.map((x) => ({ ...x, age: formatAgeMs(x.createdAt) })),
      deployments: () =>
        simState.deployments.filter((x) => matchNs(x, namespace)).map((d) => {
          const ready = simState.pods.filter((p) => p.namespace === d.namespace && p.deployment === d.name && p.status === 'Running').length;
          return { ...d, ready, available: ready, age: formatAgeMs(d.createdAt) };
        }),
      replicasets: () =>
        simState.replicaSets.filter((x) => matchNs(x, namespace)).map((r) => {
          const ready = simState.pods.filter((p) => p.namespace === r.namespace && p.replicaSet === r.name && p.status === 'Running').length;
          return { ...r, ready, age: formatAgeMs(r.createdAt) };
        }),
      jobs: () => simState.jobs.filter((x) => matchNs(x, namespace)).map((x) => ({ ...x, age: formatAgeMs(x.createdAt) })),
      pods: () =>
        simState.pods.filter((x) => matchNs(x, namespace)).map((p) => ({
          ...p,
          logs: undefined,
          age: formatAgeMs(p.createdAt),
        })),
      services: () => simState.services.filter((x) => matchNs(x, namespace)).map((x) => ({ ...x, age: formatAgeMs(x.createdAt) })),
      ingresses: () => simState.ingresses.filter((x) => matchNs(x, namespace)).map((x) => ({ ...x, age: formatAgeMs(x.createdAt) })),
      persistentvolumeclaims: () => simState.pvcs.filter((x) => matchNs(x, namespace)).map((x) => ({ ...x, age: formatAgeMs(x.createdAt) })),
      configmaps: () =>
        simState.configMaps.filter((x) => matchNs(x, namespace)).map((x) => ({
          ...x,
          keys: Object.keys(x.data || {}),
          age: formatAgeMs(x.createdAt),
        })),
      secrets: () =>
        simState.secrets.filter((x) => matchNs(x, namespace)).map((x) => ({
          name: x.name,
          namespace: x.namespace,
          type: x.type,
          keys: x.keys || Object.keys(x.data || {}),
          age: formatAgeMs(x.createdAt),
        })),
    };

    if (!tables[k]) throw Object.assign(new Error(`Unsupported resource kind: ${kind}`), { statusCode: 400 });
    return tables[k]();
  }

  function simDeployManifest(doc, defaultNs = 'default') {
    const kind = doc.kind;
    const name = doc.metadata?.name;
    const ns = doc.metadata?.namespace || defaultNs || 'default';
    if (!kind || !name) {
      throw Object.assign(new Error('Every YAML document must include kind and metadata.name'), { statusCode: 400 });
    }
    if (!validK8sName(name)) {
      throw Object.assign(new Error(`Invalid Kubernetes name "${name}"`), { statusCode: 400 });
    }

    if (kind === 'Namespace') {
      ensureNs(name);
      return { kind, name, namespace: name, action: 'applied' };
    }
    ensureNs(ns);

    if (kind === 'Deployment') {
      const c = doc.spec?.template?.spec?.containers?.[0] || {};
      const replicas = Math.max(0, Number(doc.spec?.replicas ?? 1));
      const image = c.image || 'nginx:alpine';
      const port = c.ports?.[0]?.containerPort || 8080;
      const env = {};
      for (const e of c.env || []) {
        if (e?.name) env[e.name] = String(e.value ?? '');
      }
      const labels = { app: name, ...(doc.metadata?.labels || {}) };
      const existing = simState.deployments.find((d) => d.namespace === ns && d.name === name);
      const rev = existing ? existing.revision + 1 : 1;
      const restartedAt = doc.spec?.template?.metadata?.annotations?.['kubectl.kubernetes.io/restartedAt'] || null;

      if (existing) {
        Object.assign(existing, {
          replicas,
          image,
          port,
          labels,
          env,
          resources: c.resources || existing.resources,
          annotations: doc.metadata?.annotations || {},
          revision: rev,
          restartedAt,
        });
      } else {
        simState.deployments.unshift({
          name,
          namespace: ns,
          replicas,
          image,
          port,
          labels,
          env,
          resources: c.resources || { requests: { cpu: '50m', memory: '64Mi' }, limits: { cpu: '250m', memory: '256Mi' } },
          annotations: doc.metadata?.annotations || {},
          createdAt: nowIso(),
          revision: rev,
          restartedAt,
          probePath: c.readinessProbe?.httpGet?.path || '/',
          nonRoot: Boolean(doc.spec?.template?.spec?.securityContext?.runAsNonRoot),
          pvcName: null,
        });
      }

      // Create new ReplicaSet hash and replace/scale pods
      const hash = hashStr(`${name}:${rev}:${image}:${restartedAt || ''}:${Date.now()}`);
      for (const rs of simState.replicaSets.filter((r) => r.namespace === ns && r.deployment === name)) {
        rs.replicas = 0;
        rs.ready = 0;
      }
      simState.pods = simState.pods.filter((p) => !(p.namespace === ns && p.deployment === name));

      simState.replicaSets.unshift({
        name: `${name}-${hash}`,
        namespace: ns,
        deployment: name,
        replicas,
        ready: replicas,
        hash,
        image,
        labels: { ...labels, 'pod-template-hash': hash },
        createdAt: nowIso(),
      });

      const nodeNames = simState.nodes.map((n) => n.name);
      for (let i = 0; i < replicas; i++) {
        const ip = `10.0.${Math.floor(Math.random() * 4)}.${10 + Math.floor(Math.random() * 230)}`;
        simState.pods.unshift(
          makeSimPod(name, ns, hash, image, ip, Number((0.008 + Math.random() * 0.025).toFixed(3)), Number((20 + Math.random() * 32).toFixed(1)), nowIso(), nodeNames[i % nodeNames.length])
        );
      }

      pushEvent(ns, 'Normal', existing ? 'Updated' : 'Created', `Deployment/${name}`, `${existing ? 'Updated' : 'Created'} deployment ${name} (${replicas} replicas, ${image})`);
      return { kind, name, namespace: ns, action: existing ? 'updated' : 'created' };
    }

    if (kind === 'Service') {
      const existing = simState.services.find((s) => s.namespace === ns && s.name === name);
      const svcObj = {
        name,
        namespace: ns,
        type: doc.spec?.type || 'ClusterIP',
        clusterIP: existing?.clusterIP || `10.96.${Math.floor(Math.random() * 200) + 10}.${Math.floor(Math.random() * 230) + 10}`,
        ports: doc.spec?.ports || [{ name: 'http', port: 80, targetPort: 8080, protocol: 'TCP' }],
        selector: doc.spec?.selector || { app: name },
        createdAt: existing?.createdAt || nowIso(),
      };
      if (existing) Object.assign(existing, svcObj);
      else simState.services.unshift(svcObj);
      pushEvent(ns, 'Normal', 'Applied', `Service/${name}`, `Service ${name} (${svcObj.type}) configured on ${svcObj.clusterIP}`);
      return { kind, name, namespace: ns, action: existing ? 'updated' : 'created' };
    }

    if (kind === 'Ingress') {
      const rule = doc.spec?.rules?.[0];
      const backend = rule?.http?.paths?.[0]?.backend?.service || {};
      const existing = simState.ingresses.find((i) => i.namespace === ns && i.name === name);
      const ingObj = {
        name,
        namespace: ns,
        className: doc.spec?.ingressClassName || 'nginx',
        hosts: (doc.spec?.rules || []).map((r) => r.host).filter(Boolean),
        service: backend.name || name,
        port: backend.port?.number || 80,
        createdAt: existing?.createdAt || nowIso(),
      };
      if (existing) Object.assign(existing, ingObj);
      else simState.ingresses.unshift(ingObj);
      pushEvent(ns, 'Normal', 'Applied', `Ingress/${name}`, `Ingress ${name} routing ${ingObj.hosts.join(', ')}`);
      return { kind, name, namespace: ns, action: existing ? 'updated' : 'created' };
    }

    if (kind === 'ConfigMap') {
      const existing = simState.configMaps.find((c) => c.namespace === ns && c.name === name);
      const cmObj = { name, namespace: ns, data: doc.data || {}, createdAt: existing?.createdAt || nowIso() };
      if (existing) Object.assign(existing, cmObj);
      else simState.configMaps.unshift(cmObj);
      pushEvent(ns, 'Normal', 'Applied', `ConfigMap/${name}`, `ConfigMap ${name} saved (${Object.keys(cmObj.data).length} keys)`);
      return { kind, name, namespace: ns, action: existing ? 'updated' : 'created' };
    }

    if (kind === 'Secret') {
      const existing = simState.secrets.find((s) => s.namespace === ns && s.name === name);
      const rawData = doc.data || doc.stringData || {};
      const keys = Object.keys(rawData);
      const masked = Object.fromEntries(keys.map((k) => [k, 'REDACTED']));
      const secObj = { name, namespace: ns, type: doc.type || 'Opaque', keys, data: masked, createdAt: existing?.createdAt || nowIso() };
      if (existing) Object.assign(existing, secObj);
      else simState.secrets.unshift(secObj);
      pushEvent(ns, 'Normal', 'Applied', `Secret/${name}`, `Secret ${name} saved (${keys.length} keys)`);
      return { kind, name, namespace: ns, action: existing ? 'updated' : 'created' };
    }

    if (kind === 'PersistentVolumeClaim') {
      const existing = simState.pvcs.find((p) => p.namespace === ns && p.name === name);
      const pvcObj = {
        name,
        namespace: ns,
        status: 'Bound',
        volume: existing?.volume || `pv-${name}-${randSuffix(4)}`,
        capacity: doc.spec?.resources?.requests?.storage || '1Gi',
        accessModes: doc.spec?.accessModes || ['ReadWriteOnce'],
        storageClass: doc.spec?.storageClassName || 'local-path',
        createdAt: existing?.createdAt || nowIso(),
      };
      if (existing) Object.assign(existing, pvcObj);
      else simState.pvcs.unshift(pvcObj);
      pushEvent(ns, 'Normal', 'ProvisioningSucceeded', `PVC/${name}`, `Bound ${pvcObj.capacity} claim`);
      return { kind, name, namespace: ns, action: existing ? 'updated' : 'created' };
    }

    if (kind === 'Job') {
      const c = doc.spec?.template?.spec?.containers?.[0] || {};
      simState.jobs.unshift({
        name,
        namespace: ns,
        completions: '1/1',
        duration: '5s',
        status: 'Succeeded',
        image: c.image || 'busybox:1.36',
        createdAt: nowIso(),
      });
      pushEvent(ns, 'Normal', 'Completed', `Job/${name}`, `Job ${name} completed`);
      return { kind, name, namespace: ns, action: 'created' };
    }

    if (kind === 'Pod') {
      const c = doc.spec?.containers?.[0] || {};
      const image = c.image || 'nginx:alpine';
      const existing = simState.pods.find((p) => p.namespace === ns && p.name === name);
      const ip = existing?.clusterIP || `10.0.${Math.floor(Math.random() * 4)}.${10 + Math.floor(Math.random() * 230)}`;
      const nodeNames = simState.nodes.map((n) => n.name);
      const podObj = {
        name,
        namespace: ns,
        deployment: doc.metadata?.labels?.app || name,
        replicaSet: 'standalone',
        status: 'Running',
        phase: 'Running',
        ready: '1/1',
        restarts: existing?.restarts || 0,
        clusterIP: ip,
        nodeName: existing?.nodeName || nodeNames[0] || 'homelab-node-01',
        image,
        cpuCores: existing?.cpuCores || Number((0.008 + Math.random() * 0.02).toFixed(3)),
        memoryMi: existing?.memoryMi || Number((18 + Math.random() * 24).toFixed(1)),
        createdAt: existing?.createdAt || nowIso(),
        containers: (doc.spec?.containers || []).map((x) => x.name).filter(Boolean),
        logs: existing?.logs || [
          `${nowIso()} [INFO] Starting standalone pod ${name} (${image})`,
          `${nowIso()} [INFO] Pod ${name} running on ${nodeNames[0] || 'homelab-node-01'} (IP ${ip})`,
        ],
      };
      if (!podObj.containers.length) podObj.containers = [c.name || name];
      if (existing) Object.assign(existing, podObj);
      else simState.pods.unshift(podObj);
      pushEvent(ns, 'Normal', existing ? 'Updated' : 'Created', `Pod/${name}`, `${existing ? 'Updated' : 'Created'} standalone pod ${name} (${image})`);
      return { kind, name, namespace: ns, action: existing ? 'updated' : 'created' };
    }

    if (kind === 'PersistentVolume') {
      const existing = simState.persistentVolumes.find((p) => p.name === name);
      const pvObj = {
        name,
        capacity: doc.spec?.capacity?.storage || '5Gi',
        accessModes: doc.spec?.accessModes || ['ReadWriteOnce'],
        reclaimPolicy: doc.spec?.persistentVolumeReclaimPolicy || 'Retain',
        status: existing?.status || 'Available',
        claim: existing?.claim || '—',
        storageClass: doc.spec?.storageClassName || 'local-path',
        createdAt: existing?.createdAt || nowIso(),
      };
      if (existing) Object.assign(existing, pvObj);
      else simState.persistentVolumes.unshift(pvObj);
      pushEvent('cluster', 'Normal', existing ? 'Updated' : 'Created', `PersistentVolume/${name}`, `${existing ? 'Updated' : 'Created'} PV ${name} (${pvObj.capacity})`);
      return { kind, name, namespace: '', action: existing ? 'updated' : 'created' };
    }

    if (kind === 'ReplicaSet') {
      const c = doc.spec?.template?.spec?.containers?.[0] || {};
      const replicas = Math.max(0, Number(doc.spec?.replicas ?? 1));
      const image = c.image || 'nginx:alpine';
      const labels = doc.metadata?.labels || { app: name };
      const existing = simState.replicaSets.find((r) => r.namespace === ns && r.name === name);
      if (existing) {
        Object.assign(existing, { replicas, ready: replicas, image, labels });
      } else {
        simState.replicaSets.unshift({
          name,
          namespace: ns,
          deployment: name,
          replicas,
          ready: replicas,
          hash: hashStr(name),
          image,
          labels,
          createdAt: nowIso(),
        });
      }
      simState.pods = simState.pods.filter((p) => !(p.namespace === ns && p.replicaSet === name));
      const nodeNames = simState.nodes.map((n) => n.name);
      for (let i = 0; i < replicas; i++) {
        const ip = `10.0.${Math.floor(Math.random() * 4)}.${10 + Math.floor(Math.random() * 230)}`;
        const pod = makeSimPod(name, ns, hashStr(name), image, ip, 0.012, 22.4, nowIso(), nodeNames[i % nodeNames.length]);
        pod.replicaSet = name;
        simState.pods.unshift(pod);
      }
      pushEvent(ns, 'Normal', existing ? 'Updated' : 'Created', `ReplicaSet/${name}`, `${existing ? 'Updated' : 'Created'} ReplicaSet ${name} (${replicas} replicas)`);
      return { kind, name, namespace: ns, action: existing ? 'updated' : 'created' };
    }

    throw Object.assign(new Error(`Kind "${kind}" is not supported yet in simulation mode`), { statusCode: 400 });
  }

  function cleanLiveManifestForApply(rawDoc) {
    const doc = JSON.parse(JSON.stringify(rawDoc));
    delete doc.status;
    if (doc.metadata && typeof doc.metadata === 'object') {
      delete doc.metadata.managedFields;
      delete doc.metadata.uid;
      delete doc.metadata.resourceVersion;
      delete doc.metadata.creationTimestamp;
      delete doc.metadata.generation;
      delete doc.metadata.selfLink;
    }
    return doc;
  }

  async function replaceLiveResource(routes, doc) {
    await k8sHttpRequest(liveCfg, 'DELETE', `${routes.item}?propagationPolicy=Background`, {
      apiVersion: 'v1',
      kind: 'DeleteOptions',
      gracePeriodSeconds: 0,
    }).catch((err) => {
      if (err.statusCode !== 404) throw err;
    });
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
      try {
        await k8sHttpRequest(liveCfg, 'GET', routes.item);
        await new Promise((r) => setTimeout(r, 350));
      } catch (err) {
        if (err.statusCode === 404) break;
        throw err;
      }
    }
    await k8sHttpRequest(liveCfg, 'POST', routes.list, doc);
  }

  async function applySingleLiveDoc(rawDoc, defaultNs = 'default') {
    const doc = cleanLiveManifestForApply(rawDoc);
    const kind = doc.kind;
    const name = doc.metadata?.name;
    const ns = doc.metadata?.namespace || defaultNs || 'default';
    if (!kind || !name) {
      throw Object.assign(new Error('Every YAML document must include kind and metadata.name'), { statusCode: 400 });
    }
    const routeTable = {
      Namespace: { list: '/api/v1/namespaces', item: `/api/v1/namespaces/${name}` },
      Pod: { list: `/api/v1/namespaces/${ns}/pods`, item: `/api/v1/namespaces/${ns}/pods/${name}` },
      Deployment: { list: `/apis/apps/v1/namespaces/${ns}/deployments`, item: `/apis/apps/v1/namespaces/${ns}/deployments/${name}` },
      ReplicaSet: { list: `/apis/apps/v1/namespaces/${ns}/replicasets`, item: `/apis/apps/v1/namespaces/${ns}/replicasets/${name}` },
      Service: { list: `/api/v1/namespaces/${ns}/services`, item: `/api/v1/namespaces/${ns}/services/${name}` },
      Ingress: { list: `/apis/networking.k8s.io/v1/namespaces/${ns}/ingresses`, item: `/apis/networking.k8s.io/v1/namespaces/${ns}/ingresses/${name}` },
      ConfigMap: { list: `/api/v1/namespaces/${ns}/configmaps`, item: `/api/v1/namespaces/${ns}/configmaps/${name}` },
      Secret: { list: `/api/v1/namespaces/${ns}/secrets`, item: `/api/v1/namespaces/${ns}/secrets/${name}` },
      PersistentVolumeClaim: { list: `/api/v1/namespaces/${ns}/persistentvolumeclaims`, item: `/api/v1/namespaces/${ns}/persistentvolumeclaims/${name}` },
      PersistentVolume: { list: '/api/v1/persistentvolumes', item: `/api/v1/persistentvolumes/${name}` },
      Job: { list: `/apis/batch/v1/namespaces/${ns}/jobs`, item: `/apis/batch/v1/namespaces/${ns}/jobs/${name}` },
    };
    const routes = routeTable[kind];
    if (!routes) {
      throw Object.assign(new Error(`Unsupported Kubernetes kind "${kind}"`), { statusCode: 400 });
    }
    try {
      await k8sHttpRequest(liveCfg, 'POST', routes.list, doc);
      return { kind, name, namespace: ns, action: 'created' };
    } catch (err) {
      if (err.statusCode === 409) {
        if (kind === 'Pod' || kind === 'Job') {
          await replaceLiveResource(routes, doc);
          return { kind, name, namespace: ns, action: 'replaced' };
        }
        try {
          await k8sHttpRequest(liveCfg, 'PATCH', routes.item, doc, 'application/merge-patch+json');
          return { kind, name, namespace: ns, action: 'updated' };
        } catch (patchErr) {
          if (patchErr.statusCode === 422) {
            await replaceLiveResource(routes, doc);
            return { kind, name, namespace: ns, action: 'replaced' };
          }
          throw patchErr;
        }
      }
      throw err;
    }
  }

  async function applyYaml(yamlText, defaultNs = 'default') {
    await initPromise;
    const docs = parseYamlDocuments(yamlText);
    if (!docs.length) {
      throw Object.assign(new Error('No valid YAML documents found'), { statusCode: 400 });
    }
    const results = [];
    for (const doc of docs) {
      if (mode === 'live') {
        results.push(await applySingleLiveDoc(doc, defaultNs));
      } else {
        results.push(simDeployManifest(doc, defaultNs));
      }
    }
    if (mode === 'simulation') saveSim();
    return { mode, applied: results };
  }

  async function deployApp(input) {
    await initPromise;
    const name = String(input.name || '').trim().toLowerCase();
    if (!validK8sName(name)) {
      throw Object.assign(new Error('App name must be lowercase DNS label (a-z, 0-9, hyphens, max 63 chars).'), { statusCode: 400 });
    }
    const namespace = String(input.namespace || 'default').trim().toLowerCase();
    if (!validK8sName(namespace)) {
      throw Object.assign(new Error('Invalid namespace name.'), { statusCode: 400 });
    }
    const image = String(input.image || '').trim();
    if (!image) throw Object.assign(new Error('Container image is required.'), { statusCode: 400 });

    const env = {};
    if (typeof input.env === 'string') {
      for (const line of input.env.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#') || !trimmed.includes('=')) continue;
        const i = trimmed.indexOf('=');
        env[trimmed.slice(0, i).trim()] = trimmed.slice(i + 1).trim();
      }
    } else if (input.env && typeof input.env === 'object') {
      Object.assign(env, input.env);
    }

    const spec = {
      name,
      namespace,
      image,
      replicas: Math.min(50, Math.max(0, Number(input.replicas ?? 1))),
      port: Math.min(65535, Math.max(1, Number(input.port ?? 8080))),
      servicePort: Math.min(65535, Math.max(1, Number(input.servicePort ?? input.port ?? 8080))),
      serviceType: ['ClusterIP', 'NodePort', 'LoadBalancer'].includes(input.serviceType) ? input.serviceType : 'ClusterIP',
      cpuReq: input.cpuReq || '50m',
      cpuLim: input.cpuLim || '250m',
      memReq: input.memReq || '64Mi',
      memLim: input.memLim || '256Mi',
      probePath: input.probePath || '',
      nonRoot: input.nonRoot !== false,
      ingressHost: String(input.ingressHost || '').trim(),
      env,
    };

    const manifests = [buildDeploymentManifest(spec)];
    if (input.createService !== false) {
      manifests.push(buildServiceManifest(spec));
    }
    if (spec.ingressHost) {
      manifests.push(buildIngressManifest(spec));
    }

    const yamlText = manifests.map((m) => toYaml(m)).join('\n---\n');
    const result = await applyYaml(yamlText, namespace);
    return { ...result, yaml: yamlText };
  }

  async function scaleDeployment(namespace, name, replicas) {
    await initPromise;
    const count = Math.min(50, Math.max(0, Number(replicas)));
    if (Number.isNaN(count)) {
      throw Object.assign(new Error('Replicas must be a number between 0 and 50.'), { statusCode: 400 });
    }
    if (mode === 'live') {
      await k8sHttpRequest(
        liveCfg,
        'PATCH',
        `/apis/apps/v1/namespaces/${encodeURIComponent(namespace)}/deployments/${encodeURIComponent(name)}/scale`,
        { spec: { replicas: count } },
        'application/merge-patch+json'
      );
      return { namespace, name, replicas: count, mode };
    }

    const dep = simState.deployments.find((d) => d.namespace === namespace && d.name === name);
    if (!dep) throw Object.assign(new Error(`Deployment ${namespace}/${name} not found`), { statusCode: 404 });
    dep.replicas = count;
    const rs = simState.replicaSets.find((r) => r.namespace === namespace && r.deployment === name);
    const activeRs = rs || simState.replicaSets[0];
    if (activeRs) activeRs.replicas = count;

    const currentPods = simState.pods.filter((p) => p.namespace === namespace && p.deployment === name);
    if (count > currentPods.length) {
      const nodeNames = simState.nodes.map((n) => n.name);
      for (let i = currentPods.length; i < count; i++) {
        const ip = `10.0.${Math.floor(Math.random() * 4)}.${10 + Math.floor(Math.random() * 230)}`;
        simState.pods.unshift(
          makeSimPod(name, namespace, activeRs?.hash || hashStr(name), dep.image, ip, Number((0.008 + Math.random() * 0.025).toFixed(3)), Number((20 + Math.random() * 28).toFixed(1)), nowIso(), nodeNames[i % nodeNames.length])
        );
      }
    } else if (count < currentPods.length) {
      const toRemove = new Set(currentPods.slice(0, currentPods.length - count).map((p) => p.name));
      simState.pods = simState.pods.filter((p) => !toRemove.has(p.name));
    }
    pushEvent(namespace, 'Normal', 'ScalingReplicaSet', `Deployment/${name}`, `Scaled deployment ${name} to ${count} replica(s)`);
    saveSim();
    return { namespace, name, replicas: count, mode };
  }

  async function restartDeployment(namespace, name) {
    await initPromise;
    const ts = nowIso();
    if (mode === 'live') {
      await k8sHttpRequest(
        liveCfg,
        'PATCH',
        `/apis/apps/v1/namespaces/${encodeURIComponent(namespace)}/deployments/${encodeURIComponent(name)}`,
        {
          spec: {
            template: {
              metadata: {
                annotations: { 'kubectl.kubernetes.io/restartedAt': ts },
              },
            },
          },
        },
        'application/strategic-merge-patch+json'
      );
      return { namespace, name, restartedAt: ts, mode };
    }

    const dep = simState.deployments.find((d) => d.namespace === namespace && d.name === name);
    if (!dep) throw Object.assign(new Error(`Deployment ${namespace}/${name} not found`), { statusCode: 404 });
    dep.restartedAt = ts;
    dep.revision += 1;

    const hash = hashStr(`${name}:${dep.revision}:${ts}`);
    for (const rs of simState.replicaSets.filter((r) => r.namespace === namespace && r.deployment === name)) {
      rs.replicas = 0;
      rs.ready = 0;
    }
    simState.pods = simState.pods.filter((p) => !(p.namespace === namespace && p.deployment === name));

    simState.replicaSets.unshift({
      name: `${name}-${hash}`,
      namespace,
      deployment: name,
      replicas: dep.replicas,
      ready: dep.replicas,
      hash,
      image: dep.image,
      labels: { ...dep.labels, 'pod-template-hash': hash },
      createdAt: ts,
    });

    const nodeNames = simState.nodes.map((n) => n.name);
    for (let i = 0; i < dep.replicas; i++) {
      const ip = `10.0.${Math.floor(Math.random() * 4)}.${10 + Math.floor(Math.random() * 230)}`;
      simState.pods.unshift(
        makeSimPod(name, namespace, hash, dep.image, ip, Number((0.008 + Math.random() * 0.025).toFixed(3)), Number((20 + Math.random() * 28).toFixed(1)), ts, nodeNames[i % nodeNames.length])
      );
    }

    pushEvent(namespace, 'Normal', 'RolloutRestart', `Deployment/${name}`, `Triggered rolling restart (revision ${dep.revision})`);
    saveSim();
    return { namespace, name, restartedAt: ts, revision: dep.revision, mode };
  }

  async function getPodLogs(namespace, podName, { tailLines = 100, timestamps = true, container = '' } = {}) {
    await initPromise;
    const tail = Math.min(1000, Math.max(10, Number(tailLines) || 100));
    if (mode === 'live') {
      const qs = new URLSearchParams({ tailLines: String(tail), timestamps: String(Boolean(timestamps)) });
      if (container) qs.set('container', container);
      const logs = await k8sHttpRequest(
        liveCfg,
        'GET',
        `/api/v1/namespaces/${encodeURIComponent(namespace)}/pods/${encodeURIComponent(podName)}/log?${qs.toString()}`
      );
      return { namespace, pod: podName, container, logs: String(logs || '') };
    }

    const pod = simState.pods.find((p) => p.namespace === namespace && p.name === podName);
    if (!pod) throw Object.assign(new Error(`Pod ${namespace}/${podName} not found`), { statusCode: 404 });
    const extra = [
      `${nowIso()} [INFO] GET /healthz 200 1.2ms`,
      `${nowIso()} [INFO] GET /readyz 200 0.8ms`,
      `${nowIso()} [INFO] Heartbeat ok (cpu=${pod.cpuCores}c mem=${pod.memoryMi}Mi)`,
    ];
    const lines = [...(pod.logs || []), ...extra].slice(-tail);
    const formatted = timestamps
      ? lines.join('\n')
      : lines.map((l) => l.replace(/^\d{4}-\d{2}-\d{2}T\S+\s+/, '')).join('\n');
    return { namespace, pod: podName, container: container || pod.containers[0], logs: formatted };
  }

  async function scaleReplicaSet(namespace, name, replicas) {
    await initPromise;
    const count = Math.max(0, Math.min(20, Number(replicas)));
    if (Number.isNaN(count)) {
      throw Object.assign(new Error('Replicas must be a number (0-20)'), { statusCode: 400 });
    }
    if (mode === 'live') {
      try {
        await k8sHttpRequest(
          liveCfg,
          'PATCH',
          `/apis/apps/v1/namespaces/${encodeURIComponent(namespace)}/replicasets/${encodeURIComponent(name)}/scale`,
          { spec: { replicas: count } },
          'application/merge-patch+json'
        );
      } catch (err) {
        if (err.statusCode === 404 || err.statusCode === 405) {
          await k8sHttpRequest(
            liveCfg,
            'PATCH',
            `/apis/apps/v1/namespaces/${encodeURIComponent(namespace)}/replicasets/${encodeURIComponent(name)}`,
            { spec: { replicas: count } },
            'application/merge-patch+json'
          );
        } else {
          throw err;
        }
      }
      return { namespace, name, replicas: count, mode };
    }

    const rs = simState.replicaSets.find((r) => r.namespace === namespace && r.name === name);
    if (!rs) throw Object.assign(new Error(`ReplicaSet ${namespace}/${name} not found`), { statusCode: 404 });
    rs.replicas = count;
    rs.ready = count;

    const currentPods = simState.pods.filter(
      (p) => p.namespace === namespace && (p.replicaSet === name || p.name.startsWith(`${name}-`))
    );
    if (count > currentPods.length) {
      const nodeNames = simState.nodes.map((n) => n.name);
      const baseName = rs.deployment || name;
      for (let i = currentPods.length; i < count; i++) {
        const ip = `10.0.${Math.floor(Math.random() * 4)}.${10 + Math.floor(Math.random() * 230)}`;
        const pod = makeSimPod(
          baseName,
          namespace,
          rs.hash || hashStr(name),
          rs.image || 'nginx:1.27-alpine',
          ip,
          Number((0.008 + Math.random() * 0.025).toFixed(3)),
          Number((20 + Math.random() * 28).toFixed(1)),
          nowIso(),
          nodeNames[i % nodeNames.length]
        );
        pod.replicaSet = name;
        simState.pods.unshift(pod);
      }
    } else if (count < currentPods.length) {
      const toRemove = new Set(currentPods.slice(0, currentPods.length - count).map((p) => p.name));
      simState.pods = simState.pods.filter((p) => !toRemove.has(p.name));
    }
    pushEvent(namespace, 'Normal', 'ScalingReplicaSet', `ReplicaSet/${name}`, `Scaled replica set ${name} to ${count} replica(s)`);
    saveSim();
    return { namespace, name, replicas: count, mode };
  }

  async function restartReplicaSet(namespace, name) {
    await initPromise;
    const ts = nowIso();
    if (mode === 'live') {
      await k8sHttpRequest(
        liveCfg,
        'PATCH',
        `/apis/apps/v1/namespaces/${encodeURIComponent(namespace)}/replicasets/${encodeURIComponent(name)}`,
        {
          spec: {
            template: {
              metadata: {
                annotations: { 'kubectl.kubernetes.io/restartedAt': ts },
              },
            },
          },
        },
        'application/strategic-merge-patch+json'
      );
      return { namespace, name, restartedAt: ts, mode };
    }

    const rs = simState.replicaSets.find((r) => r.namespace === namespace && r.name === name);
    if (!rs) throw Object.assign(new Error(`ReplicaSet ${namespace}/${name} not found`), { statusCode: 404 });
    rs.createdAt = ts;
    simState.pods = simState.pods.filter(
      (p) => !(p.namespace === namespace && (p.replicaSet === name || p.name.startsWith(`${name}-`)))
    );
    const nodeNames = simState.nodes.map((n) => n.name);
    const baseName = rs.deployment || name;
    for (let i = 0; i < (rs.replicas || 0); i++) {
      const ip = `10.0.${Math.floor(Math.random() * 4)}.${10 + Math.floor(Math.random() * 230)}`;
      const pod = makeSimPod(
        baseName,
        namespace,
        rs.hash || hashStr(name),
        rs.image || 'nginx:1.27-alpine',
        ip,
        Number((0.008 + Math.random() * 0.025).toFixed(3)),
        Number((20 + Math.random() * 28).toFixed(1)),
        ts,
        nodeNames[i % nodeNames.length]
      );
      pod.replicaSet = name;
      simState.pods.unshift(pod);
    }
    pushEvent(namespace, 'Normal', 'RolloutRestart', `ReplicaSet/${name}`, `Triggered restart for ReplicaSet/${name}`);
    saveSim();
    return { namespace, name, restartedAt: ts, mode };
  }

  async function getWorkloadLogs(kind, namespace, name, opts = {}) {
    await initPromise;
    const k = String(kind).toLowerCase();
    if (mode === 'live') {
      const data = await k8sHttpRequest(
        liveCfg,
        'GET',
        `/api/v1/namespaces/${encodeURIComponent(namespace)}/pods`
      );
      const pods = data?.items || [];
      const matching = pods.filter((p) => {
        const pName = p.metadata?.name || '';
        const owners = p.metadata?.ownerReferences || [];
        const labels = p.metadata?.labels || {};
        if (k === 'replicasets' || k === 'replicaset') {
          return owners.some((o) => o.kind === 'ReplicaSet' && o.name === name) || pName.startsWith(`${name}-`);
        }
        if (k === 'deployments' || k === 'deployment') {
          return (
            owners.some((o) => o.kind === 'ReplicaSet' && o.name.startsWith(`${name}-`)) ||
            labels.app === name ||
            pName.startsWith(`${name}-`)
          );
        }
        if (k === 'jobs' || k === 'job') {
          return (
            owners.some((o) => o.kind === 'Job' && o.name === name) ||
            labels['job-name'] === name ||
            pName.startsWith(`${name}-`)
          );
        }
        return false;
      });
      if (!matching.length) {
        throw Object.assign(new Error(`No pods found for ${kind} ${namespace}/${name}`), { statusCode: 404 });
      }
      const chosen =
        matching.find((p) => p.status?.phase === 'Running') ||
        matching[0];
      const res = await getPodLogs(namespace, chosen.metadata.name, opts);
      return { ...res, workloadKind: k, workloadName: name };
    }

    const matching = simState.pods.filter((p) => {
      if (p.namespace !== namespace) return false;
      if (k === 'replicasets' || k === 'replicaset') {
        return p.replicaSet === name || p.name.startsWith(`${name}-`);
      }
      if (k === 'deployments' || k === 'deployment') {
        return p.deployment === name || p.name.startsWith(`${name}-`);
      }
      if (k === 'jobs' || k === 'job') {
        return p.job === name || p.name.startsWith(`${name}-`);
      }
      return false;
    });
    if (!matching.length) {
      throw Object.assign(new Error(`No pods found for ${kind} ${namespace}/${name}`), { statusCode: 404 });
    }
    const chosen = matching.find((p) => p.status === 'Running') || matching[0];
    const res = await getPodLogs(namespace, chosen.name, opts);
    return { ...res, workloadKind: k, workloadName: name };
  }

  async function getResourceYaml(kind, namespace, name) {
    await initPromise;
    const k = String(kind).toLowerCase();
    if (mode === 'live') {
      const map = {
        deployments: `/apis/apps/v1/namespaces/${encodeURIComponent(namespace)}/deployments/${encodeURIComponent(name)}`,
        replicasets: `/apis/apps/v1/namespaces/${encodeURIComponent(namespace)}/replicasets/${encodeURIComponent(name)}`,
        jobs: `/apis/batch/v1/namespaces/${encodeURIComponent(namespace)}/jobs/${encodeURIComponent(name)}`,
        pods: `/api/v1/namespaces/${encodeURIComponent(namespace)}/pods/${encodeURIComponent(name)}`,
        services: `/api/v1/namespaces/${encodeURIComponent(namespace)}/services/${encodeURIComponent(name)}`,
        ingresses: `/apis/networking.k8s.io/v1/namespaces/${encodeURIComponent(namespace)}/ingresses/${encodeURIComponent(name)}`,
        configmaps: `/api/v1/namespaces/${encodeURIComponent(namespace)}/configmaps/${encodeURIComponent(name)}`,
        secrets: `/api/v1/namespaces/${encodeURIComponent(namespace)}/secrets/${encodeURIComponent(name)}`,
        persistentvolumeclaims: `/api/v1/namespaces/${encodeURIComponent(namespace)}/persistentvolumeclaims/${encodeURIComponent(name)}`,
        persistentvolumes: `/api/v1/persistentvolumes/${encodeURIComponent(name)}`,
        namespaces: `/api/v1/namespaces/${encodeURIComponent(name)}`,
        nodes: `/api/v1/nodes/${encodeURIComponent(name)}`,
      };
      if (!map[k]) throw Object.assign(new Error(`YAML view unsupported for ${kind}`), { statusCode: 400 });
      const obj = await k8sHttpRequest(liveCfg, 'GET', map[k]);
      return { kind, namespace, name, yaml: toYaml(cleanLiveManifestForApply(obj)) };
    }

    let obj = null;
    if (k === 'deployments' || k === 'deployment') {
      const d = simState.deployments.find((x) => x.namespace === namespace && x.name === name);
      if (d) obj = buildDeploymentManifest({ ...d, cpuReq: d.resources?.requests?.cpu, memReq: d.resources?.requests?.memory, cpuLim: d.resources?.limits?.cpu, memLim: d.resources?.limits?.memory });
    } else if (k === 'services' || k === 'service') {
      const s = simState.services.find((x) => x.namespace === namespace && x.name === name);
      if (s) obj = { apiVersion: 'v1', kind: 'Service', metadata: { name: s.name, namespace: s.namespace }, spec: { type: s.type, clusterIP: s.clusterIP, selector: s.selector, ports: s.ports } };
    } else if (k === 'pods' || k === 'pod') {
      const p = simState.pods.find((x) => x.namespace === namespace && x.name === name);
      if (p) obj = { apiVersion: 'v1', kind: 'Pod', metadata: { name: p.name, namespace: p.namespace, labels: { app: p.deployment } }, spec: { nodeName: p.nodeName, containers: [{ name: p.deployment, image: p.image }] }, status: { phase: p.status, podIP: p.clusterIP } };
    } else if (k === 'ingresses' || k === 'ingress') {
      const ing = simState.ingresses.find((x) => x.namespace === namespace && x.name === name);
      if (ing) obj = buildIngressManifest({ name: ing.name, namespace: ing.namespace, ingressHost: ing.hosts[0], ingressClassName: ing.className, servicePort: ing.port });
    } else if (k === 'configmaps' || k === 'configmap') {
      const cm = simState.configMaps.find((x) => x.namespace === namespace && x.name === name);
      if (cm) obj = { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: cm.name, namespace: cm.namespace }, data: cm.data };
    } else if (k === 'persistentvolumeclaims' || k === 'pvc') {
      const pvc = simState.pvcs.find((x) => x.namespace === namespace && x.name === name);
      if (pvc) obj = { apiVersion: 'v1', kind: 'PersistentVolumeClaim', metadata: { name: pvc.name, namespace: pvc.namespace }, spec: { accessModes: pvc.accessModes, storageClassName: pvc.storageClass, resources: { requests: { storage: pvc.capacity } } }, status: { phase: pvc.status } };
    } else if (k === 'persistentvolumes' || k === 'pv') {
      const pv = simState.persistentVolumes.find((x) => x.name === name);
      if (pv) obj = { apiVersion: 'v1', kind: 'PersistentVolume', metadata: { name: pv.name }, spec: { capacity: { storage: pv.capacity }, accessModes: pv.accessModes, persistentVolumeReclaimPolicy: pv.reclaimPolicy, storageClassName: pv.storageClass }, status: { phase: pv.status } };
    } else if (k === 'replicasets' || k === 'replicaset') {
      const rs = simState.replicaSets.find((x) => x.namespace === namespace && x.name === name);
      if (rs) obj = { apiVersion: 'apps/v1', kind: 'ReplicaSet', metadata: { name: rs.name, namespace: rs.namespace, labels: rs.labels }, spec: { replicas: rs.replicas }, status: { readyReplicas: rs.ready } };
    } else if (k === 'jobs' || k === 'job') {
      const job = simState.jobs.find((x) => x.namespace === namespace && x.name === name);
      if (job) obj = { apiVersion: 'batch/v1', kind: 'Job', metadata: { name: job.name, namespace: job.namespace }, spec: { completions: job.completions || 1, template: { spec: { restartPolicy: 'Never', containers: [{ name: job.name, image: job.image || 'busybox:1.36' }] } } } };
    } else if (k === 'secrets' || k === 'secret') {
      const sec = simState.secrets.find((x) => x.namespace === namespace && x.name === name);
      if (sec) obj = { apiVersion: 'v1', kind: 'Secret', metadata: { name: sec.name, namespace: sec.namespace }, type: sec.type || 'Opaque', data: sec.data || {} };
    } else if (k === 'namespaces' || k === 'namespace') {
      const nsObj = simState.namespaces.find((x) => x.name === name);
      if (nsObj) obj = { apiVersion: 'v1', kind: 'Namespace', metadata: { name: nsObj.name }, status: { phase: nsObj.status || 'Active' } };
    } else if (k === 'nodes' || k === 'node') {
      const node = simState.nodes.find((x) => x.name === name);
      if (node) obj = { apiVersion: 'v1', kind: 'Node', metadata: { name: node.name, labels: { ...(node.roles || []).reduce((a, r) => ({ ...a, [`node-role.kubernetes.io/${r}`]: '' }), {}) } }, status: { nodeInfo: { kubeletVersion: node.version }, capacity: { cpu: node.cpuCapacity, memory: node.memoryCapacity } } };
    }
    if (!obj) throw Object.assign(new Error(`${kind} ${namespace}/${name} not found`), { statusCode: 404 });
    return { kind, namespace, name, yaml: toYaml(obj) };
  }

  async function deleteResource(kind, namespace, name) {
    await initPromise;
    const k = String(kind).toLowerCase();
    if (mode === 'live') {
      const map = {
        namespaces: `/api/v1/namespaces/${encodeURIComponent(name)}`,
        deployments: `/apis/apps/v1/namespaces/${encodeURIComponent(namespace)}/deployments/${encodeURIComponent(name)}`,
        replicasets: `/apis/apps/v1/namespaces/${encodeURIComponent(namespace)}/replicasets/${encodeURIComponent(name)}`,
        jobs: `/apis/batch/v1/namespaces/${encodeURIComponent(namespace)}/jobs/${encodeURIComponent(name)}`,
        pods: `/api/v1/namespaces/${encodeURIComponent(namespace)}/pods/${encodeURIComponent(name)}`,
        services: `/api/v1/namespaces/${encodeURIComponent(namespace)}/services/${encodeURIComponent(name)}`,
        ingresses: `/apis/networking.k8s.io/v1/namespaces/${encodeURIComponent(namespace)}/ingresses/${encodeURIComponent(name)}`,
        persistentvolumeclaims: `/api/v1/namespaces/${encodeURIComponent(namespace)}/persistentvolumeclaims/${encodeURIComponent(name)}`,
        persistentvolumes: `/api/v1/persistentvolumes/${encodeURIComponent(name)}`,
        configmaps: `/api/v1/namespaces/${encodeURIComponent(namespace)}/configmaps/${encodeURIComponent(name)}`,
        secrets: `/api/v1/namespaces/${encodeURIComponent(namespace)}/secrets/${encodeURIComponent(name)}`,
      };
      if (!map[k]) throw Object.assign(new Error(`Delete unsupported for ${kind}`), { statusCode: 400 });
      await k8sHttpRequest(liveCfg, 'DELETE', map[k]);
      return { deleted: true, kind, namespace, name };
    }

    if (k === 'deployments' || k === 'deployment') {
      simState.deployments = simState.deployments.filter((d) => !(d.namespace === namespace && d.name === name));
      simState.replicaSets = simState.replicaSets.filter((r) => !(r.namespace === namespace && r.deployment === name));
      simState.pods = simState.pods.filter((p) => !(p.namespace === namespace && p.deployment === name));
    } else if (k === 'pods' || k === 'pod') {
      const target = simState.pods.find((p) => p.namespace === namespace && p.name === name);
      simState.pods = simState.pods.filter((p) => !(p.namespace === namespace && p.name === name));
      // Simulate controller self-healing: replace deleted pod belonging to an active Deployment!
      if (target) {
        const dep = simState.deployments.find((d) => d.namespace === namespace && d.name === target.deployment);
        if (dep && dep.replicas > simState.pods.filter((p) => p.namespace === namespace && p.deployment === dep.name).length) {
          const rs = simState.replicaSets.find((r) => r.namespace === namespace && r.deployment === dep.name && r.replicas > 0);
          simState.pods.unshift(
            makeSimPod(dep.name, namespace, rs?.hash || hashStr(dep.name), dep.image, `10.0.2.${10 + Math.floor(Math.random() * 200)}`, 0.011, 22.1, nowIso(), target.nodeName)
          );
          pushEvent(namespace, 'Normal', 'Recreated', `Pod/${target.name}`, `Controller recreated pod for Deployment/${dep.name}`);
        }
      }
    } else if (k === 'services' || k === 'service') {
      simState.services = simState.services.filter((s) => !(s.namespace === namespace && s.name === name));
    } else if (k === 'ingresses' || k === 'ingress') {
      simState.ingresses = simState.ingresses.filter((i) => !(i.namespace === namespace && i.name === name));
    } else if (k === 'configmaps' || k === 'configmap') {
      simState.configMaps = simState.configMaps.filter((c) => !(c.namespace === namespace && c.name === name));
    } else if (k === 'secrets' || k === 'secret') {
      simState.secrets = simState.secrets.filter((s) => !(s.namespace === namespace && s.name === name));
    } else if (k === 'persistentvolumeclaims' || k === 'pvc') {
      simState.pvcs = simState.pvcs.filter((p) => !(p.namespace === namespace && p.name === name));
    } else if (k === 'persistentvolumes' || k === 'pv') {
      simState.persistentVolumes = simState.persistentVolumes.filter((p) => p.name !== name);
    } else if (k === 'replicasets' || k === 'replicaset') {
      simState.replicaSets = simState.replicaSets.filter((r) => !(r.namespace === namespace && r.name === name));
      simState.pods = simState.pods.filter((p) => !(p.namespace === namespace && p.replicaSet === name));
    } else if (k === 'jobs' || k === 'job') {
      simState.jobs = simState.jobs.filter((j) => !(j.namespace === namespace && j.name === name));
    } else if (k === 'namespaces' || k === 'namespace') {
      if (['default', 'kube-system'].includes(name)) {
        throw Object.assign(new Error(`Cannot delete protected namespace "${name}"`), { statusCode: 400 });
      }
      simState.namespaces = simState.namespaces.filter((n) => n.name !== name);
    } else {
      throw Object.assign(new Error(`Delete unsupported for ${kind}`), { statusCode: 400 });
    }

    pushEvent(namespace || 'cluster', 'Normal', 'Deleted', `${kind}/${name}`, `Deleted ${kind} ${name}`);
    saveSim();
    return { deleted: true, kind, namespace, name };
  }

  async function createNamespace(name) {
    await initPromise;
    const ns = String(name || '').trim().toLowerCase();
    if (!validK8sName(ns)) {
      throw Object.assign(new Error('Invalid namespace name.'), { statusCode: 400 });
    }
    return applyYaml(toYaml({ apiVersion: 'v1', kind: 'Namespace', metadata: { name: ns } }), ns);
  }

  return {
    getStatus,
    detectMode,
    getOverview,
    listResources,
    getResourceYaml,
    deployApp,
    applyYaml,
    scaleDeployment,
    restartDeployment,
    scaleReplicaSet,
    restartReplicaSet,
    getPodLogs,
    getWorkloadLogs,
    deleteResource,
    createNamespace,
  };
}

module.exports = { createK8sPortal };
