import assert from 'node:assert';
import { calculateCancellationPolicy, isSelfServiceGroupEventLocked } from '../utils/cancellationPolicy';
import { checkBookingCollision, calculateRentalPrice, isNewPricingActive, getRentalRates } from '../utils/scheduler';
import { generateConfirmationEmail, generateCancellationEmail, generateShortenEmail, generateExtensionConfirmationEmail, generateAdminPaymentReceiptEmail, generateEventRegistrationConfirmationEmail, generateAdminSelfServiceGroupEventEmail } from '../utils/emailTemplates';
import { formatReceiptNumber, formatRefundReceiptNumber, buildAccountingReceiptLedger } from '../utils/receipts';
import { Booking, EventRegistration, GroupEvent } from '../types';

console.log('🧪 SPUŠTĚNÍ AUTOMATICKÝCH TESTŮ STORNO PODMÍNEK A 1× PŘESUNU...\n');

let passedTests = 0;
let totalTests = 0;

function runTest(name: string, fn: () => void) {
  totalTests++;
  try {
    fn();
    console.log(`  ✅ PASS: ${name}`);
    passedTests++;
  } catch (err: any) {
    console.error(`  ❌ FAIL: ${name}`);
    console.error(`     Chyba: ${err.message}`);
    process.exitCode = 1;
  }
}

// ==========================================
// 1. TESTY VÝPOČTU STORNO PÁSEM
// ==========================================
console.log('--- 1. Testy storno pásem (calculateCancellationPolicy) ---');

const baseDate = new Date('2026-11-05T10:00:00Z');

runTest('Před 1. listopadem (např. 28. 10. pro 29. 10.) -> uplatňuje se původní pravidlo (> 24 h = 100 % refund)', () => {
  const octDate = new Date('2026-10-28T10:00:00Z');
  const result = calculateCancellationPolicy('2026-10-29', '18:00', 875, octDate);
  assert.strictEqual(result.tier, 'full_refund');
  assert.strictEqual(result.refundAmount, 875);
  assert.strictEqual(result.feeAmount, 0);
});

runTest('Před 1. listopadem (např. 29. 10. pro 2. 11. Tobi) -> nová pravidla se spouští až 1. 11., takže Tobi má nárok na 100 % refundaci (0 Kč storno)', () => {
  const octDate = new Date('2026-10-29T14:00:00');
  const result = calculateCancellationPolicy('2026-11-02', '10:00', 875, octDate);
  assert.strictEqual(result.tier, 'full_refund');
  assert.strictEqual(result.feePercentage, 0);
  assert.strictEqual(result.refundPercentage, 100);
  assert.strictEqual(result.refundAmount, 875);
  assert.strictEqual(result.feeAmount, 0);
});

runTest('Od 1. 11.: Více než 7 dní předem (10 dní) -> 100% refund, 0% storno poplatek', () => {
  // Lekce je 15. 11. 2026 v 10:00, aktuální čas je 5. 11. 2026 v 10:00 (= 240 hodin předem)
  const result = calculateCancellationPolicy('2026-11-15', '10:00', 350, baseDate);
  assert.strictEqual(result.tier, 'full_refund');
  assert.strictEqual(result.feePercentage, 0);
  assert.strictEqual(result.refundPercentage, 100);
  assert.strictEqual(result.refundAmount, 350);
  assert.strictEqual(result.feeAmount, 0);
});

runTest('Od 1. 11.: Přesně 7 dní předem (168 h) -> 100% refund, 0% storno poplatek', () => {
  // Lekce je 12. 11. 2026 v 10:00 (= přesně 7 dní / 168 hodin)
  const result = calculateCancellationPolicy('2026-11-12', '10:00', 350, baseDate);
  assert.strictEqual(result.tier, 'full_refund');
  assert.strictEqual(result.feePercentage, 0);
  assert.strictEqual(result.refundPercentage, 100);
  assert.strictEqual(result.refundAmount, 350);
  assert.strictEqual(result.feeAmount, 0);
});

runTest('Od 1. 11.: Mezi 24 h a 7 dny (např. 3 dny předem) -> 50% storno poplatek, 50% refund', () => {
  // Lekce je 8. 11. 2026 v 10:00 (= 72 hodin předem)
  const result = calculateCancellationPolicy('2026-11-08', '10:00', 350, baseDate);
  assert.strictEqual(result.tier, 'half_fee');
  assert.strictEqual(result.feePercentage, 50);
  assert.strictEqual(result.refundPercentage, 50);
  assert.strictEqual(result.refundAmount, 175);
  assert.strictEqual(result.feeAmount, 175);
});

