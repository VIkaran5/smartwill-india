'use strict';

const { z } = require('zod');

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

/**
 * Reject unsafe object graphs before Zod traverses them. Request bodies are
 * normally JSON values, but this guard also protects direct/test callers.
 * Cycles, accessors and excessive nesting are rejected rather than skipped.
 */
function assertNoPrototypePollution(value, depth = 0, ancestors = new WeakSet()) {
  if (value === null || typeof value !== 'object') return;
  if (depth > 20) throw new Error('ERR_WILL_DATA_MAX_DEPTH_EXCEEDED');
  if (ancestors.has(value)) throw new Error('ERR_CIRCULAR_WILL_DATA');

  ancestors.add(value);
  for (const key of Object.getOwnPropertyNames(value)) {
    if (DANGEROUS_KEYS.has(key)) {
      throw new Error(`ERR_PROTOTYPE_POLLUTION_DETECTED: Forbidden key "${key}"`);
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.prototype.hasOwnProperty.call(descriptor, 'value')) {
      throw new Error('ERR_WILL_DATA_ACCESSOR_PROPERTY');
    }
    assertNoPrototypePollution(descriptor.value, depth + 1, ancestors);
  }
  ancestors.delete(value);
}

const recordSchema = z.record(z.string(), z.unknown());

const expenseCategoryEnum = z.enum([
  'HIGHER_STUDIES',
  'SETTLEMENT_IN_LIFE',
  'PAYMENT_OF_DEBTS',
  'ORDINARY_MAINTENANCE_EDUCATION',
  'EXPENSE_FOR_PARENT',
  'REMUNERATORY',
  'PARENTAL_EMBEZZLEMENT_COMPENSATION',
  'OTHER'
]);

function isRealIsoDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

const TITLE_DOCUMENT_TYPES = new Set([
  'REGISTERED_SALE_DEED',
  'REGISTERED_PARTITION_DEED',
  'FINAL_INVENTORY_DECREE',
  'GOVERNMENT_GRANT',
  'REGISTERED_GIFT_DEED'
]);

const optionalCleanText = (max) => z.string().max(max).refine(
  value => !CONTROL_CHARACTERS.test(value),
  { message: 'Control characters are not permitted.' }
).optional();

const collationItemSchema = z.object({
  collationId: z.string().min(1).max(100),
  beneficiaryId: z.string().min(1).max(100),
  entryType: z.literal('EXPENSE_ADVANCEMENT'),
  expenseCategory: expenseCategoryEnum,
  amount: z.number().finite().positive(),
  currency: z.literal('INR').default('INR'),
  incurredDate: z.string().refine(isRealIsoDate, 'Must be a valid YYYY-MM-DD date.'),
  description: optionalCleanText(500),
  evidenceReference: z.string().max(200).optional(),
  dispensationDeclared: z.boolean().optional(),
  dispensationEvidenceReference: z.string().max(200).optional()
}).strict();

const childRecordSchema = z.object({
  id: z.union([z.string().min(1), z.number().finite()]).transform(value => String(value)),
  name: z.string().min(1).max(200),
  isDeceased: z.boolean().default(false),
  relationship: z.enum(['SON', 'DAUGHTER']).optional(),
  dateOfDeath: z.string().optional()
}).passthrough();

const beneficiaryRecordSchema = z.object({
  id: z.union([z.string().min(1), z.number().finite()]).transform(value => String(value)).optional(),
  name: z.string().min(1).max(200),
  relationship: z.string().optional(),
  relationshipCode: z.enum([
    'SON',
    'DAUGHTER',
    'GRANDCHILD_REPRESENTING_DECEASED_CHILD',
    'GRANDCHILD',
    'SPOUSE',
    'BROTHER',
    'SISTER',
    'PARENT',
    'OTHER'
  ]).optional(),
  representsChildId: z.union([z.string().min(1), z.number().finite()])
    .transform(value => String(value)).nullable().optional(),
  share: z.number().min(0).max(100).optional(),
  guardian: z.union([z.string().min(1).max(200), z.null()]).optional()
}).passthrough();

const spouseDetailsSchema = recordSchema.refine(
  value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null),
  { message: 'spouseDetails must be a plain object.' }
);

const residuaryAllocationItemSchema = z.object({
  beneficiaryId: z.union([z.string().min(1).max(100), z.number().finite()]).transform(value => String(value)),
  percentage: z.number().finite()
}).strict();

// Shape-only schema (Change B): totals, whole-number 1-100, duplicates, and
// beneficiary existence are enforced in executionReadinessValidator so old or
// partial drafts are not rejected with HTTP 400 at ingress. Uses .passthrough()
// so legacy fields (e.g. residuary.beneficiaries) on stored Wills stay accepted.
const residuarySchema = z.object({
  allocations: z.array(residuaryAllocationItemSchema).max(100).optional()
}).passthrough();

