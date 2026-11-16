import { describe, it, expect } from 'vitest';
import { STEP_GUARDS, validateStepGuard, GUARD_ERROR_CODES } from '../../js/wizard/guards.js';

describe('Wizard Step Validation Guards (Pure Logic)', () => {
  describe('PERSONAL Guard', () => {
    it('should identify specific missing fields in PERSONAL guard', () => {
      const p = { fullName: 'Name', dob: 'dob', addressLine1: 'Line1', addressCity: 'City', addressState: 'State', addressPincode: '400001', phone: '987', email: 'e', govtIdDigits: '1234' };

      expect(STEP_GUARDS.PERSONAL({ personal: { ...p, fullName: '' } }).field).toBe('fullName');
      expect(STEP_GUARDS.PERSONAL({ personal: { ...p, dob: '' } }).field).toBe('dob');
      expect(STEP_GUARDS.PERSONAL({ personal: { ...p, addressLine1: '' } }).field).toBe('addressLine1');
      expect(STEP_GUARDS.PERSONAL({ personal: { ...p, addressCity: '' } }).field).toBe('addressCity');
      expect(STEP_GUARDS.PERSONAL({ personal: { ...p, addressState: '' } }).field).toBe('addressState');
      expect(STEP_GUARDS.PERSONAL({ personal: { ...p, addressPincode: '' } }).field).toBe('addressPincode');
      expect(STEP_GUARDS.PERSONAL({ personal: { ...p, phone: '' } }).field).toBe('phone');
      expect(STEP_GUARDS.PERSONAL({ personal: { ...p, email: '' } }).field).toBe('email');
      expect(STEP_GUARDS.PERSONAL({ personal: { ...p, govtIdDigits: '' } }).field).toBe('govtIdDigits');
    });

    it('should reject invalid Indian mobile numbers', () => {
      const result = STEP_GUARDS.PERSONAL({
        personal: {
          fullName: 'Ramesh Sharma',
          dob: '1985-05-15',
          addressLine1: 'MG Road',
          addressCity: 'Mumbai',
          addressState: 'Maharashtra',
          addressPincode: '400001',
          phone: '1234567890', // Invalid (doesn't start with 6-9)
          email: 'ramesh@gmail.com',
          govtIdDigits: '123A'
        }
      });
      expect(result.ok).toBe(false);
      expect(result.code).toBe(GUARD_ERROR_CODES.INVALID_PHONE);
      expect(result.field).toBe('phone');
    });

    it('should flag email typos', () => {
      const result = STEP_GUARDS.PERSONAL({
        personal: {
          fullName: 'Ramesh Sharma',
          dob: '1985-05-15',
          addressLine1: 'MG Road',
          addressCity: 'Mumbai',
          addressState: 'Maharashtra',
          addressPincode: '400001',
          phone: '9876543210',
          email: 'ramesh@gmal.com', // Typo in domain
          govtIdDigits: '123A'
        }
      });
      expect(result.ok).toBe(false);
      expect(result.code).toBe(GUARD_ERROR_CODES.EMAIL_TYPO_WARNING);
      expect(result.meta.suggestion).toBe('Did you mean @gmail.com?');
    });

    it('should reject malformed email format', () => {
      const result = STEP_GUARDS.PERSONAL({
        personal: {
          fullName: 'Ramesh Sharma',
          dob: '1985-05-15',
          addressLine1: 'MG Road',
          addressCity: 'Mumbai',
          addressState: 'Maharashtra',
          addressPincode: '400001',
          phone: '9876543210',
          email: 'invalid-email',
          govtIdDigits: '123A'
        }
      });
      expect(result.ok).toBe(false);
      expect(result.code).toBe(GUARD_ERROR_CODES.INVALID_EMAIL);
    });

    it('should validate PAN card digits format', () => {
      const result = STEP_GUARDS.PERSONAL({
        personal: {
          fullName: 'Ramesh Sharma',
          dob: '1985-05-15',
          addressLine1: 'MG Road',
          addressCity: 'Mumbai',
          addressState: 'Maharashtra',
          addressPincode: '400001',
          phone: '9876543210',
          email: 'ramesh@gmail.com',
          govtIdType: 'PAN Card',
          govtIdDigits: '1234' // Invalid for PAN (expects 3 digits + 1 letter)
        },
        authUser: {
          email: 'ramesh@gmail.com',
          emailVerified: true
        }
      });
      expect(result.ok).toBe(false);
      expect(result.code).toBe(GUARD_ERROR_CODES.INVALID_GOVT_ID_FORMAT);
    });

    it('should validate Aadhaar card digits format', () => {
      const result = STEP_GUARDS.PERSONAL({
        personal: {
          fullName: 'Ramesh Sharma', dob: '1985-05-15', addressLine1: 'MG Road', addressCity: 'Mumbai', addressState: 'Maharashtra', addressPincode: '400001', phone: '9876543210', email: 'ramesh@gmail.com',
          govtIdType: 'Aadhaar Card', govtIdDigits: '123'
        },
        authUser: {
          email: 'ramesh@gmail.com',
          emailVerified: true
        }
      });
      expect(result.ok).toBe(false);
      expect(result.code).toBe(GUARD_ERROR_CODES.INVALID_GOVT_ID_FORMAT);
    });

    it('should validate Passport digits format', () => {
      const result = STEP_GUARDS.PERSONAL({
        personal: {
          fullName: 'Ramesh Sharma', dob: '1985-05-15', addressLine1: 'MG Road', addressCity: 'Mumbai', addressState: 'Maharashtra', addressPincode: '400001', phone: '9876543210', email: 'ramesh@gmail.com',
          govtIdType: 'Passport', govtIdDigits: 'ABC'
        },
        authUser: {
          email: 'ramesh@gmail.com',
          emailVerified: true
        }
      });
      expect(result.ok).toBe(false);
      expect(result.code).toBe(GUARD_ERROR_CODES.INVALID_GOVT_ID_FORMAT);
    });

    it('should validate Voter ID digits format', () => {
      const result = STEP_GUARDS.PERSONAL({
        personal: {
          fullName: 'Ramesh Sharma', dob: '1985-05-15', addressLine1: 'MG Road', addressCity: 'Mumbai', addressState: 'Maharashtra', addressPincode: '400001', phone: '9876543210', email: 'ramesh@gmail.com',
          govtIdType: 'Voter ID', govtIdDigits: '99'
        },
        authUser: {
          email: 'ramesh@gmail.com',
          emailVerified: true
        }
      });
      expect(result.ok).toBe(false);
      expect(result.code).toBe(GUARD_ERROR_CODES.INVALID_GOVT_ID_FORMAT);
    });

    it('should validate Other Govt ID general alphanumeric format', () => {
      const result = STEP_GUARDS.PERSONAL({
        personal: {
          fullName: 'Ramesh Sharma', dob: '1985-05-15', addressLine1: 'MG Road', addressCity: 'Mumbai', addressState: 'Maharashtra', addressPincode: '400001', phone: '9876543210', email: 'ramesh@gmail.com',
          govtIdType: 'Driving License', govtIdDigits: '!!!'
        },
        authUser: {
          email: 'ramesh@gmail.com',
          emailVerified: true
        }
      });
      expect(result.ok).toBe(false);
      expect(result.code).toBe(GUARD_ERROR_CODES.INVALID_GOVT_ID_FORMAT);
    });

    it('should reject incomplete Indian PIN code (< 6 digits, e.g. 50001)', () => {
      const result = STEP_GUARDS.PERSONAL({
        personal: {
          fullName: 'Ramesh Sharma',
          dob: '1985-05-15',
          addressLine1: 'MG Road',
          addressCity: 'Mumbai',
          addressState: 'Maharashtra',
          addressPincode: '50001', // Only 5 digits
          phone: '9876543210',
          email: 'ramesh@gmail.com',
          govtIdDigits: '123A'
        },
        authUser: {
          email: 'ramesh@gmail.com',
          emailVerified: true
        }
      });
      expect(result.ok).toBe(false);
      expect(result.code).toBe(GUARD_ERROR_CODES.INVALID_PINCODE);
      expect(result.field).toBe('addressPincode');
    });

    it('should reject Indian PIN code starting with 0', () => {
      const result = STEP_GUARDS.PERSONAL({
        personal: {
          fullName: 'Ramesh Sharma',
          dob: '1985-05-15',
          addressLine1: 'MG Road',
          addressCity: 'Mumbai',
          addressState: 'Maharashtra',
          addressPincode: '012345',
          phone: '9876543210',
          email: 'ramesh@gmail.com',
          govtIdDigits: '123A'
        },
        authUser: {
          email: 'ramesh@gmail.com',
          emailVerified: true
        }
      });
      expect(result.ok).toBe(false);
      expect(result.code).toBe(GUARD_ERROR_CODES.INVALID_PINCODE);
      expect(result.field).toBe('addressPincode');
    });

    it('should reject Indian PIN code with non-digit characters', () => {
      const result = STEP_GUARDS.PERSONAL({
        personal: {
          fullName: 'Ramesh Sharma',
          dob: '1985-05-15',
          addressLine1: 'MG Road',
          addressCity: 'Mumbai',
          addressState: 'Maharashtra',
          addressPincode: '50003A',
          phone: '9876543210',
          email: 'ramesh@gmail.com',
          govtIdDigits: '123A'
        },
        authUser: {
          email: 'ramesh@gmail.com',
          emailVerified: true
        }
      });
      expect(result.ok).toBe(false);
      expect(result.code).toBe(GUARD_ERROR_CODES.INVALID_PINCODE);
      expect(result.field).toBe('addressPincode');
    });

    it('should reject PIN code marked as invalid or not found by verification API', () => {
      const result = STEP_GUARDS.PERSONAL({
        personal: {
          fullName: 'Ramesh Sharma',
          dob: '1985-05-15',
          addressLine1: 'MG Road',
          addressCity: 'Mumbai',
          addressState: 'Maharashtra',
          addressPincode: '999999',
          pincodeStatus: 'invalid',
          phone: '9876543210',
          email: 'ramesh@gmail.com',
          govtIdDigits: '123A'
        },
        authUser: {
          email: 'ramesh@gmail.com',
          emailVerified: true
        }
      });
      expect(result.ok).toBe(false);
      expect(result.code).toBe(GUARD_ERROR_CODES.PINCODE_NOT_FOUND);
      expect(result.field).toBe('addressPincode');
    });

    it('rejects an empty mandatory government ID', () => {
      const result = STEP_GUARDS.PERSONAL({
        personal: {
          fullName: 'Ramesh Sharma',
          dob: '1985-05-15',
          addressLine1: 'MG Road',
          addressCity: 'Mumbai',
          addressState: 'Maharashtra',
          addressPincode: '400001',
          phone: '9876543210',
          email: 'ramesh@gmail.com',
          govtIdType: 'PAN Card',
          govtIdDigits: ''
        },
        authUser: {
          email: 'ramesh@gmail.com',
          emailVerified: true
        }
      });
      expect(result.ok).toBe(false);
      expect(result.code).toBe(GUARD_ERROR_CODES.MANDATORY_FIELDS_MISSING);
      expect(result.field).toBe('govtIdDigits');
    });

    it('rejects when authUser is missing or email is not verified', () => {
      const basePersonal = {
        fullName: 'Ramesh Sharma',
        dob: '1985-05-15',
        addressLine1: 'MG Road',
        addressCity: 'Mumbai',
        addressState: 'Maharashtra',
        addressPincode: '400001',
        phone: '9876543210',
        email: 'ramesh@gmail.com',
        govtIdType: 'PAN Card',
        govtIdDigits: '567A'
      };

      const resMissing = STEP_GUARDS.PERSONAL({ personal: basePersonal });
      expect(resMissing.ok).toBe(false);
      expect(resMissing.code).toBe(GUARD_ERROR_CODES.EMAIL_NOT_VERIFIED);
      expect(resMissing.field).toBe('email');

      const resUnverified = STEP_GUARDS.PERSONAL({
        personal: basePersonal,
        authUser: { email: 'ramesh@gmail.com', emailVerified: false }
      });
      expect(resUnverified.ok).toBe(false);
      expect(resUnverified.code).toBe(GUARD_ERROR_CODES.EMAIL_NOT_VERIFIED);
    });

    it('rejects when verified account email does not match entered email', () => {
      const result = STEP_GUARDS.PERSONAL({
        personal: {
          fullName: 'Ramesh Sharma',
          dob: '1985-05-15',
          addressLine1: 'MG Road',
          addressCity: 'Mumbai',
          addressState: 'Maharashtra',
          addressPincode: '400001',
          phone: '9876543210',
          email: 'ramesh@gmail.com',
          govtIdType: 'PAN Card',
          govtIdDigits: '567A'
        },
        authUser: {
          email: 'other_user@gmail.com',
          emailVerified: true
        }
      });
      expect(result.ok).toBe(false);
      expect(result.code).toBe(GUARD_ERROR_CODES.EMAIL_ACCOUNT_MISMATCH);
      expect(result.field).toBe('email');
    });

    it('validates NRI international phone numbers against country rules', () => {
      const basePersonal = {
        fullName: 'Ramesh Sharma',
        dob: '1985-05-15',
        addressLine1: '123 Main St',
        addressCity: 'New York',
        addressState: 'NY',
        addressPincode: '10001',
        email: 'ramesh@gmail.com',
        govtIdType: 'Passport',
        govtIdDigits: 'A123',
        countryCode: '+1',
        isNri: true
      };

      // Invalid US number (starts with 1)
      const resInvalid = STEP_GUARDS.PERSONAL({
        personal: { ...basePersonal, phone: '1234567890' },
        authUser: { email: 'ramesh@gmail.com', emailVerified: true }
      });
      expect(resInvalid.ok).toBe(false);
      expect(resInvalid.code).toBe(GUARD_ERROR_CODES.INVALID_PHONE);

      // Valid US number (starts with 2-9)
      const resValid = STEP_GUARDS.PERSONAL({
        personal: { ...basePersonal, phone: '2025550199' },
        authUser: { email: 'ramesh@gmail.com', emailVerified: true }
      });
      expect(resValid.ok).toBe(true);
    });

    it('normalizes legacy full phone records and validates them successfully', () => {
      const basePersonal = {
        fullName: 'Ramesh Sharma',
        dob: '1985-05-15',
        addressLine1: 'MG Road',
        addressCity: 'Mumbai',
        addressState: 'Maharashtra',
        addressPincode: '400001',
        email: 'ramesh@gmail.com',
        govtIdType: 'PAN Card',
        govtIdDigits: '567A'
      };
      const authUser = { email: 'ramesh@gmail.com', emailVerified: true };

      // 1. Legacy full phone with dial code and spaces: '+91 9876543210'
      const resSpaces = STEP_GUARDS.PERSONAL({
        personal: { ...basePersonal, countryCode: '+91', phone: '+91 9876543210' },
        authUser
      });
      expect(resSpaces.ok).toBe(true);

      // 2. Legacy full phone with dial code without spaces: '+919876543210'
      const resNoSpaces = STEP_GUARDS.PERSONAL({
        personal: { ...basePersonal, countryCode: '+91', phone: '+919876543210' },
        authUser
      });
      expect(resNoSpaces.ok).toBe(true);

      // 3. Legacy phone with domestic trunk '0': '09876543210'
      const resTrunk = STEP_GUARDS.PERSONAL({
        personal: { ...basePersonal, countryCode: '+91', phone: '09876543210' },
        authUser
      });
      expect(resTrunk.ok).toBe(true);

      // 4. Current modern record with separate localPhone and phone
      const resModern = STEP_GUARDS.PERSONAL({
        personal: { ...basePersonal, countryCode: '+91', phone: '+91 9876543210', localPhone: '9876543210' },
        authUser
      });
      expect(resModern.ok).toBe(true);

      // 5. Legacy US NRI full phone: '+1 202 555 0199'
      const resLegacyNRI = STEP_GUARDS.PERSONAL({
        personal: {
          ...basePersonal,
          addressLine1: '123 Main St',
          addressCity: 'New York',
          addressState: 'NY',
          addressPincode: '10001',
          govtIdType: 'Passport',
          govtIdDigits: 'A123',
          countryCode: '+1',
          isNri: true,
          phone: '+1 202 555 0199'
        },
        authUser
      });
      expect(resLegacyNRI.ok).toBe(true);
    });

    it('permits unverified_offline and unverified_fallback PIN statuses when format is valid', () => {
      const basePersonal = {
        fullName: 'Ramesh Sharma',
        dob: '1985-05-15',
        addressLine1: 'MG Road',
        addressCity: 'Mumbai',
        addressState: 'Maharashtra',
        addressPincode: '400001',
        phone: '9876543210',
        email: 'ramesh@gmail.com',
        govtIdType: 'PAN Card',
        govtIdDigits: '567A'
      };

      const authUser = { email: 'ramesh@gmail.com', emailVerified: true };

      const resOffline = STEP_GUARDS.PERSONAL({
        personal: { ...basePersonal, pincodeStatus: 'unverified_offline' },
        authUser
      });
      expect(resOffline.ok).toBe(true);

      const resFallback = STEP_GUARDS.PERSONAL({
        personal: { ...basePersonal, pincodeStatus: 'unverified_fallback' },
        authUser
      });
      expect(resFallback.ok).toBe(true);
    });

    it('should pass with valid personal details and verified authUser', () => {
      const result = STEP_GUARDS.PERSONAL({
        personal: {
          fullName: 'Ramesh Sharma',
          dob: '1985-05-15',
          addressLine1: 'MG Road',
          addressCity: 'Mumbai',
          addressState: 'Maharashtra',
          addressPincode: '400001',
          phone: '9876543210',
          email: 'ramesh@gmail.com',
          govtIdType: 'PAN Card',
          govtIdDigits: '567A'
        },
        authUser: {
          email: 'ramesh@gmail.com',
          emailVerified: true
        }
      });
      expect(result.ok).toBe(true);
    });
  });

  describe('BENEFICIARIES Guard', () => {
    it('should reject empty beneficiary list', () => {
      const result = STEP_GUARDS.BENEFICIARIES({ beneficiaries: [] });
      expect(result.ok).toBe(false);
      expect(result.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_REQUIRED);
    });

    it('should pass when at least one beneficiary is present', () => {
      const result = STEP_GUARDS.BENEFICIARIES({
        beneficiaries: [{ id: 1, name: 'Priya Sharma', relation: 'Spouse' }]
      });
      expect(result.ok).toBe(true);
    });
  });

  describe('ASSETS Guard', () => {
    it('should reject empty asset list', () => {
      const result = STEP_GUARDS.ASSETS({ assets: [] });
      expect(result.ok).toBe(false);
      expect(result.code).toBe(GUARD_ERROR_CODES.ASSET_REQUIRED);
    });

    it('should reject default untouched asset card', () => {
      const result = STEP_GUARDS.ASSETS({
        assets: [{ id: 1, type: 'Bank Account / FD', details: {}, desc: '', value: '' }]
      });
      expect(result.ok).toBe(false);
      expect(result.code).toBe(GUARD_ERROR_CODES.ASSET_EMPTY_ROW);
    });

    it('should reject bank account with empty bank name', () => {
      const result = STEP_GUARDS.ASSETS({
        assets: [{ id: 1, type: 'Bank Account / FD', details: { bankName: '', last4: '1234' } }]
      });
      expect(result.ok).toBe(false);
      expect(result.code).toBe(GUARD_ERROR_CODES.INCOMPLETE_ASSET_IDENTIFIER);
    });

    it('should reject bank account with invalid last-four digits', () => {
      const result1 = STEP_GUARDS.ASSETS({
        assets: [{ id: 1, type: 'Bank Account / FD', details: { bankName: 'SBI', last4: '12A' } }]
      });
      expect(result1.ok).toBe(false);
      expect(result1.code).toBe(GUARD_ERROR_CODES.INVALID_ASSET_LAST4);

      const result2 = STEP_GUARDS.ASSETS({
        assets: [{ id: 1, type: 'Bank Account / FD', details: { bankName: 'SBI', last4: '12345' } }]
      });
      expect(result2.ok).toBe(false);
      expect(result2.code).toBe(GUARD_ERROR_CODES.INVALID_ASSET_LAST4);
    });

    it('should reject property without location', () => {
      const result = STEP_GUARDS.ASSETS({
        assets: [{ id: 1, type: 'Property / Land', details: { propType: 'Residential Flat / Apartment', unitNo: '', locality: '', city: '' } }]
      });
      expect(result.ok).toBe(false);
      expect(result.code).toBe(GUARD_ERROR_CODES.INCOMPLETE_PROPERTY_DETAILS);
    });

    it('should reject Demat with neither platform nor client ID', () => {
      const result = STEP_GUARDS.ASSETS({
        assets: [{ id: 1, type: 'Mutual Funds / Stocks', details: { platform: '', clientId: '' } }]
      });
      expect(result.ok).toBe(false);
      expect(result.code).toBe(GUARD_ERROR_CODES.INCOMPLETE_ASSET_IDENTIFIER);
    });

    it('should reject vehicle with neither make/model nor registration', () => {
      const result = STEP_GUARDS.ASSETS({
        assets: [{ id: 1, type: 'Vehicle', details: { makeModel: '', regNo: '' } }]
      });
      expect(result.ok).toBe(false);
      expect(result.code).toBe(GUARD_ERROR_CODES.INCOMPLETE_ASSET_IDENTIFIER);
    });

    it('should reject negative or malformed asset value', () => {
      const resNeg = STEP_GUARDS.ASSETS({
        assets: [{ id: 1, type: 'Bank Account / FD', details: { bankName: 'SBI' }, value: -500 }]
      });
      expect(resNeg.ok).toBe(false);
      expect(resNeg.code).toBe(GUARD_ERROR_CODES.INVALID_ASSET_VALUE);

      const resStr = STEP_GUARDS.ASSETS({
        assets: [{ id: 1, type: 'Bank Account / FD', details: { bankName: 'SBI' }, value: 'invalid_val' }]
      });
      expect(resStr.ok).toBe(false);
      expect(resStr.code).toBe(GUARD_ERROR_CODES.INVALID_ASSET_VALUE);
    });

    it('should reject multiple assets if one row is incomplete', () => {
      const result = STEP_GUARDS.ASSETS({
        assets: [
          { id: 1, type: 'Bank Account / FD', details: { bankName: 'SBI', last4: '1234' } },
          { id: 2, type: 'Property / Land', details: {} }
        ]
      });
      expect(result.ok).toBe(false);
    });

    it('should pass when at least one asset is present and valid', () => {
      const result = STEP_GUARDS.ASSETS({
        assets: [{ id: 1, type: 'Bank Account', details: { bankName: 'HDFC Bank', last4: '1234' }, desc: 'HDFC', value: '500000' }]
      });
      expect(result.ok).toBe(true);
    });

    it('should pass when multiple assets are present and valid', () => {
      const result = STEP_GUARDS.ASSETS({
        assets: [
          { id: 1, type: 'Bank Account / FD', details: { bankName: 'HDFC Bank', last4: '4589' }, value: '500000' },
          { id: 2, type: 'Property / Land', details: { propType: 'Residential Flat / Apartment', locality: 'Banjara Hills', city: 'Hyderabad' } }
        ]
      });
      expect(result.ok).toBe(true);
    });
  });

  describe('ALLOCATION Guard', () => {
    it('should reject allocation percentages that do not total 100%', () => {
      const result = STEP_GUARDS.ALLOCATION({
        assets: [
          {
            id: 1,
            type: 'Bank Account',
            allocations: [
              { beneficiaryId: 1, percentage: 50 },
              { beneficiaryId: 2, percentage: 30 } // Total 80% (incomplete)
            ]
          }
        ]
      });
      expect(result.ok).toBe(false);
      expect(result.code).toBe(GUARD_ERROR_CODES.ALLOCATION_INCOMPLETE);
      expect(result.meta.totalPercentage).toBe(80);
    });

    it('should pass when allocations total 100%', () => {
      const result = STEP_GUARDS.ALLOCATION({
        assets: [
          {
            id: 1,
            type: 'Bank Account',
            allocations: [
              { beneficiaryId: 1, percentage: 60 },
              { beneficiaryId: 2, percentage: 40 }
            ]
          }
        ]
      });
      expect(result.ok).toBe(true);
    });
  });

  describe('EXECUTOR Guard', () => {
    it('should reject when declaration is explicitly false', () => {
      const result = STEP_GUARDS.EXECUTOR({ declarationAccepted: false });
      expect(result.ok).toBe(false);
      expect(result.code).toBe(GUARD_ERROR_CODES.DECLARATION_REQUIRED);
    });

    it('should reject when declaration is undefined or unselected', () => {
      const result = STEP_GUARDS.EXECUTOR({});
      expect(result.ok).toBe(false);
      expect(result.code).toBe(GUARD_ERROR_CODES.DECLARATION_REQUIRED);
    });

    it('should reject when executor name is given without relationship', () => {
      const result = STEP_GUARDS.EXECUTOR({
        declarationAccepted: true,
        executor: { name: 'Suresh Sharma', relation: '' }
      });
      expect(result.ok).toBe(false);
      expect(result.code).toBe(GUARD_ERROR_CODES.MANDATORY_FIELDS_MISSING);
      expect(result.field).toBe('executorRelation');
    });

    it('should reject when executor relationship is chosen without name', () => {
      const result = STEP_GUARDS.EXECUTOR({
        declarationAccepted: true,
        executor: { name: '', relation: 'Brother' }
      });
      expect(result.ok).toBe(false);
      expect(result.code).toBe(GUARD_ERROR_CODES.MANDATORY_FIELDS_MISSING);
      expect(result.field).toBe('executorName');
    });

    it('should pass when executor name and relationship are both provided', () => {
      const result = STEP_GUARDS.EXECUTOR({
        declarationAccepted: true,
        executor: { name: 'Suresh Sharma', relation: 'Brother' }
      });
      expect(result.ok).toBe(true);
    });

    it('should pass when executor is omitted (optional) and declaration is accepted', () => {
      const result = STEP_GUARDS.EXECUTOR({ declarationAccepted: true });
      expect(result.ok).toBe(true);
    });
  });

  describe('PAYMENT Guard', () => {
    it('should always return ok: true', () => {
      const result = STEP_GUARDS.PAYMENT();
      expect(result.ok).toBe(true);
    });
  });

  describe('validateStepGuard Helper', () => {
    it('should support numeric step inputs', () => {
      const result2 = validateStepGuard(2, { assets: [] });
      expect(result2.ok).toBe(false);
      expect(result2.code).toBe(GUARD_ERROR_CODES.ASSET_REQUIRED);

      const result3 = validateStepGuard(3, { beneficiaries: [] });
      expect(result3.ok).toBe(false);
      expect(result3.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_REQUIRED);
    });

    it('should return ok: true for invalid or unknown step inputs', () => {
      expect(validateStepGuard('UNKNOWN_STEP', {}).ok).toBe(true);
      expect(validateStepGuard(99, {}).ok).toBe(true);
    });
  });
});
