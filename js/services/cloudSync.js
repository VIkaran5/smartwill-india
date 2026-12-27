/* Decoupled Cloud Draft Synchronization Service for SmartWill India */
import {
  getState,
  updateState,
  isStatePristineDefault,
  isLocalSessionDirty,
  getDraftMetadata,
  shouldPreferIncomingDraft
} from '../state/store.js';
import { serializeDraft, hashDraft, migrateDraft, getDeviceId } from './draftSerializer.js';
import { logger } from './logger.js';
import { showToast } from '../ui/toast.js';

let activeUser = null;
let firestoreDb = null;
let snapshotUnsubscribe = null;
let syncDebounceTimer = null;
let lastSyncedHash = '';
let isApplyingRemoteUpdate = false;
let syncStatus = 'local'; // 'synced' | 'syncing' | 'offline' | 'failed' | 'local'
let cloudSyncListenersAttached = false;
let syncEpoch = 0;
let activeUploadPromise = null;
let activeOfflineFlushPromise = null;
let cloudSyncHoldDepth = 0;
let heldLatestSerialized = null;
let holdTimeoutTimer = null;
const DEFAULT_CLOUD_HOLD_TIMEOUT_MS = 15000;
const DEFAULT_CLOUD_FLUSH_TIMEOUT_MS = 15000;

const QUEUE_KEY = 'smartwill_sync_queue';
const SUPPORTED_LANGS = new Set(['en', 'te', 'hi']);

function isPlainRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Maps a migrated remote draft into the exact editable store patch, omitting
 * server-authoritative evaluation metadata and preserving all WP2-approved fields.
 */
function buildRemoteStatePatch(migratedRemote, { userId, targetStep, updatedAtClient, draftVersion, includeEmptyFamilyDefaults = false }) {
  return {
    ...(userId ? { userId } : {}),
    currentStep: targetStep,
    ...(updatedAtClient > 0 ? { updatedAtClient } : {}),
    ...(draftVersion > 0 ? { draftVersion } : {}),
    personal: (() => {
      const remotePersonal = migratedRemote.personal || {};
      const localHasRoiDecl = isPlainRecord(getState()?.personal?.roiSelfDeclaration);
      if (isPlainRecord(remotePersonal.roiSelfDeclaration)) {
        return remotePersonal;
      }
      if (remotePersonal.roiSelfDeclaration === null || localHasRoiDecl) {
        return { ...remotePersonal, roiSelfDeclaration: null };
      }
      return remotePersonal;
    })(),
    assets: migratedRemote.assets || [],
    beneficiaries: migratedRemote.beneficiaries || [],
    executor: migratedRemote.executor || {},
    // Required Change B: always emit explicit trustee fields so remote clears
    // overwrite previously populated local names on realtime sync.
    trustees: {
      primaryName: (isPlainRecord(migratedRemote.trustees) && typeof migratedRemote.trustees.primaryName === 'string')
        ? migratedRemote.trustees.primaryName
        : '',
      alternateName: (isPlainRecord(migratedRemote.trustees) && typeof migratedRemote.trustees.alternateName === 'string')
        ? migratedRemote.trustees.alternateName
        : ''
    },
    ...(includeEmptyFamilyDefaults
      ? { familyStructure: migratedRemote.familyStructure || { children: [] } }
      : (migratedRemote.familyStructure ? { familyStructure: migratedRemote.familyStructure } : {})),
    ...(isPlainRecord(migratedRemote.matrimonial) ? { matrimonial: migratedRemote.matrimonial } : {}),
    ...(isPlainRecord(migratedRemote.assetInventoryDeclaration) ? { assetInventoryDeclaration: migratedRemote.assetInventoryDeclaration } : {}),
    ...(includeEmptyFamilyDefaults
      ? { collations: Array.isArray(migratedRemote.collations) ? migratedRemote.collations : [] }
      : (Array.isArray(migratedRemote.collations) ? { collations: migratedRemote.collations } : {})),
    ...(includeEmptyFamilyDefaults
      ? { hasNoCollationsDeclared: migratedRemote.hasNoCollationsDeclared ?? null }
      : (migratedRemote.hasNoCollationsDeclared !== undefined ? { hasNoCollationsDeclared: migratedRemote.hasNoCollationsDeclared } : {})),
    ...(includeEmptyFamilyDefaults
      ? { debts: Array.isArray(migratedRemote.debts) ? migratedRemote.debts : [] }
      : (Array.isArray(migratedRemote.debts) ? { debts: migratedRemote.debts } : {})),
    ...(includeEmptyFamilyDefaults
      ? { hasNoEnforceableDebtsDeclared: migratedRemote.hasNoEnforceableDebtsDeclared ?? null }
      : (migratedRemote.hasNoEnforceableDebtsDeclared !== undefined ? { hasNoEnforceableDebtsDeclared: migratedRemote.hasNoEnforceableDebtsDeclared } : {})),
    ...(includeEmptyFamilyDefaults
      ? { lifetimeGifts: Array.isArray(migratedRemote.lifetimeGifts) ? migratedRemote.lifetimeGifts : [] }
      : (Array.isArray(migratedRemote.lifetimeGifts) ? { lifetimeGifts: migratedRemote.lifetimeGifts } : {})),
    ...(includeEmptyFamilyDefaults
      ? { hasNoLifetimeGiftsDeclared: migratedRemote.hasNoLifetimeGiftsDeclared ?? null }
      : (migratedRemote.hasNoLifetimeGiftsDeclared !== undefined ? { hasNoLifetimeGiftsDeclared: migratedRemote.hasNoLifetimeGiftsDeclared } : {})),
    residuary: {
      allocations: (isPlainRecord(migratedRemote.residuary) && Array.isArray(migratedRemote.residuary.allocations))
        ? migratedRemote.residuary.allocations
        : []
    },
    ...(Array.isArray(migratedRemote.witnesses) ? { witnesses: migratedRemote.witnesses } : {}),
    ...(typeof migratedRemote.notes === 'string' ? { notes: migratedRemote.notes } : {}),
    ...(typeof migratedRemote.declarationAccepted === 'boolean' ? { declarationAccepted: migratedRemote.declarationAccepted } : {}),
    ...(typeof migratedRemote.lang === 'string' && SUPPORTED_LANGS.has(migratedRemote.lang) ? { lang: migratedRemote.lang } : {})
  };
}

