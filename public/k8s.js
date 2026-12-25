'use strict';

(() => {
  const state = {
    section: 'workloads',
    namespace: 'default',
    overview: null,
    pollTimer: null,
    logsTimer: null,
    lrTimer: null,
    activeLogs: { namespace: '', pod: '', raw: '' },
    activeYaml: { kind: '', namespace: '', name: '' },
    openMenuTarget: null,
    logTab: 'pod',
    lrRaw: '',
    credState: null,
    authPrompt: null,
    termHistory: [],
    termHistIdx: -1,
    termCwd: '',
    termBusy: false,
    eventsLimit: 5,
    seenFailedPods: new Set(),
    lastNodeWarnKey: '',
  };

  const SECTION_TITLES = {
    workloads: 'Workloads',
    namespaces: 'Namespaces',
    nodes: 'Nodes',
    persistentvolumes: 'Persistent Volumes',
    deployments: 'Deployments',
    replicasets: 'Replica Sets',
    jobs: 'Jobs',
    pods: 'Pods',
    services: 'Services',
    ingresses: 'Ingress',
    persistentvolumeclaims: 'Persistent Volume Claims',
    secrets: 'Secrets',
    configmaps: 'Config Maps',
    logsreader: 'Logs Reader',
    terminal: 'Shell Terminal',
    credentials: 'Credentials',
  };

  function getYamlTemplate(objectKey, ns = 'default') {
    const targetNs = !ns || ns === 'all' ? 'default' : ns;
    const templates = {
      app: `apiVersion: apps/v1
kind: Deployment
metadata:
  name: hello-k8s
  namespace: ${targetNs}
  labels:
    app: hello-k8s
spec:
  replicas: 2
  selector:
    matchLabels:
      app: hello-k8s
  template:
    metadata:
      labels:
        app: hello-k8s
    spec:
      containers:
        - name: hello-k8s
          image: nginx:1.27-alpine
          ports:
            - name: http
              containerPort: 80
---
apiVersion: v1
kind: Service
metadata:
  name: hello-k8s
  namespace: ${targetNs}
spec:
  type: NodePort
  selector:
    app: hello-k8s
  ports:
    - name: http
      port: 80
      targetPort: 80`,
      deployments: `apiVersion: apps/v1
kind: Deployment
metadata:
  name: my-deployment
  namespace: ${targetNs}
  labels:
    app: my-deployment
spec:
  replicas: 2
  selector:
    matchLabels:
      app: my-deployment
  template:
    metadata:
      labels:
        app: my-deployment
    spec:
      containers:
        - name: app
          image: nginx:1.27-alpine
          ports:
            - containerPort: 80
          resources:
            requests:
              cpu: 50m
              memory: 64Mi
            limits:
              cpu: 250m
              memory: 256Mi`,
      pods: `apiVersion: v1
kind: Pod
metadata:
  name: my-pod
  namespace: ${targetNs}
  labels:
    app: my-pod
spec:
  restartPolicy: Always
  containers:
    - name: app
      image: nginx:1.27-alpine
      ports:
        - name: http
          containerPort: 80
      resources:
        requests:
          cpu: 50m
          memory: 64Mi`,
      services: `apiVersion: v1
kind: Service
metadata:
  name: my-service
  namespace: ${targetNs}
  labels:
    app: my-app
spec:
  type: ClusterIP
  selector:
    app: my-app
  ports:
    - name: http
      protocol: TCP
      port: 80
      targetPort: 8080`,
      persistentvolumeclaims: `apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: my-data-pvc
  namespace: ${targetNs}
  labels:
    app: my-app
spec:
  accessModes:
    - ReadWriteOnce
  storageClassName: local-path
  resources:
    requests:
      storage: 1Gi`,
      persistentvolumes: `apiVersion: v1
kind: PersistentVolume
metadata:
  name: my-local-pv
  labels:
    type: local
spec:
  capacity:
    storage: 5Gi
  accessModes:
    - ReadWriteOnce
  persistentVolumeReclaimPolicy: Retain
  storageClassName: local-path
  hostPath:
    path: /data/k8s-pv`,
      configmaps: `apiVersion: v1
kind: ConfigMap
metadata:
  name: app-settings
  namespace: ${targetNs}
data:
  APP_ENV: "production"
  LOG_LEVEL: "info"
  FEATURE_FLAG: "true"`,
      secrets: `apiVersion: v1
kind: Secret
metadata:
  name: app-secrets
  namespace: ${targetNs}
type: Opaque
stringData:
  API_KEY: "replace-with-your-secret-key"
  DB_PASSWORD: "change-me-immediately"`,
      ingresses: `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: my-ingress
  namespace: ${targetNs}
  annotations:
    nginx.ingress.kubernetes.io/rewrite-target: /
spec:
  ingressClassName: nginx
  rules:
    - host: app.local
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: my-service
                port:
                  number: 80`,
      jobs: `apiVersion: batch/v1
kind: Job
metadata:
  name: db-migration
  namespace: ${targetNs}
spec:
  backoffLimit: 3
  template:
    spec:
      restartPolicy: OnFailure
      containers:
        - name: migrate
          image: busybox:1.36
          command: ["sh", "-c", "echo Running migration... && sleep 2"]`,
      replicasets: `apiVersion: apps/v1
kind: ReplicaSet
metadata:
  name: my-replicaset
  namespace: ${targetNs}
  labels:
    app: my-replicaset
spec:
  replicas: 3
  selector:
    matchLabels:
      app: my-replicaset
  template:
    metadata:
      labels:
        app: my-replicaset
    spec:
      containers:
        - name: app
          image: nginx:1.27-alpine
          ports:
            - containerPort: 80`,
      namespaces: `apiVersion: v1
kind: Namespace
metadata:
  name: my-namespace
  labels:
    app.kubernetes.io/part-of: homelab`,
    };
    return templates[objectKey] || templates.app;
  }

  const SECTION_TO_YAML_KEY = {
    deployments: 'deployments',
    replicasets: 'replicasets',
    jobs: 'jobs',
    pods: 'pods',
    services: 'services',
    ingresses: 'ingresses',
    persistentvolumeclaims: 'persistentvolumeclaims',
    persistentvolumes: 'persistentvolumes',
    configmaps: 'configmaps',
    secrets: 'secrets',
    namespaces: 'namespaces',
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function toast(msg, type = 'ok') {
    const wrap = $('#toastWrap');
    if (!wrap) return;
    // Promote #toastWrap into browser Top Layer so it appears above open <dialog> modals
    try {
      if (typeof wrap.showPopover === 'function') {
        if (wrap.matches(':popover-open')) wrap.hidePopover();
        wrap.showPopover();
      }
    } catch {
      // ignore on browsers without popover support
    }

    const el = document.createElement('div');
    el.className = `toast ${type}`;
    const span = document.createElement('span');
    span.textContent = msg;
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'toast-close';
    closeBtn.setAttribute('aria-label', 'Dismiss');
    closeBtn.textContent = '×';

    const removeToast = () => {
      el.remove();
      if (!wrap.children.length) {
        try {
          if (wrap.matches(':popover-open')) wrap.hidePopover();
        } catch {
          // ignore
        }
      }
    };

    closeBtn.addEventListener('click', removeToast);
    el.appendChild(span);
    el.appendChild(closeBtn);
    wrap.appendChild(el);
    setTimeout(removeToast, type === 'err' ? 5500 : type === 'warn' ? 6500 : 3500);
  }

  function notifyNoWorkerNodes(summary, forceShow = false) {
    if (!summary || summary.total === 0) return;
    const key = `${summary.total}:${summary.readyWorkerCount}`;
    if (summary.total <= 1 || summary.readyWorkerCount === 0) {
      if (forceShow || state.lastNodeWarnKey !== key) {
        state.lastNodeWarnKey = key;
        toast(
          summary.total <= 1
            ? 'Warning: Only 1 server node is present (no worker nodes). Please add or turn on a worker node.'
            : 'Warning: No Ready worker nodes found in the cluster. Please turn on or add a worker node.',
          'warn'
        );
      }
    } else {
      state.lastNodeWarnKey = '';
    }
  }

  async function checkWorkerNodesAndWarn(forceShow = false) {
    try {
      const res = await api('/api/k8s/resources/nodes');
      const items = res.items || [];
      const readyWorkers = items.filter((n) => {
        const isReady = String(n.status || '').toLowerCase() === 'ready';
        const roles = (n.roles || []).map((r) => String(r).toLowerCase());
        return isReady && !roles.includes('control-plane') && !roles.includes('master');
      }).length;
      notifyNoWorkerNodes({ total: items.length, readyWorkerCount: readyWorkers }, forceShow);
    } catch {
      // ignore transient network check errors
    }
  }

  function notifyFailingPods(pods) {
    const failRe = /crashloopbackoff|imagepullbackoff|errimagepull|createcontainerconfigerror|invalidimagename|oomkilled|failed|error/i;
    for (const p of pods || []) {
      const key = `${p.namespace}/${p.name}:${p.status}`;
      if (failRe.test(String(p.status || ''))) {
        if (!state.seenFailedPods.has(key)) {
          state.seenFailedPods.add(key);
          toast(`Pod ${p.namespace}/${p.name} failed (${p.status}) — check pod logs.`, 'err');
        }
      }
    }
  }

  async function copyText(text, msg = 'Copied to clipboard') {
    const value = String(text ?? '');
    if (navigator.clipboard && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(value);
        toast(msg);
        return;
      } catch {
        // fall through to execCommand fallback
      }
    }
    const host = document.querySelector('dialog[open]') || document.body;
    const ta = document.createElement('textarea');
    ta.value = value;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '0';
    ta.style.left = '-9999px';
    ta.style.opacity = '0';
    host.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, value.length);
    try {
      const ok = document.execCommand('copy');
      if (ok) toast(msg);
      else toast('Clipboard copy failed', 'err');
    } catch {
      toast('Clipboard permission denied', 'err');
    } finally {
      ta.remove();
    }
  }

  function downloadFile(filename, content) {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 500);
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      ...opts,
      headers: {
        ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
        ...(opts.headers || {}),
      },
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (!res.ok) throw new Error((data && data.error) || `HTTP ${res.status}`);
    return data;
  }

  // Theme (shared with OpsHub via localStorage key "opshub-theme")
  function applyTheme(theme) {
    const resolved = theme === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.theme = resolved;
    const topBtn = $('#k8sTopThemeToggle');
    if (topBtn) {
      topBtn.setAttribute('aria-checked', resolved === 'dark' ? 'true' : 'false');
    }
    if (state.overview && state.section === 'workloads') {
      const styles = getComputedStyle(document.documentElement);
      renderAreaChart($('#cpuChart'), state.overview.metrics?.cpuHistory || [], styles.getPropertyValue('--ok').trim() || '#10b981', styles.getPropertyValue('--ok-fill').trim() || 'rgba(16, 185, 129, 0.2)', 'cores');
      renderAreaChart($('#memChart'), state.overview.metrics?.memoryHistory || [], styles.getPropertyValue('--mem-stroke').trim() || '#6366f1', styles.getPropertyValue('--mem-fill').trim() || 'rgba(99, 102, 241, 0.22)', 'Mi');
    }
  }

  function toggleTheme() {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem('opshub-theme', next);
    applyTheme(next);
  }

  function initTheme() {
    const saved = localStorage.getItem('opshub-theme') || 'dark';
    applyTheme(saved);
    $('#k8sThemeToggle')?.addEventListener('click', toggleTheme);
    $('#k8sTopThemeToggle')?.addEventListener('click', toggleTheme);
  }

  // SVG area chart (theme-aware CPU / Memory charts)
  function renderAreaChart(el, series, stroke, fill, unit) {
    if (!series || !series.length) {
      el.innerHTML = `<div class="muted small" style="padding:40px 0;text-align:center;">No metrics available</div>`;
      return;
    }
    const styles = getComputedStyle(document.documentElement);
    const gridColor = styles.getPropertyValue('--chart-grid').trim() || 'rgba(148, 163, 184, 0.14)';
    const textColor = styles.getPropertyValue('--chart-text').trim() || '#94a3b8';
    const w = 520;
    const h = 165;
    const padL = 52;
    const padR = 16;
    const padT = 14;
    const padB = 26;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const maxRaw = Math.max(...series.map((p) => p.value), unit === 'cores' ? 0.02 : 20);
    const maxVal = maxRaw * 1.18;

    const coords = series.map((p, idx) => {
      const x = series.length === 1 ? padL + plotW / 2 : padL + (idx / Math.max(1, series.length - 1)) * plotW;
      const y = padT + plotH - (p.value / maxVal) * plotH;
      return { x, y, p };
    });

    const linePath = coords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
    const areaPath =
      coords.length === 1
        ? ''
        : `${linePath} L${coords[coords.length - 1].x.toFixed(1)},${(padT + plotH).toFixed(1)} L${padL},${(padT + plotH).toFixed(1)} Z`;

    const gridLines = [0, 0.25, 0.5, 0.75, 1]
      .map((f) => {
        const y = padT + plotH * (1 - f);
        const val = maxVal * f;
        const label = unit === 'cores' ? val.toFixed(3) : `${Math.round(val)} Mi`;
        return `
          <line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" stroke="${gridColor}" stroke-width="1"/>
          <text x="${padL - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="${textColor}" font-size="10">${esc(label)}</text>
        `;
      })
      .join('');

    const step = Math.max(1, Math.floor(series.length / 5));
    const xTicks = coords
      .filter((_, i) => i % step === 0 || i === coords.length - 1)
      .map(
        (c) =>
          `<text x="${c.x.toFixed(1)}" y="${h - 6}" text-anchor="middle" fill="${textColor}" font-size="10">${esc(c.p.time)}</text>`
      )
      .join('');

    const dots = coords.length <= 3
      ? coords.map((c) => `<circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="4" fill="${stroke}" />`).join('')
      : '';

    el.innerHTML = `
      <svg class="chart-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
        ${gridLines}
        ${areaPath ? `<path d="${areaPath}" fill="${fill}" />` : ''}
        ${coords.length > 1 ? `<path d="${linePath}" fill="none" stroke="${stroke}" stroke-width="2.2" stroke-linejoin="round" />` : ''}
        ${dots}
        ${xTicks}
      </svg>
    `;
  }

  function statusIcon(status) {
    const s = String(status || '').toLowerCase();
    if (['running', 'active', 'ready', 'bound', 'succeeded', 'available'].includes(s)) {
      return `<span class="status-icon ok" title="${esc(status)}">✓</span>`;
    }
    if (['pending', 'creating', 'containercreating', 'terminating'].includes(s)) {
      return `<span class="status-icon warn" title="${esc(status)}">!</span>`;
    }
    return `<span class="status-icon err" title="${esc(status)}">×</span>`;
  }

  function renderLabels(labels) {
    const entries = Object.entries(labels || {}).slice(0, 3);
    if (!entries.length) return '<span class="muted">—</span>';
    return `<div class="label-stack">${entries.map(([k, v]) => `<span class="label-chip">${esc(k)}: ${esc(v)}</span>`).join('')}</div>`;
  }

  const kebabSvg = `<svg viewBox="0 0 24 24"><circle cx="12" cy="5" r="1.5" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="12" cy="19" r="1.5" fill="currentColor" stroke="none"/></svg>`;
  const logsSvg = `<svg viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h10"/></svg>`;

  function renderDeploymentsTable(list) {
    if (!list.length) {
      return `<table class="k-table"><tbody><tr><td class="empty-cell">No deployments found in this namespace. Click <strong>+ CREATE</strong> to deploy your first app.</td></tr></tbody></table>`;
    }
    const rows = list
      .map(
        (d) => `
      <tr>
        <td>
          <div class="name-cell">
            ${statusIcon((d.ready ?? 0) >= d.replicas && d.replicas > 0 ? 'Running' : d.replicas === 0 ? 'Pending' : 'Pending')}
            <button class="res-link" data-yaml="deployments|${esc(d.namespace)}|${esc(d.name)}" type="button">${esc(d.name)}</button>
          </div>
        </td>
        <td>${renderLabels(d.labels)}</td>
        <td class="mono">${esc(d.ready ?? 0)} / ${esc(d.replicas)}</td>
        <td>${esc(d.age || '—')}</td>
        <td class="img-cell" title="${esc(d.image)}">${esc(d.image)}</td>
        <td class="row-actions">
          <button class="icon-action" data-menu="deployment|${esc(d.namespace)}|${esc(d.name)}|${esc(d.replicas)}" type="button" aria-label="Actions">${kebabSvg}</button>
        </td>
      </tr>`
      )
      .join('');
    return `
      <table class="k-table">
        <thead><tr><th>Name</th><th>Labels</th><th>Pods</th><th>Age</th><th>Images</th><th></th></tr></thead>
        <tbody>${rows}</tbody>
      </table>`;
  }

  function renderReplicaSetsTable(list) {
    if (!list.length) {
      return `<table class="k-table"><tbody><tr><td class="empty-cell">No replica sets found.</td></tr></tbody></table>`;
    }
    const rows = list
      .map(
        (r) => `
      <tr>
        <td>
          <div class="name-cell">
            ${statusIcon('Running')}
            <button class="res-link" data-yaml="replicasets|${esc(r.namespace)}|${esc(r.name)}" type="button">${esc(r.name)}</button>
          </div>
        </td>
        <td>${renderLabels(r.labels)}</td>
        <td class="mono">${esc(r.ready ?? 0)} / ${esc(r.replicas ?? 0)}</td>
        <td>${esc(r.age || '—')}</td>
        <td class="img-cell" title="${esc(r.image)}">${esc(r.image)}</td>
        <td class="row-actions">
          <button class="icon-action" data-menu="replicaset|${esc(r.namespace)}|${esc(r.name)}|${esc(r.replicas ?? 0)}" type="button" aria-label="Actions">${kebabSvg}</button>
        </td>
      </tr>`
      )
      .join('');
    return `
      <table class="k-table">
        <thead><tr><th>Name</th><th>Labels</th><th>Pods</th><th>Age</th><th>Images</th><th></th></tr></thead>
        <tbody>${rows}</tbody>
      </table>`;
  }

  function renderPodsTable(list) {
    if (!list.length) {
      return `<table class="k-table"><tbody><tr><td class="empty-cell">No pods found.</td></tr></tbody></table>`;
    }
    const maxCpu = Math.max(0.08, ...list.map((p) => Number(p.cpuCores) || 0));
    const maxMem = Math.max(64, ...list.map((p) => Number(p.memoryMi) || 0));
    const rows = list
      .map((p) => {
        const cpuPct = Math.min(100, Math.round(((Number(p.cpuCores) || 0) / maxCpu) * 100));
        const memPct = Math.min(100, Math.round(((Number(p.memoryMi) || 0) / maxMem) * 100));
        return `
      <tr>
        <td>
          <div class="name-cell">
            ${statusIcon(p.status)}
            <button class="res-link" data-yaml="pods|${esc(p.namespace)}|${esc(p.name)}" type="button">${esc(p.name)}</button>
          </div>
        </td>
        <td>${esc(p.status)}</td>
        <td class="mono">${esc(p.restarts ?? 0)}</td>
        <td>${esc(p.age || '—')}</td>
        <td class="mono">${esc(p.clusterIP || '—')}</td>
        <td>
          <div class="metric-inline">
            <div class="mini-bar"><div class="mini-fill-cpu" style="width:${cpuPct}%"></div></div>
            <span class="metric-val">${esc(Number(p.cpuCores || 0).toFixed(3))}</span>
          </div>
        </td>
        <td>
          <div class="metric-inline">
            <div class="mini-bar"><div class="mini-fill-mem" style="width:${memPct}%"></div></div>
            <span class="metric-val">${esc(Number(p.memoryMi || 0).toFixed(1))} Mi</span>
          </div>
        </td>
        <td class="row-actions">
          <button class="icon-action" data-logs="${esc(p.namespace)}|${esc(p.name)}" type="button" title="View pod logs" aria-label="Logs">${logsSvg}</button>
          <button class="icon-action" data-menu="pod|${esc(p.namespace)}|${esc(p.name)}" type="button" aria-label="Actions">${kebabSvg}</button>
        </td>
      </tr>`;
      })
      .join('');
    return `
      <table class="k-table">
        <thead><tr><th>Name</th><th>Status</th><th>Restarts</th><th>Age</th><th>Cluster IP</th><th>CPU (cores)</th><th>Memory (bytes)</th><th></th></tr></thead>
        <tbody>${rows}</tbody>
      </table>`;
  }

  function renderEventsTable(list) {
    if (!list.length) {
      return `<table class="k-table"><tbody><tr><td class="empty-cell">No recent events.</td></tr></tbody></table>`;
    }
    const rows = list
      .map(
        (e) => `
      <tr>
        <td>${esc(e.type || 'Normal')}</td>
        <td class="mono">${esc(e.reason || '—')}</td>
        <td class="mono">${esc(e.object || '—')}</td>
        <td>${esc(e.message || '')}</td>
        <td class="muted">${esc(e.time ? new Date(e.time).toLocaleTimeString() : '—')}</td>
      </tr>`
      )
      .join('');
    return `
      <table class="k-table">
        <thead><tr><th>Type</th><th>Reason</th><th>Object</th><th>Message</th><th>Time</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>`;
  }

  // ============================================================
  // Modern Syntax Highlighting (YAML Editor + Colored Logs Reader)
  // ============================================================
  const TOP_YAML_KEYS = new Set(['apiVersion', 'kind', 'metadata', 'spec', 'data', 'stringData', 'status', 'rules', 'selector', 'template', 'resources']);

  function highlightYamlScalar(raw) {
    const commentIdx = raw.search(/\s#/);
    const valuePart = commentIdx >= 0 ? raw.slice(0, commentIdx) : raw;
    const commentPart = commentIdx >= 0 ? raw.slice(commentIdx) : '';
    const trimmed = valuePart.trim();

    let rendered = '';
    if (!trimmed) {
      rendered = esc(valuePart);
    } else {
      const lead = valuePart.slice(0, valuePart.indexOf(trimmed));
      const trail = valuePart.slice(valuePart.indexOf(trimmed) + trimmed.length);
      if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
        rendered = `${esc(lead)}<span class="tok-str">${esc(trimmed)}</span>${esc(trail)}`;
      } else if (/^(true|false|null|~|Yes|No)$/i.test(trimmed)) {
        rendered = `${esc(lead)}<span class="tok-bool">${esc(trimmed)}</span>${esc(trail)}`;
      } else if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
        rendered = `${esc(lead)}<span class="tok-num">${esc(trimmed)}</span>${esc(trail)}`;
      } else if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
        rendered = `${esc(lead)}<span class="tok-punct">[</span><span class="tok-str">${esc(trimmed.slice(1, -1))}</span><span class="tok-punct">]</span>${esc(trail)}`;
      } else {
        rendered = `${esc(lead)}<span class="tok-val">${esc(trimmed)}</span>${esc(trail)}`;
      }
    }
    return commentPart ? `${rendered}<span class="tok-comment">${esc(commentPart)}</span>` : rendered;
  }

  function highlightYamlLine(line) {
    if (/^\s*(?:---|\.\.\.)\s*$/.test(line)) {
      return `<span class="tok-doc">${esc(line)}</span>`;
    }
    if (/^\s*#/.test(line)) {
      return `<span class="tok-comment">${esc(line)}</span>`;
    }
    const match = line.match(/^(\s*)(-\s+)?([A-Za-z0-9_.\-\/"]+)(\s*:\s*)(.*)$/);
    if (match) {
      const [, indent, dash, key, colon, rest] = match;
      const keyCls = TOP_YAML_KEYS.has(key.replace(/"/g, '')) ? 'tok-key-top' : 'tok-key';
      return `${esc(indent)}${dash ? `<span class="tok-dash">${esc(dash)}</span>` : ''}<span class="${keyCls}">${esc(key)}</span><span class="tok-punct">${esc(colon)}</span>${highlightYamlScalar(rest)}`;
    }
    const bareKeyMatch = line.match(/^(\s*)(-\s+)?([A-Za-z0-9_.\-\/"]+)(\s*:)$/);
    if (bareKeyMatch) {
      const [, indent, dash, key, colon] = bareKeyMatch;
      const keyCls = TOP_YAML_KEYS.has(key.replace(/"/g, '')) ? 'tok-key-top' : 'tok-key';
      return `${esc(indent)}${dash ? `<span class="tok-dash">${esc(dash)}</span>` : ''}<span class="${keyCls}">${esc(key)}</span><span class="tok-punct">${esc(colon)}</span>`;
    }
    const seqMatch = line.match(/^(\s*)(-\s+)(.*)$/);
    if (seqMatch) {
      const [, indent, dash, rest] = seqMatch;
      return `${esc(indent)}<span class="tok-dash">${esc(dash)}</span>${highlightYamlScalar(rest)}`;
    }
    return highlightYamlScalar(line);
  }

  function highlightYaml(text) {
    return String(text ?? '')
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map(highlightYamlLine)
      .join('\n');
  }

  function updateLineNumbers(gutterEl, text) {
    if (!gutterEl) return;
    const count = Math.max(1, String(text ?? '').split('\n').length);
    gutterEl.textContent = Array.from({ length: count }, (_, i) => i + 1).join('\n');
  }

  function syncYamlEditor(textarea, highlightEl, gutterEl) {
    const val = textarea.value;
    highlightEl.innerHTML = highlightYaml(val) + (val.endsWith('\n') ? '\n' : '');
    updateLineNumbers(gutterEl, val);
  }

  function bindYamlEditor(textareaId, highlightId, gutterId) {
    const ta = $(`#${textareaId}`);
    const hl = $(`#${highlightId}`);
    const gt = $(`#${gutterId}`);
    if (!ta || !hl || !gt) return () => {};
    const sync = () => syncYamlEditor(ta, hl, gt);
    ta.addEventListener('input', sync);
    ta.addEventListener('scroll', () => {
      hl.scrollTop = ta.scrollTop;
      hl.scrollLeft = ta.scrollLeft;
      gt.scrollTop = ta.scrollTop;
    });
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') {
        e.preventDefault();
        const start = ta.selectionStart;
        const end = ta.selectionEnd;
        ta.value = `${ta.value.slice(0, start)}  ${ta.value.slice(end)}`;
        ta.selectionStart = ta.selectionEnd = start + 2;
        sync();
      }
    });
    sync();
    return sync;
  }

  function tokenizeLogLine(line) {
    // Single-pass tokenizer — NEVER runs regex over generated HTML tags!
    const re = /(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?)|(\[?(?:ERROR|ERR|FATAL|DENIED)\]?)|(\[?(?:WARN|WARNING)\]?)|(\[?(?:INFO)\]?)|(\[?(?:DEBUG|TRACE)\]?)|(\b(?:GET|POST|PUT|PATCH|DELETE|HEAD)\b)|(\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b)|(\b[a-zA-Z_][a-zA-Z0-9_]*)(?==)/gi;
    let out = '';
    let last = 0;
    let m;
    while ((m = re.exec(line)) !== null) {
      if (m.index > last) out += esc(line.slice(last, m.index));
      const tok = esc(m[0]);
      if (m[1]) out += `<span class="log-ts">${tok}</span>`;
      else if (m[2]) out += `<span class="log-lvl-error">${tok}</span>`;
      else if (m[3]) out += `<span class="log-lvl-warn">${tok}</span>`;
      else if (m[4]) out += `<span class="log-lvl-info">${tok}</span>`;
      else if (m[5]) out += `<span class="log-lvl-debug">${tok}</span>`;
      else if (m[6]) out += `<span class="log-method">${tok}</span>`;
      else if (m[7]) out += `<span class="log-ip">${tok}</span>`;
      else if (m[8]) out += `<span class="log-key">${tok}</span>`;
      else out += tok;
      last = re.lastIndex;
    }
    if (last < line.length) out += esc(line.slice(last));
    return out;
  }

  function renderColoredLogs(container, rawText, search = '', levelFilter = 'all') {
    const lines = String(rawText || '')
      .replace(/\r\n/g, '\n')
      .split('\n')
      .filter((l, idx, arr) => !(idx === arr.length - 1 && l === ''));

    const q = search.trim().toLowerCase();
    const lvlFilter = (levelFilter || 'all').toLowerCase();
    const filtered = [];

    for (const line of lines) {
      const lower = line.toLowerCase();
      if (q && !lower.includes(q)) continue;
      let lineLevel = 'info';
      if (/\b(error|err|exception|fatal|panic|denied|failed)\b/i.test(line)) lineLevel = 'error';
      else if (/\b(warn|warning|timeout|retry)\b/i.test(line)) lineLevel = 'warn';
      else if (/\b(debug|trace)\b/i.test(line)) lineLevel = 'debug';
      if (lvlFilter !== 'all' && lineLevel !== lvlFilter) continue;
      filtered.push({ line, lineLevel });
    }

    if (!filtered.length) {
      container.innerHTML = `<div class="log-empty">No matching log lines.</div>`;
      return 0;
    }

    container.innerHTML = filtered
      .map(
        ({ line, lineLevel }, idx) =>
          `<div class="log-line lvl-${lineLevel}"><span class="log-ln">${idx + 1}</span><span class="log-text">${tokenizeLogLine(line)}</span></div>`
      )
      .join('');
    container.scrollTop = container.scrollHeight;
    return filtered.length;
  }

  function updateActiveUserBadge(user) {
    if (!user) return;
    const pill = $('#activeUserPill');
    const isSuper = user.role === 'superuser';
    pill.classList.toggle('superuser', isSuper);
    pill.classList.toggle('normal', !isSuper);
    $('#activeUserText').textContent = `${user.username} · ${isSuper ? 'Super User' : 'Normal'}`;
    pill.title = `Active Kubernetes context: ${user.username} (${isSuper ? 'Super User' : 'Normal User'}). Click to manage credentials.`;
  }

  function updateClusterBadge(status) {
    const btn = $('#clusterStatusBtn');
    const isLive = status?.mode === 'live';
    btn.classList.toggle('live', isLive);
    $('#clusterStatusText').textContent = isLive ? `LIVE · ${status.clusterName}` : 'SIMULATION MODE';
    btn.title = isLive
      ? `Connected to ${status.server} (${status.source}). Click to re-check.`
      : `${status.reason || 'No cluster reachable'}. Click to retry connecting.`;
    const metaEl = $('#clusterMetaLine');
    if (metaEl) metaEl.textContent = `Cluster: ${status?.clusterName || '—'} (${status?.mode || '—'})`;
    if (status?.activeUser) updateActiveUserBadge(status.activeUser);
  }

  function updateNamespaceOptions(namespaces) {
    const sel = $('#nsSelect');
    const cur = state.namespace;
    const unique = Array.from(new Set(['default', ...(namespaces || [])]));
    sel.innerHTML =
      `<option value="all">All namespaces</option>` +
      unique.map((ns) => `<option value="${esc(ns)}">${esc(ns)}</option>`).join('');
    sel.value = unique.includes(cur) || cur === 'all' ? cur : 'all';
    state.namespace = sel.value;
  }

  function renderOverviewEvents() {
    const allEvents = state.overview?.events || [];
    const limit = Math.max(1, Number(state.eventsLimit) || 5);
    const visible = allEvents.slice(0, limit);
    $('#eventsCount').textContent = allEvents.length > visible.length ? `${visible.length} / ${allEvents.length}` : String(allEvents.length);
    $('#overviewEvents').innerHTML = renderEventsTable(visible);
  }

  function renderAllEventsModal() {
    const allEvents = state.overview?.events || [];
    const q = ($('#allEventsFilter')?.value || '').trim().toLowerCase();
    const filtered = allEvents.filter(
      (e) => !q || `${e.type} ${e.reason} ${e.object} ${e.message} ${e.namespace}`.toLowerCase().includes(q)
    );
    $('#allEventsCount').textContent = String(filtered.length);
    $('#allEventsSub').textContent = `Namespace: ${state.namespace} · ${allEvents.length} total event(s)`;
    $('#allEventsTableWrap').innerHTML = renderEventsTable(filtered);
  }

  async function loadOverview() {
    try {
      const data = await api(`/api/k8s/overview?namespace=${encodeURIComponent(state.namespace)}`);
      state.overview = data;
      updateClusterBadge(data.status);
      updateNamespaceOptions(data.namespaces);

      const cpuSeries = data.metrics?.cpuHistory || [];
      const memSeries = data.metrics?.memoryHistory || [];
      const cpuCur = cpuSeries.length ? cpuSeries[cpuSeries.length - 1].value : 0;
      const memCur = memSeries.length ? memSeries[memSeries.length - 1].value : 0;
      const metricSource = data.metrics?.source || 'Real Telemetry';
      $('#cpuSourceLabel').textContent = metricSource;
      $('#memSourceLabel').textContent = metricSource;
      $('#cpuPeakLabel').textContent = `${cpuCur.toFixed(3)} cores`;
      $('#memPeakLabel').textContent = `${memCur.toFixed(1)} Mi`;
      const chartStyles = getComputedStyle(document.documentElement);
      renderAreaChart($('#cpuChart'), cpuSeries, chartStyles.getPropertyValue('--ok').trim() || '#10b981', chartStyles.getPropertyValue('--ok-fill').trim() || 'rgba(16, 185, 129, 0.2)', 'cores');
      renderAreaChart($('#memChart'), memSeries, chartStyles.getPropertyValue('--mem-stroke').trim() || '#6366f1', chartStyles.getPropertyValue('--mem-fill').trim() || 'rgba(99, 102, 241, 0.22)', 'Mi');

      const depQ = ($('#depFilter').value || '').trim().toLowerCase();
      const podQ = ($('#podFilter').value || '').trim().toLowerCase();
      const deps = data.deployments.filter((d) => !depQ || d.name.toLowerCase().includes(depQ));
      const pods = data.pods.filter((p) => !podQ || p.name.toLowerCase().includes(podQ));

      $('#depCount').textContent = String(deps.length);
      $('#rsCount').textContent = String(data.replicaSets.length);
      $('#podCount').textContent = String(pods.length);

      $('#overviewDeployments').innerHTML = renderDeploymentsTable(deps);
      $('#overviewReplicaSets').innerHTML = renderReplicaSetsTable(data.replicaSets);
      $('#overviewPods').innerHTML = renderPodsTable(pods);
      renderOverviewEvents();
      notifyFailingPods(data.pods);
      notifyNoWorkerNodes(data.nodesSummary);
    } catch (err) {
      toast(`Failed to load cluster overview: ${err.message}`, 'err');
    }
  }

  async function loadSectionTable(section) {
    try {
      const status = await api('/api/k8s/status');
      updateClusterBadge(status);
      const res = await api(`/api/k8s/resources/${encodeURIComponent(section)}?namespace=${encodeURIComponent(state.namespace)}`);
      const q = ($('#tableFilter').value || '').trim().toLowerCase();
      const items = (res.items || []).filter((item) => !q || String(item.name || '').toLowerCase().includes(q));
      $('#tableViewTitle').textContent = SECTION_TITLES[section] || section;
      $('#tableCount').textContent = String(items.length);
      $('#newNsBtn').hidden = section !== 'namespaces';
      $('#addNodeBtn').hidden = section !== 'nodes';

      const container = $('#tableContainer');
      if (section === 'deployments') container.innerHTML = renderDeploymentsTable(items);
      else if (section === 'replicasets') container.innerHTML = renderReplicaSetsTable(items);
      else if (section === 'pods') {
        container.innerHTML = renderPodsTable(items);
        notifyFailingPods(items);
      }
      else if (section === 'services') container.innerHTML = renderServicesTable(items);
      else if (section === 'ingresses') container.innerHTML = renderGenericTable(items, ['Name', 'Namespace', 'Class', 'Hosts', 'Age'], (x) => [x.name, x.namespace, x.className || x.type || 'nginx', (x.hosts || []).join(', ') || '—', x.age], 'ingresses', false, false, 'ingress');
      else if (section === 'namespaces') container.innerHTML = renderGenericTable(items, ['Name', 'Status', 'Age'], (x) => [x.name, x.status || 'Active', x.age], 'namespaces', true, false, 'namespace');
      else if (section === 'nodes') {
        container.innerHTML = renderGenericTable(items, ['Name', 'Status', 'Internal IP', 'Version', 'CPU', 'Memory', 'Age'], (x) => [x.name, x.status, x.internalIP || '—', x.version || '—', x.cpuCapacity || '—', x.memoryCapacity || '—', x.age], '', true, false, 'node');
        const readyWorkers = items.filter((n) => {
          const isReady = String(n.status || '').toLowerCase() === 'ready';
          const roles = (n.roles || []).map((r) => String(r).toLowerCase());
          return isReady && !roles.includes('control-plane') && !roles.includes('master');
        }).length;
        notifyNoWorkerNodes({ total: items.length, readyWorkerCount: readyWorkers });
      }
      else if (section === 'persistentvolumes') container.innerHTML = renderGenericTable(items, ['Name', 'Capacity', 'Access Modes', 'Reclaim', 'Status', 'Claim', 'Age'], (x) => [x.name, x.capacity || '—', (x.accessModes || []).join(', '), x.reclaimPolicy || '—', x.status || '—', x.claim || '—', x.age], 'persistentvolumes', true, false, 'persistentvolume');
      else if (section === 'persistentvolumeclaims') container.innerHTML = renderGenericTable(items, ['Name', 'Namespace', 'Status', 'Volume', 'Capacity', 'StorageClass', 'Age'], (x) => [x.name, x.namespace, x.status || '—', x.volume || '—', x.capacity || '—', x.storageClass || '—', x.age], 'persistentvolumeclaims', false, false, 'persistentvolumeclaim');
      else if (section === 'configmaps') container.innerHTML = renderGenericTable(items, ['Name', 'Namespace', 'Keys', 'Age'], (x) => [x.name, x.namespace, (x.keys || []).join(', ') || '0 keys', x.age], 'configmaps', false, false, 'configmap');
      else if (section === 'secrets') container.innerHTML = renderGenericTable(items, ['Name', 'Namespace', 'Type', 'Keys', 'Age'], (x) => [x.name, x.namespace, x.type || 'Opaque', (x.keys || []).join(', ') || '0 keys', x.age], 'secrets', false, true, 'secret');
      else if (section === 'jobs') container.innerHTML = renderGenericTable(items, ['Name', 'Namespace', 'Completions', 'Status', 'Image', 'Age'], (x) => [x.name, x.namespace, x.completions || '1/1', x.status || 'Succeeded', x.image || '—', x.age], 'jobs', false, false, 'job');
    } catch (err) {
      toast(`Failed to load ${section}: ${err.message}`, 'err');
    }
  }

  function renderServicesTable(list) {
    if (!list.length) return `<table class="k-table"><tbody><tr><td class="empty-cell">No services found.</td></tr></tbody></table>`;
    const rows = list
      .map((s) => {
        const portStr = (s.ports || []).map((p) => `${p.port}:${p.targetPort || p.port}/${p.protocol || 'TCP'}${p.nodePort ? ` (NP ${p.nodePort})` : ''}`).join(', ');
        return `
      <tr>
        <td><div class="name-cell">${statusIcon('Active')}<button class="res-link" data-yaml="services|${esc(s.namespace)}|${esc(s.name)}" type="button">${esc(s.name)}</button></div></td>
        <td>${esc(s.namespace)}</td>
        <td><span class="label-chip">${esc(s.type)}</span></td>
        <td class="mono">${esc(s.clusterIP || '—')}</td>
        <td class="mono">${esc(portStr || '—')}</td>
        <td>${esc(s.age || '—')}</td>
        <td class="row-actions">
          <button class="icon-action" data-menu="service|${esc(s.namespace)}|${esc(s.name)}" type="button" aria-label="Actions">${kebabSvg}</button>
        </td>
      </tr>`;
      })
      .join('');
    return `<table class="k-table"><thead><tr><th>Name</th><th>Namespace</th><th>Type</th><th>Cluster IP</th><th>Ports</th><th>Age</th><th></th></tr></thead><tbody>${rows}</tbody></table>`;
  }

  function renderGenericTable(list, headers, rowFn, deletableKind = '', clusterScoped = false, hideYaml = false, menuKind = '') {
    if (!list.length) return `<table class="k-table"><tbody><tr><td class="empty-cell">No resources found.</td></tr></tbody></table>`;
    const yamlKind = deletableKind || (menuKind ? `${menuKind}s` : '');
    const rows = list
      .map((item) => {
        const cells = rowFn(item);
        const nsToken = clusterScoped ? '_' : item.namespace || 'default';
        const first =
          yamlKind && !hideYaml
            ? `<button class="res-link" data-yaml="${esc(yamlKind)}|${esc(nsToken)}|${esc(item.name)}" type="button">${esc(cells[0])}</button>`
            : esc(cells[0]);
        const rest = cells.slice(1).map((c) => `<td>${esc(c)}</td>`).join('');
        const actionCell = menuKind
          ? `<td class="row-actions"><button class="icon-action" data-menu="${esc(menuKind)}|${esc(nsToken)}|${esc(item.name)}" type="button" aria-label="Actions">${kebabSvg}</button></td>`
          : deletableKind
            ? `<td class="row-actions"><button class="btn-outline btn-sm" data-del="${esc(deletableKind)}|${esc(nsToken)}|${esc(item.name)}" type="button">Delete</button></td>`
            : '';
        return `<tr><td><div class="name-cell">${statusIcon(item.status || 'Active')}${first}</div></td>${rest}${actionCell}</tr>`;
      })
      .join('');
    const extraTh = menuKind || deletableKind ? '<th></th>' : '';
    return `<table class="k-table"><thead><tr>${headers.map((h) => `<th>${esc(h)}</th>`).join('')}${extraTh}</tr></thead><tbody>${rows}</tbody></table>`;
  }

  async function refreshCurrent() {
    if (state.section === 'workloads') await loadOverview();
    else if (state.section === 'logsreader') await loadLogsReader();
    else if (state.section === 'terminal') await loadTerminalInfo();
    else if (state.section === 'credentials') await loadCredentials();
    else await loadSectionTable(state.section);
  }

  function switchSection(section, updateHash = true) {
    const target = SECTION_TITLES[section] ? section : 'workloads';
    state.section = target;
    if (updateHash && window.location.hash !== `#${target}`) {
      history.replaceState(null, '', `#${target}`);
    }
    $('#sectionTitle').textContent = SECTION_TITLES[target] || target;
    $$('[data-section]').forEach((el) => el.classList.toggle('active', el.dataset.section === target));
    $('#viewWorkloads').hidden = target !== 'workloads';
    $('#viewLogsReader').hidden = target !== 'logsreader';
    $('#viewTerminal').hidden = target !== 'terminal';
    $('#viewCredentials').hidden = target !== 'credentials';
    $('#viewTable').hidden = ['workloads', 'logsreader', 'terminal', 'credentials'].includes(target);
    closeRowMenu();
    refreshCurrent();
    if (target !== 'workloads' && target !== 'nodes') {
      checkWorkerNodesAndWarn(true);
    } else {
      state.lastNodeWarnKey = '';
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
    if (target === 'terminal') {
      setTimeout(() => $('#termInput')?.focus(), 40);
    }
  }

  // ============================================================
  // Interactive Shell Terminal Controller
  // ============================================================
  function appendTermWelcome(info) {
    const out = $('#termOutput');
    if (out.dataset.welcomed === '1') return;
    out.dataset.welcomed = '1';
    out.innerHTML = `<div class="term-welcome">Connected to <strong>${esc(info.hostname)}</strong> (${esc(info.platform)} · ${esc(info.shell)})<br/>Type any <strong>kubectl</strong>, <strong>docker</strong>, <strong>helm</strong>, or shell command below, or click a quick command chip.</div>`;
  }

  async function loadTerminalInfo() {
    try {
      const info = await api('/api/k8s/shell/info');
      state.termCwd = info.cwd || '';
      $('#termSessionMeta').textContent = `${info.hostname} (${info.platform}) · cwd: ${info.cwd}`;
      const chip = $('#termUserChip');
      if (info.activeUser) {
        const isSuper = info.activeUser.role === 'superuser';
        chip.textContent = `${info.activeUser.username} · ${isSuper ? 'Super User' : 'Normal'}${info.enforceReadOnlyForNormal && !isSuper ? ' (RO)' : ''}`;
        chip.className = `status-chip ${isSuper ? 'warn' : 'ok'}`;
        updateActiveUserBadge(info.activeUser);
      }
      $('#termPrompt').textContent = `${info.activeUser?.role === 'superuser' ? '#' : '$'}`;
      if (!info.enabled) {
        $('#termOutput').innerHTML = `<div class="term-stderr">Shell terminal is disabled (ENABLE_SHELL_TERMINAL=false).</div>`;
        $('#termInput').disabled = true;
        $('#termRunBtn').disabled = true;
        return;
      }
      appendTermWelcome(info);
    } catch (err) {
      toast(`Terminal unavailable: ${err.message}`, 'err');
    }
  }

  async function execShellCommand(rawCommand) {
    const cmd = String(rawCommand || '').trim();
    if (!cmd || state.termBusy) return;
    state.termBusy = true;
    $('#termRunBtn').disabled = true;
    $('#termRunBtn').textContent = '…';

    if (state.termHistory[0] !== cmd) state.termHistory.unshift(cmd);
    if (state.termHistory.length > 60) state.termHistory.length = 60;
    state.termHistIdx = -1;

    const out = $('#termOutput');
    const entry = document.createElement('div');
    entry.className = 'term-entry';
    const promptChar = $('#termPrompt').textContent || '$';
    entry.innerHTML = `<div class="term-cmd-line"><span class="term-cmd-prompt">${esc(promptChar)}</span><span class="term-cmd-text">${esc(cmd)}</span><span class="term-cmd-meta">running…</span></div>`;
    out.appendChild(entry);
    out.scrollTop = out.scrollHeight;

    try {
      const res = await api('/api/k8s/shell/exec', {
        method: 'POST',
        body: JSON.stringify({ command: cmd }),
      });
      if (res.cwd) {
        state.termCwd = res.cwd;
        const metaParts = $('#termSessionMeta').textContent.split(' · cwd:');
        $('#termSessionMeta').textContent = `${metaParts[0]} · cwd: ${res.cwd}`;
      }
      const metaEl = entry.querySelector('.term-cmd-meta');
      metaEl.textContent = `exit ${res.exitCode} · ${res.durationMs}ms`;
      if (res.exitCode !== 0) metaEl.classList.add('err');
      if (res.stdout) {
        const pre = document.createElement('pre');
        pre.className = 'term-stdout';
        pre.textContent = res.stdout;
        entry.appendChild(pre);
      }
      if (res.stderr) {
        const pre = document.createElement('pre');
        pre.className = 'term-stderr';
        pre.textContent = res.stderr;
        entry.appendChild(pre);
      }
    } catch (err) {
      const metaEl = entry.querySelector('.term-cmd-meta');
      metaEl.textContent = 'blocked / error';
      metaEl.classList.add('err');
      const pre = document.createElement('pre');
      pre.className = 'term-stderr';
      pre.textContent = err.message;
      entry.appendChild(pre);
    } finally {
      state.termBusy = false;
      $('#termRunBtn').disabled = false;
      $('#termRunBtn').textContent = 'RUN';
      out.scrollTop = out.scrollHeight;
    }
  }

  // ============================================================
  // Logs Reader Section (Pod Logs, OpsHub App Logs, Audit Trail)
  // ============================================================
  function renderLogPodOptions() {
    const pods = state.lrAllPods || [];
    const nsFilter = $('#lrNsSelect')?.value || 'all';
    const filtered = nsFilter === 'all' ? pods : pods.filter((p) => p.namespace === nsFilter);
    const sel = $('#lrPodSelect');
    const prev = sel.value;
    if (!filtered.length) {
      sel.innerHTML = `<option value="">No pods available</option>`;
      return;
    }
    const allOpt = `<option value="__all__">All pods (${filtered.length})</option>`;
    const podOpts = filtered
      .map((p) => `<option value="${esc(`${p.namespace}|${p.name}`)}">${esc(nsFilter === 'all' ? `${p.namespace} / ${p.name}` : p.name)}</option>`)
      .join('');
    sel.innerHTML = allOpt + podOpts;
    if (prev && Array.from(sel.options).some((o) => o.value === prev)) {
      sel.value = prev;
    } else {
      sel.value = '__all__';
    }
  }

  async function populateLogPodPicker() {
    try {
      const res = await api('/api/k8s/resources/pods?namespace=all');
      const pods = res.items || [];
      state.lrAllPods = pods;

      const nsSel = $('#lrNsSelect');
      if (nsSel) {
        const prevNs = nsSel.value || 'all';
        const namespaces = Array.from(new Set(pods.map((p) => p.namespace).filter(Boolean))).sort();
        nsSel.innerHTML =
          `<option value="all">All namespaces (${pods.length})</option>` +
          namespaces
            .map((ns) => {
              const count = pods.filter((p) => p.namespace === ns).length;
              return `<option value="${esc(ns)}">${esc(ns)} (${count})</option>`;
            })
            .join('');
        nsSel.value = namespaces.includes(prevNs) ? prevNs : 'all';
      }

      renderLogPodOptions();
    } catch (err) {
      toast(`Failed to load pod list: ${err.message}`, 'err');
    }
  }

  function renderAuditRows(entries) {
    if (!entries.length) {
      return `<table class="k-table"><tbody><tr><td class="empty-cell">No audit events recorded yet.</td></tr></tbody></table>`;
    }
    const rows = entries
      .map((e) => {
        const resCls = e.result === 'ok' ? 'ok' : e.result === 'denied' ? 'warn' : 'err';
        const roleCls = e.role === 'superuser' ? 'superuser' : 'normal';
        return `
          <tr>
            <td class="mono small muted">${esc(new Date(e.time).toLocaleString())}</td>
            <td><span class="mono">${esc(e.username)}</span> <span class="role-badge ${roleCls}">${esc(e.role === 'superuser' ? 'Super' : 'Normal')}</span></td>
            <td class="mono">${esc(e.action)}</td>
            <td><span class="status-chip ${resCls}">${esc(e.result)}</span></td>
            <td>${esc(e.message)}</td>
          </tr>`;
      })
      .join('');
    return `<table class="k-table"><thead><tr><th>Time</th><th>User</th><th>Action</th><th>Result</th><th>Message</th></tr></thead><tbody>${rows}</tbody></table>`;
  }

  async function loadLogsReader() {
    const tab = state.logTab;
    const isAudit = tab === 'audit';
    $('#lrNsPickerWrap').hidden = tab !== 'pod';
    $('#lrPodPickerWrap').hidden = tab !== 'pod';
    $('#lrTsWrap').hidden = tab !== 'pod';
    $('#lrOutput').hidden = isAudit;
    $('#lrAuditWrap').hidden = !isAudit;

    if (tab === 'pod') {
      await populateLogPodPicker();
      const val = $('#lrPodSelect').value;
      if (!val) {
        $('#lrSourceLabel').textContent = 'No pods found in selected namespace';
        $('#lrOutput').innerHTML = `<div class="log-empty">Deploy an app or switch namespace to read pod logs.</div>`;
        $('#lrLineCount').textContent = '0 lines';
        return;
      }
      const tail = $('#lrTailSelect').value;
      const ts = $('#lrTimestampsChk').checked;
      if (val === '__all__') {
        const nsFilter = $('#lrNsSelect')?.value || 'all';
        const targetPods = (state.lrAllPods || []).filter((p) => nsFilter === 'all' || p.namespace === nsFilter);
        const perPodTail = Math.max(15, Math.min(Number(tail) || 150, Math.ceil((Number(tail) || 150) / Math.max(1, targetPods.length))));
        try {
          const results = await Promise.allSettled(
            targetPods.map((p) =>
              api(`/api/k8s/pods/${encodeURIComponent(p.namespace)}/${encodeURIComponent(p.name)}/logs?tailLines=${perPodTail}&timestamps=${ts}`).then((res) => ({
                pod: p,
                logs: res.logs || '',
              }))
            )
          );
          const combined = [];
          for (const r of results) {
            if (r.status !== 'fulfilled' || !r.value.logs) continue;
            const prefix = nsFilter === 'all' ? `${r.value.pod.namespace}/${r.value.pod.name}` : r.value.pod.name;
            for (const line of r.value.logs.split('\n')) {
              if (line.trim()) combined.push(`[${prefix}] ${line}`);
            }
          }
          state.lrRaw = combined.join('\n');
          $('#lrSourceLabel').textContent = `pod://${nsFilter === 'all' ? '*' : nsFilter}/* (${targetPods.length} pods)`;
          const count = renderColoredLogs($('#lrOutput'), state.lrRaw, $('#lrSearchInput').value, $('#lrLevelSelect').value);
          $('#lrLineCount').textContent = `${count} lines`;
        } catch (err) {
          $('#lrOutput').innerHTML = `<div class="log-empty">Error: ${esc(err.message)}</div>`;
        }
        return;
      }
      const [ns, pod] = val.split('|');
      try {
        const res = await api(`/api/k8s/pods/${encodeURIComponent(ns)}/${encodeURIComponent(pod)}/logs?tailLines=${tail}&timestamps=${ts}`);
        state.lrRaw = res.logs || '';
        $('#lrSourceLabel').textContent = `pod://${ns}/${pod} (${res.container || 'main'})`;
        const count = renderColoredLogs($('#lrOutput'), state.lrRaw, $('#lrSearchInput').value, $('#lrLevelSelect').value);
        $('#lrLineCount').textContent = `${count} lines`;
      } catch (err) {
        $('#lrOutput').innerHTML = `<div class="log-empty">Error: ${esc(err.message)}</div>`;
      }
    } else if (tab === 'app') {
      try {
        const tail = $('#lrTailSelect').value;
        const res = await api(`/api/logs/app?limit=${tail}`);
        const lines = (res.logs || []).map((l) => {
          const lvl = String(l.level || 'info').toUpperCase();
          const rest = Object.entries(l)
            .filter(([k]) => !['time', 'level', 'msg'].includes(k))
            .map(([k, v]) => `${k}=${v}`)
            .join(' ');
          return `${l.time} [${lvl}] ${l.msg}${rest ? ' ' + rest : ''}`;
        });
        state.lrRaw = lines.join('\n');
        $('#lrSourceLabel').textContent = 'opshub://server-structured-logs';
        const count = renderColoredLogs($('#lrOutput'), state.lrRaw, $('#lrSearchInput').value, $('#lrLevelSelect').value);
        $('#lrLineCount').textContent = `${count} lines`;
      } catch (err) {
        $('#lrOutput').innerHTML = `<div class="log-empty">Error: ${esc(err.message)}</div>`;
      }
    } else {
      try {
        const res = await api(`/api/k8s/audit?limit=${$('#lrTailSelect').value}`);
        const q = ($('#lrSearchInput').value || '').trim().toLowerCase();
        const entries = (res.entries || []).filter(
          (e) => !q || `${e.username} ${e.role} ${e.action} ${e.result} ${e.message}`.toLowerCase().includes(q)
        );
        state.lrRaw = entries.map((e) => `${e.time} [${e.result.toUpperCase()}] ${e.username}(${e.role}) ${e.action}: ${e.message}`).join('\n');
        $('#lrSourceLabel').textContent = 'opshub://k8s-audit-trail';
        $('#lrAuditWrap').innerHTML = renderAuditRows(entries);
        $('#lrLineCount').textContent = `${entries.length} events`;
      } catch (err) {
        toast(`Failed to load audit trail: ${err.message}`, 'err');
      }
    }
  }

  // ============================================================
  // Credentials Section & Password Verification Modal
  // ============================================================
  async function loadCredentials() {
    try {
      const [credState, auditRes, status] = await Promise.all([
        api('/api/k8s/credentials'),
        api('/api/k8s/audit?limit=40'),
        api('/api/k8s/status'),
      ]);
      state.credState = credState;
      updateClusterBadge(status);
      updateActiveUserBadge(credState.activeUser);

      const active = credState.activeUser;
      const isSuper = active.role === 'superuser';
      $('#credActiveName').textContent = active.username;
      $('#credActiveRole').textContent = isSuper ? 'Super User' : 'Normal User';
      $('#credActiveRole').className = `role-badge ${isSuper ? 'superuser' : 'normal'}`;
      $('#credActivePwState').textContent = active.hasPassword ? 'Password protected' : 'No password set';
      $('#credActivePwState').className = `status-chip ${active.hasPassword ? 'ok' : 'warn'}`;
      $('#credActiveDesc').textContent = credState.sessionAuthenticated
        ? `Signed in via per-browser HttpOnly session as ${active.username} (${isSuper ? 'Super User' : 'Normal User'}).`
        : (active.description || 'Active execution context for Kubernetes portal operations.');
      if ($('#sessionSignOutBtn')) $('#sessionSignOutBtn').hidden = !credState.sessionAuthenticated;

      const roToggle = $('#policyReadOnlyToggle');
      roToggle.checked = Boolean(credState.enforceReadOnlyForNormal);
      $('#policyStateText').textContent = roToggle.checked ? 'Enabled (Read-Only)' : 'Disabled';

      $('#credProfilesGrid').innerHTML = credState.profiles
        .map((p) => {
          const roleCls = p.role === 'superuser' ? 'superuser' : 'normal';
          const isBuiltIn = p.id === 'normal' || p.id === 'superuser';
          return `
            <article class="cred-card ${roleCls} ${p.active ? 'active' : ''}">
              <div class="cred-card-head">
                <div>
                  <div class="cred-username">${esc(p.username)}</div>
                  <div class="cred-label">${esc(p.label)} ${p.active ? '· ACTIVE' : ''}</div>
                </div>
                <span class="role-badge ${roleCls}">${esc(p.role === 'superuser' ? 'Super User' : 'Normal')}</span>
              </div>
              <p class="small muted" style="margin:0">${esc(p.description || '')}</p>
              <dl class="cred-meta">
                <dt>Password</dt><dd>${p.hasPassword ? 'Protected ✓' : 'Not set'}</dd>
                <dt>K8s Token</dt><dd>${p.hasToken ? 'Encrypted ✓' : 'Default / none'}</dd>
                <dt>API Server</dt><dd>${esc(p.k8sServer || 'Auto / Cluster default')}</dd>
                <dt>Namespaces</dt><dd>${esc(p.allowedNamespaces || '*')}</dd>
              </dl>
              <div class="cred-actions">
                ${p.active
                  ? `<span class="status-chip ok">Currently Active</span>`
                  : `<button class="btn-primary btn-sm" data-cred-action="switch" data-id="${esc(p.id)}" type="button">Use This User</button>`}
                <button class="btn-outline btn-sm" data-cred-action="verify" data-id="${esc(p.id)}" type="button">Verify Password</button>
                <button class="btn-outline btn-sm" data-cred-action="edit" data-id="${esc(p.id)}" type="button">Edit</button>
                ${!isBuiltIn ? `<button class="btn-outline btn-sm" data-cred-action="delete" data-id="${esc(p.id)}" type="button">Delete</button>` : ''}
              </div>
            </article>`;
        })
        .join('');

      const entries = auditRes.entries || [];
      $('#credAuditCount').textContent = String(entries.length);
      $('#credAuditTable').innerHTML = renderAuditRows(entries);
    } catch (err) {
      toast(`Failed to load credentials: ${err.message}`, 'err');
    }
  }

  function promptPasswordModal({ title, message, userLabel, submitText, onSubmit }) {
    $('#credAuthTitle').textContent = title;
    $('#credAuthMessage').textContent = message;
    $('#credAuthUserDisplay').value = userLabel;
    $('#credAuthPassword').value = '';
    $('#credAuthError').hidden = true;
    $('#credAuthSubmitBtn').textContent = submitText || 'VERIFY & CONTINUE';
    state.authPrompt = onSubmit;
    $('#credAuthModal').showModal();
    setTimeout(() => $('#credAuthPassword').focus(), 40);
  }

  function openCredEditModal(profile = null) {
    const f = $('#credEditForm').elements;
    $('#credEditForm').reset();
    const isNew = !profile;
    $('#credEditTitle').textContent = isNew ? 'Add Kubernetes User Profile' : `Edit Credentials — ${profile.username}`;
    f.id.value = profile?.id || '';
    f.isNew.value = isNew ? '1' : '0';
    f.username.value = profile?.username || '';
    f.role.value = profile?.role || 'normal';
    f.label.value = profile?.label || '';
    f.allowedNamespaces.value = profile?.allowedNamespaces || (f.role.value === 'superuser' ? '*' : 'default');
    f.description.value = profile?.description || '';
    f.k8sServer.value = profile?.k8sServer || '';
    f.k8sContext.value = profile?.k8sContext || '';
    f.token.value = '';
    f.newPassword.value = '';
    f.currentPassword.value = '';

    const needsCurrent = Boolean(profile && profile.hasPassword);
    $('#credCurrentPwWrap').hidden = !needsCurrent;
    f.currentPassword.required = needsCurrent;
    $('#credClearTokenRow').hidden = !Boolean(profile && profile.hasToken);
    $('#credEditModal').showModal();
  }

  // Context menu
  function closeRowMenu() {
    $('#rowMenu').hidden = true;
    state.openMenuTarget = null;
  }

  function openRowMenu(btn, spec) {
    const [kind, ns, name, replicas] = spec.split('|');
    const menu = $('#rowMenu');
    let items = [];
    if (kind === 'deployment') {
      items = [
        `<button data-rm="logs" type="button">View logs</button>`,
        `<button data-rm="scale" type="button">Scale replicas…</button>`,
        `<button data-rm="restart" type="button">Restart deployment</button>`,
        `<button data-rm="yaml" type="button">View / Edit YAML</button>`,
        `<button data-rm="delete" class="danger" type="button">Delete</button>`,
      ];
    } else if (kind === 'replicaset') {
      items = [
        `<button data-rm="logs" type="button">View logs</button>`,
        `<button data-rm="scale" type="button">Scale replicas…</button>`,
        `<button data-rm="restart" type="button">Restart replica set</button>`,
        `<button data-rm="yaml" type="button">View / Edit YAML</button>`,
        `<button data-rm="delete" class="danger" type="button">Delete</button>`,
      ];
    } else if (kind === 'job') {
      items = [
        `<button data-rm="logs" type="button">View logs</button>`,
        `<button data-rm="yaml" type="button">View / Edit YAML</button>`,
        `<button data-rm="delete" class="danger" type="button">Delete</button>`,
      ];
    } else if (kind === 'pod') {
      items = [
        `<button data-rm="logs" type="button">View logs</button>`,
        `<button data-rm="yaml" type="button">View YAML</button>`,
        `<button data-rm="delete" class="danger" type="button">Delete pod</button>`,
      ];
    } else if (kind === 'node') {
      items = [`<button data-rm="yaml" type="button">View YAML</button>`];
    } else if (kind === 'secret' || kind === 'namespace' || kind === 'persistentvolume') {
      items = [
        `<button data-rm="yaml" type="button">View YAML</button>`,
        `<button data-rm="delete" class="danger" type="button">Delete</button>`,
      ];
    } else {
      items = [
        `<button data-rm="yaml" type="button">View / Edit YAML</button>`,
        `<button data-rm="delete" class="danger" type="button">Delete</button>`,
      ];
    }
    state.openMenuTarget = { kind, ns, name, replicas: Number(replicas || 0) };
    menu.innerHTML = items.join('');
    const rect = btn.getBoundingClientRect();
    menu.hidden = false;
    menu.style.top = `${Math.min(window.innerHeight - menu.offsetHeight - 10, rect.bottom + 4)}px`;
    menu.style.left = `${Math.max(10, Math.min(window.innerWidth - menu.offsetWidth - 10, rect.right - menu.offsetWidth))}px`;
  }

  // Form -> YAML preview
  function buildPreviewYamlFromForm() {
    const f = $('#deployForm').elements;
    const name = (f.name.value || 'my-app').trim().toLowerCase();
    const ns = (f.namespace.value || 'default').trim().toLowerCase();
    const image = (f.image.value || 'nginx:1.27-alpine').trim();
    const replicas = Number(f.replicas.value || 1);
    const port = Number(f.port.value || 80);
    const svcPort = Number(f.servicePort.value || port);
    const svcType = f.serviceType.value;
    const envLines = (f.env.value || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#') && l.includes('='))
      .map((l) => {
        const i = l.indexOf('=');
        return `            - name: ${l.slice(0, i).trim()}\n              value: ${JSON.stringify(l.slice(i + 1).trim())}`;
      });
    const probe = (f.probePath.value || '').trim();
    const ingHost = (f.ingressHost.value || '').trim();

    let out = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: ${name}
  namespace: ${ns}
  labels:
    app: ${name}
spec:
  replicas: ${replicas}
  selector:
    matchLabels:
      app: ${name}
  template:
    metadata:
      labels:
        app: ${name}
    spec:
      containers:
        - name: ${name}
          image: ${image}
          ports:
            - name: http
              containerPort: ${port}
${envLines.length ? `          env:\n${envLines.join('\n')}\n` : ''}          resources:
            requests:
              cpu: ${f.cpuReq.value || '50m'}
              memory: ${f.memReq.value || '64Mi'}
            limits:
              cpu: ${f.cpuLim.value || '250m'}
              memory: ${f.memLim.value || '256Mi'}`;
    if (probe) {
      out += `
          readinessProbe:
            httpGet:
              path: ${probe}
              port: http`;
    }
    if (f.createService.checked) {
      out += `
---
apiVersion: v1
kind: Service
metadata:
  name: ${name}
  namespace: ${ns}
spec:
  type: ${svcType}
  selector:
    app: ${name}
  ports:
    - name: http
      port: ${svcPort}
      targetPort: ${port}`;
    }
    if (ingHost) {
      out += `
---
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: ${name}
  namespace: ${ns}
spec:
  ingressClassName: nginx
  rules:
    - host: ${ingHost}
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: ${name}
                port:
                  number: ${svcPort}`;
    }
    return out;
  }

  function collectDeployPayload() {
    const f = $('#deployForm').elements;
    return {
      name: f.name.value,
      namespace: f.namespace.value,
      image: f.image.value,
      replicas: Number(f.replicas.value),
      port: Number(f.port.value),
      servicePort: Number(f.servicePort.value),
      serviceType: f.serviceType.value,
      cpuReq: f.cpuReq.value,
      cpuLim: f.cpuLim.value,
      memReq: f.memReq.value,
      memLim: f.memLim.value,
      probePath: f.probePath.value,
      ingressHost: f.ingressHost.value,
      env: f.env.value,
      createService: f.createService.checked,
      nonRoot: f.nonRoot.checked,
    };
  }

  async function submitDeploy() {
    try {
      const res = await api('/api/k8s/deploy', {
        method: 'POST',
        body: JSON.stringify(collectDeployPayload()),
      });
      $('#createModal').close();
      state.namespace = $('#deployForm').elements.namespace.value || 'default';
      toast(`Deployed ${res.applied.map((a) => `${a.kind}/${a.name}`).join(', ')}`);
      refreshCurrent();
    } catch (err) {
      toast(`Deploy failed: ${err.message}`, 'err');
    }
  }

  // Logs modal
  async function fetchLogs() {
    const { kind = 'pods', namespace, pod } = state.activeLogs;
    if (!namespace || !pod) return;
    try {
      const tail = $('#logsTailSelect').value;
      const ts = $('#logsTimestamps').checked;
      const endpoint =
        kind === 'pods'
          ? `/api/k8s/pods/${encodeURIComponent(namespace)}/${encodeURIComponent(pod)}/logs`
          : `/api/k8s/${encodeURIComponent(kind)}/${encodeURIComponent(namespace)}/${encodeURIComponent(pod)}/logs`;
      const res = await api(`${endpoint}?tailLines=${tail}&timestamps=${ts}`);
      state.activeLogs.raw = res.logs || '(empty)';
      renderFilteredLogs();
    } catch (err) {
      $('#logsOutput').textContent = `Error loading logs: ${err.message}`;
    }
  }

  function renderFilteredLogs() {
    renderColoredLogs($('#logsOutput'), state.activeLogs.raw || '', $('#logsSearch').value, 'all');
  }

  function openLogsModal(namespace, pod, kind = 'pods') {
    state.activeLogs = { kind: kind || 'pods', namespace, pod, raw: '' };
    $('#logsPodLabel').textContent = kind === 'pods' ? `${namespace} / ${pod}` : `${kind.replace(/s$/, '')}: ${namespace} / ${pod}`;
    $('#logsOutput').innerHTML = `<div class="log-empty">Loading logs…</div>`;
    $('#logsModal').showModal();
    fetchLogs();
  }

  let syncRawYaml = () => {};
  let syncEditYaml = () => {};

  function renderPreviewYaml() {
    const text = buildPreviewYamlFromForm();
    $('#yamlPreviewOut').innerHTML = highlightYaml(text);
    updateLineNumbers($('#yamlPreviewGutter'), text);
  }

  async function openYamlModal(kind, namespace, name) {
    try {
      const res = await api(`/api/k8s/yaml?kind=${encodeURIComponent(kind)}&namespace=${encodeURIComponent(namespace)}&name=${encodeURIComponent(name)}`);
      state.activeYaml = { kind, namespace, name };
      $('#yamlModalTitle').textContent = `${kind} YAML`;
      $('#yamlModalSub').textContent = `${namespace} / ${name}`;
      $('#editYamlArea').value = res.yaml;
      syncEditYaml();
      $('#yamlModal').showModal();
    } catch (err) {
      toast(`Could not load YAML: ${err.message}`, 'err');
    }
  }

  function startPolling() {
    clearInterval(state.pollTimer);
    if (!$('#autoRefreshChk').checked) return;
    state.pollTimer = setInterval(() => {
      if (!document.hidden && !$('#createModal').open && !$('#yamlModal').open) {
        refreshCurrent();
      }
    }, 8000);
  }

  function bindEvents() {
    $('#menuToggle').addEventListener('click', () => $('.k8s-shell').classList.toggle('collapsed'));
    $('#refreshBtn').addEventListener('click', async () => {
      const btn = $('#refreshBtn');
      btn.classList.add('spinning');
      try {
        await refreshCurrent();
        toast(`Refreshed ${SECTION_TITLES[state.section] || state.section}`, 'ok');
      } finally {
        setTimeout(() => btn.classList.remove('spinning'), 300);
      }
    });
    $('#autoRefreshChk').addEventListener('change', startPolling);

    $('#clusterStatusBtn').addEventListener('click', async () => {
      toast('Checking Kubernetes cluster connectivity…');
      try {
        const status = await api('/api/k8s/reconnect', { method: 'POST' });
        updateClusterBadge(status);
        toast(status.mode === 'live' ? `Connected to ${status.clusterName}` : `Running in simulation: ${status.reason}`);
        refreshCurrent();
      } catch (err) {
        toast(err.message, 'err');
      }
    });

    $('#nsSelect').addEventListener('change', async (e) => {
      state.namespace = e.target.value;
      localStorage.setItem('opshub-k8s-namespace', state.namespace);
      if (state.section === 'logsreader' && state.logTab === 'pod') {
        await populateLogPodPicker();
      }
      refreshCurrent();
      if (state.section !== 'workloads' && state.section !== 'nodes') {
        checkWorkerNodesAndWarn(true);
      } else {
        state.lastNodeWarnKey = '';
      }
    });

    window.addEventListener('hashchange', () => {
      const hashSection = window.location.hash.replace(/^#/, '');
      if (SECTION_TITLES[hashSection] && hashSection !== state.section) {
        switchSection(hashSection, false);
      }
    });

    $$('[data-section]').forEach((btn) =>
      btn.addEventListener('click', () => switchSection(btn.dataset.section))
    );

    $('#depFilter').addEventListener('input', () => state.overview && loadOverview());
    $('#podFilter').addEventListener('input', () => state.overview && loadOverview());
    $('#eventsLimitSelect')?.addEventListener('change', (e) => {
      state.eventsLimit = Number(e.target.value) || 5;
      if (state.overview) renderOverviewEvents();
    });
    $('#viewAllEventsBtn')?.addEventListener('click', () => {
      if ($('#allEventsFilter')) $('#allEventsFilter').value = '';
      renderAllEventsModal();
      $('#eventsModal').showModal();
    });
    $('#allEventsFilter')?.addEventListener('input', renderAllEventsModal);
    $('#tableFilter').addEventListener('input', () => state.section !== 'workloads' && loadSectionTable(state.section));

    // New namespace button
    $('#newNsBtn').addEventListener('click', async () => {
      const name = prompt('Enter new namespace name (lowercase letters, numbers, hyphens):');
      if (!name) return;
      try {
        await api('/api/k8s/namespaces', { method: 'POST', body: JSON.stringify({ name }) });
        toast(`Namespace "${name}" created`);
        refreshCurrent();
      } catch (err) {
        toast(err.message, 'err');
      }
    });

    // + Add Node (Super User only)
    async function fetchAndShowAddNode() {
      try {
        const res = await api('/api/k8s/nodes/join-command', { method: 'POST' });
        $('#nodeJoinCmdOutput').value = res.joinCommand || '';
        $('#nodeCpCmdOutput').value = res.controlPlaneCommand || 'sudo kubeadm token create --print-join-command';
        $('#nodeVerifyCmdOutput').value = res.verifyCommand || 'kubectl get nodes -o wide';
        if (res.source === 'kubeadm') {
          $('#addNodeSourceLabel').textContent = `Live token generated · Control Plane: ${res.controlPlaneHost}`;
          $('#addNodeHint').innerHTML = `Fresh 24-hour join token generated from <code>kubeadm</code>. Run command <strong>#1</strong> as root/sudo on the new client node to join the cluster.`;
        } else {
          $('#addNodeSourceLabel').textContent = `Template mode · Control Plane: ${res.controlPlaneHost}`;
          $('#addNodeHint').innerHTML = `<code>kubeadm</code> could not be executed directly by the OpsHub process (${esc(res.reason || 'permission/not installed')}). Run command <strong>#2</strong> on your Control Plane server first to print the live token, then run <strong>#1</strong> on the client node.`;
        }
        if (!$('#addNodeModal').open) $('#addNodeModal').showModal();
      } catch (err) {
        toast(err.message, 'err');
      }
    }

    $('#addNodeBtn')?.addEventListener('click', async () => {
      try {
        const cred = await api('/api/k8s/credentials');
        state.credState = cred;
        if (cred.activeUser?.role === 'superuser') {
          return fetchAndShowAddNode();
        }
        const su = (cred.profiles || []).find((p) => p.id === 'superuser');
        if (!su) return toast('Super User profile not found', 'err');
        if (!su.hasPassword) {
          await api('/api/k8s/credentials/switch', { method: 'POST', body: JSON.stringify({ id: 'superuser', password: '' }) });
          return fetchAndShowAddNode();
        }
        promptPasswordModal({
          title: 'Super User Authorization Required',
          message: 'Only Super User can generate a cluster node join command. Enter Super User password to switch & continue.',
          userLabel: `${su.username} (Super User)`,
          submitText: 'AUTHORIZE & GENERATE',
          onSubmit: async (password) => {
            const sw = await api('/api/k8s/credentials/switch', {
              method: 'POST',
              body: JSON.stringify({ id: 'superuser', password }),
            });
            updateClusterBadge(sw.clusterStatus);
            await fetchAndShowAddNode();
          },
        });
      } catch (err) {
        toast(err.message, 'err');
      }
    });

    $('#regenNodeJoinBtn')?.addEventListener('click', fetchAndShowAddNode);
    $('#copyNodeJoinBtn')?.addEventListener('click', () => copyText($('#nodeJoinCmdOutput').value, 'Node join command copied'));
    $('#copyNodeCpBtn')?.addEventListener('click', () => copyText($('#nodeCpCmdOutput').value, 'Control-plane command copied'));
    $('#copyNodeVerifyBtn')?.addEventListener('click', () => copyText($('#nodeVerifyCmdOutput').value, 'Verify command copied'));

    // Global click delegation for tables & context menus
    document.addEventListener('click', async (e) => {
      const yamlBtn = e.target.closest('[data-yaml]');
      if (yamlBtn) {
        const [kind, ns, name] = yamlBtn.dataset.yaml.split('|');
        return openYamlModal(kind, ns, name);
      }

      const logsBtn = e.target.closest('[data-logs]');
      if (logsBtn) {
        const [ns, pod] = logsBtn.dataset.logs.split('|');
        return openLogsModal(ns, pod);
      }

      const delBtn = e.target.closest('[data-del]');
      if (delBtn) {
        const [kind, ns, name] = delBtn.dataset.del.split('|');
        if (!confirm(`Delete ${kind} "${name}"?`)) return;
        try {
          await api(`/api/k8s/resources/${encodeURIComponent(kind)}/${encodeURIComponent(ns)}/${encodeURIComponent(name)}`, { method: 'DELETE' });
          toast(`Deleted ${kind}/${name}`);
          refreshCurrent();
        } catch (err) {
          toast(err.message, 'err');
        }
        return;
      }

      const menuBtn = e.target.closest('[data-menu]');
      if (menuBtn) {
        e.stopPropagation();
        return openRowMenu(menuBtn, menuBtn.dataset.menu);
      }

      const closeBtn = e.target.closest('[data-close]');
      if (closeBtn) {
        $(`#${closeBtn.dataset.close}`).close();
        if (closeBtn.dataset.close === 'logsModal') {
          clearInterval(state.logsTimer);
          $('#logsAuto').checked = false;
        }
        return;
      }

      if (!e.target.closest('#rowMenu')) closeRowMenu();
    });

    // Close any modal popup when clicking outside its content (on the backdrop)
    $$('dialog.modal').forEach((dlg) => {
      dlg.addEventListener('click', (e) => {
        if (e.target === dlg && dlg.id !== 'superSetupModal') {
          dlg.close();
          if (dlg.id === 'logsModal') {
            clearInterval(state.logsTimer);
            $('#logsAuto').checked = false;
          }
        }
      });
    });

    // Row menu actions
    $('#rowMenu').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-rm]');
      if (!btn || !state.openMenuTarget) return;
      const { kind, ns, name, replicas } = state.openMenuTarget;
      const act = btn.dataset.rm;
      closeRowMenu();

      if (act === 'scale') {
        state.scaleKind = kind;
        const f = $('#scaleForm').elements;
        f.namespace.value = ns;
        f.name.value = name;
        f.replicas.value = replicas;
        $('#scaleRange').value = Math.min(20, replicas);
        $('#scaleTargetLabel').textContent = `${kind}: ${ns}/${name}`;
        $('#scaleCurrentVal').textContent = String(replicas);
        $('#scaleModal').showModal();
      } else if (act === 'restart') {
        try {
          const targetKind = kind === 'replicaset' ? 'replicasets' : 'deployments';
          await api(`/api/k8s/${targetKind}/${encodeURIComponent(ns)}/${encodeURIComponent(name)}/restart`, { method: 'POST' });
          toast(`Restart triggered for ${kind} ${ns}/${name}`);
          refreshCurrent();
        } catch (err) {
          toast(err.message, 'err');
        }
      } else if (act === 'logs') {
        const logKind = kind === 'pod' ? 'pods' : `${kind}s`;
        openLogsModal(ns, name, logKind);
      } else if (act === 'yaml') {
        const pluralKind = kind === 'ingress' ? 'ingresses' : `${kind}s`;
        openYamlModal(pluralKind, ns, name);
      } else if (act === 'delete') {
        const pluralKind = kind === 'ingress' ? 'ingresses' : `${kind}s`;
        const targetLabel = ns === '_' ? name : `${ns}/${name}`;
        if (!confirm(`Delete ${kind} "${targetLabel}"?`)) return;
        try {
          await api(`/api/k8s/resources/${encodeURIComponent(pluralKind)}/${encodeURIComponent(ns)}/${encodeURIComponent(name)}`, { method: 'DELETE' });
          toast(`Deleted ${kind}/${name}`);
          refreshCurrent();
        } catch (err) {
          toast(err.message, 'err');
        }
      }
    });

    // Clicking the Kubernetes logo lands directly on Workloads homepage
    $('#k8sHomeLogo')?.addEventListener('click', (e) => {
      e.preventDefault();
      switchSection('workloads');
    });

    // Topbar active user pill opens Credentials
    $('#activeUserPill')?.addEventListener('click', () => switchSection('credentials'));

    // Helper to switch active tab in + CREATE modal
    function selectCreateTab(tab) {
      $$('[data-ctab]').forEach((b) => b.classList.toggle('active', b.dataset.ctab === tab));
      $$('[data-ctab-panel]').forEach((p) => p.classList.toggle('active', p.dataset.ctabPanel === tab));
      if (tab === 'preview') renderPreviewYaml();
      if (tab === 'yaml') syncRawYaml();
    }

    function loadYamlObjectTemplate(objectKey, badgeText = '') {
      const sel = $('#yamlObjectSelect');
      if (sel && Array.from(sel.options).some((o) => o.value === objectKey)) {
        sel.value = objectKey;
      }
      $('#rawYamlInput').value = getYamlTemplate(objectKey, state.namespace);
      const badge = $('#yamlContextBadge');
      if (badge) {
        badge.textContent = badgeText || `Template: ${sel?.selectedOptions?.[0]?.textContent || objectKey}`;
      }
      syncRawYaml();
    }

    // Context-aware + CREATE modal
    $('#openCreateBtn').addEventListener('click', () => {
      renderPreviewYaml();
      const detectedKey = SECTION_TO_YAML_KEY[state.section];
      if (detectedKey) {
        loadYamlObjectTemplate(detectedKey, `Auto-detected: ${SECTION_TITLES[state.section] || detectedKey}`);
        selectCreateTab('yaml');
      } else {
        loadYamlObjectTemplate('app', 'Default template: Full App');
        selectCreateTab('form');
      }
      $('#createModal').showModal();
      if (detectedKey) {
        setTimeout(() => syncRawYaml(), 20);
      }
    });

    $$('[data-ctab]').forEach((btn) =>
      btn.addEventListener('click', () => selectCreateTab(btn.dataset.ctab))
    );

    $('#yamlObjectSelect')?.addEventListener('change', (e) => {
      loadYamlObjectTemplate(e.target.value);
    });

    $$('[data-tpl]').forEach((btn) =>
      btn.addEventListener('click', () => {
        loadYamlObjectTemplate(btn.dataset.tpl);
      })
    );

    // Shell Terminal event wiring
    $('#termForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const input = $('#termInput');
      const cmd = input.value;
      input.value = '';
      execShellCommand(cmd);
    });

    $('#termInput')?.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (state.termHistIdx < state.termHistory.length - 1) {
          state.termHistIdx++;
          e.target.value = state.termHistory[state.termHistIdx] || '';
        }
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (state.termHistIdx > 0) {
          state.termHistIdx--;
          e.target.value = state.termHistory[state.termHistIdx] || '';
        } else {
          state.termHistIdx = -1;
          e.target.value = '';
        }
      } else if (e.key === 'l' && e.ctrlKey) {
        e.preventDefault();
        $('#termOutput').innerHTML = '';
      }
    });

    $$('[data-cmd]').forEach((btn) =>
      btn.addEventListener('click', () => {
        $('#termInput').value = btn.dataset.cmd;
        execShellCommand(btn.dataset.cmd);
        $('#termInput').value = '';
      })
    );

    $('#termClearBtn')?.addEventListener('click', () => {
      $('#termOutput').innerHTML = '';
      $('#termOutput').dataset.welcomed = '0';
      loadTerminalInfo();
    });

    $('#termCopyBtn')?.addEventListener('click', () => {
      copyText($('#termOutput').innerText || '', 'Terminal output copied');
    });

    $('#deployForm').addEventListener('submit', (e) => {
      e.preventDefault();
      submitDeploy();
    });
    $('#deployFromPreviewBtn').addEventListener('click', submitDeploy);
    $('#copyPreviewBtn').addEventListener('click', () => copyText(buildPreviewYamlFromForm(), 'YAML copied'));

    $('#applyRawYamlBtn').addEventListener('click', async () => {
      try {
        const ns = state.namespace === 'all' ? 'default' : state.namespace;
        const res = await api('/api/k8s/apply', {
          method: 'POST',
          body: JSON.stringify({ yaml: $('#rawYamlInput').value, namespace: ns }),
        });
        $('#createModal').close();
        toast(`Applied ${res.applied.map((a) => `${a.kind}/${a.name}`).join(', ')}`);
        refreshCurrent();
      } catch (err) {
        toast(`Apply failed: ${err.message}`, 'err');
      }
    });

    // Scale modal
    $('#scaleRange').addEventListener('input', (e) => { $('#scaleNumber').value = e.target.value; });
    $('#scaleNumber').addEventListener('input', (e) => { $('#scaleRange').value = Math.min(20, Number(e.target.value) || 0); });
    $('#scaleForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target.elements;
      const targetKind = state.scaleKind === 'replicaset' ? 'replicasets' : 'deployments';
      try {
        await api(`/api/k8s/${targetKind}/${encodeURIComponent(f.namespace.value)}/${encodeURIComponent(f.name.value)}/scale`, {
          method: 'POST',
          body: JSON.stringify({ replicas: Number(f.replicas.value) }),
        });
        $('#scaleModal').close();
        toast(`Scaled ${f.name.value} to ${f.replicas.value} replica(s)`);
        refreshCurrent();
      } catch (err) {
        toast(err.message, 'err');
      }
    });

    // Logs controls (modal)
    $('#logsTailSelect').addEventListener('change', fetchLogs);
    $('#logsTimestamps').addEventListener('change', fetchLogs);
    $('#logsSearch').addEventListener('input', renderFilteredLogs);
    $('#logsRefreshBtn').addEventListener('click', fetchLogs);
    $('#logsCopyBtn').addEventListener('click', () => copyText(state.activeLogs.raw || '', 'Logs copied'));
    $('#logsDownloadBtn').addEventListener('click', () => downloadFile(`${state.activeLogs.pod || 'pod'}.log`, state.activeLogs.raw || ''));
    $('#logsAuto').addEventListener('change', (e) => {
      clearInterval(state.logsTimer);
      if (e.target.checked) state.logsTimer = setInterval(fetchLogs, 3000);
    });

    // Logs Reader section controls
    $$('[data-logtab]').forEach((btn) =>
      btn.addEventListener('click', async () => {
        state.logTab = btn.dataset.logtab;
        $$('[data-logtab]').forEach((b) => b.classList.toggle('active', b === btn));
        if (state.logTab === 'pod') await populateLogPodPicker();
        loadLogsReader();
      })
    );
    $('#lrNsSelect')?.addEventListener('change', () => {
      renderLogPodOptions();
      loadLogsReader();
    });
    $('#lrPodSelect')?.addEventListener('change', loadLogsReader);
    $('#lrTailSelect')?.addEventListener('change', loadLogsReader);
    $('#lrTimestampsChk')?.addEventListener('change', loadLogsReader);
    $('#lrRefreshBtn')?.addEventListener('click', async () => {
      if (state.logTab === 'pod') await populateLogPodPicker();
      loadLogsReader();
    });
    $('#lrLevelSelect')?.addEventListener('change', () => {
      if (state.logTab !== 'audit') {
        const count = renderColoredLogs($('#lrOutput'), state.lrRaw, $('#lrSearchInput').value, $('#lrLevelSelect').value);
        $('#lrLineCount').textContent = `${count} lines`;
      }
    });
    $('#lrSearchInput')?.addEventListener('input', () => {
      if (state.logTab === 'audit') loadLogsReader();
      else {
        const count = renderColoredLogs($('#lrOutput'), state.lrRaw, $('#lrSearchInput').value, $('#lrLevelSelect').value);
        $('#lrLineCount').textContent = `${count} lines`;
      }
    });
    $('#lrCopyBtn')?.addEventListener('click', () => copyText(state.lrRaw || '', 'Logs copied'));
    $('#lrDownloadBtn')?.addEventListener('click', () => downloadFile(`opshub-${state.logTab}.log`, state.lrRaw || ''));
    $('#lrAutoRefresh')?.addEventListener('change', (e) => {
      clearInterval(state.lrTimer);
      if (e.target.checked) {
        state.lrTimer = setInterval(() => {
          if (state.section === 'logsreader' && !document.hidden) loadLogsReader();
        }, 4000);
      }
    });

    // Credentials section controls
    async function triggerSwitch(profileId) {
      const profile = state.credState?.profiles?.find((p) => p.id === profileId);
      if (!profile) return;
      if (!profile.hasPassword) {
        try {
          const res = await api('/api/k8s/credentials/switch', {
            method: 'POST',
            body: JSON.stringify({ id: profile.id, password: '' }),
          });
          updateClusterBadge(res.clusterStatus);
          toast(`Switched execution context to ${profile.username} (${profile.role})`);
          loadCredentials();
        } catch (err) {
          toast(err.message, 'err');
        }
        return;
      }
      promptPasswordModal({
        title: `Switch to ${profile.role === 'superuser' ? 'Super User' : 'Normal User'}`,
        message: `Enter password for "${profile.username}" to switch the active Kubernetes execution context.`,
        userLabel: `${profile.username} (${profile.role})`,
        submitText: 'VERIFY & SWITCH',
        onSubmit: async (password) => {
          const res = await api('/api/k8s/credentials/switch', {
            method: 'POST',
            body: JSON.stringify({ id: profile.id, password }),
          });
          updateClusterBadge(res.clusterStatus);
          toast(`Authenticated & switched to ${profile.username}`);
          loadCredentials();
        },
      });
    }

    $('#quickSwitchNormalBtn')?.addEventListener('click', () => triggerSwitch('normal'));
    $('#quickSwitchSuperBtn')?.addEventListener('click', () => triggerSwitch('superuser'));
    $('#addCredProfileBtn')?.addEventListener('click', () => openCredEditModal(null));
    $('#sessionSignInBtn')?.addEventListener('click', () => {
      $('#sessionLoginError').hidden = true;
      $('#sessionLoginForm').reset();
      $('#sessionLoginModal').showModal();
    });
    $('#sessionSignOutBtn')?.addEventListener('click', async () => {
      try {
        await api('/api/auth/logout', { method: 'POST' });
        toast('Signed out of personal session');
        refreshCurrent();
      } catch (err) {
        toast(err.message, 'err');
      }
    });
    $('#sessionLoginForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target.elements;
      const errEl = $('#sessionLoginError');
      errEl.hidden = true;
      try {
        const res = await api('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ username: f.username.value, password: f.password.value }),
        });
        $('#sessionLoginModal').close();
        updateActiveUserBadge(res.user);
        toast(`Signed in as ${res.user.username} (${res.user.role})`);
        refreshCurrent();
      } catch (err) {
        errEl.textContent = err.message || 'Sign in failed';
        errEl.hidden = false;
      }
    });

    $('#policyReadOnlyToggle')?.addEventListener('change', async (e) => {
      const desired = e.target.checked;
      const su = state.credState?.profiles?.find((p) => p.id === 'superuser');
      if (su && su.hasPassword) {
        e.target.checked = !desired; // revert until password verified
        promptPasswordModal({
          title: 'Super User Verification Required',
          message: `Enter Super User password to ${desired ? 'enable' : 'disable'} read-only enforcement for Normal User.`,
          userLabel: `${su.username} (superuser)`,
          submitText: 'UPDATE POLICY',
          onSubmit: async (password) => {
            await api('/api/k8s/credentials/policy', {
              method: 'POST',
              body: JSON.stringify({ enforceReadOnlyForNormal: desired, password }),
            });
            toast(`Read-only mode ${desired ? 'enabled' : 'disabled'} for Normal User`);
            loadCredentials();
          },
        });
      } else {
        try {
          await api('/api/k8s/credentials/policy', {
            method: 'POST',
            body: JSON.stringify({ enforceReadOnlyForNormal: desired, password: '' }),
          });
          toast(`Read-only mode ${desired ? 'enabled' : 'disabled'} for Normal User`);
          loadCredentials();
        } catch (err) {
          e.target.checked = !desired;
          toast(err.message, 'err');
        }
      }
    });

    $('#credProfilesGrid')?.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-cred-action]');
      if (!btn) return;
      const { credAction, id } = btn.dataset;
      const profile = state.credState?.profiles?.find((p) => p.id === id);
      if (!profile) return;

      if (credAction === 'switch') return triggerSwitch(id);
      if (credAction === 'edit') return openCredEditModal(profile);
      if (credAction === 'verify') {
        if (!profile.hasPassword) {
          toast(`No password is set on "${profile.username}". Click Edit to set one.`);
          return;
        }
        promptPasswordModal({
          title: 'Verify User Credentials',
          message: 'Enter password to verify credentials match the stored hash.',
          userLabel: `${profile.username} (${profile.role})`,
          submitText: 'VERIFY',
          onSubmit: async (password) => {
            await api('/api/k8s/credentials/verify', {
              method: 'POST',
              body: JSON.stringify({ id: profile.id, password }),
            });
            toast(`Credentials verified for ${profile.username}`);
            loadCredentials();
          },
        });
      }
      if (credAction === 'delete') {
        if (!confirm(`Delete profile "${profile.username}"?`)) return;
        if (profile.hasPassword) {
          promptPasswordModal({
            title: 'Confirm Profile Deletion',
            message: `Enter password for "${profile.username}" to delete this profile.`,
            userLabel: `${profile.username} (${profile.role})`,
            submitText: 'DELETE PROFILE',
            onSubmit: async (password) => {
              await api(`/api/k8s/credentials/${encodeURIComponent(id)}`, {
                method: 'DELETE',
                body: JSON.stringify({ password }),
              });
              toast(`Deleted profile ${profile.username}`);
              loadCredentials();
            },
          });
        } else {
          try {
            await api(`/api/k8s/credentials/${encodeURIComponent(id)}`, { method: 'DELETE', body: JSON.stringify({}) });
            toast(`Deleted profile ${profile.username}`);
            loadCredentials();
          } catch (err) {
            toast(err.message, 'err');
          }
        }
      }
    });

    $('#credEditForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target.elements;
      const isNew = f.isNew.value === '1';
      const payload = {
        username: f.username.value,
        role: f.role.value,
        label: f.label.value,
        allowedNamespaces: f.allowedNamespaces.value,
        description: f.description.value,
        k8sServer: f.k8sServer.value,
        k8sContext: f.k8sContext.value,
        token: f.token.value,
        newPassword: f.newPassword.value,
        currentPassword: f.currentPassword.value,
        clearToken: f.clearToken.checked,
      };
      try {
        if (isNew) {
          await api('/api/k8s/credentials', { method: 'POST', body: JSON.stringify(payload) });
          toast(`Added user profile "${payload.username}"`);
        } else {
          await api(`/api/k8s/credentials/${encodeURIComponent(f.id.value)}`, {
            method: 'PUT',
            body: JSON.stringify(payload),
          });
          toast(`Updated credentials for "${payload.username}"`);
        }
        $('#credEditModal').close();
        loadCredentials();
      } catch (err) {
        toast(err.message, 'err');
      }
    });

    $('#credAuthForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const pw = $('#credAuthPassword').value;
      const errEl = $('#credAuthError');
      errEl.hidden = true;
      try {
        if (typeof state.authPrompt === 'function') {
          await state.authPrompt(pw);
        }
        $('#credAuthModal').close();
      } catch (err) {
        errEl.textContent = err.message || 'Verification failed';
        errEl.hidden = false;
        $('#credAuthPassword').select();
      }
    });

    $('#superSetupForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target.elements;
      const errEl = $('#superSetupError');
      errEl.hidden = true;
      const pw = f.password.value;
      if (pw !== f.confirmPassword.value) {
        errEl.textContent = 'Passwords do not match.';
        errEl.hidden = false;
        return;
      }
      try {
        await api('/api/k8s/credentials/setup-superuser', {
          method: 'POST',
          body: JSON.stringify({ username: f.username.value, password: pw }),
        });
        if (f.enforceReadOnly.checked) {
          await api('/api/k8s/credentials/policy', {
            method: 'POST',
            body: JSON.stringify({ enforceReadOnlyForNormal: true, password: pw }),
          });
        }
        $('#superSetupModal').close();
        toast('Super User password configured!');
        if (state.section === 'credentials') loadCredentials();
      } catch (err) {
        errEl.textContent = err.message || 'Setup failed';
        errEl.hidden = false;
      }
    });

    // Resource YAML editor
    $('#copyResourceYamlBtn').addEventListener('click', () => copyText($('#editYamlArea').value, 'YAML copied'));
    $('#downloadResourceYamlBtn').addEventListener('click', () => downloadFile(`${state.activeYaml.name || 'resource'}.yaml`, $('#editYamlArea').value));
    $('#applyEditedYamlBtn').addEventListener('click', async () => {
      try {
        await api('/api/k8s/apply', {
          method: 'POST',
          body: JSON.stringify({ yaml: $('#editYamlArea').value, namespace: state.activeYaml.namespace || 'default' }),
        });
        $('#yamlModal').close();
        toast(`Updated ${state.activeYaml.kind}/${state.activeYaml.name}`);
        refreshCurrent();
      } catch (err) {
        toast(`Update failed: ${err.message}`, 'err');
      }
    });
  }

  async function checkFirstTimeSetup() {
    try {
      const cred = await api('/api/k8s/credentials');
      if (cred.activeUser) updateActiveUserBadge(cred.activeUser);
      if (cred.requiresSuperuserSetup && !$('#superSetupModal').open) {
        const su = (cred.profiles || []).find((p) => p.id === 'superuser');
        if (su) $('#superSetupForm').elements.username.value = su.username;
        $('#superSetupModal').showModal();
      } else if (cred.requireAuth && !cred.sessionAuthenticated && !$('#sessionLoginModal').open) {
        $('#sessionLoginModal').showModal();
      }
    } catch {
      // ignore on transient startup
    }
  }

  function restoreSavedContext() {
    const savedNs = localStorage.getItem('opshub-k8s-namespace');
    if (savedNs) {
      state.namespace = savedNs;
      const nsEl = $('#nsSelect');
      if (nsEl && Array.from(nsEl.options).some((o) => o.value === savedNs)) {
        nsEl.value = savedNs;
      }
    }
    const hashSection = window.location.hash.replace(/^#/, '');
    const initial = SECTION_TITLES[hashSection] ? hashSection : 'workloads';
    switchSection(initial, Boolean(hashSection));
  }

  initTheme();
  syncRawYaml = bindYamlEditor('rawYamlInput', 'rawYamlHighlight', 'rawYamlGutter');
  syncEditYaml = bindYamlEditor('editYamlArea', 'editYamlHighlight', 'editYamlGutter');
  bindEvents();
  restoreSavedContext();
  checkFirstTimeSetup();
  startPolling();
})();
