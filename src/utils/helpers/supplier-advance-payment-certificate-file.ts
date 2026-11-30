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

/**
 * Multer often exposes UTF-8 filenames as Latin-1 mojibake (e.g. Arabic names).
 * Re-decode when the repaired string contains Arabic and the raw one does not.
 */
export function decodeMulterOriginalName(originalname: string): string {
  const trimmed = originalname.trim();
  if (!trimmed) return trimmed;
  try {
    const repaired = Buffer.from(trimmed, 'latin1').toString('utf8');
    const repairedHasArabic = /[\u0600-\u06FF]/.test(repaired);
    const rawHasArabic = /[\u0600-\u06FF]/.test(trimmed);
    if (repairedHasArabic && !rawHasArabic) return repaired;
    return trimmed;
  } catch {
    return trimmed;
  }
}

export function sanitizeCertificateDownloadName(originalFilename: string | null | undefined): string {
  const base = (originalFilename || 'certificate').trim() || 'certificate';
  return base
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);
}

/** RFC 5987 Content-Disposition so Arabic (and other Unicode) names survive downloads. */
export function buildCertificateContentDisposition(
  originalFilename: string | null | undefined,
  storedFilename: string,
): string {
  const sanitized = sanitizeCertificateDownloadName(originalFilename);
  const ext = path.extname(storedFilename) || path.extname(sanitized) || '';
  const asciiFallback = `certificate${ext || '.bin'}`.replace(/[^\x20-\x7E]/g, '_');
  const encoded = encodeURIComponent(sanitized);
  return `inline; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}
