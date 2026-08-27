export type InvoiceRejectDecision =
  | { ok: true }
  | { ok: false; status: number; error: string };

export function decideInvoiceReject(input: {
  status: string | undefined;
}): InvoiceRejectDecision {
  if (!input.status) {
    return { ok: false, status: 404, error: 'Not found' };
  }
  if (input.status !== 'pending') {
    return {
      ok: false,
      status: 409,
      error: 'Conflict: invoice is no longer pending. Reload and retry.',
    };
  }
  return { ok: true };
}
