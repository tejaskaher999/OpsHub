'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../src/server');

let app;
let baseUrl;
let tempDir;

async function req(urlPath, opts = {}) {
  return fetch(`${baseUrl}${urlPath}`, opts);
}

describe('OpsHub Server', () => {
  before(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opshub-test-'));
    app = createApp({
      host: '127.0.0.1',
      port: 0,
      dataDir: tempDir,
      logLevel: 'error',
      appName: 'OpsHub-Test',
      appVersion: '1.0.0-test',
    });
    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const addr = app.server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise((resolve) => app.server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('serves /healthz and /readyz probes', async () => {
    const h = await req('/healthz');
    assert.equal(h.status, 200);
    const hJson = await h.json();
    assert.equal(hJson.status, 'ok');
    assert.equal(hJson.service, 'OpsHub-Test');

    const r = await req('/readyz');
    assert.equal(r.status, 200);
    const rJson = await r.json();
    assert.equal(rJson.status, 'ready');
    assert.equal(rJson.storageMode, 'persistent');
  });

  it('exposes Prometheus /metrics output', async () => {
    const res = await req('/metrics');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/plain/);
    const body = await res.text();
    assert.match(body, /opshub_http_requests_total/);
    assert.match(body, /opshub_storage_persistent 1/);
  });

  it('returns runtime info on /api/info', async () => {
    const res = await req('/api/info');
    assert.equal(res.status, 200);
    const info = await res.json();
    assert.equal(info.app.name, 'OpsHub-Test');
    assert.equal(info.storage.mode, 'persistent');
    assert.ok(info.host.hostname);
    assert.ok(info.host.nodeVersion);
  });

  it('serves frontend static assets with security headers', async () => {
    const html = await req('/');
    assert.equal(html.status, 200);
    assert.equal(html.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(html.headers.get('x-frame-options'), 'SAMEORIGIN');
    assert.ok(html.headers.get('content-security-policy'));
    const text = await html.text();
    assert.match(text, /OpsHub/);

    const js = await req('/app.js');
    assert.equal(js.status, 200);
    const css = await req('/styles.css');
    assert.equal(css.status, 200);
    const svg = await req('/favicon.svg');
    assert.equal(svg.status, 200);
  });

  it('blocks path traversal attempts', async () => {
    const res = await req('/..%2fpackage.json');
    assert.ok([400, 403, 404].includes(res.status), `Expected 400/403/404, got ${res.status}`);
  });

  it('supports full CRUD for bookmarks and persists to disk', async () => {
    const createRes = await req('/api/bookmarks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Test Service',
        url: 'https://example.com',
        category: 'CI',
        description: 'Integration test item',
      }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    assert.ok(created.id);

    // Reject unsafe URL scheme
    const badRes = await req('/api/bookmarks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Bad', url: 'javascript:alert(1)' }),
    });
    assert.equal(badRes.status, 400);

    // Update
    const updRes = await req(`/api/bookmarks/${created.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Updated Service' }),
    });
    assert.equal(updRes.status, 200);
    const updated = await updRes.json();
    assert.equal(updated.name, 'Updated Service');

    // Verify persisted in state.json
    const disk = JSON.parse(fs.readFileSync(path.join(tempDir, 'state.json'), 'utf8'));
    assert.ok(disk.bookmarks.some((b) => b.id === created.id && b.name === 'Updated Service'));

    // Delete
    const delRes = await req(`/api/bookmarks/${created.id}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
  });

  it('supports full CRUD for runbook notes', async () => {
    const createRes = await req('/api/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Test Note',
        tags: ['k8s', 'ops'],
        pinned: true,
        content: 'kubectl get pods',
      }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    assert.equal(created.pinned, true);

    const updRes = await req(`/api/notes/${created.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pinned: false }),
    });
    assert.equal(updRes.status, 200);
    assert.equal((await updRes.json()).pinned, false);

    const delRes = await req(`/api/notes/${created.id}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
  });

  it('checks internal relative endpoint via /api/check', async () => {
    const res = await req('/api/check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: '/healthz' }),
    });
    assert.equal(res.status, 200);
    const result = await res.json();
    assert.equal(result.ok, true);
    assert.equal(result.status, 200);
    assert.equal(typeof result.latencyMs, 'number');
  });

  it('exports JSON backup cleanly', async () => {
    const res = await req('/api/export');
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(Array.isArray(data.bookmarks));
    assert.ok(Array.isArray(data.notes));
  });

  it('serves the Kubernetes Deployment Portal UI at /k8s', async () => {
    const res = await req('/k8s');
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /CPU usage history/);
    assert.match(html, /Memory usage history/);
    assert.equal((await req('/k8s.css')).status, 200);
    assert.equal((await req('/k8s.js')).status, 200);
  });

  it('supports full K8s Portal lifecycle (deploy, scale, logs, restart, yaml, delete)', async () => {
    const prevMode = process.env.K8S_PORTAL_MODE;
    process.env.K8S_PORTAL_MODE = 'simulation';

    try {
      const ov = await req('/api/k8s/overview?namespace=default');
      assert.equal(ov.status, 200);
      const ovJson = await ov.json();
      assert.ok(Array.isArray(ovJson.deployments));
      assert.ok(Array.isArray(ovJson.pods));
      assert.ok(ovJson.metrics.cpuHistory.length >= 1);
      assert.match(ovJson.metrics.source, /Telemetry|Metrics Server/);

      // Deploy app (Deployment + Service)
      const depRes = await req('/api/k8s/deploy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'portal-test-app',
          namespace: 'default',
          image: 'nginx:1.27-alpine',
          replicas: 2,
          port: 80,
          serviceType: 'NodePort',
          createService: true,
          env: 'ENV=staging',
        }),
      });
      assert.equal(depRes.status, 201);
      const depJson = await depRes.json();
      assert.ok(depJson.applied.some((a) => a.kind === 'Deployment' && a.name === 'portal-test-app'));
      assert.ok(depJson.applied.some((a) => a.kind === 'Service' && a.name === 'portal-test-app'));

      // Scale replicas 2 -> 4
      const scaleRes = await req('/api/k8s/deployments/default/portal-test-app/scale', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ replicas: 4 }),
      });
      assert.equal(scaleRes.status, 200);
      assert.equal((await scaleRes.json()).replicas, 4);

      const podsAfterScale = await (await req('/api/k8s/resources/pods?namespace=default')).json();
      const appPods = podsAfterScale.items.filter((p) => p.deployment === 'portal-test-app');
      assert.equal(appPods.length, 4);

      // Pod logs
      const logsRes = await req(`/api/k8s/pods/default/${appPods[0].name}/logs?tailLines=50`);
      assert.equal(logsRes.status, 200);
      assert.match((await logsRes.json()).logs, /portal-test-app/);

      // Rolling restart
      const restartRes = await req('/api/k8s/deployments/default/portal-test-app/restart', { method: 'POST' });
      assert.equal(restartRes.status, 200);
      assert.ok((await restartRes.json()).restartedAt);

      // Resource YAML inspection
      const yamlRes = await req('/api/k8s/yaml?kind=deployments&namespace=default&name=portal-test-app');
      assert.equal(yamlRes.status, 200);
      assert.match((await yamlRes.json()).yaml, /kind: Deployment/);

      // Apply raw YAML for Pod, PersistentVolume, ReplicaSet, PVC, Service, ConfigMap, Secret, Ingress, Job, Namespace
      const podApply = await req('/api/k8s/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          namespace: 'default',
          yaml: `apiVersion: v1
kind: Pod
metadata:
  name: my-pod
  namespace: default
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
        }),
      });
      assert.equal(podApply.status, 200);
      assert.equal((await podApply.json()).applied[0].kind, 'Pod');

      const pvRsApply = await req('/api/k8s/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          namespace: 'default',
          yaml: `apiVersion: v1
kind: PersistentVolume
metadata:
  name: test-pv
spec:
  capacity:
    storage: 2Gi
  accessModes:
    - ReadWriteOnce
---
apiVersion: apps/v1
kind: ReplicaSet
metadata:
  name: test-rs
  namespace: default
spec:
  replicas: 1
  template:
    spec:
      containers:
        - name: app
          image: nginx:1.27-alpine`,
        }),
      });
      assert.equal(pvRsApply.status, 200);
      const pvRsJson = await pvRsApply.json();
      assert.equal(pvRsJson.applied.length, 2);

      // Apply raw multi-document YAML (ConfigMap)
      const applyRes = await req('/api/k8s/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          namespace: 'default',
          yaml: 'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: test-cm\n  namespace: default\ndata:\n  MODE: fast\n',
        }),
      });
      assert.equal(applyRes.status, 200);
      assert.equal((await applyRes.json()).applied[0].name, 'test-cm');

      // Secrets list masks values
      const secRes = await (await req('/api/k8s/resources/secrets?namespace=all')).json();
      assert.ok(Array.isArray(secRes.items));
      for (const s of secRes.items) {
        assert.equal(s.data, undefined);
      }

      // Delete created resources
      assert.equal((await req('/api/k8s/resources/deployments/default/portal-test-app', { method: 'DELETE' })).status, 200);
      assert.equal((await req('/api/k8s/resources/services/default/portal-test-app', { method: 'DELETE' })).status, 200);
      assert.equal((await req('/api/k8s/resources/configmaps/default/test-cm', { method: 'DELETE' })).status, 200);
      assert.equal((await req('/api/k8s/resources/persistentvolumes/_/test-pv', { method: 'DELETE' })).status, 200);
    } finally {
      if (prevMode === undefined) delete process.env.K8S_PORTAL_MODE;
      else process.env.K8S_PORTAL_MODE = prevMode;
    }
  });

  it('manages credentials, password verification, read-only policy, audit trail & app logs', async () => {
    const initial = await (await req('/api/k8s/credentials')).json();
    assert.ok(initial.profiles.some((p) => p.id === 'normal'));
    assert.ok(initial.profiles.some((p) => p.id === 'superuser'));
    assert.equal(initial.requiresSuperuserSetup, true);

    // First-time Super User setup works once, then returns 409 on repeat
    const firstSetup = await req('/api/k8s/credentials/setup-superuser', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin-ops', password: 'super-secret' }),
    });
    assert.equal(firstSetup.status, 200);
    const setupJson = await firstSetup.json();
    assert.equal(setupJson.profile.hasPassword, true);
    assert.equal(setupJson.profile.passwordHash, undefined);
    assert.equal(setupJson.state.requiresSuperuserSetup, false);

    const repeatSetup = await req('/api/k8s/credentials/setup-superuser', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'hacker', password: 'hacked' }),
    });
    assert.equal(repeatSetup.status, 409);

    // Wrong password rejected (401)
    const badVerify = await req('/api/k8s/credentials/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'superuser', password: 'wrong' }),
    });
    assert.equal(badVerify.status, 401);

    // Wrong password cannot update profile
    const badUpd = await req('/api/k8s/credentials/superuser', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'hijacked', currentPassword: 'wrong' }),
    });
    assert.equal(badUpd.status, 401);

    // Enable read-only enforcement for Normal User using Super User password
    const polRes = await req('/api/k8s/credentials/policy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enforceReadOnlyForNormal: true, password: 'super-secret' }),
    });
    assert.equal(polRes.status, 200);

    // Normal User mutation is blocked (403)
    const blocked = await req('/api/k8s/namespaces', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'should-fail' }),
    });
    assert.equal(blocked.status, 403);

    // Switch to Super User with wrong password -> 401
    const badSwitch = await req('/api/k8s/credentials/switch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'superuser', password: 'nope' }),
    });
    assert.equal(badSwitch.status, 401);

    // Switch to Super User with correct password -> 200
    const goodSwitch = await req('/api/k8s/credentials/switch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'superuser', password: 'super-secret' }),
    });
    assert.equal(goodSwitch.status, 200);
    assert.equal((await goodSwitch.json()).state.activeUser.role, 'superuser');

    // Audit trail & live app logs endpoints respond
    const audit = await (await req('/api/k8s/audit?limit=20')).json();
    assert.ok(audit.entries.length >= 3);
    assert.ok(audit.entries.some((e) => e.result === 'denied'));
    const appLogs = await (await req('/api/logs/app?limit=50')).json();
    assert.ok(Array.isArray(appLogs.logs));
    assert.ok(appLogs.logs.length > 0);
  });

  it('provides interactive shell terminal API with audit logging', async () => {
    const infoRes = await req('/api/k8s/shell/info');
    assert.equal(infoRes.status, 200);
    const info = await infoRes.json();
    assert.equal(info.enabled, true);
    assert.ok(info.cwd);

    const execRes = await req('/api/k8s/shell/exec', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'echo opshub-shell-ok' }),
    });
    assert.equal(execRes.status, 200);
    const out = await execRes.json();
    assert.equal(out.exitCode, 0);
    assert.match(out.stdout, /opshub-shell-ok/);

    // Verify shell command is logged in audit trail
    const audit = await (await req('/api/k8s/audit?limit=10')).json();
    assert.ok(audit.entries.some((e) => e.action === 'shell_exec' && e.message.includes('opshub-shell-ok')));
  });

  it('requires Super User to generate a node join command', async () => {
    // Switch back to normal user (no password set on normal)
    const swNormal = await req('/api/k8s/credentials/switch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'normal', password: '' }),
    });
    assert.equal(swNormal.status, 200);

    // Normal user is blocked (403)
    const denied = await req('/api/k8s/nodes/join-command', { method: 'POST' });
    assert.equal(denied.status, 403);

    // Switch to superuser with configured password -> 200
    const swSuper = await req('/api/k8s/credentials/switch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'superuser', password: 'super-secret' }),
    });
    assert.equal(swSuper.status, 200);

    const joinRes = await req('/api/k8s/nodes/join-command', { method: 'POST' });
    assert.equal(joinRes.status, 200);
    const joinJson = await joinRes.json();
    assert.match(joinJson.joinCommand, /kubeadm join/);
    assert.match(joinJson.controlPlaneCommand, /kubeadm token create/);
  });

  it('supports concurrent multi-user HttpOnly sessions without exposing sensitive data', async () => {
    // Sign in as Normal User (browser 1) and Super User (browser 2) simultaneously
    const normalLogin = await req('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'developer', password: '' }),
    });
    assert.equal(normalLogin.status, 200);
    const normalCookie = (normalLogin.headers.get('set-cookie') || '').split(';')[0];
    assert.match(normalCookie, /^opshub_sid=/);
    assert.match(normalLogin.headers.get('set-cookie') || '', /HttpOnly/i);

    const superLogin = await req('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin-ops', password: 'super-secret' }),
    });
    assert.equal(superLogin.status, 200);
    const superCookie = (superLogin.headers.get('set-cookie') || '').split(';')[0];
    assert.notEqual(normalCookie, superCookie);

    // Each session sees its own independent identity
    const meNormal = await (await req('/api/auth/me', { headers: { Cookie: normalCookie } })).json();
    const meSuper = await (await req('/api/auth/me', { headers: { Cookie: superCookie } })).json();
    assert.equal(meNormal.user.role, 'normal');
    assert.equal(meSuper.user.role, 'superuser');

    // Normal User session is blocked from Shell Terminal, Secret YAML, and disallowed namespaces
    const shellDenied = await req('/api/k8s/shell/exec', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: normalCookie },
      body: JSON.stringify({ command: 'echo should-be-blocked' }),
    });
    assert.equal(shellDenied.status, 403);

    const secretDenied = await req('/api/k8s/yaml?kind=secrets&namespace=opshub&name=opshub-tls', {
      headers: { Cookie: normalCookie },
    });
    assert.equal(secretDenied.status, 403);

    const nsDenied = await req('/api/k8s/yaml?kind=deployments&namespace=monitoring&name=prometheus-server', {
      headers: { Cookie: normalCookie },
    });
    assert.equal(nsDenied.status, 403);

    // Super User session still succeeds in parallel
    const shellOk = await req('/api/k8s/shell/exec', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: superCookie },
      body: JSON.stringify({ command: 'echo multiuser-ok' }),
    });
    assert.equal(shellOk.status, 200);

    // Logout invalidates the session
    const logoutRes = await req('/api/auth/logout', {
      method: 'POST',
      headers: { Cookie: normalCookie },
    });
    assert.equal(logoutRes.status, 200);
    const meAfterLogout = await (await req('/api/auth/me', { headers: { Cookie: normalCookie } })).json();
    assert.equal(meAfterLogout.authenticated, false);
  });

  it('supports ReplicaSet scale, restart, workload logs & object YAML views', async () => {
    const prevMode = process.env.K8S_PORTAL_MODE;
    process.env.K8S_PORTAL_MODE = 'simulation';
    try {
      const rsList = await (await req('/api/k8s/resources/replicasets?namespace=all')).json();
      assert.ok(rsList.items.length > 0);
      const targetRs = rsList.items[0];

      // Scale ReplicaSet
      const scaleRes = await req(
        `/api/k8s/replicasets/${encodeURIComponent(targetRs.namespace)}/${encodeURIComponent(targetRs.name)}/scale`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ replicas: 4 }),
        }
      );
      assert.equal(scaleRes.status, 200);
      assert.equal((await scaleRes.json()).replicas, 4);

      // Restart ReplicaSet
      const restartRes = await req(
        `/api/k8s/replicasets/${encodeURIComponent(targetRs.namespace)}/${encodeURIComponent(targetRs.name)}/restart`,
        { method: 'POST' }
      );
      assert.equal(restartRes.status, 200);

      // Workload logs for ReplicaSet & Deployment
      const rsLogs = await req(
        `/api/k8s/replicasets/${encodeURIComponent(targetRs.namespace)}/${encodeURIComponent(targetRs.name)}/logs?tailLines=50`
      );
      assert.equal(rsLogs.status, 200);
      assert.ok((await rsLogs.json()).logs.length > 0);

      const depList = await (await req('/api/k8s/resources/deployments?namespace=all')).json();
      if (depList.items.length > 0) {
        const dep = depList.items[0];
        const depLogs = await req(
          `/api/k8s/deployments/${encodeURIComponent(dep.namespace)}/${encodeURIComponent(dep.name)}/logs?tailLines=50`
        );
        assert.equal(depLogs.status, 200);
      }

      // YAML view for Namespace, Node, and Job (if present)
      const nsYaml = await req('/api/k8s/yaml?kind=namespaces&namespace=_&name=default');
      assert.equal(nsYaml.status, 200);
      assert.match((await nsYaml.json()).yaml, /kind:\s*Namespace/);

      const nodeList = await (await req('/api/k8s/resources/nodes?namespace=all')).json();
      if (nodeList.items.length > 0) {
        const nodeYaml = await req(`/api/k8s/yaml?kind=nodes&namespace=_&name=${encodeURIComponent(nodeList.items[0].name)}`);
        assert.equal(nodeYaml.status, 200);
        assert.match((await nodeYaml.json()).yaml, /kind:\s*Node/);
      }
    } finally {
      if (prevMode === undefined) delete process.env.K8S_PORTAL_MODE;
      else process.env.K8S_PORTAL_MODE = prevMode;
    }
  });
});
