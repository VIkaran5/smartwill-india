import { describe, it, expect, beforeEach, vi } from 'vitest';

function createFakeSubtleCrypto() {
  const stats = { importKey: 0, deriveKey: 0, encrypt: 0, decrypt: 0, extractableArgs: [] };
  let failNextEncrypt = false;
  let encryptGate = null;

  const subtle = {
    async importKey(format, keyData, alg, extractable, usages) {
      stats.importKey++;
      stats.extractableArgs.push({ op: 'importKey', extractable });
      return { raw: new TextDecoder().decode(keyData), extractable };
    },
    async deriveKey(alg, baseKey, derivedAlg, extractable, usages) {
      stats.deriveKey++;
      stats.extractableArgs.push({ op: 'deriveKey', extractable });
      if (extractable !== false) {
        throw new Error('Derived CryptoKey MUST NOT be extractable');
      }
      return { derivedFrom: baseKey.raw, extractable: false };
    },
    async encrypt(alg, key, data) {
      stats.encrypt++;
      if (encryptGate) {
        const wait = encryptGate.promise;
        encryptGate = null;
        await wait;
      }
      if (failNextEncrypt) {
        failNextEncrypt = false;
        throw new Error('Simulated AES-GCM encryption failure');
      }
      const plaintext = new Uint8Array(data);
      const keyTag = new TextEncoder().encode(`|K:${key.derivedFrom}`);
      const out = new Uint8Array(plaintext.length + keyTag.length);
      out.set(plaintext, 0);
      out.set(keyTag, plaintext.length);
      return out.buffer;
    },
    async decrypt(alg, key, data) {
      stats.decrypt++;
      const bytes = new Uint8Array(data);
      const text = new TextDecoder().decode(bytes);
      const expectedSuffix = `|K:${key.derivedFrom}`;
      if (!text.endsWith(expectedSuffix)) {
        throw new Error('Decryption key mismatch');
      }
      return new TextEncoder().encode(text.slice(0, -expectedSuffix.length)).buffer;
    }
  };

  return {
    subtle,
    stats,
    failNextEncryptOnce() { failNextEncrypt = true; },
    holdNextEncrypt() {
      let release;
      const promise = new Promise((r) => { release = r; });
      encryptGate = { promise };
      return () => release();
    }
  };
}

