import { Booking } from '../types';
import { toVocative } from './vocative';
import { isPreviewEnvironment } from './env';
import { PRACTITIONERS } from '../constants';
import {
    ReceiptMetadata,
    formatReceiptNumber,
    formatRefundReceiptNumber,
    formatCzechDate,
    resolveBookingPayerName,
    renderReceiptHtmlBox,
} from './receipts';

// Veřejná URL loga (v produkci se servíruje z public/logo.png)
export const LOGO_URL = 'https://rezervace.centrumunity.cz/logo.png';
const BRAND_TAGLINE = 'Coworking Space a prostor pro Váš růst. Poskytujeme zázemí pro masáže, energetické terapie, individuální sezení, workshopy a osobní rozvoj.';

// Sdílená hlavička s logem
const emailHeader = () => `
    <div style="background:#6b8f71;padding:28px 32px 22px;text-align:center;">
      <img src="${LOGO_URL}" alt="Centrum Unity" width="64" height="64" style="display:block;margin:0 auto 10px;width:64px;height:64px;border-radius:50%;background:#ffffff;padding:6px;object-fit:contain;" />
      <div style="color:#ffffff;font-size:22px;font-weight:700;letter-spacing:0.5px;">Centrum Unity</div>
      <div style="color:#e8f0e9;font-size:11px;text-transform:uppercase;letter-spacing:3px;margin-top:4px;">Coworking Space</div>
    </div>`;

// Sdílená patička
const emailFooter = () => `
    <div style="background:#faf7f2;padding:22px 32px;text-align:center;border-top:1px solid #ece3d6;">
      <div style="color:#57534e;font-size:13px;font-weight:700;margin-bottom:6px;">Centrum Unity</div>
      <div style="color:#a8a29e;font-size:12px;line-height:1.6;margin-bottom:8px;">${BRAND_TAGLINE}</div>
      <div style="color:#a8a29e;font-size:12px;">info@centrumunity.cz · rezervace.centrumunity.cz</div>
    </div>`;

export const generatePaymentRequestEmail = (booking: Partial<Booking>, baseUrl: string = 'https://rezervace.centrumunity.cz') => {
    const hasHash = baseUrl.includes('/#') || isPreviewEnvironment();
    const cleanBase = baseUrl.replace(/\/+$/, '').replace('/#', '');
    const paymentLink = hasHash 
        ? `${cleanBase}/#/pay/${encodeURIComponent(booking.id || '')}` 
        : `${cleanBase}/pay/${encodeURIComponent(booking.id || '')}`;
    return `
    <div style="background-color:#f1e9dc;padding:32px 16px;font-family:Helvetica,Arial,sans-serif;">
      <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,0.06);">
        ${emailHeader()}
        <div style="padding:32px;">
            <h1 style="margin:0 0 8px;font-size:21px;color:#1c1917;">Výzva k platbě rezervace</h1>
            <p style="margin:0 0 20px;color:#57534e;font-size:15px;line-height:1.6;">Dobrý den,<br/>blíží se termín Vaší rezervace. Nyní je možné ji uhradit online.</p>
            <div style="background:#faf7f2;border:1px solid #ece3d6;border-radius:12px;padding:18px 24px;margin-bottom:24px;">
                <p style="margin:6px 0;color:#1c1917;font-size:15px;"><strong>Datum:</strong> ${booking.date}</p>
                <p style="margin:6px 0;color:#1c1917;font-size:15px;"><strong>Částka k úhradě:</strong> ${booking.price} Kč</p>
            </div>
            <a href="${paymentLink}" style="display:inline-block;background-color:#6b8f71;color:#ffffff;padding:14px 28px;text-decoration:none;border-radius:8px;font-weight:700;">Zaplatit online</a>
            <p style="margin-top:24px;color:#57534e;font-size:15px;">Těšíme se na Vás,<br/>tým Centra Unity</p>
        </div>
        ${emailFooter()}
      </div>
    </div>
    `;
};

// Připomínka platby - pošle se pár hodin před vypršením lhůty, když rezervace stále není zaplacená.
export const generatePaymentReminderEmail = (booking: Partial<Booking>, hoursLeft: number = 6, baseUrl: string = 'https://rezervace.centrumunity.cz') => {
    const hasHash = baseUrl.includes('/#') || isPreviewEnvironment();
    const cleanBase = baseUrl.replace(/\/+$/, '').replace('/#', '');
    const paymentLink = hasHash 
        ? `${cleanBase}/#/pay/${encodeURIComponent(booking.id || '')}` 
        : `${cleanBase}/pay/${encodeURIComponent(booking.id || '')}`;
    const dateParts = booking.date?.split('-') || [];
    const formattedDate = dateParts.length === 3 ? `${dateParts[2]}. ${dateParts[1]}. ${dateParts[0]}` : booking.date;
    return `
    <div style="background-color:#f1e9dc;padding:32px 16px;font-family:Helvetica,Arial,sans-serif;">
      <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,0.06);">
        ${emailHeader()}
        <div style="padding:32px;">
            <div style="display:inline-block;background:#fef3c7;color:#92400e;font-size:13px;font-weight:700;padding:6px 14px;border-radius:999px;margin-bottom:16px;">Připomínka platby</div>
            <h1 style="margin:0 0 8px;font-size:21px;color:#1c1917;">Rezervace čeká na úhradu</h1>
            <p style="margin:0 0 20px;color:#57534e;font-size:15px;line-height:1.6;">
                Dobrý den,<br/>připomínáme, že Vaše rezervace zatím není uhrazená. Zbývá přibližně <strong>${hoursLeft} h</strong> na platbu, poté bude rezervace automaticky zrušena a termín uvolněn.
            </p>
            <div style="background:#faf7f2;border:1px solid #ece3d6;border-radius:12px;padding:18px 24px;margin-bottom:24px;">
                <p style="margin:6px 0;color:#1c1917;font-size:15px;"><strong>Termín:</strong> ${formattedDate} v ${booking.time}</p>
                <p style="margin:6px 0;color:#1c1917;font-size:15px;"><strong>Částka k úhradě:</strong> ${booking.price} Kč</p>
            </div>
            <a href="${paymentLink}" style="display:inline-block;background-color:#6b8f71;color:#ffffff;padding:14px 28px;text-decoration:none;border-radius:8px;font-weight:700;">Zaplatit online</a>
        </div>
        ${emailFooter()}
      </div>
    </div>
    `;
};

