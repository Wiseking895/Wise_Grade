import { z } from 'zod'

const uuid = z.string().uuid('Enter a valid identifier')

export const createPrinterGrantSchema = z
  .object({
    academicYearId: uuid,
    academicTermId: uuid,
    printerName: z
      .union([
        z.string().trim().max(120, 'Must be 120 characters or fewer'),
        z.null(),
      ])
      .optional(),
    expiresAt: z.string().datetime({ offset: true }),
  })
  .strict()

export const printerAccessCodeSchema = z
  .object({
    code: z
      .string()
      .trim()
      .min(1, 'Enter the access code')
      .max(40, 'Access codes are shorter than this'),
  })
  .strict()

export const printerCollectionQuerySchema = z
  .object({
    classId: uuid.optional(),
  })
  .strict()

export const printerArchiveJobCreateSchema = z
  .object({
    classId: uuid.optional().nullable(),
    jobType: z.enum(['BULK_ZIP_DOWNLOAD', 'BULK_PRINT']).optional(),
  })
  .strict()
