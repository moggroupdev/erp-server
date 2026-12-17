import * as path from 'path';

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
