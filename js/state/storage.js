/* Draft Local Storage Management — AES-GCM 256-bit Encrypted
 * Uses Web Crypto API (window.crypto.subtle) with PBKDF2 key derivation.
 * The encryption key is derived from the device ID stored locally.
 *
 * What this protects against:
 *   ✅ Casual inspection of browser localStorage / dev tools
 *   ✅ Shared/public computer glancing at stored financial data
 *   ✅ Generic browser extensions scanning localStorage for plaintext JSON
 *
 * What this does NOT protect against:
 *   ❌ A determined attacker with full browser profile access who can
 *      read both the ciphertext AND the device ID key material from the
 *      same localStorage bucket — key and ciphertext are co-located.
 *      Future upgrade: derive key from Firebase Auth session token instead.
 */

import { DRAFT_EXPIRY_MS } from '../config/constants.js';

const STORAGE_KEY = 'smartwill_draft';
const DEVICE_ID_KEY = 'smartwill_device_id';
const SALT = 'smartwill_india_v1_salt_2026';
const draftCryptoProvenance = new WeakMap();
const derivedKeyCache = new Map(); // In-memory only, non-extractable CryptoKey promises
let storageEpoch = 0;
let pendingWrites = [];
let activeWriteEpoch = null;
let activeDrainPromise = null;

export function hasPendingLocalDraftWrite() {
  return pendingWrites.length > 0 || (activeWriteEpoch !== null && activeWriteEpoch === storageEpoch);
}

export function invalidateDraftCacheAndPendingWrites() {
  storageEpoch++;
  derivedKeyCache.clear();
  const dropped = pendingWrites;
  pendingWrites = [];
  for (const entry of dropped) {
    for (const resolve of entry.waiters) {
      try { resolve(); } catch (_) {}
    }
  }
}

export function getDraftCryptoProvenance(draftObj) {
  if (!draftObj || typeof draftObj !== 'object') return null;
  return draftCryptoProvenance.get(draftObj) || null;
}

function isStorageAvailable() {
  return typeof window !== 'undefined' && typeof localStorage !== 'undefined';
}

function isCryptoAvailable() {
  return typeof window !== 'undefined' &&
    window.crypto &&
    window.crypto.subtle &&
    typeof window.crypto.subtle.importKey === 'function';
}

function getDeviceId() {
  if (!isStorageAvailable()) return 'fallback-device-id';
  let id = localStorage.getItem(DEVICE_ID_KEY);
  if (!id) {
    id = (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36));
    localStorage.setItem(DEVICE_ID_KEY, id);
  }
  return id;
}

function resolveActiveUid(explicitUid = null) {
  const fallbackUid = (typeof window !== 'undefined' && window.currentUser && typeof window.currentUser.uid === 'string')
    ? window.currentUser.uid.trim()
    : '';
  return (typeof explicitUid === 'string' && explicitUid.trim()) ? explicitUid.trim() : fallbackUid;
}

function getKeyMaterialString(preferLegacy = false, explicitUid = null) {
  const deviceId = getDeviceId();
  if (preferLegacy) return deviceId;
  const uid = resolveActiveUid(explicitUid);
  return uid ? `${deviceId}_${uid}` : deviceId;
}

function deriveKeyByMaterial(keyMaterialString) {
  if (derivedKeyCache.has(keyMaterialString)) {
    return derivedKeyCache.get(keyMaterialString);
  }
  const keyPromise = (async () => {
    const keyMaterial = await window.crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(keyMaterialString),
      { name: 'PBKDF2' },
      false,
      ['deriveKey']
    );
    return window.crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: new TextEncoder().encode(SALT), iterations: 100000, hash: 'SHA-256' },
      keyMaterial,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  })().catch((err) => {
    if (derivedKeyCache.get(keyMaterialString) === keyPromise) {
      derivedKeyCache.delete(keyMaterialString);
    }
    throw err;
  });
  derivedKeyCache.set(keyMaterialString, keyPromise);
  return keyPromise;
}

