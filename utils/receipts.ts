import { Booking, EventRegistration, GroupEvent } from '../types';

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

export type AccountingReceiptCategory = 'booking' | 'extension' | 'event' | 'refund' | 'shorten_refund';

export interface AccountingReceiptEntry {
  id: string;
  receiptNumber: string;
  category: AccountingReceiptCategory;
  categoryLabel: string;
  docTypeLabel: string;
  isRefund: boolean;
  issuedAtIso: string;
  monthKey: string;
  issuedDateCz: string;
  issuedDateTimeCz: string;
  serviceDate: string;
  serviceDateCz: string;
  payerName: string;
  payerEmail: string;
  subjectDescription: string;
  paymentMethodLabel: string;
  paymentId: string;
  amountCzk: number;
  sourceId: string;
  note?: string;
}

export function getCzechMonthKey(isoString?: string): string {
  const dt = isoString ? new Date(isoString) : new Date();
  const safe = Number.isNaN(dt.getTime()) ? new Date() : dt;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Europe/Prague',
      year: 'numeric',
      month: '2-digit',
    }).formatToParts(safe);
    const year = parts.find(p => p.type === 'year')?.value;
    const month = parts.find(p => p.type === 'month')?.value;
    if (year && month) return `${year}-${month}`;
  } catch {
    // fallback níže
  }
  return safe.toISOString().slice(0, 7);
}

