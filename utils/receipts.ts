import { Booking } from '../types';

export const SUPPLIER_INFO = {
  name: 'Eva Kadlecová – Centrum Unity',
  ico: '73750565',
  address: 'Šmilovského 10, Vinohrady, 120 00 Praha 2',
  email: 'info@centrumunity.cz',
  web: 'rezervace.centrumunity.cz',
};

export interface ReceiptMetadata {
  receiptNumber: string;
  paymentId?: string;
  paidAt?: string;
  paymentMethodLabel?: string;
}

export function formatReceiptNumber(params: {
  paymentId?: string | number | null;
  fallbackId?: string;
  dateIso?: string;
  prefix?: string;
}): string {
  const prefix = params.prefix || 'CU';
  const dt = params.dateIso ? new Date(params.dateIso) : new Date();
  const safeDate = Number.isNaN(dt.getTime()) ? new Date() : dt;
  const year = safeDate.getFullYear();

  if (params.paymentId !== undefined && params.paymentId !== null && String(params.paymentId).trim() !== '') {
    const cleanPayId = String(params.paymentId).replace(/[^a-zA-Z0-9-]/g, '');
    return `${prefix}-${year}-${cleanPayId}`;
  }

  const month = String(safeDate.getMonth() + 1).padStart(2, '0');
  const day = String(safeDate.getDate()).padStart(2, '0');
  const rawFallback = String(params.fallbackId || Date.now())
    .replace(/[^a-zA-Z0-9]/g, '')
    .slice(-8)
    .toUpperCase();

  return `${prefix}-${year}${month}${day}-${rawFallback || '001'}`;
}

export function formatRefundReceiptNumber(params: {
  paymentId?: string | number | null;
  fallbackId?: string;
  dateIso?: string;
}): string {
  return formatReceiptNumber({ ...params, prefix: 'OD' });
}

export function formatCzechDate(dateStr?: string): string {
  if (!dateStr) return '—';
  const parts = String(dateStr).split('-');
  if (parts.length === 3) {
    return `${parts[2]}. ${parts[1]}. ${parts[0]}`;
  }
  return dateStr;
}

export function formatCzechDateTime(isoString?: string): string {
  const dt = isoString ? new Date(isoString) : new Date();
  const safe = Number.isNaN(dt.getTime()) ? new Date() : dt;
  try {
    return new Intl.DateTimeFormat('cs-CZ', {
      timeZone: 'Europe/Prague',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(safe);
  } catch {
    return safe.toISOString().slice(0, 16).replace('T', ' ');
  }
}

export function resolveBookingPayerName(booking: Partial<Booking>): string {
  const isGuest = booking.bookedByUserId === 'guest';
  if (isGuest) {
    return (booking.clientName || booking.bookedByName || 'Host / Externista').trim();
  }
  return (booking.bookedByName || booking.clientName || 'Lektor').trim();
}

export function renderReceiptHtmlBox(params: {
  title?: string;
  receiptNumber: string;
  issuedAtIso?: string;
  payerName: string;
  payerEmail?: string;
  subjectDescription: string;
  amountCzk: number;
  paymentMethodLabel?: string;
  paymentId?: string;
  isRefund?: boolean;
}): string {
  const isRefund = !!params.isRefund;
  const title = params.title || (isRefund ? 'Opravný doklad / Potvrzení o vrácení platby' : 'Doklad o úhradě (účetní doklad)');
  const issuedAtStr = formatCzechDateTime(params.issuedAtIso);
  const absAmount = Math.abs(Math.round(Number(params.amountCzk) || 0));
  const formattedAmount = `${isRefund ? '−' : ''}${absAmount.toLocaleString('cs-CZ')} Kč`;
  const accentColor = isRefund ? '#991b1b' : '#166534';
  const borderColor = isRefund ? '#fecaca' : '#d6d3d1';
  const headerBg = isRefund ? '#fef2f2' : '#f5f5f4';
  const paymentMethod = params.paymentMethodLabel || 'Online platba kartou / Apple Pay / Google Pay (GoPay)';

  const row = (label: string, value: string) => `
    <tr>
      <td style="padding:6px 0;color:#57534e;font-size:13px;border-bottom:1px solid #e7e5e4;vertical-align:top;">${label}</td>
      <td style="padding:6px 0;color:#1c1917;font-size:13px;font-weight:600;text-align:right;border-bottom:1px solid #e7e5e4;vertical-align:top;">${value}</td>
    </tr>`;

  return `
  <div style="border:1px solid ${borderColor};border-radius:12px;overflow:hidden;margin:24px 0;background:#ffffff;">
    <div style="background:${headerBg};padding:12px 18px;border-bottom:1px solid ${borderColor};display:flex;justify-content:space-between;align-items:center;">
      <div style="font-size:13px;font-weight:800;text-transform:uppercase;letter-spacing:0.6px;color:#1c1917;">
        🧾 ${title}
      </div>
      <div style="font-size:12px;font-weight:700;color:${accentColor};margin-top:2px;">
        Č. dokladu: ${params.receiptNumber}
      </div>
    </div>
    <div style="padding:16px 18px;">
      <table style="width:100%;border-collapse:collapse;">
        ${row('Dodavatel (poskytovatel)', `${SUPPLIER_INFO.name}<br/><span style="font-weight:400;color:#57534e;">IČO: ${SUPPLIER_INFO.ico} · Neplátce DPH<br/>${SUPPLIER_INFO.address}</span>`)}
        ${row('Odběratel (plátce)', `${params.payerName}${params.payerEmail ? `<br/><span style="font-weight:400;color:#57534e;">${params.payerEmail}</span>` : ''}`)}
        ${row('Datum a čas úhrady / vystavení', issuedAtStr)}
        ${row('Předmět plnění', params.subjectDescription)}
        ${row('Způsob úhrady', paymentMethod)}
        ${params.paymentId ? row('ID transakce (GoPay)', `<span style="font-family:monospace;">${params.paymentId}</span>`) : ''}
        <tr>
          <td style="padding:12px 0 4px;color:#1c1917;font-size:15px;font-weight:800;">${isRefund ? 'Celkem vráceno' : 'Celkem uhrazeno'}</td>
          <td style="padding:12px 0 4px;color:${accentColor};font-size:18px;font-weight:800;text-align:right;">${formattedAmount}</td>
        </tr>
      </table>
      <div style="margin-top:10px;padding-top:8px;border-top:1px dashed #e7e5e4;color:#78716c;font-size:11px;line-height:1.5;">
        Doklad byl automaticky vygenerován rezervačním systémem Centrum Unity (${SUPPLIER_INFO.web}). Nejsem plátce DPH, uvedená částka je konečná.
      </div>
    </div>
  </div>`;
}
