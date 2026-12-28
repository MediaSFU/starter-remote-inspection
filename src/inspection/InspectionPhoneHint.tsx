import { useId, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { Copy, QrCode, Smartphone } from 'lucide-react';
import { buildInspectionLink } from './inspectionLink.ts';
import type { InspectionLink } from './types.ts';
import './InspectionPhoneHint.css';

// A suggestion, not a gate or a claim that a rear camera exists. Includes iPads
// using a desktop user agent; a narrow desktop window is not a mobile device.
export function isInspectionMobile(nav: Partial<Pick<Navigator, 'userAgent' | 'platform' | 'maxTouchPoints' | 'userAgentData'>> = typeof navigator === 'undefined' ? {} : navigator): boolean {
  return nav.userAgentData?.mobile === true
    || /Android|iPhone|iPad|iPod|Mobile|Tablet/i.test(nav.userAgent || '')
    || (/Mac/i.test(`${nav.platform || ''} ${nav.userAgent || ''}`) && (nav.maxTouchPoints ?? 0) > 1);
}

export function inspectionPhoneLink(link: InspectionLink, origin: string): string {
  try {
    const site = new URL(origin);
    const host = site.hostname.toLowerCase();
    if (site.protocol !== 'https:' || site.username || site.password || site.search || site.hash
      || !['', '/'].includes(site.pathname) || host === 'localhost' || host.endsWith('.localhost')
      || /^127\./.test(host) || ['[::1]', '0.0.0.0'].includes(host)) return '';
    return buildInspectionLink({ origin: site.origin, template: link.template.id,
      caseReference: link.caseReference, inspectorName: link.inspectorName, customerName: link.customerName });
  } catch (_) { return ''; }
}

export default function InspectionPhoneHint({ link, allowContinue = false }: { link: InspectionLink; allowContinue?: boolean }) {
  const [mobile] = useState(() => isInspectionMobile());
  const [open, setOpen] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [testOrigin, setTestOrigin] = useState('');
  const [chosenOrigin, setChosenOrigin] = useState('');
  const [notice, setNotice] = useState('');
  const id = useId();
  const currentOrigin = typeof window === 'undefined' ? '' : window.location.origin;
  const localLink = inspectionPhoneLink(link, currentOrigin);
  const phoneLink = localLink || inspectionPhoneLink(link, chosenOrigin);
  const copy = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(phoneLink);
      setNotice('Inspection link copied. Open it on your phone or tablet.');
    } catch (_) { setNotice('Could not copy automatically. Select and copy the inspection link below.'); }
  };
  if (mobile) return <p className="inspection-phone-tip"><Smartphone size={17} aria-hidden="true" /> Use your rear camera, if available, for clearer objects and labels.</p>;
  if (dismissed) return <p className="inspection-phone-tip">Continuing on this computer. You can use any available camera.</p>;
  return <aside className="inspection-phone" aria-label="Open inspection on your phone">
    <div className="inspection-phone__intro"><Smartphone size={20} aria-hidden="true" /><div>
      <strong>Better on your phone</strong>
      <p>A phone or tablet with a rear camera makes objects and labels easier to show. This computer still works.</p>
    </div></div>
    <div className="inspection-phone__actions">
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}><QrCode size={16} aria-hidden="true" />{open ? 'Hide QR code' : 'Open on phone'}</button>
      {allowContinue && <button type="button" onClick={() => setDismissed(true)}>Continue on this computer</button>}
    </div>
    {open && <div id={id} className="inspection-phone__handoff">
      {!localLink && <div className="inspection-phone__local">
        <p>This local or HTTP address will not open securely on your phone. Enter the HTTPS address where this page also runs.</p>
        <label htmlFor={`${id}-origin`}>Reachable HTTPS site origin</label>
        <div className="inspection-phone__origin">
          <input id={`${id}-origin`} type="url" value={testOrigin} placeholder="https://your-site.example" onChange={event => setTestOrigin(event.target.value)} />
          <button type="button" onClick={() => {
            if (!inspectionPhoneLink(link, testOrigin)) { setNotice('Enter an HTTPS site origin without a path, sign-in details or localhost.'); return; }
            setChosenOrigin(testOrigin); setNotice('');
          }}>Use this site</button>
        </div>
      </div>}
      {phoneLink && <>
        <div className="inspection-phone__qr"><QRCodeSVG value={phoneLink} size={132} bgColor="#ffffff" fgColor="#03151a" includeMargin role="img" aria-label="Scan to open this inspection on your phone" /></div>
        <div className="inspection-phone__link">
          <p>Scan with your phone camera. The template and case stay the same; consent happens on the device you choose.</p>
          <label htmlFor={`${id}-link`}>Inspection link</label>
          <input id={`${id}-link`} readOnly value={phoneLink} onFocus={event => event.target.select()} />
          <button type="button" onClick={copy}><Copy size={16} aria-hidden="true" />Copy link</button>
        </div>
        <p className="inspection-phone__privacy">The QR code is generated here, not by an external service. Only the link details transfer—not consent, photos or a running inspection.</p>
      </>}
      {notice && <p className="inspection-phone__notice" role="status">{notice}</p>}
    </div>}
  </aside>;
}
