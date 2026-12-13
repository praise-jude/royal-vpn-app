// Handing out voucher codes from a computer: copy them, or print them as cards to cut out.
import { Alert, Platform, Share } from 'react-native';

const WEBSITE = 'royal-vpn.royalmancloud.com';
export const canPrint = Platform.OS === 'web';

export const codesMessage = (title: string, codes: string[]) =>
  `${title}\n\n${codes.join('\n')}\n\nTo use: open Royal-VPN → Settings → Use a voucher code. Download: https://${WEBSITE}`;

/** Copies on the web; opens the share sheet on a phone. Returns what to tell the admin. */
export async function copyCodes(title: string, codes: string[]): Promise<string> {
  const message = codesMessage(title, codes);
  try {
    if (Platform.OS === 'web') {
      await navigator.clipboard.writeText(message);
      return `${codes.length} code${codes.length === 1 ? '' : 's'} copied.`;
    }
    await Share.share({ message });
    return '';
  } catch {
    return 'Could not copy the codes.';
  }
}

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);

/** One card per code. Returns false if the browser blocked the print window. */
export function printCodes(title: string, codes: string[]): boolean {
  const w = window.open('', '_blank');
  if (!w) return false;
  const cards = codes
    .map((c) => `<div class="card"><b>Royal-VPN</b><span>${escapeHtml(title)}</span><code>${escapeHtml(c)}</code><small>Open Royal-VPN → Settings → Use a voucher code<br>${WEBSITE}</small></div>`)
    .join('');
  w.document.write(`<!doctype html><title>Royal-VPN codes</title><style>
    body{font-family:Arial,sans-serif;margin:8mm;display:grid;grid-template-columns:repeat(3,1fr);gap:4mm}
    .card{border:1px dashed #555;border-radius:3mm;padding:4mm;display:flex;flex-direction:column;gap:2mm;break-inside:avoid;text-align:center}
    span{font-size:11px}code{font-size:18px;font-weight:700;letter-spacing:1px}small{font-size:9px;color:#444}</style>${cards}`);
  w.document.close();
  w.focus();
  w.print();
  return true;
}

/** A yes/no question before something that cannot be undone. */
export function confirmAction(question: string, yes: string, run: () => void) {
  if (Platform.OS === 'web') {
    if (window.confirm(question)) run();
    return;
  }
  Alert.alert('Are you sure?', question, [{ text: 'No', style: 'cancel' }, { text: yes, style: 'destructive', onPress: run }]);
}
