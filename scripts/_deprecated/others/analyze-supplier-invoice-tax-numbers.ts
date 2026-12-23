import { asc, eq, isNotNull } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as dotenv from 'dotenv';
import * as schema from '../../../src/database/schema';
import { SUPPLIER_INVOICE_PDF_SUBDIRECTORY } from '../../../src/utils/helpers/supplier-invoice-pdf-filename';

dotenv.config();

const Y_TOLERANCE = 1.5;
const COLUMN_GAP = 40;
const PDFJS_SPECIFIER = 'pdfjs-dist/legacy/build/pdf.mjs';

type PdfTextItem = { str?: string; transform: number[]; width?: number };
type PdfjsModule = {
  getDocument: (params: {
    data: Uint8Array;
    verbosity?: number;
    isEvalSupported?: boolean;
  }) => { promise: Promise<PdfDocument> };
  GlobalWorkerOptions: { workerSrc: string };
};
type PdfDocument = {
  numPages: number;
  getPage: (pageNumber: number) => Promise<{ getTextContent: () => Promise<{ items: PdfTextItem[] }> }>;
  destroy: () => Promise<void>;
};

type Glyph = { x: number; y: number; width: number; str: string; order: number };
type Segment = { y: number; minX: number; maxX: number; text: string };

type UnparsedReason = 'file missing' | 'no text' | 'seller number not found';

type SellerFields = {
  name: string | null;
  registrationNumber: string;
  address: string | null;
  activityCode: string | null;
};

export type SellerExtraction =
  | ({ ok: true } & SellerFields)
  | { ok: false; reason: 'no text' | 'seller number not found' };

type SupplierInfo = {
  id: string;
  code: string;
  name: string;
  phone: string | null;
  email: string | null;
  website: string | null;
  taxNumber: string | null;
  commercialRegistrationNumber: string | null;
  classification: string | null;
  blacklisted: boolean;
};

type ParsedInvoice = {
  invoiceNumber: string;
  filename: string;
  sellerName: string | null;
  registrationNumber: string | null;
  address: string | null;
  activityCode: string | null;
  unparsedReason: UnparsedReason | null;
};

type SupplierReport = {
  supplier: SupplierInfo;
  invoices: ParsedInvoice[];
};

type FieldGroup = { text: string; invoices: string[] };

let pdfjsModule: Promise<PdfjsModule> | null = null;

function loadPdfjs(): Promise<PdfjsModule> {
  if (!pdfjsModule) {
    pdfjsModule = import(PDFJS_SPECIFIER).then((loaded) => {
      const pdfjs = loaded as PdfjsModule;
      const workerPath = path.join(process.cwd(), 'node_modules', 'pdfjs-dist', 'legacy', 'build', 'pdf.worker.mjs');
      pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(workerPath).href;
      return pdfjs;
    });
  }
  return pdfjsModule;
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

function databaseName(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname.replace(/^\//, '')) || '(unknown)';
  } catch {
    return '(unknown)';
  }
}

function show(value: string | null | undefined): string {
  const trimmed = value?.trim();
  return trimmed ? trimmed : '(empty)';
}

function toWesternDigits(value: string): string {
  return value
    .replace(/[\u0660-\u0669]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[\u06f0-\u06f9]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0));
}

function digitsOnly(value: string): string {
  return toWesternDigits(value).replace(/\D/g, '');
}

/** Label matching only. Comparison of printed values collapses whitespace separately. */
function fold(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/[\u064b-\u0652\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, '')
    .toLowerCase();
}

function compareText(value: string): string {
  return value.normalize('NFKC').replace(/\s+/g, ' ').trim();
}

function toLogical(glyphs: Glyph[]): string {
  const visual = glyphs
    .slice()
    .sort((left, right) => left.order - right.order)
    .map((glyph) => glyph.str)
    .join('')
    .normalize('NFKC')
    .replace(/[ \t\u00a0]+/g, ' ')
    .trim();
  if (!/[\u0600-\u06ff]/.test(visual)) return visual;
  return visual.split(' ').reverse().join(' ').replace(/\s+/g, ' ').trim();
}

