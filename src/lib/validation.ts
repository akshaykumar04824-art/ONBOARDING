import { z } from 'zod';

const phoneRegex = /^[+]?[0-9\s\-]{8,16}$/;

export const managerInviteSchema = z.object({
  email: z.string().trim().email().max(180),
  displayName: z.string().trim().min(2).max(120),
  role: z.enum(['owner_admin', 'ops_manager', 'kyc_reviewer']).default('ops_manager'),
  region: z.string().trim().min(2).max(80).default('Pan-India'),
});

export const managerUpdateSchema = z.object({
  displayName: z.string().trim().min(2).max(120).optional(),
  role: z.enum(['owner_admin', 'ops_manager', 'kyc_reviewer']).optional(),
  status: z.enum(['active', 'pending', 'suspended']).optional(),
  region: z.string().trim().min(2).max(80).optional(),
});

export const clientCreateSchema = z.object({
  name: z.string().trim().min(2).max(100),
  code: z.string().trim().min(2).max(24).optional(),
  category: z.string().trim().min(2).max(80).default('Quick Commerce'),
  headquarters: z.string().trim().max(100).optional().default(''),
  contactPerson: z.string().trim().max(100).optional().default(''),
  contactPhone: z.string().trim().max(24).optional().default(''),
  isActive: z.boolean().optional().default(true),
});

export const clientUpdateSchema = clientCreateSchema.partial();

export const riderCreateSchema = z.object({
  fullName: z.string().trim().min(2).max(140),
  mobile: z.string().trim().regex(phoneRegex, 'Enter a valid mobile number (8–16 digits).'),
  alternateMobile: z
    .string()
    .trim()
    .refine((v) => !v || phoneRegex.test(v), 'Enter a valid alternate mobile number.')
    .optional()
    .default(''),
  clientId: z.coerce.number().int().positive(),
  motherName: z.string().trim().min(2).max(140),
  motherContact: z
    .string()
    .trim()
    .regex(phoneRegex, "Enter a valid mother's contact number."),
  presentAddress: z.string().trim().min(5).max(500),
  permanentAddress: z.string().trim().max(500).optional().default(''),
  sameAddress: z.boolean().optional().default(false),
  city: z.string().trim().max(100).optional().default(''),
  state: z.string().trim().max(100).optional().default(''),
  pincode: z.string().trim().max(12).optional().default(''),
  vehicleNumber: z.string().trim().max(30).optional().default(''),
  joiningDate: z
    .string()
    .trim()
    .refine((v) => !v || /^\d{4}-\d{2}-\d{2}$/.test(v), 'Joining date must be YYYY-MM-DD.')
    .optional()
    .default(''),
  riderStatus: z.enum(['active', 'inactive']).optional().default('active'),
  kycStatus: z
    .enum(['pending', 'in_review', 'verified', 'rejected', 'suspended'])
    .optional()
    .default('pending'),
  kycNotes: z.string().trim().max(500).optional().default(''),
  trackingConsent: z.boolean().optional().default(false),
  trackingConsentNote: z.string().trim().max(300).optional().default(''),
  lastLat: z.number().min(-90).max(90).nullable().optional(),
  lastLng: z.number().min(-180).max(180).nullable().optional(),
  locationLabel: z.string().trim().max(200).optional().default(''),
  locationSource: z.string().trim().max(30).optional().default(''),
});

export const riderUpdateSchema = riderCreateSchema.partial();

export const kycUpdateSchema = z.object({
  kycStatus: z.enum(['pending', 'in_review', 'verified', 'rejected', 'suspended']),
  kycNotes: z.string().trim().max(500).optional().default(''),
});

export const consentUpdateSchema = z.object({
  trackingConsent: z.boolean(),
  trackingConsentNote: z.string().trim().max(300).optional().default(''),
});

export const locationUpdateSchema = z.object({
  lat: z.number().min(6.0).max(38.0),
  lng: z.number().min(68.0).max(98.0),
  locationLabel: z.string().trim().max(200).optional().default(''),
  locationSource: z.enum(['gps', 'map_pin', 'geocoded', 'manual']).default('map_pin'),
});

export const bulkUpdateRidersSchema = z.object({
  ids: z.array(z.coerce.number().int().positive()).min(1).max(200),
  clientId: z.coerce.number().int().positive().optional(),
  riderStatus: z.enum(['active', 'inactive']).optional(),
  kycStatus: z.enum(['pending', 'in_review', 'verified', 'rejected', 'suspended']).optional(),
  trackingConsent: z.boolean().optional(),
});

export const bulkDeleteRidersSchema = z.object({
  ids: z.array(z.coerce.number().int().positive()).min(1).max(200),
});

export const docVerifySchema = z.object({
  verificationStatus: z.enum(['pending', 'in_review', 'verified', 'rejected']),
  rejectionReason: z.string().trim().max(400).optional().default(''),
});

export const attendanceUpsertSchema = z.object({
  riderId: z.coerce.number().int().positive(),
  attendanceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  status: z.enum(['present', 'absent', 'half_day', 'leave']),
  checkInTime: z.string().trim().max(12).optional().default(''),
  checkOutTime: z.string().trim().max(12).optional().default(''),
  hubName: z.string().trim().max(120).optional().default(''),
  notes: z.string().trim().max(300).optional().default(''),
});

export const attendanceBulkSchema = z.object({
  riderIds: z.array(z.coerce.number().int().positive()).min(1).max(200),
  attendanceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  status: z.enum(['present', 'absent', 'half_day', 'leave']),
  checkInTime: z.string().trim().max(12).optional().default(''),
  hubName: z.string().trim().max(120).optional().default(''),
});

export const mapsGroundingSchema = z.object({
  query: z.string().trim().min(3).max(400),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
});

export const riderOtpRequestSchema = z.object({
  identifier: z.string().trim().min(4, 'Enter your mobile number or Rider ID.').max(64),
});

export const riderOtpVerifySchema = z.object({
  identifier: z.string().trim().min(4).max(64),
  otp: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit verification code.'),
});

export const riderDutyStartSchema = z.object({
  lat: z.number().min(6.0).max(38.0).optional(),
  lng: z.number().min(68.0).max(98.0).optional(),
  accuracyM: z.number().min(0).max(50000).optional(),
  label: z.string().trim().max(200).optional().default(''),
});

export const riderDutyEndSchema = z.object({
  lat: z.number().min(6.0).max(38.0).optional(),
  lng: z.number().min(68.0).max(98.0).optional(),
  label: z.string().trim().max(200).optional().default(''),
});

export const riderGpsPingSchema = z.object({
  lat: z.number().min(6.0).max(38.0),
  lng: z.number().min(68.0).max(98.0),
  accuracyM: z.number().min(0).max(50000).nullable().optional(),
  speedMps: z.number().min(0).max(100).nullable().optional(),
  heading: z.number().min(0).max(360).nullable().optional(),
  label: z.string().trim().max(200).optional().default(''),
});

export const riderGpsStatusSchema = z.object({
  status: z.enum(['gps_disabled', 'permission_denied', 'offline', 'online']),
  message: z.string().trim().max(240).optional().default(''),
});

export const trackingRetentionSchema = z.object({
  retentionDays: z.coerce.number().int().min(7).max(365),
});

export function escapeCsvCell(value: unknown): string {
  const str = String(value ?? '');
  const neutralized = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  return `"${neutralized.replace(/"/g, '""')}"`;
}