export const generateConfirmationEmail = (
    booking: Partial<Booking>,
    isPaid: boolean = false,
    receiptMeta?: Partial<ReceiptMetadata>
) => {
    const dateParts = booking.date?.split('-') || [];
    const formattedDate = dateParts.length === 3 ? `${dateParts[2]}. ${dateParts[1]}. ${dateParts[0]}` : booking.date;
    const price = typeof booking.price === 'number' ? booking.price.toFixed(2).replace('.', ',') : booking.price;
    const numericPrice = Number(booking.price) || 0;
    const roomLabel = booking.room === 1 ? 'M1 – Malá místnost' : 'M2 – Velká místnost';
    // E-mail je pro informování LEKTORA (nebo hosta) – oslovujeme jeho, ne klienta z poznámky.
    const greetName = booking.bookedByName || '';
    // Jméno z pole "Klient / Poznámka" u lektorské rezervace zmíníme jako info, ne jako oslovení.
    const clientInfo = (booking.clientName && booking.bookedByUserId !== 'guest') ? String(booking.clientName) : '';

    // Barevný stav podle toho, zda je zaplaceno
    const badgeText = isPaid ? '✓ Zaplaceno' : 'K úhradě fakturou';
    const badgeBg = isPaid ? '#dcfce7' : '#fef3c7';
    const badgeColor = isPaid ? '#166534' : '#92400e';
    const paymentInfo = isPaid ? 'Platba online (uhrazeno)' : 'Faktura';

    // Vybavení místnosti (co si klient zvolil)
    const equipmentLabel = booking.equipment === 'futon' ? 'Futon'
        : booking.equipment === 'table' ? 'Lehátko'
        : booking.equipment === 'none' ? 'Bez vybavení'
        : '';

    const isGroupEventBooking = booking.bookingType === 'group_event';
    const groupTitleSuffix = isGroupEventBooking && booking.serviceName && booking.serviceName !== 'Skupinová akce' ? ` – ${booking.serviceName}` : '';

    const receiptPaymentId = receiptMeta?.paymentId || booking.paymentId;
    const receiptPaidAt = receiptMeta?.paidAt || booking.paidAt || booking.createdAt;
    const receiptNumber = receiptMeta?.receiptNumber || booking.receiptNumber || formatReceiptNumber({
        paymentId: receiptPaymentId,
        fallbackId: booking.id,
        dateIso: receiptPaidAt,
    });
    const showReceipt = isPaid && numericPrice > 0;
    const receiptBlock = showReceipt
        ? renderReceiptHtmlBox({
            receiptNumber,
            issuedAtIso: receiptPaidAt,
            payerName: resolveBookingPayerName(booking),
            payerEmail: booking.clientEmail,
            subjectDescription: isGroupEventBooking
                ? `Pronájem sálu – Skupinová akce${groupTitleSuffix} (${roomLabel}) – ${formattedDate} v ${booking.time}, ${booking.durationMinutes || 60} min`
                : `Pronájem prostor (${roomLabel}) – ${formattedDate} v ${booking.time}, ${booking.durationMinutes || 60} min`,
            amountCzk: numericPrice,
            paymentMethodLabel: receiptMeta?.paymentMethodLabel || (booking.paymentMethod === 'invoice' ? 'Faktura / Bankovní převod' : 'Online platba kartou / Apple Pay / Google Pay (GoPay)'),
            paymentId: receiptPaymentId,
        })
        : '';

    const row = (label: string, value: string | number | undefined) => `
        <tr>
            <td style="padding:8px 0;color:#78716c;font-size:14px;">${label}</td>
            <td style="padding:8px 0;color:#1c1917;font-size:14px;font-weight:600;text-align:right;">${value ?? ''}</td>
        </tr>`;

    return `
    <div style="background-color:#f1e9dc;padding:32px 16px;font-family:Helvetica,Arial,sans-serif;">
      <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,0.06);">

        ${emailHeader()}

        <!-- Tělo -->
        <div style="padding:32px;">
          <div style="display:inline-block;background:${badgeBg};color:${badgeColor};font-size:13px;font-weight:700;padding:6px 14px;border-radius:999px;margin-bottom:16px;">${badgeText}</div>

          <h1 style="margin:0 0 8px;font-size:22px;color:#1c1917;">Rezervace potvrzena</h1>
          <p style="margin:0 0 24px;color:#57534e;font-size:15px;line-height:1.6;">
            ${greetName ? `Dobrý den, ${toVocative(greetName)},` : 'Dobrý den,'}<br/>
            ${clientInfo
              ? `byla vytvořena rezervace pro klienta ${clientInfo}. Níže najdete její shrnutí.`
              : `děkujeme za Vaši rezervaci v Centru Unity. Níže najdete její shrnutí.`}
          </p>

          <!-- Detail rezervace -->
          <div style="background:#faf7f2;border:1px solid #ece3d6;border-radius:12px;padding:20px 24px;margin-bottom:24px;">
            <table style="width:100%;border-collapse:collapse;">
              ${isGroupEventBooking ? row('Typ rezervace', `Skupinová akce${groupTitleSuffix}`) : ''}
              ${row('Termín', `${formattedDate} v ${booking.time}`)}
              ${row('Místnost', roomLabel)}
              ${row('Doba trvání', `${booking.durationMinutes} min`)}
              ${equipmentLabel ? row(isGroupEventBooking ? 'Příprava sálu' : 'Vybavení', equipmentLabel) : ''}
              ${row('Způsob platby', paymentInfo)}
              <tr><td colspan="2" style="border-top:1px solid #ece3d6;padding-top:12px;"></td></tr>
              <tr>
                <td style="padding:4px 0;color:#1c1917;font-size:16px;font-weight:700;">Celková cena</td>
                <td style="padding:4px 0;color:#6b8f71;font-size:20px;font-weight:800;text-align:right;">${price} Kč</td>
              </tr>
            </table>
          </div>

          ${receiptBlock}

          <!-- Adresa -->
          <div style="margin-bottom:24px;">
            <div style="color:#78716c;font-size:12px;text-transform:uppercase;letter-spacing:1px;margin-bottom:4px;">Kde nás najdete</div>
            <div style="color:#1c1917;font-size:15px;font-weight:600;">Šmilovského 10, Vinohrady, Praha 2</div>
          </div>

          <!-- Storno podmínky -->
          ${isGroupEventBooking ? `
          <div style="background:#fff;border-left:3px solid #4f46e5;padding:12px 16px;">
            <div style="color:#1c1917;font-size:13px;font-weight:700;margin-bottom:4px;">Storno podmínky – Skupinová akce</div>
            <div style="color:#78716c;font-size:13px;line-height:1.6;">
              • Rezervaci skupinové akce není možné v systému samostatně zrušit ani bezplatně přesunout.<br/>
              • Pokud potřebujete termín výjimečně upravit nebo zrušit, kontaktujte prosím administrátorku Evu.
            </div>
          </div>` : `
          <div style="background:#fff;border-left:3px solid #6b8f71;padding:12px 16px;">
            <div style="color:#1c1917;font-size:13px;font-weight:700;margin-bottom:4px;">Storno podmínky & možnost přesunu</div>
            <div style="color:#78716c;font-size:13px;line-height:1.6;">
              • Více než 7 dní předem: vrácení 100 % částky (storno poplatek 0 %).<br/>
              • 7 dní až 24 hodin předem: storno poplatek 50 % (vrácení 50 % částky).<br/>
              • Méně než 24 hodin předem: storno poplatek 100 % (částka se nevrací).<br/>
              • <strong>1× bezplatný přesun:</strong> Pokud Vám onemocní klient, můžete termín v systému 1× bezplatně přeobjednat a rezervace Vám nepropadne.
            </div>
          </div>`}
        </div>

        ${emailFooter()}

      </div>
    </div>
    `;
};

