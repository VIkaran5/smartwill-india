import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import http from 'node:http';
import { Readable } from 'node:stream';

const require = createRequire(import.meta.url);

function makeInMemoryFirestore(seed = {}) {
  const store = new Map();
  const clone = (v) => (v === undefined ? undefined : structuredClone(v));
  for (const [colPath, docs] of Object.entries(seed)) {
    for (const [id, data] of Object.entries(docs)) {
      store.set(`${colPath}/${id}`, clone(data));
    }
  }

  const matchesFilters = (docData, filters) =>
    filters.every(([field, op, val]) => {
      const cur = docData ? docData[field] : undefined;
      if (op === '==') return cur === val;
      if (op === '<=') return cur !== undefined && cur !== null && cur <= val;
      if (op === '<') return cur !== undefined && cur !== null && cur < val;
      return false;
    });

  const makeDocRef = (pathStr) => ({
    path: pathStr,
    id: pathStr.split('/').pop(),
    async get() {
      const val = store.get(pathStr);
      return {
        id: pathStr.split('/').pop(),
        ref: makeDocRef(pathStr),
        exists: val !== undefined,
        data: () => clone(val)
      };
    },
    async set(data, opts) {
      const cur = store.get(pathStr);
      if (opts && opts.merge && cur && typeof cur === 'object') {
        store.set(pathStr, { ...clone(cur), ...clone(data) });
      } else {
        store.set(pathStr, clone(data));
      }
    },
    async update(patch) {
      const cur = store.get(pathStr);
      if (cur === undefined) throw new Error(`NOT_FOUND: ${pathStr}`);
      store.set(pathStr, { ...clone(cur), ...clone(patch) });
    },
    async create(data) {
      if (store.has(pathStr)) throw new Error(`ALREADY_EXISTS: ${pathStr}`);
      store.set(pathStr, clone(data));
    },
    collection(sub) {
      return makeColRef(`${pathStr}/${sub}`);
    }
  });

  const makeQuery = (basePath, { isGroup = false, filters = [], orderByField = null, orderDir = 'asc', max = null } = {}) => ({
    where(f, op, v) {
      return makeQuery(basePath, { isGroup, filters: [...filters, [f, op, v]], orderByField, orderDir, max });
    },
    orderBy(f, d = 'asc') {
      return makeQuery(basePath, { isGroup, filters, orderByField: f, orderDir: d, max });
    },
    limit(n) {
      return makeQuery(basePath, { isGroup, filters, orderByField, orderDir, max: n });
    },
    async get() {
      let docs = [];
      for (const [k, v] of store.entries()) {
        const parts = k.split('/');
        if (isGroup) {
          if (parts.length >= 2 && parts[parts.length - 2] === basePath) {
            if (matchesFilters(v, filters)) {
              docs.push({ id: parts[parts.length - 1], ref: makeDocRef(k), exists: true, data: () => clone(v) });
            }
          }
        } else {
          const prefix = `${basePath}/`;
          if (k.startsWith(prefix) && !k.slice(prefix.length).includes('/')) {
            if (matchesFilters(v, filters)) {
              docs.push({ id: k.slice(prefix.length), ref: makeDocRef(k), exists: true, data: () => clone(v) });
            }
          }
        }
      }
      if (orderByField) {
        docs.sort((a, b) => {
          const av = String(a.data()?.[orderByField] ?? '');
          const bv = String(b.data()?.[orderByField] ?? '');
          return orderDir === 'desc' ? bv.localeCompare(av) : av.localeCompare(bv);
        });
      }
      if (max !== null) docs = docs.slice(0, max);
      return { empty: docs.length === 0, size: docs.length, docs };
    }
  });

  const makeColRef = (colPath) => ({
    ...makeQuery(colPath),
    doc: (id) => makeDocRef(`${colPath}/${id}`)
  });

  return {
    _store: store,
    collection: (name) => makeColRef(name),
    collectionGroup: (name) => makeQuery(name, { isGroup: true }),
    async runTransaction(fn) {
      const staged = [];
      const tx = {
        get: (ref) => ref.get(),
        create: (ref, data) => { staged.push(['create', ref, data]); },
        set: (ref, data, opts) => { staged.push(['set', ref, data, opts]); },
        update: (ref, patch) => { staged.push(['update', ref, patch]); }
      };
      const result = await fn(tx);
      for (const [op, ref, data, opts] of staged) {
        if (op === 'create') await ref.create(data);
        else if (op === 'set') await ref.set(data, opts);
        else if (op === 'update') await ref.update(data);
      }
      return result;
    }
  };
}