export function cancelPendingAndHeldCloudWrites() {
  syncEpoch += 1;
  if (syncDebounceTimer) {
    clearTimeout(syncDebounceTimer);
    syncDebounceTimer = null;
  }
  if (holdTimeoutTimer) {
    clearTimeout(holdTimeoutTimer);
    holdTimeoutTimer = null;
  }
  cloudSyncHoldDepth = 0;
  heldLatestSerialized = null;
  activeUploadPromise = null;
  activeOfflineFlushPromise = null;
  lastSyncedHash = '';
}

function flushHeldDraftIfReady(expectedEpoch = syncEpoch) {
  if (expectedEpoch !== syncEpoch) return;
  if (cloudSyncHoldDepth > 0) return;
  const toSend = heldLatestSerialized;
  heldLatestSerialized = null;
  if (!toSend || !activeUser || !firestoreDb) return;
  if (getDraftMetadata()?.ownershipProof === 'untrusted_legacy') return;
  if (toSend.contentHash === lastSyncedHash) return;
  uploadDraftToCloud(toSend);
}

export function acquireCloudSyncHold({ timeoutMs = DEFAULT_CLOUD_HOLD_TIMEOUT_MS } = {}) {
  const boundEpoch = syncEpoch;
  cloudSyncHoldDepth += 1;
  if (syncDebounceTimer) {
    clearTimeout(syncDebounceTimer);
    syncDebounceTimer = null;
    const latest = buildSerializedDraftPayload(getState());
    if (latest && latest.contentHash !== lastSyncedHash) {
      heldLatestSerialized = latest;
    }
  }
  const effectiveTimeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0
    ? timeoutMs
    : DEFAULT_CLOUD_HOLD_TIMEOUT_MS;
  if (holdTimeoutTimer) clearTimeout(holdTimeoutTimer);
  holdTimeoutTimer = setTimeout(() => {
    if (boundEpoch !== syncEpoch) return;
    holdTimeoutTimer = null;
    if (cloudSyncHoldDepth > 0) {
      logger.warn('[CloudSync] Hold timeout reached; releasing held cloud writes.');
      cloudSyncHoldDepth = 0;
      flushHeldDraftIfReady(boundEpoch);
    }
  }, effectiveTimeoutMs);
  if (typeof holdTimeoutTimer?.unref === 'function') holdTimeoutTimer.unref();

  let released = false;
  return function releaseCloudSyncHold() {
    if (released || boundEpoch !== syncEpoch) return;
    released = true;
    cloudSyncHoldDepth = Math.max(0, cloudSyncHoldDepth - 1);
    if (cloudSyncHoldDepth === 0) {
      if (holdTimeoutTimer) {
        clearTimeout(holdTimeoutTimer);
        holdTimeoutTimer = null;
      }
      flushHeldDraftIfReady(boundEpoch);
    }
  };
}

