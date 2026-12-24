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

    // A2 and A3 coalesce into one entry for user A, while B1 stays separate (never overwritten/dropped).
    expect(fakeCrypto.stats.deriveKey).toBe(2); // 1 for A, 1 for B
    expect(fakeCrypto.stats.encrypt).toBe(3); // A1 (in-flight), B1 (distinct scope), A3 (coalesced from A2)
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
