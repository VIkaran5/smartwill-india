/**
 * tests/unit/actualFirebaseBrowserAuth.test.js
 *
 * Mandatory Production-Module Verification for Review 49 Correction A:
 * Directly imports and exercises:
 * - js/config/firebaseClientConfig.js (actual production resolver)
 * - js/services/auth.js (actual production browser authentication module)
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { resolveClientFirebaseConfig } from '../../js/config/firebaseClientConfig.js';
import { initAuthService, _resetAuthServiceForTesting } from '../../js/services/auth.js';

describe('Review 49 Correction A — Actual Firebase Browser Authentication', () => {
  beforeEach(() => {
    _resetAuthServiceForTesting();
    // Use the existing JSDOM window object, configuring location and properties
    delete window.SMARTWILL_FIREBASE_CONFIG;
    delete window.firebase;
    window.location.hostname = 'smartwill-preview-abc.vercel.app';
  });

  afterEach(() => {
    _resetAuthServiceForTesting();
    delete window.SMARTWILL_FIREBASE_CONFIG;
    delete window.firebase;
  });

  describe('1. Production Resolver: resolveClientFirebaseConfig()', () => {
    it('accepts valid staging project ID + staging authDomain on Vercel Preview', () => {
      const validStagingConfig = {
        apiKey: 'AIzaSyStagingKey123',
        authDomain: 'smartwill-india-staging-65a7f.firebaseapp.com',
        projectId: 'smartwill-india-staging-65a7f',
        storageBucket: 'smartwill-india-staging-65a7f.firebasestorage.app',
        messagingSenderId: '1234567890',
        appId: '1:1234567890:web:staging123'
      };

      const result = resolveClientFirebaseConfig({
        hostname: 'smartwill-preview-abc.vercel.app',
        config: validStagingConfig
      });

      expect(result.env).toBe('staging');
      expect(result.config.projectId).toBe('smartwill-india-staging-65a7f');
      expect(result.config.authDomain).toBe('smartwill-india-staging-65a7f.firebaseapp.com');
    });

    it('REJECTS unsuffixed smartwill-india-staging in Preview (Issue 1 Alignment)', () => {
      const unsuffixedConfig = {
        apiKey: 'AIzaSyStagingKey123',
        authDomain: 'smartwill-india-staging.firebaseapp.com',
        projectId: 'smartwill-india-staging',
        storageBucket: 'smartwill-india-staging.firebasestorage.app',
        messagingSenderId: '1234567890',
        appId: '1:1234567890:web:staging123'
      };

      expect(() => {
        resolveClientFirebaseConfig({
          hostname: 'smartwill-preview-abc.vercel.app',
          config: unsuffixedConfig
        });
      }).toThrow(/ERR_PREVIEW_PROJECT_MISMATCH/);
    });

    it('REJECTS staging project ID combined with Production authDomain (Finding FB-01)', () => {
      const poisonedConfig = {
        apiKey: 'AIzaSyStagingKey123',
        authDomain: 'smartwill-india.firebaseapp.com', // Poisoned! Production authDomain
        projectId: 'smartwill-india-staging-65a7f',
        storageBucket: 'smartwill-india-staging-65a7f.firebasestorage.app',
        messagingSenderId: '1234567890',
        appId: '1:1234567890:web:staging123'
      };

      expect(() => {
        resolveClientFirebaseConfig({
          hostname: 'smartwill-preview-abc.vercel.app',
          config: poisonedConfig
        });
      }).toThrow(/ERR_PREVIEW_PROJECT_MISMATCH|ERR_ENV_ISOLATION_VIOLATION/);
    });

    it('REJECTS Production project ID in Preview deployment', () => {
      const prodConfigInPreview = {
        apiKey: 'AIzaSyProdKey123',
        authDomain: 'smartwill-india.firebaseapp.com',
        projectId: 'smartwill-india', // Production in Preview!
        storageBucket: 'smartwill-india.firebasestorage.app',
        messagingSenderId: '809704555018',
        appId: '1:809704555018:web:prod123'
      };

      expect(() => {
        resolveClientFirebaseConfig({
          hostname: 'smartwill-preview-abc.vercel.app',
          config: prodConfigInPreview
        });
      }).toThrow(/ERR_PREVIEW_PROJECT_MISMATCH/);
    });

    it('REJECTS missing configuration on Preview host', () => {
      expect(() => {
        resolveClientFirebaseConfig({
          hostname: 'smartwill-preview-abc.vercel.app',
          config: null
        });
      }).toThrow(/ERR_PREVIEW_CONFIG_MISSING/);
    });

    it('REJECTS incomplete configuration (missing authDomain or apiKey)', () => {
      const incompleteConfig = {
        projectId: 'smartwill-india-staging-65a7f'
        // missing apiKey, authDomain, appId, etc.
      };

      expect(() => {
        resolveClientFirebaseConfig({
          hostname: 'smartwill-preview-abc.vercel.app',
          config: incompleteConfig
        });
      }).toThrow(/missing or empty/);
    });

    it('validates configuration even when window.SMARTWILL_FIREBASE_CONFIG is pre-populated', () => {
      window.SMARTWILL_FIREBASE_CONFIG = {
        apiKey: 'AIzaSyStagingKey123',
        authDomain: 'smartwill-india.firebaseapp.com', // Poisoned production authDomain
        projectId: 'smartwill-india-staging-65a7f',
        appId: '1:1234567890:web:staging123',
        messagingSenderId: '1234567890'
      };

      expect(() => {
        resolveClientFirebaseConfig({ hostname: 'smartwill-preview.vercel.app' });
      }).toThrow(/ERR_PREVIEW_PROJECT_MISMATCH|ERR_ENV_ISOLATION_VIOLATION/);
    });

    it('preserves legitimate Production configuration on production host', () => {
      const result = resolveClientFirebaseConfig({ hostname: 'smartwillindia.in' });
      expect(result.env).toBe('production');
      expect(result.config.projectId).toBe('smartwill-india');
      expect(result.config.authDomain).toBe('smartwill-india.firebaseapp.com');

      const wwwResult = resolveClientFirebaseConfig({ hostname: 'www.smartwillindia.in' });
      expect(wwwResult.env).toBe('production');
      expect(wwwResult.config.projectId).toBe('smartwill-india');
    });

    it('forbids production Firebase project and production authDomain in local development', () => {
      expect(() => {
        resolveClientFirebaseConfig({
          hostname: 'localhost',
          config: {
            apiKey: 'AIzaSyDev',
            authDomain: 'smartwill-india.firebaseapp.com',
            projectId: 'smartwill-india',
            appId: '1:dev:app',
            messagingSenderId: '123'
          }
        });
      }).toThrow(/ERR_ENV_ISOLATION_VIOLATION/);
    });
  });

  describe('2. Browser Auth Initialization: initAuthService()', () => {
    it('safely handles and initializes when valid staging config is fetched', async () => {
      const stagingConfig = {
        apiKey: 'AIzaSyStagingKey123',
        authDomain: 'smartwill-india-staging-65a7f.firebaseapp.com',
        projectId: 'smartwill-india-staging-65a7f',
        storageBucket: 'smartwill-india-staging-65a7f.firebasestorage.app',
        messagingSenderId: '1234567890',
        appId: '1:1234567890:web:staging123'
      };

      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => stagingConfig
      });

      const mockApp = {
        options: { ...stagingConfig },
        name: '[DEFAULT]'
      };
      const mockAuth = {
        onAuthStateChanged: vi.fn(),
        getRedirectResult: vi.fn().mockResolvedValue(null)
      };

      window.firebase = {
        apps: [],
        initializeApp: vi.fn(() => mockApp),
        app: vi.fn(() => mockApp),
        auth: vi.fn(() => mockAuth)
      };

      await initAuthService();

      expect(window.firebase.initializeApp).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: 'smartwill-india-staging-65a7f',
          authDomain: 'smartwill-india-staging-65a7f.firebaseapp.com'
        })
      );
    });

    it('REJECTS pre-existing Firebase app targeting wrong project ID', async () => {
      window.SMARTWILL_FIREBASE_CONFIG = {
        apiKey: 'AIzaSyStagingKey123',
        authDomain: 'smartwill-india-staging-65a7f.firebaseapp.com',
        projectId: 'smartwill-india-staging-65a7f',
        storageBucket: 'smartwill-india-staging-65a7f.firebasestorage.app',
        messagingSenderId: '1234567890',
        appId: '1:1234567890:web:staging123'
      };

      const existingWrongApp = {
        options: { projectId: 'wrong-unrelated-project', authDomain: 'wrong.firebaseapp.com' },
        name: '[DEFAULT]'
      };

      window.firebase = {
        apps: [existingWrongApp],
        app: vi.fn(() => existingWrongApp),
        auth: vi.fn()
      };

      await expect(initAuthService()).rejects.toThrow(/ERR_EXISTING_CLIENT_APP_PROJECT_MISMATCH/);
    });

    it('REJECTS pre-existing Firebase app targeting Production authDomain in Preview', async () => {
      window.SMARTWILL_FIREBASE_CONFIG = {
        apiKey: 'AIzaSyStagingKey123',
        authDomain: 'smartwill-india-staging-65a7f.firebaseapp.com',
        projectId: 'smartwill-india-staging-65a7f',
        storageBucket: 'smartwill-india-staging-65a7f.firebasestorage.app',
        messagingSenderId: '1234567890',
        appId: '1:1234567890:web:staging123'
      };

      const existingAppWithProdAuthDomain = {
        options: {
          projectId: 'smartwill-india-staging-65a7f',
          authDomain: 'smartwill-india.firebaseapp.com' // Wrong authDomain!
        },
        name: '[DEFAULT]'
      };

      window.firebase = {
        apps: [existingAppWithProdAuthDomain],
        app: vi.fn(() => existingAppWithProdAuthDomain),
        auth: vi.fn()
      };

      await expect(initAuthService()).rejects.toThrow(/ERR_EXISTING_CLIENT_APP_PROJECT_MISMATCH/);
    });
  });
});
