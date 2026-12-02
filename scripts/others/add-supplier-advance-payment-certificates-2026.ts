import { and, asc, eq, gte, lte, notExists, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { parseArgs } from 'node:util';
import { stdin as input, stdout as output } from 'node:process';
import * as readline from 'node:readline/promises';
import * as schema from '../../src/database/schema';
import * as dotenv from 'dotenv';

dotenv.config();

const VALID_FROM = '2026-01-01';
const VALID_TO = '2026-12-31';
const CONFIRM_PHRASE = 'ADD 2026 CERTIFICATES';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const USAGE = `Usage: npm run add:supplier-advance-payment-certificates-2026 [-- --email <email> | --id <uuid>]

Inserts one advance-payment certificate per supplier for ${VALID_FROM} through ${VALID_TO}.
No file is attached.

Included: suppliers who have at least one invoice, and no invoice with withholding_tax_amount > 0.
Withholding that is only zero or blank still qualifies.

Not touched: suppliers with no invoices.
Excluded: suppliers with at least one invoice where withholding_tax_amount > 0.
Also skipped: suppliers who already have a certificate overlapping ${VALID_FROM}..${VALID_TO}.

Prints the excluded and skipped names, then asks for confirmation before writing.
All inserts run in one transaction. A failure rolls back.

Options:
  -e, --email <email>  Existing admin email stamped as createdBy
  -i, --id <uuid>      Existing admin user ID stamped as createdBy
  -h, --help           Show this help`;

type SeedClient = Pick<ReturnType<typeof drizzle<typeof schema>>, 'select' | 'insert' | 'execute' | 'transaction' | 'query'>;

type SupplierRow = {
  id: string;
  code: string;
  name: string;
  blacklisted: boolean;
  invoiceCount: number;
};

function parseCliArgs(): { email?: string; id?: string } {
  try {
    const { values } = parseArgs({
      options: {
        email: { type: 'string', short: 'e' },
        id: { type: 'string', short: 'i' },
        help: { type: 'boolean', short: 'h' },
      },
      allowPositionals: false,
    });

    if (values.help) {
      console.log(USAGE);
      process.exit(0);
    }

    return {
      email: values.email?.trim() || undefined,
      id: values.id?.trim() || undefined,
    };
  } catch (e) {
    if (e instanceof Error) console.error(`Error: ${e.message}`);
    console.error(`\n${USAGE}`);
    process.exit(1);
  }
}

function maskConnectionString(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.password) parsed.password = '****';
    return parsed.toString();
  } catch {
    return '[invalid DATABASE_URL]';
  }
}

function positiveWithholdingSuppliers() {
  return sql`(
    SELECT ${schema.supplierInvoices.supplierId}
    FROM ${schema.supplierInvoices}
    WHERE ${schema.supplierInvoices.withholdingTaxAmount} > 0
  )`;
}

function overlappingCertificate(supplierId: typeof schema.suppliers.id) {
  return sql`EXISTS (
    SELECT 1
    FROM ${schema.supplierAdvancePaymentCertificates}
    WHERE ${schema.supplierAdvancePaymentCertificates.supplierId} = ${supplierId}
      AND ${schema.supplierAdvancePaymentCertificates.validFrom} <= ${VALID_TO}
      AND ${schema.supplierAdvancePaymentCertificates.validTo} >= ${VALID_FROM}
  )`;
}

async function loadSuppliers(
  db: SeedClient,
): Promise<{ untouched: SupplierRow[]; excluded: SupplierRow[]; skipped: SupplierRow[]; targets: SupplierRow[] }> {
  const invoiceCount = sql<number>`(
    SELECT count(*)::int
    FROM ${schema.supplierInvoices}
    WHERE ${schema.supplierInvoices.supplierId} = ${schema.suppliers.id}
  )`;

  const rows = await db
    .select({
      id: schema.suppliers.id,
      code: schema.suppliers.code,
      name: schema.suppliers.name,
      blacklistedAt: schema.suppliers.blacklistedAt,
      invoiceCount,
      hasPositiveWithholding: sql<boolean>`${schema.suppliers.id} IN ${positiveWithholdingSuppliers()}`,
      hasOverlap: overlappingCertificate(schema.suppliers.id),
    })
    .from(schema.suppliers)
    .orderBy(asc(schema.suppliers.name));

  const untouched: SupplierRow[] = [];
  const excluded: SupplierRow[] = [];
  const skipped: SupplierRow[] = [];
  const targets: SupplierRow[] = [];

  for (const row of rows) {
    const supplier: SupplierRow = {
      id: row.id,
      code: row.code,
      name: row.name,
      blacklisted: row.blacklistedAt != null,
      invoiceCount: Number(row.invoiceCount),
    };
    if (supplier.invoiceCount === 0) untouched.push(supplier);
    else if (row.hasPositiveWithholding) excluded.push(supplier);
    else if (row.hasOverlap) skipped.push(supplier);
    else targets.push(supplier);
  }

  return { untouched, excluded, skipped, targets };
}

function printSuppliers(title: string, rows: SupplierRow[]) {
  console.log(`\n${title}: ${rows.length}`);
  for (const row of rows) {
    const flags = [row.blacklisted ? 'blacklisted' : null, `${row.invoiceCount} invoice(s)`].filter(Boolean).join(', ');
    console.log(`  ${row.code}  ${row.name}  (${flags})`);
  }
}

async function promptForUserIdentifier(partial: { email?: string; id?: string }): Promise<{ email?: string; id?: string }> {
  if (partial.email || partial.id) return partial;

  const rl = readline.createInterface({ input, output });
  try {
    console.log('\nEnter the admin user to stamp as createdBy (email or user ID).');
    const answer = (await rl.question('Email or user ID: ')).trim();
    if (!answer) throw new Error('Email or user ID is required.');
    if (UUID_RE.test(answer)) return { id: answer };
    return { email: answer };
  } finally {
    rl.close();
  }
}