function withTimeout(promise, timeoutMs) {
  const ms = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_CLOUD_FLUSH_TIMEOUT_MS;
  let timer = null;
  const timeoutPromise = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ timedOut: true }), ms);
    if (typeof timer?.unref === 'function') timer.unref();
  });
  return Promise.race([
    Promise.resolve(promise).then(() => ({ timedOut: false })).catch(() => ({ timedOut: false })),
    timeoutPromise
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export async function awaitInFlightCloudWritesOnly({ timeoutMs = DEFAULT_CLOUD_FLUSH_TIMEOUT_MS } = {}) {
  const deadline = Date.now() + (Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_CLOUD_FLUSH_TIMEOUT_MS);
  const startEpoch = syncEpoch;
  while (startEpoch === syncEpoch && (activeOfflineFlushPromise || activeUploadPromise)) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const target = activeOfflineFlushPromise || activeUploadPromise;
    await withTimeout(target, remaining);
  }
}

export async function flushAndAwaitCloudSync({ timeoutMs = DEFAULT_CLOUD_FLUSH_TIMEOUT_MS } = {}) {
  if (!activeUser || !firestoreDb) return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;

  const startEpoch = syncEpoch;
  const deadline = Date.now() + (Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_CLOUD_FLUSH_TIMEOUT_MS);

  // Cancel debounce immediately and remember if a save was pending
  const hadPendingDebounce = Boolean(syncDebounceTimer);
  if (syncDebounceTimer) {
    clearTimeout(syncDebounceTimer);
    syncDebounceTimer = null;
  }

  // Wait for any offline queue flush or upload already running (including retries)
  if (activeOfflineFlushPromise || activeUploadPromise) {
    await awaitInFlightCloudWritesOnly({ timeoutMs: Math.max(1, deadline - Date.now()) });
  }
  if (startEpoch !== syncEpoch) return false;

  // Flush offline queue if items remain queued
  let hasQueued = false;
  try {
    const rawQ = localStorage.getItem(QUEUE_KEY);
    if (rawQ) {
      const parsed = JSON.parse(rawQ);
      hasQueued = Array.isArray(parsed) && parsed.length > 0;
    }
  } catch (_) {}
  if (hasQueued && Date.now() < deadline) {
    await withTimeout(flushOfflineQueue(), Math.max(1, deadline - Date.now()));
  }
  if (startEpoch !== syncEpoch) return false;

  // Flush pending debounce, held draft, or unsynced local draft
  const candidate = heldLatestSerialized || (hadPendingDebounce ? buildSerializedDraftPayload(getState()) : buildSerializedDraftPayload(getState()));
  if (candidate && candidate.contentHash !== lastSyncedHash && getDraftMetadata()?.ownershipProof !== 'untrusted_legacy') {
    heldLatestSerialized = null;
    if (Date.now() < deadline) {
      await withTimeout(uploadDraftToCloud(candidate), Math.max(1, deadline - Date.now()));
    }
  }
  return startEpoch === syncEpoch;
}

export function initCloudSync(db) {
  cancelPendingAndHeldCloudWrites();
  firestoreDb = db;
  lastSyncedHash = '';
  if (snapshotUnsubscribe) {
    snapshotUnsubscribe();
    snapshotUnsubscribe = null;
  }

  if (!cloudSyncListenersAttached) {
    cloudSyncListenersAttached = true;

    // Listen to state changes from state/store.js
    window.addEventListener('smartwill_state_change', (e) => {
      if (isApplyingRemoteUpdate || (e.detail && e.detail.isRemoteUpdate)) {
        return; // Snapshot Loop Guard
      }
      onLocalStateChanged();
    });

    // Flush triggers on visibility change & unload
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushPendingSync();
      }
    });

    window.addEventListener('beforeunload', () => {
      flushPendingSync();
    });

    // Offline / Online reconnect auto-flush
    window.addEventListener('online', () => {
      logger.info('Network connection restored. Flushing offline sync queue...');
      flushOfflineQueue();
    });

    window.addEventListener('offline', () => {
      setSyncStatus('offline');
    });
  }

  updateSyncBadge();
}

