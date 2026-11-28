import { Prisma } from '@prisma/client';

export type DecimalInput = Prisma.Decimal | string;

export type TaxModeValue = 'NATIVE_UAE_VAT' | 'DEMO_SIMULATED_VAT';

export type ScheduleMilestoneType = 'SIGNING' | 'GO_LIVE' | 'FINAL' | 'CUSTOM';

export interface ContractTotals {
  taxMode: TaxModeValue;
  subtotalAmount: Prisma.Decimal;
  vatRate: Prisma.Decimal;
  vatAmount: Prisma.Decimal;
  simulatedVatRate: Prisma.Decimal;
  simulatedVatAmount: Prisma.Decimal;
  totalAmount: Prisma.Decimal;
}

export interface MilestoneDefinition {
  milestoneType: ScheduleMilestoneType;
  label?: string;
  percentage: DecimalInput;
  dueDaysAfterGoLive?: number;
}

export interface CalculatedMilestone {
  sequenceOrder: number;
  milestoneType: ScheduleMilestoneType;
  label?: string;
  percentage: Prisma.Decimal;
  subtotalAmount: Prisma.Decimal;
  taxAmount: Prisma.Decimal;
  simulatedVatAmount: Prisma.Decimal;
  amount: Prisma.Decimal;
  taxMode: TaxModeValue;
  dueDaysAfterGoLive: number | null;
  dueDate: Date | null;
}

export interface MilestoneScheduleResult {
  taxMode: TaxModeValue;
  contract: ContractTotals;
  milestones: CalculatedMilestone[];
  allocationDisclaimer: string | null;
}

export const DEMO_BILLING_ALLOCATION_DISCLAIMER =
  'Demo billing allocations only (50% Signing / 30% Go-live / 20% 90 days after go-live across the gross demo total). Not a statement about statutory UAE VAT treatment.';

const HUNDRED = new Prisma.Decimal('100');
const ZERO = new Prisma.Decimal('0.00');

/**
 * Normalizes a configured tax mode string safely, defaulting to NATIVE_UAE_VAT.
 * Never silently switches between NATIVE_UAE_VAT and DEMO_SIMULATED_VAT on error.
 */
export function parseTaxModeInput(raw?: string | null): TaxModeValue {
  if (!raw || raw.trim() === '') {
    return 'NATIVE_UAE_VAT';
  }
  const normalized = raw.trim().toUpperCase();
  if (normalized === 'NATIVE' || normalized === 'NATIVE_UAE_VAT') {
    return 'NATIVE_UAE_VAT';
  }
  if (normalized === 'SIMULATED' || normalized === 'DEMO_SIMULATED_VAT') {
    return 'DEMO_SIMULATED_VAT';
  }
  throw new Error(
    `Unsupported tax mode "${raw}". Expected NATIVE_UAE_VAT (NATIVE) or DEMO_SIMULATED_VAT (SIMULATED).`
  );
}

/**
 * Converts a string or Prisma.Decimal into a validated Decimal instance.
 * Accepts strings/Decimals only to prevent accidental floating-point money math.
 */
export function toDecimal(value: DecimalInput): Prisma.Decimal {
  const decimal = value instanceof Prisma.Decimal ? value : new Prisma.Decimal(value);
  if (!decimal.isFinite()) {
    throw new Error('Monetary input must be a finite decimal value');
  }
  return decimal;
}

/**
 * Rounds a monetary Decimal to two decimal places using standard half-up currency rounding.
 */
export function roundCurrency(value: Prisma.Decimal): Prisma.Decimal {
  return value.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
}

/**
 * Computes contract subtotal, actual statutory VAT vs simulated demo charge, and gross total.
 * In DEMO_SIMULATED_VAT mode, actual statutory vatRate/vatAmount are strictly 0.00 while
 * simulatedVatRate/simulatedVatAmount capture the non-tax 5% demo simulation separately.
 */