// E-mail o zrušení rezervace (např. když nebyla uhrazena výzva k platbě do 24 h)
export const generateCancellationEmail = (
    booking: Partial<Booking>,
    reason: string = 'Platba nebyla uhrazena ve stanovené lhůtě 24 hodin.',
    baseUrl: string = 'https://rezervace.centrumunity.cz'
) => {
    const dateParts = booking.date?.split('-') || [];
    const formattedDate = dateParts.length === 3 ? `${dateParts[2]}. ${dateParts[1]}. ${dateParts[0]}` : booking.date;
    const roomLabel = booking.room === 1 ? 'M1 – Malá místnost' : 'M2 – Velká místnost';
    // Oslovujeme lektora (nebo hosta), klienta z poznámky zmíníme jako info.
    const greetName = booking.bookedByName || '';
    const clientInfo = (booking.clientName && booking.bookedByUserId !== 'guest') ? String(booking.clientName) : '';

    return `
    <div style="background-color:#f1e9dc;padding:32px 16px;font-family:Helvetica,Arial,sans-serif;">
      <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,0.06);">

        ${emailHeader()}

        <div style="padding:32px;">
          <div style="display:inline-block;background:#fee2e2;color:#991b1b;font-size:13px;font-weight:700;padding:6px 14px;border-radius:999px;margin-bottom:16px;">Rezervace zrušena</div>

          <h1 style="margin:0 0 8px;font-size:22px;color:#1c1917;">Vaše rezervace byla zrušena</h1>
          <p style="margin:0 0 20px;color:#57534e;font-size:15px;line-height:1.6;">
            ${greetName ? `Dobrý den, ${toVocative(greetName)},` : 'Dobrý den,'}<br/>
            ${clientInfo
              ? `rezervace pro klienta ${clientInfo} níže byla bohužel zrušena.`
              : `Vaši rezervaci níže jsme bohužel museli zrušit.`}
          </p>

          <div style="background:#fef2f2;border:1px solid #fecaca;border-radius:12px;padding:14px 18px;margin-bottom:24px;">
            <div style="color:#991b1b;font-size:13px;font-weight:700;margin-bottom:4px;">Důvod zrušení</div>
            <div style="color:#7f1d1d;font-size:14px;line-height:1.6;">${reason}</div>
          </div>

          <div style="background:#faf7f2;border:1px solid #ece3d6;border-radius:12px;padding:20px 24px;margin-bottom:24px;">
            <table style="width:100%;border-collapse:collapse;">
              <tr><td style="padding:8px 0;color:#78716c;font-size:14px;">Termín</td><td style="padding:8px 0;color:#1c1917;font-size:14px;font-weight:600;text-align:right;">${formattedDate} v ${booking.time}</td></tr>
              <tr><td style="padding:8px 0;color:#78716c;font-size:14px;">Místnost</td><td style="padding:8px 0;color:#1c1917;font-size:14px;font-weight:600;text-align:right;">${roomLabel}</td></tr>
              ${booking.price !== undefined ? `<tr><td style="padding:8px 0;color:#78716c;font-size:14px;">Cena pronájmu</td><td style="padding:8px 0;color:#1c1917;font-size:14px;font-weight:600;text-align:right;">${booking.price} Kč</td></tr>` : ''}
              ${booking.cancellationFee !== undefined && booking.cancellationFee > 0 ? `<tr><td style="padding:8px 0;color:#78716c;font-size:14px;">Storno poplatek</td><td style="padding:8px 0;color:#991b1b;font-size:14px;font-weight:600;text-align:right;">${booking.cancellationFee} Kč</td></tr>` : ''}
              ${booking.refundAmount !== undefined && booking.refundAmount > 0 ? `<tr><td style="padding:8px 0;color:#78716c;font-size:14px;">Vráceno na kartu</td><td style="padding:8px 0;color:#15803d;font-size:14px;font-weight:700;text-align:right;">${booking.refundAmount} Kč</td></tr>` : ''}
            </table>
          </div>

          <p style="margin:0 0 20px;color:#57534e;font-size:15px;line-height:1.6;">
            Termín je nyní opět volný. Pokud máte i nadále zájem, můžete si vytvořit novou rezervaci.
          </p>
          <a href="${baseUrl}" style="display:inline-block;background-color:#6b8f71;color:#ffffff;padding:14px 28px;text-decoration:none;border-radius:8px;font-weight:700;">Rezervovat znovu</a>
        </div>

        ${emailFooter()}

      </div>
    </div>
    `;
};

// Potvrzení o zkrácení rezervace administrátorkou a vrácení rozdílu ceny na kartu
export const generateShortenEmail = (
    booking: Partial<Booking>,
    oldDuration: number,
    newDuration: number,
    refundAmount: number,
    reason: string = 'Zkrácení rezervace administrátorkou studia'
) => {
    const dateParts = booking.date?.split('-') || [];
    const formattedDate = dateParts.length === 3 ? `${dateParts[2]}. ${dateParts[1]}. ${dateParts[0]}` : booking.date;
    const roomLabel = booking.room === 1 ? 'M1 – Malá místnost' : 'M2 – Velká místnost';
    const greetName = booking.bookedByName || '';
    const shortenedMinutes = oldDuration - newDuration;
    const newPrice = typeof booking.price === 'number' ? booking.price : (booking.price || 0);
    const oldPrice = newPrice + refundAmount;

    return `
    <div style="background-color:#f1e9dc;padding:32px 16px;font-family:Helvetica,Arial,sans-serif;">
      <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,0.06);">
        ${emailHeader()}
        <div style="padding:32px;">
          <div style="display:inline-block;background:#fef3c7;color:#92400e;font-size:13px;font-weight:700;padding:6px 14px;border-radius:999px;margin-bottom:16px;">Rezervace upravena</div>

          <h1 style="margin:0 0 8px;font-size:22px;color:#1c1917;">Vaše rezervace byla zkrácena</h1>
          <p style="margin:0 0 20px;color:#57534e;font-size:15px;line-height:1.6;">
            ${greetName ? `Dobrý den, ${toVocative(greetName)},` : 'Dobrý den,'}<br/>
            Vaše rezervace v Centru Unity byla administrátorkou (Evou) zkrácena o <strong>${shortenedMinutes} minut</strong>. Částka za uvolněný čas${refundAmount > 0 ? ` (<strong>${refundAmount} Kč</strong>) byla odeslána zpět na Vaši platební kartu` : ''}.
          </p>

          <div style="background:#faf7f2;border:1px solid #ece3d6;border-radius:12px;padding:20px 24px;margin-bottom:24px;">
            <table style="width:100%;border-collapse:collapse;">
              <tr><td style="padding:8px 0;color:#78716c;font-size:14px;">Termín</td><td style="padding:8px 0;color:#1c1917;font-size:14px;font-weight:600;text-align:right;">${formattedDate} v ${booking.time}</td></tr>
              <tr><td style="padding:8px 0;color:#78716c;font-size:14px;">Místnost</td><td style="padding:8px 0;color:#1c1917;font-size:14px;font-weight:600;text-align:right;">${roomLabel}</td></tr>
              <tr><td style="padding:8px 0;color:#78716c;font-size:14px;">Původní délka</td><td style="padding:8px 0;color:#1c1917;font-size:14px;font-weight:600;text-align:right;">${oldDuration} min (${oldPrice} Kč)</td></tr>
              <tr><td style="padding:8px 0;color:#78716c;font-size:14px;">Nová délka</td><td style="padding:8px 0;color:#166534;font-size:14px;font-weight:700;text-align:right;">${newDuration} min (${newPrice} Kč)</td></tr>
              ${refundAmount > 0 ? `<tr><td style="padding:8px 0;color:#78716c;font-size:14px;">Vráceno na kartu</td><td style="padding:8px 0;color:#15803d;font-size:14px;font-weight:700;text-align:right;">${refundAmount} Kč</td></tr>` : ''}
              <tr><td style="padding:8px 0;color:#78716c;font-size:14px;">Storno poplatek</td><td style="padding:8px 0;color:#166534;font-size:14px;font-weight:600;text-align:right;">0 Kč (zrušení/úprava správcem)</td></tr>
            </table>
          </div>

          <div style="background:#fefce8;border:1px solid #fef08a;border-radius:12px;padding:14px 18px;margin-bottom:24px;">
            <div style="color:#854d0e;font-size:13px;font-weight:700;margin-bottom:4px;">Důvod úpravy</div>
            <div style="color:#713f12;font-size:14px;line-height:1.6;">${reason}</div>
          </div>

          <p style="margin:0 0 20px;color:#57534e;font-size:15px;line-height:1.6;">
            Zbývající čas v místnosti je pro Vás plně rezervován a garantován.
          </p>
        </div>
        ${emailFooter()}
      </div>
    </div>
    `;
};

