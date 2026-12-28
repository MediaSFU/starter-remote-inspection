import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { Helmet } from 'react-helmet-async';
import { QRCodeSVG } from 'qrcode.react';
import {
  CheckCircle2, ClipboardCheck, Copy, ExternalLink, FileText, FolderOpen, HelpCircle, Link2, ScanSearch, ShieldAlert, ShieldCheck,
} from 'lucide-react';
import { INSPECTION_TEMPLATES } from './inspectionTemplates.ts';
import { buildInspectionLink, sanitizeCaseReference } from './inspectionLink.ts';
import {
  STEP_STATUS_LABEL,
  readEvidencePackage,
  renderInspectionPdf,
  verifyInspectionReport,
} from './inspectionReport.ts';
import type { ReportCheck, ReportVerification } from './inspectionReport.ts';
import { describeGeo } from '../evidence/index.ts';
import { inspectionRequirements } from './inspectionRequirements.ts';
import { downloadBlob } from './downloadBlob.ts';
import type { InspectionReport, PhotoRecord } from './types.ts';
import './Inspection.css';

function formatTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/* ── Send a link ─────────────────────────────────────────────────── */

function SendLinkPanel() {
  const [template, setTemplate] = useState(INSPECTION_TEMPLATES[0]!);
  const [caseReference, setCaseReference] = useState('');
  const [inspectorName, setInspectorName] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [link, setLink] = useState('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  const create = (event: FormEvent) => {
    event.preventDefault();
    setCopied(false);
    try {
      setLink(buildInspectionLink({ template: template.id, caseReference, inspectorName, customerName }));
      setError('');
    } catch (err) {
      setLink('');
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch (_) {
      setCopied(false);
    }
  };

  return (
    <section className="ik-panel" aria-labelledby="ik-send-title">
      <div className="ik-panel-head">
        <span className="ik-panel-icon"><Link2 size={18} aria-hidden="true" /></span>
        <div>
          <h2 id="ik-send-title">Send an inspection link</h2>
          <p>The customer opens it on their phone, no app needed. A guide walks them through the checklist.</p>
        </div>
      </div>
      <form className="ik-form" onSubmit={create}>
        <fieldset className="ik-templates">
          <legend>Inspection type</legend>
          <div className="ik-template-grid">
          {INSPECTION_TEMPLATES.map((item) => (
            <label key={item.id} className={item === template ? 'is-selected' : ''}>
              <input type="radio" name="template" value={item.id} checked={item === template} onChange={() => { setTemplate(item); setLink(''); }} />
              <strong>{item.title}</strong>
              <small>{item.steps.length} steps · {item.audience}</small>
            </label>
          ))}
          </div>
        </fieldset>
        <div className="ik-fields">
          <label>
            <span>Case reference</span>
            <input value={caseReference} onChange={(e) => { setCaseReference(e.target.value); setLink(''); }} onBlur={() => setCaseReference((v) => sanitizeCaseReference(v) || v)} placeholder="CLM-2026-0042" maxLength={40} required />
          </label>
          <label>
            <span>Your name</span>
            <input value={inspectorName} onChange={(e) => { setInspectorName(e.target.value); setLink(''); }} placeholder="Shown to the customer" maxLength={32} />
          </label>
          <label>
            <span>Customer name <em>optional</em></span>
            <input value={customerName} onChange={(e) => { setCustomerName(e.target.value); setLink(''); }} placeholder="Used in the greeting" maxLength={32} />
          </label>
        </div>
        {error && <p className="ik-error" role="alert">{error}</p>}
        <button type="submit" className="ik-primary">Create link</button>
      </form>

      {link && (
        <div className="ik-link-result">
          <div className="ik-qr" aria-hidden="true"><QRCodeSVG value={link} size={132} bgColor="#ffffff" fgColor="#03151a" includeMargin /></div>
          <div className="ik-link-copy">
            <code>{link}</code>
            <div className="ik-row">
              <button type="button" className="ik-secondary" onClick={copy}><Copy size={16} aria-hidden="true" /> {copied ? 'Copied' : 'Copy link'}</button>
              <a className="ik-secondary" href={link} target="_blank" rel="noopener noreferrer"><ExternalLink size={16} aria-hidden="true" /> Open</a>
            </div>
            <p className="ik-fine">Send it by SMS, email or WhatsApp. The customer sends back the evidence package; open it on the right to check it.</p>
          </div>
        </div>
      )}

      <details className="ik-steps-preview">
        <summary>What the customer will be asked ({template.steps.length} steps)</summary>
        <ol>
          {template.steps.map((step) => (
            <li key={step.id}><strong>{step.title} · {step.required ? 'Required' : 'Optional'}.</strong> {step.prompt} <small>Guide checks: {step.check}</small></li>
          ))}
        </ol>
      </details>
    </section>
  );
}

/* ── Review a report ─────────────────────────────────────────────── */

interface OpenedReport {
  name: string;
  report: InspectionReport;
  files: Record<string, Blob>;
  verification: ReportVerification;
}

function CheckRow({ check }: { check: ReportCheck }) {
  const Icon = check.ok === true ? CheckCircle2 : check.ok === false ? ShieldAlert : HelpCircle;
  return (
    <li className={`ik-check is-${check.ok === true ? 'ok' : check.ok === false ? 'bad' : 'open'}`}>
      <Icon size={16} aria-hidden="true" />
      <span><strong>{check.label}</strong><small>{check.detail}</small></span>
    </li>
  );
}

function ReportView({ opened }: { opened: OpenedReport }) {
  const { report, files, verification } = opened;
  const requirements = inspectionRequirements(report.steps);
  const urls = useMemo(() => {
    const map: Record<string, string> = {};
    Object.entries(files).forEach(([name, blob]) => { map[name] = URL.createObjectURL(blob); });
    return map;
  }, [files]);
  useEffect(() => () => Object.values(urls).forEach((url) => URL.revokeObjectURL(url)), [urls]);
  const [pdfBusy, setPdfBusy] = useState(false);

  const photosByStep = useMemo(() => {
    const map = new Map<string, PhotoRecord[]>();
    (report.photos || []).forEach((photo) => map.set(photo.stepId, [...(map.get(photo.stepId) || []), photo]));
    return map;
  }, [report]);

  const pdf = async () => {
    if (files['report.pdf']) {
      downloadBlob(files['report.pdf'], `inspection-${report.case.reference}.pdf`);
      return;
    }
    setPdfBusy(true);
    try {
      const photoBlobs: Record<string, Blob> = {};
      (report.photos || []).forEach((photo) => { const file = files[photo.file]; if (file) photoBlobs[photo.id] = file; });
      downloadBlob(await renderInspectionPdf(report, { photoBlobs }), `inspection-${report.case.reference}.pdf`);
    } finally {
      setPdfBusy(false);
    }
  };

  return (
    <div className="ik-report">
      <div className={`ik-verdict is-${!verification.ok ? 'bad' : verification.complete ? 'ok' : 'open'}`}>
        {!verification.ok ? <ShieldAlert size={20} aria-hidden="true" /> : verification.complete ? <ShieldCheck size={20} aria-hidden="true" /> : <HelpCircle size={20} aria-hidden="true" />}
        <div>
          <strong>{!verification.ok ? 'Evidence verification failed' : verification.complete ? 'Package checks passed' : 'Report checks passed; files unverified'}</strong>
          <small>{!verification.ok ? 'A file or audit check failed. Review the details below.' : verification.complete ? 'The audit trail, seal and supplied files match. These checks do not establish who created the package.' : 'Open the complete evidence ZIP to verify attachment bytes and the manifest.'}</small>
        </div>
      </div>
      <ul className="ik-checks">{verification.checks.map((check) => <CheckRow key={check.id} check={check} />)}</ul>

      <dl className="ik-facts">
        <div><dt>Case</dt><dd>{report.case.reference}</dd></div>
        <div><dt>Type</dt><dd>{report.case.template.title}</dd></div>
        <div><dt>Completed</dt><dd>{formatTime(report.completedAt)}</dd></div>
        <div><dt>Location</dt><dd>{describeGeo(report.location)}</dd></div>
        <div><dt>Device clock</dt><dd>{report.clock?.status === 'ok' ? `${Math.round(report.clock.deviceOffsetMs / 1000)} s from server time` : 'Not checked'}</dd></div>
        <div><dt>Customer</dt><dd>{report.case.customer || '—'}</dd></div>
      </dl>

      {report.summary && <p className="ik-summary">{report.summary}</p>}
      {requirements.specified && <p className={requirements.complete ? 'ik-fine' : 'ik-note'}>{requirements.complete ? 'All required evidence is confirmed.' : `Incomplete inspection: ${requirements.missing.map((step) => step.title).join(', ')} still required. File integrity checks do not mean the inspection is complete.`}</p>}
      {(report.recordings || []).some((recording) => recording.error) && <p className="ik-note">Recording was interrupted. Check the saved portion and duration before using this evidence.</p>}

      <ol className="ik-findings">
        {report.steps.map((step, index) => (
          <li key={step.id}>
            <div className="ik-finding-head">
              <strong>{index + 1}. {step.title}</strong>
              <span className={`ik-status is-${step.status}`}>{STEP_STATUS_LABEL[step.status] || step.status}</span>
            </div>
            {step.finding && <p>{step.finding}</p>}
            <div className="ik-finding-photos">
              {(photosByStep.get(step.id) || []).map((photo) => (
                <figure key={photo.id}>
                  {urls[photo.file] ? <img src={urls[photo.file]} alt={`${step.title}, evidence ${photo.id}`} /> : <div className="ik-photo-missing">Photo in package</div>}
                  <figcaption>{formatTime(photo.capturedAt)} · {describeGeo(photo.geo)}</figcaption>
                </figure>
              ))}
            </div>
          </li>
        ))}
      </ol>

      {(report.recordings || []).map((recording) => (urls[recording.file] ? (
        <video key={recording.id} className="ik-recording" src={urls[recording.file]} controls preload="metadata" />
      ) : null))}

      {(report.transcript || []).length > 0 && (
        <details className="ik-transcript">
          <summary>Transcript ({report.transcript.length} line{report.transcript.length === 1 ? '' : 's'})</summary>
          <ol>{report.transcript.map((line, i) => <li key={`${line.at}-${i}`}><b>{line.speaker}</b> {line.text}</li>)}</ol>
        </details>
      )}

      <div className="ik-row">
        <button type="button" className="ik-secondary" onClick={pdf} disabled={pdfBusy}><FileText size={16} aria-hidden="true" /> {pdfBusy ? 'Building PDF…' : 'PDF'}</button>
        <button type="button" className="ik-secondary" onClick={() => downloadBlob(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }), `inspection-${report.case.reference}.json`)}>JSON</button>
      </div>
    </div>
  );
}

