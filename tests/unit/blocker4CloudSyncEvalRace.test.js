import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { getState, updateState, resetState } from '../../js/state/store.js';
import * as cloudSync from '../../js/services/cloudSync.js';
import { evaluateWillLegalCompliance } from '../../js/services/legalCompliance.js';

function createMockFirestore() {
  const writes = [];
  let setImpl = async () => {};
  const docRef = {
    set: vi.fn(async (payload, opts) => {
      writes.push({ payload, opts, at: Date.now() });
      return setImpl(payload, opts);
    }),
    onSnapshot: vi.fn(() => () => {})
  };
  const db = {
    collection: vi.fn(() => ({
      doc: vi.fn(() => ({
        collection: vi.fn(() => ({
          doc: vi.fn(() => docRef)
        }))
      }))
    }))
  };
  return {
    db,
    docRef,
    writes,
    setImpl: (fn) => { setImpl = fn; }
  };
}

function makeSuccessEvalResponse(willId = 'will-b4') {
  return new Response(JSON.stringify({
    success: true,
    willId,
    evaluationId: 'eval-b4-ok',
    canGenerateWill: true,
    roiSelfDeclarationEnabled: true,
    snapshotHash: 'a'.repeat(64),
    legalEvaluationContext: {
      claims: {
        purpose: 'LEGAL_EVALUATION',
        userId: 'usr-b4',
        willId,
        jurisdictionStatus: 'GOA_NOT_APPLICABLE',
        snapshotHash: 'a'.repeat(64),
        expiresAt: Date.now() + 60000
      },
      signature: 'b'.repeat(64)
    }
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

function make409Response() {
  return new Response(JSON.stringify({
    success: false,
    error: 'ERR_CONCURRENT_WILL_MODIFICATION',
    blockerCode: 'ERR_CONCURRENT_WILL_MODIFICATION',
    message: 'Draft document changed or disappeared between Phase A and Phase B.'
  }), { status: 409, headers: { 'Content-Type': 'application/json' } });
}

describe('Blocker #4: Coordinate cloudSync and evaluate-legal', () => {
  let originalFetch;

  beforeEach(() => {
    originalFetch = global.fetch;
    localStorage.clear();
    document.body.innerHTML = '<div id="toastContainer"></div><div id="step3"><div id="stage4GoaInheritanceDeclarations"></div></div>';
    resetState(true);
    window.currentUser = {
      uid: 'usr-b4',
      email: 'b4@example.com',
      emailVerified: true,
      getIdToken: async () => 'token-b4'
    };
    updateState({
      willId: 'will-b4',
      userId: 'usr-b4',
      personal: {
        fullName: 'Blocker Four User',
        dob: '1985-01-01',
        pob: 'Hyderabad',
        motherName: 'Mother Name',
        occupation: 'Engineer',
        maritalStatus: 'SINGLE',
        religion: 'Hindu',
        gender: 'Male'
      }
    }, false);
  });

  afterEach(() => {
    global.fetch = originalFetch;
    if (typeof cloudSync.cancelPendingAndHeldCloudWrites === 'function') {
      cloudSync.cancelPendingAndHeldCloudWrites();
    }
    vi.useRealTimers();
  });

  it('exports flushAndAwaitCloudSync, acquireCloudSyncHold, and cancelPendingAndHeldCloudWrites', () => {
    expect(typeof cloudSync.flushAndAwaitCloudSync).toBe('function');
    expect(typeof cloudSync.acquireCloudSyncHold).toBe('function');
    expect(typeof cloudSync.cancelPendingAndHeldCloudWrites).toBe('function');
  });

  it('Rule 1 & 2: flushes pending save before evaluate-legal, holds edits during evaluation, then uploads latest edit', async () => {
    const fsMock = createMockFirestore();
    cloudSync.initCloudSync(fsMock.db);
    cloudSync.initUserSync({ uid: 'usr-b4' });

    const events = [];
    fsMock.setImpl(async (payload) => {
      events.push(`save:${payload.personal?.fullName}:${payload.assets?.length || 0}`);
    });

    // Trigger pending debounced save (Step 1 edit)
    const initialAssetCount = getState().assets?.length || 0;
    updateState({ personal: { fullName: 'Step 1 Saved Name' } }, false);

    let resolveEvalFetch;
    global.fetch = vi.fn(() => {
      events.push('eval:start');
      return new Promise((resolve) => {
        resolveEvalFetch = () => {
          events.push('eval:end');
          resolve(makeSuccessEvalResponse('will-b4'));
        };
      });
    });

    const evalPromise = evaluateWillLegalCompliance({ willData: getState(), force: true });

    // Wait until eval fetch actually starts
    await vi.waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(1));
    // Pending Step 1 save MUST have finished BEFORE eval:start
    expect(events[0]).toBe(`save:Step 1 Saved Name:${initialAssetCount}`);
    expect(events[1]).toBe('eval:start');

    const writesBeforeEdit = fsMock.docRef.set.mock.calls.length;

    // Make TWO edits while evaluation is in flight (edit 1 then edit 2)
    updateState({ assets: [{ id: 'a1', type: 'Bank Account / FD', desc: 'First' }] }, false);
    updateState({
      assets: [
        { id: 'a1', type: 'Bank Account / FD', desc: 'First' },
        { id: 'a2', type: 'Property / Land', desc: 'Latest' }
      ]
    }, false);

    // Give a tick — NO Firestore write may occur while evaluation is in flight
    await new Promise((r) => setTimeout(r, 50));
    expect(fsMock.docRef.set.mock.calls.length).toBe(writesBeforeEdit);

    // Finish evaluation -> held LATEST edit (2 assets) must be uploaded after eval completes
    resolveEvalFetch();
    await evalPromise;

    await vi.waitFor(() => expect(fsMock.docRef.set.mock.calls.length).toBeGreaterThan(writesBeforeEdit));
    const lastWritePayload = fsMock.docRef.set.mock.calls[fsMock.docRef.set.mock.calls.length - 1][0];
    expect(lastWritePayload.assets.length).toBe(2);
    expect(lastWritePayload.assets[1].desc).toBe('Latest');
  });

  it('Rule 1: awaits a save already in progress BEFORE evaluate-legal starts', async () => {
    const fsMock = createMockFirestore();
    cloudSync.initCloudSync(fsMock.db);
    cloudSync.initUserSync({ uid: 'usr-b4' });

    const events = [];
    let releaseInFlightSave;
    fsMock.setImpl(() => new Promise((resolve) => {
      events.push('save:started');
      releaseInFlightSave = () => {
        events.push('save:finished');
        resolve();
      };
    }));

    const savePromise = cloudSync.saveDraftToCloud();
    await vi.waitFor(() => expect(events).toContain('save:started'));

    global.fetch = vi.fn(async () => {
      events.push('eval:called');
      return makeSuccessEvalResponse('will-b4');
    });

    const evalPromise = evaluateWillLegalCompliance({ willData: getState(), force: true });
    await new Promise((r) => setTimeout(r, 40));
    // eval MUST NOT have started while save is still running
    expect(events).not.toContain('eval:called');

    releaseInFlightSave();
    await savePromise;
    await evalPromise;

    expect(events.indexOf('save:finished')).toBeLessThan(events.indexOf('eval:called'));
  });

  it('Rule 3: retries exactly once on 409 after re-syncing, and shows retry UI when 409 persists', async () => {
    const fsMock = createMockFirestore();
    cloudSync.initCloudSync(fsMock.db);
    cloudSync.initUserSync({ uid: 'usr-b4' });

    // Case A: first 409, second 200 -> succeeds with 2 total fetch calls
    global.fetch = vi.fn()
      .mockResolvedValueOnce(make409Response())
      .mockResolvedValueOnce(makeSuccessEvalResponse('will-b4'));

    const res = await evaluateWillLegalCompliance({ willData: getState(), force: true });
    expect(res.success).toBe(true);
    expect(global.fetch).toHaveBeenCalledTimes(2);

    // Case B: two consecutive 409s -> stops after 2 calls (NO loop) and shows retry button
    global.fetch = vi.fn()
      .mockResolvedValueOnce(make409Response())
      .mockResolvedValueOnce(make409Response());

    await expect(evaluateWillLegalCompliance({ willData: getState(), force: true })).rejects.toThrow(/ERR_CONCURRENT_WILL_MODIFICATION/);
    expect(global.fetch).toHaveBeenCalledTimes(2);
    const retryBtn = document.querySelector('#retryLegalEvalBtn, [data-action="retry-legal-eval"]');
    expect(retryBtn).not.toBeNull();
  });

  it('Rule 4: cancels held writes on logout/user change so user A edits are never written after switch to user B', async () => {
    const fsMock = createMockFirestore();
    cloudSync.initCloudSync(fsMock.db);
    cloudSync.initUserSync({ uid: 'usr-A' });

    const release = cloudSync.acquireCloudSyncHold({ timeoutMs: 5000 });
    updateState({ userId: 'usr-A', personal: { fullName: 'Secret User A' } }, false);
    const writesBefore = fsMock.docRef.set.mock.calls.length;

    // Logout / switch to user B while hold is active
    cloudSync.cancelPendingAndHeldCloudWrites();
    cloudSync.initUserSync({ uid: 'usr-B' });

    // Releasing the stale hold from user A MUST NOT upload user A's draft
    release();
    await new Promise((r) => setTimeout(r, 50));
    expect(fsMock.docRef.set.mock.calls.length).toBe(writesBefore);
  });

  it('Rule 1: flushes offline queue BEFORE evaluate-legal starts', async () => {
    const fsMock = createMockFirestore();
    cloudSync.initCloudSync(fsMock.db);
    cloudSync.initUserSync({ uid: 'usr-b4' });

    const events = [];
    fsMock.setImpl(async (payload) => {
      events.push(`save:${payload.personal?.fullName}`);
    });

    localStorage.setItem('smartwill_sync_queue', JSON.stringify([{
      uid: 'usr-b4',
      serialized: {
        userId: 'usr-b4',
        personal: { fullName: 'Offline Queued Name' },
        contentHash: 'offline-hash-1'
      },
      timestamp: Date.now()
    }]));

    global.fetch = vi.fn(async () => {
      events.push('eval:called');
      return makeSuccessEvalResponse('will-b4');
    });

    await evaluateWillLegalCompliance({ willData: getState(), force: true });
    expect(events[0]).toBe('save:Offline Queued Name');
    expect(events).toContain('eval:called');
    expect(localStorage.getItem('smartwill_sync_queue')).toBeNull();
  });

  it('Rule 2: hold timeout automatically releases and uploads held edit', async () => {
    const fsMock = createMockFirestore();
    cloudSync.initCloudSync(fsMock.db);
    cloudSync.initUserSync({ uid: 'usr-b4' });

    cloudSync.acquireCloudSyncHold({ timeoutMs: 60 });
    updateState({ personal: { fullName: 'Held Until Timeout' } }, false);
    expect(fsMock.docRef.set.mock.calls.length).toBe(0);

    await vi.waitFor(() => {
      expect(fsMock.docRef.set.mock.calls.length).toBeGreaterThan(0);
    }, { timeout: 1000 });
    const uploaded = fsMock.docRef.set.mock.calls[fsMock.docRef.set.mock.calls.length - 1][0];
    expect(uploaded.personal.fullName).toBe('Held Until Timeout');
  });
});
