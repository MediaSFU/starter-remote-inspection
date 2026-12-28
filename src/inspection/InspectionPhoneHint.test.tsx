import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import InspectionPhoneHint, { inspectionPhoneLink, isInspectionMobile } from './InspectionPhoneHint.tsx';
import { getInspectionTemplate } from './inspectionTemplates.ts';

jest.mock('qrcode.react', () => ({ QRCodeSVG: ({ value, 'aria-label': label }: { value: string; 'aria-label': string }) => <svg role="img" aria-label={label} data-link={value} /> }));
const link = { template: getInspectionTemplate('general-visual')!, caseReference: 'CASE-12', inspectorName: 'Alex', customerName: 'Sam' };
beforeEach(() => {
  Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Windows Desktop Browser' });
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Win32' });
  Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: 0 });
  Object.defineProperty(navigator, 'userAgentData', { configurable: true, value: undefined });
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: jest.fn(async () => {}) } });
});

test.each([
  [{ userAgentData: { mobile: true } }, true],
  [{ userAgent: 'iPhone' }, true],
  [{ userAgent: 'Android Tablet' }, true],
  [{ userAgent: 'Macintosh', platform: 'MacIntel', maxTouchPoints: 5 }, true],
  [{ userAgent: 'Macintosh', platform: 'MacIntel', maxTouchPoints: 0 }, false],
  [{ userAgent: 'Windows', platform: 'Win32', maxTouchPoints: 10 }, false],
])('device hint does not mistake desktop touch/viewport for a phone: %j', (nav, expected) => {
  expect(isInspectionMobile(nav)).toBe(expected);
});

test('phone link retains validated case/template/names and exact chosen environment', () => {
  const url = new URL(inspectionPhoneLink(link, 'https://inspect.example.com'));
  expect(url.origin).toBe('https://inspect.example.com');
  expect(url.pathname).toBe('/inspect');
  expect(Object.fromEntries(url.searchParams)).toEqual({ template: 'general-visual', case: 'CASE-12', by: 'Alex', for: 'Sam' });
});

test.each(['http://localhost:3001', 'https://localhost', 'https://test.localhost', 'https://127.0.0.1', 'https://[::1]', 'http://inspect.example.com', 'https://user:pass@example.com', 'javascript:alert(1)', 'https://example.com/path', 'https://example.com?token=private'])('unreachable or unsafe origin produces no QR link: %s', origin => {
  expect(inspectionPhoneLink(link, origin)).toBe('');
});

function selectSite() {
  fireEvent.click(screen.getByRole('button', { name: 'Open on phone' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Reachable HTTPS site origin' }), { target: { value: 'https://inspect.example.com' } });
  fireEvent.click(screen.getByRole('button', { name: 'Use this site' }));
}

test('localhost never creates a misleading QR or silently picks another site', async () => {
  render(<InspectionPhoneHint link={link} allowContinue />);
  fireEvent.click(screen.getByRole('button', { name: 'Open on phone' }));
  expect(screen.queryByRole('img')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Copy link' })).not.toBeInTheDocument();
  expect(screen.getByText(/Enter the HTTPS address where this page also runs/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Continue on this computer' }));
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  expect(screen.getByText(/Continuing on this computer/)).toBeInTheDocument();
});

test('explicit HTTPS origin creates matching QR and copy target without starting a session', async () => {
  const request = jest.fn(() => { throw new Error('Unexpected network request'); });
  Object.defineProperty(window, 'fetch', { configurable: true, value: request });
  render(<InspectionPhoneHint link={link} allowContinue />);
  selectSite();
  const target = inspectionPhoneLink(link, 'https://inspect.example.com');
  expect(screen.getByRole('img')).toHaveAttribute('data-link', target);
  expect(screen.getByRole('textbox', { name: 'Inspection link' })).toHaveValue(target);
  fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
  await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledWith(target));
  expect(await screen.findByText(/Inspection link copied/)).toBeInTheDocument();
  expect(request).not.toHaveBeenCalled();
  Reflect.deleteProperty(window, 'fetch');
});

test('clipboard rejection offers manual copying instead of silent failure', async () => {
  jest.mocked(navigator.clipboard.writeText).mockRejectedValue(new Error('NotAllowedError'));
  render(<InspectionPhoneHint link={link} />);
  selectSite();
  fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
  expect(await screen.findByText(/Select and copy the inspection link below/)).toBeInTheDocument();
  expect(screen.getByRole('textbox', { name: 'Inspection link' })).toBeInTheDocument();
});

test('mobile gets rear-camera guidance, not a desktop detour or camera claim', () => {
  Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'iPhone' });
  render(<InspectionPhoneHint link={link} allowContinue />);
  expect(screen.getByText(/rear camera, if available/)).toBeInTheDocument();
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
});
