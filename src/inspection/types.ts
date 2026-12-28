import type { AgentSession } from '../agent/useAgentSession.tsx';
import type { AuditEntry, ClockCheck, EvidenceRecording, EvidenceStill, GeoReading } from '../evidence/index.ts';

export type CameraHint = 'torch' | 'zoom' | 'closer';

export interface InspectionStep {
  readonly id: string;
  readonly title: string;
  /** What the customer is asked to show. */
  readonly prompt: string;
  /** What the guide checks before it calls the step done. */
  readonly check: string;
  /** The step needs a photo. */
  readonly still: boolean;
  readonly hint: CameraHint | null;
  readonly required: boolean;
}

export interface InspectionTemplate {
  readonly id: string;
  readonly version: number;
  readonly title: string;
  readonly audience: string;
  readonly steps: readonly InspectionStep[];
}

/** What the customer's link carries. */
export interface InspectionLink {
  readonly template: InspectionTemplate;
  readonly caseReference: string;
  readonly inspectorName: string;
  readonly customerName: string;
}

export interface Consent {
  ai: boolean;
  recording: boolean;
  location: boolean;
  at: string;
}

export type StepStatus = 'pending' | 'captured' | 'verified' | 'skipped';

/** One step in the report. Reports from before 2026-10 have no `required`. */
export interface StepRecord {
  id: string;
  title: string;
  required?: boolean;
  photoRequired?: boolean;
  status: StepStatus;
  finding: string;
  /** Ids of the photos taken for this step. */
  photos: string[];
}

/** What is known about a photo besides its bytes. */
export type PhotoFacts = Omit<EvidenceStill, 'blob' | 'camera'> & {
  id: string;
  stepId: string;
  geo?: GeoReading | null;
  camera?: EvidenceStill['camera'] | null;
};

/** A photo on the customer's page, with an address to show it. */
export type EvidencePhoto = PhotoFacts & { url: string };

/** A photo in report.json. */
export type PhotoRecord = PhotoFacts & { file: string };

export type RecordingFacts = Omit<EvidenceRecording, 'blob'> & { id?: string };

/** A recording in report.json. */
export type RecordingRecord = RecordingFacts & { id: string; file: string };

export interface TranscriptLine {
  at: string;
  speaker: string;
  text: string;
}

export type SummarySource = 'ai-guide' | 'kit';

export interface DeviceFacts {
  userAgent: string;
  language: string;
  timezone: string;
}

/** What is known about the visit as a whole. */
export interface InspectionMeta {
  template: Pick<InspectionTemplate, 'id' | 'version' | 'title'>;
  caseReference: string;
  sessionId: string;
  inspectorName?: string;
  customerName?: string;
  startedAt: string;
  completedAt?: string;
  device?: DeviceFacts | null;
  clock?: ClockCheck | null;
  consent?: Consent | null;
  location?: GeoReading | null;
  summarySource?: SummarySource | null;
}

/** The part of the report that the seal covers. */
export interface ReportBody {
  steps: StepRecord[];
  photos: PhotoRecord[];
  recordings: RecordingRecord[];
  transcript: TranscriptLine[];
  summary: string;
}

export interface InspectionReport extends ReportBody {
  schema: string;
  case: {
    reference: string;
    sessionId: string;
    template: { id: string; version: number; title: string };
    inspector: string | null;
    customer: string | null;
  };
  startedAt: string;
  completedAt?: string;
  device: DeviceFacts | null;
  clock: ClockCheck | null;
  consent: Consent | null;
  location: GeoReading | null;
  summarySource: SummarySource | null;
  audit: { subject: string; head: string | null; entries: AuditEntry[] };
}

/** What the customer page has in hand once the inspection is finished. */
export interface FinishedInspection {
  report: InspectionReport;
  pdfBlob: Blob;
  packageBlob: Blob;
  recordingBlobs: Blob[];
  photos: EvidencePhoto[];
}

export type AgentMessage = AgentSession['messages'][number];

/** The parts of the agent session that collecting evidence needs. */
export type EvidenceSession = Pick<AgentSession, 'messages' | 'selfVideoRef' | 'getLocalVideoTrack' | 'getLocalAudioTrack' | 'swapCamera'>;
