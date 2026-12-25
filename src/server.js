'use strict';

const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { createK8sPortal } = require('./k8s-client');
const { createAuthStore } = require('./auth-store');

const LOG_LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.yaml': 'text/yaml; charset=utf-8',
  '.yml': 'text/yaml; charset=utf-8',
};

const MAX_BODY_BYTES = 1024 * 1024; // 1 MiB

function createLogger(levelName = 'info', onLog = null) {
  const minLevel = LOG_LEVELS[String(levelName).toLowerCase()] ?? LOG_LEVELS.info;
  function write(level, msg, meta = {}) {
    if ((LOG_LEVELS[level] ?? 0) < minLevel) return;
    const entry = {
      time: new Date().toISOString(),
      level,
      msg,
      ...meta,
    };
    if (typeof onLog === 'function') {
      try {
        onLog(entry);
      } catch {
        // ignore log hook errors
      }
    }
    const line = JSON.stringify(entry) + '\n';
    if (level === 'error' || level === 'warn') {
      process.stderr.write(line);
    } else {
      process.stdout.write(line);
    }
  }
  return {
    debug: (msg, meta) => write('debug', msg, meta),
    info: (msg, meta) => write('info', msg, meta),
    warn: (msg, meta) => write('warn', msg, meta),
    error: (msg, meta) => write('error', msg, meta),
  };
}

function defaultState() {
  const now = new Date().toISOString();
  return {
    bookmarks: [
      {
        id: 'bm-k8s-portal',
        name: 'K8s Deployment Portal',
        url: '/k8s',
        category: 'Containers',
        description: 'Deploy apps, scale replicas, inspect pods, view logs & restart deployments.',
        color: '#326ce5',
        createdAt: now,
      },
      {
        id: 'bm-k8s-docs',
        name: 'Kubernetes Docs',
        url: 'https://kubernetes.io/docs/home/',
        category: 'Docs',
        description: 'Official Kubernetes reference, concepts, and workload guides.',
        color: '#326ce5',
        createdAt: now,
      },
      {
        id: 'bm-docker-hub',
        name: 'Docker Docs',
        url: 'https://docs.docker.com/',
        category: 'Docs',
        description: 'Dockerfile reference, Compose specification, and Buildx guides.',
        color: '#2496ed',
        createdAt: now,
      },
      {
        id: 'bm-opshub-metrics',
        name: 'OpsHub Metrics',
        url: '/metrics',
        category: 'Observability',
        description: 'Live Prometheus-compatible metrics exposed by this server.',
        color: '#e6522c',
        createdAt: now,
      },
      {
        id: 'bm-opshub-health',
        name: 'Health Endpoint',
        url: '/healthz',
        category: 'Observability',
        description: 'Kubernetes liveness probe endpoint returning JSON status.',
        color: '#10b981',
        createdAt: now,
      },
      {
        id: 'bm-opshub-ready',
        name: 'Readiness Endpoint',
        url: '/readyz',
        category: 'Observability',
        description: 'Kubernetes readiness probe verifying active serving state.',
        color: '#06b6d4',
        createdAt: now,
      },
      {
        id: 'bm-homelab-samba',
        name: 'Homelab File Server',
        url: 'http://192.168.0.133',
        category: 'Homelab',
        description: 'LAN host serving Samba share /data (update port/URL for your web UI).',
        color: '#8b5cf6',
        createdAt: now,
      },
      {
        id: 'bm-grafana',
        name: 'Grafana (Template)',
        url: 'http://192.168.0.133:3000',
        category: 'Observability',
        description: 'Dashboards & alerting — edit URL to match your deployment.',
        color: '#f59e0b',
        createdAt: now,
      },
      {
        id: 'bm-portainer',
        name: 'Portainer (Template)',
        url: 'https://192.168.0.133:9443',
        category: 'Containers',
        description: 'Docker & Kubernetes visual management — edit URL when deployed.',
        color: '#14b8a6',
        createdAt: now,
      },
    ],
    notes: [
      {
        id: 'note-k8s-quick',
        title: 'Kubernetes Quick Rollout',
        tags: ['kubernetes', 'deploy'],
        pinned: true,
        content: [
          '# Deploy with Kustomize',
          'kubectl apply -k k8s/',
          'kubectl -n opshub get pods,svc,ingress',
          'kubectl -n opshub logs -f deploy/opshub',
          '',
          '# Restart rollout after config changes',
          'kubectl -n opshub rollout restart deploy/opshub',
        ].join('\n'),
        updatedAt: now,
      },
      {
        id: 'note-docker-quick',
        title: 'Docker & Compose Commands',
        tags: ['docker', 'compose'],
        pinned: true,
        content: [
          '# Build & run with Docker Compose',
          'docker compose up -d --build',
          'docker compose logs -f opshub',
          '',
          '# Inspect health & resource usage',
          'docker ps --format "table {{.Names}}\\t{{.Status}}\\t{{.Ports}}"',
          'docker stats --no-stream',
        ].join('\n'),
        updatedAt: now,
      },
      {
        id: 'note-helm-quick',
        title: 'Helm Install & Upgrade',
        tags: ['helm', 'kubernetes'],
        pinned: false,
        content: [
          'helm lint helm/opshub',
          'helm upgrade --install opshub helm/opshub -n opshub --create-namespace',
          'helm -n opshub status opshub',
        ].join('\n'),
        updatedAt: now,
      },
    ],
  };
}

function sanitizeString(value, maxLen = 500) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

function isSafeUrl(raw) {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/')) return !trimmed.startsWith('//');
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function normalizeBookmark(input, existing = null) {
  const name = sanitizeString(input.name, 80);
  const url = sanitizeString(input.url, 500);
  if (!name) return { error: 'Bookmark name is required.' };
  if (!isSafeUrl(url)) {
    return { error: 'URL must start with http://, https://, or / (relative path).' };
  }
  const colorRaw = sanitizeString(input.color, 16);
  const color = /^#[0-9a-fA-F]{6}$/.test(colorRaw) ? colorRaw : (existing?.color || '#6366f1');
  return {
    value: {
      id: existing?.id || `bm-${crypto.randomBytes(6).toString('hex')}`,
      name,
      url,
      category: sanitizeString(input.category, 40) || 'General',
      description: sanitizeString(input.description, 240),
      color,
      createdAt: existing?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  };
}

function normalizeNote(input, existing = null) {
  const title = sanitizeString(input.title, 120);
  const content = typeof input.content === 'string' ? input.content.slice(0, 12000) : '';
  if (!title) return { error: 'Note title is required.' };
  const rawTags = Array.isArray(input.tags)
    ? input.tags
    : typeof input.tags === 'string'
      ? input.tags.split(',')
      : [];
  const tags = Array.from(
    new Set(
      rawTags
        .map((t) => sanitizeString(String(t), 24).toLowerCase())
        .filter(Boolean)
    )
  ).slice(0, 8);
  return {
    value: {
      id: existing?.id || `note-${crypto.randomBytes(6).toString('hex')}`,
      title,
      tags,
      pinned: Boolean(input.pinned),
      content,
      updatedAt: new Date().toISOString(),
    },
  };
}

function createStore(dataDir, logger) {
  const statePath = path.join(dataDir, 'state.json');
  let persistent = false;
  let state = defaultState();

  try {
    fs.mkdirSync(dataDir, { recursive: true });
    if (fs.existsSync(statePath)) {
      const raw = fs.readFileSync(statePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.bookmarks) && Array.isArray(parsed.notes)) {
        state = { bookmarks: parsed.bookmarks, notes: parsed.notes };
      }
    } else {
      const tmpPath = `${statePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf8');
      fs.renameSync(tmpPath, statePath);
    }
    // Probe write access without leaving garbage
    fs.accessSync(dataDir, fs.constants.W_OK);
    persistent = true;
    logger.info('State store initialized', { mode: 'persistent', path: statePath });
  } catch (err) {
    persistent = false;
    logger.warn('Data directory not writable; falling back to in-memory store', {
      dataDir,
      error: err.message,
    });
  }

  function save() {
    if (!persistent) return false;
    const tmpPath = `${statePath}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf8');
      fs.renameSync(tmpPath, statePath);
      return true;
    } catch (err) {
      logger.error('Failed to persist state.json', { error: err.message });
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup failure
      }
      return false;
    }
  }

  return {
    getState: () => state,
    isPersistent: () => persistent,
    getStatePath: () => (persistent ? statePath : null),
    setState(next) {
      state = next;
      return save();
    },
    save,
  };
}