runTest('Od 1. 11.: Přesně 24 hodin předem -> 50% storno poplatek, 50% refund', () => {
  // Lekce je 6. 11. 2026 v 10:00 (= přesně 24 hodin předem)
  const result = calculateCancellationPolicy('2026-11-06', '10:00', 350, baseDate);
  assert.strictEqual(result.tier, 'half_fee');
  assert.strictEqual(result.feePercentage, 50);
  assert.strictEqual(result.refundPercentage, 50);
  assert.strictEqual(result.refundAmount, 175);
  assert.strictEqual(result.feeAmount, 175);
});

runTest('Od 1. 11.: Lichá cena pronájmu (např. 525 Kč za 1,5 h) se správně zaokrouhluje na koruny', () => {
  const result = calculateCancellationPolicy('2026-11-08', '10:00', 525, baseDate);
  assert.strictEqual(result.tier, 'half_fee');
  assert.strictEqual(result.refundAmount + result.feeAmount, 525);
  assert.strictEqual(result.refundAmount, 263);
  assert.strictEqual(result.feeAmount, 262);
});

runTest('Od 1. 11.: Méně než 24 hodin předem (např. 12 hodin) -> 100% storno poplatek, 0 Kč refund', () => {
  // Lekce je 5. 11. 2026 v 22:00 (= 12 hodin předem)
  const result = calculateCancellationPolicy('2026-11-05', '22:00', 350, baseDate);
  assert.strictEqual(result.tier, 'full_fee');
  assert.strictEqual(result.feePercentage, 100);
  assert.strictEqual(result.refundPercentage, 0);
  assert.strictEqual(result.refundAmount, 0);
  assert.strictEqual(result.feeAmount, 350);
});

runTest('Od 1. 11.: 2 hodiny předem -> 100% storno poplatek, 0 Kč refund', () => {
  // Lekce je 5. 11. 2026 v 12:00 (= 2 hodiny předem)
  const result = calculateCancellationPolicy('2026-11-05', '12:00', 350, baseDate);
  assert.strictEqual(result.tier, 'full_fee');
  assert.strictEqual(result.refundAmount, 0);
  assert.strictEqual(result.feeAmount, 350);
});

runTest('Od 1. 11.: Rezervace s cenou 0 Kč (např. interní/admin) nevytváří záporné částky', () => {
  const result = calculateCancellationPolicy('2026-11-08', '10:00', 0, baseDate);
  assert.strictEqual(result.refundAmount, 0);
  assert.strictEqual(result.feeAmount, 0);
});

runTest('Admin výjimka: Eva zruší lekci lektora 2 hodiny předem -> lektorovi se VŽDY vrací 100 % (storno poplatek 0 Kč)', () => {
  // Lekce je za 2 hodiny, cena 875 Kč, ruší administrátor (isAdminOverride = true)
  const result = calculateCancellationPolicy('2026-11-05', '12:00', 875, baseDate, true);
  assert.strictEqual(result.tier, 'full_refund');
  assert.strictEqual(result.feePercentage, 0);
  assert.strictEqual(result.refundPercentage, 100);
  assert.strictEqual(result.refundAmount, 875);
  assert.strictEqual(result.feeAmount, 0);
  assert.ok(result.label.includes('100 % vrácení'));
});

runTest('Admin výjimka: Eva zruší lekci lektora 10 minut před začátkem -> lektorovi se vrací celá částka (storno poplatek 0 Kč)', () => {
  const tenMinutesBefore = new Date('2026-11-05T09:50:00Z');
  const result = calculateCancellationPolicy('2026-11-05', '10:00', 350, tenMinutesBefore, true);
  assert.strictEqual(result.tier, 'full_refund');
  assert.strictEqual(result.refundAmount, 350);
  assert.strictEqual(result.feeAmount, 0);
});


// ==========================================
// 2. TESTY PRAVIDLA 1× BEZPLATNÉHO PŘESUNU
// ==========================================
console.log('\n--- 2. Testy 1× bezplatného přesunu rezervace ---');

runTest('Rezervace bez předchozího přesunu (rescheduleCount = 0 nebo undefined) povolí 1. přesun', () => {
  const booking: Booking = {
    id: '1_2026-10-25_10:00',
    bookedByUserId: 'filip',
    bookedByName: 'Filip',
    room: 1,
    date: '2026-10-25',
    time: '10:00',
    durationMinutes: 60,
    price: 350,
    status: 'paid',
    paymentMethod: 'online',
    createdAt: '2026-10-20T10:00:00Z',
    rescheduleCount: 0
  };

  const isPractitioner = true;
  const canReschedule = !isPractitioner || (booking.rescheduleCount || 0) < 1;
  assert.strictEqual(canReschedule, true, 'Lektor musí mít možnost provést první přesun.');
});