// Denní souhrn pro admina: nové a zrušené rezervace za dané období
export const generateAdminDailySummaryEmail = (
    newBookings: Partial<Booking>[],
    cancelledBookings: Partial<Booking>[],
    periodLabel: string = 'za posledních 24 hodin'
) => {
    const fmtDate = (d?: string) => {
        const p = (d || '').split('-');
        return p.length === 3 ? `${p[2]}. ${p[1]}. ${p[0]}` : (d || '');
    };
    const roomShort = (r?: number) => (r === 1 ? 'M1' : r === 2 ? 'M2' : '—');
    const statusLabel: Record<string, string> = {
        paid: 'Zaplaceno', awaiting_payment: 'Čeká na platbu', deferred_payment: 'Čeká na platbu',
        created: 'Nová', completed: 'Dokončeno', cancelled: 'Zrušeno', refunded: 'Refundováno',
        payment_review: 'Ke kontrole'
    };

    const row = (b: Partial<Booking>) => `
        <tr>
          <td style="padding:8px 10px;border-bottom:1px solid #ece3d6;font-size:13px;color:#1c1917;">${fmtDate(b.date)} <b>${b.time || ''}</b></td>
          <td style="padding:8px 10px;border-bottom:1px solid #ece3d6;font-size:13px;color:#57534e;">${roomShort(b.room)}</td>
          <td style="padding:8px 10px;border-bottom:1px solid #ece3d6;font-size:13px;color:#1c1917;">${b.bookedByName || ''}${b.clientName ? ` <span style="color:#a8a29e;">/ ${b.clientName}</span>` : ''}</td>
          <td style="padding:8px 10px;border-bottom:1px solid #ece3d6;font-size:13px;color:#57534e;text-align:right;">${typeof b.price === 'number' ? b.price + ' Kč' : ''}</td>
          <td style="padding:8px 10px;border-bottom:1px solid #ece3d6;font-size:12px;color:#78716c;text-align:right;">${statusLabel[b.status as string] || b.status || ''}</td>
        </tr>`;

    const section = (title: string, color: string, items: Partial<Booking>[]) => `
        <div style="margin-bottom:24px;">
          <h2 style="font-size:15px;color:${color};margin:0 0 8px;">${title} (${items.length})</h2>
          ${items.length === 0
            ? `<p style="margin:0;color:#a8a29e;font-size:13px;">Žádné položky.</p>`
            : `<table style="width:100%;border-collapse:collapse;background:#faf7f2;border:1px solid #ece3d6;border-radius:8px;overflow:hidden;">
                 ${items.map(row).join('')}
               </table>`}
        </div>`;

    return `
    <div style="background-color:#f1e9dc;padding:32px 16px;font-family:Helvetica,Arial,sans-serif;">
      <div style="max-width:640px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,0.06);">
        ${emailHeader()}
        <div style="padding:32px;">
          <div style="display:inline-block;background:#e0e7ff;color:#3730a3;font-size:13px;font-weight:700;padding:6px 14px;border-radius:999px;margin-bottom:16px;">Denní souhrn</div>
          <h1 style="margin:0 0 4px;font-size:22px;color:#1c1917;">Přehled rezervací</h1>
          <p style="margin:0 0 24px;color:#57534e;font-size:14px;">Nové a zrušené rezervace ${periodLabel}.</p>

          ${section('🟢 Nové rezervace', '#166534', newBookings)}
          ${section('🔴 Zrušené rezervace', '#991b1b', cancelledBookings)}
        </div>
        ${emailFooter()}
      </div>
    </div>
    `;
};

// --- GROUP EVENT EMAIL TEMPLATES ---

const resolveLecturerName = (event: any): string => {
    if (event.practitionerName && typeof event.practitionerName === 'string' && event.practitionerName.trim()) {
        return event.practitionerName.trim();
    }
    if (event.practitionerId) {
        if (event.practitionerId === 'guest' || event.practitionerId === 'external') return 'Externí lektor';
        const found = PRACTITIONERS.find(p => p.id === event.practitionerId);
        if (found && found.name) {
            return found.id === 'guest' ? 'Externí lektor' : found.name;
        }
        if (event.practitionerId === 'admin') return 'Eva';
        if (typeof event.practitionerId === 'string' && event.practitionerId.length > 0) {
            return event.practitionerId.charAt(0).toUpperCase() + event.practitionerId.slice(1);
        }
    }
    return 'Centrum Unity';
};

export const generateEventRegistrationConfirmationEmail = (
    registration: any,
    event: any,
    isPaid: boolean = false,
    receiptMeta?: Partial<ReceiptMetadata>
) => {
    const dateParts = event.date?.split('-') || [];
    const formattedDate = dateParts.length === 3 ? `${dateParts[2]}. ${dateParts[1]}. ${dateParts[0]}` : event.date;
    const greetName = toVocative(registration.clientName) || 'Vážený účastníku';
    const badgeText = isPaid ? '✓ Zaplaceno' : 'Čeká na platbu';
    const finalPrice = typeof registration.ticketTypePrice === 'number'
        ? registration.ticketTypePrice
        : (typeof event.price === 'number' ? event.price : (Number(event.price) || 0));
    const priceStr = finalPrice.toLocaleString('cs-CZ');
    const lecturerName = resolveLecturerName(event);

    const receiptPaymentId = receiptMeta?.paymentId || registration.paymentId;
    const receiptPaidAt = receiptMeta?.paidAt || registration.paidAt || registration.registeredAt;
    const receiptNumber = receiptMeta?.receiptNumber || registration.receiptNumber || formatReceiptNumber({
        paymentId: receiptPaymentId,
        fallbackId: registration.id,
        dateIso: receiptPaidAt,
    });
    const receiptBlock = (isPaid && finalPrice > 0)
        ? renderReceiptHtmlBox({
            receiptNumber,
            issuedAtIso: receiptPaidAt,
            payerName: registration.clientName || 'Účastník akce',
            payerEmail: registration.clientEmail,
            subjectDescription: `Účast na skupinové akci: ${event.title} (${formattedDate})${registration.ticketTypeName ? ` – ${registration.ticketTypeName}` : ''}`,
            amountCzk: finalPrice,
            paymentMethodLabel: receiptMeta?.paymentMethodLabel || (registration.manualPayment ? 'Hotově / Bankovní převod' : 'Online platba kartou / Apple Pay / Google Pay (GoPay)'),
            paymentId: receiptPaymentId,
        })
        : '';

    return `
    <div style="background-color:#f1e9dc;padding:32px 16px;font-family:Helvetica,Arial,sans-serif;">
      <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,0.06);">
        ${emailHeader()}
        <div style="padding:32px;">
          <div style="display:inline-block;background:${isPaid ? '#dcfce7' : '#fef3c7'};color:${isPaid ? '#15803d' : '#b45309'};font-size:13px;font-weight:700;padding:6px 14px;border-radius:999px;margin-bottom:16px;">
            ${badgeText}
          </div>
          <h1 style="margin:0 0 8px;font-size:21px;color:#1c1917;">Potvrzení registrace na akci</h1>
          <p style="margin:0 0 20px;color:#57534e;font-size:15px;line-height:1.6;">
            Ahoj ${greetName},<br/>
            tímto potvrzujeme tvou registraci na skupinovou akci v Centru Unity.
          </p>

          <div style="background:#faf7f2;border:1px solid #ece3d6;border-radius:12px;padding:20px 24px;margin-bottom:24px;">
            <table style="width:100%;border-collapse:collapse;">
              <tr>
                <td style="padding:8px 0;color:#78716c;font-size:14px;border-bottom:1px solid #ece3d6;">Název akce</td>
                <td style="padding:8px 0;color:#1c1917;font-size:14px;font-weight:600;text-align:right;border-bottom:1px solid #ece3d6;">${event.title}</td>
              </tr>
              <tr>
                <td style="padding:8px 0;color:#78716c;font-size:14px;border-bottom:1px solid #ece3d6;">Termín</td>
                <td style="padding:8px 0;color:#1c1917;font-size:14px;font-weight:600;text-align:right;border-bottom:1px solid #ece3d6;">${formattedDate} v ${event.startTime} - ${event.endTime}</td>
              </tr>
              <tr>
                <td style="padding:8px 0;color:#78716c;font-size:14px;border-bottom:1px solid #ece3d6;">Lektor</td>
                <td style="padding:8px 0;color:#1c1917;font-size:14px;font-weight:600;text-align:right;border-bottom:1px solid #ece3d6;">${lecturerName}</td>
              </tr>
              ${registration.ticketTypeName ? `
              <tr>
                <td style="padding:8px 0;color:#78716c;font-size:14px;border-bottom:1px solid #ece3d6;">Vstupenka</td>
                <td style="padding:8px 0;color:#1c1917;font-size:14px;font-weight:600;text-align:right;border-bottom:1px solid #ece3d6;">${registration.ticketTypeName}${registration.ticketTypeSpots && registration.ticketTypeSpots > 1 ? ` (${registration.ticketTypeSpots} místa)` : ''}</td>
              </tr>
              ` : ''}
              <tr>
                <td style="padding:8px 0;color:#78716c;font-size:14px;">Místo konání</td>
                <td style="padding:8px 0;color:#1c1917;font-size:14px;font-weight:600;text-align:right;">Centrum Unity (Šmilovského 10, Praha 2)</td>
              </tr>
            </table>
          </div>

          <div style="background:#f5f3f0;border-radius:12px;padding:16px 20px;margin-bottom:24px;text-align:center;">
            <div style="color:#78716c;font-size:12px;text-transform:uppercase;letter-spacing:1px;margin-bottom:4px;">Cena ${isPaid ? 'uhrazena' : 'k úhradě'}</div>
            <div style="color:#1c1917;font-size:24px;font-weight:800;">${priceStr} Kč</div>
          </div>

          ${receiptBlock}

          ${!isPaid && finalPrice > 0 ? `
          <p style="margin:0 0 20px;color:#57534e;font-size:15px;line-height:1.6;">
            Pokud platba dosud neproběhla, uhradíš ji prosím přes odkaz v platební bráně. Po úspěšném zaplacení obdržíš potvrzení o platbě.
          </p>
          ` : ''}

          <p style="margin:24px 0 0;color:#57534e;font-size:15px;line-height:1.6;">
            Těšíme se na tebe,<br/>
            tým Centra Unity
          </p>
        </div>
        ${emailFooter()}
      </div>
    </div>
    `;
};

