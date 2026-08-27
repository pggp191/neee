import { db, queryClient } from './client.js';
import { contactPolicies, knowledgeLedgers } from './schema.js';
import { seedAdminUser } from './seed_admin.js';

async function seed(): Promise<void> {
  console.log('Seeding admin user, contact policies, and sample ledgers...');
  const admin = await seedAdminUser();
  console.log(`Admin user ready: ${admin.email} (id ${admin.id})`);

  await db
    .insert(contactPolicies)
    .values([
      {
        phoneNumber: '+919876543210',
        contactName: 'Primary Vendor - Sharma Logistics',
        policyType: 'HITL_APPROVAL',
        notes: 'Financial topics stay HITL at any confidence. Non-financial delivery queries only.',
        allowedTopics: ['delivery_status', 'catalogue'],
      },
      {
        phoneNumber: '+919123456789',
        contactName: 'Client - Patel Enterprises',
        policyType: 'HITL_APPROVAL',
        notes: 'Requires human review before sending invoices or replies.',
        allowedTopics: ['catalogue'],
      },
    ])
    .onConflictDoNothing();

  await db
    .insert(knowledgeLedgers)
    .values([
      {
        guid: 'ledger-purchase-account',
        name: 'Purchase Account',
        parentGroup: 'Purchase Accounts',
        closingBalance: '0.00',
        isDebit: true,
      },
      {
        guid: 'ledger-sundry-sharma',
        name: 'Sharma Logistics',
        parentGroup: 'Sundry Creditors',
        closingBalance: '0.00',
        isDebit: false,
      },
      {
        guid: 'ledger-cgst',
        name: 'CGST',
        parentGroup: 'Duties & Taxes',
        closingBalance: '0.00',
        isDebit: true,
      },
      {
        guid: 'ledger-sgst',
        name: 'SGST',
        parentGroup: 'Duties & Taxes',
        closingBalance: '0.00',
        isDebit: true,
      },
      {
        guid: 'ledger-igst',
        name: 'IGST',
        parentGroup: 'Duties & Taxes',
        closingBalance: '0.00',
        isDebit: true,
      },
      {
        guid: 'ledger-round-off',
        name: 'Round Off',
        parentGroup: 'Indirect Expenses',
        closingBalance: '0.00',
        isDebit: true,
      },
    ])
    .onConflictDoNothing();

  console.log('Seeding complete.');
  await queryClient.end();
}

void seed();
