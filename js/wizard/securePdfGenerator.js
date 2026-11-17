/** Create a guarded PDF entry point around the raw renderer. */
export function createSecurePdfGenerator(rawGenerateWillPDF, validateDraft, notify = () => {}) {
  if (typeof rawGenerateWillPDF !== 'function' || typeof validateDraft !== 'function') {
    throw new TypeError('PDF generator and pre-flight validator must be functions.');
  }
  return async function secureGenerateWillPDF(willData) {
    const validation = validateDraft(willData);
    if (!validation || validation.ok !== true) {
      const code = validation?.code || 'INVALID_WILL_DRAFT';
      const message = validation?.error || 'The Will draft failed pre-flight validation.';
      notify('error', 'Cannot Generate Will', message);
      throw new Error(`PDF Generation Blocked: ${code}`);
    }
    return rawGenerateWillPDF(willData);
  };
}