export function initUserSync(user) {
  const prevUid = (activeUser && typeof activeUser.uid === 'string') ? activeUser.uid : null;
  const nextUid = (user && typeof user.uid === 'string') ? user.uid : null;
  if (prevUid !== nextUid) {
    cancelPendingAndHeldCloudWrites();
  }
  activeUser = user;
  if (!user || !firestoreDb) {
    if (snapshotUnsubscribe) {
      snapshotUnsubscribe();
      snapshotUnsubscribe = null;
    }
    setSyncStatus('local');
    return;
  }

  // Attach realtime onSnapshot listener
  const docRef = firestoreDb.collection('users').doc(user.uid).collection('drafts').doc('latest');

  if (snapshotUnsubscribe) snapshotUnsubscribe();

  snapshotUnsubscribe = docRef.onSnapshot((doc) => {
    if (!doc.exists) return;
    const remoteData = doc.data() || {};
    if (remoteData.userId && remoteData.userId !== user.uid) {
      logger.warn('[CloudSync] Rejected remote draft with mismatched userId ownership');
      return;
    }
    const migratedRemote = migrateDraft(remoteData);

    const localState = getState();
    const meta = getDraftMetadata();

    const currentDeviceId = getDeviceId();
    const isSameDeviceEcho = Boolean(remoteData.deviceId && remoteData.deviceId === currentDeviceId);
    const remoteClientTime = Number(remoteData.updatedAtClient || migratedRemote?.updatedAtClient || 0);
    const remoteServerTime = (remoteData.updatedAtServer && remoteData.updatedAtServer.toMillis)
      ? remoteData.updatedAtServer.toMillis()
      : 0;
    const remoteTime = (isSameDeviceEcho && remoteClientTime > 0)
      ? remoteClientTime
      : (remoteServerTime || remoteClientTime);
    const remoteVersion = Number(remoteData.draftVersion || migratedRemote?.draftVersion || 0);

    const localTime = Math.max(Number(localState?.updatedAtClient || 0), Number(meta?.updatedAtClient || 0));
    const localVersion = Math.max(Number(localState?.draftVersion || 0), Number(meta?.draftVersion || 0));

    const hasLocalData = !isStatePristineDefault(localState);
    const hasRemoteData = Boolean(migratedRemote) && !isStatePristineDefault(migratedRemote);

    // Safeguard 1: If local draft has populated user data while cloud draft is empty/blank,
    // never wipe local data with an empty cloud document — upload local draft to cloud instead!
    // Never claim or upload an unbound legacy local draft from pre-auth device storage.
    if (hasLocalData && !hasRemoteData) {
      if (meta?.ownershipProof === 'untrusted_legacy') {
        logger.warn('[CloudSync] Skipped uploading unbound legacy local draft without verified user ownership');
        return;
      }
      logger.info('[CloudSync] Local draft has populated data but cloud draft is empty. Uploading local draft to cloud...');
      onLocalStateChanged();
      return;
    }

    // Conflict Resolution: Deterministic updatedAtClient + draftVersion precedence
    const remoteWins = shouldPreferIncomingDraft(
      { updatedAtClient: remoteTime, draftVersion: remoteVersion, hasPopulatedData: hasRemoteData },
      { updatedAtClient: localTime, draftVersion: localVersion, isPristine: !hasLocalData },
      { localEditsActive: isLocalSessionDirty(), incomingSource: 'remote' }
    );

    if (remoteWins && remoteData.contentHash !== lastSyncedHash) {
      const remoteContentHash = remoteData.contentHash || hashDraft(migratedRemote);
      const localContentHash = buildSerializedDraftPayload(localState)?.contentHash || '';
      if (remoteContentHash && localContentHash && remoteContentHash === localContentHash) {
        // Identical content echo from Firestore (e.g. own save reflected before lastSyncedHash updated).
        // Never rehydrate or mark the active legal evaluation stale for identical content.
        lastSyncedHash = remoteContentHash;
        setSyncStatus('synced');
        return;
      }
      logger.info('Applying newer remote draft from cloud...');
      isApplyingRemoteUpdate = true;
      try {
        // Safeguard 2: Never downgrade currentStep when local state already contains draft progress
        const targetStep = hasLocalData
          ? Math.max(Number(localState?.currentStep || 1), Number(migratedRemote.currentStep || 1))
          : Number(migratedRemote.currentStep || 1);
        const remotePatch = buildRemoteStatePatch(migratedRemote, {
          userId: user.uid,
          targetStep,
          updatedAtClient: remoteTime,
          draftVersion: remoteVersion,
          includeEmptyFamilyDefaults: false
        });
        // Real remote content edit (e.g. from another device) MUST mark any active evaluation stale.
        if (localState?.legalEvaluation && typeof localState.legalEvaluation === 'object') {
          remotePatch.legalEvaluation = {
            ...localState.legalEvaluation,
            isStale: true
          };
        }
        if (localState?.legalEvaluationLifecycle && typeof localState.legalEvaluationLifecycle === 'object') {
          remotePatch.legalEvaluationLifecycle = {
            ...localState.legalEvaluationLifecycle,
            status: 'stale'
          };
        }
        updateState(remotePatch, true);
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('smartwill_draft_rehydrated', {
            detail: { state: getState() }
          }));
        }
        lastSyncedHash = remoteContentHash;
        setSyncStatus('synced');
      } finally {
        isApplyingRemoteUpdate = false;
      }
    } else if (hasLocalData && (localTime > remoteTime || (localTime === remoteTime && localVersion > remoteVersion))) {
      onLocalStateChanged();
    }
  }, (err) => {
    logger.warn('Cloud Firestore sync listener note:', err.message || err);
    if (err && (err.code === 'permission-denied' || err.code === 'unimplemented')) {
      setSyncStatus('local');
    }
  });

  // Flush any pending offline queue for this user
  flushOfflineQueue();
}

