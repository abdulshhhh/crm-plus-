import { Badge } from '@/components/ui/badge';

const POSITIVE_STATUSES = new Set([
  'SYNCED',
  'PAID',
  'ALLOCATED',
  'PROCESSED',
  'COMPLETED',
  'SUCCESS',
  'OPEN',
  'SENT',
  'TRIGGERED',
]);

const WARNING_STATUSES = new Set([
  'PARTIALLY_PAID',
  'PARTIALLY_ALLOCATED',
  'PARTIAL',
  'PENDING',
  'PROCESSING',
  'IN_PROGRESS',
  'DRAFT',
  'UNPAID',
  'UNAPPLIED',
  'RECEIVED',
  'INVOICED',
]);

const NEGATIVE_STATUSES = new Set([
  'FAILED',
  'OVERDUE',
  'VOID',
  'DELETED',
  'DEAD_LETTER',
  'ON_HOLD',
]);

export function StatusBadge({ status }: { status: string }) {
  const normalized = status.toUpperCase();

  if (POSITIVE_STATUSES.has(normalized)) {
    return (
      <Badge className="border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-50">
        {normalized}
      </Badge>
    );
  }
  if (NEGATIVE_STATUSES.has(normalized)) {
    return <Badge variant="destructive">{normalized}</Badge>;
  }
  if (WARNING_STATUSES.has(normalized)) {
    return (
      <Badge className="border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-50">
        {normalized}
      </Badge>
    );
  }
  return <Badge variant="outline">{normalized}</Badge>;
}