const trusteesSchema = z.object({
  primaryName: optionalCleanText(200),
  alternateName: optionalCleanText(200)
}).strict();

const roiAnswerEnum = z.enum(['NO', 'YES', 'UNSURE']);

const roiSelfDeclarationSchema = z.object({
  version: optionalCleanText(64),
  textVersion: optionalCleanText(64),
  language: z.enum(['en', 'te', 'hi']).optional(),
  localizedTextHash: optionalCleanText(128),
  acknowledged: z.boolean().optional(),
  contextFingerprint: optionalCleanText(128),
  declarationText: optionalCleanText(2000),
  answers: z.record(z.string().max(64), roiAnswerEnum).optional()
}).passthrough();

const willDataPayloadSchema = z.object({
  personal: recordSchema.optional(),
  familyStructure: z.object({
    maritalStatus: z.string().optional(),
    spouseDetails: spouseDetailsSchema.optional(),
    spouseAge: z.number().int().min(18).max(120).optional(),
    children: z.array(childRecordSchema).optional()
  }).passthrough().optional(),
  matrimonial: recordSchema.optional(),
  assetInventoryDeclaration: recordSchema.optional(),
  assets: z.array(recordSchema).optional(),
  debts: z.array(recordSchema).optional(),
  hasNoEnforceableDebtsDeclared: z.boolean().nullable().optional(),
  lifetimeGifts: z.array(recordSchema).optional(),
  hasNoLifetimeGiftsDeclared: z.boolean().nullable().optional(),
  collations: z.array(collationItemSchema).optional(),
  hasNoCollationsDeclared: z.boolean().nullable().optional(),
  beneficiaries: z.array(beneficiaryRecordSchema).optional(),
  residuary: residuarySchema.optional(),
  trustees: trusteesSchema.optional(),
  executor: recordSchema.optional(),
  witnesses: z.array(recordSchema).optional(),
  currentStep: z.union([z.number(), z.string()]).optional(),
  schemaVersion: z.number().optional(),
  notes: z.string().max(2000).optional()
}).superRefine((data, ctx) => {
  // Cross-field declaration invariants are checked at the API boundary as well
  // as in downstream calculation/PDF consumers. Partial ingress updates remain
  // valid when the paired array is omitted; the merged authoritative snapshot
  // is checked again before execution readiness.
  const debts = data.debts || [];
  if (data.debts !== undefined && data.hasNoEnforceableDebtsDeclared === true && debts.length > 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Cannot declare no enforceable debts when debt records exist.',
      path: ['hasNoEnforceableDebtsDeclared']
    });
  }
  if (data.debts !== undefined && data.hasNoEnforceableDebtsDeclared === false && debts.length === 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'A positive enforceable-debt declaration requires at least one debt record.',
      path: ['hasNoEnforceableDebtsDeclared']
    });
  }
  for (let index = 0; index < debts.length; index += 1) {
    const debt = debts[index] || {};
    if (typeof debt.description !== 'string' || debt.description.trim() === '') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Debt description must be a non-empty string.',
        path: ['debts', index, 'description']
      });
    }
    if (typeof debt.amount !== 'number' || !Number.isFinite(debt.amount) || debt.amount <= 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Debt amount must be a positive finite number.',
        path: ['debts', index, 'amount']
      });
    }
  }

  const gifts = data.lifetimeGifts || [];
  if (data.lifetimeGifts !== undefined && data.hasNoLifetimeGiftsDeclared === true && gifts.length > 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Cannot declare no lifetime gifts when gift records exist.',
      path: ['hasNoLifetimeGiftsDeclared']
    });
  }
  if (data.lifetimeGifts !== undefined && data.hasNoLifetimeGiftsDeclared === false && gifts.length === 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'A positive lifetime-gift declaration requires at least one gift record.',
      path: ['hasNoLifetimeGiftsDeclared']
    });
  }

  const collations = data.collations || [];

  if (data.collations !== undefined && data.hasNoCollationsDeclared === true && collations.length > 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Cannot declare no collations when collation records exist.',
      path: ['hasNoCollationsDeclared']
    });
  }
  if (data.collations !== undefined && data.hasNoCollationsDeclared === false && collations.length === 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'A positive collation declaration requires at least one collation record.',
      path: ['hasNoCollationsDeclared']
    });
  }

  const collationIds = new Set();
  const beneficiaryIds = new Set();
  const childIds = new Set();

  for (let index = 0; index < (data.beneficiaries || []).length; index += 1) {
    const beneficiary = data.beneficiaries[index];
    const rawId = beneficiary.id ?? beneficiary.beneficiaryId;
    if (rawId !== undefined && rawId !== null && String(rawId) !== '') {
      const id = String(rawId);
      if (beneficiaryIds.has(id)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Duplicate beneficiary id "${id}".`, path: ['beneficiaries', index, 'id'] });
      }
      beneficiaryIds.add(id);
    }
  }

  const children = data.familyStructure?.children || [];
  for (let index = 0; index < children.length; index += 1) {
    const child = children[index];
    const id = String(child.id);
    if (childIds.has(id)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Duplicate child id "${id}".`, path: ['familyStructure', 'children', index, 'id'] });
    }
    childIds.add(id);
  }

  const hasCompleteReferenceContext = Array.isArray(data.beneficiaries) &&
    Array.isArray(data.familyStructure?.children);

  for (let index = 0; index < collations.length; index += 1) {
    const collation = collations[index];
    if (collationIds.has(collation.collationId)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Duplicate collationId "${collation.collationId}".`, path: ['collations', index, 'collationId'] });
    }
    collationIds.add(collation.collationId);

    if (hasCompleteReferenceContext && !beneficiaryIds.has(collation.beneficiaryId) && !childIds.has(collation.beneficiaryId)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `beneficiaryId "${collation.beneficiaryId}" must resolve to a beneficiary or child record.`,
        path: ['collations', index, 'beneficiaryId']
      });
    }
  }

  const childMap = new Map(children.map(child => [String(child.id), child]));
  for (let index = 0; index < (data.beneficiaries || []).length; index += 1) {
    const beneficiary = data.beneficiaries[index];
    if (beneficiary.relationshipCode !== 'GRANDCHILD_REPRESENTING_DECEASED_CHILD') continue;

    if (!beneficiary.representsChildId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Beneficiary "${beneficiary.name}" representing a deceased child must provide representsChildId.`,
        path: ['beneficiaries', index, 'representsChildId']
      });
      continue;
    }

    const representedChild = childMap.get(String(beneficiary.representsChildId));
    if (!representedChild) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `representsChildId "${beneficiary.representsChildId}" does not exist in familyStructure.children.`,
        path: ['beneficiaries', index, 'representsChildId']
      });
    } else if (representedChild.isDeceased !== true) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Represented child "${representedChild.name}" must be marked deceased.`,
        path: ['beneficiaries', index, 'representsChildId']
      });
    }
  }

  for (let index = 0; index < (data.assets || []).length; index += 1) {
    const asset = data.assets[index] || {};
    const details = asset.details || {};
    if (asset.ownershipPercentage !== undefined &&
        (typeof asset.ownershipPercentage !== 'number' || !Number.isFinite(asset.ownershipPercentage) || asset.ownershipPercentage < 0 || asset.ownershipPercentage > 100)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'ownershipPercentage must be a finite number from 0 to 100.', path: ['assets', index, 'ownershipPercentage'] });
    }
    for (const [containerName, container] of [['details', details], ['asset', asset]]) {
      for (const field of ['titleDocType', 'registrationNumber', 'subRegistrarOffice', 'registrationDate', 'surveyNo']) {
        if (container[field] !== undefined && typeof container[field] !== 'string') {
          const path = containerName === 'details'
            ? ['assets', index, 'details', field]
            : ['assets', index, field];
          ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${field} must be a string.`, path });
        }
      }
      if (container.titleDocType !== undefined && !TITLE_DOCUMENT_TYPES.has(container.titleDocType)) {
        const path = containerName === 'details'
          ? ['assets', index, 'details', 'titleDocType']
          : ['assets', index, 'titleDocType'];
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Unsupported titleDocType.', path });
      }
      if (container.registrationDate !== undefined && container.registrationDate !== '' && !isRealIsoDate(container.registrationDate)) {
        const path = containerName === 'details'
          ? ['assets', index, 'details', 'registrationDate']
          : ['assets', index, 'registrationDate'];
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'registrationDate must be a real YYYY-MM-DD date.', path });
      }
    }
  }

  if (data.personal && Object.prototype.hasOwnProperty.call(data.personal, 'roiSelfDeclaration')) {
    const rawRoiDecl = data.personal.roiSelfDeclaration;
    if (rawRoiDecl !== null && rawRoiDecl !== undefined) {
      const roiParsed = roiSelfDeclarationSchema.safeParse(rawRoiDecl);
      if (!roiParsed.success) {
        for (const issue of roiParsed.error.issues) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: issue.message,
            path: ['personal', 'roiSelfDeclaration', ...(issue.path || [])]
          });
        }
      }
    }
  }
});

function validateWillDataPayload(data, options = {}) {
  assertNoPrototypePollution(data);
  const parsed = willDataPayloadSchema.parse(data);
  if (options.applyDefaults !== false && parsed.collations === undefined) parsed.collations = [];
  return parsed;
}

module.exports = {
  willDataPayloadSchema,
  collationItemSchema,
  childRecordSchema,
  beneficiaryRecordSchema,
  expenseCategoryEnum,
  validateWillDataPayload,
  assertNoPrototypePollution
};