function buildSerializedDraftPayload(state = getState()) {
  const meta = getDraftMetadata();
  if (meta?.ownershipProof === 'untrusted_legacy') {
    return null;
  }
  const serialized = serializeDraft(state);
  if (!serialized) return null;
  if (!serialized.userId && activeUser && typeof activeUser.uid === 'string' && activeUser.uid.trim()) {
    serialized.userId = activeUser.uid.trim();
  }
  if (Number(state.updatedAtClient || meta.updatedAtClient || 0) > 0) {
    serialized.updatedAtClient = Number(state.updatedAtClient || meta.updatedAtClient);
  }
  if (Number(state.draftVersion || meta.draftVersion || 0) > 0) {
    serialized.draftVersion = Number(state.draftVersion || meta.draftVersion);
  }
  return serialized;
}

function onLocalStateChanged() {
  if (!activeUser || !firestoreDb) {
    setSyncStatus('local');
    return;
  }
  if (getDraftMetadata()?.ownershipProof === 'untrusted_legacy') {
    return;
  }

  const serialized = buildSerializedDraftPayload(getState());
  if (!serialized) return;

  if (serialized.contentHash === lastSyncedHash) {
    return; // Skip redundant upload if content hasn't changed
  }

  setSyncStatus('syncing');

  if (cloudSyncHoldDepth > 0) {
    if (syncDebounceTimer) {
      clearTimeout(syncDebounceTimer);
      syncDebounceTimer = null;
    }
    heldLatestSerialized = serialized;
    return;
  }

  if (syncDebounceTimer) clearTimeout(syncDebounceTimer);
  syncDebounceTimer = setTimeout(() => {
    syncDebounceTimer = null;
    if (cloudSyncHoldDepth > 0) {
      heldLatestSerialized = serialized;
      return;
    }
    uploadDraftToCloud(serialized);
  }, 1000);
}

