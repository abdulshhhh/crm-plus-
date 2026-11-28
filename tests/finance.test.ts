import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import {
  calculateCalendarDaysAfter,
  calculateContractTotals,
  calculateMilestoneSchedule,
  DEMO_BILLING_ALLOCATION_DISCLAIMER,
  parseTaxModeInput,
  roundCurrency,
} from '../backend/src/modules/finance/financialCalculator';
import { aggregateFinancialReport } from '../backend/src/modules/finance/financialReportService';

describe('Financial calculation module', () => {
  it('computes AED 120,000 + 5% VAT = AED 126,000 and 50/30/20 milestones exactly', () => {
    const goLiveDate = new Date('2026-03-01T00:00:00.000Z');

    const schedule = calculateMilestoneSchedule({
      subtotalAmount: '120000',
      vatRate: '5',
      goLiveDate,
      milestones: [
        { milestoneType: 'SIGNING', percentage: '50' },
        { milestoneType: 'GO_LIVE', percentage: '30', dueDaysAfterGoLive: 0 },
        { milestoneType: 'FINAL', percentage: '20', dueDaysAfterGoLive: 90 },
      ],
    });

    expect(schedule.contract.subtotalAmount.toFixed(2)).toBe('120000.00');
    expect(schedule.contract.vatRate.toFixed(2)).toBe('5.00');
    expect(schedule.contract.vatAmount.toFixed(2)).toBe('6000.00');
    expect(schedule.contract.totalAmount.toFixed(2)).toBe('126000.00');

    expect(schedule.milestones).toHaveLength(3);

    // Signing 50%: AED 63,000 including VAT
    expect(schedule.milestones[0].subtotalAmount.toFixed(2)).toBe('60000.00');
    expect(schedule.milestones[0].taxAmount.toFixed(2)).toBe('3000.00');
    expect(schedule.milestones[0].amount.toFixed(2)).toBe('63000.00');
    expect(schedule.milestones[0].dueDate).toBeNull();

    // Go-live 30%: AED 37,800 including VAT
    expect(schedule.milestones[1].subtotalAmount.toFixed(2)).toBe('36000.00');
    expect(schedule.milestones[1].taxAmount.toFixed(2)).toBe('1800.00');
    expect(schedule.milestones[1].amount.toFixed(2)).toBe('37800.00');
    expect(schedule.milestones[1].dueDate?.toISOString()).toBe('2026-03-01T00:00:00.000Z');

    // Final 20%: AED 25,200 including VAT, due 90 calendar days after go-live
    expect(schedule.milestones[2].subtotalAmount.toFixed(2)).toBe('24000.00');
    expect(schedule.milestones[2].taxAmount.toFixed(2)).toBe('1200.00');
    expect(schedule.milestones[2].amount.toFixed(2)).toBe('25200.00');
    expect(schedule.milestones[2].dueDaysAfterGoLive).toBe(90);
    expect(schedule.milestones[2].dueDate?.toISOString()).toBe('2026-05-30T00:00:00.000Z');

    const sumSubtotal = schedule.milestones.reduce(
      (acc, m) => acc.add(m.subtotalAmount),
      new Prisma.Decimal('0')
    );
    const sumTax = schedule.milestones.reduce(
      (acc, m) => acc.add(m.taxAmount),
      new Prisma.Decimal('0')
    );
    const sumTotal = schedule.milestones.reduce(
      (acc, m) => acc.add(m.amount),
      new Prisma.Decimal('0')
    );

    expect(sumSubtotal.equals(schedule.contract.subtotalAmount)).toBe(true);
    expect(sumTax.equals(schedule.contract.vatAmount)).toBe(true);
    expect(sumTotal.equals(schedule.contract.totalAmount)).toBe(true);
  });

  it('reconciles rounding edge cases so milestone allocations always sum strictly to contract total', () => {
    // 100.00 subtotal + 5% VAT = 105.00 total split 33.33% / 33.33% / 33.34%
    const schedule = calculateMilestoneSchedule({
      subtotalAmount: '100.00',
      vatRate: '5.00',
      milestones: [
        { milestoneType: 'SIGNING', percentage: '33.33' },
        { milestoneType: 'GO_LIVE', percentage: '33.33' },
        { milestoneType: 'FINAL', percentage: '33.34' },
      ],
    });

    // 105.00 * 33.33% = 34.9965 -> 35.00; 105.00 - 70.00 = 35.00
    // 100.00 * 33.33% = 33.33; 100.00 - 66.66 = 33.34
    expect(schedule.milestones[0].subtotalAmount.toFixed(2)).toBe('33.33');
    expect(schedule.milestones[1].subtotalAmount.toFixed(2)).toBe('33.33');
    expect(schedule.milestones[2].subtotalAmount.toFixed(2)).toBe('33.34');

    for (const milestone of schedule.milestones) {
      expect(milestone.subtotalAmount.add(milestone.taxAmount).equals(milestone.amount)).toBe(true);
    }

    const sumSubtotal = schedule.milestones.reduce(
      (acc, m) => acc.add(m.subtotalAmount),
      new Prisma.Decimal('0')
    );
    const sumTax = schedule.milestones.reduce(
      (acc, m) => acc.add(m.taxAmount),
      new Prisma.Decimal('0')
    );
    const sumTotal = schedule.milestones.reduce(
      (acc, m) => acc.add(m.amount),
      new Prisma.Decimal('0')
    );

    expect(sumSubtotal.toFixed(2)).toBe('100.00');
    expect(sumTax.toFixed(2)).toBe('5.00');
    expect(sumTotal.toFixed(2)).toBe('105.00');

    // Classic 3-way uneven penny split on 10.01 total (0% VAT) -> 5.01 + 5.00 = 10.01 (never 10.02)
    const oddPenny = calculateMilestoneSchedule({
      subtotalAmount: '10.01',
      vatRate: '0',
      milestones: [
        { milestoneType: 'SIGNING', percentage: '50' },
        { milestoneType: 'FINAL', percentage: '50' },
      ],
    });
    expect(oddPenny.milestones[0].amount.toFixed(2)).toBe('5.01');
    expect(oddPenny.milestones[1].amount.toFixed(2)).toBe('5.00');
    expect(
      oddPenny.milestones[0].amount.add(oddPenny.milestones[1].amount).toFixed(2)
    ).toBe('10.01');
  });

  it('rounds currency half-up to 2 decimal places without floating-point errors', () => {
    expect(roundCurrency(new Prisma.Decimal('10.005')).toFixed(2)).toBe('10.01');
    expect(roundCurrency(new Prisma.Decimal('10.004')).toFixed(2)).toBe('10.00');

    // Classic JS float failure (0.1 + 0.2 = 0.30000000000000004) handled cleanly via Decimal
    const totals = calculateContractTotals('0.30', '5');
    expect(totals.vatAmount.toFixed(2)).toBe('0.02');
    expect(totals.totalAmount.toFixed(2)).toBe('0.32');
  });

  it('computes exact calendar days across leap and non-leap years', () => {
    const nonLeap = calculateCalendarDaysAfter(new Date('2026-01-15T00:00:00.000Z'), 90);
    expect(nonLeap.toISOString()).toBe('2026-04-15T00:00:00.000Z');

    const leap = calculateCalendarDaysAfter(new Date('2024-01-15T00:00:00.000Z'), 90);
    expect(leap.toISOString()).toBe('2024-04-14T00:00:00.000Z');
  });

  it('rejects milestone schedules whose percentages do not sum to 100%', () => {
    expect(() =>
      calculateMilestoneSchedule({
        subtotalAmount: '120000',
        milestones: [
          { milestoneType: 'SIGNING', percentage: '50' },
          { milestoneType: 'GO_LIVE', percentage: '30' },
        ],
      })
    ).toThrow(/100\.00/);
  });

  it('computes DEMO_SIMULATED_VAT cleanly without classifying simulated charge as statutory tax', () => {
    const goLiveDate = new Date('2026-12-15T00:00:00.000Z');
    const schedule = calculateMilestoneSchedule({
      subtotalAmount: '120000',
      vatRate: '5.00',
      taxMode: 'DEMO_SIMULATED_VAT',
      goLiveDate,
      milestones: [
        { milestoneType: 'SIGNING', percentage: '50' },
        { milestoneType: 'GO_LIVE', percentage: '30', dueDaysAfterGoLive: 0 },
        { milestoneType: 'FINAL', percentage: '20', dueDaysAfterGoLive: 90 },
      ],
    });

    expect(schedule.taxMode).toBe('DEMO_SIMULATED_VAT');
    expect(schedule.contract.subtotalAmount.toFixed(2)).toBe('120000.00');
    expect(schedule.contract.vatRate.toFixed(2)).toBe('0.00');
    expect(schedule.contract.vatAmount.toFixed(2)).toBe('0.00');
    expect(schedule.contract.simulatedVatRate.toFixed(2)).toBe('5.00');
    expect(schedule.contract.simulatedVatAmount.toFixed(2)).toBe('6000.00');
    expect(schedule.contract.totalAmount.toFixed(2)).toBe('126000.00');
    expect(schedule.allocationDisclaimer).toBe(DEMO_BILLING_ALLOCATION_DISCLAIMER);

    // 50% Signing = 63,000 (60k contract + 3k simulated, 0 statutory VAT)
    expect(schedule.milestones[0].subtotalAmount.toFixed(2)).toBe('60000.00');
    expect(schedule.milestones[0].taxAmount.toFixed(2)).toBe('0.00');
    expect(schedule.milestones[0].simulatedVatAmount.toFixed(2)).toBe('3000.00');
    expect(schedule.milestones[0].amount.toFixed(2)).toBe('63000.00');

    // 30% Go-live = 37,800 (36k contract + 1.8k simulated, 0 statutory VAT)
    expect(schedule.milestones[1].subtotalAmount.toFixed(2)).toBe('36000.00');
    expect(schedule.milestones[1].taxAmount.toFixed(2)).toBe('0.00');
    expect(schedule.milestones[1].simulatedVatAmount.toFixed(2)).toBe('1800.00');
    expect(schedule.milestones[1].amount.toFixed(2)).toBe('37800.00');

    // 20% 90d after Go-live = 25,200 (24k contract + 1.2k simulated, 0 statutory VAT)
    expect(schedule.milestones[2].subtotalAmount.toFixed(2)).toBe('24000.00');
    expect(schedule.milestones[2].taxAmount.toFixed(2)).toBe('0.00');
    expect(schedule.milestones[2].simulatedVatAmount.toFixed(2)).toBe('1200.00');
    expect(schedule.milestones[2].amount.toFixed(2)).toBe('25200.00');

    // Application financial report keeps simulated charge strictly separate from actual tax
    const report = aggregateFinancialReport(
      [
        {
          crmDealId: '8626000000268001',
          title: 'Complyance ERP Implementation — Demo',
          taxMode: 'DEMO_SIMULATED_VAT',
          currency: 'AED',
          dealValue: schedule.contract.subtotalAmount,
          vatAmount: schedule.contract.vatAmount,
          simulatedVatAmount: schedule.contract.simulatedVatAmount,
          totalAmount: schedule.contract.totalAmount,
          integrationStatus: 'SYNCED',
        },
      ],
      'DEMO_SIMULATED_VAT'
    );

    expect(report.totals.contractSubtotalAmount).toBe('120000.00');
    expect(report.totals.actualTaxAmount).toBe('0.00');
    expect(report.totals.simulatedVatAmount).toBe('6000.00');
    expect(report.totals.grossTotalAmount).toBe('126000.00');
    expect(report.containsSimulatedTaxCharges).toBe(true);
    expect(report.disclosure).toBe(DEMO_BILLING_ALLOCATION_DISCLAIMER);

    // Safe defaults & invalid config protection
    expect(parseTaxModeInput(undefined)).toBe('NATIVE_UAE_VAT');
    expect(parseTaxModeInput('')).toBe('NATIVE_UAE_VAT');
    expect(parseTaxModeInput('NATIVE')).toBe('NATIVE_UAE_VAT');
    expect(parseTaxModeInput('SIMULATED')).toBe('DEMO_SIMULATED_VAT');
    expect(() => parseTaxModeInput('FAKE_MODE')).toThrow(/Unsupported tax mode/);
  });
});