function deriveKey(preferLegacy = false, explicitUid = null) {
  return deriveKeyByMaterial(getKeyMaterialString(preferLegacy, explicitUid));
}

async function encryptPayloadByKeyMaterial(plaintext, keyMaterialString) {
  const key = await deriveKeyByMaterial(keyMaterialString);
  const iv = window.crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await window.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(plaintext)
  );
  const packed = new Uint8Array(12 + ciphertext.byteLength);
  packed.set(iv, 0);
  packed.set(new Uint8Array(ciphertext), 12);
  return btoa(String.fromCharCode(...packed));
}

async function decryptPayload(b64, explicitUid = null) {
  const packed = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  const uid = resolveActiveUid(explicitUid);
  if (uid) {
    try {
      const key = await deriveKey(false, uid);
      const decrypted = await window.crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: packed.slice(0, 12) },
        key,
        packed.slice(12)
      );
      return {
        plaintext: new TextDecoder().decode(decrypted),
        keyScope: 'user',
        authBoundUid: uid
      };
    } catch {
      // Fallback: try with legacy device-only key in case draft was saved before login,
      // explicitly marked 'device_legacy' so account-bound checkout restore fails closed.
    }
  }
  const legacyKey = await deriveKey(true, uid);
  const decrypted = await window.crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: packed.slice(0, 12) },
    legacyKey,
    packed.slice(12)
  );
  return {
    plaintext: new TextDecoder().decode(decrypted),
    keyScope: 'device_legacy',
    authBoundUid: null
  };
}

function legacyDecode(raw) {
  try { return JSON.parse(decodeURIComponent(atob(raw))); } catch { return null; }
}

export function hasStoredEncryptedDraft() {
  return isStorageAvailable() && Boolean(localStorage.getItem(STORAGE_KEY));
}

export async function loadDraft(explicitUid = null) {
  try {
    if (activeDrainPromise) {
      await activeDrainPromise.catch(() => {});
    }
    if (!isStorageAvailable()) return null;
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    let decoded = null;
    let keyScope = 'device_legacy';
    let authBoundUid = null;
    if (isCryptoAvailable()) {
      try {
        const result = await decryptPayload(raw, explicitUid);
        decoded = JSON.parse(result.plaintext);
        keyScope = result.keyScope;
        authBoundUid = result.authBoundUid;
      } catch {
        decoded = legacyDecode(raw); // backwards compat
        keyScope = 'device_legacy';
        authBoundUid = null;
      }
    } else {
      decoded = legacyDecode(raw);
      keyScope = 'device_legacy';
      authBoundUid = null;
    }
    if (!decoded) return null;
    if (decoded.timestamp && (Date.now() - decoded.timestamp > DRAFT_EXPIRY_MS)) {
      clearDraft(); return null;
    }
    if (!decoded.data || typeof decoded.data !== 'object') return null;
    const resolvedTimestamp = Number(decoded.data.updatedAtClient || decoded.timestamp || 0);
    const resolvedVersion = Number(decoded.data.draftVersion || decoded.draftVersion || 0);
    const draftObj = {
      ...decoded.data,
      updatedAtClient: resolvedTimestamp,
      draftVersion: resolvedVersion
    };
    draftCryptoProvenance.set(draftObj, { keyScope, authBoundUid });
    return draftObj;
  } catch { return null; }
}

