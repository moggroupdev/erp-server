import { BadRequestException } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { MulterOptions } from '@nestjs/platform-express/multer/interfaces/multer-options.interface';
import { translate } from 'src/utils/i18n/translate';
import {
  PRODUCT_DIMENSION_DRAWING_MAX_FILE_SIZE,
  resolveDrawingExtension,
} from 'src/utils/helpers/product-dimension-drawing-file';

const multerOptions: MulterOptions = {
  limits: { fileSize: PRODUCT_DIMENSION_DRAWING_MAX_FILE_SIZE },
  // CAD files (DXF, SolidWorks) have no reliable MIME type, so the extension decides.
  fileFilter: (req, file, callback) => {
    if (!resolveDrawingExtension(file.originalname))
      callback(
        new BadRequestException(
          translate(
            'Only PDF, image (JPEG, PNG, WEBP), DXF, SLDPRT, SLDASM, or SLDDRW files are allowed.',
            'يُسمح بملفات PDF أو الصور (JPEG، PNG، WEBP) أو DXF أو SLDPRT أو SLDASM أو SLDDRW فقط.',
          ),
        ),
        false,
      );
    else callback(null, true);
  },
};

/** FileInterceptor for working drawings: PDF/image plus DXF and SolidWorks files, 10 MB max. */
export function DrawingUploadInterceptor(fieldName: string = 'file') {
  return FileInterceptor(fieldName, multerOptions);
}
