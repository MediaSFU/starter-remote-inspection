import React, { useEffect, useMemo, useState } from 'react';
import { Helmet } from 'react-helmet-async';
import { QRCodeSVG } from 'qrcode.react';
import {
  CheckCircle2, ClipboardCheck, Copy, ExternalLink, FileText, FolderOpen, HelpCircle, Link2, ScanSearch, ShieldAlert, ShieldCheck,
} from 'lucide-react';
import { INSPECTION_TEMPLATES, getInspectionTemplate } from './inspectionTemplates';
import { buildInspectionLink, sanitizeCaseReference } from './inspectionLink';
import {
  STEP_STATUS_LABEL,
  readEvidencePackage,
  renderInspectionPdf,
  verifyInspectionReport,
} from './inspectionReport';
import { describeGeo } from '../shared/evidence';
import { inspectionRequirements } from './inspectionRequirements';
import './Inspection.css';

function formatTime(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? String(iso) : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/* ── Send a link ─────────────────────────────────────────────────── */

function SendLinkPanel() {
  const [templateId, setTemplateId] = useState(INSPECTION_TEMPLATES[0].id);
  const [caseReference, setCaseReference] = useState('');
  const [inspectorName, setInspectorName] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [link, setLink] = useState('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const template = getInspectionTemplate(templateId);

  const create = (event) => {
    event.preventDefault();
    setCopied(false);
    try {
      setLink(buildInspectionLink({ template: templateId, caseReference, inspectorName, customerName }));
      setError('');
    } catch (err) {
      setLink('');
      setError(err.message);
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
            <label key={item.id} className={item.id === templateId ? 'is-selected' : ''}>
              <input type="radio" name="template" value={item.id} checked={item.id === templateId} onChange={() => { setTemplateId(item.id); setLink(''); }} />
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

function CheckRow({ check }) {
  const Icon = check.ok === true ? CheckCircle2 : check.ok === false ? ShieldAlert : HelpCircle;
  return (
    <li className={`ik-check is-${check.ok === true ? 'ok' : check.ok === false ? 'bad' : 'open'}`}>
      <Icon size={16} aria-hidden="true" />
      <span><strong>{check.label}</strong><small>{check.detail}</small></span>
    </li>
  );
}

function ReportView({ opened }) {
  const { report, files, verification } = opened;
  const requirements = inspectionRequirements(report.steps);
  const urls = useMemo(() => {
    const map = {};
    Object.entries(files).forEach(([name, blob]) => { map[name] = URL.createObjectURL(blob); });
    return map;
  }, [files]);
  useEffect(() => () => Object.values(urls).forEach((url) => URL.revokeObjectURL(url)), [urls]);
  const [pdfBusy, setPdfBusy] = useState(false);

  const photosByStep = useMemo(() => {
    const map = new Map();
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
      const photoBlobs = {};
      (report.photos || []).forEach((photo) => { if (files[photo.file]) photoBlobs[photo.id] = files[photo.file]; });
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
        // eslint-disable-next-line jsx-a11y/media-has-caption
        <video key={recording.id} className="ik-recording" src={urls[recording.file]} controls preload="metadata" />
      ) : null))}

      {(report.transcript || []).length > 0 && (
        <details className="ik-transcript">
          <summary>Transcript ({report.transcript.length} lines)</summary>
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
  const [opened, setOpened] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState(false);

  const open = async (file) => {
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
      setError(err?.message ? `This file could not be opened: ${err.message}` : 'This file could not be opened.');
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