runTest('Rezervace, která již byla 1× přesunuta (rescheduleCount = 1), zablokuje další přesun lektorem', () => {
  const booking: Booking = {
    id: '1_2026-10-25_10:00',
    bookedByUserId: 'filip',
    bookedByName: 'Filip',
    room: 1,
    date: '2026-10-25',
    time: '10:00',
    durationMinutes: 60,
    price: 350,
    status: 'paid',
    paymentMethod: 'online',
    createdAt: '2026-10-20T10:00:00Z',
    rescheduleCount: 1,
    rescheduledBy: 'practitioner'
  };

  const isPractitioner = true;
  const canReschedule = !isPractitioner || (booking.rescheduleCount || 0) < 1;
  assert.strictEqual(canReschedule, false, 'Druhý přesun lektorem musí být zablokován.');
});

runTest('Správce (Eva / admin) má právo přesunout termín neomezeně i při rescheduleCount >= 1', () => {
  const booking: Booking = {
    id: '1_2026-10-25_10:00',
    bookedByUserId: 'filip',
    bookedByName: 'Filip',
    room: 1,
    date: '2026-10-25',
    time: '10:00',
    durationMinutes: 60,
    price: 350,
    status: 'paid',
    paymentMethod: 'online',
    createdAt: '2026-10-20T10:00:00Z',
    rescheduleCount: 1
  };

  const isPractitioner = false; // Admin akce
  const canAdminReschedule = !isPractitioner || (booking.rescheduleCount || 0) < 1;
  assert.strictEqual(canAdminReschedule, true, 'Admin Eva musí mít právo přesunout termín kdykoliv.');
});

// ==========================================
// 3. TESTY KONTROLY KOLIZÍ PŘI PŘESUNU
// ==========================================
console.log('\n--- 3. Testy kolizí a úklidových pauz při přesunu ---');

runTest('Přesun na obsazený termín v téže místnosti je správně odmítnut jako kolize', () => {
  const existingBookings: Booking[] = [
    {
      id: '1_2026-10-26_14:00',
      bookedByUserId: 'jana_p',
      bookedByName: 'Jana P.',
      room: 1,
      date: '2026-10-26',
      time: '14:00',
      durationMinutes: 60,
      price: 350,
      status: 'paid',
      paymentMethod: 'online',
      createdAt: '2026-10-20T10:00:00Z'
    }
  ];

  const collision = checkBookingCollision({
    newDate: '2026-10-26',
    newTime: '14:00',
    durationMinutes: 60,
    room: 1,
    userId: 'filip',
    allBookings: existingBookings,
    excludeBookingId: 'booking_to_reschedule'
  });

  assert.strictEqual(collision.hasCollision, true, 'Přímý překryv musí hlásit kolizi.');
});

runTest('Přesun respektuje povinnou úklidovou pauzu 60 minut při střídání lektorů', () => {
  const existingBookings: Booking[] = [
    {
      id: '1_2026-10-26_14:00',
      bookedByUserId: 'jana_p',
      bookedByName: 'Jana P.',
      room: 1,
      date: '2026-10-26',
      time: '14:00',
      durationMinutes: 60, // končí v 15:00, pauza do 16:00
      price: 350,
      status: 'paid',
      paymentMethod: 'online',
      createdAt: '2026-10-20T10:00:00Z'
    }
  ];

  // Pokus o začátek v 15:30 (jen 30 min po Janě, jiný lektor potřebuje 60 min)
  const collision = checkBookingCollision({
    newDate: '2026-10-26',
    newTime: '15:30',
    durationMinutes: 60,
    room: 1,
    userId: 'filip',
    allBookings: existingBookings,
    excludeBookingId: 'booking_to_reschedule'
  });

  assert.strictEqual(collision.hasCollision, true, 'Začátek v úklidové pauze jiného lektora musí hlásit kolizi.');
});

runTest('Přesun na volný čas po uplynutí hygienické pauzy je povolen', () => {
  const existingBookings: Booking[] = [
    {
      id: '1_2026-10-26_14:00',
      bookedByUserId: 'jana_p',
      bookedByName: 'Jana P.',
      room: 1,
      date: '2026-10-26',
      time: '14:00',
      durationMinutes: 60, // končí v 15:00, 60 min pauza končí v 16:00
      price: 350,
      status: 'paid',
      paymentMethod: 'online',
      createdAt: '2026-10-20T10:00:00Z'
    }
  ];

  // Začátek v 16:00 je v pořádku
  const collision = checkBookingCollision({
    newDate: '2026-10-26',
    newTime: '16:00',
    durationMinutes: 60,
    room: 1,
    userId: 'filip',
    allBookings: existingBookings,
    excludeBookingId: 'booking_to_reschedule'
  });

  assert.strictEqual(collision.hasCollision, false, 'Po uplynutí úklidové pauzy nesmí být kolize.');
});

// ==========================================
// 4. TESTY ŠABLON E-MAILŮ
// ==========================================
console.log('\n--- 4. Testy e-mailových šablon ---');

