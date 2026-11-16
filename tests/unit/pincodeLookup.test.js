import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { verifyPincode, populatePersonalFields } from '../../js/events/bindings.js';

describe('Pincode Lookup & Race Condition Tests (js/events/bindings.js)', () => {
  let pinInput, cityInput, stateInput, badge, btnVerify;

  beforeEach(() => {
    document.body.innerHTML = `
      <input id="fullName" type="text" value="">
      <input id="fatherName" type="text" value="">
      <input id="dob" type="date" value="">
      <select id="dob_day"><option value="01">01</option></select>
      <select id="dob_month"><option value="01">01</option></select>
      <select id="dob_year"><option value="1990">1990</option></select>
      <div id="dobStatusBadge"></div>
      <select id="gender"><option value="Male">Male</option></select>
      <select id="religion"><option value="Hindu">Hindu</option></select>
      <select id="govtIdType"><option value="PAN Card">PAN Card</option></select>
      <input id="govtIdDigits" type="text" value="">
      <div id="govtIdStatusBadge"></div>
      <input id="phone" type="tel" value="">
      <div id="phoneStatusBadge"></div>
      <input id="email" type="email" value="">
      <div id="emailStatusBadge"></div>
      <input id="addressLine1" type="text" value="">
      <input id="addressCity" type="text" value="">
      <input id="addressState" type="text" value="">
      <input id="addressPincode" type="text" value="" data-status="">
      <div id="pincodeStatusBadge" class="hidden"></div>
      <button id="btnVerifyPincode">Verify</button>
      <input type="checkbox" id="nriPlanCheckbox">
    `;
    pinInput = document.getElementById('addressPincode');
    cityInput = document.getElementById('addressCity');
    stateInput = document.getElementById('addressState');
    badge = document.getElementById('pincodeStatusBadge');
    btnVerify = document.getElementById('btnVerifyPincode');

    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('1. India Post primary API success produces "verified" status and green badge', async () => {
    pinInput.value = '400001';

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ([{
        Status: 'Success',
        PostOffice: [{ District: 'Mumbai', State: 'Maharashtra' }]
      }])
    });

    const res = await verifyPincode(false);
    expect(res).toBe(true);
    expect(pinInput.dataset.status).toBe('verified');
    expect(cityInput.value).toBe('Mumbai');
    expect(stateInput.value).toBe('Maharashtra');
    expect(badge.classList.contains('hidden')).toBe(false);
    expect(badge.style.color).toBe('rgb(16, 185, 129)'); // #10b981
    expect(btnVerify.classList.contains('is-verified')).toBe(true);
    expect(btnVerify.disabled).toBe(false);
  });

  it('2. India Post failure followed by fallback success produces "unverified_fallback" and amber badge', async () => {
    pinInput.value = '500038';

    vi.spyOn(globalThis, 'fetch')
      // Primary API fails / times out
      .mockRejectedValueOnce(new Error('Network timeout'))
      // Fallback API succeeds
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          places: [{ 'place name': 'Hyderabad', state: 'Telangana' }]
        })
      });

    const res = await verifyPincode(false);
    expect(res).toBe(true);
    expect(pinInput.dataset.status).toBe('unverified_fallback');
    expect(cityInput.value).toBe('Hyderabad');
    expect(stateInput.value).toBe('Telangana');
    expect(badge.style.color).toBe('rgb(245, 158, 11)'); // #f59e0b amber
    expect(badge.textContent).toContain('Unable to verify online');
    expect(btnVerify.classList.contains('is-verified')).toBe(false);
    expect(btnVerify.disabled).toBe(false);
  });

  it('3. Both APIs failing produces "unverified_offline" and amber badge', async () => {
    pinInput.value = '560001';

    vi.spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new Error('Primary network error'))
      .mockRejectedValueOnce(new Error('Fallback network error'));

    const res = await verifyPincode(false);
    expect(res).toBe(true);
    expect(pinInput.dataset.status).toBe('unverified_offline');
    expect(badge.style.color).toBe('rgb(245, 158, 11)'); // #f59e0b amber
    expect(badge.textContent).toContain('Unable to verify online');
    expect(btnVerify.classList.contains('is-verified')).toBe(false);
    expect(btnVerify.disabled).toBe(false);
  });

  it('4. Confirmed non-existent PIN code produces "invalid" status and red badge', async () => {
    pinInput.value = '999999';

    vi.spyOn(globalThis, 'fetch')
      // Primary API returns No records
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ([{ Status: 'Error', Message: 'No records found' }])
      });

    const res = await verifyPincode(false);
    expect(res).toBe(false);
    expect(pinInput.dataset.status).toBe('invalid');
    expect(badge.style.color).toBe('rgb(244, 63, 94)'); // #f43f5e red
    expect(badge.textContent).toContain('is invalid');
    expect(btnVerify.classList.contains('is-verified')).toBe(false);
    expect(btnVerify.disabled).toBe(false);
  });

  it('5. Delayed response for an old PIN cannot overwrite the latest PIN or button state (race protection)', async () => {
    // User types PIN 110001 (slow response)
    pinInput.value = '110001';

    let resolveSlowFetch;
    const slowPromise = new Promise((resolve) => {
      resolveSlowFetch = resolve;
    });

    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(() => slowPromise);

    // Trigger lookup for PIN 110001 (pending, button is set to disabled)
    const pendingP1 = verifyPincode(false);
    expect(btnVerify.disabled).toBe(true);

    // User immediately changes PIN to 400001 before slow response resolves
    pinInput.value = '400001';
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ([{
        Status: 'Success',
        PostOffice: [{ District: 'Mumbai', State: 'Maharashtra' }]
      }])
    });

    // Trigger lookup for PIN 400001 (finishes quickly)
    const p2Result = await verifyPincode(false);
    expect(p2Result).toBe(true);
    expect(cityInput.value).toBe('Mumbai');
    expect(stateInput.value).toBe('Maharashtra');
    expect(pinInput.dataset.status).toBe('verified');
    expect(btnVerify.disabled).toBe(false);

    // Now slow response for 110001 finally resolves
    resolveSlowFetch({
      ok: true,
      json: async () => ([{
        Status: 'Success',
        PostOffice: [{ District: 'New Delhi', State: 'Delhi' }]
      }])
    });

    const p1Result = await pendingP1;
    // Slow stale response must be discarded by request-generation check
    expect(p1Result).toBe(false);
    // City and State must NOT be overwritten by Delhi!
    expect(cityInput.value).toBe('Mumbai');
    expect(stateInput.value).toBe('Maharashtra');
    expect(pinInput.dataset.status).toBe('verified');
    expect(btnVerify.disabled).toBe(false);
  });

  it('6. Editing the PIN while a request is pending invalidates that request', async () => {
    pinInput.value = '500001';

    let resolveSlowFetch;
    const slowPromise = new Promise((resolve) => {
      resolveSlowFetch = resolve;
    });

    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(() => slowPromise);

    const pendingLookup = verifyPincode(false);

    // User edits the input box (e.g. backspaces or types something else)
    pinInput.value = '50000';

    resolveSlowFetch({
      ok: true,
      json: async () => ([{
        Status: 'Success',
        PostOffice: [{ District: 'Hyderabad', State: 'Telangana' }]
      }])
    });

    const result = await pendingLookup;
    expect(result).toBe(false);
    // City should not be populated
    expect(cityInput.value).toBe('');
  });

  it('7. Restored draft without saved PIN status exercises populatePersonalFields() and displays amber unverified state', () => {
    const draftState = {
      personal: {
        fullName: 'Ramesh Sharma',
        addressPincode: '500038',
        addressCity: 'Hyderabad',
        addressState: 'Telangana'
        // NOTE: pincodeStatus is omitted / undefined
      }
    };

    // Exercise real restoration function
    populatePersonalFields(draftState);

    expect(pinInput.value).toBe('500038');
    expect(pinInput.dataset.status).toBe('unverified_offline');
    expect(pinInput.dataset.status).not.toBe('verified');
    expect(btnVerify.classList.contains('is-verified')).toBe(false);
    expect(badge.classList.contains('hidden')).toBe(false);
    expect(badge.style.color).toBe('rgb(245, 158, 11)'); // #f59e0b amber
    expect(badge.textContent).toContain('Unable to verify online — please check manually');
  });
});
