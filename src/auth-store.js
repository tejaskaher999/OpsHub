'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const SCRYPT_KEYLEN = 64;
const MAX_AUDIT_ENTRIES = 200;
const MAX_APP_LOGS = 400;

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, SCRYPT_KEYLEN).toString('hex');
  return { salt, hash: derived };
}

function verifyPasswordHash(password, stored) {
  if (!stored || !stored.salt || !stored.hash) return false;
  try {
    const derived = crypto.scryptSync(String(password), stored.salt, SCRYPT_KEYLEN);
    const expected = Buffer.from(stored.hash, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function encryptSecret(plaintext, key) {
  if (!plaintext) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString('hex'),
    tag: tag.toString('hex'),
    data: encrypted.toString('hex'),
  };
}

function decryptSecret(blob, key) {
  if (!blob || !blob.iv || !blob.tag || !blob.data) return null;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(blob.iv, 'hex'));
    decipher.setAuthTag(Buffer.from(blob.tag, 'hex'));
    const plain = Buffer.concat([decipher.update(Buffer.from(blob.data, 'hex')), decipher.final()]);
    return plain.toString('utf8');
  } catch {
    return null;
  }
}

function sanitizeUsername(raw, fallback) {
  const s = String(raw || '').trim().slice(0, 64);
  return s || fallback;
}