runTest('Potvrzovací e-mail obsahuje text nových storno podmínek i garanci 1× přesunu', () => {
  const booking: Partial<Booking> = {
    date: '2026-10-30',
    time: '14:00',
    room: 1,
    durationMinutes: 60,
    price: 350,
    bookedByName: 'Filip'
  };

  const html = generateConfirmationEmail(booking, true);
  assert.ok(html.includes('Více než 7 dní předem: vrácení 100 %'), 'Musí obsahovat 7denní pravidlo.');
  assert.ok(html.includes('storno poplatek 50 %'), 'Musí obsahovat 50% pásmo.');
  assert.ok(html.includes('storno poplatek 100 %'), 'Musí obsahovat 100% storno pod 24 h.');
  assert.ok(html.includes('1× bezplatný přesun'), 'Musí informovat o možnosti 1× bezplatného přesunu.');
});

runTest('Storno e-mail obsahuje vyčíslení storno poplatku a vrácené částky na kartu', () => {
  const booking: Partial<Booking> = {
    date: '2026-10-25',
    time: '10:00',
    room: 2,
    durationMinutes: 60,
    price: 350,
    bookedByName: 'Kája MT',
    cancellationFee: 175,
    refundAmount: 175
  };

  const html = generateCancellationEmail(booking, 'Zrušeno lektorem.');
  assert.ok(html.includes('175 Kč'), 'Musí obsahovat vyčíslenou částku 175 Kč.');
  assert.ok(html.includes('Storno poplatek'), 'Musí obsahovat řádek Storno poplatek.');
  assert.ok(html.includes('Vráceno na kartu'), 'Musí obsahovat řádek Vráceno na kartu.');
});

runTest('Storno e-mail při zrušení správcem (Eva) uvádí 100% refundaci a důvod administrátorského zrušení', () => {
  const booking: Partial<Booking> = {
    date: '2026-11-05',
    time: '12:00',
    room: 1,
    durationMinutes: 60,
    price: 350,
    bookedByName: 'Filip',
    cancellationFee: 0,
    refundAmount: 350,
    cancelledBy: 'admin',
    cancelledByName: 'Eva (Administrátor)',
    adminCancellationOverride: true
  };

  const reason = 'Rezervace byla zrušena administrátorkou (správce studia). Lektorovi se vrací 100 % zaplacené částky (350 Kč) zpět na platební kartu.';
  const html = generateCancellationEmail(booking, reason);
  assert.ok(html.includes('350 Kč'), 'Musí obsahovat celou částku 350 Kč.');
  assert.ok(html.includes('Vráceno na kartu'), 'Musí obsahovat řádek Vráceno na kartu.');
  assert.ok(!html.includes('Storno poplatek'), 'Nesmí obsahovat storno poplatek.');
  assert.ok(html.includes('zrušena administrátorkou'), 'Musí obsahovat odůvodnění administrátorky.');
});

// ==========================================
// 5. TESTY ZKRÁCENÍ REZERVACE ADMINISTRÁTORKOU (EVA)
// ==========================================
console.log('\n--- 5. Testy zkrácení rezervace administrátorkou a vrácení rozdílu ceny ---');

runTest('Zkrácení lekce ze 120 min na 60 min v M1: lektorovi se vrací přesně 350 Kč (700 -> 350 Kč)', () => {
  const oldPrice = calculateRentalPrice('filip', 120, 1);
  const newPrice = calculateRentalPrice('filip', 60, 1);
  const refundAmount = oldPrice - newPrice;

  assert.strictEqual(oldPrice, 700);
  assert.strictEqual(newPrice, 350);
  assert.strictEqual(refundAmount, 350, 'Rozdíl ceny 350 Kč musí být refundován lektorovi.');
});

runTest('Zkrácení lekce z 90 min na 60 min v M1: lektorovi se vrací 175 Kč (525 -> 350 Kč)', () => {
  const oldPrice = calculateRentalPrice('filip', 90, 1);
  const newPrice = calculateRentalPrice('filip', 60, 1);
  const refundAmount = oldPrice - newPrice;

  assert.strictEqual(oldPrice, 525);
  assert.strictEqual(newPrice, 350);
  assert.strictEqual(refundAmount, 175, 'Rozdíl ceny 175 Kč musí být refundován lektorovi.');
});

runTest('Zkrácení lekce s nulovou cenou (např. admin Eva): refundace je 0 Kč', () => {
  const oldPrice = calculateRentalPrice('admin', 120, 1);
  const newPrice = calculateRentalPrice('admin', 60, 1);
  const refundAmount = Math.max(0, oldPrice - newPrice);

  assert.strictEqual(oldPrice, 0);
  assert.strictEqual(newPrice, 0);
  assert.strictEqual(refundAmount, 0, 'U bezplatné rezervace je refundace 0 Kč.');
});