function startDrainLoop() {
  if (activeDrainPromise) return activeDrainPromise;
  activeDrainPromise = (async () => {
    try {
      while (pendingWrites.length > 0) {
        const entry = pendingWrites.shift();
        activeWriteEpoch = entry.startEpoch;
        try {
          if (!isStorageAvailable()) continue;
          if (entry.startEpoch !== storageEpoch || localStorage.getItem(DEVICE_ID_KEY) !== entry.startDeviceId) {
            continue;
          }
          const encoded = isCryptoAvailable()
            ? await encryptPayloadByKeyMaterial(entry.payload, entry.capturedKeyMaterial)
            : btoa(encodeURIComponent(entry.payload));
          if (entry.startEpoch !== storageEpoch || localStorage.getItem(DEVICE_ID_KEY) !== entry.startDeviceId) {
            continue;
          }
          localStorage.setItem(STORAGE_KEY, encoded);
        } catch (e) {
          console.error('[SmartWill] Draft save error', e);
        } finally {
          activeWriteEpoch = null;
          for (const resolve of entry.waiters) {
            try { resolve(); } catch (_) {}
          }
        }
      }
    } finally {
      activeWriteEpoch = null;
      activeDrainPromise = null;
      if (pendingWrites.length > 0) {
        startDrainLoop();
      }
    }
  })();
  return activeDrainPromise;
}

export function saveDraft(stateData, explicitUid = null, { forceDeviceLegacy = false } = {}) {
  if (!isStorageAvailable()) return Promise.resolve();
  const startEpoch = storageEpoch;
  const startDeviceId = getDeviceId();
  const resolvedUid = forceDeviceLegacy ? '' : resolveActiveUid(explicitUid);
  const capturedKeyMaterial = forceDeviceLegacy
    ? startDeviceId
    : (resolvedUid ? `${startDeviceId}_${resolvedUid}` : startDeviceId);
  const scopeKey = JSON.stringify([STORAGE_KEY, startDeviceId, resolvedUid, Boolean(forceDeviceLegacy)]);
  const savedAt = Number.isFinite(Number(stateData?.updatedAtClient)) && Number(stateData.updatedAtClient) > 0
    ? Number(stateData.updatedAtClient)
    : Date.now();
  const version = Number.isFinite(Number(stateData?.draftVersion)) && Number(stateData.draftVersion) > 0
    ? Number(stateData.draftVersion)
    : 0;
  const dataToPersist = forceDeviceLegacy
    ? (() => {
        const { userId: _omitUid, ...withoutUserId } = stateData || {};
        return { ...withoutUserId, updatedAtClient: savedAt, draftVersion: version };
      })()
    : { ...stateData, updatedAtClient: savedAt, draftVersion: version };
  const payload = JSON.stringify({
    timestamp: Date.now(),
    draftVersion: version,
    data: dataToPersist
  });

  return new Promise((resolve) => {
    // Rule 1 & Point 3: Merge/coalesce pending writes ONLY for the exact same
    // user + storage key + epoch, and place the merged entry at the TAIL so the
    // latest saveDraft call is always written LAST (e.g. A, B, A -> B, A).
    // Never let one user's write replace or cancel another's.
    const existingIdx = pendingWrites.findIndex((e) => e.scopeKey === scopeKey && e.startEpoch === startEpoch);
    if (existingIdx >= 0) {
      const [existing] = pendingWrites.splice(existingIdx, 1);
      existing.payload = payload;
      existing.capturedKeyMaterial = capturedKeyMaterial;
      existing.waiters.push(resolve);
      pendingWrites.push(existing);
    } else {
      pendingWrites.push({
        scopeKey,
        startEpoch,
        startDeviceId,
        capturedKeyMaterial,
        payload,
        waiters: [resolve]
      });
    }
    startDrainLoop();
  });
}

export function clearDraft() {
  invalidateDraftCacheAndPendingWrites();
  try {
    if (!isStorageAvailable()) return;
    localStorage.removeItem(STORAGE_KEY);
  } catch (e) { console.error('[SmartWill] Draft clear error', e); }
}

// Rule 5: Warn on tab close/reload ONLY while a local encrypted write is really pending.
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', (event) => {
    if (hasPendingLocalDraftWrite()) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
}

// Security Check (VULN-015): Expire stale drafts on visibility change
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      loadDraft().catch(() => {});
    }
  });
}


