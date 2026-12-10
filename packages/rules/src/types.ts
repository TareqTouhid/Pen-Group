export const SECTIONS = ['Documents', 'Personal & contact', 'Education & experience', 'Passport'] as const;
export type SectionIndex = 0 | 1 | 2 | 3;

export type DocCategory = 'passport' | 'english' | 'academic' | 'work';
export const DOC_CATEGORIES: DocCategory[] = ['passport', 'english', 'academic', 'work'];
export const DOCS: Record<DocCategory, { title: string; required: boolean }> = {
  passport: { title: 'Passport', required: true },
  english: { title: 'English proficiency evidence', required: true },
  academic: { title: 'Academic documents', required: false },
  work: { title: 'Work experience evidence', required: false },
};

/** Every editable profile field is a string. An empty string means "not provided". */
export const FIELD_KEYS = [
  'first', 'last', 'nationality', 'dob', 'gender', 'marital',
  'email', 'phone', 'emergency', 'address', 'city',
  'qual', 'institution', 'completionYear', 'academicResult',
  'english', 'score', 'course', 'intake', 'destination',
  'work', 'jobTitle', 'company',
  'passport', 'expiry',
] as const;
export type FieldKey = (typeof FIELD_KEYS)[number];

/** Fields whose change invalidates a previous passport verification. */
export const PASSPORT_IDENTITY_FIELDS: FieldKey[] = ['first', 'last', 'nationality', 'dob', 'gender', 'passport', 'expiry'];
export const ENGLISH_FIELDS: FieldKey[] = ['english', 'score'];

export interface Student extends Record<FieldKey, string> {
  id: number;
  /** Application deadline set by the institution. null = unknown; never estimated. */
  applicationDeadline: string | null;
  passportVerified: boolean;
  englishVerified: boolean;
  /** DOB on the passport at the moment it was verified. */
  verifiedDob: string;
  renewalFollowUp: boolean;
  converted: boolean;
}

export interface EvidenceFile {
  id: number | string;
  category: DocCategory;
  name: string;
  size: number;
  mime?: string;
  /** SHA-256 of the file contents. Used to detect identical uploads. */
  hash: string | null;
  sample?: boolean;
}

export interface EducationRecord {
  id: number | string;
  qualification: string;
  institution: string;
  year: string;
  /** Date of birth exactly as written on this record. */
  dob: string;
}

export interface DiscrepancySource {
  key: string; // 'passport' | 'record:<id>' | 'profile'
  label: string;
  value: string;
}

/** A discrepancy is stored once and linked to every field it affects. */
export interface Discrepancy {
  id: number | string;
  kind: 'dob';
  fields: FieldKey[];
  sources: DiscrepancySource[];
  status: 'open' | 'resolved';
  decision?: string;
  reason?: string;
}

export type Severity = 'missing' | 'error' | 'warning';
export type ConversionCheckId = 'fields' | 'evidence' | 'verified' | 'conflicts' | 'saved' | 'noEdit';

export interface Issue {
  id: string;
  section: SectionIndex;
  title: string;
  detail: string;
  severity: Severity;
  /** Blocking issues stop conversion. Warnings never do. */
  blocking: boolean;
  fieldKey?: FieldKey;
  check: ConversionCheckId | null;
}

export interface RuleInput {
  student: Student;
  files: EvidenceFile[];
  discrepancies: Discrepancy[];
}

export interface RuleContext {
  /** ISO date (YYYY-MM-DD) treated as "today". Injected so rules stay deterministic. */
  today: string;
}

export interface ConversionCheck {
  id: ConversionCheckId;
  label: string;
  met: boolean;
}

export interface ConversionState {
  checks: ConversionCheck[];
  canConvert: boolean;
  blockers: Issue[];
}

export type StudentStatus = 'Ready to convert' | 'Missing fields' | 'Needs attention' | 'In progress' | 'Converted';