export const generateEventRegistrationCancellationEmail = (registration: any, event: any, reason: string = '') => {
    const dateParts = event.date?.split('-') || [];
    const formattedDate = dateParts.length === 3 ? `${dateParts[2]}. ${dateParts[1]}. ${dateParts[0]}` : event.date;
    const greetName = toVocative(registration.clientName) || 'Vážený účastníku';
    const lecturerName = resolveLecturerName(event);

    return `
    <div style="background-color:#f1e9dc;padding:32px 16px;font-family:Helvetica,Arial,sans-serif;">
      <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,0.06);">
        ${emailHeader()}
        <div style="padding:32px;">
          <div style="display:inline-block;background:#fef2f2;color:#991b1b;font-size:13px;font-weight:700;padding:6px 14px;border-radius:999px;margin-bottom:16px;">
            ✕ Registrace zrušena
          </div>
          <h1 style="margin:0 0 8px;font-size:21px;color:#1c1917;">Zrušení registrace na akci</h1>
          <p style="margin:0 0 20px;color:#57534e;font-size:15px;line-height:1.6;">
            Ahoj ${greetName},<br/>
            tvoje registrace na níže uvedenou skupinovou akci byla bohužel zrušena.
          </p>

          ${reason ? `
          <div style="background:#fef2f2;border:1px solid #fecaca;border-radius:12px;padding:14px 18px;margin-bottom:24px;">
            <div style="color:#991b1b;font-size:13px;font-weight:700;margin-bottom:4px;">Důvod zrušení</div>
            <div style="color:#7f1d1d;font-size:14px;line-height:1.6;">${reason}</div>
          </div>
          ` : ''}

          <div style="background:#faf7f2;border:1px solid #ece3d6;border-radius:12px;padding:20px 24px;margin-bottom:24px;">
            <table style="width:100%;border-collapse:collapse;">
              <tr>
                <td style="padding:8px 0;color:#78716c;font-size:14px;border-bottom:1px solid #ece3d6;">Název akce</td>
                <td style="padding:8px 0;color:#1c1917;font-size:14px;font-weight:600;text-align:right;border-bottom:1px solid #ece3d6;">${event.title}</td>
              </tr>
              <tr>
                <td style="padding:8px 0;color:#78716c;font-size:14px;border-bottom:1px solid #ece3d6;">Termín</td>
                <td style="padding:8px 0;color:#1c1917;font-size:14px;font-weight:600;text-align:right;border-bottom:1px solid #ece3d6;">${formattedDate} v ${event.startTime} - ${event.endTime}</td>
              </tr>
              <tr>
                <td style="padding:8px 0;color:#78716c;font-size:14px;">Lektor</td>
                <td style="padding:8px 0;color:#1c1917;font-size:14px;font-weight:600;text-align:right;">${lecturerName}</td>
              </tr>
            </table>
          </div>

          <p style="margin:24px 0 0;color:#57534e;font-size:15px;line-height:1.6;">
            Pokud byla tvoje účast již zaplacená, budeme tě v nejbližší době kontaktovat ohledně vrácení platby.
          </p>

          <p style="margin:24px 0 0;color:#57534e;font-size:15px;line-height:1.6;">
            Tým Centra Unity
          </p>
        </div>
        ${emailFooter()}
      </div>
    </div>
    `;
};

