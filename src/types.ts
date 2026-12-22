export type ManagerRole = 'owner_admin' | 'ops_manager' | 'kyc_reviewer';
export type ManagerStatus = 'active' | 'pending' | 'suspended';
export type KycStatus = 'pending' | 'in_review' | 'verified' | 'rejected' | 'suspended';
export type RiderStatus = 'active' | 'inactive';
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

export type ViewId =
  | 'dashboard'
  | 'riders'
  | 'clients'
  | 'kyc'
  | 'tracking'
  | 'attendance'
  | 'managers'
  | 'logs';

export interface Manager {
  id: number;
  email: string;
  displayName: string;
  photoUrl?: string | null;
  role: ManagerRole;
  status: ManagerStatus;
  region: string;
  lastLoginAt?: string | null;
  createdAt: string;
}

export interface ClientItem {
  id: number;
  name: string;
  code: string;
  category: string;
  headquarters: string | null;
  contactPerson: string | null;
  contactPhone: string | null;
  isActive: boolean;
  riderCount: number;
  verifiedCount: number;
  consentedCount?: number;
  createdAt?: string;
}

export interface RiderItem {
  id: number;
  riderCode: string;
  fullName: string;
  mobile: string;
  alternateMobile: string | null;
  clientId: number;
  clientName: string;
  motherName: string;
  motherContact: string;
  presentAddress: string;
  permanentAddress: string;
  sameAddress: boolean;
  city: string | null;
  state: string | null;
  pincode: string | null;
  vehicleNumber: string | null;
  joiningDate: string;
  riderStatus: RiderStatus;
  kycStatus: KycStatus;
  kycNotes: string | null;
  trackingConsent: boolean;
  trackingConsentAt: string | null;
  trackingConsentNote: string | null;
  lastLat: number | null;
  lastLng: number | null;
  locationLabel: string | null;
  locationSource: string | null;
  locationUpdatedAt: string | null;
  docCount?: number;
  verifiedDocCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentAnalysisResult {
  summary: string;
  documentTypeDetected: string;
  holderName: string;
  idNumberMasked: string;
  address: string;
  issueOrExpiryDate: string;
  validityNotes: string;
  warnings: string[];
  keyFacts: Array<{ label: string; value: string }>;
}

export interface RiderDocument {
  id: number;
  riderId: number;
  riderName?: string;
  riderCode?: string;
  clientName?: string;
  docType: DocType;
  docNumberMasked: string | null;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  sha256Hash: string;
  verificationStatus: DocVerificationStatus;
  verifiedAt?: string | null;
  rejectionReason?: string | null;
  aiSummary?: string | null;
  aiExtractedJson?: DocumentAnalysisResult | null;
  fileAvailable?: boolean;
  createdAt: string;
}

export interface StandaloneFile {
  id: number;
  title: string;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  sha256Hash: string;
  aiSummary?: string | null;
  aiExtractedJson?: DocumentAnalysisResult | null;
  createdAt: string;
}

export interface AttendanceRow {
  id: number;
  riderCode: string;
  fullName: string;
  mobile: string;
  city: string | null;
  clientId: number;
  clientName: string;
  kycStatus: KycStatus;
  attendanceId: number | null;
  status: AttendanceStatus | null;
  checkInTime: string | null;
  checkOutTime: string | null;
  hubName: string | null;
  notes: string | null;
}

export interface ActivityLog {
  id: number;
  managerId?: number | null;
  managerEmail: string;
  action: string;
  entityType: string;
  entityId?: string | null;
  summary: string;
  metadata?: Record<string, unknown> | null;
  createdAt: string;
}

export interface DashboardData {
  date: string;
  riders: {
    total: number;
    active: number;
    inactive: number;
    verified: number;
    inReview: number;
    pending: number;
    rejected: number;
    consented: number;
    located: number;
  };
  documents: {
    total: number;
    verified: number;
    pending: number;
    rejected: number;
  };
  attendanceToday: {
    present: number;
    halfDay: number;
    absent: number;
    leave: number;
  };
  managers: {
    active: number;
    pending: number;
  };
  clients: ClientItem[];
  recentActivity: ActivityLog[];
}

export interface GroundedPlace {
  name: string;
  url: string;
  reviewSnippets: string[];
}

export interface TrackingRiderItem {
  id: number;
  riderCode: string;
  fullName: string;
  mobile: string;
  clientId: number;
  clientName: string;
  city: string | null;
  state: string | null;
  kycStatus: KycStatus;
  riderStatus: RiderStatus;
  dutyStatus: DutyStatus;
  gpsStatus: GpsStatus;
  trackingConsent: boolean;
  trackingConsentAt: string | null;
  lastLat: number | null;
  lastLng: number | null;
  lastAccuracyM: number | null;
  lastSpeedMps: number | null;
  lastHeading: number | null;
  locationLabel: string | null;
  locationSource: string | null;
  locationUpdatedAt: string | null;
  todayDistanceKm: number;
}

export interface TrackingResponse {
  trackedRiders: TrackingRiderItem[];
  summary: {
    totalRiders: number;
    consented: number;
    withoutConsent: number;
    consentedNoPin: number;
    onDuty: number;
    online: number;
    offline: number;
    unreadAlerts: number;
  };
}

export interface DutySessionItem {
  id: number;
  riderId: number;
  dutyDate: string;
  status: 'active' | 'completed';
  startedAt: string;
  endedAt: string | null;
  startLat: number | null;
  startLng: number | null;
  startLabel: string | null;
  endLat: number | null;
  endLng: number | null;
  endLabel: string | null;
  distanceKm: number;
  pingCount: number;
}

export interface LocationHistoryPoint {
  id: number;
  sessionId: number | null;
  lat: number;
  lng: number;
  accuracyM: number | null;
  speedMps: number | null;
  heading: number | null;
  source: string;
  label: string | null;
  recordedAt: string;
}

export interface RiderHistoryResponse {
  date: string;
  rider: {
    id: number;
    riderCode: string;
    fullName: string;
    mobile: string;
    clientName: string;
  };
  sessions: DutySessionItem[];
  points: LocationHistoryPoint[];
  totalDistanceKm: number;
}

export interface TrackingAlertItem {
  id: number;
  riderId: number;
  riderName: string;
  riderCode: string;
  clientName: string | null;
  alertType: TrackingAlertType;
  severity: TrackingAlertSeverity;
  message: string;
  isAcknowledged: boolean;
  createdAt: string;
}

export interface RiderAppProfile {
  rider: {
    id: number;
    riderCode: string;
    fullName: string;
    mobile: string;
    clientName: string;
    city: string | null;
    trackingConsent: boolean;
    trackingConsentAt: string | null;
    dutyStatus: DutyStatus;
    gpsStatus: GpsStatus;
    lastLat: number | null;
    lastLng: number | null;
    lastAccuracyM: number | null;
    lastSpeedMps: number | null;
    locationLabel: string | null;
    locationUpdatedAt: string | null;
  };
  activeSession: DutySessionItem | null;
  todayDistanceKm: number;
}
