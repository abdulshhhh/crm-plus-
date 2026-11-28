import { Prisma, type TaxMode } from '@prisma/client';
import { env } from '../../config/env';
import { prisma } from '../../lib/prisma';
import {
  DEMO_BILLING_ALLOCATION_DISCLAIMER,
  type TaxModeValue,
} from './financialCalculator';

export interface FinancialReportDealRow {
  crmDealId: string;
  title: string;
  taxMode: TaxMode | TaxModeValue;
  currency: string;
  contractSubtotalAmount: string;
  actualTaxAmount: string;
  simulatedVatAmount: string;
  grossTotalAmount: string;
  integrationStatus: string;
  zohoSalesOrderId: string | null;
  milestones: Array<{
    sequenceOrder: number;
    milestoneType: string;
    percentage: string;
    contractSubtotalAmount: string;
    actualTaxAmount: string;
    simulatedVatAmount: string;
    grossAmount: string;
    dueDate: string | null;
  }>;
}

export interface FinancialReportSummary {
  configuredTaxMode: TaxModeValue;
  currency: string;
  totals: {
    contractSubtotalAmount: string;
    actualTaxAmount: string;
    simulatedVatAmount: string;
    grossTotalAmount: string;
  };
  containsSimulatedTaxCharges: boolean;
  disclosure: string | null;
  deals: FinancialReportDealRow[];
}

export function aggregateFinancialReport(
  dealsInput: Array<{
    crmDealId: string;
    title: string;
    taxMode: TaxMode | TaxModeValue;
    currency: string;
    dealValue: Prisma.Decimal | string;
    vatAmount: Prisma.Decimal | string;
    simulatedVatAmount: Prisma.Decimal | string;
    totalAmount: Prisma.Decimal | string;
    integrationStatus: string;
    salesOrders?: Array<{ zohoSalesOrderId: string | null }>;
    milestones?: Array<{
      sequenceOrder: number;
      milestoneType: string;
      percentage: Prisma.Decimal | string;
      subtotalAmount: Prisma.Decimal | string;
      taxAmount: Prisma.Decimal | string;
      simulatedVatAmount: Prisma.Decimal | string;
      amount: Prisma.Decimal | string;
      taxMode: TaxMode | TaxModeValue;
      dueDate: Date | null;
    }>;
  }>,
  configuredTaxMode: TaxModeValue = env.DEMO_TAX_MODE
): FinancialReportSummary {
  let contractSubtotal = new Prisma.Decimal('0.00');
  let actualTax = new Prisma.Decimal('0.00');
  let simulatedVat = new Prisma.Decimal('0.00');
  let grossTotal = new Prisma.Decimal('0.00');
  let containsSimulatedTaxCharges = false;

  const deals: FinancialReportDealRow[] = dealsInput.map((deal) => {
    const subtotal = new Prisma.Decimal(deal.dealValue);
    // Strict accounting separation: simulated mode NEVER contributes to actualTaxAmount
    const rawVat = new Prisma.Decimal(deal.vatAmount);
    const actual = deal.taxMode === 'NATIVE_UAE_VAT' ? rawVat : new Prisma.Decimal('0.00');
    const simulated =
      deal.taxMode === 'DEMO_SIMULATED_VAT'
        ? new Prisma.Decimal(deal.simulatedVatAmount)
        : new Prisma.Decimal('0.00');
    const total = new Prisma.Decimal(deal.totalAmount);

    if (simulated.gt(0) || deal.taxMode === 'DEMO_SIMULATED_VAT') {
      containsSimulatedTaxCharges = true;
    }

    contractSubtotal = contractSubtotal.add(subtotal);
    actualTax = actualTax.add(actual);
    simulatedVat = simulatedVat.add(simulated);
    grossTotal = grossTotal.add(total);

    return {
      crmDealId: deal.crmDealId,
      title: deal.title,
      taxMode: deal.taxMode,
      currency: deal.currency,
      contractSubtotalAmount: subtotal.toFixed(2),
      actualTaxAmount: actual.toFixed(2),
      simulatedVatAmount: simulated.toFixed(2),
      grossTotalAmount: total.toFixed(2),
      integrationStatus: deal.integrationStatus,
      zohoSalesOrderId: deal.salesOrders?.[0]?.zohoSalesOrderId ?? null,
      milestones: (deal.milestones ?? []).map((m) => {
        const mActual =
          m.taxMode === 'NATIVE_UAE_VAT'
            ? new Prisma.Decimal(m.taxAmount)
            : new Prisma.Decimal('0.00');
        const mSimulated =
          m.taxMode === 'DEMO_SIMULATED_VAT'
            ? new Prisma.Decimal(m.simulatedVatAmount)
            : new Prisma.Decimal('0.00');
        return {
          sequenceOrder: m.sequenceOrder,
          milestoneType: m.milestoneType,
          percentage: new Prisma.Decimal(m.percentage).toFixed(2),
          contractSubtotalAmount: new Prisma.Decimal(m.subtotalAmount).toFixed(2),
          actualTaxAmount: mActual.toFixed(2),
          simulatedVatAmount: mSimulated.toFixed(2),
          grossAmount: new Prisma.Decimal(m.amount).toFixed(2),
          dueDate: m.dueDate ? m.dueDate.toISOString() : null,
        };
      }),
    };
  });

  return {
    configuredTaxMode,
    currency: deals[0]?.currency ?? 'AED',
    totals: {
      contractSubtotalAmount: contractSubtotal.toFixed(2),
      actualTaxAmount: actualTax.toFixed(2),
      simulatedVatAmount: simulatedVat.toFixed(2),
      grossTotalAmount: grossTotal.toFixed(2),
    },
    containsSimulatedTaxCharges,
    disclosure: containsSimulatedTaxCharges ? DEMO_BILLING_ALLOCATION_DISCLAIMER : null,
    deals,
  };
}

export async function getFinancialReportSummary(): Promise<FinancialReportSummary> {
  const deals = await prisma.deal.findMany({
    orderBy: { createdAt: 'desc' },
    include: {
      salesOrders: {
        select: { zohoSalesOrderId: true },
        take: 1,
      },
      milestones: {
        orderBy: { sequenceOrder: 'asc' },
      },
    },
  });

  return aggregateFinancialReport(deals, env.DEMO_TAX_MODE);
}