export const generateAdminEventRegistrationNotificationEmail = (
    registration: any,
    event: any,
    paymentState: 'free' | 'paid' | 'awaiting_payment' = 'paid',
    baseUrl: string = 'https://rezervace.centrumunity.cz',
    receiptMeta?: Partial<ReceiptMetadata>
) => {
    const dateParts = event.date?.split('-') || [];
    const formattedDate = dateParts.length === 3 ? `${dateParts[2]}. ${dateParts[1]}. ${dateParts[0]}` : event.date;
    const lecturerName = resolveLecturerName(event);
    const spots = Number(registration.ticketTypeSpots) || 1;
    const spotsText = spots === 1 ? '1 místo' : spots >= 2 && spots <= 4 ? `${spots} místa` : `${spots} míst`;

    const finalPrice = typeof registration.ticketTypePrice === 'number'
        ? registration.ticketTypePrice
        : (typeof event.price === 'number' ? event.price : (Number(event.price) || 0));
    const priceStr = finalPrice.toLocaleString('cs-CZ');

    const receiptPaymentId = receiptMeta?.paymentId || registration.paymentId;
    const receiptPaidAt = receiptMeta?.paidAt || registration.paidAt || registration.registeredAt;
    const receiptNumber = receiptMeta?.receiptNumber || registration.receiptNumber || formatReceiptNumber({
        paymentId: receiptPaymentId,
        fallbackId: registration.id,
        dateIso: receiptPaidAt,
    });
    const receiptBlock = (paymentState === 'paid' && finalPrice > 0)
        ? renderReceiptHtmlBox({
            title: 'Doklad o úhradě (kopie pro účetnictví)',
            receiptNumber,
            issuedAtIso: receiptPaidAt,
            payerName: registration.clientName || 'Účastník akce',
            payerEmail: registration.clientEmail,
            subjectDescription: `Účast na skupinové akci: ${event.title} (${formattedDate})${registration.ticketTypeName ? ` – ${registration.ticketTypeName}` : ''}`,
            amountCzk: finalPrice,
            paymentMethodLabel: receiptMeta?.paymentMethodLabel || (registration.manualPayment ? 'Hotově / Bankovní převod' : 'Online platba kartou / Apple Pay / Google Pay (GoPay)'),
            paymentId: receiptPaymentId,
        })
        : '';

    const badgeConfig = {
        free: { bg: '#dcfce7', color: '#15803d', text: '✓ Bezplatná registrace (0 Kč)' },
        paid: { bg: '#dcfce7', color: '#15803d', text: '✓ Zaplaceno online (GoPay)' },
        awaiting_payment: { bg: '#fef3c7', color: '#b45309', text: '⏳ Nová objednávka – čeká na platbu' }
    }[paymentState];

    const titleText = {
        free: 'Nová bezplatná registrace na akci',
        paid: 'Platba přijata: Registrace na akci',
        awaiting_payment: 'Nová objednávka místa na akci'
    }[paymentState];

    const introText = {
        free: 'byla právě vytvořena bezplatná registrace na skupinovou akci.',
        paid: 'byla právě úspěšně zaplacena registrace na skupinovou akci.',
        awaiting_payment: 'byla právě vytvořena nová objednávka místa na skupinovou akci (čeká na úhradu přes platební bránu).'
    }[paymentState];

    const hasHash = baseUrl.includes('/#');
    const cleanBase = baseUrl.replace(/\/+$/, '').replace('/#', '');
    const adminLink = hasHash ? `${cleanBase}/#/admin` : `${cleanBase}/admin`;

    return `
    <div style="background-color:#f1e9dc;padding:32px 16px;font-family:Helvetica,Arial,sans-serif;">
      <div style="max-width:580px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,0.06);">
        ${emailHeader()}
        <div style="padding:32px;">
          <div style="display:inline-block;background:${badgeConfig.bg};color:${badgeConfig.color};font-size:13px;font-weight:700;padding:6px 14px;border-radius:999px;margin-bottom:16px;">
            ${badgeConfig.text}
          </div>
          <h1 style="margin:0 0 8px;font-size:21px;color:#1c1917;">${titleText}</h1>
          <p style="margin:0 0 20px;color:#57534e;font-size:15px;line-height:1.6;">
            Ahoj Evo,<br/>
            v rezervačním systému ${introText}
          </p>

          <div style="background:#faf7f2;border:1px solid #ece3d6;border-radius:12px;padding:20px 24px;margin-bottom:24px;">
            <table style="width:100%;border-collapse:collapse;">
              <tr>
                <td style="padding:8px 0;color:#78716c;font-size:14px;border-bottom:1px solid #ece3d6;">Název akce</td>
                <td style="padding:8px 0;color:#1c1917;font-size:14px;font-weight:700;text-align:right;border-bottom:1px solid #ece3d6;">${event.title}</td>
              </tr>
              <tr>
                <td style="padding:8px 0;color:#78716c;font-size:14px;border-bottom:1px solid #ece3d6;">Termín</td>
                <td style="padding:8px 0;color:#1c1917;font-size:14px;font-weight:600;text-align:right;border-bottom:1px solid #ece3d6;">${formattedDate} v ${event.startTime} - ${event.endTime}</td>
              </tr>
              <tr>
                <td style="padding:8px 0;color:#78716c;font-size:14px;border-bottom:1px solid #ece3d6;">Lektor / Průvodce</td>
                <td style="padding:8px 0;color:#1c1917;font-size:14px;font-weight:600;text-align:right;border-bottom:1px solid #ece3d6;">${lecturerName}</td>
              </tr>
              <tr>
                <td style="padding:8px 0;color:#78716c;font-size:14px;border-bottom:1px solid #ece3d6;">Účastník (Jméno)</td>
                <td style="padding:8px 0;color:#1c1917;font-size:14px;font-weight:700;text-align:right;border-bottom:1px solid #ece3d6;">${registration.clientName || 'Neuvedeno'}</td>
              </tr>
              <tr>
                <td style="padding:8px 0;color:#78716c;font-size:14px;border-bottom:1px solid #ece3d6;">E-mail účastníka</td>
                <td style="padding:8px 0;color:#1c1917;font-size:14px;font-weight:600;text-align:right;border-bottom:1px solid #ece3d6;">
                  <a href="mailto:${registration.clientEmail}" style="color:#6b8f71;text-decoration:none;">${registration.clientEmail || 'Neuveden'}</a>
                </td>
              </tr>
              <tr>
                <td style="padding:8px 0;color:#78716c;font-size:14px;border-bottom:1px solid #ece3d6;">Telefon</td>
                <td style="padding:8px 0;color:#1c1917;font-size:14px;font-weight:600;text-align:right;border-bottom:1px solid #ece3d6;">${registration.clientPhone || 'Neuveden'}</td>
              </tr>
              ${registration.ticketTypeName ? `
              <tr>
                <td style="padding:8px 0;color:#78716c;font-size:14px;border-bottom:1px solid #ece3d6;">Vstupenka</td>
                <td style="padding:8px 0;color:#1c1917;font-size:14px;font-weight:600;text-align:right;border-bottom:1px solid #ece3d6;">${registration.ticketTypeName} (${spotsText})</td>
              </tr>
              ` : `
              <tr>
                <td style="padding:8px 0;color:#78716c;font-size:14px;border-bottom:1px solid #ece3d6;">Počet míst</td>
                <td style="padding:8px 0;color:#1c1917;font-size:14px;font-weight:600;text-align:right;border-bottom:1px solid #ece3d6;">${spotsText}</td>
              </tr>
              `}
              <tr>
                <td style="padding:8px 0;color:#78716c;font-size:14px;border-bottom:1px solid #ece3d6;">Částka</td>
                <td style="padding:8px 0;color:#1c1917;font-size:14px;font-weight:700;text-align:right;border-bottom:1px solid #ece3d6;">${priceStr} Kč</td>
              </tr>
              ${event.capacity ? `
              <tr>
                <td style="padding:8px 0;color:#78716c;font-size:14px;border-bottom:1px solid #ece3d6;">Obsazenost akce</td>
                <td style="padding:8px 0;color:#1c1917;font-size:14px;font-weight:600;text-align:right;border-bottom:1px solid #ece3d6;">${event.currentRegistrations || 0} / ${event.capacity} míst</td>
              </tr>
              ` : ''}
              ${(registration.note || registration.clientNote) ? `
              <tr>
                <td style="padding:8px 0;color:#78716c;font-size:14px;">Poznámka</td>
                <td style="padding:8px 0;color:#1c1917;font-size:14px;font-weight:500;text-align:right;">${registration.note || registration.clientNote}</td>
              </tr>
              ` : ''}
            </table>
          </div>

          ${receiptBlock}

          <div style="text-align:center;margin:28px 0 16px;">
            <a href="${adminLink}" style="display:inline-block;background-color:#6b8f71;color:#ffffff;padding:14px 28px;text-decoration:none;border-radius:8px;font-weight:700;font-size:15px;">
              Otevřít přehled v administraci
            </a>
          </div>

          <p style="margin:24px 0 0;color:#a8a29e;font-size:13px;line-height:1.6;text-align:center;">
            Tato notifikace byla automaticky vygenerována systémem Centrum Unity pro administrátorku Evu.
          </p>
        </div>
        ${emailFooter()}
      </div>
    </div>
    `;
};

export const generateAdminEventCancellationNotificationEmail = (
    registration: any,
    event: any,
    reason: string = '',
    baseUrl: string = 'https://rezervace.centrumunity.cz'
) => {
    const dateParts = event.date?.split('-') || [];
    const formattedDate = dateParts.length === 3 ? `${dateParts[2]}. ${dateParts[1]}. ${dateParts[0]}` : event.date;
    const lecturerName = resolveLecturerName(event);

    const hasHash = baseUrl.includes('/#');
    const cleanBase = baseUrl.replace(/\/+$/, '').replace('/#', '');
    const adminLink = hasHash ? `${cleanBase}/#/admin` : `${cleanBase}/admin`;

    return `
    <div style="background-color:#f1e9dc;padding:32px 16px;font-family:Helvetica,Arial,sans-serif;">
      <div style="max-width:580px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,0.06);">
        ${emailHeader()}
        <div style="padding:32px;">
          <div style="display:inline-block;background:#fef2f2;color:#991b1b;font-size:13px;font-weight:700;padding:6px 14px;border-radius:999px;margin-bottom:16px;">
            ✕ Registrace stornována
          </div>
          <h1 style="margin:0 0 8px;font-size:21px;color:#1c1917;">Storno registrace na akci</h1>
          <p style="margin:0 0 20px;color:#57534e;font-size:15px;line-height:1.6;">
            Ahoj Evo,<br/>
            v rezervačním systému byla zrušena registrace na níže uvedenou skupinovou akci a kapacita sálu byla uvolněna.
          </p>

          ${reason ? `
          <div style="background:#fef2f2;border:1px solid #fecaca;border-radius:12px;padding:14px 18px;margin-bottom:24px;">
            <div style="color:#991b1b;font-size:13px;font-weight:700;margin-bottom:4px;">Důvod zrušení</div>
            <div style="color:#7f1d1d;font-size:14px;line-height:1.6;">${reason}</div>
          </div>
          ` : ''}

          <div style="background:#faf7f2;border:1px solid #ece3d6;border-radius:12px;padding:20px 24px;margin-bottom:24px;">
            <table style="width:100%;border-collapse:collapse;">
              <tr>
                <td style="padding:8px 0;color:#78716c;font-size:14px;border-bottom:1px solid #ece3d6;">Název akce</td>
                <td style="padding:8px 0;color:#1c1917;font-size:14px;font-weight:700;text-align:right;border-bottom:1px solid #ece3d6;">${event.title}</td>
              </tr>
              <tr>
                <td style="padding:8px 0;color:#78716c;font-size:14px;border-bottom:1px solid #ece3d6;">Termín</td>
                <td style="padding:8px 0;color:#1c1917;font-size:14px;font-weight:600;text-align:right;border-bottom:1px solid #ece3d6;">${formattedDate} v ${event.startTime} - ${event.endTime}</td>
              </tr>
              <tr>
                <td style="padding:8px 0;color:#78716c;font-size:14px;border-bottom:1px solid #ece3d6;">Lektor</td>
                <td style="padding:8px 0;color:#1c1917;font-size:14px;font-weight:600;text-align:right;border-bottom:1px solid #ece3d6;">${lecturerName}</td>
              </tr>
              <tr>
                <td style="padding:8px 0;color:#78716c;font-size:14px;border-bottom:1px solid #ece3d6;">Účastník</td>
                <td style="padding:8px 0;color:#1c1917;font-size:14px;font-weight:700;text-align:right;border-bottom:1px solid #ece3d6;">${registration.clientName || 'Neuvedeno'}</td>
              </tr>
              <tr>
                <td style="padding:8px 0;color:#78716c;font-size:14px;">E-mail</td>
                <td style="padding:8px 0;color:#1c1917;font-size:14px;font-weight:600;text-align:right;">${registration.clientEmail || 'Neuveden'}</td>
              </tr>
            </table>
          </div>

          <div style="text-align:center;margin:28px 0 16px;">
            <a href="${adminLink}" style="display:inline-block;background-color:#6b8f71;color:#ffffff;padding:14px 28px;text-decoration:none;border-radius:8px;font-weight:700;font-size:15px;">
              Otevřít administraci
            </a>
          </div>
        </div>
        ${emailFooter()}
      </div>
    </div>
    `;
};