function buildSegments(glyphs: Glyph[]): Segment[] {
  const lines: Glyph[][] = [];
  const sorted = glyphs.slice().sort((left, right) => right.y - left.y || left.order - right.order);
  for (const glyph of sorted) {
    const line = lines.find((existing) => Math.abs(existing[0].y - glyph.y) <= Y_TOLERANCE);
    if (line) line.push(glyph);
    else lines.push([glyph]);
  }

  const segments: Segment[] = [];
  for (const line of lines) {
    const y = line.reduce((sum, glyph) => sum + glyph.y, 0) / line.length;
    const solids = line.filter((glyph) => glyph.str.trim()).sort((left, right) => left.x - right.x);
    if (!solids.length) continue;

    let groupStart = 0;
    for (let index = 1; index <= solids.length; index++) {
      const previous = solids[index - 1];
      const next = solids[index];
      const gap = next ? next.x - (previous.x + previous.width) : Number.POSITIVE_INFINITY;
      if (next && gap <= COLUMN_GAP) continue;

      const group = solids.slice(groupStart, index);
      const minX = Math.min(...group.map((glyph) => glyph.x));
      const maxX = Math.max(...group.map((glyph) => glyph.x + glyph.width));
      const members = line.filter((glyph) => glyph.x >= minX - 1 && glyph.x <= maxX + 1);
      const text = toLogical(members);
      if (text) segments.push({ y, minX, maxX, text });
      groupStart = index;
    }
  }

  return segments.sort((left, right) => right.y - left.y || right.maxX - left.maxX);
}

function registrationDigits(text: string): string | null {
  const western = toWesternDigits(text).replace(/EG-?\d+/gi, ' ');
  const match = western.match(/(?:^|\D)(\d{9,14})(?!\d)/);
  return match?.[1] ?? null;
}