runTest('Šablona e-mailu pro zkrácení rezervace obsahuje vrácenou částku a uvolněný čas', () => {
  const booking: Partial<Booking> = {
    date: '2026-11-10',
    time: '14:00',
    room: 1,
    durationMinutes: 60,
    price: 350,
    bookedByName: 'Jana P.'
  };

  const html = generateShortenEmail(booking, 120, 60, 350, 'Úprava rozvrhu studia.');
  assert.ok(html.includes('zkrácena o <strong>60 minut</strong>'), 'Musí obsahovat zkrácený počet minut.');
  assert.ok(html.includes('350 Kč'), 'Musí obsahovat vrácenou částku 350 Kč.');
  assert.ok(html.includes('Vráceno na kartu'), 'Musí obsahovat řádek Vráceno na kartu.');
  assert.ok(html.includes('0 Kč (zrušení/úprava správcem)'), 'Storno poplatek musí být 0 Kč.');
  assert.ok(html.includes('Úprava rozvrhu studia.'), 'Musí obsahovat uvedený důvod.');
});

// ==========================================
// 6. TESTY ÚČETNÍCH DOKLADŮ DO E-MAILU (EET / ÚČETNICTVÍ)
// ==========================================
console.log('\n--- 6. Testy účetních dokladů a opravných dokladů ---');

runTest('Číslování dokladů generuje deterministické CU-YYYY-paymentId a OD-YYYY-paymentId', () => {
  const receiptNo = formatReceiptNumber({ paymentId: '3123456789', dateIso: '2026-11-15T10:30:00Z' });
  const creditNoteNo = formatRefundReceiptNumber({ paymentId: '3123456789', dateIso: '2026-11-15T12:00:00Z' });

  assert.strictEqual(receiptNo, 'CU-2026-3123456789');
  assert.strictEqual(creditNoteNo, 'OD-2026-3123456789');
});

runTest('Potvrzovací e-mail zaplacené rezervace (> 0 Kč) obsahuje účetní doklad s údaji dodavatele a GoPay ID', () => {
  const booking: Partial<Booking> = {
    id: '2_2026-11-20_17:00',
    bookedByUserId: 'filip',
    bookedByName: 'Filip',
    date: '2026-11-20',
    time: '17:00',
    room: 2,
    durationMinutes: 90,
    price: 525,
    paymentId: '3999888777',
    paidAt: '2026-11-10T09:15:00Z',
    receiptNumber: 'CU-2026-3999888777'
  };

  const html = generateConfirmationEmail(booking, true);
  assert.ok(html.includes('Doklad o úhradě'), 'Musí obsahovat nadpis dokladu.');
  assert.ok(html.includes('CU-2026-3999888777'), 'Musí obsahovat číslo dokladu.');
  assert.ok(html.includes('Eva Kadlecová – Centrum Unity'), 'Musí obsahovat jméno provozovatele.');
  assert.ok(html.includes('73750565'), 'Musí obsahovat IČO studia.');
  assert.ok(html.includes('Neplátce DPH'), 'Musí obsahovat označení Neplátce DPH.');
  assert.ok(html.includes('Nejsem plátce DPH'), 'Musí obsahovat informaci Nejsem plátce DPH.');
  assert.ok(html.includes('3999888777'), 'Musí obsahovat ID transakce GoPay.');
});

runTest('Bezplatná rezervace správce (0 Kč) negeneruje účetní doklad', () => {
  const booking: Partial<Booking> = {
    id: '1_2026-11-20_10:00',
    bookedByUserId: 'admin',
    bookedByName: 'Eva',
    date: '2026-11-20',
    time: '10:00',
    room: 1,
    durationMinutes: 60,
    price: 0
  };

  const html = generateConfirmationEmail(booking, true);
  assert.ok(!html.includes('Doklad o úhradě'), 'Pro 0 Kč interní rezervaci nesmí být vystaven účetní doklad.');
  assert.ok(!html.includes('Č. dokladu:'), 'Pro 0 Kč interní rezervaci nesmí být číslo dokladu.');
});

