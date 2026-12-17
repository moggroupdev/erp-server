import * as path from 'path';
import { PRODUCT_DIMENSION_DRAWING_KINDS, type ProductDimensionDrawingKind } from 'src/utils/constants';

export const PRODUCT_DIMENSION_DRAWING_SUBDIRECTORY = 'product-dimension-drawings';
export const PRODUCT_DIMENSION_DRAWING_MAX_FILE_SIZE = 10 * 1024 * 1024; // 10 MB
export const PRODUCT_DIMENSION_DRAWING_TITLE_MAX_LENGTH = 200;

const MIME_BY_EXT: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.dxf': 'application/dxf',
  '.sldprt': 'application/octet-stream',
  '.sldasm': 'application/octet-stream',
  '.slddrw': 'application/octet-stream',
};

export const PRODUCT_DIMENSION_DRAWING_EXTENSIONS = Object.keys(MIME_BY_EXT);

/** Lowercase extension (with dot) when allowed, otherwise null. CAD files arrive as a generic binary, so the name decides. */
export function resolveDrawingExtension(originalname: string): string | null {
  const ext = path.extname(originalname.trim()).toLowerCase();
  return ext in MIME_BY_EXT ? ext : null;
}

export function resolveDrawingContentType(storedFilename: string): string {
  return MIME_BY_EXT[path.extname(storedFilename).toLowerCase()] ?? 'application/octet-stream';
}

const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp'];

/** File kind used by the drawings tabs and archive filter (never `all`). */
export function getDrawingKind(filename: string): Exclude<ProductDimensionDrawingKind, 'all'> | null {
  const ext = path.extname(filename).toLowerCase();
  if (ext === '.pdf') return PRODUCT_DIMENSION_DRAWING_KINDS.PDF;
  if (IMAGE_EXTENSIONS.includes(ext)) return PRODUCT_DIMENSION_DRAWING_KINDS.IMAGE;
  if (ext === '.dxf') return PRODUCT_DIMENSION_DRAWING_KINDS.DXF;
  if (ext === '.sldprt') return PRODUCT_DIMENSION_DRAWING_KINDS.SLDPRT;
  if (ext === '.sldasm') return PRODUCT_DIMENSION_DRAWING_KINDS.SLDASM;
  if (ext === '.slddrw') return PRODUCT_DIMENSION_DRAWING_KINDS.SLDDRW;
  return null;
}

/** Zip entry name: sanitized original name, with " (2)", " (3)" appended on collisions. */
export function buildUniqueArchiveEntryName(originalFilename: string, storedFilename: string, used: Set<string>): string {
  const ext = path.extname(storedFilename) || '.bin';
  const sanitized = sanitizeDownloadName(originalFilename, `drawing${ext}`);
  const parsed = path.parse(sanitized);
  let candidate = sanitized;
  let counter = 2;
  while (used.has(candidate.toLowerCase())) {
    candidate = `${parsed.name} (${counter})${parsed.ext}`;
    counter += 1;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

function sanitizeDownloadName(originalFilename: string, fallback: string): string {
  const base = originalFilename.trim() || fallback;
  return (
    base
      // eslint-disable-next-line no-control-regex
      .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '-')
      .replace(/\s+/g, ' ')
      .replace(/^-+|-+$/g, '')
      .slice(0, 120) || fallback
  );
}

/** RFC 5987 Content-Disposition so Arabic (and other Unicode) names survive downloads. */
export function buildDrawingContentDisposition(originalFilename: string, storedFilename: string): string {
  const ext = path.extname(storedFilename) || '.bin';
  const sanitized = sanitizeDownloadName(originalFilename, `drawing${ext}`);
  const asciiFallback = `drawing${ext}`;
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(sanitized)}`;
}