export const generateExtensionConfirmationEmail = (
  booking: Partial<Booking>,
  extraMinutes: number,
  extensionPrice: number,
  receiptMeta?: Partial<ReceiptMetadata>
) => {
    const dateParts = booking.date?.split('-') || [];
    const formattedDate = dateParts.length === 3 ? `${dateParts[2]}. ${dateParts[1]}. ${dateParts[0]}` : booking.date;
    const roomLabel = booking.room === 1 ? 'M1 – Malá místnost' : 'M2 – Velká místnost';
    const greetName = booking.bookedByName || '';
    
    // Calculate new end time
    let startMin = 0;
    if (booking.time) {
      const [h, m] = booking.time.split(':').map(Number);
      startMin = h * 60 + m;
    }
    const totalDuration = (booking.durationMinutes || 60);
    const endMin = startMin + totalDuration;
    const endH = Math.floor(endMin / 60);
    const endM = endMin % 60;
    const endTimeStr = `${String(endH).padStart(2, '0')}:${String(endM).padStart(2, '0')}`;

    const receiptPaymentId = receiptMeta?.paymentId || booking.extensionPaymentId || booking.paymentId;
    const receiptPaidAt = receiptMeta?.paidAt || booking.extendedAt || new Date().toISOString();
    const receiptNumber = receiptMeta?.receiptNumber || booking.extensionReceiptNumber || formatReceiptNumber({
        paymentId: receiptPaymentId,
        fallbackId: `${booking.id || 'EXT'}-EXT`,
        dateIso: receiptPaidAt,
    });
    const receiptBlock = extensionPrice > 0
        ? renderReceiptHtmlBox({
            title: 'Doklad o úhradě (doplatek prodloužení)',
            receiptNumber,
            issuedAtIso: receiptPaidAt,
            payerName: resolveBookingPayerName(booking),
            payerEmail: booking.clientEmail,
            subjectDescription: `Prodloužení pronájmu (${roomLabel}) o +${extraMinutes} min – ${formattedDate} (${booking.time} – ${endTimeStr})`,
            amountCzk: extensionPrice,
            paymentMethodLabel: receiptMeta?.paymentMethodLabel || 'Online platba kartou / Apple Pay / Google Pay (GoPay)',
            paymentId: receiptPaymentId,
        })
        : '';
    
    const row = (label: string, value: string | number | undefined) => `
        <tr>
            <td style="padding:8px 0;color:#78716c;font-size:14px;border-bottom:1px solid #ece3d6;">${label}</td>
            <td style="padding:8px 0;color:#1c1917;font-size:14px;font-weight:600;text-align:right;border-bottom:1px solid #ece3d6;">${value ?? ''}</td>
        </tr>`;

    return `
    <div style="background-color:#f1e9dc;padding:32px 16px;font-family:Helvetica,Arial,sans-serif;">
      <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,0.06);">

        ${emailHeader()}

        <div style="padding:32px;">
          <div style="display:inline-block;background:#dcfce7;color:#166534;font-size:13px;font-weight:700;padding:6px 14px;border-radius:999px;margin-bottom:16px;">✓ Rezervace prodloužena</div>

          <h1 style="margin:0 0 8px;font-size:22px;color:#1c1917;">Rezervace úspěšně prodloužena</h1>
          <p style="margin:0 0 24px;color:#57534e;font-size:15px;line-height:1.6;">
            ${greetName ? `Dobrý den, ${toVocative(greetName)},` : 'Dobrý den,'}<br/>
            Vaše rezervace v Centru Unity byla úspěšně prodloužena o <strong>+${extraMinutes} minut</strong>.
          </p>

          <div style="background:#faf7f2;border:1px solid #ece3d6;border-radius:12px;padding:20px 24px;margin-bottom:24px;">
            <table style="width:100%;border-collapse:collapse;">
              ${row('Datum', formattedDate)}
              ${row('Nový časový úsek', `${booking.time} – ${endTimeStr}`)}
              ${row('Prodlouženo o', `+${extraMinutes} minut`)}
              ${row('Celková délka', `${totalDuration} minut`)}
              ${row('Místnost', roomLabel)}
              ${row('Doplatek', `${extensionPrice} Kč (uhrazeno online)`)}
              ${row('Celková cena rezervace', `${booking.price} Kč`)}
              ${booking.clientName ? row('Klient / Poznámka', booking.clientName) : ''}
              ${row('Místo konání', 'Centrum Unity, Šmilovského 10, Vinohrady, Praha 2')}
            </table>
          </div>

          ${receiptBlock}

          <p style="color:#57534e;font-size:14px;line-height:1.6;margin:0 0 8px;">
            Kalendářové exporty (.ics) a rozvrh studia byly automaticky aktualizovány.
          </p>
        </div>

        ${emailFooter()}
      </div>
    </div>
    `;
};