function createAuthStore(dataDir, logger) {
  const credsPath = path.join(dataDir, 'k8s-credentials.json');
  const auditPath = path.join(dataDir, 'k8s-audit.json');
  const appLogBuffer = [];
  const sessions = new Map();
  const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

  // Derive encryption key from env secret or a persisted local random key file
  const keyFile = path.join(dataDir, '.k8s-portal.key');
  let masterKey;
  if (process.env.K8S_PORTAL_SECRET_KEY) {
    masterKey = crypto.createHash('sha256').update(process.env.K8S_PORTAL_SECRET_KEY).digest();
  } else {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      if (fs.existsSync(keyFile)) {
        masterKey = Buffer.from(fs.readFileSync(keyFile, 'utf8').trim(), 'hex');
      } else {
        masterKey = crypto.randomBytes(32);
        fs.writeFileSync(keyFile, masterKey.toString('hex'), { encoding: 'utf8', mode: 0o600 });
      }
      if (masterKey.length !== 32) {
        masterKey = crypto.createHash('sha256').update(masterKey).digest();
      }
    } catch {
      masterKey = crypto.randomBytes(32);
    }
  }

  let data = {
    activeProfileId: 'normal',
    enforceReadOnlyForNormal: false,
    profiles: [
      {
        id: 'normal',
        role: 'normal',
        username: 'developer',
        label: 'Normal User',
        description: 'Standard Kubernetes user context (read pods/logs and manage workloads in allowed namespaces).',
        k8sServer: '',
        k8sContext: '',
        allowedNamespaces: 'default, opshub',
        passwordHash: null,
        tokenEnc: null,
        updatedAt: null,
      },
      {
        id: 'superuser',
        role: 'superuser',
        username: 'cluster-admin',
        label: 'Super User',
        description: 'Elevated cluster-admin Kubernetes context (full apply, scale, restart, delete, and namespace management).',
        k8sServer: '',
        k8sContext: '',
        allowedNamespaces: '*',
        passwordHash: null,
        tokenEnc: null,
        updatedAt: null,
      },
    ],
  };

  let audit = [];
  let persistent = false;

  try {
    fs.mkdirSync(dataDir, { recursive: true });
    if (fs.existsSync(credsPath)) {
      const parsed = JSON.parse(fs.readFileSync(credsPath, 'utf8'));
      if (parsed && Array.isArray(parsed.profiles) && parsed.profiles.length >= 1) {
        data = {
          activeProfileId: parsed.activeProfileId || 'normal',
          enforceReadOnlyForNormal: Boolean(parsed.enforceReadOnlyForNormal),
          profiles: parsed.profiles,
        };
      }
    }
    if (fs.existsSync(auditPath)) {
      const parsedAudit = JSON.parse(fs.readFileSync(auditPath, 'utf8'));
      if (Array.isArray(parsedAudit)) audit = parsedAudit.slice(0, MAX_AUDIT_ENTRIES);
    }
    persistent = true;
  } catch (err) {
    logger.warn('Auth store running in-memory', { error: err.message });
    persistent = false;
  }

  function saveCreds() {
    if (!persistent) return false;
    try {
      const tmp = `${credsPath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, credsPath);
      return true;
    } catch (err) {
      logger.error('Failed to persist credentials store', { error: err.message });
      return false;
    }
  }

  function saveAudit() {
    if (!persistent) return false;
    try {
      const tmp = `${auditPath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(audit, null, 2), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, auditPath);
      return true;
    } catch (err) {
      logger.warn('Failed to persist audit log', { error: err.message });
      return false;
    }
  }

  function pushAppLog(entry) {
    appLogBuffer.push(entry);
    if (appLogBuffer.length > MAX_APP_LOGS) {
      appLogBuffer.splice(0, appLogBuffer.length - MAX_APP_LOGS);
    }
  }

  function recordAudit({ action, profileId, username, role, result, message }) {
    const entry = {
      time: new Date().toISOString(),
      action,
      profileId: profileId || data.activeProfileId,
      username: username || getActiveProfile().username,
      role: role || getActiveProfile().role,
      result: result || 'ok',
      message: String(message || '').slice(0, 300),
    };
    audit.unshift(entry);
    if (audit.length > MAX_AUDIT_ENTRIES) audit.length = MAX_AUDIT_ENTRIES;
    saveAudit();
    pushAppLog({
      time: entry.time,
      level: result === 'denied' || result === 'error' ? 'warn' : 'info',
      msg: `k8s_audit: ${action} (${result})`,
      user: entry.username,
      role: entry.role,
      detail: entry.message,
    });
    return entry;
  }

  function getProfile(id) {
    return data.profiles.find((p) => p.id === id) || null;
  }

  function getActiveProfile() {
    return getProfile(data.activeProfileId) || data.profiles[0];
  }

  function publicProfile(p) {
    return {
      id: p.id,
      role: p.role,
      username: p.username,
      label: p.label,
      description: p.description,
      k8sServer: p.k8sServer || '',
      k8sContext: p.k8sContext || '',
      allowedNamespaces: p.allowedNamespaces || (p.role === 'superuser' ? '*' : 'default'),
      hasPassword: Boolean(p.passwordHash),
      hasToken: Boolean(p.tokenEnc),
      updatedAt: p.updatedAt,
      active: p.id === data.activeProfileId,
    };
  }

  function requiresSuperuserSetup() {
    const su = getProfile('superuser');
    return !Boolean(su && su.passwordHash);
  }

  function setupSuperuser({ username, password } = {}) {
    const su = getProfile('superuser');
    if (!su) return { ok: false, statusCode: 404, error: 'Superuser profile not found.' };
    if (su.passwordHash) {
      return { ok: false, statusCode: 409, error: 'Super User password is already configured.' };
    }
    const pw = String(password || '');
    if (pw.length < 4) {
      return { ok: false, statusCode: 400, error: 'Super User password must be at least 4 characters.' };
    }
    if (typeof username === 'string' && username.trim()) {
      su.username = sanitizeUsername(username, su.username);
    }
    su.passwordHash = hashPassword(pw);
    su.updatedAt = new Date().toISOString();
    saveCreds();
    recordAudit({
      action: 'setup_superuser',
      profileId: su.id,
      username: su.username,
      role: su.role,
      result: 'ok',
      message: `Initial Super User password configured for ${su.username}`,
    });
    return { ok: true, profile: publicProfile(su), state: getPublicState() };
  }

  function getPublicState(actorProfile = null) {
    const active = actorProfile || getActiveProfile();
    return {
      activeProfileId: active.id,
      activeUser: publicProfile(active),
      requiresSuperuserSetup: requiresSuperuserSetup(),
      enforceReadOnlyForNormal: Boolean(data.enforceReadOnlyForNormal),
      storageMode: persistent ? 'persistent' : 'in-memory',
      profiles: data.profiles.map(publicProfile),
    };
  }

  function getActiveK8sOverride(actorProfile = null) {
    const active = actorProfile || getActiveProfile();
    const token = active.tokenEnc ? decryptSecret(active.tokenEnc, masterKey) : null;
    if (!active.k8sServer && !token) return null;
    return {
      server: active.k8sServer || '',
      token: token || '',
      context: active.k8sContext || active.username,
      role: active.role,
      username: active.username,
    };
  }

  function parseAllowedNamespaces(profile) {
    if (!profile || profile.role === 'superuser') return null; // null = unrestricted
    const raw = String(profile.allowedNamespaces || '*').trim();
    if (!raw || raw === '*') return null;
    return new Set(
      raw
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
    );
  }

  function isNamespaceAllowed(profile, namespace) {
    const allowed = parseAllowedNamespaces(profile);
    if (!allowed) return true;
    const ns = String(namespace || 'default').trim().toLowerCase();
    if (ns === 'all' || ns === '*') return false;
    return allowed.has(ns);
  }

  function loginUser(identifier, password) {
    const key = String(identifier || '').trim().toLowerCase();
    const profile = data.profiles.find(
      (p) => p.id.toLowerCase() === key || p.username.toLowerCase() === key
    );
    if (!profile) {
      recordAudit({
        action: 'login',
        username: key || 'unknown',
        role: 'normal',
        result: 'denied',
        message: `Login failed: unknown user "${key}"`,
      });
      return { ok: false, statusCode: 401, error: 'Invalid username or password.' };
    }
    if (profile.passwordHash) {
      if (!password || !verifyPasswordHash(password, profile.passwordHash)) {
        recordAudit({
          action: 'login',
          profileId: profile.id,
          username: profile.username,
          role: profile.role,
          result: 'denied',
          message: `Login failed: wrong password for ${profile.username}`,
        });
        return { ok: false, statusCode: 401, error: 'Invalid username or password.' };
      }
    }
    const sessionId = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    sessions.set(sessionId, {
      sessionId,
      profileId: profile.id,
      createdAt: now,
      expiresAt: now + SESSION_TTL_MS,
    });
    recordAudit({
      action: 'login',
      profileId: profile.id,
      username: profile.username,
      role: profile.role,
      result: 'ok',
      message: `Session started for ${profile.username} (${profile.role})`,
    });
    return { ok: true, sessionId, user: publicProfile(profile) };
  }

  function getSession(sessionId) {
    if (!sessionId || typeof sessionId !== 'string') return null;
    const sess = sessions.get(sessionId);
    if (!sess) return null;
    if (Date.now() > sess.expiresAt) {
      sessions.delete(sessionId);
      return null;
    }
    const profile = getProfile(sess.profileId);
    if (!profile) {
      sessions.delete(sessionId);
      return null;
    }
    return {
      sessionId: sess.sessionId,
      profile,
      user: publicProfile(profile),
    };
  }

  function logoutSession(sessionId) {
    const sess = getSession(sessionId);
    if (sessionId) sessions.delete(sessionId);
    if (sess) {
      recordAudit({
        action: 'logout',
        profileId: sess.profile.id,
        username: sess.profile.username,
        role: sess.profile.role,
        result: 'ok',
        message: `Session ended for ${sess.profile.username}`,
      });
    }
    return { ok: true };
  }

  function revokeProfileSessions(profileId) {
    for (const [sid, sess] of sessions.entries()) {
      if (sess.profileId === profileId) sessions.delete(sid);
    }
  }

  function verifyProfile(id, password) {
    const p = getProfile(id);
    if (!p) return { ok: false, error: 'Profile not found', statusCode: 404 };
    if (!p.passwordHash) {
      return { ok: true, configured: false, profile: publicProfile(p) };
    }
    if (!password) {
      recordAudit({
        action: 'verify_password',
        profileId: p.id,
        username: p.username,
        role: p.role,
        result: 'denied',
        message: 'Password required to verify credentials',
      });
      return { ok: false, error: 'Password is required for this user profile.', statusCode: 401 };
    }
    const ok = verifyPasswordHash(password, p.passwordHash);
    if (!ok) {
      recordAudit({
        action: 'verify_password',
        profileId: p.id,
        username: p.username,
        role: p.role,
        result: 'denied',
        message: 'Invalid password supplied',
      });
      return { ok: false, error: 'Incorrect password. Verification failed.', statusCode: 401 };
    }
    recordAudit({
      action: 'verify_password',
      profileId: p.id,
      username: p.username,
      role: p.role,
      result: 'ok',
      message: 'Credentials verified successfully',
    });
    return { ok: true, configured: true, profile: publicProfile(p) };
  }

  function updateProfile(id, input) {
    let profile = getProfile(id);
    const isNew = !profile;

    if (isNew) {
      const role = input.role === 'superuser' ? 'superuser' : 'normal';
      const safeId = String(id || `${role}-${crypto.randomBytes(3).toString('hex')}`)
        .toLowerCase()
        .replace(/[^a-z0-9-_]/g, '-');
      if (!safeId || safeId.length > 40) {
        return { ok: false, statusCode: 400, error: 'Invalid profile id.' };
      }
      profile = {
        id: safeId,
        role,
        username: sanitizeUsername(input.username, role === 'superuser' ? 'admin' : 'user'),
        label: sanitizeUsername(input.label, role === 'superuser' ? 'Super User' : 'Normal User'),
        description: String(input.description || '').slice(0, 200),
        k8sServer: '',
        k8sContext: '',
        allowedNamespaces: role === 'superuser' ? '*' : 'default',
        passwordHash: null,
        tokenEnc: null,
        updatedAt: null,
      };
      data.profiles.push(profile);
    } else if (profile.passwordHash) {
      // Updating an existing password-protected profile requires currentPassword verification!
      const currentPw = String(input.currentPassword || '');
      if (!verifyPasswordHash(currentPw, profile.passwordHash)) {
        recordAudit({
          action: 'update_credentials',
          profileId: profile.id,
          username: profile.username,
          role: profile.role,
          result: 'denied',
          message: 'Current password mismatch while updating profile',
        });
        return {
          ok: false,
          statusCode: 401,
          error: 'Current password is required and must match to update this user.',
        };
      }
    }

    if (input.username !== undefined) {
      profile.username = sanitizeUsername(input.username, profile.username);
    }
    if (input.label !== undefined) {
      profile.label = sanitizeUsername(input.label, profile.label);
    }
    if (input.description !== undefined) {
      profile.description = String(input.description || '').trim().slice(0, 200);
    }
    if (input.role === 'normal' || input.role === 'superuser') {
      profile.role = input.role;
    }
    if (input.k8sServer !== undefined) {
      const rawServer = String(input.k8sServer || '').trim();
      if (rawServer && !/^https?:\/\//i.test(rawServer)) {
        return { ok: false, statusCode: 400, error: 'Kubernetes API Server URL must start with http:// or https://.' };
      }
      profile.k8sServer = rawServer.replace(/\/+$/, '');
    }
    if (input.k8sContext !== undefined) {
      profile.k8sContext = String(input.k8sContext || '').trim().slice(0, 120);
    }
    if (input.allowedNamespaces !== undefined) {
      profile.allowedNamespaces = String(input.allowedNamespaces || '').trim().slice(0, 240) || '*';
    }
    if (typeof input.newPassword === 'string' && input.newPassword.length > 0) {
      if (input.newPassword.length < 4) {
        return { ok: false, statusCode: 400, error: 'Password must be at least 4 characters.' };
      }
      profile.passwordHash = hashPassword(input.newPassword);
      revokeProfileSessions(profile.id);
    } else if (isNew && typeof input.password === 'string' && input.password.length > 0) {
      if (input.password.length < 4) {
        return { ok: false, statusCode: 400, error: 'Password must be at least 4 characters.' };
      }
      profile.passwordHash = hashPassword(input.password);
    }
    if (typeof input.clearToken === 'boolean' && input.clearToken) {
      profile.tokenEnc = null;
    } else if (typeof input.token === 'string' && input.token.trim()) {
      profile.tokenEnc = encryptSecret(input.token.trim(), masterKey);
    }
    profile.updatedAt = new Date().toISOString();

    saveCreds();
    recordAudit({
      action: isNew ? 'create_credentials' : 'update_credentials',
      profileId: profile.id,
      username: profile.username,
      role: profile.role,
      result: 'ok',
      message: `${isNew ? 'Added' : 'Updated'} ${profile.role} profile (${profile.username})`,
    });
    return { ok: true, profile: publicProfile(profile), state: getPublicState() };
  }

  function switchActiveProfile(id, password) {
    const profile = getProfile(id);
    if (!profile) return { ok: false, statusCode: 404, error: 'User profile not found.' };

    // Always verify password if configured on the target profile
    if (profile.passwordHash) {
      const check = verifyProfile(id, password);
      if (!check.ok) return check;
    }

    data.activeProfileId = profile.id;
    saveCreds();
    recordAudit({
      action: 'switch_user',
      profileId: profile.id,
      username: profile.username,
      role: profile.role,
      result: 'ok',
      message: `Switched active execution context to ${profile.username} (${profile.role})`,
    });
    return { ok: true, state: getPublicState() };
  }

  function deleteProfile(id, password) {
    if (id === 'normal' || id === 'superuser') {
      return { ok: false, statusCode: 400, error: 'Built-in normal and superuser profiles cannot be deleted.' };
    }
    const profile = getProfile(id);
    if (!profile) return { ok: false, statusCode: 404, error: 'Profile not found.' };
    if (profile.passwordHash) {
      const check = verifyProfile(id, password);
      if (!check.ok) return check;
    }
    data.profiles = data.profiles.filter((p) => p.id !== id);
    revokeProfileSessions(id);
    if (data.activeProfileId === id) data.activeProfileId = 'normal';
    saveCreds();
    recordAudit({
      action: 'delete_credentials',
      profileId: id,
      username: profile.username,
      role: profile.role,
      result: 'ok',
      message: `Removed profile ${profile.username}`,
    });
    return { ok: true, state: getPublicState() };
  }

  function setEnforceReadOnly(enabled, superPassword) {
    const su = getProfile('superuser');
    if (su && su.passwordHash) {
      const check = verifyProfile('superuser', superPassword);
      if (!check.ok) return check;
    }
    data.enforceReadOnlyForNormal = Boolean(enabled);
    saveCreds();
    recordAudit({
      action: 'policy_change',
      result: 'ok',
      message: `Read-only enforcement for Normal User set to ${data.enforceReadOnlyForNormal}`,
    });
    return { ok: true, state: getPublicState() };
  }

  function checkMutationAllowed(actionName, actorProfile = null) {
    const active = actorProfile || getActiveProfile();
    if (data.enforceReadOnlyForNormal && active.role !== 'superuser') {
      recordAudit({
        action: actionName,
        profileId: active.id,
        username: active.username,
        role: active.role,
        result: 'denied',
        message: `Blocked "${actionName}" — Normal User (${active.username}) is in read-only mode. Switch to Super User.`,
      });
      return {
        ok: false,
        statusCode: 403,
        error: `Permission denied: Normal User (${active.username}) is read-only. Switch to Super User in Credentials to execute "${actionName}".`,
      };
    }
    return { ok: true, profile: active };
  }

  function getAudit(limit = 100) {
    return audit.slice(0, Math.min(MAX_AUDIT_ENTRIES, Math.max(1, Number(limit) || 100)));
  }

  function getAppLogs(limit = 200) {
    const n = Math.min(MAX_APP_LOGS, Math.max(1, Number(limit) || 200));
    return appLogBuffer.slice(-n);
  }

  return {
    getPublicState,
    publicProfile,
    getActiveProfile,
    getActiveK8sOverride,
    parseAllowedNamespaces,
    isNamespaceAllowed,
    loginUser,
    getSession,
    logoutSession,
    requiresSuperuserSetup,
    setupSuperuser,
    updateProfile,
    verifyProfile,
    switchActiveProfile,
    deleteProfile,
    setEnforceReadOnly,
    checkMutationAllowed,
    recordAudit,
    getAudit,
    pushAppLog,
    getAppLogs,
  };
}

module.exports = { createAuthStore };