export function formatCzechMonthLabel(monthKey: string): string {
  const [y, m] = monthKey.split('-').map(Number);
  if (!y || !m) return monthKey;
  const dt = new Date(y, m - 1, 1);
  const raw = dt.toLocaleDateString('cs-CZ', { month: 'long', year: 'numeric' });
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

function formatCzechDateOnlyFromIso(isoString?: string): string {
  const dt = isoString ? new Date(isoString) : new Date();
  const safe = Number.isNaN(dt.getTime()) ? new Date() : dt;
  try {
    return new Intl.DateTimeFormat('cs-CZ', {
      timeZone: 'Europe/Prague',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    }).format(safe);
  } catch {
    return safe.toISOString().slice(0, 10);
  }
}

function getBookingPaymentMethodLabel(paymentMethod?: Booking['paymentMethod'], hasPaymentId?: boolean): string {
  if (paymentMethod === 'invoice') return 'Faktura / Bankovní převod';
  if (paymentMethod === 'qr') return 'QR platba / Bankovní převod';
  if (hasPaymentId) return 'Online platba (GoPay)';
  return 'Online platba / Hotově';
}

export function buildAccountingReceiptLedger(params: {
  bookings: Booking[];
  eventRegistrations: EventRegistration[];
  groupEvents: GroupEvent[];
  isIgnoredName?: (name?: string) => boolean;
}): AccountingReceiptEntry[] {
  const entries: AccountingReceiptEntry[] = [];
  const ignoredCheck = params.isIgnoredName || (() => false);
  const eventsById = new Map<string, GroupEvent>(params.groupEvents.map(e => [e.id, e]));

  params.bookings.forEach(b => {
    if (ignoredCheck(b.bookedByName)) return;

    const currentPrice = Math.max(0, Number(b.price) || 0);
    const refundAmt = Math.max(0, Number(b.refundAmount) || 0);
    const cancelFee = Math.max(0, Number(b.cancellationFee) || 0);
    const shortenRefund = Math.max(0, Number(b.shortenRefundAmount) || 0);
    const hasShorten = !!(b.shortenedAt && shortenRefund > 0);

    // Zjištění, zda rezervace skutečně přijala peníze (vyloučíme neuhrazené/expirované pokusy)
    const wasActuallyPaid =
      b.status === 'paid' ||
      b.status === 'completed' ||
      b.status === 'refunded' ||
      !!b.paidAt ||
      (b.status === 'cancelled' && (refundAmt > 0 || cancelFee > 0 || shortenRefund > 0));

    if (!wasActuallyPaid) return;

    const origTotalBeforeShorten = hasShorten
      ? Math.max(currentPrice, Number(b.originalPrice) || (currentPrice + shortenRefund))
      : currentPrice;

    const roomLabel = b.room === 1 ? 'M1 – Malá místnost' : 'M2 – Velká místnost';
    const serviceDateCz = formatCzechDate(b.date);
    const payerName = resolveBookingPayerName(b);
    const payerEmail = b.clientEmail || '';

    // 1. Příjmové doklady (pronájem + případné doplatkové prodloužení)
    if (origTotalBeforeShorten > 0) {
      const explicitExtAmt = Math.max(0, Number(b.extensionAmount) || 0);
      const inferredExtAmt = explicitExtAmt > 0
        ? explicitExtAmt
        : (!hasShorten && b.extendedAt && b.extensionPaymentId && b.originalPrice && origTotalBeforeShorten > Number(b.originalPrice)
          ? (origTotalBeforeShorten - Number(b.originalPrice))
          : 0);

      const hasSeparateExtension = !!(b.extendedAt && b.extensionPaymentId && inferredExtAmt > 0 && inferredExtAmt < origTotalBeforeShorten);
      const baseAmount = hasSeparateExtension ? (origTotalBeforeShorten - inferredExtAmt) : origTotalBeforeShorten;
      const baseIssuedIso = b.paidAt || b.createdAt || new Date().toISOString();
      const basePaymentId = b.paymentId ? String(b.paymentId) : '';
      const baseReceiptNo = b.receiptNumber || formatReceiptNumber({
        paymentId: basePaymentId,
        fallbackId: b.id,
        dateIso: baseIssuedIso,
      });

      const baseDuration = hasSeparateExtension && b.originalDurationMinutes
        ? b.originalDurationMinutes
        : (b.durationMinutes || 60);

      const isGroupEventBooking = b.bookingType === 'group_event';
      const groupTitleSuffix = isGroupEventBooking && b.serviceName && b.serviceName !== 'Skupinová akce' ? ` – ${b.serviceName}` : '';

      entries.push({
        id: `booking:${b.id}`,
        receiptNumber: baseReceiptNo,
        category: 'booking',
        categoryLabel: isGroupEventBooking ? 'Pronájem sálu – Skupinová akce' : 'Pronájem sálu',
        docTypeLabel: 'Doklad o úhradě',
        isRefund: false,
        issuedAtIso: baseIssuedIso,
        monthKey: getCzechMonthKey(baseIssuedIso),
        issuedDateCz: formatCzechDateOnlyFromIso(baseIssuedIso),
        issuedDateTimeCz: formatCzechDateTime(baseIssuedIso),
        serviceDate: b.date,
        serviceDateCz,
        payerName,
        payerEmail,
        subjectDescription: isGroupEventBooking
          ? `Pronájem sálu – Skupinová akce${groupTitleSuffix} (${roomLabel}) – ${serviceDateCz} v ${b.time}, ${baseDuration} min`
          : `Pronájem prostor (${roomLabel}) – ${serviceDateCz} v ${b.time}, ${baseDuration} min`,
        paymentMethodLabel: getBookingPaymentMethodLabel(b.paymentMethod, !!basePaymentId),
        paymentId: basePaymentId,
        amountCzk: Math.round(baseAmount),
        sourceId: b.id,
        note: !hasSeparateExtension && b.extendedAt ? 'Včetně doplatku za prodloužení' : undefined,
      });

      if (hasSeparateExtension) {
        const extIssuedIso = b.extendedAt!;
        const extPayId = String(b.extensionPaymentId);
        const extReceiptNo = b.extensionReceiptNumber || formatReceiptNumber({
          paymentId: extPayId,
          fallbackId: `${b.id}-EXT`,
          dateIso: extIssuedIso,
        });
        entries.push({
          id: `extension:${b.id}`,
          receiptNumber: extReceiptNo,
          category: 'extension',
          categoryLabel: 'Prodloužení pronájmu',
          docTypeLabel: 'Doklad o úhradě',
          isRefund: false,
          issuedAtIso: extIssuedIso,
          monthKey: getCzechMonthKey(extIssuedIso),
          issuedDateCz: formatCzechDateOnlyFromIso(extIssuedIso),
          issuedDateTimeCz: formatCzechDateTime(extIssuedIso),
          serviceDate: b.date,
          serviceDateCz,
          payerName,
          payerEmail,
          subjectDescription: `Prodloužení pronájmu (${roomLabel}) – ${serviceDateCz} od ${b.time}`,
          paymentMethodLabel: 'Online platba (GoPay)',
          paymentId: extPayId,
          amountCzk: Math.round(inferredExtAmt),
          sourceId: b.id,
        });
      }
    }

    // 2. Opravný doklad při zkrácení lekce správcem
    if (hasShorten) {
      const shortenIssuedIso = b.shortenedAt!;
      const payId = b.paymentId ? String(b.paymentId) : '';
      const shortenReceiptNo = formatRefundReceiptNumber({
        paymentId: payId,
        fallbackId: `${b.id}-SHORT`,
        dateIso: shortenIssuedIso,
      });
      entries.push({
        id: `shorten:${b.id}`,
        receiptNumber: shortenReceiptNo,
        category: 'shorten_refund',
        categoryLabel: 'Zkrácení lekce (vratka)',
        docTypeLabel: 'Opravný doklad',
        isRefund: true,
        issuedAtIso: shortenIssuedIso,
        monthKey: getCzechMonthKey(shortenIssuedIso),
        issuedDateCz: formatCzechDateOnlyFromIso(shortenIssuedIso),
        issuedDateTimeCz: formatCzechDateTime(shortenIssuedIso),
        serviceDate: b.date,
        serviceDateCz,
        payerName,
        payerEmail,
        subjectDescription: `Vrácení rozdílu ceny za zkrácení (${roomLabel}) – ${serviceDateCz} v ${b.time}`,
        paymentMethodLabel: b.manualRefundRequired ? 'Manuální vratka z účtu' : 'Vrácení na kartu (GoPay)',
        paymentId: payId,
        amountCzk: -Math.round(shortenRefund),
        sourceId: b.id,
        note: b.shortenReason || `Zkráceno z ${b.originalDurationMinutes || '?'} na ${b.durationMinutes} min`,
      });
    }

    // 3. Opravný doklad při stornu s vratkou > 0
    if (refundAmt > 0 && (b.status === 'cancelled' || b.status === 'refunded')) {
      const cancelIssuedIso = b.cancelledAt || b.paidAt || b.createdAt || new Date().toISOString();
      const payId = b.paymentId ? String(b.paymentId) : '';
      const cancelReceiptNo = formatRefundReceiptNumber({
        paymentId: payId,
        fallbackId: b.id,
        dateIso: cancelIssuedIso,
      });
      const methodLabel = b.manualRefundRequired
        ? (b.manualRefundSettled ? 'Manuální vratka z účtu (vyplaceno)' : 'Manuální vratka z účtu (čeká)')
        : 'Vrácení na kartu (GoPay)';
      entries.push({
        id: `refund:${b.id}`,
        receiptNumber: cancelReceiptNo,
        category: 'refund',
        categoryLabel: 'Storno vratka',
        docTypeLabel: 'Opravný doklad',
        isRefund: true,
        issuedAtIso: cancelIssuedIso,
        monthKey: getCzechMonthKey(cancelIssuedIso),
        issuedDateCz: formatCzechDateOnlyFromIso(cancelIssuedIso),
        issuedDateTimeCz: formatCzechDateTime(cancelIssuedIso),
        serviceDate: b.date,
        serviceDateCz,
        payerName,
        payerEmail,
        subjectDescription: `Vrácení platby při stornu (${roomLabel}) – ${serviceDateCz} v ${b.time}`,
        paymentMethodLabel: methodLabel,
        paymentId: payId,
        amountCzk: -Math.round(refundAmt),
        sourceId: b.id,
        note: cancelFee > 0 ? `Storno poplatek ponechán studiu: ${Math.round(cancelFee)} Kč` : 'Vráceno 100 %',
      });
    }
  });

  // 4. Placené registrace na skupinové akce
  params.eventRegistrations.forEach(reg => {
    if (reg.paymentStatus !== 'paid') return;
    if (ignoredCheck(reg.clientName)) return;
    const ev = eventsById.get(reg.eventId);
    const amountCzk = Math.round(Number(reg.ticketTypePrice ?? ev?.price ?? 0));
    if (amountCzk <= 0) return;

    const issuedIso = reg.paidAt || reg.registeredAt || new Date().toISOString();
    const payId = reg.paymentId ? String(reg.paymentId) : '';
    const receiptNo = reg.receiptNumber || formatReceiptNumber({
      paymentId: payId,
      fallbackId: reg.id,
      dateIso: issuedIso,
    });
    const serviceDate = ev?.date || issuedIso.slice(0, 10);
    const serviceDateCz = formatCzechDate(serviceDate);

    entries.push({
      id: `event:${reg.id}`,
      receiptNumber: receiptNo,
      category: 'event',
      categoryLabel: 'Skupinová akce',
      docTypeLabel: 'Doklad o úhradě',
      isRefund: false,
      issuedAtIso: issuedIso,
      monthKey: getCzechMonthKey(issuedIso),
      issuedDateCz: formatCzechDateOnlyFromIso(issuedIso),
      issuedDateTimeCz: formatCzechDateTime(issuedIso),
      serviceDate,
      serviceDateCz,
      payerName: (reg.clientName || 'Účastník akce').trim(),
      payerEmail: reg.clientEmail || '',
      subjectDescription: `Skupinová akce: ${ev?.title || 'Akce Centra Unity'}${reg.ticketTypeName ? ` (${reg.ticketTypeName})` : ''} – ${serviceDateCz}`,
      paymentMethodLabel: reg.manualPayment ? 'Hotově / Bankovní převod' : (payId ? 'Online platba (GoPay)' : 'Hotově / Bankovní převod'),
      paymentId: payId,
      amountCzk,
      sourceId: reg.id,
    });
  });

  return entries.sort((a, b) => new Date(b.issuedAtIso).getTime() - new Date(a.issuedAtIso).getTime());
}

