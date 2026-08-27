import { Tag } from 'antd';

type TaxBreakdownBadgeProps = {
  taxType: string;
  documentType?: string | null;
};

function documentKind(value: string | null | undefined): string {
  return (value ?? 'UNKNOWN').toUpperCase().replace(/\s+/g, '_');
}

/**
 * Display-only GST split. Type comes from determineTaxType() on the server.
 * BILL_OF_SUPPLY is read off the page — never inferred from a ₹0.50 pass.
 */
export function TaxBreakdownBadge({ taxType, documentType }: TaxBreakdownBadgeProps) {
  const doc = documentKind(documentType);
  const tax = taxType.toUpperCase().replace(/\s+/g, '_');

  if (doc === 'BILL_OF_SUPPLY') {
    return <Tag color="purple">BILL_OF_SUPPLY (0% Tax)</Tag>;
  }
  if (tax === 'INTRA_STATE') {
    return <Tag color="blue">INTRA_STATE (CGST + SGST)</Tag>;
  }
  if (tax === 'INTER_STATE') {
    return <Tag color="geekblue">INTER_STATE (IGST)</Tag>;
  }
  return <Tag color="orange">UNKNOWN (HITL)</Tag>;
}