function ReviewPanel() {
  const [opened, setOpened] = useState<OpenedReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState(false);

  const open = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError('');
    try {
      const contents = await readEvidencePackage(file);
      const { report, files } = contents;
      const verification = await verifyInspectionReport(report, contents);
      setOpened({ name: file.name, report, files, verification });
    } catch (err) {
      setOpened(null);
      setError(err instanceof Error && err.message ? `This file could not be opened: ${err.message}` : 'This file could not be opened.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="ik-panel" aria-labelledby="ik-review-title">
      <div className="ik-panel-head">
        <span className="ik-panel-icon"><ClipboardCheck size={18} aria-hidden="true" /></span>
        <div>
          <h2 id="ik-review-title">Check a returned inspection</h2>
          <p>Open the evidence package (.zip) or report (.json) the customer sent. Every photo, finding and the recording is checked against the audit trail.</p>
        </div>
      </div>
      <label
        className={`ik-drop${dragging ? ' is-dragging' : ''}`}
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => { e.preventDefault(); setDragging(false); open(e.dataTransfer.files?.[0]); }}
      >
        <input type="file" accept=".zip,.json,application/zip,application/json" onChange={(e) => open(e.target.files?.[0])} />
        <FolderOpen size={20} aria-hidden="true" />
        <span>{busy ? 'Checking…' : opened ? `${opened.name}, choose another` : 'Drop the package here or choose a file'}</span>
      </label>
      {error && <p className="ik-error" role="alert">{error}</p>}
      {opened ? <ReportView opened={opened} /> : (
        <p className="ik-empty"><ScanSearch size={16} aria-hidden="true" /> Reports appear here with their checks, findings, photos and recording.</p>
      )}
    </section>
  );
}

export default function InspectorConsolePage() {
  return (
    <main className="ik ik-console">
      <Helmet>
        <title>Inspector console | MediaSFU</title>
        <meta name="robots" content="noindex, nofollow" />
      </Helmet>
      <header className="ik-hero">
        <span className="ik-hero-icon"><ScanSearch size={22} aria-hidden="true" /></span>
        <div>
          <p className="ik-eyebrow">Remote inspection</p>
          <h1>Inspector console</h1>
          <p>Send a customer a link, let the guide collect what you need, and check the evidence that comes back.</p>
        </div>
      </header>
      <div className="ik-console-grid">
        <SendLinkPanel />
        <ReviewPanel />
      </div>
    </main>
  );
}