export function calculateContractTotals(
  subtotalInput: DecimalInput,
  vatRateInput: DecimalInput = '5.00',
  options: { taxMode?: TaxModeValue } = {}
): ContractTotals {
  const taxMode = options.taxMode ?? 'NATIVE_UAE_VAT';
  const subtotalAmount = roundCurrency(toDecimal(subtotalInput));
  const configuredRate = toDecimal(vatRateInput).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);

  if (subtotalAmount.lt(ZERO)) {
    throw new Error('Contract subtotal cannot be negative');
  }
  if (configuredRate.lt(ZERO)) {
    throw new Error('VAT rate cannot be negative');
  }

  const calculatedCharge = roundCurrency(subtotalAmount.mul(configuredRate).div(HUNDRED));

  if (taxMode === 'DEMO_SIMULATED_VAT') {
    const totalAmount = subtotalAmount.add(calculatedCharge);
    return {
      taxMode,
      subtotalAmount,
      vatRate: ZERO,
      vatAmount: ZERO,
      simulatedVatRate: configuredRate,
      simulatedVatAmount: calculatedCharge,
      totalAmount,
    };
  }

  const totalAmount = subtotalAmount.add(calculatedCharge);
  return {
    taxMode,
    subtotalAmount,
    vatRate: configuredRate,
    vatAmount: calculatedCharge,
    simulatedVatRate: ZERO,
    simulatedVatAmount: ZERO,
    totalAmount,
  };
}

/**
 * Adds an exact number of UTC calendar days to a go-live date without DST drift.
 */
export function calculateCalendarDaysAfter(baseDate: Date, calendarDays: number): Date {
  if (Number.isNaN(baseDate.getTime())) {
    throw new Error('Invalid base date');
  }
  if (!Number.isInteger(calendarDays) || calendarDays < 0) {
    throw new Error('Calendar days offset must be a non-negative integer');
  }

  return new Date(
    Date.UTC(
      baseDate.getUTCFullYear(),
      baseDate.getUTCMonth(),
      baseDate.getUTCDate() + calendarDays
    )
  );
}

/**
 * Allocates contract subtotal, VAT (or simulated charge), and gross total across percentage milestones.
 * Applies remainder reconciliation on the final milestone so allocations sum strictly
 * to the exact contract subtotal, statutory VAT / simulated charge, and gross total.
 */
export function calculateMilestoneSchedule(input: {
  subtotalAmount: DecimalInput;
  vatRate?: DecimalInput;
  taxMode?: TaxModeValue;
  goLiveDate?: Date;
  milestones: MilestoneDefinition[];
}): MilestoneScheduleResult {
  if (input.milestones.length === 0) {
    throw new Error('At least one milestone definition is required');
  }

  const taxMode = input.taxMode ?? 'NATIVE_UAE_VAT';
  const contract = calculateContractTotals(input.subtotalAmount, input.vatRate ?? '5.00', {
    taxMode,
  });

  let percentageSum = ZERO;
  const parsedPercentages = input.milestones.map((item) => {
    const pct = toDecimal(item.percentage).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
    if (pct.lte(ZERO)) {
      throw new Error('Milestone percentage must be greater than zero');
    }
    percentageSum = percentageSum.add(pct);
    return pct;
  });

  if (!percentageSum.equals(HUNDRED)) {
    throw new Error(`Milestone percentages must sum to 100.00, received ${percentageSum.toFixed(2)}`);
  }

  let allocatedSubtotal = ZERO;
  let allocatedTotal = ZERO;

  const milestones: CalculatedMilestone[] = input.milestones.map((definition, index) => {
    const percentage = parsedPercentages[index];
    const isLast = index === input.milestones.length - 1;

    const subtotalAmount = isLast
      ? contract.subtotalAmount.sub(allocatedSubtotal)
      : roundCurrency(contract.subtotalAmount.mul(percentage).div(HUNDRED));

    const amount = isLast
      ? contract.totalAmount.sub(allocatedTotal)
      : roundCurrency(contract.totalAmount.mul(percentage).div(HUNDRED));

    const surchargeDelta = amount.sub(subtotalAmount);

    allocatedSubtotal = allocatedSubtotal.add(subtotalAmount);
    allocatedTotal = allocatedTotal.add(amount);

    const dueDaysAfterGoLive = definition.dueDaysAfterGoLive ?? null;
    const dueDate =
      input.goLiveDate && dueDaysAfterGoLive !== null
        ? calculateCalendarDaysAfter(input.goLiveDate, dueDaysAfterGoLive)
        : null;

    return {
      sequenceOrder: index + 1,
      milestoneType: definition.milestoneType,
      label: definition.label,
      percentage,
      subtotalAmount,
      taxAmount: taxMode === 'NATIVE_UAE_VAT' ? surchargeDelta : ZERO,
      simulatedVatAmount: taxMode === 'DEMO_SIMULATED_VAT' ? surchargeDelta : ZERO,
      amount,
      taxMode,
      dueDaysAfterGoLive,
      dueDate,
    };
  });

  return {
    taxMode,
    contract,
    milestones,
    allocationDisclaimer:
      taxMode === 'DEMO_SIMULATED_VAT' ? DEMO_BILLING_ALLOCATION_DISCLAIMER : null,
  };
}