// Účetní / platební doklad pro administrátorku Evu (kopie do e-mailu při úhradě i vrácení platby)
export const generateAdminPaymentReceiptEmail = (params: {
    type: 'booking' | 'extension' | 'refund';
    booking: Partial<Booking>;
    amountCzk: number;
    receiptNumber?: string;
    paymentId?: string;
    issuedAtIso?: string;
    payerEmail?: string;
    extraMinutes?: number;
    reason?: string;
    isManualRefund?: boolean;
}) => {
    const isRefund = params.type === 'refund';
    const b = params.booking;
    const formattedDate = formatCzechDate(b.date);
    const roomLabel = b.room === 1 ? 'M1 – Malá místnost' : 'M2 – Velká místnost';
    const payerName = resolveBookingPayerName(b);
    const payerEmail = params.payerEmail || b.clientEmail;
    const issuedAtIso = params.issuedAtIso || (isRefund ? b.cancelledAt : b.paidAt) || new Date().toISOString();
    const paymentId = params.paymentId || (params.type === 'extension' ? b.extensionPaymentId : b.paymentId);
    const receiptNumber = params.receiptNumber || (isRefund
        ? formatRefundReceiptNumber({ paymentId, fallbackId: b.id, dateIso: issuedAtIso })
        : formatReceiptNumber({ paymentId, fallbackId: b.id, dateIso: issuedAtIso }));

    const isGroupEventBooking = b.bookingType === 'group_event';
    const groupTitleSuffix = isGroupEventBooking && b.serviceName && b.serviceName !== 'Skupinová akce' ? ` – ${b.serviceName}` : '';

    const subjectDescription = params.type === 'extension'
        ? `Prodloužení pronájmu (${roomLabel}) o +${params.extraMinutes || 30} min – ${formattedDate} v ${b.time}`
        : isRefund
            ? `Vrácení platby / dobropis k pronájmu (${roomLabel}) – ${formattedDate} v ${b.time}${params.reason ? ` (${params.reason})` : ''}`
            : isGroupEventBooking
                ? `Pronájem sálu – Skupinová akce${groupTitleSuffix} (${roomLabel}) – ${formattedDate} v ${b.time}, ${b.durationMinutes || 60} min`
                : `Pronájem prostor (${roomLabel}) – ${formattedDate} v ${b.time}, ${b.durationMinutes || 60} min`;

    const badgeBg = isRefund ? '#fef2f2' : '#dcfce7';
    const badgeColor = isRefund ? '#991b1b' : '#166534';
    const badgeText = isRefund
        ? (params.isManualRefund ? '⚠ Opravný doklad – manuální vratka z účtu' : '↩ Opravný doklad – vráceno přes GoPay')
        : params.type === 'extension'
            ? '✓ Doklad o úhradě (doplatek prodloužení)'
            : '✓ Doklad o úhradě (pronájem sálu)';

    const heading = isRefund ? 'Opravný doklad – vrácení platby' : 'Účetní doklad – přijatá platba';
    const paymentMethodLabel = isRefund
        ? (params.isManualRefund ? 'Bankovní převod (manuální vyplacení z účtu)' : 'Vrácení na platební kartu přes GoPay')
        : 'Online platba kartou / Apple Pay / Google Pay (GoPay)';

    const receiptBox = renderReceiptHtmlBox({
        title: isRefund ? 'Opravný doklad / Vratka (kopie pro účetnictví)' : 'Doklad o úhradě (kopie pro účetnictví)',
        receiptNumber,
        issuedAtIso,
        payerName,
        payerEmail,
        subjectDescription,
        amountCzk: params.amountCzk,
        paymentMethodLabel,
        paymentId,
        isRefund,
    });

    return `
    <div style="background-color:#f1e9dc;padding:32px 16px;font-family:Helvetica,Arial,sans-serif;">
      <div style="max-width:580px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,0.06);">
        ${emailHeader()}
        <div style="padding:32px;">
          <div style="display:inline-block;background:${badgeBg};color:${badgeColor};font-size:13px;font-weight:700;padding:6px 14px;border-radius:999px;margin-bottom:16px;">
            ${badgeText}
          </div>
          <h1 style="margin:0 0 8px;font-size:21px;color:#1c1917;">${heading}</h1>
          <p style="margin:0 0 16px;color:#57534e;font-size:14px;line-height:1.6;">
            Ahoj Evo,<br/>
            zasíláme automatickou kopii dokladu pro tvoje účetnictví a evidenci tržeb.
          </p>

          ${receiptBox}

          <div style="background:#faf7f2;border:1px solid #ece3d6;border-radius:12px;padding:14px 18px;font-size:13px;color:#57534e;line-height:1.6;">
            <div><strong>Lektor / Host:</strong> ${b.bookedByName || payerName}</div>
            ${b.clientName && b.bookedByUserId !== 'guest' ? `<div><strong>Klient / Poznámka:</strong> ${b.clientName}</div>` : ''}
            <div><strong>Termín lekce:</strong> ${formattedDate} v ${b.time} (${roomLabel}, ${b.durationMinutes || 60} min)</div>
            ${b.id ? `<div><strong>ID rezervace:</strong> <span style="font-family:monospace;">${b.id}</span></div>` : ''}
          </div>
        </div>
        ${emailFooter()}
      </div>
    </div>
    `;
};

// Notifikace pro administrátorku Evu při samoobslužné rezervaci skupinové akce v M2 lektorem/hostem
export const generateAdminSelfServiceGroupEventEmail = (
    booking: Partial<Booking>,
    statusLabel: string = 'Potvrzeno v kalendáři'
) => {
    const formattedDate = formatCzechDate(booking.date);
    const roomLabel = booking.room === 1 ? 'M1 – Malá místnost' : 'M2 – Velká místnost';
    const title = booking.serviceName && booking.serviceName !== 'Skupinová akce'
        ? booking.serviceName
        : 'Skupinová akce (bez názvu)';
    const equipmentLabel = booking.equipment === 'futon'
        ? 'Futon'
        : booking.equipment === 'table'
            ? 'Lehátko'
            : 'Volný sál (bez lehátka i futonu)';
    const leaderName = resolveBookingPayerName(booking);

    return `
    <div style="background-color:#f1e9dc;padding:32px 16px;font-family:Helvetica,Arial,sans-serif;">
      <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,0.06);">
        ${emailHeader()}
        <div style="padding:32px;">
          <div style="display:inline-block;background:#e0e7ff;color:#3730a3;font-size:13px;font-weight:700;padding:6px 14px;border-radius:999px;margin-bottom:16px;">
            👥 Nová skupinová akce v kalendáři
          </div>
          <h1 style="margin:0 0 8px;font-size:21px;color:#1c1917;">${title}</h1>
          <p style="margin:0 0 20px;color:#57534e;font-size:15px;line-height:1.6;">
            Ahoj Evo,<br/>
            lektor / externista si právě samostatně zarezervoval Velký sál (M2) pro skupinovou akci.
          </p>

          <div style="background:#eef2ff;border:1px solid #c7d2fe;border-radius:12px;padding:18px 20px;margin-bottom:20px;">
            <table style="width:100%;border-collapse:collapse;font-size:14px;">
              <tr><td style="padding:5px 0;color:#4338ca;">Lektor / Organizátor</td><td style="padding:5px 0;color:#1e1b4b;font-weight:700;text-align:right;">${leaderName}</td></tr>
              ${booking.clientEmail ? `<tr><td style="padding:5px 0;color:#4338ca;">E-mail</td><td style="padding:5px 0;color:#1e1b4b;font-weight:600;text-align:right;">${booking.clientEmail}</td></tr>` : ''}
              ${booking.clientPhone ? `<tr><td style="padding:5px 0;color:#4338ca;">Telefon</td><td style="padding:5px 0;color:#1e1b4b;font-weight:600;text-align:right;">${booking.clientPhone}</td></tr>` : ''}
              <tr><td style="padding:5px 0;color:#4338ca;">Termín</td><td style="padding:5px 0;color:#1e1b4b;font-weight:700;text-align:right;">${formattedDate} v ${booking.time} (${booking.durationMinutes || 60} min)</td></tr>
              <tr><td style="padding:5px 0;color:#4338ca;">Místnost</td><td style="padding:5px 0;color:#1e1b4b;font-weight:600;text-align:right;">${roomLabel}</td></tr>
              <tr><td style="padding:5px 0;color:#4338ca;">Příprava sálu</td><td style="padding:5px 0;color:#1e1b4b;font-weight:700;text-align:right;">${equipmentLabel}</td></tr>
              <tr><td style="padding:5px 0;color:#4338ca;">Cena pronájmu</td><td style="padding:5px 0;color:#1e1b4b;font-weight:700;text-align:right;">${Number(booking.price) || 0} Kč (${statusLabel})</td></tr>
            </table>
          </div>

          <div style="background:#faf7f2;border-left:3px solid #6366f1;padding:12px 16px;font-size:13px;color:#57534e;line-height:1.6;">
            <strong>Tip pro propagaci:</strong> Akce je v kalendáři označena jako <em>Skupinová akce</em>, aby ostatní lektoři věděli, jak sál připravit. Pokud chceš pomoct se sdílením letáčku nebo spoluprací na Instagramu, můžeš se s lektorem spojit.
          </div>
        </div>
        ${emailFooter()}
      </div>
    </div>
    `;
};




