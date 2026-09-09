import { Space, Tag } from 'antd';

type TaxBreakdownBadgeProps = {
  taxType: string;
  documentType?: string | null;
};

function documentKind(value: string | null | undefined): string {
  return (value ?? 'UNKNOWN').toUpperCase().replace(/\s+/g, '_');
}

function DocumentTypeTag({ doc }: { doc: string }) {
  if (doc === 'BILL_OF_SUPPLY') {
    return <Tag color="purple">BILL_OF_SUPPLY (zero tax)</Tag>;
  }
  if (doc === 'TAX_INVOICE') {
    return <Tag>TAX_INVOICE</Tag>;
  }
  if (doc === 'RECEIPT') {
    return <Tag color="gold">RECEIPT (HITL)</Tag>;
  }
  if (doc === 'OTHER') {
    return <Tag color="gold">OTHER (HITL)</Tag>;
  }
  return <Tag>UNKNOWN document</Tag>;
}

function TaxTypeTag({ tax }: { tax: string }) {
  if (tax === 'INTRA_STATE') {
    return <Tag color="blue">INTRA_STATE (CGST + SGST)</Tag>;
  }
  if (tax === 'INTER_STATE') {
    return <Tag color="geekblue">INTER_STATE (IGST)</Tag>;
  }
  return <Tag color="orange">UNKNOWN tax (HITL)</Tag>;
}

/**
 * Display-only. taxType comes from determineTaxType() on the server.
 * documentType is read off the page — never inferred from a ₹0.50 pass.
 * RECEIPT / OTHER have no automatic tax treatment.
 */
export function TaxBreakdownBadge({ taxType, documentType }: TaxBreakdownBadgeProps) {
  const doc = documentKind(documentType);
  const tax = taxType.toUpperCase().replace(/\s+/g, '_');
  const skipTax = doc === 'BILL_OF_SUPPLY';

  return (
    <Space size={4} wrap>
      <DocumentTypeTag doc={doc} />
      {skipTax ? null : <TaxTypeTag tax={tax} />}
    </Space>
  );
}