function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'"
  );
}

function parseCookies(req) {
  const header = req.headers?.cookie;
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function buildSessionCookie(sessionId, req, maxAgeSec = 43200) {
  const isHttps = Boolean(
    req.socket?.encrypted || String(req.headers?.['x-forwarded-proto'] || '').toLowerCase() === 'https'
  );
  const parts = [
    `opshub_sid=${encodeURIComponent(sessionId)}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${maxAgeSec}`,
  ];
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Request payload too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (total === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Invalid JSON payload'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function checkUrlReachability(targetUrl, timeoutMs = 3000) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch {
      return resolve({ ok: false, error: 'Invalid URL' });
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return resolve({ ok: false, error: 'Only http:// and https:// URLs can be checked' });
    }

    const client = parsed.protocol === 'https:' ? https : http;
    const started = process.hrtime.bigint();
    let settled = false;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const req = client.request(
      parsed,
      {
        method: 'GET',
        timeout: timeoutMs,
        headers: { 'User-Agent': 'OpsHub-HealthCheck/1.0' },
      },
      (res) => {
        const latencyMs = Number(process.hrtime.bigint() - started) / 1e6;
        res.resume();
        const status = res.statusCode || 0;
        finish({
          ok: status >= 200 && status < 400,
          status,
          latencyMs: Math.round(latencyMs * 10) / 10,
        });
      }
    );

    req.on('timeout', () => {
      req.destroy();
      finish({ ok: false, error: `Timeout after ${timeoutMs}ms` });
    });

    req.on('error', (err) => {
      finish({ ok: false, error: err.code || err.message || 'Connection failed' });
    });

    req.end();
  });
}

function formatMetrics(metrics, store) {
  const mem = process.memoryUsage();
  const state = store.getState();
  const lines = [
    '# HELP opshub_http_requests_total Total HTTP requests handled.',
    '# TYPE opshub_http_requests_total counter',
  ];

  for (const [key, count] of metrics.requests.entries()) {
    const [method, route, status] = key.split('|');
    lines.push(`opshub_http_requests_total{method="${method}",route="${route}",status="${status}"} ${count}`);
  }

  lines.push(
    '# HELP opshub_http_request_duration_ms_sum Sum of HTTP request durations in milliseconds.',
    '# TYPE opshub_http_request_duration_ms_sum counter',
    `opshub_http_request_duration_ms_sum ${metrics.durationMsSum.toFixed(2)}`,
    '# HELP opshub_http_request_duration_ms_count Number of timed HTTP requests.',
    '# TYPE opshub_http_request_duration_ms_count counter',
    `opshub_http_request_duration_ms_count ${metrics.durationCount}`,
    '# HELP opshub_process_uptime_seconds Process uptime in seconds.',
    '# TYPE opshub_process_uptime_seconds gauge',
    `opshub_process_uptime_seconds ${process.uptime().toFixed(2)}`,
    '# HELP opshub_memory_rss_bytes Resident set size in bytes.',
    '# TYPE opshub_memory_rss_bytes gauge',
    `opshub_memory_rss_bytes ${mem.rss}`,
    '# HELP opshub_memory_heap_used_bytes Heap memory used in bytes.',
    '# TYPE opshub_memory_heap_used_bytes gauge',
    `opshub_memory_heap_used_bytes ${mem.heapUsed}`,
    '# HELP opshub_bookmarks_count Number of saved service bookmarks.',
    '# TYPE opshub_bookmarks_count gauge',
    `opshub_bookmarks_count ${state.bookmarks.length}`,
    '# HELP opshub_notes_count Number of saved runbook notes.',
    '# TYPE opshub_notes_count gauge',
    `opshub_notes_count ${state.notes.length}`,
    '# HELP opshub_storage_persistent Whether persistent volume storage is writable (1=yes, 0=in-memory).',
    '# TYPE opshub_storage_persistent gauge',
    `opshub_storage_persistent ${store.isPersistent() ? 1 : 0}`,
    ''
  );
  return lines.join('\n');
}

function classifyRoute(pathname) {
  if (pathname === '/healthz' || pathname === '/readyz' || pathname === '/metrics') return pathname;
  if (pathname.startsWith('/api/k8s/')) return '/api/k8s/*';
  if (pathname.startsWith('/api/bookmarks/')) return '/api/bookmarks/:id';
  if (pathname.startsWith('/api/notes/')) return '/api/notes/:id';
  if (pathname.startsWith('/api/')) return pathname;
  return 'static';
}

