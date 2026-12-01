import { BadRequestException } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { MulterOptions } from '@nestjs/platform-express/multer/interfaces/multer-options.interface';
import { translate } from 'src/utils/i18n/translate';

const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10 MB
const ALLOWED_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
] as const;

const multerOptions: MulterOptions = {
  limits: { fileSize: MAX_FILE_SIZE },
  fileFilter: (req, file, callback) => {
    if (!ALLOWED_TYPES.includes(file.mimetype as (typeof ALLOWED_TYPES)[number]))
      callback(
        new BadRequestException(
          translate(
            'Only PDF or image files are allowed (PDF, JPEG, PNG, WEBP).',
            'يُسمح بملفات PDF أو الصور فقط (PDF، JPEG، PNG، WEBP).',
          ),
        ),
        false,
      );
    else callback(null, true);
  },
};

/**
 * Custom interceptor that combines FileInterceptor with PDF/image validation.
 *
 * Usage: `@UseInterceptors(DocumentUploadInterceptor('file'))`
 */
export function DocumentUploadInterceptor(fieldName: string = 'file') {
  return FileInterceptor(fieldName, multerOptions);
}