function stripLabel(text: string, label: string): string {
  return text
    .replace(label, ' ')
    .replace(/^[\s:#-]+|[\s:#-]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function includesLabel(text: string, label: string): boolean {
  return fold(text).includes(fold(label));
}

function readActivityCode(block: Segment[]): string | null {
  const label = block.find((segment) => includesLabel(segment.text, 'كود النشاط الضريبي'));
  if (!label) return null;

  const inline = toWesternDigits(stripLabel(label.text, 'كود النشاط الضريبي')).match(/^[0-9A-Za-z]{2,12}$/);
  if (inline) return inline[0];

  const below = block
    .filter((segment) => segment.y < label.y - 0.5 && Math.abs(segment.minX - label.minX) < 50)
    .sort((left, right) => right.y - left.y);
  const next = below[0];
  if (next && /^[0-9A-Za-z]{2,12}$/.test(next.text.trim())) return next.text.trim();
  return null;
}

const ADDRESS_SKIP_LABELS = ['رقم التسجيل', 'الاسم', 'كود النشاط الضريبي', 'الرقم الالكتروني', 'فاتورة', 'طلب', 'مرجع'];

function readAddress(block: Segment[], nameSegment: Segment | undefined): string | null {
  if (!nameSegment) return null;
  const lines = block
    .filter((segment) => {
      if (ADDRESS_SKIP_LABELS.some((label) => includesLabel(segment.text, label))) return false;
      return segment.maxX >= nameSegment.minX - 30 && segment.minX <= nameSegment.maxX + 30;
    })
    .sort((left, right) => right.y - left.y)
    .map((segment) => segment.text);
  return lines.length ? lines.join(' | ') : null;
}

function sellerFromSegments(segments: Segment[]): SellerFields | null {
  const sellerHeader = segments.find((segment) => includesLabel(segment.text, 'البائع'));
  const buyerHeader = segments.find((segment) => includesLabel(segment.text, 'المشتري'));
  if (!sellerHeader || !buyerHeader || !(buyerHeader.y < sellerHeader.y)) return null;

  const block = segments.filter((segment) => segment.y < sellerHeader.y - 0.5 && segment.y > buyerHeader.y + 0.5);
  const registrationSegment = block.find((segment) => includesLabel(segment.text, 'رقم التسجيل'));
  const registrationNumber = registrationSegment ? registrationDigits(registrationSegment.text) : null;
  if (!registrationNumber) return null;

  const nameSegment = block.find((segment) => includesLabel(segment.text, 'الاسم'));
  const name = nameSegment ? stripLabel(nameSegment.text, 'الاسم') : '';
  return {
    name: name || null,
    registrationNumber,
    address: readAddress(block, nameSegment),
    activityCode: readActivityCode(block),
  };
}

function glyphsFromItems(items: PdfTextItem[]): Glyph[] {
  const glyphs: Glyph[] = [];
  items.forEach((item, order) => {
    if (!item.str) return;
    glyphs.push({
      x: item.transform[4] ?? 0,
      y: item.transform[5] ?? 0,
      width: item.width ?? 0,
      str: item.str,
      order,
    });
  });
  return glyphs;
}

export async function extractSellerFromPdf(filePath: string): Promise<SellerExtraction> {
  const pdfjs = await loadPdfjs();
  const data = new Uint8Array(fs.readFileSync(filePath));
  const document = await pdfjs.getDocument({ data, verbosity: 0, isEvalSupported: false }).promise;
  try {
    let sawText = false;
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
      const page = await document.getPage(pageNumber);
      const content = await page.getTextContent();
      const glyphs = glyphsFromItems(content.items);
      if (!glyphs.length) continue;
      sawText = true;
      const segments = buildSegments(glyphs);
      const seller = sellerFromSegments(segments);
      if (seller) return { ok: true, ...seller };
      if (segments.some((segment) => includesLabel(segment.text, 'البائع'))) {
        return { ok: false, reason: 'seller number not found' };
      }
    }
    return { ok: false, reason: sawText ? 'seller number not found' : 'no text' };
  } finally {
    await document.destroy();
  }
}

function fieldGroups(invoices: ParsedInvoice[], field: 'sellerName' | 'address' | 'activityCode'): FieldGroup[] {
  const groups = new Map<string, FieldGroup>();
  for (const invoice of invoices) {
    const value = invoice[field]?.trim();
    if (!value) continue;
    const key = compareText(value);
    const existing = groups.get(key);
    if (existing) existing.invoices.push(invoice.invoiceNumber);
    else groups.set(key, { text: value, invoices: [invoice.invoiceNumber] });
  }
  return [...groups.values()];
}

function parsedInvoices(report: SupplierReport): ParsedInvoice[] {
  return report.invoices.filter((invoice) => invoice.registrationNumber);
}

function registrationNumbers(report: SupplierReport): string[] {
  return [...new Set(parsedInvoices(report).map((invoice) => invoice.registrationNumber as string))];
}

function printSupplier(supplier: SupplierInfo) {
  console.log(`${supplier.code}  ${supplier.name}${supplier.blacklisted ? '  [blacklisted]' : ''}`);
  console.log(`  phone: ${show(supplier.phone)}`);
  console.log(`  email: ${show(supplier.email)}`);
  console.log(`  website: ${show(supplier.website)}`);
  console.log(`  tax number: ${show(supplier.taxNumber)}`);
  console.log(`  commercial registration: ${show(supplier.commercialRegistrationNumber)}`);
  console.log(`  classification: ${show(supplier.classification)}`);
}

function printFieldGroups(label: string, groups: FieldGroup[]) {
  console.log(`  ${label}:`);
  for (const group of groups) {
    console.log(`    ${group.text}`);
    console.log(`      invoices: ${group.invoices.join(', ')}`);
  }
}

function printSection(title: string, reports: SupplierReport[], printBody: (report: SupplierReport) => void) {
  console.log(`\n== ${title} (${reports.length}) ==`);
  if (!reports.length) {
    console.log('(none)');
    return;
  }
  reports.forEach((report, index) => {
    if (index) console.log('');
    printSupplier(report.supplier);
    printBody(report);
  });
}

async function loadReports(databaseUrl: string): Promise<{ reports: SupplierReport[]; invoiceCount: number }> {
  const pool = new Pool({ connectionString: databaseUrl });
  const db = drizzle(pool, { schema });
  try {
    const rows = await db
      .select({
        supplierId: schema.suppliers.id,
        code: schema.suppliers.code,
        name: schema.suppliers.name,
        phone: schema.suppliers.phone,
        email: schema.suppliers.email,
        website: schema.suppliers.website,
        taxNumber: schema.suppliers.taxNumber,
        commercialRegistrationNumber: schema.suppliers.commercialRegistrationNumber,
        classification: schema.suppliers.classification,
        blacklistedAt: schema.suppliers.blacklistedAt,
        invoiceNumber: schema.supplierInvoices.invoiceNumber,
        pdfFilename: schema.supplierInvoices.pdfFilename,
      })
      .from(schema.supplierInvoices)
      .innerJoin(schema.suppliers, eq(schema.supplierInvoices.supplierId, schema.suppliers.id))
      .where(isNotNull(schema.supplierInvoices.pdfFilename))
      .orderBy(asc(schema.suppliers.name), asc(schema.supplierInvoices.invoiceNumber));

    const reports: SupplierReport[] = [];
    const bySupplier = new Map<string, SupplierReport>();

    for (const row of rows) {
      let report = bySupplier.get(row.supplierId);
      if (!report) {
        report = {
          supplier: {
            id: row.supplierId,
            code: row.code,
            name: row.name,
            phone: row.phone,
            email: row.email,
            website: row.website,
            taxNumber: row.taxNumber,
            commercialRegistrationNumber: row.commercialRegistrationNumber,
            classification: row.classification,
            blacklisted: row.blacklistedAt != null,
          },
          invoices: [],
        };
        bySupplier.set(row.supplierId, report);
        reports.push(report);
      }

      const filename = path.basename(row.pdfFilename as string);
      const filePath = path.join(process.cwd(), 'uploads', SUPPLIER_INVOICE_PDF_SUBDIRECTORY, filename);
      const invoice: ParsedInvoice = {
        invoiceNumber: row.invoiceNumber,
        filename,
        sellerName: null,
        registrationNumber: null,
        address: null,
        activityCode: null,
        unparsedReason: null,
      };

      if (!fs.existsSync(filePath)) {
        invoice.unparsedReason = 'file missing';
      } else {
        try {
          const extracted = await extractSellerFromPdf(filePath);
          if (!extracted.ok) {
            invoice.unparsedReason = extracted.reason;
          } else {
            invoice.sellerName = extracted.name;
            invoice.registrationNumber = extracted.registrationNumber;
            invoice.address = extracted.address;
            invoice.activityCode = extracted.activityCode;
          }
        } catch {
          invoice.unparsedReason = 'no text';
        }
      }

      report.invoices.push(invoice);
    }

    return { reports, invoiceCount: rows.length };
  } finally {
    await pool.end();
  }
}

function printReport(reports: SupplierReport[], invoiceCount: number) {
  const conflicting = reports.filter((report) => registrationNumbers(report).length > 1);
  const consistent = reports.filter((report) => {
    const numbers = registrationNumbers(report);
    if (numbers.length !== 1) return false;
    const parsed = parsedInvoices(report);
    return (
      fieldGroups(parsed, 'sellerName').length <= 1 &&
      fieldGroups(parsed, 'address').length <= 1 &&
      fieldGroups(parsed, 'activityCode').length <= 1
    );
  });
  const detailWarnings = reports.filter((report) => {
    if (registrationNumbers(report).length !== 1) return false;
    const parsed = parsedInvoices(report);
    return (
      fieldGroups(parsed, 'sellerName').length > 1 ||
      fieldGroups(parsed, 'address').length > 1 ||
      fieldGroups(parsed, 'activityCode').length > 1
    );
  });
  const storedMismatches = reports.filter((report) => {
    const numbers = registrationNumbers(report);
    if (numbers.length !== 1 || !report.supplier.taxNumber?.trim()) return false;
    return digitsOnly(report.supplier.taxNumber) !== numbers[0];
  });
  const nameWarnings = reports.filter((report) => {
    const names = fieldGroups(parsedInvoices(report), 'sellerName');
    if (names.length !== 1) return false;
    return compareText(names[0].text) !== compareText(report.supplier.name);
  });

  const shared = new Map<string, SupplierReport[]>();
  for (const report of reports) {
    for (const number of registrationNumbers(report)) {
      const holders = shared.get(number) ?? [];
      holders.push(report);
      shared.set(number, holders);
    }
  }
  const sharedNumbers = [...shared.entries()]
    .filter(([, holders]) => holders.length > 1)
    .sort((left, right) => left[0].localeCompare(right[0]));

  const unparsedCount = reports.reduce(
    (sum, report) => sum + report.invoices.filter((invoice) => invoice.unparsedReason).length,
    0,
  );

  printSection('Conflicting registration numbers', conflicting, (report) => {
    for (const number of registrationNumbers(report)) {
      const invoices = parsedInvoices(report)
        .filter((invoice) => invoice.registrationNumber === number)
        .map((invoice) => invoice.invoiceNumber);
      console.log(`  ${number}: ${invoices.join(', ')}`);
    }
  });

  console.log(`\n== Shared registration numbers (${sharedNumbers.length}) ==`);
  if (!sharedNumbers.length) console.log('(none)');
  sharedNumbers.forEach(([number, holders], index) => {
    if (index) console.log('');
    console.log(number);
    for (const holder of holders) {
      console.log('');
      printSupplier(holder.supplier);
      const invoices = parsedInvoices(holder)
        .filter((invoice) => invoice.registrationNumber === number)
        .map((invoice) => invoice.invoiceNumber);
      console.log(`  invoices: ${invoices.join(', ')}`);
    }
  });

  printSection('Stored tax number mismatches', storedMismatches, (report) => {
    console.log(`  extracted: ${registrationNumbers(report)[0]}`);
  });

  printSection('Seller detail warnings', detailWarnings, (report) => {
    console.log(`  registration number: ${registrationNumbers(report)[0]}`);
    const parsed = parsedInvoices(report);
    for (const field of ['sellerName', 'address', 'activityCode'] as const) {
      const groups = fieldGroups(parsed, field);
      if (groups.length <= 1) continue;
      const label = field === 'sellerName' ? 'seller name' : field === 'activityCode' ? 'activity code' : 'address';
      printFieldGroups(label, groups);
    }
  });

  printSection('Printed name differs from ERP name', nameWarnings, (report) => {
    console.log(`  printed: ${fieldGroups(parsedInvoices(report), 'sellerName')[0].text}`);
    console.log(`  ERP name: ${report.supplier.name}`);
  });

  printSection('Consistent', consistent, (report) => {
    const parsed = parsedInvoices(report);
    const names = fieldGroups(parsed, 'sellerName');
    const addresses = fieldGroups(parsed, 'address');
    const activities = fieldGroups(parsed, 'activityCode');
    console.log(`  registration number: ${registrationNumbers(report)[0]}`);
    console.log(`  seller name: ${show(names[0]?.text)}`);
    console.log(`  activity code: ${show(activities[0]?.text)}`);
    console.log(`  address: ${show(addresses[0]?.text)}`);
    console.log(`  invoices: ${parsed.map((invoice) => invoice.invoiceNumber).join(', ')}`);
  });

  const withUnparsed = reports.filter((report) => report.invoices.some((invoice) => invoice.unparsedReason));
  printSection('Suppliers with unparsed invoices', withUnparsed, (report) => {
    for (const invoice of report.invoices) {
      if (!invoice.unparsedReason) continue;
      console.log(`  ${invoice.invoiceNumber} (${invoice.filename}): ${invoice.unparsedReason}`);
    }
  });

  console.log('\n== Counts ==');
  console.log(`  invoices read: ${invoiceCount}`);
  console.log(`  suppliers: ${reports.length}`);
  console.log(`  consistent: ${consistent.length}`);
  console.log(`  conflicting: ${conflicting.length}`);
  console.log(`  shared numbers: ${sharedNumbers.length}`);
  console.log(`  stored mismatches: ${storedMismatches.length}`);
  console.log(`  detail warnings: ${detailWarnings.length}`);
  console.log(`  name warnings: ${nameWarnings.length}`);
  console.log(`  unparsed invoices: ${unparsedCount}`);
}

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is not defined in .env');

  console.log('Read-only. No database rows are changed.');
  console.log(`Database: ${databaseName(databaseUrl)}`);
  console.log(`URL: ${maskConnectionString(databaseUrl)}`);

  const { reports, invoiceCount } = await loadReports(databaseUrl);
  printReport(reports, invoiceCount);
}

const entry = process.argv[1]?.replace(/\\/g, '/') ?? '';
if (entry.includes('analyze-supplier-invoice-tax-numbers')) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