runTest('Kopie dokladu a opravného dokladu pro administrátorku Evu obsahují správné částky i štítky', () => {
  const booking: Partial<Booking> = {
    id: '1_2026-11-22_14:00',
    bookedByUserId: 'guest',
    bookedByName: 'Host / Externista',
    clientName: 'Jan Novák',
    clientEmail: 'jan@example.cz',
    date: '2026-11-22',
    time: '14:00',
    room: 1,
    durationMinutes: 60,
    price: 350,
    paymentId: '3555444333',
    paidAt: '2026-11-12T11:00:00Z'
  };

  const extHtml = generateExtensionConfirmationEmail({ ...booking, durationMinutes: 90, price: 525 }, 30, 175, {
    receiptNumber: 'CU-2026-3555444999',
    paymentId: '3555444999',
    paidAt: '2026-11-22T14:15:00Z'
  });
  assert.ok(extHtml.includes('CU-2026-3555444999'), 'Prodloužení musí obsahovat číslo doplatkového dokladu.');
  assert.ok(extHtml.includes('175'), 'Prodloužení musí obsahovat doplatek 175 Kč.');

  const refundHtml = generateAdminPaymentReceiptEmail({
    type: 'refund',
    booking,
    amountCzk: 175,
    receiptNumber: 'OD-2026-3555444333',
    paymentId: '3555444333',
    reason: 'Storno poplatek 50 % (vráceno 50 %)',
    isManualRefund: false
  });
  assert.ok(refundHtml.includes('OD-2026-3555444333'), 'Opravný doklad musí obsahovat číslo OD-YYYY-ID.');
  assert.ok(refundHtml.includes('−175 Kč'), 'Opravný doklad musí obsahovat zápornou vrácenou částku.');
  assert.ok(refundHtml.includes('73750565'), 'Opravný doklad musí obsahovat IČO studia.');

  const eventRegHtml = generateEventRegistrationConfirmationEmail(
    { id: 'reg-1', clientName: 'Petra', clientEmail: 'petra@example.cz', paymentId: '3777666555', paidAt: '2026-11-12T11:00:00Z' },
    { title: 'Zvuková lázeň', date: '2026-11-25', startTime: '18:00', endTime: '20:00', price: 650, practitionerId: 'admin' },
    true
  );
  assert.ok(eventRegHtml.includes('CU-2026-3777666555'), 'Potvrzení skupinové akce musí obsahovat číslo dokladu.');
  assert.ok(eventRegHtml.includes('650 Kč'), 'Potvrzení skupinové akce musí obsahovat částku 650 Kč.');
});

runTest('Měsíční účetní kniha dokladů přesně páruje příjmy, prodloužení, zkrácení, vratky i akce a vynechává 0 Kč / neuhrazené', () => {
  const bookings: Booking[] = [
    // 1) Běžná zaplacená rezervace (350 Kč) + doplatek za prodloužení (175 Kč)
    {
      id: '1_2026-11-10_10:00',
      bookedByUserId: 'filip',
      bookedByName: 'Filip',
      room: 1,
      date: '2026-11-10',
      time: '10:00',
      durationMinutes: 90,
      price: 525,
      status: 'paid',
      paymentMethod: 'online',
      paymentId: '3001',
      receiptNumber: 'CU-2026-3001',
      paidAt: '2026-11-05T10:00:00Z',
      createdAt: '2026-11-05T09:55:00Z',
      extendedAt: '2026-11-10T10:30:00Z',
      extensionPaymentId: '3002',
      extensionReceiptNumber: 'CU-2026-3002',
      extensionAmount: 175
    },
    // 2) Zkrácená rezervace (původně 700 Kč -> zkráceno na 350 Kč, vratka -350 Kč)
    {
      id: '2_2026-11-12_14:00',
      bookedByUserId: 'jana_p',
      bookedByName: 'Jana P.',
      room: 2,
      date: '2026-11-12',
      time: '14:00',
      durationMinutes: 60,
      originalDurationMinutes: 120,
      originalPrice: 700,
      price: 350,
      status: 'paid',
      paymentMethod: 'online',
      paymentId: '3003',
      paidAt: '2026-11-06T09:00:00Z',
      createdAt: '2026-11-06T08:55:00Z',
      shortenedAt: '2026-11-11T12:00:00Z',
      shortenRefundAmount: 350
    },
    // 3) Storno s 50% vratkou (350 Kč uhrazeno -> -175 Kč vráceno)
    {
      id: '1_2026-11-15_16:00',
      bookedByUserId: 'guest',
      bookedByName: 'Host / Externista',
      clientName: 'Karel',
      room: 1,
      date: '2026-11-15',
      time: '16:00',
      durationMinutes: 60,
      price: 350,
      status: 'cancelled',
      paymentMethod: 'online',
      paymentId: '3004',
      paidAt: '2026-11-08T10:00:00Z',
      createdAt: '2026-11-08T09:55:00Z',
      cancelledAt: '2026-11-13T10:00:00Z',
      refundAmount: 175,
      cancellationFee: 175
    },
    // 4) Expirovaná neuhrazená rezervace (nesmí mít doklad!)
    {
      id: '1_2026-11-16_10:00',
      bookedByUserId: 'filip',
      bookedByName: 'Filip',
      room: 1,
      date: '2026-11-16',
      time: '10:00',
      durationMinutes: 60,
      price: 350,
      status: 'cancelled',
      cancellationReason: 'payment_expired',
      paymentMethod: 'online',
      createdAt: '2026-11-09T10:00:00Z',
      cancelledAt: '2026-11-09T10:15:00Z'
    },
    // 5) Interní rezervace Evy za 0 Kč (nesmí mít doklad!)
    {
      id: '2_2026-11-17_10:00',
      bookedByUserId: 'admin',
      bookedByName: 'Eva',
      room: 2,
      date: '2026-11-17',
      time: '10:00',
      durationMinutes: 60,
      price: 0,
      status: 'paid',
      paymentMethod: 'invoice',
      createdAt: '2026-11-09T11:00:00Z'
    }
  ];

  const groupEvents: GroupEvent[] = [
    {
      id: 'ev-1',
      title: 'Kakaová ceremonie',
      practitionerId: 'admin',
      date: '2026-11-20',
      startTime: '18:00',
      endTime: '20:00',
      capacity: 15,
      price: 600,
      room: 2,
      createdAt: '2026-11-01T10:00:00Z'
    }
  ];

  const eventRegistrations: EventRegistration[] = [
    {
      id: 'reg-paid',
      eventId: 'ev-1',
      clientName: 'Lucie',
      clientEmail: 'lucie@example.cz',
      paymentStatus: 'paid',
      registeredAt: '2026-11-10T12:00:00Z',
      paidAt: '2026-11-10T12:05:00Z',
      paymentId: '3005',
      receiptNumber: 'CU-2026-3005'
    },
    {
      id: 'reg-unpaid',
      eventId: 'ev-1',
      clientName: 'Neplatič',
      clientEmail: 'ne@example.cz',
      paymentStatus: 'cancelled',
      registeredAt: '2026-11-10T12:00:00Z'
    }
  ];

  const ledger = buildAccountingReceiptLedger({ bookings, eventRegistrations, groupEvents });

  // Očekáváme: 3001 (+350), 3002 (+175), 3003 (+700), OD-3003 (-350), 3004 (+350), OD-3004 (-175), 3005 (+600) => 7 položek
  assert.strictEqual(ledger.length, 7, 'Musí obsahovat přesně 7 reálných účetních položek.');
  const netSum = ledger.reduce((acc, e) => acc + e.amountCzk, 0);
  // 525 + 350 (po zkrácení) + 175 (storno poplatek) + 600 (akce) = 1650 Kč
  assert.strictEqual(netSum, 1650, 'Čistý účetní součet (příjmy mínus vratky) musí přesně sedět na 1 650 Kč.');
  assert.ok(ledger.some(e => e.receiptNumber === 'CU-2026-3002' && e.amountCzk === 175));
  assert.ok(ledger.some(e => e.receiptNumber === 'OD-2026-3003' && e.amountCzk === -350));
  assert.ok(ledger.some(e => e.receiptNumber === 'OD-2026-3004' && e.amountCzk === -175));
});