describe('Scanner security hardening (scanUploadedEvidence + track1Persistence)', () => {
  let scannerMod;
  let persistence;
  let fnIdx;

  beforeAll(() => {
    scannerMod = require('../../functions/scanUploadedEvidence.js');
    persistence = require('../../functions/track1Persistence.internal.cjs');
    fnIdx = require('../../functions/index.js');
  }, 30000);

  const savedEnv = {};
  const envKeys = [
    'SMARTWILL_TRUSTED_SCANNER_UID',
    'SMARTWILL_SCANNER_SERVICE_ACCOUNT',
    'CLAMAV_HOST',
    'CLAMAV_PORT',
    'CLAMAV_TLS',
    'CLAMAV_CA_CERT',
    'CLAMAV_CLIENT_CERT',
    'CLAMAV_CLIENT_KEY',
    'CLAMAV_SERVERNAME',
    'SMARTWILL_AV_WEBHOOK_URL',
    'SMARTWILL_AV_WEBHOOK_SECRET',
    'SMARTWILL_AV_BEARER_TOKEN',
    'SMARTWILL_AV_TIMEOUT_MS',
    'FIREBASE_STORAGE_BUCKET',
    'GCLOUD_PROJECT',
    'GOOGLE_CLOUD_PROJECT',
    'VERCEL_ENV'
  ];

  beforeEach(() => {
    for (const k of envKeys) savedEnv[k] = process.env[k];
    delete process.env.CLAMAV_HOST;
    delete process.env.CLAMAV_PORT;
    delete process.env.CLAMAV_TLS;
    delete process.env.CLAMAV_CA_CERT;
    delete process.env.CLAMAV_CLIENT_CERT;
    delete process.env.CLAMAV_CLIENT_KEY;
    delete process.env.CLAMAV_SERVERNAME;
    delete process.env.SMARTWILL_AV_WEBHOOK_URL;
    delete process.env.SMARTWILL_AV_WEBHOOK_SECRET;
    delete process.env.SMARTWILL_AV_BEARER_TOKEN;
    delete process.env.SMARTWILL_AV_TIMEOUT_MS;
    delete process.env.VERCEL_ENV;
    process.env.NODE_ENV = 'test';
  });

  afterEach(() => {
    for (const k of envKeys) {
      if (savedEnv[k] !== undefined) process.env[k] = savedEnv[k];
      else delete process.env[k];
    }
  });

  it('1. Unauthorized caller is rejected BEFORE any GCS download or AV call (zero side effects)', async () => {
    const scannerMod = require('../../functions/scanUploadedEvidence.js');
    const ownerUid = 'usr-regular-1';
    const willId = 'will-auth-1';
    const sp = `users/${ownerUid}/wills/${willId}/evidence/deed.pdf`;
    const evId = crypto.createHash('sha256').update(sp).digest('hex');

    let gcsCalls = 0;
    let avCalls = 0;
    const db = makeInMemoryFirestore({
      trustedScanners: { 'svc-real-scanner': { status: 'ACTIVE' } },
      [`wills/${willId}/evidence`]: {
        [evId]: {
          evidenceId: evId, userId: ownerUid, willId,
          storageBucket: 'smartwill-india-dev.appspot.com', storagePath: sp,
          storageGeneration: '10', serverComputedHash: 'a'.repeat(64),
          malwareScanStatus: 'PENDING_SCAN', scanRecord: null
        }
      }
    });
    const mockBucket = {
      name: 'smartwill-india-dev.appspot.com',
      file: () => {
        gcsCalls++;
        return {
          getMetadata: async () => { gcsCalls++; return [{ size: 100, generation: '10', contentType: 'application/pdf' }]; },
          download: async () => { gcsCalls++; return [Buffer.from('%PDF-1.4\n%%EOF')]; },
          createReadStream: () => { gcsCalls++; return Readable.from([Buffer.from('%PDF-1.4\n%%EOF')]); }
        };
      }
    };

    await expect(
      scannerMod.processUploadedEvidenceObject(
        { name: sp, bucket: 'smartwill-india-dev.appspot.com', generation: '10' },
        {
          auth: { uid: ownerUid, token: { email: 'regular@example.com' } },
          db,
          bucket: mockBucket,
          avScanner: async () => { avCalls++; return { scanResult: 'CLEAN' }; }
        }
      )
    ).rejects.toThrow(/ERR_SCANNER_NOT_AUTHORIZED/);

    expect(gcsCalls).toBe(0);
    expect(avCalls).toBe(0);
  });

  it('2. scanRegisteredEvidenceWorker ignores client storageBucket/evidenceId/contentType and returns generic errors', async () => {
    const scannerMod = require('../../functions/scanUploadedEvidence.js');
    expect(typeof scannerMod.scanRegisteredEvidenceWorker.run).toBe('function');

    // Unauthenticated -> generic message, no internal details
    await expect(
      scannerMod.scanRegisteredEvidenceWorker.run(
        { storagePath: 'users/u1/wills/w1/evidence/a.pdf', storageBucket: 'evil-bucket' },
        {}
      )
    ).rejects.toMatchObject({
      code: 'unauthenticated',
      message: expect.not.stringMatching(/SMARTWILL_TRUSTED|evil-bucket|users\/u1/)
    });

    // Invalid path traversal -> generic invalid-argument
    await expect(
      scannerMod.scanRegisteredEvidenceWorker.run(
        { storagePath: 'users/u1/wills/w1/evidence/../../secret.pdf', storageBucket: 'evil-bucket' },
        { auth: { uid: 'some-uid' } }
      )
    ).rejects.toMatchObject({
      code: 'invalid-argument',
      message: expect.not.stringMatching(/secret\.pdf|evil-bucket|\.\./)
    });
  });

  it('3. Oversized file (>10 MB) checked via metadata BEFORE download -> records SCAN_FAILED (never INFECTED), non-retryable', async () => {
    const scannerMod = require('../../functions/scanUploadedEvidence.js');
    const ownerUid = 'usr-big-1';
    const willId = 'will-big-1';
    const sp = `users/${ownerUid}/wills/${willId}/evidence/huge.pdf`;
    const evId = crypto.createHash('sha256').update(sp).digest('hex');
    const bucketName = 'smartwill-india-dev.appspot.com';
    const expectedHash = 'b'.repeat(64);

    let downloadCalls = 0;
    let streamCalls = 0;
    let avCalls = 0;
    const db = makeInMemoryFirestore({
      trustedScanners: { 'svc-big': { status: 'ACTIVE' } },
      [`wills/${willId}/evidence`]: {
        [evId]: {
          evidenceId: evId, userId: ownerUid, willId,
          storageBucket: bucketName, storagePath: sp,
          storageGeneration: '20', serverComputedHash: expectedHash,
          malwareScanStatus: 'PENDING_SCAN', scanRecord: null,
          scanAttempts: 0, scanRetryable: true, nextScanRetryAt: '2026-01-01T00:00:00.000Z'
        }
      }
    });
    const mockBucket = {
      name: bucketName,
      file: () => ({
        getMetadata: async () => [{ size: String(10 * 1024 * 1024 + 1), generation: '20', contentType: 'application/pdf' }],
        download: async () => { downloadCalls++; return [Buffer.alloc(100)]; },
        createReadStream: () => { streamCalls++; return Readable.from([Buffer.alloc(100)]); }
      })
    };

    process.env.SMARTWILL_TRUSTED_SCANNER_UID = 'svc-big';
    const res = await scannerMod.processUploadedEvidenceObject(
      { name: sp, bucket: bucketName, generation: '20' },
      { db, bucket: mockBucket, avScanner: async () => { avCalls++; return { scanResult: 'CLEAN' }; } }
    );
    expect(downloadCalls).toBe(0);
    expect(streamCalls).toBe(0);
    expect(avCalls).toBe(0);
    expect(res.status).toBe('SCAN_FAILED');
    const saved = (await db.collection('wills').doc(willId).collection('evidence').doc(evId).get()).data();
    expect(saved.malwareScanStatus).toBe('SCAN_FAILED');
    expect(saved.scanRetryable).toBe(false);
    expect(saved.nextScanRetryAt).toBeNull();
    expect(saved.scanRecord.reason).toBe('OVERSIZED_PAYLOAD');
  });

  it('4. Lying metadata (size=100) with >10 MB stream aborts stream mid-flight and records non-retryable SCAN_FAILED', async () => {
    const scannerMod = require('../../functions/scanUploadedEvidence.js');
    const ownerUid = 'usr-lie-1';
    const willId = 'will-lie-1';
    const sp = `users/${ownerUid}/wills/${willId}/evidence/lying.pdf`;
    const evId = crypto.createHash('sha256').update(sp).digest('hex');
    const bucketName = 'smartwill-india-dev.appspot.com';
    const expectedHash = 'c'.repeat(64);

    let chunksEmitted = 0;
    const db = makeInMemoryFirestore({
      trustedScanners: { 'svc-lie': { status: 'ACTIVE' } },
      [`wills/${willId}/evidence`]: {
        [evId]: {
          evidenceId: evId, userId: ownerUid, willId,
          storageBucket: bucketName, storagePath: sp,
          storageGeneration: '21', serverComputedHash: expectedHash,
          malwareScanStatus: 'PENDING_SCAN', scanRecord: null,
          scanAttempts: 0, scanRetryable: true, nextScanRetryAt: '2026-01-01T00:00:00.000Z'
        }
      }
    });
    const mockBucket = {
      name: bucketName,
      file: () => ({
        getMetadata: async () => [{ size: '100', generation: '21', contentType: 'application/pdf' }],
        createReadStream: () => new Readable({
          read() {
            chunksEmitted++;
            if (chunksEmitted > 20) { this.push(null); return; }
            this.push(Buffer.alloc(2 * 1024 * 1024, 0x41));
          }
        })
      })
    };

    process.env.SMARTWILL_TRUSTED_SCANNER_UID = 'svc-lie';
    const res = await scannerMod.processUploadedEvidenceObject(
      { name: sp, bucket: bucketName, generation: '21' },
      { db, bucket: mockBucket, avScanner: async () => ({ scanResult: 'CLEAN' }) }
    );
    expect(res.status).toBe('SCAN_FAILED');
    expect(chunksEmitted).toBeLessThan(15); // Aborted before draining full 40 MB stream
    const saved = (await db.collection('wills').doc(willId).collection('evidence').doc(evId).get()).data();
    expect(saved.malwareScanStatus).toBe('SCAN_FAILED');
    expect(saved.scanRetryable).toBe(false);
    expect(saved.scanRecord.reason).toBe('OVERSIZED_PAYLOAD');
  });

  it('5. ClamAV rejects plaintext off-loopback host (even RFC1918 VPC IP with CLAMAV_TLS=false)', async () => {
    const scannerMod = require('../../functions/scanUploadedEvidence.js');
    process.env.CLAMAV_TLS = 'false';
    await expect(
      scannerMod.scanWithClamAvInstream(Buffer.from('%PDF-1.4\n%%EOF'), {
        host: '10.0.0.5',
        port: 3310,
        timeoutMs: 1000
      })
    ).rejects.toThrow(/ERR_AV_ENGINE_UNAVAILABLE/);
    await expect(
      scannerMod.scanWithClamAvInstream(Buffer.from('%PDF-1.4\n%%EOF'), {
        host: 'clamav.internal',
        port: 3310,
        timeoutMs: 1000
      })
    ).rejects.toThrow(/ERR_AV_ENGINE_UNAVAILABLE/);
    delete process.env.CLAMAV_TLS;
    await expect(
      scannerMod.scanWithClamAvInstream(Buffer.from('%PDF-1.4\n%%EOF'), {
        host: '192.168.1.10',
        port: 3310,
        tls: false,
        timeoutMs: 500
      })
    ).rejects.toThrow(/ERR_AV_ENGINE_UNAVAILABLE/);
  });

  it('6. Authoritative bucket mismatch in onFinalize fails closed BEFORE download', async () => {
    const scannerMod = require('../../functions/scanUploadedEvidence.js');
    const ownerUid = 'usr-bk-mm';
    const willId = 'will-bk-mm';
    const sp = `users/${ownerUid}/wills/${willId}/evidence/deed.pdf`;
    const evId = crypto.createHash('sha256').update(sp).digest('hex');

    let gcsCalls = 0;
    const db = makeInMemoryFirestore({
      trustedScanners: { 'svc-bk': { status: 'ACTIVE' } },
      [`wills/${willId}/evidence`]: {
        [evId]: {
          evidenceId: evId, userId: ownerUid, willId,
          storageBucket: 'smartwill-india-dev.appspot.com', storagePath: sp,
          storageGeneration: '30', serverComputedHash: 'd'.repeat(64),
          malwareScanStatus: 'PENDING_SCAN', scanRecord: null
        }
      }
    });
    const mockBucket = {
      name: 'smartwill-india-dev.appspot.com',
      file: () => { gcsCalls++; return {}; }
    };

    process.env.SMARTWILL_TRUSTED_SCANNER_UID = 'svc-bk';
    await expect(
      scannerMod.processUploadedEvidenceObject(
        { name: sp, bucket: 'attacker-bucket.appspot.com', generation: '30' },
        { db, bucket: mockBucket }
      )
    ).rejects.toThrow(/ERR_STORAGE_BUCKET_MISMATCH/);
    expect(gcsCalls).toBe(0);
  });

  it('7. Managed AV webhook rejects Bearer-only, unsigned, tampered sig, bad nonce/hash/path/gen, non-JSON, and >64KB responses', async () => {
    const scannerMod = require('../../functions/scanUploadedEvidence.js');
    const secret = 'webhook-secret-bidi-0123456789abcdef';
    const bytes = Buffer.from('%PDF-1.4\nWebhook Bidi Test\n%%EOF');
    const expectedHash = crypto.createHash('sha256').update(bytes).digest('hex');
    const storagePath = 'users/u1/wills/w1/evidence/w.pdf';
    const storageBucket = 'smartwill-india-dev.appspot.com';
    const storageGeneration = '40';

    let mode = 'valid';
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const payload = {
          verdict: 'CLEAN',
          engineVersion: 'MockAV-1',
          expectedHash: mode === 'bad_hash' ? '0'.repeat(64) : body.expectedHash,
          storagePath: mode === 'bad_path' ? 'users/other/file.pdf' : body.storagePath,
          storageGeneration: mode === 'bad_gen' ? '999' : body.storageGeneration,
          nonce: mode === 'bad_nonce' ? 'wrong-nonce' : body.nonce
        };
        if (mode === 'oversize_resp') {
          const big = JSON.stringify({ ...payload, pad: 'x'.repeat(70 * 1024) });
          const sig = crypto.createHmac('sha256', secret).update(big).digest('hex');
          res.writeHead(200, { 'Content-Type': 'application/json', 'X-SmartWill-AV-Response-Signature': sig });
          res.end(big);
          return;
        }
        if (mode === 'non_json') {
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          res.end('OK');
          return;
        }
        const raw = JSON.stringify(payload);
        const headers = { 'Content-Type': 'application/json' };
        if (mode === 'bad_sig') {
          headers['X-SmartWill-AV-Response-Signature'] = 'f'.repeat(64);
        } else if (mode !== 'unsigned') {
          headers['X-SmartWill-AV-Response-Signature'] = crypto.createHmac('sha256', secret).update(raw).digest('hex');
        }
        res.writeHead(200, headers);
        res.end(raw);
      });
    });

    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const webhookUrl = `http://127.0.0.1:${server.address().port}/scan`;
    const baseOpts = {
      webhookUrl,
      secret,
      storagePath,
      storageBucket,
      storageGeneration,
      expectedHash,
      timeoutMs: 3000,
      policy: { allowTestDouble: true }
    };

    try {
      // Bearer-only (no HMAC secret) -> rejected
      await expect(
        scannerMod.scanWithManagedAvWebhook(bytes, { ...baseOpts, secret: '', bearerToken: 'some-bearer-token' })
      ).rejects.toThrow(/ERR_AV_ENGINE_UNAVAILABLE/);

      for (const badMode of ['unsigned', 'bad_sig', 'bad_nonce', 'bad_hash', 'bad_path', 'bad_gen', 'non_json', 'oversize_resp']) {
        mode = badMode;
        await expect(
          scannerMod.scanWithManagedAvWebhook(bytes, baseOpts),
          `mode=${badMode} must fail closed`
        ).rejects.toThrow(/ERR_AV_ENGINE_UNAVAILABLE/);
      }

      mode = 'valid';
      const ok = await scannerMod.scanWithManagedAvWebhook(bytes, baseOpts);
      expect(ok.scanResult).toBe('CLEAN');
      expect(ok.scanEngine).toBe('MANAGED_AV_WEBHOOK');
    } finally {
      server.close();
    }
  });

  it('8. INFECTED verdict is immutable — cannot be overwritten by CLEAN or SCAN_FAILED', async () => {
    const persistence = require('../../functions/track1Persistence.internal.cjs');
    const ownerUid = 'usr-inf-1';
    const willId = 'will-inf-1';
    const sp = `users/${ownerUid}/wills/${willId}/evidence/virus.pdf`;
    const evId = crypto.createHash('sha256').update(sp).digest('hex');
    const hash = 'e'.repeat(64);
    const bucket = 'smartwill-india-dev.appspot.com';

    const db = makeInMemoryFirestore({
      trustedScanners: { 'svc-inf': { status: 'ACTIVE' } },
      [`wills/${willId}/evidence`]: {
        [evId]: {
          evidenceId: evId, userId: ownerUid, willId,
          storageBucket: bucket, storagePath: sp,
          storageGeneration: '50', serverComputedHash: hash,
          malwareScanStatus: 'INFECTED', scanRetryable: false,
          scanRecord: { scanResult: 'INFECTED' }
        }
      }
    });
    const env = persistence.registerIsolatedTestEnv({ db });
    const scannerAuth = { uid: 'svc-inf', email: null, authSource: 'CLOUD_STORAGE_TRIGGER_RUNTIME' };

    await expect(persistence.commitServerMalwareScanResult({
      scannerUid: 'svc-inf', scannerAuth, willId, evidenceId: evId,
      storageBucket: bucket, storagePath: sp, storageGeneration: '50',
      expectedHash: hash, scanResult: 'CLEAN', scanEngine: 'CLAMAV_INSTREAM', _isolatedEnv: env
    })).rejects.toThrow(/ERR_INFECTED_VERDICT_IMMUTABLE/);

    await expect(persistence.commitServerMalwareScanResult({
      scannerUid: 'svc-inf', scannerAuth, willId, evidenceId: evId,
      storageBucket: bucket, storagePath: sp, storageGeneration: '50',
      expectedHash: hash, scanResult: 'SCAN_FAILED', scanEngine: 'CLAMAV_INSTREAM', _isolatedEnv: env
    })).rejects.toThrow(/ERR_INFECTED_VERDICT_IMMUTABLE/);

    const after = (await db.collection('wills').doc(willId).collection('evidence').doc(evId).get()).data();
    expect(after.malwareScanStatus).toBe('INFECTED');
  });

  it('9. retryPendingEvidenceScans retries due PENDING_SCAN, skips CLEAN/INFECTED/oversized/backoff, and caps at 5 attempts', async () => {
    const fnIdx = require('../../functions/index.js');
    const scannerMod = require('../../functions/scanUploadedEvidence.js');
    expect(typeof fnIdx.retryPendingEvidenceScans).toBe('function');
    expect(typeof scannerMod.runRetryPendingEvidenceScans).toBe('function');

    const nowMs = Date.parse('2026-12-26T02:00:00.000Z');
    const pastIso = '2026-12-26T01:00:00.000Z';
    const futureIso = '2026-12-26T05:00:00.000Z';
    const bucketName = 'smartwill-india-dev.appspot.com';
    const pdfBytes = Buffer.from('%PDF-1.4\nRetry Safe\n%%EOF');
    const pdfHash = crypto.createHash('sha256').update(pdfBytes).digest('hex');

    const pathDue = 'users/u1/wills/w1/evidence/due.pdf';
    const pathClean = 'users/u1/wills/w1/evidence/clean.pdf';
    const pathInf = 'users/u1/wills/w1/evidence/inf.pdf';
    const pathOver = 'users/u1/wills/w1/evidence/over.pdf';
    const pathBackoff = 'users/u1/wills/w1/evidence/backoff.pdf';
    const pathMaxed = 'users/u1/wills/w1/evidence/maxed.pdf';

    const db = makeInMemoryFirestore({
      trustedScanners: { 'svc-retry': { status: 'ACTIVE' } },
      'wills/w1/evidence': {
        'ev-due': {
          evidenceId: 'ev-due', userId: 'u1', willId: 'w1',
          storageBucket: bucketName, storagePath: pathDue, storageGeneration: '1',
          serverComputedHash: pdfHash, malwareScanStatus: 'PENDING_SCAN',
          scanAttempts: 0, scanRetryable: true, nextScanRetryAt: pastIso, scanLeaseUntil: null
        },
        'ev-clean': {
          evidenceId: 'ev-clean', userId: 'u1', willId: 'w1',
          storageBucket: bucketName, storagePath: pathClean, storageGeneration: '2',
          serverComputedHash: pdfHash, malwareScanStatus: 'CLEAN',
          scanAttempts: 1, scanRetryable: false, nextScanRetryAt: pastIso
        },
        'ev-inf': {
          evidenceId: 'ev-inf', userId: 'u1', willId: 'w1',
          storageBucket: bucketName, storagePath: pathInf, storageGeneration: '3',
          serverComputedHash: pdfHash, malwareScanStatus: 'INFECTED',
          scanAttempts: 1, scanRetryable: false, nextScanRetryAt: pastIso
        },
        'ev-over': {
          evidenceId: 'ev-over', userId: 'u1', willId: 'w1',
          storageBucket: bucketName, storagePath: pathOver, storageGeneration: '4',
          serverComputedHash: pdfHash, malwareScanStatus: 'PENDING_SCAN',
          scanAttempts: 1, scanRetryable: false, scanReason: 'OVERSIZED_PAYLOAD', nextScanRetryAt: pastIso
        },
        'ev-backoff': {
          evidenceId: 'ev-backoff', userId: 'u1', willId: 'w1',
          storageBucket: bucketName, storagePath: pathBackoff, storageGeneration: '5',
          serverComputedHash: pdfHash, malwareScanStatus: 'PENDING_SCAN',
          scanAttempts: 2, scanRetryable: true, nextScanRetryAt: futureIso
        },
        'ev-maxed': {
          evidenceId: 'ev-maxed', userId: 'u1', willId: 'w1',
          storageBucket: bucketName, storagePath: pathMaxed, storageGeneration: '6',
          serverComputedHash: pdfHash, malwareScanStatus: 'PENDING_SCAN',
          scanAttempts: 5, scanRetryable: true, nextScanRetryAt: pastIso
        }
      }
    });

    const scannedPaths = [];
    const mockBucket = {
      name: bucketName,
      file: (p) => ({
        getMetadata: async () => [{ size: String(pdfBytes.length), generation: p.includes('due') ? '1' : '99', contentType: 'application/pdf' }],
        createReadStream: () => Readable.from([pdfBytes])
      })
    };

    process.env.SMARTWILL_TRUSTED_SCANNER_UID = 'svc-retry';
    await scannerMod.runRetryPendingEvidenceScans({
      db,
      bucket: mockBucket,
      nowMs,
      avScanner: async (_b, meta) => {
        scannedPaths.push(meta.storagePath);
        return { scanResult: 'CLEAN', scanEngine: 'CLAMAV_INSTREAM' };
      }
    });

    expect(scannedPaths).toEqual([pathDue]);
    expect((await db.collection('wills').doc('w1').collection('evidence').doc('ev-due').get()).data().malwareScanStatus).toBe('CLEAN');
    expect((await db.collection('wills').doc('w1').collection('evidence').doc('ev-clean').get()).data().malwareScanStatus).toBe('CLEAN');
    expect((await db.collection('wills').doc('w1').collection('evidence').doc('ev-inf').get()).data().malwareScanStatus).toBe('INFECTED');
    expect((await db.collection('wills').doc('w1').collection('evidence').doc('ev-over').get()).data().malwareScanStatus).toBe('PENDING_SCAN');
    expect((await db.collection('wills').doc('w1').collection('evidence').doc('ev-backoff').get()).data().malwareScanStatus).toBe('PENDING_SCAN');

    const maxedDoc = (await db.collection('wills').doc('w1').collection('evidence').doc('ev-maxed').get()).data();
    expect(maxedDoc.malwareScanStatus).toBe('SCAN_FAILED');
    expect(maxedDoc.scanRetryable).toBe(false);
    expect(maxedDoc.nextScanRetryAt).toBeNull();
  });

  it('10. retryPendingEvidenceScans skips active leases, applies exponential backoff (15m/30m/60m/120m), and terminates on 5th failed attempt', async () => {
    const baseMs = Date.parse('2026-12-26T02:00:00.000Z');
    const pastIso = '2026-12-26T01:00:00.000Z';
    const activeLeaseIso = new Date(baseMs + 4 * 60 * 1000).toISOString();
    const bucketName = 'smartwill-india-dev.appspot.com';
    const pdfBytes = Buffer.from('%PDF-1.4\nBackoff Test\n%%EOF');
    const pdfHash = crypto.createHash('sha256').update(pdfBytes).digest('hex');

    const pathLeased = 'users/u1/wills/w2/evidence/leased.pdf';
    const pathFlaky = 'users/u1/wills/w2/evidence/flaky.pdf';

    const db = makeInMemoryFirestore({
      trustedScanners: { 'svc-bo': { status: 'ACTIVE' } },
      'wills/w2/evidence': {
        'ev-leased': {
          evidenceId: 'ev-leased', userId: 'u1', willId: 'w2',
          storageBucket: bucketName, storagePath: pathLeased, storageGeneration: '1',
          serverComputedHash: pdfHash, malwareScanStatus: 'PENDING_SCAN',
          scanAttempts: 1, scanRetryable: true, nextScanRetryAt: pastIso, scanLeaseUntil: activeLeaseIso
        },
        'ev-flaky': {
          evidenceId: 'ev-flaky', userId: 'u1', willId: 'w2',
          storageBucket: bucketName, storagePath: pathFlaky, storageGeneration: '2',
          serverComputedHash: pdfHash, malwareScanStatus: 'PENDING_SCAN',
          scanAttempts: 0, scanRetryable: true, nextScanRetryAt: pastIso, scanLeaseUntil: null
        }
      }
    });

    const scannedPaths = [];
    const mockBucket = {
      name: bucketName,
      file: (p) => ({
        getMetadata: async () => [{ size: String(pdfBytes.length), generation: p.includes('leased') ? '1' : '2', contentType: 'application/pdf' }],
        createReadStream: () => Readable.from([pdfBytes])
      })
    };

    process.env.SMARTWILL_TRUSTED_SCANNER_UID = 'svc-bo';
    const expectedBackoffMinutes = [15, 30, 60, 120];
    let currentMs = baseMs;

    for (let i = 0; i < expectedBackoffMinutes.length; i++) {
      const s = await scannerMod.runRetryPendingEvidenceScans({
        db,
        bucket: mockBucket,
        nowMs: currentMs,
        avScanner: async (_b, meta) => {
          scannedPaths.push(meta.storagePath);
          if (meta.storagePath === pathLeased) {
            return { scanResult: 'CLEAN', scanEngine: 'CLAMAV_INSTREAM' };
          }
          throw new Error('ERR_AV_ENGINE_UNAVAILABLE: simulated outage');
        }
      });
      if (i === 0) {
        // At t=0, ev-leased has an active 4-minute lease and must be skipped.
        expect(s.skipped).toBe(1);
        expect(s.retried).toBe(1);
        expect((await db.collection('wills').doc('w2').collection('evidence').doc('ev-leased').get()).data().scanAttempts).toBe(1);
      } else if (i === 1) {
        // At t=15m, ev-leased's 4-minute lease has expired and must be recovered to CLEAN.
        expect(s.retried).toBe(2);
        expect(s.cleared).toBe(1);
        const leasedAfter = (await db.collection('wills').doc('w2').collection('evidence').doc('ev-leased').get()).data();
        expect(leasedAfter.malwareScanStatus).toBe('CLEAN');
        expect(leasedAfter.scanAttempts).toBe(2);
      } else {
        expect(s.retried).toBe(1);
      }
      expect(s.rescheduled).toBe(1);
      expect(s.failedTerminal).toBe(0);

      const d = (await db.collection('wills').doc('w2').collection('evidence').doc('ev-flaky').get()).data();
      expect(d.malwareScanStatus).toBe('PENDING_SCAN');
      expect(d.scanAttempts).toBe(i + 1);
      expect(d.scanLeaseUntil).toBeNull();
      const expectedNextMs = currentMs + expectedBackoffMinutes[i] * 60 * 1000;
      expect(Date.parse(d.nextScanRetryAt)).toBe(expectedNextMs);
      currentMs = expectedNextMs;
    }

    // 5th failed attempt -> terminal SCAN_FAILED (non-retryable)
    const finalSummary = await scannerMod.runRetryPendingEvidenceScans({
      db,
      bucket: mockBucket,
      nowMs: currentMs,
      avScanner: async (_b, meta) => {
        scannedPaths.push(meta.storagePath);
        throw new Error('ERR_AV_ENGINE_UNAVAILABLE: simulated outage');
      }
    });
    expect(finalSummary.retried).toBe(1);
    expect(finalSummary.failedTerminal).toBe(1);
    expect(finalSummary.rescheduled).toBe(0);

    const terminalDoc = (await db.collection('wills').doc('w2').collection('evidence').doc('ev-flaky').get()).data();
    expect(terminalDoc.malwareScanStatus).toBe('SCAN_FAILED');
    expect(terminalDoc.scanRetryable).toBe(false);
    expect(terminalDoc.nextScanRetryAt).toBeNull();
    expect(terminalDoc.scanLeaseUntil).toBeNull();
    expect(terminalDoc.scanReason).toBe('MAX_SCAN_RETRIES_EXCEEDED');
    expect(scannedPaths.filter((p) => p === pathLeased).length).toBe(1);
    expect(scannedPaths.filter((p) => p === pathFlaky).length).toBe(5);
  });
});
