import { describe, it, expect, beforeEach } from 'vitest';
import { resetState, updateState } from '../../js/state/store.js';
import { syncRoiSelfDeclarationUiFromState } from '../../js/stage4/goaPersonalMetadata.js';

describe('Bug M — ROI self-declaration mobile fieldset/legend layout', () => {
  beforeEach(() => {
    document.body.innerHTML = `<div id="stage4GoaPersonalMetadata"></div>`;
    resetState();
    updateState({
      legalEvaluation: { roiSelfDeclarationEnabled: true }
    });
  });

  it('keeps semantic fieldset/legend, places legend inside the card (float:left; width:100%), clears the radio row, and prevents min-width overflow', () => {
    syncRoiSelfDeclarationUiFromState();
    const fieldsets = document.querySelectorAll('#roiSelfDeclarationSection fieldset[data-roi-question]');
    expect(fieldsets.length).toBe(6);

    fieldsets.forEach((fs) => {
      const legend = fs.querySelector('legend');
      expect(legend).not.toBeNull();
      expect(fs.style.minWidth).toMatch(/^0(px)?$/);
      expect(fs.style.maxWidth).toBe('100%');
      expect(fs.style.boxSizing).toBe('border-box');
      expect(legend.style.float).toBe('left');
      expect(legend.style.width).toBe('100%');
      expect(legend.style.overflowWrap).toBe('break-word');

      const radioWrap = legend.nextElementSibling;
      expect(radioWrap).not.toBeNull();
      expect(radioWrap.style.clear).toBe('both');
      expect(radioWrap.querySelectorAll('input[type="radio"]').length).toBe(3);
    });
  });
});