function flushPendingSync() {
  if (cloudSyncHoldDepth > 0) {
    if (syncDebounceTimer) {
      clearTimeout(syncDebounceTimer);
      syncDebounceTimer = null;
    }
    const serialized = buildSerializedDraftPayload(getState());
    if (serialized && serialized.contentHash !== lastSyncedHash) {
      heldLatestSerialized = serialized;
    }
    return;
  }
  if (syncDebounceTimer) {
    clearTimeout(syncDebounceTimer);
    syncDebounceTimer = null;
    const serialized = buildSerializedDraftPayload(getState());
    if (serialized && serialized.contentHash !== lastSyncedHash) {
      uploadDraftToCloud(serialized);
    }
  }
}

function uploadDraftToCloud(serialized) {
  if (!activeUser || !firestoreDb) return Promise.resolve(false);

  if (cloudSyncHoldDepth > 0) {
    heldLatestSerialized = serialized;
    return Promise.resolve(false);
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    queueOfflineSync(serialized);
    setSyncStatus('offline');
    return Promise.resolve(false);
  }

  const myEpoch = syncEpoch;
  const targetUid = activeUser.uid;
  const docRef = firestoreDb.collection('users').doc(targetUid).collection('drafts').doc('latest');

  const payload = {
    ...serialized,
    updatedAtServer: (typeof window !== 'undefined' && window.firebase?.firestore?.FieldValue?.serverTimestamp) ? window.firebase.firestore.FieldValue.serverTimestamp() : Date.now()
  };

  let runPromise;
  runPromise = (async () => {
    const delays = [0, 1000, 2000, 4000];
    let success = false;
    let deferredForHold = false;

    for (let attempt = 0; attempt < delays.length; attempt++) {
      if (delays[attempt] > 0) {
        await new Promise(r => setTimeout(r, delays[attempt]));
      }
      if (myEpoch !== syncEpoch) {
        return false;
      }
      if (attempt > 0 && cloudSyncHoldDepth > 0) {
        if (!heldLatestSerialized) {
          heldLatestSerialized = serialized;
        }
        deferredForHold = true;
        break;
      }

      try {
        await docRef.set(payload, { merge: true });
        if (myEpoch !== syncEpoch) {
          return false;
        }
        lastSyncedHash = serialized.contentHash;
        success = true;
        setSyncStatus('synced');
        break;
      } catch (err) {
        logger.warn(`Cloud draft upload attempt ${attempt + 1} failed`, err);
      }
    }

    if (myEpoch !== syncEpoch) {
      return false;
    }
    if (!success && !deferredForHold) {
      queueOfflineSync(serialized);
      setSyncStatus('failed');
    }
    return success;
  })().finally(() => {
    if (activeUploadPromise === runPromise) {
      activeUploadPromise = null;
    }
  });

  activeUploadPromise = runPromise;
  return runPromise;
}

function queueOfflineSync(serialized) {
  try {
    const queue = JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]');
    queue.push({
      uid: activeUser ? activeUser.uid : null,
      serialized: serialized,
      timestamp: Date.now()
    });
    localStorage.setItem(QUEUE_KEY, JSON.stringify(queue.slice(-5))); // Keep last 5 queued items
  } catch (e) {
    logger.warn('Failed to queue offline sync', e);
  }
}

