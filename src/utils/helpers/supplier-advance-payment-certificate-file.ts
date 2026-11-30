import * as path from 'path';

export const SUPPLIER_ADVANCE_PAYMENT_CERTIFICATE_SUBDIRECTORY = 'supplier-advance-payment-certificates';

const MIME_BY_EXT: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

export function resolveCertificateContentType(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  return MIME_BY_EXT[ext] ?? 'application/octet-stream';
}

export function sanitizeCertificateDownloadName(originalFilename: string | null | undefined): string {
  const base = (originalFilename || 'certificate').trim() || 'certificate';
  return base
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}
