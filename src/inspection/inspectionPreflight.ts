import { sha256Hex } from '../evidence/index.ts';

/** Check capabilities before creating a room or requesting camera access. */
export async function checkInspectionBrowser({
  secureContext = typeof window !== 'undefined' && window.isSecureContext,
  mediaDevices = typeof navigator !== 'undefined' ? navigator.mediaDevices : null,
}: { secureContext?: boolean; mediaDevices?: Pick<MediaDevices, 'getUserMedia'> | null } = {}): Promise<void> {
  if (!secureContext) {
    throw new Error('This inspection needs a secure browser page. Open the original HTTPS inspection link in Chrome or Safari. An HTTP IP address cannot access the required browser features.');
  }
  if (typeof mediaDevices?.getUserMedia !== 'function') {
    throw new Error('Camera and microphone access are unavailable here. Open this link in an up-to-date Chrome or Safari browser.');
  }
  try {
    await sha256Hex('mediasfu.inspection.preflight/v1');
  } catch (_) {
    throw new Error('This browser cannot verify inspection evidence. Open the HTTPS link in Chrome or Safari; do not use an HTTP IP address.');
  }
}
