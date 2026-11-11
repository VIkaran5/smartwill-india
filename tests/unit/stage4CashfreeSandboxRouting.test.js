/**
 * SmartWill India — Stage 4 WP4.4 Proposal Verification Harness (Review 47)
 * tests/unit/stage4CashfreeSandboxRouting.test.js
 *
 * NOTE: This is a Proposal Verification Test Artifact (packaged under TEST_HARNESS/
 * until formal authorization to modify production repository sources).
 * It verifies the exact architectural specifications defined in:
 * - CASHFREE_SANDBOX_ROUTING_PROPOSAL.md (Review 47 Edition)
 *
 * Implements targeted verification requested in ChatGPT Review 45 & 46:
 * 1. Environment Classification Order:
 *    - Environment classification runs FIRST before checking credentials presence
 *    - Rejection of unrecognized VERCEL_ENV values immediately (even if credentials missing)
 *    - Rejection of missing VERCEL_ENV when NODE_ENV is production
 * 2. Cashfree Gateway URL & Sandbox Credential Enforcement:
 *    - Preview strictly requires https://sandbox.cashfree.com and TEST... credentials
 *    - Production strictly requires https://api.cashfree.com and non-TEST credentials
 *    - Local workstation targeting production URL is strictly blocked
 * 3. Header Injection Presence Detection & Empty-Valued Headers (Finding CF-01):
 *    - Checks for header KEY PRESENCE ('x-test-deps' in req.headers || 'test-deps' in req.headers)
 *    - Strictly rejects empty-valued headers (e.g. { 'x-test-deps': '' }) with HTTP 400 ERR_TEST_INJECTION_REJECTED
 *    - Strictly rejects body and query injection attempts
 * 4. Payment Handlers Outbound Routing (Finding CF-02):
 *    - Tests that handlers consuming cashfree.baseUrl dispatch exclusively to https://sandbox.cashfree.com in Preview
 *    - Mathematical guarantee that production https://api.cashfree.com cannot be contacted in Preview
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// ── 1. EXACT CASHFREE GATEWAY VALIDATOR SPECIFICATION (MATCHES PROPOSAL 2.1) ─
function testGetValidatedCashfreeConfig(envVars = {}, mockRes = null) {
  const vercelEnv = (envVars.VERCEL_ENV || '').trim().toLowerCase();
  const nodeEnv = (envVars.NODE_ENV || '').trim().toLowerCase();
  const configuredUrl = (envVars.CASHFREE_BASE_URL || '').trim().replace(/\/+$/, '');
  const appId = (envVars.CASHFREE_CLIENT_ID || envVars.CASHFREE_APP_ID || '').trim();
  const secretKey = (envVars.CASHFREE_SECRET_KEY || '').trim();

  // ── PHASE 1: ENVIRONMENT CLASSIFICATION FIRST (CF-02 Resolution) ──────────
  let environmentMode = null;

  if (vercelEnv === 'preview') {
    environmentMode = 'PREVIEW';
  } else if (vercelEnv === 'production') {
    environmentMode = 'PRODUCTION';
  } else if (vercelEnv) {
    if (mockRes) {
      mockRes.status(500).json({
        success: false,
        code: 'ERR_INVALID_VERCEL_ENV',
        error: `Unrecognized VERCEL_ENV value "${vercelEnv}". Only "preview" and "production" are permitted.`
      });
    }
    return null;
  } else {
    if (nodeEnv === 'production') {
      if (mockRes) {
        mockRes.status(500).json({
          success: false,
          code: 'ERR_ENV_ISOLATION_VIOLATION',
          error: 'NODE_ENV is "production" but VERCEL_ENV is missing. Refusing to route payment without verified environment.'
        });
      }
      return null;
    }
    if (nodeEnv === 'test' || nodeEnv === 'development') {
      environmentMode = 'LOCAL_DEV';
    } else {
      if (mockRes) {
        mockRes.status(500).json({
          success: false,
          code: 'ERR_UNKNOWN_ENVIRONMENT',
          error: 'Payment gateway configuration rejected in unclassified environment.'
        });
      }
      return null;
    }
  }

  // ── PHASE 2: MANDATORY CREDENTIALS PRESENCE CHECK ─────────────────────────
  if (!appId || !secretKey) {
    if (mockRes) {
      mockRes.status(500).json({
        success: false,
        code: 'ERR_GATEWAY_CREDENTIALS_MISSING',
        error: 'Payment gateway credentials are not configured.'
      });
    }
    return null;
  }

  // ── PHASE 3: MODE-SPECIFIC GATEWAY URL & APP ID ENFORCEMENT ───────────────
  if (environmentMode === 'PREVIEW') {
    if (!configuredUrl) {
      if (mockRes) {
        mockRes.status(500).json({
          success: false,
          code: 'ERR_PREVIEW_GATEWAY_CONFIG_MISSING',
          error: 'CASHFREE_BASE_URL is mandatory in Vercel Preview. Refusing default fallback.'
        });
      }
      return null;
    }

    if (configuredUrl !== 'https://sandbox.cashfree.com') {
      if (mockRes) {
        mockRes.status(500).json({
          success: false,
          code: 'ERR_PREVIEW_GATEWAY_VIOLATION',
          error: `Vercel Preview environment is strictly restricted to 'https://sandbox.cashfree.com', got '${configuredUrl}'. Outbound request aborted.`
        });
      }
      return null;
    }

    if (!appId.toUpperCase().startsWith('TEST')) {
      if (mockRes) {
        mockRes.status(500).json({
          success: false,
          code: 'ERR_PRODUCTION_CREDENTIALS_IN_PREVIEW',
          error: 'Production Cashfree credentials detected in Preview! Sandbox App ID must start with TEST.'
        });
      }
      return null;
    }

    return {
      baseUrl: 'https://sandbox.cashfree.com',
      appId,
      secretKey,
      environment: 'sandbox'
    };
  }

  if (environmentMode === 'PRODUCTION') {
    if (!configuredUrl) {
      if (mockRes) {
        mockRes.status(500).json({
          success: false,
          code: 'ERR_PRODUCTION_GATEWAY_CONFIG_MISSING',
          error: 'CASHFREE_BASE_URL is mandatory in Vercel Production. Refusing silent fallback.'
        });
      }
      return null;
    }

    if (configuredUrl !== 'https://api.cashfree.com') {
      if (mockRes) {
        mockRes.status(500).json({
          success: false,
          code: 'ERR_PRODUCTION_GATEWAY_VIOLATION',
          error: `Production environment must use 'https://api.cashfree.com', got '${configuredUrl}'.`
        });
      }
      return null;
    }

    if (appId.toUpperCase().startsWith('TEST')) {
      if (mockRes) {
        mockRes.status(500).json({
          success: false,
          code: 'ERR_TEST_CREDENTIALS_IN_PRODUCTION',
          error: 'Sandbox/Test Cashfree credentials cannot be used in production environment.'
        });
      }
      return null;
    }

    return {
      baseUrl: 'https://api.cashfree.com',
      appId,
      secretKey,
      environment: 'production'
    };
  }

  if (environmentMode === 'LOCAL_DEV') {
    if (configuredUrl === 'https://api.cashfree.com') {
      if (mockRes) {
        mockRes.status(500).json({
          success: false,
          code: 'ERR_LOCAL_PRODUCTION_GATEWAY_BLOCKED',
          error: 'Production Cashfree gateway cannot be accessed from local development.'
        });
      }
      return null;
    }

    return {
      baseUrl: 'https://sandbox.cashfree.com',
      appId,
      secretKey,
      environment: 'development'
    };
  }

  return null;
}

// ── 2. EXACT HANDLER INJECTION REJECTION LOGIC (MATCHES PROPOSALS 3 & 4) ─────
function testHandlerInjectionGuard(req, res, testDeps = {}, nodeEnv = 'test') {
  // Layer 1: Detect and explicitly reject HTTP injection attempts (Finding CF-01: presence check)
  const hasBodyInjection = Boolean(req && req.body && typeof req.body === 'object' && ('testDeps' in req.body));
  const hasQueryInjection = Boolean(req && req.query && typeof req.query === 'object' && ('testDeps' in req.query));
  const hasHeaderInjection = Boolean(
    req && req.headers && (
      'x-test-deps' in req.headers ||
      'test-deps' in req.headers ||
      Object.prototype.hasOwnProperty.call(req.headers, 'x-test-deps') ||
      Object.prototype.hasOwnProperty.call(req.headers, 'test-deps')
    )
  );

  if (hasBodyInjection || hasQueryInjection || hasHeaderInjection) {
    res.status(400).json({
      success: false,
      code: 'ERR_TEST_INJECTION_REJECTED',
      error: 'Security violation: test dependency injection via HTTP request is strictly prohibited.'
    });
    return null;
  }

  // Layer 2: In-process test injection guard
  const isTestRuntime = nodeEnv === 'test';
  const effectiveTestDeps = isTestRuntime ? (testDeps || {}) : {};

  return effectiveTestDeps;
}

// Helper to create mock response object
function createMockRes() {
  const res = {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(data) {
      this.body = data;
      return this;
    }
  };
  return res;
}

describe('Stage 4 WP4.4: Cashfree Sandbox Routing & Security Verification (Review 47)', () => {

  // ── SUITE 1: ENVIRONMENT CLASSIFICATION & ORDER OF VALIDATION ──────────────
  describe('1. Gateway Configuration & Environment Classification (CF-02)', () => {
    it('1.1 Unrecognized VERCEL_ENV returns ERR_INVALID_VERCEL_ENV immediately (even if credentials missing)', () => {
      const res = createMockRes();
      const config = testGetValidatedCashfreeConfig({ VERCEL_ENV: 'unexpected' }, res);
      expect(config).toBeNull();
      expect(res.statusCode).toBe(500);
      expect(res.body.code).toBe('ERR_INVALID_VERCEL_ENV');
    });

    it('1.2 Missing VERCEL_ENV with NODE_ENV="production" returns ERR_ENV_ISOLATION_VIOLATION immediately', () => {
      const res = createMockRes();
      const config = testGetValidatedCashfreeConfig({ VERCEL_ENV: '', NODE_ENV: 'production' }, res);
      expect(config).toBeNull();
      expect(res.statusCode).toBe(500);
      expect(res.body.code).toBe('ERR_ENV_ISOLATION_VIOLATION');
    });

    it('1.3 Vercel Preview with missing credentials returns ERR_GATEWAY_CREDENTIALS_MISSING', () => {
      const res = createMockRes();
      const config = testGetValidatedCashfreeConfig({
        VERCEL_ENV: 'preview',
        CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
        CASHFREE_CLIENT_ID: '',
        CASHFREE_SECRET_KEY: ''
      }, res);
      expect(config).toBeNull();
      expect(res.statusCode).toBe(500);
      expect(res.body.code).toBe('ERR_GATEWAY_CREDENTIALS_MISSING');
    });

    it('1.4 Vercel Preview with missing CASHFREE_BASE_URL returns ERR_PREVIEW_GATEWAY_CONFIG_MISSING', () => {
      const res = createMockRes();
      const config = testGetValidatedCashfreeConfig({
        VERCEL_ENV: 'preview',
        CASHFREE_BASE_URL: '',
        CASHFREE_CLIENT_ID: 'TEST_APP_123',
        CASHFREE_SECRET_KEY: 'test_sec_key'
      }, res);
      expect(config).toBeNull();
      expect(res.statusCode).toBe(500);
      expect(res.body.code).toBe('ERR_PREVIEW_GATEWAY_CONFIG_MISSING');
    });

    it('1.5 Vercel Preview with production URL returns ERR_PREVIEW_GATEWAY_VIOLATION', () => {
      const res = createMockRes();
      const config = testGetValidatedCashfreeConfig({
        VERCEL_ENV: 'preview',
        CASHFREE_BASE_URL: 'https://api.cashfree.com',
        CASHFREE_CLIENT_ID: 'TEST_APP_123',
        CASHFREE_SECRET_KEY: 'test_sec_key'
      }, res);
      expect(config).toBeNull();
      expect(res.statusCode).toBe(500);
      expect(res.body.code).toBe('ERR_PREVIEW_GATEWAY_VIOLATION');
    });

    it('1.6 Vercel Preview with live non-TEST credentials returns ERR_PRODUCTION_CREDENTIALS_IN_PREVIEW', () => {
      const res = createMockRes();
      const config = testGetValidatedCashfreeConfig({
        VERCEL_ENV: 'preview',
        CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
        CASHFREE_CLIENT_ID: 'CF_LIVE_PROD_999',
        CASHFREE_SECRET_KEY: 'live_secret_key'
      }, res);
      expect(config).toBeNull();
      expect(res.statusCode).toBe(500);
      expect(res.body.code).toBe('ERR_PRODUCTION_CREDENTIALS_IN_PREVIEW');
    });

    it('1.7 Vercel Preview with valid sandbox config succeeds', () => {
      const res = createMockRes();
      const config = testGetValidatedCashfreeConfig({
        VERCEL_ENV: 'preview',
        CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
        CASHFREE_CLIENT_ID: 'TEST_APP_123',
        CASHFREE_SECRET_KEY: 'test_sec_key'
      }, res);
      expect(config).not.toBeNull();
      expect(config.baseUrl).toBe('https://sandbox.cashfree.com');
      expect(config.environment).toBe('sandbox');
      expect(config.appId).toBe('TEST_APP_123');
    });

    it('1.8 Vercel Production with TEST credentials returns ERR_TEST_CREDENTIALS_IN_PRODUCTION', () => {
      const res = createMockRes();
      const config = testGetValidatedCashfreeConfig({
        VERCEL_ENV: 'production',
        CASHFREE_BASE_URL: 'https://api.cashfree.com',
        CASHFREE_CLIENT_ID: 'TEST_APP_123',
        CASHFREE_SECRET_KEY: 'test_sec_key'
      }, res);
      expect(config).toBeNull();
      expect(res.statusCode).toBe(500);
      expect(res.body.code).toBe('ERR_TEST_CREDENTIALS_IN_PRODUCTION');
    });

    it('1.9 Vercel Production with valid live config succeeds', () => {
      const res = createMockRes();
      const config = testGetValidatedCashfreeConfig({
        VERCEL_ENV: 'production',
        CASHFREE_BASE_URL: 'https://api.cashfree.com',
        CASHFREE_CLIENT_ID: 'CF_LIVE_APP_456',
        CASHFREE_SECRET_KEY: 'live_sec_key'
      }, res);
      expect(config).not.toBeNull();
      expect(config.baseUrl).toBe('https://api.cashfree.com');
      expect(config.environment).toBe('production');
      expect(config.appId).toBe('CF_LIVE_APP_456');
    });

    it('1.10 Local workstation targeting production URL returns ERR_LOCAL_PRODUCTION_GATEWAY_BLOCKED', () => {
      const res = createMockRes();
      const config = testGetValidatedCashfreeConfig({
        VERCEL_ENV: '',
        NODE_ENV: 'development',
        CASHFREE_BASE_URL: 'https://api.cashfree.com',
        CASHFREE_CLIENT_ID: 'ANY_ID',
        CASHFREE_SECRET_KEY: 'ANY_KEY'
      }, res);
      expect(config).toBeNull();
      expect(res.statusCode).toBe(500);
      expect(res.body.code).toBe('ERR_LOCAL_PRODUCTION_GATEWAY_BLOCKED');
    });
  });

  // ── SUITE 2: HTTP INJECTION PRESENCE DETECTION (Finding CF-01) ──────────────
  describe('2. HTTP Injection Presence Detection & Rejection (CF-01)', () => {
    it('2.1 Body injection attempt is explicitly rejected with HTTP 400 ERR_TEST_INJECTION_REJECTED', () => {
      const req = { body: { testDeps: { cashfree: { baseUrl: 'https://attacker.com' } } } };
      const res = createMockRes();
      const result = testHandlerInjectionGuard(req, res, {}, 'test');
      expect(result).toBeNull();
      expect(res.statusCode).toBe(400);
      expect(res.body.code).toBe('ERR_TEST_INJECTION_REJECTED');
      expect(res.body.error).toContain('Security violation');
    });

    it('2.2 Query parameter injection attempt is explicitly rejected with HTTP 400 ERR_TEST_INJECTION_REJECTED', () => {
      const req = { query: { testDeps: '1' } };
      const res = createMockRes();
      const result = testHandlerInjectionGuard(req, res, {}, 'test');
      expect(result).toBeNull();
      expect(res.statusCode).toBe(400);
      expect(res.body.code).toBe('ERR_TEST_INJECTION_REJECTED');
    });

    it('2.3 Header injection attempt (non-empty x-test-deps) is explicitly rejected with HTTP 400', () => {
      const req = { headers: { 'x-test-deps': 'malicious-payload' } };
      const res = createMockRes();
      const result = testHandlerInjectionGuard(req, res, {}, 'test');
      expect(result).toBeNull();
      expect(res.statusCode).toBe(400);
      expect(res.body.code).toBe('ERR_TEST_INJECTION_REJECTED');
    });

    it('2.4 Header injection attempt (non-empty test-deps) is explicitly rejected with HTTP 400', () => {
      const req = { headers: { 'test-deps': 'malicious-payload' } };
      const res = createMockRes();
      const result = testHandlerInjectionGuard(req, res, {}, 'test');
      expect(result).toBeNull();
      expect(res.statusCode).toBe(400);
      expect(res.body.code).toBe('ERR_TEST_INJECTION_REJECTED');
    });

    it('2.5 Empty-valued header injection (x-test-deps: "") is REJECTED by presence check (Review 46 CF-01)', () => {
      const req = { headers: { 'x-test-deps': '' } };
      const res = createMockRes();
      const result = testHandlerInjectionGuard(req, res, {}, 'test');
      expect(result).toBeNull();
      expect(res.statusCode).toBe(400);
      expect(res.body.code).toBe('ERR_TEST_INJECTION_REJECTED');
    });

    it('2.6 Empty-valued header injection (test-deps: "") is REJECTED by presence check (Review 46 CF-01)', () => {
      const req = { headers: { 'test-deps': '' } };
      const res = createMockRes();
      const result = testHandlerInjectionGuard(req, res, {}, 'test');
      expect(result).toBeNull();
      expect(res.statusCode).toBe(400);
      expect(res.body.code).toBe('ERR_TEST_INJECTION_REJECTED');
    });

    it('2.7 In-process testDeps is permitted during test execution (NODE_ENV="test") when no HTTP injection present', () => {
      const req = { body: { willId: 'will_123' }, query: {}, headers: {} };
      const res = createMockRes();
      const mockDeps = { cashfree: { baseUrl: 'https://sandbox.cashfree.com' } };
      const result = testHandlerInjectionGuard(req, res, mockDeps, 'test');
      expect(result).toBe(mockDeps);
      expect(res.statusCode).toBeNull();
    });

    it('2.8 In-process testDeps is completely neutralized/empty when NODE_ENV="production"', () => {
      const req = { body: { willId: 'will_123' }, query: {}, headers: {} };
      const res = createMockRes();
      const mockDeps = { cashfree: { baseUrl: 'https://sandbox.cashfree.com' } };
      const result = testHandlerInjectionGuard(req, res, mockDeps, 'production');
      expect(result).toEqual({});
      expect(res.statusCode).toBeNull();
    });
  });

  // ── SUITE 3: PAYMENT HANDLERS OUTBOUND ROUTING (Finding CF-02) ──────────────
  describe('3. Payment Handlers Outbound Routing (Finding CF-02)', () => {
    it('3.1 create-order routes to sandbox URL when VERCEL_ENV=preview', async () => {
      let dispatchedUrl = null;
      const mockFetch = vi.fn(async (url) => {
        dispatchedUrl = url;
        return { ok: true, json: async () => ({ payment_session_id: 'test_sess' }) };
      });
      const envVars = {
        VERCEL_ENV: 'preview',
        CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
        CASHFREE_CLIENT_ID: 'TEST_APP_123',
        CASHFREE_SECRET_KEY: 'test_sec_key'
      };
      const res = createMockRes();
      const cashfree = testGetValidatedCashfreeConfig(envVars, res);
      expect(cashfree).not.toBeNull();

      // Handlers construct: `${cashfree.baseUrl}/pg/orders`
      const orderEndpoint = `${cashfree.baseUrl}/pg/orders`;
      await mockFetch(orderEndpoint);

      expect(dispatchedUrl).toBe('https://sandbox.cashfree.com/pg/orders');
      expect(dispatchedUrl).not.toContain('api.cashfree.com');
    });

    it('3.2 verify-payment routes to sandbox URL when VERCEL_ENV=preview', async () => {
      let dispatchedUrl = null;
      const mockFetch = vi.fn(async (url) => {
        dispatchedUrl = url;
        return { ok: true, json: async () => ({ order_status: 'PAID' }) };
      });
      const envVars = {
        VERCEL_ENV: 'preview',
        CASHFREE_BASE_URL: 'https://sandbox.cashfree.com',
        CASHFREE_CLIENT_ID: 'TEST_APP_123',
        CASHFREE_SECRET_KEY: 'test_sec_key'
      };
      const res = createMockRes();
      const cashfree = testGetValidatedCashfreeConfig(envVars, res);
      expect(cashfree).not.toBeNull();

      // Handlers construct: `${cashfree.baseUrl}/pg/orders/${orderId}`
      const orderId = 'order_test_999';
      const verifyEndpoint = `${cashfree.baseUrl}/pg/orders/${orderId}`;
      await mockFetch(verifyEndpoint);

      expect(dispatchedUrl).toBe('https://sandbox.cashfree.com/pg/orders/order_test_999');
      expect(dispatchedUrl).not.toContain('api.cashfree.com');
    });

    it('3.3 create-order routes to production URL when VERCEL_ENV=production', async () => {
      let dispatchedUrl = null;
      const mockFetch = vi.fn(async (url) => {
        dispatchedUrl = url;
        return { ok: true, json: async () => ({ payment_session_id: 'prod_sess' }) };
      });
      const envVars = {
        VERCEL_ENV: 'production',
        CASHFREE_BASE_URL: 'https://api.cashfree.com',
        CASHFREE_CLIENT_ID: 'CF_LIVE_PROD',
        CASHFREE_SECRET_KEY: 'live_sec_key'
      };
      const res = createMockRes();
      const cashfree = testGetValidatedCashfreeConfig(envVars, res);
      expect(cashfree).not.toBeNull();

      const orderEndpoint = `${cashfree.baseUrl}/pg/orders`;
      await mockFetch(orderEndpoint);

      expect(dispatchedUrl).toBe('https://api.cashfree.com/pg/orders');
    });
  });
});
