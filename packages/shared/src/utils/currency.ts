/**
 * Display-only INR formatter. Indian grouping: ₹1,23,456.78
 *
 * Never parse a number back out of this string. Never put the output in Tally
 * XML — <AMOUNT> takes a plain decimal via .toFixed(2).
 *
 * This is the ONE formatter. Do not add a second grouping helper.
 */
export function formatInr(amount: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
}
