import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { detectGoaDamanDiuSignals } from '../../js/legal/roiSelfDeclaration.js';

const require = createRequire(import.meta.url);
const { auditOldPaidOrders } = require('../../scripts/auditOldPaidOrdersJurisdiction.cjs');

describe('Old paid orders audit (Feature E legacy + Timestamp sort) & Wanakbara spelling', () => {
  it('detects legacy PAID orders missing issuedVersionKeys and sorts Firestore Timestamp createdAt accurately without PII', async () => {
    const orders = [
      {
        id: 'ORD_LEGACY_COUNT',
        uid: 'usr-legacy-1',
        willId: 'will-ts-1',
        orderId: 'ORD_LEGACY_COUNT',
        status: 'PAID',
        currency: 'INR',
        expectedAmount: 299,
        amount: 299,
        amount_paid: 299,
        cashfreeOrderId: 'ORD_LEGACY_COUNT',
        cashfreeCustomerId: 'usr-legacy-1',
        paidAt: '2026-10-01T00:00:00.000Z',
        verifiedAt: '2026-10-01T00:00:05.000Z',
        customerName: 'Secret Legacy Customer'
        // issuedVersionKeys intentionally omitted -> legacy version-counting order
      },
      {
        id: 'ORD_NEW_COUNT',
        uid: 'usr-new-2',
        willId: 'will-ts-1',
        orderId: 'ORD_NEW_COUNT',
        status: 'PAID',
        currency: 'INR',
        expectedAmount: 299,
        amount: 299,
        amount_paid: 299,
        cashfreeOrderId: 'ORD_NEW_COUNT',
        cashfreeCustomerId: 'usr-new-2',
        paidAt: '2026-12-29T00:00:00.000Z',
        verifiedAt: '2026-12-29T00:00:05.000Z',
        issuedVersionKeys: ['k1']
      }
    ];

    const fakeDb = {
      collection(name) {
        if (name === 'orders') {
          return {
            where: () => ({
              get: async () => ({
                docs: orders.map((d) => ({ id: d.id, data: () => d }))
              })
            })
          };
        }
        if (name === 'wills') {
          return {
            doc: () => ({
              get: async () => ({ exists: true, data: () => ({ userId: 'usr-legacy-1', personal: {} }) }),
              collection: () => ({
                get: async () => ({
                  docs: [
                    // Older Timestamp comes FIRST, newer Timestamp comes SECOND; both stringify to "[object Object]"
                    {
                      id: 'eval-old',
                      data: () => ({
                        evaluationId: 'eval-old',
                        jurisdictionStatus: 'GOA_STATUS_UNDETERMINED',
                        createdAt: { _seconds: 1700000000, _nanoseconds: 0 }
                      })
                    },
                    {
                      id: 'eval-new',
                      data: () => ({
                        evaluationId: 'eval-new',
                        jurisdictionStatus: 'GOA_NOT_APPLICABLE',
                        createdAt: { _seconds: 1798000000, _nanoseconds: 0 }
                      })
                    }
                  ]
                })
              })
            })
          };
        }
        throw new Error(`Unexpected write/collection: ${name}`);
      }
    };

    const report = await auditOldPaidOrders(fakeDb);
    expect(report.readOnly).toBe(true);
    expect(report.totalPaidOrders).toBe(2);
    expect(report.legacyVersionCountingCount).toBe(1);
    expect(Array.isArray(report.legacyVersionCountingOrderHashes)).toBe(true);
    expect(report.legacyVersionCountingOrderHashes.length).toBe(1);
    // Latest eval is eval-new (GOA_NOT_APPLICABLE), NOT eval-old (GOA_STATUS_UNDETERMINED)
    expect(report.jurisdictionBreakdown.GOA_NOT_APPLICABLE).toBe(2);
    expect(report.jurisdictionBreakdown.GOA_STATUS_UNDETERMINED).toBe(0);
    expect(JSON.stringify(report)).not.toContain('Secret Legacy Customer');
    expect(JSON.stringify(report)).not.toContain('ORD_LEGACY_COUNT');
    expect(JSON.stringify(report)).not.toContain('usr-legacy-1');
  });

  it('catches Wanakbara (official India Post W-spelling of Vanakbara, Diu)', () => {
    const base = { dob: '1980-01-01', addressCity: 'Hyderabad', addressState: 'Telangana', addressPincode: '500001' };
    expect(detectGoaDamanDiuSignals({ ...base, pob: 'Wanakbara' }, { personal: { ...base, pob: 'Wanakbara' }, assets: [] }).detected).toBe(true);
    expect(detectGoaDamanDiuSignals({ ...base, pob: 'Hyderabad' }, { personal: { ...base, pob: 'Hyderabad' }, assets: [{ desc: 'House near Wanakbara jetty' }] }).detected).toBe(true);
  });
});