async function resolveUser(db: SeedClient, identifier: { email?: string; id?: string }) {
  const user = identifier.id
    ? await db.query.users.findFirst({
        where: eq(schema.users.id, identifier.id),
        columns: { id: true, email: true, name: true, deletedAt: true, isAdmin: true },
      })
    : await db.query.users.findFirst({
        where: eq(schema.users.email, identifier.email!),
        columns: { id: true, email: true, name: true, deletedAt: true, isAdmin: true },
      });

  if (!user || user.deletedAt) {
    const label = identifier.email ? `email "${identifier.email}"` : `id "${identifier.id}"`;
    throw new Error(`No active user found with ${label}.`);
  }

  if (!user.isAdmin) {
    const label = user.email ? `${user.name} <${user.email}>` : `${user.name} (${user.id})`;
    throw new Error(`User ${label} is not an admin.`);
  }

  return user;
}

async function promptExact(rl: readline.Interface, prompt: string, expected: string): Promise<void> {
  const answer = (await rl.question(prompt)).trim();
  if (answer !== expected) {
    throw new Error(`Confirmation failed. Expected "${expected}", got "${answer || '(empty)'}". No rows were inserted.`);
  }
}

async function main() {
  const cli = parseCliArgs();
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is not defined in .env');

  const pool = new Pool({ connectionString: databaseUrl });
  const db = drizzle(pool, { schema });
  let transactionStarted = false;

  try {
    const identifier = await promptForUserIdentifier(cli);
    const user = await resolveUser(db, identifier);
    const { untouched, excluded, skipped, targets } = await loadSuppliers(db);

    console.log('\n========== ADD 2026 ADVANCE-PAYMENT CERTIFICATES ==========');
    console.log(`Range: ${VALID_FROM} to ${VALID_TO}. No attachment.`);
    console.log(`Database: ${maskConnectionString(databaseUrl)}`);
    console.log(`createdBy: ${user.name} <${user.email ?? 'no email'}> (${user.id})`);
    printSuppliers('Not touched (no invoices)', untouched);
    printSuppliers('Excluded (withholding tax > 0 on at least one invoice)', excluded);
    printSuppliers('Skipped (certificate already overlaps this range)', skipped);
    printSuppliers('Will insert', targets);

    if (targets.length === 0) {
      console.log('\nNothing to insert.');
      return;
    }

    const rl = readline.createInterface({ input, output });
    try {
      await promptExact(rl, '\nType "continue" to confirm this list: ', 'continue');
      console.log(`\nPhrase: ${CONFIRM_PHRASE}`);
      await promptExact(rl, `Type ${CONFIRM_PHRASE}: `, CONFIRM_PHRASE);
      await promptExact(rl, `Type the insert count (${targets.length}): `, String(targets.length));
    } finally {
      rl.close();
    }

    console.log('\nInserting in one database transaction...');
    await db.transaction(async (tx) => {
      transactionStarted = true;
      await tx.execute(sql`SELECT set_config('erp.actor_user_id', ${user.id}, true)`);
      await tx.execute(sql`SELECT set_config('erp.actor_name', ${user.name}, true)`);
      await tx.execute(sql`SELECT set_config('erp.actor_is_admin', 'true', true)`);
      await tx.execute(sql`SELECT set_config('erp.operation_name', 'add-supplier-advance-payment-certificates-2026', true)`);

      const fresh = await loadSuppliers(tx);
      if (fresh.targets.length !== targets.length || fresh.targets.some((row, index) => row.id !== targets[index]?.id)) {
        throw new Error('Supplier list changed after confirmation. Rolling back.');
      }

      const inserted = await tx
        .insert(schema.supplierAdvancePaymentCertificates)
        .values(
          fresh.targets.map((supplier) => ({
            supplierId: supplier.id,
            validFrom: VALID_FROM,
            validTo: VALID_TO,
            createdBy: user.id,
          })),
        )
        .returning({ id: schema.supplierAdvancePaymentCertificates.id });

      if (inserted.length !== targets.length) {
        throw new Error(`Inserted ${inserted.length} row(s), expected ${targets.length}. Rolling back.`);
      }

      const stillMissing = await tx
        .select({ id: schema.suppliers.id })
        .from(schema.suppliers)
        .where(
          and(
            sql`EXISTS (
              SELECT 1
              FROM ${schema.supplierInvoices}
              WHERE ${schema.supplierInvoices.supplierId} = ${schema.suppliers.id}
            )`,
            sql`${schema.suppliers.id} NOT IN ${positiveWithholdingSuppliers()}`,
            notExists(
              tx
                .select({ id: schema.supplierAdvancePaymentCertificates.id })
                .from(schema.supplierAdvancePaymentCertificates)
                .where(
                  and(
                    eq(schema.supplierAdvancePaymentCertificates.supplierId, schema.suppliers.id),
                    lte(schema.supplierAdvancePaymentCertificates.validFrom, VALID_TO),
                    gte(schema.supplierAdvancePaymentCertificates.validTo, VALID_FROM),
                  ),
                ),
            ),
          ),
        );

      if (stillMissing.length !== 0) {
        throw new Error(`${stillMissing.length} supplier(s) still have no overlapping certificate. Rolling back.`);
      }

      console.log(`Inserted ${inserted.length} certificate(s).`);
    });

    console.log('\nAdvance-payment certificates added.');
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    if (transactionStarted) {
      console.error('Insert failed; all database changes from this run were rolled back.');
    }
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

void main();