// ==========================================
// 7. TESTY CENÍKU OD 1. 1. 2027 A SAMOOBSLUŽNÝCH SKUPINOVÝCH AKCÍ
// ==========================================
console.log('\n--- 7. Testy ceníku 2027 (dle createdAt) a skupinových akcí v kalendáři ---');

runTest('Ceník do 31. 12. 2026 23:59:59 CET účtuje 350 Kč/h a 1 700 Kč/den i pro termíny v roce 2027', () => {
  const dec31Late = '2026-12-31T23:59:59+01:00'; // 22:59:59 UTC
  assert.strictEqual(isNewPricingActive(dec31Late), false);
  assert.strictEqual(getRentalRates(dec31Late).room1, 350);
  assert.strictEqual(calculateRentalPrice('filip', 60, 1, dec31Late), 350);
  assert.strictEqual(calculateRentalPrice('filip', 90, 2, dec31Late), 525);
  assert.strictEqual(calculateRentalPrice('guest', 720, 2, dec31Late), 1700);
  assert.strictEqual(calculateRentalPrice('admin', 720, 2, dec31Late), 0);
});

runTest('Jednotný ceník od 1. 1. 2027 00:00:00 CET účtuje 400 Kč/h a 1 800 Kč/den pro M1 i M2', () => {
  const jan1Midnight = '2027-01-01T00:00:00+01:00'; // 2026-12-31T23:00:00.000Z
  assert.strictEqual(isNewPricingActive(jan1Midnight), true);
  assert.strictEqual(getRentalRates(jan1Midnight).room1, 400);
  assert.strictEqual(getRentalRates(jan1Midnight).room2, 400);
  assert.strictEqual(calculateRentalPrice('filip', 60, 1, jan1Midnight), 400);
  assert.strictEqual(calculateRentalPrice('filip', 90, 2, jan1Midnight), 600);
  assert.strictEqual(calculateRentalPrice('guest', 120, 2, jan1Midnight), 800);
  assert.strictEqual(calculateRentalPrice('guest', 720, 2, jan1Midnight), 1800);
  assert.strictEqual(calculateRentalPrice('admin', 120, 2, jan1Midnight), 0);
});

runTest('Objednávka vytvořená v prosinci 2026 si drží sazbu 350 Kč/h i při pozdějším prodloužení/zkrácení', () => {
  const createdIn2026 = '2026-12-20T14:00:00+01:00';
  const orig60 = calculateRentalPrice('jana_p', 60, 2, createdIn2026);
  const ext90 = calculateRentalPrice('jana_p', 90, 2, createdIn2026);
  const short30 = calculateRentalPrice('jana_p', 30, 2, createdIn2026);
  assert.strictEqual(orig60, 350);
  assert.strictEqual(ext90 - orig60, 175);
  assert.strictEqual(orig60 - short30, 175);
});

