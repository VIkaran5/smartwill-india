'use strict';

/**
 * Server-side feature gate for Rest-of-India factual self-declaration.
 *
 * PERMANENT SAFETY LOCK:
 * - Off by default everywhere.
 * - Production unconditionally ignores SMARTWILL_ROI_SELF_DECL_ENABLED even if set,
 *   until a separate post-lawyer-approval code release removes this lock.
 */
function isRoiSelfDeclarationEnabled({ env = process.env, runtimePolicy = null } = {}) {
  const safeEnv = env && typeof env === 'object' ? env : {};
  const vercelEnv = String(safeEnv.VERCEL_ENV || '').trim().toLowerCase();
  const gcloudProject = String(safeEnv.GCLOUD_PROJECT || safeEnv.GOOGLE_CLOUD_PROJECT || '').trim().toLowerCase();

  let firebaseProjectId = '';
  const rawFb = safeEnv.FIREBASE_CONFIG;
  if (typeof rawFb === 'string' && rawFb.trim()) {
    try {
      const parsed = JSON.parse(rawFb);
      firebaseProjectId = String((parsed && parsed.projectId) || '').trim().toLowerCase();
    } catch (_) {
      return false;
    }
  } else if (rawFb && typeof rawFb === 'object') {
    firebaseProjectId = String(rawFb.projectId || '').trim().toLowerCase();
  }

  if (
    vercelEnv === 'production' ||
    gcloudProject === 'smartwill-india' ||
    firebaseProjectId === 'smartwill-india' ||
    (runtimePolicy && runtimePolicy.tier === 'PRODUCTION')
  ) {
    return false;
  }

  return String(safeEnv.SMARTWILL_ROI_SELF_DECL_ENABLED || '').trim() === 'true';
}

module.exports = {
  isRoiSelfDeclarationEnabled
};