describe('Encrypted draft save queue — key caching, coalescing & safety rules', () => {
  let fakeCrypto;
  let storageMod;

  beforeEach(async () => {
    vi.resetModules();
    localStorage.clear();
    localStorage.setItem('smartwill_device_id', 'dev-test-1');
    fakeCrypto = createFakeSubtleCrypto();
    Object.defineProperty(window, 'crypto', {
      configurable: true,
      value: {
        subtle: fakeCrypto.subtle,
        getRandomValues: (arr) => arr.fill(7),
        randomUUID: () => 'dev-test-1'
      }
    });
    window.currentUser = { uid: 'uid_user_A' };
    storageMod = await import('../../js/state/storage.js');
  });

  it('Rule 3 & performance: caches non-extractable PBKDF2 key in memory and coalesces 20 rapid writes for same user', async () => {
    const promises = [];
    for (let i = 1; i <= 20; i++) {
      promises.push(storageMod.saveDraft({ currentStep: 4, marker: i, residuary: { allocations: [{ beneficiaryId: 1, percentage: i }] } }, 'uid_user_A'));
    }
    expect(typeof storageMod.hasPendingLocalDraftWrite).toBe('function');
    expect(storageMod.hasPendingLocalDraftWrite()).toBe(true);

    await Promise.all(promises);

    expect(storageMod.hasPendingLocalDraftWrite()).toBe(false);
    expect(fakeCrypto.stats.deriveKey).toBe(1);
    expect(fakeCrypto.stats.encrypt).toBeLessThanOrEqual(2);
    expect(fakeCrypto.stats.extractableArgs.every((a) => a.extractable === false)).toBe(true);

    const loaded = await storageMod.loadDraft('uid_user_A');
    expect(loaded.marker).toBe(20);
    expect(loaded.residuary.allocations[0].percentage).toBe(20);
  });

  it('Rule 1: coalesces pending writes ONLY for the same user/scope; never replaces or cancels another user\'s write', async () => {
    const releaseFirst = fakeCrypto.holdNextEncrypt();
    const pA1 = storageMod.saveDraft({ userId: 'uid_user_A', marker: 'A1' }, 'uid_user_A');
    const pA2 = storageMod.saveDraft({ userId: 'uid_user_A', marker: 'A2' }, 'uid_user_A');
    const pB1 = storageMod.saveDraft({ userId: 'uid_user_B', marker: 'B1' }, 'uid_user_B');
    const pA3 = storageMod.saveDraft({ userId: 'uid_user_A', marker: 'A3' }, 'uid_user_A');

    releaseFirst();
    await Promise.all([pA1, pA2, pB1, pA3]);

    // A2 and A3 coalesce into one entry for user A placed at the TAIL so A3 is written LAST;
    // B1 stays separate (never overwritten/dropped) and finishes BEFORE A3.
    expect(fakeCrypto.stats.deriveKey).toBe(2); // 1 for A, 1 for B
    expect(fakeCrypto.stats.encrypt).toBe(3); // A1 (in-flight), B1 (distinct scope), A3 (coalesced at tail)
    const finalA = await storageMod.loadDraft('uid_user_A');
    expect(finalA.marker).toBe('A3');
  });

  it('Point 2: captures key identity when saveDraft is called; switching window.currentUser before write must NOT encrypt A under B\'s key', async () => {
    // Hold an initial unrelated write so the next saveDraft for A sits queued before encryption begins.
    const releaseHold = fakeCrypto.holdNextEncrypt();
    const pHold = storageMod.saveDraft({ userId: 'uid_holder', marker: 'hold' }, 'uid_holder');

    // Call saveDraft for A with explicitUid = null (relies on window.currentUser === uid_user_A).
    window.currentUser = { uid: 'uid_user_A' };
    const pA = storageMod.saveDraft({ userId: 'uid_user_A', marker: 'secret-for-A' });

    // Now switch window.currentUser to user B BEFORE pA begins encrypting!
    window.currentUser = { uid: 'uid_user_B' };
    releaseHold();
    await Promise.all([pHold, pA]);

    // Decrypting with user B must NOT recover user A's draft (it was encrypted with A's captured key, NOT B's!).
    const loadedAsB = await storageMod.loadDraft('uid_user_B');
    expect(loadedAsB).toBeNull();

    // Decrypting with user A DOES recover user A's draft with user-scoped provenance.
    const loadedAsA = await storageMod.loadDraft('uid_user_A');
    expect(loadedAsA).not.toBeNull();
    expect(loadedAsA.marker).toBe('secret-for-A');
    expect(storageMod.getDraftCryptoProvenance(loadedAsA)).toEqual({
      keyScope: 'user',
      authBoundUid: 'uid_user_A'
    });
  });

  it('Point 3: latest saveDraft call is written LAST for interleaved order A, B, A', async () => {
    const releaseHold = fakeCrypto.holdNextEncrypt();
    const pHold = storageMod.saveDraft({ userId: 'uid_hold', marker: 'hold' }, 'uid_hold');

    const pA1 = storageMod.saveDraft({ userId: 'uid_user_A', marker: 'A1' }, 'uid_user_A');
    const pB = storageMod.saveDraft({ userId: 'uid_user_B', marker: 'B1' }, 'uid_user_B');
    const pA2 = storageMod.saveDraft({ userId: 'uid_user_A', marker: 'A2-latest' }, 'uid_user_A');

    releaseHold();
    await Promise.all([pHold, pA1, pB, pA2]);

    // Because A2-latest was called AFTER B1, the final persisted ciphertext MUST be A2-latest (not B1).
    const loadedAsA = await storageMod.loadDraft('uid_user_A');
    expect(loadedAsA).not.toBeNull();
    expect(loadedAsA.marker).toBe('A2-latest');
  });

  it('Point 4: real auth.js onAuthStateChanged user-change and handleSignOut cancel pending writes and clear cached key', async () => {
    let authStateCallback = null;
    const fakeFirebaseAuth = {
      currentUser: { uid: 'uid_user_A', email: 'a@example.com', emailVerified: true },
      onAuthStateChanged(cb) { authStateCallback = cb; return () => {}; },
      async getRedirectResult() { return null; },
      async signOut() {}
    };
    const fakeDb = {};

    // Provide window.firebase compat SDK & window.SMARTWILL_FIREBASE_CONFIG so real auth.js initAuthService registers onAuthStateChanged.
    window.SMARTWILL_FIREBASE_CONFIG = {
      apiKey: 'mock',
      authDomain: 'smartwill-india-dev.firebaseapp.com',
      projectId: 'smartwill-india-dev',
      messagingSenderId: '123456789012',
      appId: '1:123456789012:web:mock'
    };
    window.firebase = {
      apps: [],
      initializeApp: () => ({ options: { projectId: 'smartwill-india-dev', authDomain: 'smartwill-india-dev.firebaseapp.com' } }),
      app: () => ({ options: { projectId: 'smartwill-india-dev', authDomain: 'smartwill-india-dev.firebaseapp.com' } }),
      auth: () => fakeFirebaseAuth,
      firestore: () => fakeDb
    };
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      if (String(url).includes('/api/public-firebase-config')) {
        return { ok: true, json: async () => window.SMARTWILL_FIREBASE_CONFIG };
      }
      return origFetch ? origFetch(url) : { ok: false, json: async () => ({}) };
    };

    const authMod = await import('../../js/services/auth.js');
    await authMod.initAuthService();
    expect(typeof authStateCallback).toBe('function');

    // Simulate user A signed in with an active cached key and a pending queued write
    authStateCallback({ uid: 'uid_user_A', email: 'a@example.com', emailVerified: true });
    const releaseHold = fakeCrypto.holdNextEncrypt();
    const pA = storageMod.saveDraft({ userId: 'uid_user_A', marker: 'A-before-switch' }, 'uid_user_A');
    const pA2 = storageMod.saveDraft({ userId: 'uid_user_A', marker: 'A-pending-switch' }, 'uid_user_A');

    // Real auth.js user change: A -> B MUST cancel pending writes & clear cached key
    authStateCallback({ uid: 'uid_user_B', email: 'b@example.com', emailVerified: true });
    expect(storageMod.hasPendingLocalDraftWrite()).toBe(false);
    releaseHold();
    await Promise.all([pA, pA2]);
    expect(localStorage.getItem('smartwill_draft')).toBeNull();

    // Real auth.js logout: handleSignOut MUST cancel pending writes, clear cached key & remove draft
    const derivesBeforeLogout = fakeCrypto.stats.deriveKey;
    const releaseHold2 = fakeCrypto.holdNextEncrypt();
    const pB = storageMod.saveDraft({ userId: 'uid_user_B', marker: 'B-before-logout' }, 'uid_user_B');
    await authMod.handleSignOut();
    expect(storageMod.hasPendingLocalDraftWrite()).toBe(false);
    releaseHold2();
    await pB;
    expect(localStorage.getItem('smartwill_draft')).toBeNull();

    // Subsequent save must re-derive the key (proving cache was cleared by logout)
    await storageMod.saveDraft({ userId: 'uid_user_B', marker: 'B-after-logout' }, 'uid_user_B');
    expect(fakeCrypto.stats.deriveKey).toBeGreaterThan(derivesBeforeLogout + 1);
    delete window.firebase;
    delete window.SMARTWILL_FIREBASE_CONFIG;
    globalThis.fetch = origFetch;
  });

  it('Rule 2: clearDraft cancels pending writes, clears cached key, and prevents in-flight write from recreating deleted draft', async () => {
    const releaseFirst = fakeCrypto.holdNextEncrypt();
    const p1 = storageMod.saveDraft({ userId: 'uid_user_A', marker: 'secret-1' }, 'uid_user_A');
    const p2 = storageMod.saveDraft({ userId: 'uid_user_A', marker: 'secret-2' }, 'uid_user_A');

    storageMod.clearDraft();
    expect(storageMod.hasPendingLocalDraftWrite()).toBe(false);
    expect(localStorage.getItem('smartwill_draft')).toBeNull();

    releaseFirst();
    await Promise.all([p1, p2]);

    // In-flight write finished after clearDraft() -> MUST NOT recreate smartwill_draft!
    expect(localStorage.getItem('smartwill_draft')).toBeNull();

    // Next save must re-derive the key because cache was cleared by clearDraft().
    const derivesBefore = fakeCrypto.stats.deriveKey;
    await storageMod.saveDraft({ userId: 'uid_user_A', marker: 'fresh' }, 'uid_user_A');
    expect(fakeCrypto.stats.deriveKey).toBe(derivesBefore + 1);
  });

  it('Rule 6: a failed write does not stop later queued writes from succeeding', async () => {
    const releaseFirst = fakeCrypto.holdNextEncrypt();
    fakeCrypto.failNextEncryptOnce();

    const p1 = storageMod.saveDraft({ userId: 'uid_user_A', marker: 'will-fail' }, 'uid_user_A');
    const p2 = storageMod.saveDraft({ userId: 'uid_user_A', marker: 'must-succeed' }, 'uid_user_A');

    releaseFirst();
    await Promise.all([p1, p2]);

    expect(storageMod.hasPendingLocalDraftWrite()).toBe(false);
    const loaded = await storageMod.loadDraft('uid_user_A');
    expect(loaded.marker).toBe('must-succeed');
  });

  it('Rule 5: beforeunload warns ONLY while a write is really pending', async () => {
    const releaseFirst = fakeCrypto.holdNextEncrypt();
    const p = storageMod.saveDraft({ userId: 'uid_user_A', marker: 'pending' }, 'uid_user_A');

    const evPending = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(evPending);
    expect(evPending.defaultPrevented).toBe(true);

    releaseFirst();
    await p;

    const evIdle = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(evIdle);
    expect(evIdle.defaultPrevented).toBe(false);
  });
});