runTest('Samoobslužná skupinová akce (bookingType: group_event) se promítne do e-mailu, dokladu i upozornění pro Evu', () => {
  const groupBooking: Booking = {
    id: '2_2027-01-18_17:00',
    bookedByUserId: 'jana_p',
    bookedByName: 'Jana P.',
    bookingType: 'group_event',
    serviceName: 'Kakaová ceremonie',
    equipment: 'none',
    date: '2027-01-18',
    time: '17:00',
    durationMinutes: 180,
    room: 2,
    price: 1200,
    status: 'paid',
    paymentMethod: 'online',
    paymentId: '3999000111',
    paidAt: '2027-01-05T10:00:00Z',
    createdAt: '2027-01-05T09:55:00Z'
  };

  const confHtml = generateConfirmationEmail(groupBooking, true);
  assert.ok(confHtml.includes('Skupinová akce'), 'Potvrzení musí označit skupinovou akci.');
  assert.ok(confHtml.includes('Kakaová ceremonie'), 'Potvrzení musí obsahovat název skupinové akce.');
  assert.ok(confHtml.includes('CU-2027-3999000111'), 'Potvrzení musí obsahovat číslo dokladu z roku 2027.');
  assert.ok(confHtml.includes('Storno podmínky – Skupinová akce'), 'Potvrzení skupinovky musí uvádět zákaz samostatného storna.');
  assert.ok(!confHtml.includes('1× bezplatný přesun'), 'Potvrzení skupinovky nesmí nabízet 1× bezplatný přesun.');

  const evaAlertHtml = generateAdminSelfServiceGroupEventEmail(groupBooking, 'Zaplaceno online (GoPay)');
  assert.ok(evaAlertHtml.includes('Kakaová ceremonie'), 'Upozornění pro Evu musí obsahovat název akce.');
  assert.ok(evaAlertHtml.includes('Volný sál'), 'Upozornění pro Evu musí obsahovat přípravu sálu.');
  assert.ok(evaAlertHtml.includes('1200 Kč'), 'Upozornění pro Evu musí obsahovat cenu pronájmu.');

  const ledger = buildAccountingReceiptLedger({
    bookings: [groupBooking],
    eventRegistrations: [],
    groupEvents: []
  });
  assert.strictEqual(ledger.length, 1);
  assert.ok(ledger[0].categoryLabel.includes('Skupinová akce'));
  assert.ok(ledger[0].subjectDescription.includes('Kakaová ceremonie'));
});

runTest('Samoobslužnou skupinovou akci nelze samostatně zrušit ani přesunout (zrušit může jen Eva / admin)', () => {
  const groupBooking: Partial<Booking> = {
    bookingType: 'group_event',
    date: '2027-02-20',
    time: '17:00',
    price: 1200
  };
  const indivBooking: Partial<Booking> = {
    bookingType: 'individual',
    date: '2027-02-20',
    time: '17:00',
    price: 400
  };

  // Lektor ani host nemůže zrušit ani přesunout skupinovku
  assert.strictEqual(isSelfServiceGroupEventLocked(groupBooking, false), true);
  // Individuální rezervace zůstává odemčená
  assert.strictEqual(isSelfServiceGroupEventLocked(indivBooking, false), false);
  // Eva (admin) může zrušit/upravit i skupinovku
  assert.strictEqual(isSelfServiceGroupEventLocked(groupBooking, true), false);

  const farFutureNow = new Date('2027-01-01T10:00:00');
  const blockedPolicy = calculateCancellationPolicy('2027-02-20', '17:00', 1200, farFutureNow, false, 'group_event');
  assert.strictEqual(blockedPolicy.tier, 'full_fee');
  assert.strictEqual(blockedPolicy.refundAmount, 0);
  assert.strictEqual(blockedPolicy.feePercentage, 100);

  const adminPolicy = calculateCancellationPolicy('2027-02-20', '17:00', 1200, farFutureNow, true, 'group_event');
  assert.strictEqual(adminPolicy.tier, 'full_refund');
  assert.strictEqual(adminPolicy.refundAmount, 1200);
  assert.strictEqual(adminPolicy.feeAmount, 0);
});

// ==========================================
// VÝSLEDKY TESTŮ
// ==========================================
console.log('\n==========================================');
console.log(`🎉 VÝSLEDEK TESTŮ: ${passedTests} z ${totalTests} testů ÚSPĚŠNĚ PROBĚHLO.`);
console.log('==========================================\n');

if (passedTests === totalTests) {
  process.exit(0);
} else {
  process.exit(1);
}
