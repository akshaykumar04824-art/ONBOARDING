import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export type ManagerRole = 'owner_admin' | 'ops_manager' | 'kyc_reviewer';
export type ManagerStatus = 'active' | 'pending' | 'suspended';
export type KycStatus = 'pending' | 'in_review' | 'verified' | 'rejected' | 'suspended';
export type DocType =
  | 'photo'
  | 'aadhaar'
  | 'pan'
  | 'driving_licence'
  | 'bike_rc'
  | 'electricity_bill'
  | 'other';
export type DocVerificationStatus = 'pending' | 'in_review' | 'verified' | 'rejected';
export type AttendanceStatus = 'present' | 'absent' | 'half_day' | 'leave';
export type RiderStatus = 'active' | 'inactive';
export type DutyStatus = 'on_duty' | 'off_duty';
export type GpsStatus = 'online' | 'offline' | 'permission_denied' | 'gps_disabled';
export type TrackingAlertType =
  | 'gps_disabled'
  | 'permission_denied'
  | 'rider_offline'
  | 'no_update'
  | 'duty_started'
  | 'duty_ended';
export type TrackingAlertSeverity = 'info' | 'warning' | 'critical';

export const managers = pgTable(
  'managers',
  {
    id: serial('id').primaryKey(),
    uid: text('uid').unique(),
    email: text('email').notNull().unique(),
    displayName: text('display_name').notNull(),
    photoUrl: text('photo_url'),
    role: text('role').$type<ManagerRole>().notNull().default('ops_manager'),
    status: text('status').$type<ManagerStatus>().notNull().default('pending'),
    region: text('region').notNull().default('Pan-India'),
    invitedById: integer('invited_by_id'),
    lastLoginAt: timestamp('last_login_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [index('managers_status_idx').on(table.status)],
);

export const clients = pgTable('clients', {
  id: serial('id').primaryKey(),
  name: text('name').notNull().unique(),
  code: text('code').notNull().unique(),
  category: text('category').notNull().default('Quick Commerce'),
  headquarters: text('headquarters').default(''),
  contactPerson: text('contact_person').default(''),
  contactPhone: text('contact_phone').default(''),
  isActive: boolean('is_active').notNull().default(true),
  createdById: integer('created_by_id').references(() => managers.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const riders = pgTable(
  'riders',
  {
    id: serial('id').primaryKey(),
    riderCode: text('rider_code').notNull().unique(),
    fullName: text('full_name').notNull(),
    mobile: text('mobile').notNull(),
    alternateMobile: text('alternate_mobile').default(''),
    clientId: integer('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'restrict' }),
    motherName: text('mother_name').notNull(),
    motherContact: text('mother_contact').notNull(),
    presentAddress: text('present_address').notNull(),
    permanentAddress: text('permanent_address').notNull(),
    sameAddress: boolean('same_address').notNull().default(false),
    city: text('city').default(''),
    state: text('state').default(''),
    pincode: text('pincode').default(''),
    vehicleNumber: text('vehicle_number').default(''),
    joiningDate: text('joining_date').default('').notNull(),
    riderStatus: text('rider_status').$type<RiderStatus>().notNull().default('active'),
    kycStatus: text('kyc_status').$type<KycStatus>().notNull().default('pending'),
    kycNotes: text('kyc_notes').default(''),
    trackingConsent: boolean('tracking_consent').notNull().default(false),
    trackingConsentAt: timestamp('tracking_consent_at'),
    trackingConsentNote: text('tracking_consent_note').default(''),
    lastLat: doublePrecision('last_lat'),
    lastLng: doublePrecision('last_lng'),
    lastAccuracyM: doublePrecision('last_accuracy_m'),
    lastSpeedMps: doublePrecision('last_speed_mps'),
    lastHeading: doublePrecision('last_heading'),
    dutyStatus: text('duty_status').$type<DutyStatus>().notNull().default('off_duty'),
    gpsStatus: text('gps_status').$type<GpsStatus>().notNull().default('offline'),
    activeSessionId: integer('active_session_id'),
    locationLabel: text('location_label').default(''),
    locationSource: text('location_source').default(''),
    locationUpdatedAt: timestamp('location_updated_at'),
    createdById: integer('created_by_id').references(() => managers.id, { onDelete: 'set null' }),
    updatedById: integer('updated_by_id').references(() => managers.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('riders_client_idx').on(table.clientId),
    index('riders_status_idx').on(table.riderStatus),
    index('riders_duty_status_idx').on(table.dutyStatus),
    index('riders_kyc_status_idx').on(table.kycStatus),
    index('riders_mobile_idx').on(table.mobile),
    index('riders_consent_idx').on(table.trackingConsent),
  ],
);

export const riderDocuments = pgTable(
  'rider_documents',
  {
    id: serial('id').primaryKey(),
    riderId: integer('rider_id')
      .notNull()
      .references(() => riders.id, { onDelete: 'cascade' }),
    docType: text('doc_type').$type<DocType>().notNull(),
    docNumberMasked: text('doc_number_masked').default(''),
    docNumberEnc: text('doc_number_enc').default(''),
    originalFilename: text('original_filename').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    storagePath: text('storage_path').notNull(),
    encryptedData: text('encrypted_data'),
    encryptionIv: text('encryption_iv').notNull(),
    encryptionTag: text('encryption_tag').notNull(),
    sha256Hash: text('sha256_hash').notNull(),
    verificationStatus: text('verification_status')
      .$type<DocVerificationStatus>()
      .notNull()
      .default('pending'),
    verifiedById: integer('verified_by_id').references(() => managers.id, { onDelete: 'set null' }),
    verifiedAt: timestamp('verified_at'),
    rejectionReason: text('rejection_reason').default(''),
    aiSummary: text('ai_summary').default(''),
    aiExtractedJson: jsonb('ai_extracted_json'),
    uploadedById: integer('uploaded_by_id').references(() => managers.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('rider_docs_rider_idx').on(table.riderId),
    index('rider_docs_type_idx').on(table.docType),
    index('rider_docs_status_idx').on(table.verificationStatus),
  ],
);

export const standaloneFiles = pgTable('standalone_files', {
  id: serial('id').primaryKey(),
  title: text('title').notNull(),
  originalFilename: text('original_filename').notNull(),
  mimeType: text('mime_type').notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  storagePath: text('storage_path').notNull(),
  encryptedData: text('encrypted_data'),
  encryptionIv: text('encryption_iv').notNull(),
  encryptionTag: text('encryption_tag').notNull(),
  sha256Hash: text('sha256_hash').notNull(),
  aiSummary: text('ai_summary').default(''),
  aiExtractedJson: jsonb('ai_extracted_json'),
  uploadedById: integer('uploaded_by_id').references(() => managers.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const attendanceRecords = pgTable(
  'attendance_records',
  {
    id: serial('id').primaryKey(),
    riderId: integer('rider_id')
      .notNull()
      .references(() => riders.id, { onDelete: 'cascade' }),
    clientId: integer('client_id').references(() => clients.id, { onDelete: 'set null' }),
    attendanceDate: text('attendance_date').notNull(),
    status: text('status').$type<AttendanceStatus>().notNull().default('present'),
    checkInTime: text('check_in_time').default(''),
    checkOutTime: text('check_out_time').default(''),
    hubName: text('hub_name').default(''),
    notes: text('notes').default(''),
    markedById: integer('marked_by_id').references(() => managers.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('attendance_rider_date_uniq').on(table.riderId, table.attendanceDate),
    index('attendance_date_idx').on(table.attendanceDate),
  ],
);

export const activityLogs = pgTable(
  'activity_logs',
  {
    id: serial('id').primaryKey(),
    managerId: integer('manager_id').references(() => managers.id, { onDelete: 'set null' }),
    managerEmail: text('manager_email').notNull(),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').default(''),
    summary: text('summary').notNull(),
    metadata: jsonb('metadata'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('activity_logs_created_idx').on(table.createdAt),
    index('activity_logs_entity_idx').on(table.entityType),
  ],
);

export const appConfig = pgTable('app_config', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const dutySessions = pgTable(
  'duty_sessions',
  {
    id: serial('id').primaryKey(),
    riderId: integer('rider_id')
      .notNull()
      .references(() => riders.id, { onDelete: 'cascade' }),
    clientId: integer('client_id').references(() => clients.id, { onDelete: 'set null' }),
    dutyDate: text('duty_date').notNull(),
    status: text('status').$type<'active' | 'completed'>().notNull().default('active'),
    startedAt: timestamp('started_at').defaultNow().notNull(),
    endedAt: timestamp('ended_at'),
    startLat: doublePrecision('start_lat'),
    startLng: doublePrecision('start_lng'),
    startLabel: text('start_label').default(''),
    endLat: doublePrecision('end_lat'),
    endLng: doublePrecision('end_lng'),
    endLabel: text('end_label').default(''),
    distanceKm: doublePrecision('distance_km').notNull().default(0),
    pingCount: integer('ping_count').notNull().default(0),
    consentSnapshot: boolean('consent_snapshot').notNull().default(true),
  },
  (table) => [
    index('duty_sessions_rider_date_idx').on(table.riderId, table.dutyDate),
    index('duty_sessions_status_idx').on(table.status),
  ],
);

export const riderLocationHistory = pgTable(
  'rider_location_history',
  {
    id: serial('id').primaryKey(),
    riderId: integer('rider_id')
      .notNull()
      .references(() => riders.id, { onDelete: 'cascade' }),
    sessionId: integer('session_id').references(() => dutySessions.id, { onDelete: 'cascade' }),
    lat: doublePrecision('lat').notNull(),
    lng: doublePrecision('lng').notNull(),
    accuracyM: doublePrecision('accuracy_m'),
    speedMps: doublePrecision('speed_mps'),
    heading: doublePrecision('heading'),
    source: text('source').notNull().default('mobile_gps'),
    label: text('label').default(''),
    recordedAt: timestamp('recorded_at').defaultNow().notNull(),
  },
  (table) => [
    index('rider_loc_hist_rider_time_idx').on(table.riderId, table.recordedAt),
    index('rider_loc_hist_session_idx').on(table.sessionId),
    index('rider_loc_hist_recorded_idx').on(table.recordedAt),
  ],
);

export const trackingAlerts = pgTable(
  'tracking_alerts',
  {
    id: serial('id').primaryKey(),
    riderId: integer('rider_id')
      .notNull()
      .references(() => riders.id, { onDelete: 'cascade' }),
    clientId: integer('client_id').references(() => clients.id, { onDelete: 'set null' }),
    alertType: text('alert_type').$type<TrackingAlertType>().notNull(),
    severity: text('severity').$type<TrackingAlertSeverity>().notNull().default('info'),
    message: text('message').notNull(),
    isAcknowledged: boolean('is_acknowledged').notNull().default(false),
    acknowledgedById: integer('acknowledged_by_id').references(() => managers.id, { onDelete: 'set null' }),
    acknowledgedAt: timestamp('acknowledged_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('tracking_alerts_created_idx').on(table.createdAt),
    index('tracking_alerts_ack_idx').on(table.isAcknowledged),
    index('tracking_alerts_rider_idx').on(table.riderId),
  ],
);

export const riderOtpSessions = pgTable(
  'rider_otp_sessions',
  {
    id: serial('id').primaryKey(),
    riderId: integer('rider_id')
      .notNull()
      .references(() => riders.id, { onDelete: 'cascade' }),
    mobile: text('mobile').notNull(),
    otpHash: text('otp_hash').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    attempts: integer('attempts').notNull().default(0),
    used: boolean('used').notNull().default(false),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('rider_otp_rider_idx').on(table.riderId)],
);
