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


    it('should reject the untouched default blank beneficiary card', () => {
      const result = STEP_GUARDS.BENEFICIARIES({
        beneficiaries: [{ id: 1, name: '', relation: 'Spouse', phone: '', idType: '', idDigits: '' }]
      });
      expect(result.ok).toBe(false);
      expect(result.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_EMPTY_ROW);
    });

    it('should reject a blank beneficiary row even when another valid beneficiary exists', () => {
      const result = STEP_GUARDS.BENEFICIARIES({
        beneficiaries: [
          { id: 1, name: 'Priya Sharma', relation: 'Spouse' },
          { id: 2, name: '', relation: 'Spouse', phone: '', idType: '', idDigits: '' }
        ]
      });
      expect(result.ok).toBe(false);
      expect(result.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_EMPTY_ROW);
      expect(result.meta.index).toBe(1);
    });

    it('should reject non-object beneficiary rows without throwing', () => {
      const result = STEP_GUARDS.BENEFICIARIES({ beneficiaries: [null] });
      expect(result.ok).toBe(false);
      expect(result.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_EMPTY_ROW);
    });

    it('should reject whitespace-only, numeric-only and single-letter beneficiary names', () => {
      for (const name of ['   ', '123456', 'A']) {
        const result = STEP_GUARDS.BENEFICIARIES({ beneficiaries: [{ id: 1, name, relation: 'Spouse' }] });
        expect(result.ok).toBe(false);
        expect(result.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_NAME_INVALID);
      }
    });

    it('should reject non-string beneficiary names', () => {
      const result = STEP_GUARDS.BENEFICIARIES({ beneficiaries: [{ id: 1, name: 123, relation: 'Spouse' }] });
      expect(result.ok).toBe(false);
      expect(result.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_NAME_INVALID);
    });


    it('should reject beneficiary names exceeding the existing 200-character payload limit', () => {
      const result = STEP_GUARDS.BENEFICIARIES({
        beneficiaries: [{ id: 1, name: 'A'.repeat(201) + ' B', relation: 'Spouse' }]
      });
      expect(result.ok).toBe(false);
      expect(result.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_NAME_INVALID);
    });

    it('should accept valid Unicode legal names and initials', () => {
      const result = STEP_GUARDS.BENEFICIARIES({
        beneficiaries: [
          { id: 1, name: 'లక్ష్మి దేవి', relation: 'Mother' },
          { id: 2, name: 'K. R. Narayan', relation: 'Other' }
        ]
      });
      expect(result.ok).toBe(true);
    });

    it('should reject relationship values outside the UI relationship catalog', () => {
      const result = STEP_GUARDS.BENEFICIARIES({
        beneficiaries: [{ id: 1, name: 'Priya Sharma', relation: 'Cousin' }]
      });
      expect(result.ok).toBe(false);
      expect(result.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_RELATION_INVALID);
    });

    it('should require a valid guardian name for minor relationship options', () => {
      for (const relation of ['Minor Son (Under 18)', 'Minor Daughter (Under 18)']) {
        const result = STEP_GUARDS.BENEFICIARIES({
          beneficiaries: [{ id: 1, name: 'Aarav Sharma', relation, guardian: '  ' }]
        });
        expect(result.ok).toBe(false);
        expect(result.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_GUARDIAN_REQUIRED);
      }
    });

    it('should accept a minor beneficiary with a valid guardian name', () => {
      const result = STEP_GUARDS.BENEFICIARIES({
        beneficiaries: [{ id: 1, name: 'Aarav Sharma', relation: 'Minor Son (Under 18)', guardian: 'Priya Sharma' }]
      });
      expect(result.ok).toBe(true);
    });

    it('should reject malformed guardian values when supplied', () => {
      const result = STEP_GUARDS.BENEFICIARIES({
        beneficiaries: [{ id: 1, name: 'Priya Sharma', relation: 'Spouse', guardian: 42 }]
      });
      expect(result.ok).toBe(false);
      expect(result.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_GUARDIAN_REQUIRED);
    });

    it('should accept an optional valid Indian mobile number', () => {
      const result = STEP_GUARDS.BENEFICIARIES({
        beneficiaries: [{ id: 1, name: 'Priya Sharma', relation: 'Spouse', phone: '9876543210' }]
      });
      expect(result.ok).toBe(true);
    });

    it('should reject malformed optional mobile numbers and non-string values', () => {
      for (const phone of ['123', '5876543210', '98765432101', 9876543210]) {
        const result = STEP_GUARDS.BENEFICIARIES({
          beneficiaries: [{ id: 1, name: 'Priya Sharma', relation: 'Spouse', phone }]
        });
        expect(result.ok).toBe(false);
        expect(result.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_PHONE_INVALID);
      }
    });

    it('should validate the selected PAN and Aadhaar last-four formats', () => {
      const pan = STEP_GUARDS.BENEFICIARIES({
        beneficiaries: [{ id: 1, name: 'Priya Sharma', relation: 'Spouse', idType: 'PAN Card', idDigits: '567a' }]
      });
      expect(pan.ok).toBe(true);
      const aadhaar = STEP_GUARDS.BENEFICIARIES({
        beneficiaries: [{ id: 1, name: 'Priya Sharma', relation: 'Spouse', idType: 'Aadhaar Card', idDigits: '567A' }]
      });
      expect(aadhaar.ok).toBe(false);
      expect(aadhaar.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_ID_INVALID);
    });


    it('should accept the UI-supported Voter ID and Passport last-four digit formats', () => {
      for (const idType of ['Voter ID', 'Passport']) {
        const result = STEP_GUARDS.BENEFICIARIES({
          beneficiaries: [{ id: 1, name: 'Priya Sharma', relation: 'Spouse', idType, idDigits: '5678' }]
        });
        expect(result.ok).toBe(true);
      }
    });

    it('should permit a selected ID type with empty or whitespace digits as optional while rejecting digits without a type', () => {
      // Selected ID type with empty digits is permitted as optional (matches UI validateBenGovtId behavior)
      const emptyDigits = STEP_GUARDS.BENEFICIARIES({
        beneficiaries: [{ id: 1, name: 'Priya Sharma', relation: 'Spouse', idType: 'PAN Card', idDigits: '' }]
      });
      expect(emptyDigits.ok).toBe(true);

      const whitespaceDigits = STEP_GUARDS.BENEFICIARIES({
        beneficiaries: [{ id: 1, name: 'Priya Sharma', relation: 'Spouse', idType: 'Aadhaar Card', idDigits: '   ' }]
      });
      expect(whitespaceDigits.ok).toBe(true);

      // Digits supplied without an ID type must be rejected
      const missingType = STEP_GUARDS.BENEFICIARIES({
        beneficiaries: [{ id: 1, name: 'Priya Sharma', relation: 'Spouse', idType: '', idDigits: '567A' }]
      });
      expect(missingType.ok).toBe(false);
      expect(missingType.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_ID_INVALID);
    });

    it('should reject unknown government ID types and malformed ID field types', () => {
      for (const patch of [{ idType: 'Driving License', idDigits: '1234' }, { idType: 7, idDigits: '1234' }, { idType: 'Aadhaar Card', idDigits: 1234 }]) {
        const result = STEP_GUARDS.BENEFICIARIES({
          beneficiaries: [{ id: 1, name: 'Priya Sharma', relation: 'Spouse', ...patch }]
        });
        expect(result.ok).toBe(false);
        expect(result.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_ID_INVALID);
      }
    });

    it('should treat whitespace-only optional phone input as blank', () => {
      const result = STEP_GUARDS.BENEFICIARIES({
        beneficiaries: [{ id: 1, name: 'Priya Sharma', relation: 'Spouse', phone: '   ' }]
      });
      expect(result.ok).toBe(true);
    });

    it('should treat whitespace-only guardian input on non-minor beneficiaries as blank', () => {
      const spouseRes = STEP_GUARDS.BENEFICIARIES({
        beneficiaries: [{ id: 1, name: 'Priya Sharma', relation: 'Spouse', guardian: '   ' }]
      });
      expect(spouseRes.ok).toBe(true);

      const adultSonRes = STEP_GUARDS.BENEFICIARIES({
        beneficiaries: [{ id: 1, name: 'Amit Sharma', relation: 'Son', guardian: '  ' }]
      });
      expect(adultSonRes.ok).toBe(true);

      // But minor MUST have a valid guardian name
      const minorRes = STEP_GUARDS.BENEFICIARIES({
        beneficiaries: [{ id: 1, name: 'Aarav Sharma', relation: 'Minor Son (Under 18)', guardian: '   ' }]
      });
      expect(minorRes.ok).toBe(false);
      expect(minorRes.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_GUARDIAN_REQUIRED);
    });

    it('should detect duplicate beneficiaries after case and whitespace normalization', () => {
      const result = STEP_GUARDS.BENEFICIARIES({
        beneficiaries: [
          { id: 1, name: 'Priya  Sharma', relation: 'Spouse' },
          { id: 2, name: ' priya sharma ', relation: 'Spouse' }
        ]
      });
      expect(result.ok).toBe(false);
      expect(result.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_DUPLICATE);
      expect(result.meta.duplicateIndex).toBe(0);
    });

    it('should reject same-name same-relationship beneficiaries with different partial ID suffixes or different ID types', () => {
      // 1. Same name + same relationship + different Aadhaar last four -> REJECTED as duplicate
      const resAadhaar = STEP_GUARDS.BENEFICIARIES({
        beneficiaries: [
          { id: 1, name: 'Rahul Sharma', relation: 'Son', idType: 'Aadhaar Card', idDigits: '1234' },
          { id: 2, name: 'Rahul Sharma', relation: 'Son', idType: 'Aadhaar Card', idDigits: '5678' }
        ]
      });
      expect(resAadhaar.ok).toBe(false);
      expect(resAadhaar.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_DUPLICATE);

      // 2. Same name + same relationship + different PAN last four -> REJECTED as duplicate
      const resPan = STEP_GUARDS.BENEFICIARIES({
        beneficiaries: [
          { id: 1, name: 'Rahul Sharma', relation: 'Son', idType: 'PAN Card', idDigits: '123A' },
          { id: 2, name: 'Rahul Sharma', relation: 'Son', idType: 'PAN Card', idDigits: '456B' }
        ]
      });
      expect(resPan.ok).toBe(false);
      expect(resPan.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_DUPLICATE);

      // 3. Same name + same relationship + different ID types -> REJECTED as duplicate
      const resIdTypes = STEP_GUARDS.BENEFICIARIES({
        beneficiaries: [
          { id: 1, name: 'Rahul Sharma', relation: 'Son', idType: 'Aadhaar Card', idDigits: '1234' },
          { id: 2, name: 'Rahul Sharma', relation: 'Son', idType: 'PAN Card', idDigits: '567A' }
        ]
      });
      expect(resIdTypes.ok).toBe(false);
      expect(resIdTypes.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_DUPLICATE);

      // 4. Same name + same relationship + different phone numbers -> REJECTED as duplicate
      const resPhones = STEP_GUARDS.BENEFICIARIES({
        beneficiaries: [
          { id: 1, name: 'Rahul Sharma', relation: 'Son', phone: '9876543210' },
          { id: 2, name: 'Rahul Sharma', relation: 'Son', phone: '9876543211' }
        ]
      });
      expect(resPhones.ok).toBe(false);
      expect(resPhones.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_DUPLICATE);

      // 5. Same name + same relationship + same ID type + same digits -> REJECTED as duplicate
      const resSameDigits = STEP_GUARDS.BENEFICIARIES({
        beneficiaries: [
          { id: 1, name: 'Rahul Sharma', relation: 'Son', idType: 'Aadhaar Card', idDigits: '1234' },
          { id: 2, name: 'Rahul Sharma', relation: 'Son', idType: 'Aadhaar Card', idDigits: '1234' }
        ]
      });
      expect(resSameDigits.ok).toBe(false);
      expect(resSameDigits.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_DUPLICATE);
    });

    it('should reject representation bypass attempts on non-grandchild relationships', () => {
      // Same name + Son relationship + different representsChildId values -> REJECTED as invalid representation
      const resSonRep = STEP_GUARDS.BENEFICIARIES({
        beneficiaries: [
          { id: 1, name: 'Rahul Sharma', relation: 'Son', representsChildId: 'child-1' },
          { id: 2, name: 'Rahul Sharma', relation: 'Son', representsChildId: 'child-2' }
        ]
      });
      expect(resSonRep.ok).toBe(false);
      expect(resSonRep.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_REPRESENTATION_INVALID);

      // Same name + Son relationship with bogus relationshipCode -> REJECTED as invalid representation
      const resSonBogusCode = STEP_GUARDS.BENEFICIARIES({
        beneficiaries: [
          { id: 1, name: 'Rahul Sharma', relation: 'Son', relationshipCode: 'GRANDCHILD_REPRESENTING_DECEASED_CHILD', representsChildId: 'child-1' },
          { id: 2, name: 'Rahul Sharma', relation: 'Son', relationshipCode: 'GRANDCHILD_REPRESENTING_DECEASED_CHILD', representsChildId: 'child-2' }
        ]
      });
      expect(resSonBogusCode.ok).toBe(false);
      expect(resSonBogusCode.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_REPRESENTATION_INVALID);
    });

    it('should permit same-name grandchildren only with legitimate distinct deceased-child representation', () => {
      const familyStructure = {
        children: [
          { id: 'child-1', name: 'Rohan Sharma', isDeceased: true },
          { id: 'child-2', name: 'Vikram Sharma', isDeceased: true }
        ]
      };

      // Valid Grandchild records with legitimate distinct deceased-child representation
      const resValidRep = STEP_GUARDS.BENEFICIARIES({
        beneficiaries: [
          {
            id: 1,
            name: 'Aarav Sharma',
            relation: 'Grandchild',
            relationshipCode: 'GRANDCHILD_REPRESENTING_DECEASED_CHILD',
            representsChildId: 'child-1'
          },
          {
            id: 2,
            name: 'Aarav Sharma',
            relation: 'Grandchild',
            relationshipCode: 'GRANDCHILD_REPRESENTING_DECEASED_CHILD',
            representsChildId: 'child-2'
          }
        ],
        familyStructure
      });
      expect(resValidRep.ok).toBe(true);

      // Grandchild records with same representsChildId -> REJECTED as duplicate
      const resSameRep = STEP_GUARDS.BENEFICIARIES({
        beneficiaries: [
          {
            id: 1,
            name: 'Aarav Sharma',
            relation: 'Grandchild',
            relationshipCode: 'GRANDCHILD_REPRESENTING_DECEASED_CHILD',
            representsChildId: 'child-1'
          },
          {
            id: 2,
            name: 'Aarav Sharma',
            relation: 'Grandchild',
            relationshipCode: 'GRANDCHILD_REPRESENTING_DECEASED_CHILD',
            representsChildId: 'child-1'
          }
        ],
        familyStructure
      });
      expect(resSameRep.ok).toBe(false);
      expect(resSameRep.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_DUPLICATE);

      // Grandchild records without representation link -> REJECTED as duplicate
      const resUnlinkedGrandchildren = STEP_GUARDS.BENEFICIARIES({
        beneficiaries: [
          { id: 1, name: 'Aarav Sharma', relation: 'Grandchild' },
          { id: 2, name: 'Aarav Sharma', relation: 'Grandchild' }
        ],
        familyStructure
      });
      expect(resUnlinkedGrandchildren.ok).toBe(false);
      expect(resUnlinkedGrandchildren.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_DUPLICATE);
    });

    it('should accept every relationship option currently exposed by the UI', () => {
      const relations = [
        'Spouse', 'Son', 'Daughter', 'Minor Son (Under 18)', 'Minor Daughter (Under 18)',
        'Mother', 'Father', 'Brother', 'Sister', 'Grandchild', 'Other'
      ];
      const beneficiaries = relations.map((relation, index) => ({
        id: index + 1,
        name: `Beneficiary ${['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven'][index]}`,
        relation,
        ...(relation.includes('Minor') ? { guardian: 'Priya Sharma' } : {})
      }));
      const result = STEP_GUARDS.BENEFICIARIES({ beneficiaries });
      expect(result.ok).toBe(true);
    });

    it('should preserve explicit deceased-child representation references during validation', () => {
      const beneficiary = {
        id: 9,
        name: 'Aarav Sharma',
        relation: 'Grandchild',
        relationshipCode: 'GRANDCHILD_REPRESENTING_DECEASED_CHILD',
        representsChildId: 'child-1'
      };
      const before = JSON.stringify(beneficiary);
      const result = STEP_GUARDS.BENEFICIARIES({
        beneficiaries: [beneficiary],
        familyStructure: {
          children: [{ id: 'child-1', name: 'Rohan Sharma', isDeceased: true }]
        }
      });
      expect(result.ok).toBe(true);
      expect(JSON.stringify(beneficiary)).toBe(before);
    });

    describe('Grandchild Representation & Relationship Consistency (REV1.3)', () => {
      const deceasedChildrenFamily = {
        children: [
          { id: 'child-1', name: 'Rohan Sharma', isDeceased: true, relationship: 'SON' },
          { id: 'child-2', name: 'Vikram Sharma', isDeceased: true, relationship: 'SON' },
          { id: 'child-living', name: 'Amit Sharma', isDeceased: false, relationship: 'SON' }
        ]
      };

      // 1. Grandchild with nonexistent child ID — reject.
      it('1. should reject Grandchild with nonexistent child ID', () => {
        const result = STEP_GUARDS.BENEFICIARIES({
          beneficiaries: [{
            id: 1,
            name: 'Aarav Sharma',
            relation: 'Grandchild',
            relationshipCode: 'GRANDCHILD_REPRESENTING_DECEASED_CHILD',
            representsChildId: 'nonexistent-child-id'
          }],
          familyStructure: deceasedChildrenFamily
        });
        expect(result.ok).toBe(false);
        expect(result.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_REPRESENTATION_INVALID);
        expect(result.meta.reason).toBe('REFERENCED_CHILD_NOT_FOUND');
      });

      // 2. Grandchild linked to a living child — reject.
      it('2. should reject Grandchild linked to a living child', () => {
        const result = STEP_GUARDS.BENEFICIARIES({
          beneficiaries: [{
            id: 1,
            name: 'Aarav Sharma',
            relation: 'Grandchild',
            relationshipCode: 'GRANDCHILD_REPRESENTING_DECEASED_CHILD',
            representsChildId: 'child-living'
          }],
          familyStructure: deceasedChildrenFamily
        });
        expect(result.ok).toBe(false);
        expect(result.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_REPRESENTATION_INVALID);
        expect(result.meta.reason).toBe('REFERENCED_CHILD_NOT_DECEASED');
      });

      // 3. Grandchild linked to an existing deceased child — accept.
      it('3. should accept Grandchild linked to an existing deceased child', () => {
        const result = STEP_GUARDS.BENEFICIARIES({
          beneficiaries: [{
            id: 1,
            name: 'Aarav Sharma',
            relation: 'Grandchild',
            relationshipCode: 'GRANDCHILD_REPRESENTING_DECEASED_CHILD',
            representsChildId: 'child-1'
          }],
          familyStructure: deceasedChildrenFamily
        });
        expect(result.ok).toBe(true);
      });

      // 4. Same-name grandchildren linked to two distinct deceased children — accept.
      it('4. should accept same-name grandchildren linked to two distinct deceased children', () => {
        const result = STEP_GUARDS.BENEFICIARIES({
          beneficiaries: [
            {
              id: 1,
              name: 'Aarav Sharma',
              relation: 'Grandchild',
              relationshipCode: 'GRANDCHILD_REPRESENTING_DECEASED_CHILD',
              representsChildId: 'child-1'
            },
            {
              id: 2,
              name: 'Aarav Sharma',
              relation: 'Grandchild',
              relationshipCode: 'GRANDCHILD_REPRESENTING_DECEASED_CHILD',
              representsChildId: 'child-2'
            }
          ],
          familyStructure: deceasedChildrenFamily
        });
        expect(result.ok).toBe(true);
      });

      // 5. Same-name grandchildren linked to the same deceased child — duplicate rejection.
      it('5. should reject same-name grandchildren linked to the same deceased child as duplicate', () => {
        const result = STEP_GUARDS.BENEFICIARIES({
          beneficiaries: [
            {
              id: 1,
              name: 'Aarav Sharma',
              relation: 'Grandchild',
              relationshipCode: 'GRANDCHILD_REPRESENTING_DECEASED_CHILD',
              representsChildId: 'child-1'
            },
            {
              id: 2,
              name: 'Aarav Sharma',
              relation: 'Grandchild',
              relationshipCode: 'GRANDCHILD_REPRESENTING_DECEASED_CHILD',
              representsChildId: 'child-1'
            }
          ],
          familyStructure: deceasedChildrenFamily
        });
        expect(result.ok).toBe(false);
        expect(result.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_DUPLICATE);
      });

      // 6. Son with Grandchild representation code — reject, even when only one beneficiary exists.
      it('6. should reject Son with Grandchild representation code even when only one beneficiary exists', () => {
        const result = STEP_GUARDS.BENEFICIARIES({
          beneficiaries: [{
            id: 1,
            name: 'Rahul Sharma',
            relation: 'Son',
            relationshipCode: 'GRANDCHILD_REPRESENTING_DECEASED_CHILD',
            representsChildId: 'child-1'
          }],
          familyStructure: deceasedChildrenFamily
        });
        expect(result.ok).toBe(false);
        expect(result.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_REPRESENTATION_INVALID);
        expect(result.meta.reason).toBe('REPRESENTATION_CODE_NOT_PERMITTED_FOR_RELATION');
      });

      // 7. Son with arbitrary representsChildId — reject.
      it('7. should reject Son with arbitrary representsChildId', () => {
        const result = STEP_GUARDS.BENEFICIARIES({
          beneficiaries: [{
            id: 1,
            name: 'Rahul Sharma',
            relation: 'Son',
            representsChildId: 'child-1'
          }],
          familyStructure: deceasedChildrenFamily
        });
        expect(result.ok).toBe(false);
        expect(result.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_REPRESENTATION_INVALID);
        expect(result.meta.reason).toBe('REPRESENTATION_ID_NOT_PERMITTED_FOR_RELATION');
      });

      // 8. Grandchild representation code without ID — reject.
      it('8. should reject Grandchild representation code without ID', () => {
        const result = STEP_GUARDS.BENEFICIARIES({
          beneficiaries: [{
            id: 1,
            name: 'Aarav Sharma',
            relation: 'Grandchild',
            relationshipCode: 'GRANDCHILD_REPRESENTING_DECEASED_CHILD'
          }],
          familyStructure: deceasedChildrenFamily
        });
        expect(result.ok).toBe(false);
        expect(result.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_REPRESENTATION_INVALID);
        expect(result.meta.reason).toBe('MISSING_REPRESENTATION_ID');
      });

      // 9. ID without the representation code — reject.
      it('9. should reject ID without the representation code', () => {
        const result = STEP_GUARDS.BENEFICIARIES({
          beneficiaries: [{
            id: 1,
            name: 'Aarav Sharma',
            relation: 'Grandchild',
            representsChildId: 'child-1'
          }],
          familyStructure: deceasedChildrenFamily
        });
        expect(result.ok).toBe(false);
        expect(result.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_REPRESENTATION_INVALID);
        expect(result.meta.reason).toBe('MISSING_REPRESENTATION_CODE');
      });
    });

    describe('REV1.4 Relationship and Code Consistency & Canonical State', () => {
      const deceasedChildrenFamily = {
        children: [
          { id: 'child-1', name: 'Rohan Sharma', isDeceased: true, relationship: 'SON' },
          { id: 'child-2', name: 'Vikram Sharma', isDeceased: true, relationship: 'SON' },
          { id: 'child-living', name: 'Amit Sharma', isDeceased: false, relationship: 'SON' }
        ]
      };
      it('should reject Grandchild with conflicting relationshipCode SON', () => {
        const result = STEP_GUARDS.BENEFICIARIES({
          beneficiaries: [{ id: 1, name: 'Aarav Sharma', relation: 'Grandchild', relationshipCode: 'SON' }]
        });
        expect(result.ok).toBe(false);
        expect(result.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_RELATION_INVALID);
        expect(result.meta.reason).toBe('RELATIONSHIP_CODE_MISMATCH');
      });

      it('should reject Grandchild with conflicting relationshipCode DAUGHTER', () => {
        const result = STEP_GUARDS.BENEFICIARIES({
          beneficiaries: [{ id: 1, name: 'Ananya Sharma', relation: 'Grandchild', relationshipCode: 'DAUGHTER' }]
        });
        expect(result.ok).toBe(false);
        expect(result.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_RELATION_INVALID);
        expect(result.meta.reason).toBe('RELATIONSHIP_CODE_MISMATCH');
      });

      it('should reject Daughter with conflicting relationshipCode SON', () => {
        const result = STEP_GUARDS.BENEFICIARIES({
          beneficiaries: [{ id: 1, name: 'Pooja Sharma', relation: 'Daughter', relationshipCode: 'SON' }]
        });
        expect(result.ok).toBe(false);
        expect(result.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_RELATION_INVALID);
        expect(result.meta.reason).toBe('RELATIONSHIP_CODE_MISMATCH');
      });

      it('should reject Son with conflicting relationshipCode DAUGHTER', () => {
        const result = STEP_GUARDS.BENEFICIARIES({
          beneficiaries: [{ id: 1, name: 'Rahul Sharma', relation: 'Son', relationshipCode: 'DAUGHTER' }]
        });
        expect(result.ok).toBe(false);
        expect(result.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_RELATION_INVALID);
        expect(result.meta.reason).toBe('RELATIONSHIP_CODE_MISMATCH');
      });

      it('should reject Spouse with conflicting relationshipCode DAUGHTER', () => {
        const result = STEP_GUARDS.BENEFICIARIES({
          beneficiaries: [{ id: 1, name: 'Priya Sharma', relation: 'Spouse', relationshipCode: 'DAUGHTER' }]
        });
        expect(result.ok).toBe(false);
        expect(result.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_RELATION_INVALID);
        expect(result.meta.reason).toBe('RELATIONSHIP_CODE_MISMATCH');
      });

      it('should accept Mother with valid matching relationshipCode PARENT', () => {
        const result = STEP_GUARDS.BENEFICIARIES({
          beneficiaries: [{ id: 1, name: 'Sunita Sharma', relation: 'Mother', relationshipCode: 'PARENT' }]
        });
        expect(result.ok).toBe(true);
      });

      it('should accept Grandchild with matching relationshipCode GRANDCHILD', () => {
        const result = STEP_GUARDS.BENEFICIARIES({
          beneficiaries: [{ id: 1, name: 'Aarav Sharma', relation: 'Grandchild', relationshipCode: 'GRANDCHILD' }]
        });
        expect(result.ok).toBe(true);
      });

      it('should accept valid deceased-child representation for Grandchild', () => {
        const result = STEP_GUARDS.BENEFICIARIES({
          beneficiaries: [{
            id: 1,
            name: 'Aarav Sharma',
            relation: 'Grandchild',
            relationshipCode: 'GRANDCHILD_REPRESENTING_DECEASED_CHILD',
            representsChildId: 'child-1'
          }],
          familyStructure: deceasedChildrenFamily
        });
        expect(result.ok).toBe(true);
      });

      it('should reject Grandchild with unknown relationshipCode', () => {
        const result = STEP_GUARDS.BENEFICIARIES({
          beneficiaries: [{ id: 1, name: 'Aarav Sharma', relation: 'Grandchild', relationshipCode: 'UNKNOWN' }]
        });
        expect(result.ok).toBe(false);
        expect(result.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_RELATION_INVALID);
        expect(result.meta.reason).toBe('RELATIONSHIP_CODE_MISMATCH');
      });

      it('should reject representation when child is only in domainState.children fallback (canonical familyStructure required)', () => {
        const result = STEP_GUARDS.BENEFICIARIES({
          beneficiaries: [{
            id: 1,
            name: 'Aarav Sharma',
            relation: 'Grandchild',
            relationshipCode: 'GRANDCHILD_REPRESENTING_DECEASED_CHILD',
            representsChildId: 'child-1'
          }],
          children: [{ id: 'child-1', name: 'Vikram Sharma', isDeceased: true }]
        });
        expect(result.ok).toBe(false);
        expect(result.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_REPRESENTATION_INVALID);
        expect(result.meta.reason).toBe('REFERENCED_CHILD_NOT_FOUND');
      });
    });

    describe('REV1.5 Unique Child Identity & Strict Representation ID Types', () => {
      const representationBeneficiary = (representsChildId = 'child-1') => ({
        id: 1,
        name: 'Aarav Sharma',
        relation: 'Grandchild',
        relationshipCode: 'GRANDCHILD_REPRESENTING_DECEASED_CHILD',
        representsChildId
      });

      it('should reject duplicate child IDs when both records are deceased', () => {
        const result = STEP_GUARDS.BENEFICIARIES({
          beneficiaries: [representationBeneficiary()],
          familyStructure: {
            children: [
              { id: 'child-1', name: 'Rohan Sharma', isDeceased: true },
              { id: 'child-1', name: 'Rohan Sharma Duplicate', isDeceased: true }
            ]
          }
        });
        expect(result.ok).toBe(false);
        expect(result.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_REPRESENTATION_INVALID);
        expect(result.meta.reason).toBe('DUPLICATE_FAMILY_CHILD_ID');
      });

      it('should reject duplicate child IDs when living record appears before deceased record', () => {
        const result = STEP_GUARDS.BENEFICIARIES({
          beneficiaries: [representationBeneficiary()],
          familyStructure: {
            children: [
              { id: 'child-1', name: 'Rohan Sharma', isDeceased: false },
              { id: 'child-1', name: 'Rohan Sharma Duplicate', isDeceased: true }
            ]
          }
        });
        expect(result.ok).toBe(false);
        expect(result.meta.reason).toBe('DUPLICATE_FAMILY_CHILD_ID');
      });

      it('should reject duplicate child IDs when deceased record appears before living record', () => {
        const result = STEP_GUARDS.BENEFICIARIES({
          beneficiaries: [representationBeneficiary()],
          familyStructure: {
            children: [
              { id: 'child-1', name: 'Rohan Sharma', isDeceased: true },
              { id: 'child-1', name: 'Rohan Sharma Duplicate', isDeceased: false }
            ]
          }
        });
        expect(result.ok).toBe(false);
        expect(result.meta.reason).toBe('DUPLICATE_FAMILY_CHILD_ID');
      });

      it('should reject duplicate child IDs even when the selected child is a different unique record', () => {
        const result = STEP_GUARDS.BENEFICIARIES({
          beneficiaries: [representationBeneficiary('child-unique')],
          familyStructure: {
            children: [
              { id: 'child-unique', name: 'Rohan Sharma', isDeceased: true },
              { id: 'child-duplicate', name: 'Amit Sharma', isDeceased: false },
              { id: 'child-duplicate', name: 'Amit Sharma Duplicate', isDeceased: true }
            ]
          }
        });
        expect(result.ok).toBe(false);
        expect(result.meta.reason).toBe('DUPLICATE_FAMILY_CHILD_ID');
      });

      it('should reject numeric representation IDs instead of coercing them to strings', () => {
        const result = STEP_GUARDS.BENEFICIARIES({
          beneficiaries: [representationBeneficiary(1)],
          familyStructure: { children: [{ id: 1, name: 'Rohan Sharma', isDeceased: true }] }
        });
        expect(result.ok).toBe(false);
        expect(result.code).toBe(GUARD_ERROR_CODES.BENEFICIARY_REPRESENTATION_INVALID);
        expect(result.meta.reason).toBe('REPRESENTATION_ID_MUST_BE_STRING');
      });

      it('should reject object representation IDs', () => {
        const result = STEP_GUARDS.BENEFICIARIES({
          beneficiaries: [representationBeneficiary({ id: 'child-1' })],
          familyStructure: { children: [{ id: 'child-1', name: 'Rohan Sharma', isDeceased: true }] }
        });
        expect(result.ok).toBe(false);
        expect(result.meta.reason).toBe('REPRESENTATION_ID_MUST_BE_STRING');
      });

      it('should reject array representation IDs', () => {
        const result = STEP_GUARDS.BENEFICIARIES({
          beneficiaries: [representationBeneficiary(['child-1'])],
          familyStructure: { children: [{ id: 'child-1', name: 'Rohan Sharma', isDeceased: true }] }
        });
        expect(result.ok).toBe(false);
        expect(result.meta.reason).toBe('REPRESENTATION_ID_MUST_BE_STRING');
      });

      it('should treat null representation ID as missing when representation code is present', () => {
        const result = STEP_GUARDS.BENEFICIARIES({
          beneficiaries: [representationBeneficiary(null)],
          familyStructure: { children: [{ id: 'child-1', name: 'Rohan Sharma', isDeceased: true }] }
        });
        expect(result.ok).toBe(false);
        expect(result.meta.reason).toBe('MISSING_REPRESENTATION_ID');
      });

      it('should accept a valid non-empty string representation ID when the child is unique and deceased', () => {
        const result = STEP_GUARDS.BENEFICIARIES({
          beneficiaries: [representationBeneficiary('child-1')],
          familyStructure: { children: [{ id: 'child-1', name: 'Rohan Sharma', isDeceased: true }] }
        });
        expect(result.ok).toBe(true);
      });
    });

    it('should allow the same name under different relationship categories', () => {
      const result = STEP_GUARDS.BENEFICIARIES({
        beneficiaries: [
          { id: 1, name: 'Rahul Sharma', relation: 'Son' },
          { id: 2, name: 'Rahul Sharma', relation: 'Grandchild' }
        ]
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
          {
            id: 2,
            type: 'Property / Land',
            details: {
              propType: 'Residential Flat / Apartment',
              locality: 'Banjara Hills',
              city: 'Hyderabad',
              surveyNo: 'Survey No. 42/A',
              titleDocType: 'REGISTERED_SALE_DEED',
              registrationNumber: 'DOC-2020-1234',
              subRegistrarOffice: 'SRO Banjara Hills',
              registrationDate: '2020-05-10'
            }
          }
        ]
      });
      expect(result.ok).toBe(true);
    });
  });

  describe('ALLOCATION Guard', () => {
    it('should reject allocation percentages that do not total 100%', () => {
      const result = STEP_GUARDS.ALLOCATION({
        beneficiaries: [{ id: 1 }, { id: 2 }],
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
        beneficiaries: [{ id: 1 }, { id: 2 }],
        assets: [
          {
            id: 1,
            type: 'Bank Account',
            allocations: [
              { beneficiaryId: 1, percentage: 60 },
              { beneficiaryId: 2, percentage: 40 }
            ]
          }
        ],
        residuary: {
          allocations: [
            { beneficiaryId: 1, percentage: 60 },
            { beneficiaryId: 2, percentage: 40 }
          ]
        }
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
        personal: { willExecutionDate: '2026-12-20' },
        executor: { name: 'Suresh Sharma', relation: 'Brother' },
        witnesses: [
          { name: 'Dr. Ashok Mehta', address: 'Hyderabad' },
          { name: 'Suresh Nambiar', address: 'Secunderabad' }
        ]
      });
      expect(result.ok).toBe(true);
    });

    it('should pass when executor is omitted (optional) and declaration is accepted', () => {
      const result = STEP_GUARDS.EXECUTOR({
        declarationAccepted: true,
        personal: { willExecutionDate: '2026-12-20' },
        witnesses: [
          { name: 'Dr. Ashok Mehta', address: 'Hyderabad' },
          { name: 'Suresh Nambiar', address: 'Secunderabad' }
        ]
      });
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
