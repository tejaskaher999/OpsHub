'use strict';

(() => {
  const state = {
    view: 'services',
    bookmarks: [],
    notes: [],
    storageMode: 'unknown',
    selectedCategory: 'All',
    probeResults: new Map(),
    runtimeInfo: null,
    dockerTab: 'dockerfile',
    autoRefreshTimer: null,
  };

  const VIEW_META = {
    services: {
      title: 'Services',
      subtitle: 'Quick launchpad for your homelab, containers, and observability endpoints.',
    },
    runbooks: {
      title: 'Runbooks & Snippets',
      subtitle: 'Persistent commands and operational notes stored on your mounted data volume.',
    },
    toolkit: {
      title: 'DevOps Toolkit',
      subtitle: 'Generate Kubernetes manifests, Dockerfiles, Compose files, Secrets, and cron schedules.',
    },
    runtime: {
      title: 'Cluster & Runtime',
      subtitle: 'Live health probes, Downward API metadata, host metrics, and Prometheus output.',
    },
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
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = msg;
    $('#toastContainer').appendChild(el);
    setTimeout(() => el.remove(), 3000);
  }

  async function copyText(text, label = 'Copied to clipboard') {
    try {
      await navigator.clipboard.writeText(text);
      toast(label, 'ok');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
        toast(label, 'ok');
      } catch {
        toast('Clipboard permission denied', 'err');
      }
      ta.remove();
    }
  }

  function downloadFile(filename, content, mime = 'text/plain;charset=utf-8') {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 500);
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
    return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
  }

  function formatDuration(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    const parts = [];
    if (d) parts.push(`${d}d`);
    if (h) parts.push(`${h}h`);
    if (m) parts.push(`${m}m`);
    parts.push(`${rem}s`);
    return parts.join(' ');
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
    if (!res.ok) {
      throw new Error((data && data.error) || `HTTP ${res.status}`);
    }
    return data;
  }

  // Theme
  function initTheme() {
    const saved = localStorage.getItem('opshub-theme') || 'dark';
    applyTheme(saved);
    $('#themeToggle').addEventListener('click', () => {
      const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      applyTheme(next);
      localStorage.setItem('opshub-theme', next);
    });
  }

  function applyTheme(theme) {
    const resolved = theme === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.theme = resolved;
    $('#themeToggle')?.setAttribute('aria-checked', resolved === 'dark' ? 'true' : 'false');
  }

  // Navigation
  function switchView(view) {
    state.view = view;
    $$('.nav-item').forEach((btn) => btn.classList.toggle('active', btn.dataset.view === view));
    $$('.view').forEach((sec) => sec.classList.toggle('active', sec.id === `view-${view}`));
    const meta = VIEW_META[view];
    $('#pageTitle').textContent = meta.title;
    $('#pageSubtitle').textContent = meta.subtitle;
    const topSec = $('#topbarSectionTitle');
    if (topSec) topSec.textContent = meta.title;
    renderTopbarActions();
    if (view === 'runtime') refreshRuntime();
  }

  function renderTopbarActions() {
    const wrap = $('#topbarActions');
    if (state.view === 'services') {
      wrap.innerHTML = `<button class="btn btn-primary btn-sm" id="addServiceBtn" type="button">+ Add Service</button>`;
      $('#addServiceBtn').addEventListener('click', () => openBookmarkModal());
    } else if (state.view === 'runbooks') {
      wrap.innerHTML = `<button class="btn btn-primary btn-sm" id="addNoteBtn" type="button">+ New Runbook</button>`;
      $('#addNoteBtn').addEventListener('click', () => openNoteModal());
    } else {
      wrap.innerHTML = '';
    }
  }

  // Data loading
  async function loadInitial() {
    try {
      const [appState, info] = await Promise.all([api('/api/state'), api('/api/info')]);
      state.bookmarks = appState.bookmarks || [];
      state.notes = appState.notes || [];
      state.storageMode = appState.storageMode || 'in-memory';
      state.runtimeInfo = info;

      $('#brandName').textContent = info.app.name || 'OpsHub';
      $('#sidebarMeta').textContent = `v${info.app.version} · ${info.app.env}`;
      $('#sidebarStatus').innerHTML = `<span class="dot ok"></span><span>Healthy · ${esc(state.storageMode)}</span>`;

      renderKpis();
      renderServices();
      renderNotes();
      renderRuntime(info);
    } catch (err) {
      $('#sidebarStatus').innerHTML = `<span class="dot err"></span><span>API unreachable</span>`;
      toast(`Failed to load state: ${err.message}`, 'err');
    }
  }

  function renderKpis() {
    $('#kpiBookmarks').textContent = String(state.bookmarks.length);
    $('#kpiNotes').textContent = String(state.notes.length);
    $('#kpiStorage').textContent = state.storageMode === 'persistent' ? 'Persistent Volume' : 'In-Memory';
    const info = state.runtimeInfo;
    if (info) {
      $('#kpiHost').textContent = info.kubernetes.podName || info.host.hostname;
    }
  }

  // Services
  function renderServices() {
    const categories = ['All', ...Array.from(new Set(state.bookmarks.map((b) => b.category || 'General'))).sort()];
    if (!categories.includes(state.selectedCategory)) state.selectedCategory = 'All';

    $('#categoryFilters').innerHTML = categories
      .map(
        (cat) =>
          `<button class="pill ${cat === state.selectedCategory ? 'active' : ''}" data-cat="${esc(cat)}" type="button">${esc(cat)}</button>`
      )
      .join('');

    const query = ($('#serviceSearch').value || '').trim().toLowerCase();
    const list = state.bookmarks.filter((b) => {
      if (state.selectedCategory !== 'All' && (b.category || 'General') !== state.selectedCategory) return false;
      if (!query) return true;
      return `${b.name} ${b.url} ${b.category} ${b.description}`.toLowerCase().includes(query);
    });

    const grid = $('#servicesGrid');
    if (!list.length) {
      grid.innerHTML = `<div class="empty-state">No services match your filter. Click <strong>+ Add Service</strong> to create one.</div>`;
      return;
    }

    grid.innerHTML = list
      .map((b) => {
        const letter = (b.name || '?').trim().charAt(0).toUpperCase();
        const probe = state.probeResults.get(b.id);
        let probeHtml = `<span class="probe-badge">Not checked</span>`;
        if (probe === 'checking') {
          probeHtml = `<span class="probe-badge">Checking…</span>`;
        } else if (probe) {
          probeHtml = probe.ok
            ? `<span class="probe-badge ok">${esc(probe.status)} · ${esc(probe.latencyMs)}ms</span>`
            : `<span class="probe-badge err">${esc(probe.status || probe.error || 'Offline')}</span>`;
        }
        return `
          <article class="service-card" data-id="${esc(b.id)}">
            <div class="service-head">
              <div class="service-badge" style="background:${esc(b.color || '#6366f1')}">${esc(letter)}</div>
              <div class="service-title-wrap">
                <a class="service-name" href="${esc(b.url)}" target="_blank" rel="noopener noreferrer">${esc(b.name)}</a>
                <div class="service-cat">${esc(b.category || 'General')}</div>
              </div>
            </div>
            <p class="service-desc">${esc(b.description || 'No description provided.')}</p>
            <div class="service-url">${esc(b.url)}</div>
            <div class="service-foot">
              ${probeHtml}
              <div class="btn-group">
                <button class="btn btn-ghost btn-xs" data-action="check" data-id="${esc(b.id)}" type="button">Ping</button>
                <button class="btn btn-ghost btn-xs" data-action="edit" data-id="${esc(b.id)}" type="button">Edit</button>
                <button class="btn btn-ghost btn-xs btn-danger" data-action="delete" data-id="${esc(b.id)}" type="button">Del</button>
              </div>
            </div>
          </article>
        `;
      })
      .join('');
  }

  async function checkBookmark(id) {
    const bm = state.bookmarks.find((b) => b.id === id);
    if (!bm) return;
    state.probeResults.set(id, 'checking');
    renderServices();
    try {
      const result = await api('/api/check', {
        method: 'POST',
        body: JSON.stringify({ url: bm.url }),
      });
      state.probeResults.set(id, result);
    } catch (err) {
      state.probeResults.set(id, { ok: false, error: err.message });
    }
    renderServices();
  }

  function openBookmarkModal(bm = null) {
    const form = $('#bookmarkForm');
    form.reset();
    $('#bookmarkModalTitle').textContent = bm ? 'Edit Service' : 'Add Service';
    form.elements.id.value = bm?.id || '';
    form.elements.name.value = bm?.name || '';
    form.elements.url.value = bm?.url || '';
    form.elements.category.value = bm?.category || 'Homelab';
    form.elements.color.value = bm?.color || '#6366f1';
    form.elements.description.value = bm?.description || '';
    $('#bookmarkModal').showModal();
  }

  // Runbooks
  function renderNotes() {
    const query = ($('#noteSearch').value || '').trim().toLowerCase();
    const sorted = [...state.notes].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)));
    const list = sorted.filter((n) => {
      if (!query) return true;
      return `${n.title} ${(n.tags || []).join(' ')} ${n.content}`.toLowerCase().includes(query);
    });
    $('#notesCountLabel').textContent = `${list.length} of ${state.notes.length} runbooks`;

    const grid = $('#notesGrid');
    if (!list.length) {
      grid.innerHTML = `<div class="empty-state">No runbooks found. Click <strong>+ New Runbook</strong> to save a command snippet or guide.</div>`;
      return;
    }

    grid.innerHTML = list
      .map((n) => {
        const tags = (n.tags || []).map((t) => `<span class="tag">#${esc(t)}</span>`).join('');
        return `
          <article class="note-card ${n.pinned ? 'pinned' : ''}" data-id="${esc(n.id)}">
            <div class="note-head">
              <h3 class="note-title">${n.pinned ? 'Pinned · ' : ''}${esc(n.title)}</h3>
              <button class="btn btn-ghost btn-xs" data-note-action="pin" data-id="${esc(n.id)}" type="button">${n.pinned ? 'Unpin' : 'Pin'}</button>
            </div>
            ${tags ? `<div class="tag-row">${tags}</div>` : ''}
            <pre class="note-content">${esc(n.content)}</pre>
            <div class="note-foot">
              <button class="btn btn-primary btn-xs" data-note-action="copy" data-id="${esc(n.id)}" type="button">Copy Snippet</button>
              <div class="btn-group">
                <button class="btn btn-ghost btn-xs" data-note-action="edit" data-id="${esc(n.id)}" type="button">Edit</button>
                <button class="btn btn-ghost btn-xs btn-danger" data-note-action="delete" data-id="${esc(n.id)}" type="button">Delete</button>
              </div>
            </div>
          </article>
        `;
      })
      .join('');
  }

  function openNoteModal(note = null) {
    const form = $('#noteForm');
    form.reset();
    $('#noteModalTitle').textContent = note ? 'Edit Runbook' : 'Add Runbook';
    form.elements.id.value = note?.id || '';
    form.elements.title.value = note?.title || '';
    form.elements.tags.value = (note?.tags || []).join(', ');
    form.elements.pinned.checked = Boolean(note?.pinned);
    form.elements.content.value = note?.content || '';
    $('#noteModal').showModal();
  }

  // Toolkit: K8s Generator
  function generateK8sYaml() {
    const f = $('#k8sForm').elements;
    const name = (f.name.value || 'my-app').toLowerCase().replace(/[^a-z0-9-]/g, '-');
    const ns = (f.namespace.value || 'default').toLowerCase().replace(/[^a-z0-9-]/g, '-');
    const image = f.image.value || 'nginx:alpine';
    const replicas = Math.max(1, Number(f.replicas.value) || 1);
    const port = Math.min(65535, Math.max(1, Number(f.port.value) || 8080));
    const svcType = f.serviceType.value;
    const cpuReq = f.cpuReq.value || '100m';
    const cpuLim = f.cpuLim.value || '500m';
    const memReq = f.memReq.value || '128Mi';
    const memLim = f.memLim.value || '256Mi';
    const probePath = f.probePath.value || '/healthz';
    const ingressHost = (f.ingressHost.value || '').trim();
    const nonRoot = f.nonRoot.checked;
    const usePvc = f.pvc.checked;
    const useHpa = f.hpa.checked;

    const envPairs = (f.envVars.value || '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#') && line.includes('='))
      .map((line) => {
        const i = line.indexOf('=');
        return [line.slice(0, i).trim(), line.slice(i + 1).trim()];
      });

    const docs = [];

    if (envPairs.length) {
      docs.push(
`apiVersion: v1
kind: ConfigMap
metadata:
  name: ${name}-config
  namespace: ${ns}
data:
${envPairs.map(([k, v]) => `  ${k}: ${JSON.stringify(v)}`).join('\n')}`
      );
    }

    if (usePvc) {
      docs.push(
`apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: ${name}-data
  namespace: ${ns}
spec:
  accessModes:
    - ReadWriteOnce
  resources:
    requests:
      storage: 1Gi`
      );
    }

    const podSec = nonRoot
      ? `      securityContext:
        runAsNonRoot: true
        runAsUser: 1000
        runAsGroup: 1000
        fsGroup: 1000
`
      : '';
    const containerSec = nonRoot
      ? `          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities:
              drop: ["ALL"]
`
      : '';

    const envFrom = envPairs.length
      ? `          envFrom:
            - configMapRef:
                name: ${name}-config
`
      : '';

    const volMounts = usePvc
      ? `          volumeMounts:
            - name: data
              mountPath: /app/data
`
      : '';

    const volumes = usePvc
      ? `      volumes:
        - name: data
          persistentVolumeClaim:
            claimName: ${name}-data
`
      : '';

    docs.push(
`apiVersion: apps/v1
kind: Deployment
metadata:
  name: ${name}
  namespace: ${ns}
  labels:
    app.kubernetes.io/name: ${name}
spec:
  replicas: ${usePvc ? 1 : replicas}
${usePvc ? '  strategy:\n    type: Recreate\n' : ''}  selector:
    matchLabels:
      app.kubernetes.io/name: ${name}
  template:
    metadata:
      labels:
        app.kubernetes.io/name: ${name}
    spec:
${podSec}      containers:
        - name: ${name}
          image: ${image}
          ports:
            - name: http
              containerPort: ${port}
${envFrom}          livenessProbe:
            httpGet:
              path: ${probePath}
              port: http
            initialDelaySeconds: 10
            periodSeconds: 15
          readinessProbe:
            httpGet:
              path: ${probePath}
              port: http
            initialDelaySeconds: 5
            periodSeconds: 10
          resources:
            requests:
              cpu: ${cpuReq}
              memory: ${memReq}
            limits:
              cpu: ${cpuLim}
              memory: ${memLim}
${containerSec}${volMounts}${volumes}`.trimEnd()
    );

    docs.push(
`apiVersion: v1
kind: Service
metadata:
  name: ${name}
  namespace: ${ns}
spec:
  type: ${svcType}
  selector:
    app.kubernetes.io/name: ${name}
  ports:
    - name: http
      port: 80
      targetPort: http`
    );

    if (ingressHost) {
      docs.push(
`apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: ${name}
  namespace: ${ns}
spec:
  rules:
    - host: ${ingressHost}
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: ${name}
                port:
                  name: http`
      );
    }

    if (useHpa && !usePvc) {
      docs.push(
`apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: ${name}
  namespace: ${ns}
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: ${name}
  minReplicas: ${replicas}
  maxReplicas: ${Math.max(replicas + 3, 5)}
  metrics:
    - type: Resource
      resource:
        name: cpu
        target:
          type: Utilization
          averageUtilization: 70`
      );
    }

    $('#k8sOutput').textContent = docs.join('\n---\n') + '\n';
  }

  // Toolkit: Docker Generator
  function buildDockerArtifacts() {
    const f = $('#dockerForm').elements;
    const stack = f.stack.value;
    const version = (f.version.value || '22-alpine').trim();
    const svcName = (f.serviceName.value || 'web-app').toLowerCase().replace(/[^a-z0-9_-]/g, '-');
    const port = Math.min(65535, Math.max(1, Number(f.port.value) || 8080));
    const cmdOverride = (f.cmd.value || '').trim();
    const healthPath = f.healthPath.value || '/healthz';
    const restart = f.restart.value;
    const memLimit = f.memLimit.value || '256m';
    const volumePath = (f.volumePath.value || '').trim();
    const readOnly = f.readOnly.checked;
    const nonRoot = f.nonRoot.checked;

    let dockerfile = '';
    if (stack === 'node') {
      const cmd = cmdOverride || '["node", "src/server.js"]';
      dockerfile = `FROM node:${version}
ENV NODE_ENV=production PORT=${port}
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev 2>/dev/null || npm install --omit=dev
COPY . .
${nonRoot ? 'USER node\n' : ''}EXPOSE ${port}
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:${port}${healthPath}').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ${cmd}
`;
    } else if (stack === 'python') {
      const cmd = cmdOverride || `["python", "-m", "uvicorn", "main:app", "--host", "0.0.0.0", "--port", "${port}"]`;
      dockerfile = `FROM python:${version || '3.12-slim'}
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PORT=${port}
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
${nonRoot ? 'RUN useradd -u 1000 -m appuser && chown -R appuser:appuser /app\nUSER appuser\n' : ''}EXPOSE ${port}
HEALTHCHECK --interval=30s --timeout=3s CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:${port}${healthPath}')"
CMD ${cmd}
`;
    } else if (stack === 'go') {
      dockerfile = `FROM golang:${version || '1.23-alpine'} AS builder
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 GOOS=linux go build -o /out/app .

FROM alpine:3.20
RUN addgroup -S app && adduser -S app -G app
WORKDIR /app
COPY --from=builder /out/app /app/app
${nonRoot ? 'USER app\n' : ''}EXPOSE ${port}
CMD ["/app/app"]
`;
    } else {
      dockerfile = `FROM nginx:${version || 'alpine'}
COPY . /usr/share/nginx/html
EXPOSE ${port}
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:${port}${healthPath} >/dev/null || exit 1
`;
    }

    const compose = `services:
  ${svcName}:
    build: .
    container_name: ${svcName}
    restart: ${restart}
    ports:
      - "${port}:${port}"
    environment:
      - PORT=${port}
      - APP_ENV=production
${volumePath ? `    volumes:\n      - ${svcName}_data:${volumePath}\n` : ''}${readOnly ? '    read_only: true\n    tmpfs:\n      - /tmp\n' : ''}    security_opt:
      - no-new-privileges:true
    deploy:
      resources:
        limits:
          memory: ${memLimit}
${volumePath ? `\nvolumes:\n  ${svcName}_data:\n` : ''}`;

    return { dockerfile, compose };
  }

  function renderDockerOutput() {
    const { dockerfile, compose } = buildDockerArtifacts();
    $('#dockerOutput').textContent = state.dockerTab === 'dockerfile' ? dockerfile : compose;
  }

  // Toolkit: Secrets & Codec
  function generateSecretYaml() {
    const name = ($('#secretName').value || 'app-secrets').trim();
    const ns = ($('#secretNs').value || 'default').trim();
    const useB64 = $('#secretBase64').checked;
    const rows = ($('#envInput').value || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#') && l.includes('='))
      .map((l) => {
        const i = l.indexOf('=');
        return [l.slice(0, i).trim(), l.slice(i + 1)];
      });

    const section = useB64 ? 'data' : 'stringData';
    const body = rows.length
      ? rows
          .map(([k, v]) => {
            if (useB64) {
              const encoded = btoa(unescape(encodeURIComponent(v)));
              return `  ${k}: ${encoded}`;
            }
            return `  ${k}: ${JSON.stringify(v)}`;
          })
          .join('\n')
      : '  # Add KEY=VALUE lines above';

    $('#secretOutput').textContent = `apiVersion: v1\nkind: Secret\nmetadata:\n  name: ${name}\n  namespace: ${ns}\ntype: Opaque\n${section}:\n${body}\n`;
  }

  function generateToken() {
    const len = Math.min(128, Math.max(8, Number($('#tokenLen').value) || 32));
    const fmt = $('#tokenFormat').value;
    if (fmt === 'uuid') {
      const id = crypto.randomUUID
        ? crypto.randomUUID()
        : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
            const r = crypto.getRandomValues(new Uint8Array(1))[0] & 15;
            return (c === 'x' ? r : (r & 3) | 8).toString(16);
          });
      $('#tokenOutput').textContent = id;
      return;
    }
    const bytes = new Uint8Array(len);
    crypto.getRandomValues(bytes);
    if (fmt === 'hex') {
      $('#tokenOutput').textContent = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').slice(0, len);
    } else if (fmt === 'base64url') {
      const str = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      $('#tokenOutput').textContent = str.slice(0, len);
    } else {
      const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
      $('#tokenOutput').textContent = Array.from(bytes, (b) => chars[b % chars.length]).join('');
    }
  }

  // Toolkit: Cron helper
  function parseCronField(field, min, max) {
    const set = new Set();
    for (const part of field.split(',')) {
      if (part === '*') {
        for (let i = min; i <= max; i++) set.add(i);
        continue;
      }
      const stepMatch = part.match(/^(\*|\d+(?:-\d+)?)\/(\d+)$/);
      if (stepMatch) {
        const [, base, stepStr] = stepMatch;
        const step = Number(stepStr);
        if (!step || step < 1) throw new Error(`Invalid step "${stepStr}"`);
        let start = min;
        let end = max;
        if (base !== '*') {
          if (base.includes('-')) {
            [start, end] = base.split('-').map(Number);
          } else {
            start = Number(base);
          }
        }
        for (let i = start; i <= end; i += step) {
          if (i >= min && i <= max) set.add(i);
        }
        continue;
      }
      if (part.includes('-')) {
        const [a, b] = part.split('-').map(Number);
        if (Number.isNaN(a) || Number.isNaN(b) || a < min || b > max || a > b) {
          throw new Error(`Invalid range "${part}"`);
        }
        for (let i = a; i <= b; i++) set.add(i);
        continue;
      }
      const n = Number(part);
      if (Number.isNaN(n) || n < min || n > max) {
        throw new Error(`Value "${part}" out of bounds (${min}-${max})`);
      }
      set.add(n);
    }
    return set;
  }

  function updateCron() {
    const raw = ($('#cronInput').value || '').trim();
    const parts = raw.split(/\s+/);
    const summaryEl = $('#cronSummary');
    const runsEl = $('#cronRuns');
    if (parts.length !== 5) {
      summaryEl.textContent = 'Expected exactly 5 space-separated fields.';
      runsEl.innerHTML = '';
      return;
    }
    try {
      const mins = parseCronField(parts[0], 0, 59);
      const hrs = parseCronField(parts[1], 0, 23);
      const doms = parseCronField(parts[2], 1, 31);
      const mons = parseCronField(parts[3], 1, 12);
      const dows = parseCronField(parts[4], 0, 6);

      const describePart = (rawP, label) => (rawP === '*' ? `every ${label}` : `${label} ${rawP}`);
      summaryEl.textContent = `Runs at ${describePart(parts[0], 'minute')}, ${describePart(parts[1], 'hour')}, ${describePart(parts[2], 'day')}, ${describePart(parts[3], 'month')}, ${describePart(parts[4], 'weekday')}.`;

      const runs = [];
      const cur = new Date();
      cur.setSeconds(0, 0);
      cur.setMinutes(cur.getMinutes() + 1);
      let guard = 0;
      while (runs.length < 5 && guard < 525600) {
        guard++;
        if (
          mons.has(cur.getMonth() + 1) &&
          doms.has(cur.getDate()) &&
          dows.has(cur.getDay()) &&
          hrs.has(cur.getHours()) &&
          mins.has(cur.getMinutes())
        ) {
          runs.push(new Date(cur));
        }
        cur.setMinutes(cur.getMinutes() + 1);
      }

      runsEl.innerHTML = runs.length
        ? runs.map((d) => `<li>${esc(d.toLocaleString())}</li>`).join('')
        : '<li>No matching runs found in the next year.</li>';
    } catch (err) {
      summaryEl.textContent = `Invalid expression: ${err.message}`;
      runsEl.innerHTML = '';
    }
  }

  // Runtime
  function renderMetaList(el, pairs) {
    el.innerHTML = pairs.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v ?? '—')}</dd>`).join('');
  }

  function renderRuntime(info) {
    if (!info) return;
    renderMetaList($('#metaApp'), [
      ['Service', info.app.name],
      ['Version', info.app.version],
      ['Environment', info.app.env],
      ['Ready', info.app.ready ? 'true' : 'false'],
      ['Uptime', formatDuration(info.app.uptimeSeconds)],
      ['Storage Mode', info.storage.mode],
      ['Data Dir', info.storage.dataDir],
    ]);

    renderMetaList($('#metaK8s'), [
      ['In Cluster', info.kubernetes.inCluster ? 'Yes' : 'No (Standalone)'],
      ['Pod Name', info.kubernetes.podName || 'Not set'],
      ['Namespace', info.kubernetes.podNamespace || 'Not set'],
      ['Node Name', info.kubernetes.nodeName || 'Not set'],
    ]);

    renderMetaList($('#metaHost'), [
      ['Hostname', info.host.hostname],
      ['Platform', `${info.host.platform} / ${info.host.arch}`],
      ['Node.js', info.host.nodeVersion],
      ['CPU Cores', info.host.cpus],
      ['Load Avg', (info.host.loadAvg || []).join(', ')],
      ['Process RSS', formatBytes(info.host.memory.processRssBytes)],
    ]);

    const sysTotal = info.host.memory.systemTotalBytes || 1;
    const sysUsed = Math.max(0, sysTotal - (info.host.memory.systemFreeBytes || 0));
    const sysPct = Math.min(100, Math.round((sysUsed / sysTotal) * 100));
    $('#sysMemText').textContent = `${formatBytes(sysUsed)} / ${formatBytes(sysTotal)} (${sysPct}%)`;
    $('#sysMemBar').style.width = `${sysPct}%`;

    const heapTotal = info.host.memory.processHeapTotalBytes || 1;
    const heapUsed = info.host.memory.processHeapUsedBytes || 0;
    const heapPct = Math.min(100, Math.round((heapUsed / heapTotal) * 100));
    $('#heapMemText').textContent = `${formatBytes(heapUsed)} / ${formatBytes(heapTotal)} (${heapPct}%)`;
    $('#heapMemBar').style.width = `${heapPct}%`;
  }

  async function refreshRuntime() {
    try {
      const [info, metricsText] = await Promise.all([
        api('/api/info'),
        fetch('/metrics').then((r) => r.text()),
      ]);
      state.runtimeInfo = info;
      renderKpis();
      renderRuntime(info);
      $('#metricsPreview').textContent = metricsText;
    } catch (err) {
      toast(`Runtime refresh failed: ${err.message}`, 'err');
    }
  }

  function startAutoRefresh() {
    stopAutoRefresh();
    if (!$('#autoRefreshToggle').checked) return;
    state.autoRefreshTimer = setInterval(() => {
      if (state.view === 'runtime') refreshRuntime();
    }, 5000);
  }

  function stopAutoRefresh() {
    if (state.autoRefreshTimer) {
      clearInterval(state.autoRefreshTimer);
      state.autoRefreshTimer = null;
    }
  }

  // Event wiring
  function bindEvents() {
    $('#opsMenuToggle')?.addEventListener('click', () => $('.app-shell').classList.toggle('collapsed'));
    $$('.nav-item[data-view]').forEach((btn) =>
      btn.addEventListener('click', () => switchView(btn.dataset.view))
    );

    $$('.subtab').forEach((btn) =>
      btn.addEventListener('click', () => {
        const tool = btn.dataset.tool;
        $$('.subtab').forEach((b) => b.classList.toggle('active', b === btn));
        $$('.tool-panel').forEach((p) => p.classList.toggle('active', p.id === `tool-${tool}`));
      })
    );

    // Search shortcut "/"
    document.addEventListener('keydown', (e) => {
      if (e.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) {
        e.preventDefault();
        if (state.view === 'services') $('#serviceSearch').focus();
        if (state.view === 'runbooks') $('#noteSearch').focus();
      }
    });

    // Services filters & actions
    $('#serviceSearch').addEventListener('input', renderServices);
    $('#categoryFilters').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-cat]');
      if (!btn) return;
      state.selectedCategory = btn.dataset.cat;
      renderServices();
    });

    $('#servicesGrid').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const { action, id } = btn.dataset;
      if (action === 'check') return checkBookmark(id);
      if (action === 'edit') return openBookmarkModal(state.bookmarks.find((b) => b.id === id));
      if (action === 'delete') {
        try {
          await api(`/api/bookmarks/${encodeURIComponent(id)}`, { method: 'DELETE' });
          state.bookmarks = state.bookmarks.filter((b) => b.id !== id);
          state.probeResults.delete(id);
          renderKpis();
          renderServices();
          toast('Service deleted');
        } catch (err) {
          toast(err.message, 'err');
        }
      }
    });

    $('#checkAllBtn').addEventListener('click', async () => {
      if (!state.bookmarks.length) return;
      toast(`Checking ${state.bookmarks.length} services…`);
      await Promise.all(state.bookmarks.map((b) => checkBookmark(b.id)));
      toast('Status checks complete');
    });

    $('#exportBtn').addEventListener('click', () => {
      window.location.href = '/api/export';
    });

    $('#importInput').addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        const res = await api('/api/import', { method: 'POST', body: JSON.stringify(parsed) });
        state.bookmarks = res.bookmarks || [];
        state.notes = res.notes || [];
        renderKpis();
        renderServices();
        renderNotes();
        toast(`Imported ${res.imported.bookmarks} services & ${res.imported.notes} runbooks`);
      } catch (err) {
        toast(`Import failed: ${err.message}`, 'err');
      } finally {
        e.target.value = '';
      }
    });

    // Notes
    $('#noteSearch').addEventListener('input', renderNotes);
    $('#notesGrid').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-note-action]');
      if (!btn) return;
      const { noteAction, id } = btn.dataset;
      const note = state.notes.find((n) => n.id === id);
      if (!note) return;
      if (noteAction === 'copy') return copyText(note.content, 'Snippet copied');
      if (noteAction === 'edit') return openNoteModal(note);
      if (noteAction === 'pin') {
        try {
          const updated = await api(`/api/notes/${encodeURIComponent(id)}`, {
            method: 'PUT',
            body: JSON.stringify({ pinned: !note.pinned }),
          });
          state.notes = state.notes.map((n) => (n.id === id ? updated : n));
          renderNotes();
        } catch (err) {
          toast(err.message, 'err');
        }
      }
      if (noteAction === 'delete') {
        try {
          await api(`/api/notes/${encodeURIComponent(id)}`, { method: 'DELETE' });
          state.notes = state.notes.filter((n) => n.id !== id);
          renderKpis();
          renderNotes();
          toast('Runbook deleted');
        } catch (err) {
          toast(err.message, 'err');
        }
      }
    });

    // Modal close buttons
    $$('[data-close-modal]').forEach((btn) =>
      btn.addEventListener('click', () => $(`#${btn.dataset.closeModal}`).close())
    );

    // Save bookmark
    $('#bookmarkForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target.elements;
      const id = f.id.value;
      const payload = {
        name: f.name.value,
        url: f.url.value,
        category: f.category.value,
        color: f.color.value,
        description: f.description.value,
      };
      try {
        if (id) {
          const updated = await api(`/api/bookmarks/${encodeURIComponent(id)}`, {
            method: 'PUT',
            body: JSON.stringify(payload),
          });
          state.bookmarks = state.bookmarks.map((b) => (b.id === id ? updated : b));
          toast('Service updated');
        } else {
          const created = await api('/api/bookmarks', {
            method: 'POST',
            body: JSON.stringify(payload),
          });
          state.bookmarks.push(created);
          toast('Service added');
        }
        $('#bookmarkModal').close();
        renderKpis();
        renderServices();
      } catch (err) {
        toast(err.message, 'err');
      }
    });

    // Save note
    $('#noteForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target.elements;
      const id = f.id.value;
      const payload = {
        title: f.title.value,
        tags: f.tags.value,
        pinned: f.pinned.checked,
        content: f.content.value,
      };
      try {
        if (id) {
          const updated = await api(`/api/notes/${encodeURIComponent(id)}`, {
            method: 'PUT',
            body: JSON.stringify(payload),
          });
          state.notes = state.notes.map((n) => (n.id === id ? updated : n));
          toast('Runbook updated');
        } else {
          const created = await api('/api/notes', {
            method: 'POST',
            body: JSON.stringify(payload),
          });
          state.notes.unshift(created);
          toast('Runbook created');
        }
        $('#noteModal').close();
        renderKpis();
        renderNotes();
      } catch (err) {
        toast(err.message, 'err');
      }
    });

    // K8s generator
    $('#k8sForm').addEventListener('input', generateK8sYaml);
    $('#k8sForm').addEventListener('change', generateK8sYaml);
    $('#k8sCopyBtn').addEventListener('click', () => copyText($('#k8sOutput').textContent, 'Kubernetes YAML copied'));
    $('#k8sDownloadBtn').addEventListener('click', () =>
      downloadFile(`${$('#k8sForm').elements.name.value || 'app'}.yaml`, $('#k8sOutput').textContent, 'text/yaml')
    );

    // Docker generator
    $('#dockerForm').addEventListener('input', renderDockerOutput);
    $('#dockerForm').addEventListener('change', (e) => {
      if (e.target.name === 'stack') {
        const versions = { node: '22-alpine', python: '3.12-slim', go: '1.23-alpine', nginx: 'alpine' };
        $('#dockerForm').elements.version.value = versions[e.target.value] || '';
      }
      renderDockerOutput();
    });
    $$('[data-docker-tab]').forEach((btn) =>
      btn.addEventListener('click', () => {
        state.dockerTab = btn.dataset.dockerTab;
        $$('[data-docker-tab]').forEach((b) => b.classList.toggle('active-tab', b === btn));
        renderDockerOutput();
      })
    );
    $('#dockerCopyBtn').addEventListener('click', () => copyText($('#dockerOutput').textContent, 'Copied'));
    $('#dockerDownloadBtn').addEventListener('click', () =>
      downloadFile(state.dockerTab === 'dockerfile' ? 'Dockerfile' : 'docker-compose.yml', $('#dockerOutput').textContent)
    );

    // Codec tools
    $('#genSecretBtn').addEventListener('click', generateSecretYaml);
    $('#secretBase64').addEventListener('change', generateSecretYaml);
    $('#copySecretBtn').addEventListener('click', () => copyText($('#secretOutput').textContent, 'Secret YAML copied'));

    $('#b64EncodeBtn').addEventListener('click', () => {
      try {
        $('#b64Output').textContent = btoa(unescape(encodeURIComponent($('#b64Input').value)));
      } catch (err) {
        $('#b64Output').textContent = `Error: ${err.message}`;
      }
    });
    $('#b64DecodeBtn').addEventListener('click', () => {
      try {
        $('#b64Output').textContent = decodeURIComponent(escape(atob($('#b64Input').value.trim())));
      } catch {
        $('#b64Output').textContent = 'Error: Invalid Base64 input';
      }
    });
    $('#b64CopyBtn').addEventListener('click', () => copyText($('#b64Output').textContent));

    $('#jsonPrettyBtn').addEventListener('click', () => {
      try {
        $('#jsonInput').value = JSON.stringify(JSON.parse($('#jsonInput').value), null, 2);
        $('#jsonStatus').textContent = 'Valid JSON';
        $('#jsonStatus').style.color = 'var(--ok)';
      } catch (err) {
        $('#jsonStatus').textContent = `Invalid JSON: ${err.message}`;
        $('#jsonStatus').style.color = 'var(--err)';
      }
    });
    $('#jsonMinifyBtn').addEventListener('click', () => {
      try {
        $('#jsonInput').value = JSON.stringify(JSON.parse($('#jsonInput').value));
        $('#jsonStatus').textContent = 'Minified valid JSON';
        $('#jsonStatus').style.color = 'var(--ok)';
      } catch (err) {
        $('#jsonStatus').textContent = `Invalid JSON: ${err.message}`;
        $('#jsonStatus').style.color = 'var(--err)';
      }
    });
    $('#jsonCopyBtn').addEventListener('click', () => copyText($('#jsonInput').value));

    $('#genTokenBtn').addEventListener('click', generateToken);
    $('#copyTokenBtn').addEventListener('click', () => copyText($('#tokenOutput').textContent, 'Token copied'));

    // Cron
    $('#cronInput').addEventListener('input', updateCron);
    $$('[data-cron]').forEach((btn) =>
      btn.addEventListener('click', () => {
        $('#cronInput').value = btn.dataset.cron;
        updateCron();
      })
    );

    // Runtime
    $('#refreshRuntimeBtn').addEventListener('click', refreshRuntime);
    $('#autoRefreshToggle').addEventListener('change', startAutoRefresh);
    $('#copyMetricsBtn').addEventListener('click', () => copyText($('#metricsPreview').textContent, 'Metrics copied'));
  }

  // Boot
  initTheme();
  renderTopbarActions();
  bindEvents();
  generateK8sYaml();
  renderDockerOutput();
  generateSecretYaml();
  generateToken();
  updateCron();
  startAutoRefresh();
  loadInitial();
})();