function createApp(options = {}) {
  const config = {
    host: options.host ?? process.env.HOST ?? '0.0.0.0',
    port: Number(options.port ?? process.env.PORT ?? 8080),
    appName: options.appName ?? process.env.APP_NAME ?? 'OpsHub',
    appEnv: options.appEnv ?? process.env.APP_ENV ?? process.env.NODE_ENV ?? 'development',
    appVersion: options.appVersion ?? process.env.APP_VERSION ?? '1.0.0',
    dataDir: path.resolve(options.dataDir ?? process.env.DATA_DIR ?? path.join(__dirname, '..', 'data')),
    publicDir: path.resolve(options.publicDir ?? path.join(__dirname, '..', 'public')),
    logLevel: options.logLevel ?? process.env.LOG_LEVEL ?? 'info',
    enableHealthChecks:
      options.enableHealthChecks !== undefined
        ? Boolean(options.enableHealthChecks)
        : String(process.env.ENABLE_HEALTH_CHECKS ?? 'true').toLowerCase() !== 'false',
    enableShellTerminal:
      options.enableShellTerminal !== undefined
        ? Boolean(options.enableShellTerminal)
        : String(process.env.ENABLE_SHELL_TERMINAL ?? 'true').toLowerCase() !== 'false',
    requireAuth:
      options.requireAuth !== undefined
        ? Boolean(options.requireAuth)
        : String(process.env.REQUIRE_AUTH ?? 'false').toLowerCase() === 'true',
    podName: process.env.POD_NAME || null,
    podNamespace: process.env.POD_NAMESPACE || null,
    nodeName: process.env.NODE_NAME || null,
  };

  let authStore = null;
  const logger = createLogger(config.logLevel, (entry) => authStore?.pushAppLog(entry));
  authStore = createAuthStore(config.dataDir, logger);
  const store = createStore(config.dataDir, logger);
  const k8sPortal = createK8sPortal(config.dataDir, logger, authStore);
  const projectRoot = path.resolve(__dirname, '..');
  let shellCwd = projectRoot;
  logger.info('OpsHub portal initialized', { app: config.appName, env: config.appEnv, shellEnabled: config.enableShellTerminal });

  function isLikelyMutatingShellCommand(cmd) {
    const trimmed = String(cmd || '').trim().toLowerCase();
    // Common mutating / privileged commands blocked when Normal User is in Read-Only mode
    const patterns = [
      /\bkubectl\s+(apply|create|delete|patch|edit|replace|scale|rollout\s+(restart|undo|pause|resume)|drain|cordon|uncordon|taint|label|annotate|set)\b/,
      /\bhelm\s+(install|upgrade|uninstall|rollback|delete)\b/,
      /\bdocker\s+(run|rm|rmi|stop|start|restart|kill|build|compose\s+(up|down|restart|rm)|exec|system\s+prune)\b/,
      /\b(rm|rmdir|mv|chmod|chown|useradd|userdel|passwd|systemctl\s+(start|stop|restart|enable|disable)|kill|pkill|reboot|shutdown|dd|mkfs)\b/,
    ];
    return patterns.some((re) => re.test(trimmed));
  }

  function runShellCommand(command, requestedCwd = null, timeoutMs = 15000) {
    return new Promise((resolve) => {
      const started = process.hrtime.bigint();
      const rawCmd = String(command || '').trim();
      const targetCwd = (() => {
        if (requestedCwd && typeof requestedCwd === 'string') {
          const resolved = path.resolve(shellCwd, requestedCwd);
          if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) return resolved;
        }
        return fs.existsSync(shellCwd) ? shellCwd : process.cwd();
      })();

      // Handle bare `cd <path>` natively so session cwd persists cleanly across requests
      const cdMatch = rawCmd.match(/^cd(?:\s+(.+))?$/i);
      if (cdMatch) {
        const destRaw = (cdMatch[1] || os.homedir()).trim().replace(/^["']|["']$/g, '');
        const dest = path.resolve(targetCwd, destRaw === '~' ? os.homedir() : destRaw);
        if (fs.existsSync(dest) && fs.statSync(dest).isDirectory()) {
          shellCwd = dest;
          return resolve({
            stdout: '',
            stderr: '',
            exitCode: 0,
            durationMs: 0,
            cwd: shellCwd,
            timedOut: false,
          });
        }
        return resolve({
          stdout: '',
          stderr: `cd: ${destRaw}: No such directory`,
          exitCode: 1,
          durationMs: 0,
          cwd: targetCwd,
          timedOut: false,
        });
      }

      const maxBytes = 256 * 1024;
      let stdout = '';
      let stderr = '';
      let truncated = false;
      let timedOut = false;

      const child = spawn(rawCmd, {
        cwd: targetCwd,
        shell: true,
        env: { ...process.env, PAGER: 'cat', TERM: 'dumb' },
        windowsHide: true,
      });

      const timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, Math.min(60000, Math.max(2000, Number(timeoutMs) || 15000)));

      child.stdout?.on('data', (chunk) => {
        if (stdout.length + chunk.length > maxBytes) {
          stdout += chunk.toString('utf8').slice(0, Math.max(0, maxBytes - stdout.length));
          truncated = true;
          return;
        }
        stdout += chunk.toString('utf8');
      });

      child.stderr?.on('data', (chunk) => {
        if (stderr.length + chunk.length > maxBytes) {
          stderr += chunk.toString('utf8').slice(0, Math.max(0, maxBytes - stderr.length));
          truncated = true;
          return;
        }
        stderr += chunk.toString('utf8');
      });

      child.on('error', (err) => {
        clearTimeout(timer);
        const dur = Number(process.hrtime.bigint() - started) / 1e6;
        resolve({
          stdout,
          stderr: stderr || err.message,
          exitCode: 1,
          durationMs: Math.round(dur * 10) / 10,
          cwd: targetCwd,
          timedOut: false,
        });
      });

      child.on('close', (code) => {
        clearTimeout(timer);
        const dur = Number(process.hrtime.bigint() - started) / 1e6;
        resolve({
          stdout: truncated ? stdout + '\n... [output truncated at 256 KB]' : stdout,
          stderr: timedOut ? (stderr ? `${stderr}\n` : '') + 'Command timed out.' : stderr,
          exitCode: timedOut ? 124 : code ?? 0,
          durationMs: Math.round(dur * 10) / 10,
          cwd: targetCwd,
          timedOut,
        });
      });
    });
  }
  const metrics = {
    requests: new Map(),
    durationMsSum: 0,
    durationCount: 0,
  };
  let isShuttingDown = false;
  const startedAt = new Date().toISOString();

  function buildRuntimeInfo() {
    const mem = process.memoryUsage();
    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    return {
      app: {
        name: config.appName,
        version: config.appVersion,
        env: config.appEnv,
        startedAt,
        uptimeSeconds: Math.floor(process.uptime()),
        enableHealthChecks: config.enableHealthChecks,
        ready: !isShuttingDown,
      },
      storage: {
        mode: store.isPersistent() ? 'persistent' : 'in-memory',
        dataDir: config.dataDir,
        bookmarksCount: store.getState().bookmarks.length,
        notesCount: store.getState().notes.length,
      },
      kubernetes: {
        podName: config.podName,
        podNamespace: config.podNamespace,
        nodeName: config.nodeName,
        inCluster: Boolean(config.podName || process.env.KUBERNETES_SERVICE_HOST),
      },
      host: {
        hostname: os.hostname(),
        platform: os.platform(),
        arch: os.arch(),
        nodeVersion: process.version,
        cpus: os.cpus().length,
        loadAvg: os.loadavg().map((n) => Math.round(n * 100) / 100),
        memory: {
          systemTotalBytes: totalMem,
          systemFreeBytes: freeMem,
          processRssBytes: mem.rss,
          processHeapUsedBytes: mem.heapUsed,
          processHeapTotalBytes: mem.heapTotal,
        },
      },
    };
  }

  function serveStatic(req, res, pathname) {
    const safeRel =
      pathname === '/'
        ? 'index.html'
        : pathname === '/k8s' || pathname === '/k8s/'
          ? 'k8s.html'
          : pathname.replace(/^\/+/, '');
    const decoded = (() => {
      try {
        return decodeURIComponent(safeRel);
      } catch {
        return null;
      }
    })();
    if (!decoded || decoded.includes('\0')) {
      return sendJson(res, 400, { error: 'Invalid path' });
    }

    const candidate = path.resolve(config.publicDir, decoded);
    const publicPrefix = config.publicDir.endsWith(path.sep) ? config.publicDir : config.publicDir + path.sep;
    if (candidate !== config.publicDir && !candidate.startsWith(publicPrefix)) {
      return sendJson(res, 403, { error: 'Forbidden' });
    }

    let filePath = candidate;
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      // SPA fallback only for extension-less navigation requests
      if (!path.extname(decoded) && req.method === 'GET') {
        filePath = path.join(config.publicDir, 'index.html');
      } else {
        return sendJson(res, 404, { error: 'Not found' });
      }
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const isHtml = ext === '.html';
    const isVolatile = isHtml || ext === '.css' || ext === '.js' || ext === '.mjs';
    try {
      const content = fs.readFileSync(filePath);
      const etag = `"${crypto.createHash('sha1').update(content).digest('hex').slice(0, 16)}"`;
      if (!isHtml && isVolatile && req.headers['if-none-match'] === etag) {
        res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-cache' });
        return res.end();
      }
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': content.length,
        ETag: etag,
        'Cache-Control': isHtml
          ? 'no-store, no-cache, must-revalidate'
          : isVolatile
            ? 'no-cache'
            : 'public, max-age=3600',
      });
      res.end(req.method === 'HEAD' ? undefined : content);
    } catch (err) {
      logger.error('Failed to read static file', { filePath, error: err.message });
      sendJson(res, 500, { error: 'Internal server error' });
    }
  }

  const server = http.createServer(async (req, res) => {
    const startNs = process.hrtime.bigint();
    setSecurityHeaders(res);

    const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname;
    const method = (req.method || 'GET').toUpperCase();
    const routeLabel = classifyRoute(pathname);

    res.on('finish', () => {
      const durMs = Number(process.hrtime.bigint() - startNs) / 1e6;
      const key = `${method}|${routeLabel}|${res.statusCode}`;
      metrics.requests.set(key, (metrics.requests.get(key) || 0) + 1);
      metrics.durationMsSum += durMs;
      metrics.durationCount += 1;

      if (pathname !== '/healthz' && pathname !== '/readyz' && pathname !== '/metrics') {
        logger.info('http_request', {
          method,
          path: pathname,
          status: res.statusCode,
          durationMs: Math.round(durMs * 100) / 100,
        });
      }
    });

    try {
      // Operational probes & metrics
      if (pathname === '/healthz' && (method === 'GET' || method === 'HEAD')) {
        return sendJson(res, 200, {
          status: 'ok',
          service: config.appName,
          version: config.appVersion,
          uptimeSeconds: Math.floor(process.uptime()),
          timestamp: new Date().toISOString(),
        });
      }

      if (pathname === '/readyz' && (method === 'GET' || method === 'HEAD')) {
        if (isShuttingDown) {
          return sendJson(res, 503, { status: 'shutting_down' });
        }
        return sendJson(res, 200, {
          status: 'ready',
          storageMode: store.isPersistent() ? 'persistent' : 'in-memory',
          timestamp: new Date().toISOString(),
        });
      }

      if (pathname === '/metrics' && method === 'GET') {
        const body = formatMetrics(metrics, store);
        res.writeHead(200, {
          'Content-Type': 'text/plain; version=0.0.4; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Length': Buffer.byteLength(body),
        });
        return res.end(body);
      }

      // Resolve per-user HttpOnly session (falls back to active profile when not signed in)
      const cookies = parseCookies(req);
      const reqSession = authStore.getSession(cookies.opshub_sid);
      const reqActor = reqSession ? reqSession.profile : authStore.getActiveProfile();
      const isStrictSessionUser = Boolean(reqSession) && reqActor.role !== 'superuser';

      // Per-user Session Auth API
      if (pathname === '/api/auth/me' && method === 'GET') {
        return sendJson(res, 200, {
          authenticated: Boolean(reqSession),
          requireAuth: config.requireAuth,
          user: authStore.publicProfile(reqActor),
          requiresSuperuserSetup: authStore.requiresSuperuserSetup(),
        });
      }

      if (pathname === '/api/auth/login' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = authStore.loginUser(body.username || body.id || '', body.password || '');
        if (!result.ok) {
          return sendJson(res, result.statusCode || 401, { error: result.error });
        }
        return sendJson(
          res,
          200,
          { ok: true, authenticated: true, user: result.user },
          { 'Set-Cookie': buildSessionCookie(result.sessionId, req) }
        );
      }

      if (pathname === '/api/auth/logout' && method === 'POST') {
        authStore.logoutSession(cookies.opshub_sid);
        return sendJson(
          res,
          200,
          { ok: true, authenticated: false },
          { 'Set-Cookie': buildSessionCookie('', req, 0) }
        );
      }

      if (config.requireAuth && !reqSession && pathname.startsWith('/api/')) {
        return sendJson(res, 401, { error: 'Authentication required. Please sign in.' });
      }

      // REST API
      if (pathname === '/api/info' && method === 'GET') {
        return sendJson(res, 200, buildRuntimeInfo());
      }

      if (pathname === '/api/state' && method === 'GET') {
        const state = store.getState();
        return sendJson(res, 200, {
          bookmarks: state.bookmarks,
          notes: state.notes,
          storageMode: store.isPersistent() ? 'persistent' : 'in-memory',
        });
      }

      if (pathname === '/api/export' && method === 'GET') {
        const state = store.getState();
        const payload = JSON.stringify(
          {
            exportedAt: new Date().toISOString(),
            app: config.appName,
            version: config.appVersion,
            bookmarks: state.bookmarks,
            notes: state.notes,
          },
          null,
          2
        );
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': 'attachment; filename="opshub-backup.json"',
          'Cache-Control': 'no-store',
          'Content-Length': Buffer.byteLength(payload),
        });
        return res.end(payload);
      }

      if (pathname === '/api/import' && method === 'POST') {
        const body = await readJsonBody(req);
        if (!Array.isArray(body.bookmarks) || !Array.isArray(body.notes)) {
          return sendJson(res, 400, { error: 'Backup JSON must contain bookmarks and notes arrays.' });
        }
        const bookmarks = [];
        for (const item of body.bookmarks.slice(0, 200)) {
          const result = normalizeBookmark(item, item?.id ? { id: sanitizeString(String(item.id), 40) } : null);
          if (result.value) bookmarks.push(result.value);
        }
        const notes = [];
        for (const item of body.notes.slice(0, 200)) {
          const result = normalizeNote(item, item?.id ? { id: sanitizeString(String(item.id), 40) } : null);
          if (result.value) notes.push(result.value);
        }
        store.setState({ bookmarks, notes });
        return sendJson(res, 200, {
          imported: { bookmarks: bookmarks.length, notes: notes.length },
          bookmarks,
          notes,
          storageMode: store.isPersistent() ? 'persistent' : 'in-memory',
        });
      }

      // Bookmarks CRUD
      if (pathname === '/api/bookmarks' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = normalizeBookmark(body);
        if (result.error) return sendJson(res, 400, { error: result.error });
        const state = store.getState();
        state.bookmarks.push(result.value);
        store.save();
        return sendJson(res, 201, result.value);
      }

      if (pathname.startsWith('/api/bookmarks/')) {
        const id = decodeURIComponent(pathname.slice('/api/bookmarks/'.length));
        const state = store.getState();
        const idx = state.bookmarks.findIndex((b) => b.id === id);
        if (idx === -1) return sendJson(res, 404, { error: 'Bookmark not found' });

        if (method === 'PUT') {
          const body = await readJsonBody(req);
          const result = normalizeBookmark({ ...state.bookmarks[idx], ...body }, state.bookmarks[idx]);
          if (result.error) return sendJson(res, 400, { error: result.error });
          state.bookmarks[idx] = result.value;
          store.save();
          return sendJson(res, 200, result.value);
        }

        if (method === 'DELETE') {
          const [removed] = state.bookmarks.splice(idx, 1);
          store.save();
          return sendJson(res, 200, { deleted: removed.id });
        }
      }

      // Notes CRUD
      if (pathname === '/api/notes' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = normalizeNote(body);
        if (result.error) return sendJson(res, 400, { error: result.error });
        const state = store.getState();
        state.notes.unshift(result.value);
        store.save();
        return sendJson(res, 201, result.value);
      }

      if (pathname.startsWith('/api/notes/')) {
        const id = decodeURIComponent(pathname.slice('/api/notes/'.length));
        const state = store.getState();
        const idx = state.notes.findIndex((n) => n.id === id);
        if (idx === -1) return sendJson(res, 404, { error: 'Note not found' });

        if (method === 'PUT') {
          const body = await readJsonBody(req);
          const result = normalizeNote({ ...state.notes[idx], ...body }, state.notes[idx]);
          if (result.error) return sendJson(res, 400, { error: result.error });
          state.notes[idx] = result.value;
          store.save();
          return sendJson(res, 200, result.value);
        }

        if (method === 'DELETE') {
          const [removed] = state.notes.splice(idx, 1);
          store.save();
          return sendJson(res, 200, { deleted: removed.id });
        }
      }

      // Optional URL reachability check
      if (pathname === '/api/check' && method === 'POST') {
        if (!config.enableHealthChecks) {
          return sendJson(res, 403, { error: 'Health checks are disabled (ENABLE_HEALTH_CHECKS=false).' });
        }
        const body = await readJsonBody(req);
        const rawUrl = sanitizeString(body.url, 500);
        if (!rawUrl) return sendJson(res, 400, { error: 'url is required' });
        const target = rawUrl.startsWith('/')
          ? `http://127.0.0.1:${server.address()?.port || config.port}${rawUrl}`
          : rawUrl;
        const result = await checkUrlReachability(target);
        return sendJson(res, 200, result);
      }

      // OpsHub structured live logs
      if (pathname === '/api/logs/app' && method === 'GET') {
        const limit = parsedUrl.searchParams.get('limit') || 200;
        return sendJson(res, 200, { logs: authStore.getAppLogs(limit) });
      }

      // Kubernetes Deployment Portal API
      if (pathname.startsWith('/api/k8s/')) {
        if (pathname === '/api/k8s/status' && method === 'GET') {
          return sendJson(res, 200, {
            ...k8sPortal.getStatus(reqActor),
            sessionAuthenticated: Boolean(reqSession),
            requireAuth: config.requireAuth,
          });
        }
        if (pathname === '/api/k8s/reconnect' && method === 'POST') {
          return sendJson(res, 200, {
            ...(await k8sPortal.detectMode(true)),
            ...k8sPortal.getStatus(reqActor),
          });
        }

        // Credentials & user context management
        if (pathname === '/api/k8s/credentials' && method === 'GET') {
          return sendJson(res, 200, {
            ...authStore.getPublicState(reqActor),
            sessionAuthenticated: Boolean(reqSession),
            requireAuth: config.requireAuth,
          });
        }
        if (pathname === '/api/k8s/credentials/setup-superuser' && method === 'POST') {
          const body = await readJsonBody(req);
          const result = authStore.setupSuperuser(body);
          if (!result.ok) return sendJson(res, result.statusCode || 400, { error: result.error });
          return sendJson(res, 200, result);
        }
        if (pathname === '/api/k8s/credentials' && method === 'POST') {
          if (isStrictSessionUser) {
            return sendJson(res, 403, { error: 'Super User session required to add new user profiles.' });
          }
          const body = await readJsonBody(req);
          const result = authStore.updateProfile(body.id || null, body);
          if (!result.ok) return sendJson(res, result.statusCode || 400, { error: result.error });
          return sendJson(res, 201, result);
        }
        if (pathname === '/api/k8s/credentials/verify' && method === 'POST') {
          const body = await readJsonBody(req);
          const result = authStore.verifyProfile(body.id || '', body.password || '');
          if (!result.ok) return sendJson(res, result.statusCode || 401, { error: result.error });
          return sendJson(res, 200, result);
        }
        if (pathname === '/api/k8s/credentials/switch' && method === 'POST') {
          const body = await readJsonBody(req);
          const result = authStore.switchActiveProfile(body.id || '', body.password || '');
          if (!result.ok) return sendJson(res, result.statusCode || 401, { error: result.error });
          const clusterStatus = await k8sPortal.detectMode(false);
          return sendJson(res, 200, { ...result, clusterStatus });
        }
        if (pathname === '/api/k8s/credentials/policy' && method === 'POST') {
          if (isStrictSessionUser) {
            return sendJson(res, 403, { error: 'Super User session required to change security policy.' });
          }
          const body = await readJsonBody(req);
          const result = authStore.setEnforceReadOnly(Boolean(body.enforceReadOnlyForNormal), body.password || '');
          if (!result.ok) return sendJson(res, result.statusCode || 401, { error: result.error });
          return sendJson(res, 200, result);
        }
        const credIdMatch = pathname.match(/^\/api\/k8s\/credentials\/([^/]+)$/);
        if (credIdMatch) {
          const credId = decodeURIComponent(credIdMatch[1]);
          if (isStrictSessionUser && credId !== reqActor.id) {
            return sendJson(res, 403, { error: 'You can only update your own credential profile.' });
          }
          if (method === 'PUT') {
            const body = await readJsonBody(req);
            const result = authStore.updateProfile(credId, body);
            if (!result.ok) return sendJson(res, result.statusCode || 400, { error: result.error });
            await k8sPortal.detectMode(false);
            return sendJson(res, 200, result);
          }
          if (method === 'DELETE') {
            if (isStrictSessionUser) {
              return sendJson(res, 403, { error: 'Super User session required to delete profiles.' });
            }
            const body = await readJsonBody(req);
            const result = authStore.deleteProfile(credId, body.password || '');
            if (!result.ok) return sendJson(res, result.statusCode || 400, { error: result.error });
            return sendJson(res, 200, result);
          }
        }
        if (pathname === '/api/k8s/audit' && method === 'GET') {
          const limit = parsedUrl.searchParams.get('limit') || 100;
          return sendJson(res, 200, { entries: authStore.getAudit(limit) });
        }

        // Interactive Shell Terminal API
        if (pathname === '/api/k8s/shell/info' && method === 'GET') {
          return sendJson(res, 200, {
            enabled: config.enableShellTerminal,
            allowedForUser: !isStrictSessionUser,
            cwd: shellCwd,
            platform: os.platform(),
            hostname: os.hostname(),
            shell: process.platform === 'win32' ? (process.env.ComSpec || 'cmd.exe') : (process.env.SHELL || '/bin/sh'),
            activeUser: {
              id: reqActor.id,
              username: reqActor.username,
              role: reqActor.role,
              label: reqActor.label,
            },
            enforceReadOnlyForNormal: Boolean(authStore.getPublicState(reqActor).enforceReadOnlyForNormal),
          });
        }
        if (pathname === '/api/k8s/shell/exec' && method === 'POST') {
          if (!config.enableShellTerminal) {
            return sendJson(res, 403, { error: 'Shell terminal is disabled (ENABLE_SHELL_TERMINAL=false).' });
          }
          if (isStrictSessionUser) {
            authStore.recordAudit({
              action: 'shell_exec',
              profileId: reqActor.id,
              username: reqActor.username,
              role: reqActor.role,
              result: 'denied',
              message: `Blocked shell access for non-superuser session (${reqActor.username})`,
            });
            return sendJson(res, 403, {
              error: `Permission denied: Shell Terminal requires Super User privileges (signed in as ${reqActor.username}).`,
              blocked: true,
            });
          }
          const body = await readJsonBody(req);
          const command = String(body.command || '').trim();
          if (!command) return sendJson(res, 400, { error: 'Command cannot be empty.' });
          if (command.length > 2000) return sendJson(res, 400, { error: 'Command too long (max 2000 chars).' });

          const readOnly = Boolean(authStore.getPublicState(reqActor).enforceReadOnlyForNormal);
          if (readOnly && reqActor.role !== 'superuser' && isLikelyMutatingShellCommand(command)) {
            authStore.recordAudit({
              action: 'shell_exec',
              profileId: reqActor.id,
              username: reqActor.username,
              role: reqActor.role,
              result: 'denied',
              message: `Blocked mutating shell command for Normal User: ${command.slice(0, 120)}`,
            });
            return sendJson(res, 403, {
              error: `Permission denied: "${command.split(/\s+/)[0]}" appears to modify cluster/system state while Normal User (${reqActor.username}) is in read-only mode. Switch to Super User in Credentials to execute it.`,
              blocked: true,
            });
          }

          const result = await runShellCommand(command, body.cwd || null, body.timeoutMs || 15000);
          authStore.recordAudit({
            action: 'shell_exec',
            profileId: reqActor.id,
            username: reqActor.username,
            role: reqActor.role,
            result: result.exitCode === 0 ? 'ok' : 'error',
            message: `$ ${command.slice(0, 120)} (exit=${result.exitCode}, ${result.durationMs}ms)`,
          });
          return sendJson(res, 200, {
            ...result,
            command,
            executedBy: { username: reqActor.username, role: reqActor.role },
          });
        }

        if (pathname === '/api/k8s/nodes/join-command' && method === 'POST') {
          if (reqActor.role !== 'superuser') {
            authStore.recordAudit({
              action: 'generate_node_join',
              profileId: reqActor.id,
              username: reqActor.username,
              role: reqActor.role,
              result: 'denied',
              message: `Blocked node join command generation for Normal User (${reqActor.username})`,
            });
            return sendJson(res, 403, {
              error: 'Super User required: switch to Super User in Credentials to generate a node join command.',
            });
          }

          let controlPlaneHost = '';
          try {
            const st = k8sPortal.getStatus();
            if (st.server && st.server.startsWith('http')) {
              controlPlaneHost = new URL(st.server).hostname;
            }
          } catch {
            // ignore
          }
          if (!controlPlaneHost || controlPlaneHost === '127.0.0.1' || controlPlaneHost === 'localhost') {
            const nets = os.networkInterfaces();
            for (const addrs of Object.values(nets)) {
              for (const a of addrs || []) {
                if (a.family === 'IPv4' && !a.internal) {
                  controlPlaneHost = a.address;
                  break;
                }
              }
              if (controlPlaneHost && controlPlaneHost !== '127.0.0.1') break;
            }
          }
          controlPlaneHost = controlPlaneHost || '192.168.0.133';

          const cmdRes = await runShellCommand('kubeadm token create --print-join-command', null, 10000);
          const outLine = String(cmdRes.stdout || '')
            .split(/\r?\n/)
            .map((l) => l.trim())
            .find((l) => l.startsWith('kubeadm join '));

          if (cmdRes.exitCode === 0 && outLine) {
            authStore.recordAudit({
              action: 'generate_node_join',
              result: 'ok',
              message: `Generated live kubeadm join token for ${controlPlaneHost}`,
            });
            return sendJson(res, 200, {
              source: 'kubeadm',
              controlPlaneHost,
              joinCommand: `sudo ${outLine}`,
              controlPlaneCommand: 'sudo kubeadm token create --print-join-command',
              verifyCommand: 'kubectl get nodes -o wide',
            });
          }

          authStore.recordAudit({
            action: 'generate_node_join',
            result: 'ok',
            message: `Returned node join instructions (kubeadm unavailable: ${cmdRes.stderr || 'not found'})`,
          });
          return sendJson(res, 200, {
            source: 'template',
            controlPlaneHost,
            joinCommand: `sudo kubeadm join ${controlPlaneHost}:6443 --token <TOKEN> --discovery-token-ca-cert-hash sha256:<HASH>`,
            controlPlaneCommand: 'sudo kubeadm token create --print-join-command',
            verifyCommand: 'kubectl get nodes -o wide',
            reason: (cmdRes.stderr || 'kubeadm CLI not accessible from OpsHub process').trim(),
          });
        }

        if (pathname === '/api/k8s/overview' && method === 'GET') {
          const ns = parsedUrl.searchParams.get('namespace') || 'all';
          const overview = await k8sPortal.getOverview(ns);
          if (isStrictSessionUser) {
            const allowedSet = authStore.parseAllowedNamespaces(reqActor);
            if (allowedSet) {
              overview.namespaces = (overview.namespaces || []).filter((n) => allowedSet.has(String(n).toLowerCase()));
              overview.deployments = (overview.deployments || []).filter((d) => allowedSet.has(String(d.namespace).toLowerCase()));
              overview.replicaSets = (overview.replicaSets || []).filter((r) => allowedSet.has(String(r.namespace).toLowerCase()));
              overview.pods = (overview.pods || []).filter((p) => allowedSet.has(String(p.namespace).toLowerCase()));
              overview.events = (overview.events || []).filter((e) => !e.namespace || allowedSet.has(String(e.namespace).toLowerCase()));
            }
          }
          return sendJson(res, 200, overview);
        }
        if (pathname === '/api/k8s/yaml' && method === 'GET') {
          const kind = parsedUrl.searchParams.get('kind') || '';
          const ns = parsedUrl.searchParams.get('namespace') || 'default';
          const name = parsedUrl.searchParams.get('name') || '';
          if (isStrictSessionUser) {
            if (/^secrets?$/i.test(kind)) {
              return sendJson(res, 403, { error: 'Viewing Secret YAML requires Super User privileges.' });
            }
            if (!/^(persistentvolumes?|nodes?|namespaces?)$/i.test(kind) && !authStore.isNamespaceAllowed(reqActor, ns)) {
              return sendJson(res, 403, { error: `Access to namespace "${ns}" is not allowed for ${reqActor.username}.` });
            }
          }
          return sendJson(res, 200, await k8sPortal.getResourceYaml(kind, ns, name));
        }
        if (pathname === '/api/k8s/deploy' && method === 'POST') {
          const allowed = authStore.checkMutationAllowed('deploy', reqActor);
          if (!allowed.ok) return sendJson(res, allowed.statusCode, { error: allowed.error });
          const body = await readJsonBody(req);
          if (isStrictSessionUser && !authStore.isNamespaceAllowed(reqActor, body.namespace || 'default')) {
            return sendJson(res, 403, { error: `Namespace "${body.namespace || 'default'}" is not allowed for ${reqActor.username}.` });
          }
          const result = await k8sPortal.deployApp(body);
          authStore.recordAudit({
            action: 'deploy',
            profileId: reqActor.id,
            username: reqActor.username,
            role: reqActor.role,
            result: 'ok',
            message: `Deployed ${result.applied.map((a) => `${a.kind}/${a.name}`).join(', ')}`,
          });
          return sendJson(res, 201, result);
        }
        if (pathname === '/api/k8s/apply' && method === 'POST') {
          const allowed = authStore.checkMutationAllowed('apply_yaml', reqActor);
          if (!allowed.ok) return sendJson(res, allowed.statusCode, { error: allowed.error });
          const body = await readJsonBody(req);
          if (isStrictSessionUser && !authStore.isNamespaceAllowed(reqActor, body.namespace || 'default')) {
            return sendJson(res, 403, { error: `Namespace "${body.namespace || 'default'}" is not allowed for ${reqActor.username}.` });
          }
          const result = await k8sPortal.applyYaml(body.yaml, body.namespace || 'default');
          authStore.recordAudit({
            action: 'apply_yaml',
            profileId: reqActor.id,
            username: reqActor.username,
            role: reqActor.role,
            result: 'ok',
            message: `Applied ${result.applied.map((a) => `${a.kind}/${a.name}`).join(', ')}`,
          });
          return sendJson(res, 200, result);
        }
        if (pathname === '/api/k8s/namespaces' && method === 'POST') {
          const allowed = authStore.checkMutationAllowed('create_namespace', reqActor);
          if (!allowed.ok) return sendJson(res, allowed.statusCode, { error: allowed.error });
          if (isStrictSessionUser) {
            return sendJson(res, 403, { error: 'Creating namespaces requires Super User privileges.' });
          }
          const body = await readJsonBody(req);
          const result = await k8sPortal.createNamespace(body.name);
          authStore.recordAudit({
            action: 'create_namespace',
            profileId: reqActor.id,
            username: reqActor.username,
            role: reqActor.role,
            result: 'ok',
            message: `Created namespace ${body.name}`,
          });
          return sendJson(res, 201, result);
        }
        const scaleMatch = pathname.match(/^\/api\/k8s\/deployments\/([^/]+)\/([^/]+)\/scale$/);
        if (scaleMatch && method === 'POST') {
          const allowed = authStore.checkMutationAllowed('scale_deployment', reqActor);
          if (!allowed.ok) return sendJson(res, allowed.statusCode, { error: allowed.error });
          const ns = decodeURIComponent(scaleMatch[1]);
          if (isStrictSessionUser && !authStore.isNamespaceAllowed(reqActor, ns)) {
            return sendJson(res, 403, { error: `Namespace "${ns}" is not allowed for ${reqActor.username}.` });
          }
          const name = decodeURIComponent(scaleMatch[2]);
          const body = await readJsonBody(req);
          const result = await k8sPortal.scaleDeployment(ns, name, body.replicas);
          authStore.recordAudit({
            action: 'scale_deployment',
            profileId: reqActor.id,
            username: reqActor.username,
            role: reqActor.role,
            result: 'ok',
            message: `Scaled ${ns}/${name} to ${body.replicas} replica(s)`,
          });
          return sendJson(res, 200, result);
        }
        const restartMatch = pathname.match(/^\/api\/k8s\/deployments\/([^/]+)\/([^/]+)\/restart$/);
        if (restartMatch && method === 'POST') {
          const allowed = authStore.checkMutationAllowed('restart_deployment', reqActor);
          if (!allowed.ok) return sendJson(res, allowed.statusCode, { error: allowed.error });
          const ns = decodeURIComponent(restartMatch[1]);
          if (isStrictSessionUser && !authStore.isNamespaceAllowed(reqActor, ns)) {
            return sendJson(res, 403, { error: `Namespace "${ns}" is not allowed for ${reqActor.username}.` });
          }
          const name = decodeURIComponent(restartMatch[2]);
          const result = await k8sPortal.restartDeployment(ns, name);
          authStore.recordAudit({
            action: 'restart_deployment',
            profileId: reqActor.id,
            username: reqActor.username,
            role: reqActor.role,
            result: 'ok',
            message: `Rolling restart triggered for ${ns}/${name}`,
          });
          return sendJson(res, 200, result);
        }
        const rsScaleMatch = pathname.match(/^\/api\/k8s\/replicasets\/([^/]+)\/([^/]+)\/scale$/);
        if (rsScaleMatch && method === 'POST') {
          const allowed = authStore.checkMutationAllowed('scale_replicaset', reqActor);
          if (!allowed.ok) return sendJson(res, allowed.statusCode, { error: allowed.error });
          const ns = decodeURIComponent(rsScaleMatch[1]);
          if (isStrictSessionUser && !authStore.isNamespaceAllowed(reqActor, ns)) {
            return sendJson(res, 403, { error: `Namespace "${ns}" is not allowed for ${reqActor.username}.` });
          }
          const name = decodeURIComponent(rsScaleMatch[2]);
          const body = await readJsonBody(req);
          const result = await k8sPortal.scaleReplicaSet(ns, name, body.replicas);
          authStore.recordAudit({
            action: 'scale_replicaset',
            profileId: reqActor.id,
            username: reqActor.username,
            role: reqActor.role,
            result: 'ok',
            message: `Scaled ReplicaSet ${ns}/${name} to ${body.replicas} replica(s)`,
          });
          return sendJson(res, 200, result);
        }
        const rsRestartMatch = pathname.match(/^\/api\/k8s\/replicasets\/([^/]+)\/([^/]+)\/restart$/);
        if (rsRestartMatch && method === 'POST') {
          const allowed = authStore.checkMutationAllowed('restart_replicaset', reqActor);
          if (!allowed.ok) return sendJson(res, allowed.statusCode, { error: allowed.error });
          const ns = decodeURIComponent(rsRestartMatch[1]);
          if (isStrictSessionUser && !authStore.isNamespaceAllowed(reqActor, ns)) {
            return sendJson(res, 403, { error: `Namespace "${ns}" is not allowed for ${reqActor.username}.` });
          }
          const name = decodeURIComponent(rsRestartMatch[2]);
          const result = await k8sPortal.restartReplicaSet(ns, name);
          authStore.recordAudit({
            action: 'restart_replicaset',
            profileId: reqActor.id,
            username: reqActor.username,
            role: reqActor.role,
            result: 'ok',
            message: `Restart triggered for ReplicaSet ${ns}/${name}`,
          });
          return sendJson(res, 200, result);
        }
        const workloadLogsMatch = pathname.match(/^\/api\/k8s\/(deployments|replicasets|jobs)\/([^/]+)\/([^/]+)\/logs$/);
        if (workloadLogsMatch && method === 'GET') {
          const kind = workloadLogsMatch[1];
          const ns = decodeURIComponent(workloadLogsMatch[2]);
          if (isStrictSessionUser && !authStore.isNamespaceAllowed(reqActor, ns)) {
            return sendJson(res, 403, { error: `Namespace "${ns}" is not allowed for ${reqActor.username}.` });
          }
          const name = decodeURIComponent(workloadLogsMatch[3]);
          return sendJson(
            res,
            200,
            await k8sPortal.getWorkloadLogs(kind, ns, name, {
              tailLines: parsedUrl.searchParams.get('tailLines') || 100,
              timestamps: parsedUrl.searchParams.get('timestamps') !== 'false',
              container: parsedUrl.searchParams.get('container') || '',
            })
          );
        }
        const logsMatch = pathname.match(/^\/api\/k8s\/pods\/([^/]+)\/([^/]+)\/logs$/);
        if (logsMatch && method === 'GET') {
          const ns = decodeURIComponent(logsMatch[1]);
          if (isStrictSessionUser && !authStore.isNamespaceAllowed(reqActor, ns)) {
            return sendJson(res, 403, { error: `Namespace "${ns}" is not allowed for ${reqActor.username}.` });
          }
          return sendJson(
            res,
            200,
            await k8sPortal.getPodLogs(ns, decodeURIComponent(logsMatch[2]), {
              tailLines: parsedUrl.searchParams.get('tailLines') || 100,
              timestamps: parsedUrl.searchParams.get('timestamps') !== 'false',
              container: parsedUrl.searchParams.get('container') || '',
            })
          );
        }
        const listMatch = pathname.match(/^\/api\/k8s\/resources\/([^/]+)$/);
        if (listMatch && method === 'GET') {
          const kind = decodeURIComponent(listMatch[1]);
          const ns = parsedUrl.searchParams.get('namespace') || 'all';
          let items = await k8sPortal.listResources(kind, ns);
          if (isStrictSessionUser) {
            const allowedSet = authStore.parseAllowedNamespaces(reqActor);
            if (allowedSet && !['nodes', 'persistentvolumes', 'namespaces'].includes(kind.toLowerCase())) {
              items = items.filter((item) => !item.namespace || allowedSet.has(String(item.namespace).toLowerCase()));
            }
          }
          return sendJson(res, 200, { kind, items });
        }
        const delMatch = pathname.match(/^\/api\/k8s\/resources\/([^/]+)\/([^/]+)\/([^/]+)$/);
        if (delMatch && method === 'DELETE') {
          const allowed = authStore.checkMutationAllowed('delete_resource', reqActor);
          if (!allowed.ok) return sendJson(res, allowed.statusCode, { error: allowed.error });
          const kind = decodeURIComponent(delMatch[1]);
          const ns = decodeURIComponent(delMatch[2]) === '_' ? '' : decodeURIComponent(delMatch[2]);
          if (isStrictSessionUser && ns && !authStore.isNamespaceAllowed(reqActor, ns)) {
            return sendJson(res, 403, { error: `Namespace "${ns}" is not allowed for ${reqActor.username}.` });
          }
          const name = decodeURIComponent(delMatch[3]);
          const result = await k8sPortal.deleteResource(kind, ns, name);
          authStore.recordAudit({
            action: 'delete_resource',
            profileId: reqActor.id,
            username: reqActor.username,
            role: reqActor.role,
            result: 'ok',
            message: `Deleted ${kind}/${ns ? `${ns}/` : ''}${name}`,
          });
          return sendJson(res, 200, result);
        }
        return sendJson(res, 404, { error: 'K8s portal API route not found' });
      }

      if (pathname.startsWith('/api/')) {
        return sendJson(res, 404, { error: 'API route not found' });
      }

      if (method !== 'GET' && method !== 'HEAD') {
        return sendJson(res, 405, { error: 'Method not allowed' });
      }

      return serveStatic(req, res, pathname);
    } catch (err) {
      const code = err.statusCode || 500;
      logger.error('Request error', { method, path: pathname, status: code, error: err.message });
      if (!res.headersSent) {
        return sendJson(res, code, { error: code === 500 ? 'Internal server error' : err.message });
      }
      res.end();
    }
  });

  function shutdown(signal) {
    if (isShuttingDown) return;
    isShuttingDown = true;
    logger.info('Graceful shutdown initiated', { signal });
    const forceTimer = setTimeout(() => {
      logger.warn('Forcing exit after shutdown timeout');
      process.exit(1);
    }, 10000);
    forceTimer.unref();

    server.close((err) => {
      clearTimeout(forceTimer);
      if (err) {
        logger.error('Error closing HTTP server', { error: err.message });
        process.exit(1);
      }
      logger.info('Server closed cleanly');
      process.exit(0);
    });
  }

  return { server, config, logger, store, shutdown };
}

if (require.main === module) {
  const app = createApp();
  app.server.listen(app.config.port, app.config.host, () => {
    app.logger.info('OpsHub server listening', {
      url: `http://${app.config.host === '0.0.0.0' ? 'localhost' : app.config.host}:${app.config.port}`,
      port: app.config.port,
      env: app.config.appEnv,
      version: app.config.appVersion,
      storageMode: app.store.isPersistent() ? 'persistent' : 'in-memory',
      dataDir: app.config.dataDir,
    });
  });

  process.on('SIGTERM', () => app.shutdown('SIGTERM'));
  process.on('SIGINT', () => app.shutdown('SIGINT'));
}

module.exports = { createApp };