function flushOfflineQueue() {
  if ((typeof navigator !== 'undefined' && navigator.onLine === false) || !activeUser || !firestoreDb) {
    return Promise.resolve();
  }
  if (activeOfflineFlushPromise) return activeOfflineFlushPromise;

  const myEpoch = syncEpoch;
  let flushPromise;
  flushPromise = (async () => {
    try {
      const rawQueue = localStorage.getItem(QUEUE_KEY);
      if (!rawQueue) return;

      const queue = JSON.parse(rawQueue);
      if (!Array.isArray(queue) || queue.length === 0) return;

      setSyncStatus('syncing');

      const lastItem = queue[queue.length - 1];
      if (lastItem && lastItem.serialized && myEpoch === syncEpoch) {
        await uploadDraftToCloud(lastItem.serialized);
      }

      if (myEpoch === syncEpoch) {
        localStorage.removeItem(QUEUE_KEY);
      }
    } catch (e) {
      logger.warn('Error flushing offline queue', e);
    }
  })().finally(() => {
    if (activeOfflineFlushPromise === flushPromise) {
      activeOfflineFlushPromise = null;
    }
  });

  activeOfflineFlushPromise = flushPromise;
  return flushPromise;
}

function setSyncStatus(status) {
  syncStatus = status;
  updateSyncBadge();
}

function updateSyncBadge() {
  const badges = document.querySelectorAll('.cloud-sync-badge');
  badges.forEach(badge => {
    switch (syncStatus) {
      case 'synced':
        badge.innerHTML = `<span style="color:#10b981; font-weight:600; font-size:0.75rem;">☁️ Cloud Synced</span>`;
        break;
      case 'syncing':
        badge.innerHTML = `<span style="color:#3b82f6; font-weight:600; font-size:0.75rem;">⏳ Syncing...</span>`;
        break;
      case 'offline':
        badge.innerHTML = `<span style="color:#f59e0b; font-weight:600; font-size:0.75rem;">⚠️ Offline (Queued)</span>`;
        break;
      case 'failed':
        badge.innerHTML = `<span style="color:#f43f5e; font-weight:600; font-size:0.75rem;">❌ Sync Failed</span>`;
        break;
      default:
        badge.innerHTML = `<span style="color:var(--text-muted, #64748b); font-weight:500; font-size:0.75rem;">💾 Saved on Device</span>`;
    }
  });
}


export function applyRemoteDraftUpdate(remoteData, localState = getState()) {
  if (!remoteData) return null;
  if (remoteData.userId && activeUser?.uid && remoteData.userId !== activeUser.uid) {
    return null;
  }
  const migratedRemote = migrateDraft(remoteData) || remoteData;
  const remoteTime = (remoteData.updatedAtServer && remoteData.updatedAtServer.toMillis)
    ? remoteData.updatedAtServer.toMillis()
    : Number(remoteData.updatedAtClient || migratedRemote?.updatedAtClient || 0);
  const remoteVersion = Number(remoteData.draftVersion || migratedRemote?.draftVersion || 0);
  const remoteUid = (typeof remoteData.userId === 'string' && remoteData.userId.trim())
    ? remoteData.userId.trim()
    : (activeUser && typeof activeUser.uid === 'string' && activeUser.uid.trim() ? activeUser.uid.trim() : '');
  isApplyingRemoteUpdate = true;
  try {
    const targetStep = Math.max(Number(localState?.currentStep || 1), Number(migratedRemote.currentStep || 1));
    updateState(buildRemoteStatePatch(migratedRemote, {
      userId: remoteUid,
      targetStep,
      updatedAtClient: remoteTime,
      draftVersion: remoteVersion,
      includeEmptyFamilyDefaults: true
    }), true);
    lastSyncedHash = migratedRemote.contentHash || hashDraft(migratedRemote);
    setSyncStatus('synced');
    return getState();
  } finally {
    isApplyingRemoteUpdate = false;
  }
}

export async function saveDraftToCloud(serialized = buildSerializedDraftPayload(getState())) {
  if (!serialized) return false;
  return await uploadDraftToCloud(serialized);
}
