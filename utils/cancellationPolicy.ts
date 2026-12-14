/**
 * Pravidla storno poplatků Centra Unity:
 * • Více než 7 dní před začátkem rezervace – vrácení 100 % částky (storno poplatek 0 %).
 * • 7 dní až 24 hodin před začátkem rezervace – storno poplatek 50 % (vrácení 50 % částky).
 * • Méně než 24 hodin před začátkem rezervace – storno poplatek 100 % (částka se nevrací).
 */

export interface CancellationPolicyResult {
  hoursDifference: number;
  daysDifference: number;
  tier: 'full_refund' | 'half_fee' | 'full_fee';
  feePercentage: number;     // 0, 50, 100
  refundPercentage: number;  // 100, 50, 0
  feeAmount: number;         // v Kč
  refundAmount: number;      // v Kč
  label: string;
  description: string;
}

export const CANCELLATION_POLICY_EFFECTIVE_DATE = '2026-11-01';

export function isSelfServiceGroupEventLocked(
  booking?: { bookingType?: string } | null,
  isAdminOverride: boolean = false
): boolean {
  return !isAdminOverride && booking?.bookingType === 'group_event';
}

export function calculateCancellationPolicy(
  dateStr: string,
  timeStr: string,
  price: number,
  now: Date = new Date(),
  isAdminOverride: boolean = false,
  bookingType?: 'individual' | 'group_event'
): CancellationPolicyResult {
  const [y, m, d] = (dateStr || '').split('-').map(Number);
  const [hh, mm] = (timeStr || '00:00').split(':').map(Number);
  const reservationDateTime = new Date(y, (m || 1) - 1, d || 1, hh || 0, mm || 0);

  const diffMs = reservationDateTime.getTime() - now.getTime();
  const hoursDifference = diffMs / (1000 * 60 * 60);
  const daysDifference = hoursDifference / 24;

  const validPrice = Math.max(0, Number(price) || 0);

  // Výjimka pro administrátora (Eva):
  // Pokud rezervaci ruší administrátorka ze strany studia, lektorovi se VŽDY vrací 100 % zaplacené částky
  // (storno poplatek 0 Kč), bez ohledu na to, jak blízko je termín do začátku (i kdyby to bylo 2 h předem).
  if (isAdminOverride) {
    return {
      hoursDifference,
      daysDifference,
      tier: 'full_refund',
      feePercentage: 0,
      refundPercentage: 100,
      feeAmount: 0,
      refundAmount: validPrice,
      label: 'Zrušeno administrátorkou Evou (100 % vrácení)',
      description: 'Zrušení ze strany studia: lektorovi se vrací 100 % zaplacené částky (storno poplatek 0 Kč) bez ohledu na čas do začátku lekce.'
    };
  }

  // Samoobslužná skupinová akce (M2): lektor ani host ji nemůže samostatně zrušit ani bezplatně přesunout.
  if (bookingType === 'group_event') {
    return {
      hoursDifference,
      daysDifference,
      tier: 'full_fee',
      feePercentage: 100,
      refundPercentage: 0,
      feeAmount: validPrice,
      refundAmount: 0,
      label: 'Skupinová akce – nelze samostatně zrušit',
      description: 'Rezervaci skupinové akce není možné samostatně zrušit ani bezplatně přesunout. Pro případnou úpravu nebo storno kontaktujte administrátorku Evu.'
    };
  }

  // Kontrola data účinnosti (1. listopadu 2026):
  // Pravidla se spouští až 1. 11. 2026 (podle data storna, tedy 'now').
  // Do 31. 10. 2026 23:59:59 včetně platí stávající pravidlo (> 24 h = 100 % vrácení, poplatek 0 Kč)
  // pro veškerá storna, i když je rezervace na listopad nebo později. Nová pravidla začínají platit až 1. 11. 2026.
  const isBeforeEffective = now < new Date('2026-11-01T00:00:00');

  if (isBeforeEffective) {
    if (hoursDifference >= 24) {
      return {
        hoursDifference,
        daysDifference,
        tier: 'full_refund',
        feePercentage: 0,
        refundPercentage: 100,
        feeAmount: 0,
        refundAmount: validPrice,
        label: 'Více než 24 h předem (původní pravidlo platné do 31. 10.)',
        description: 'Do 31. 10. 2026 platí původní pravidla: při zrušení více než 24 h předem se vrací 100 % částky (storno poplatek 0 Kč). Nová pravidla začínají platit až od 1. 11. 2026.'
      };
    } else {
      return {
        hoursDifference,
        daysDifference,
        tier: 'full_fee',
        feePercentage: 100,
        refundPercentage: 0,
        feeAmount: validPrice,
        refundAmount: 0,
        label: 'Méně než 24 hodin předem',
        description: 'Storno poplatek 100 %. Zaplacená částka se nevrací.'
      };
    }
  }

  // S účinností od 1. listopadu 2026 (a pro všechny rezervace od 1. 11. 2026):
  // 1. Více než 7 dní (168 h): vrácení 100 %, storno poplatek 0 %
  if (hoursDifference >= 168) {
    return {
      hoursDifference,
      daysDifference,
      tier: 'full_refund',
      feePercentage: 0,
      refundPercentage: 100,
      feeAmount: 0,
      refundAmount: validPrice,
      label: 'Více než 7 dní před začátkem',
      description: 'Storno poplatek 0 %. Bude vám vráceno 100 % zaplacené částky.'
    };
  }

  // 2. 7 dní až 24 hodin (24 h – 168 h): storno poplatek 50 %
  if (hoursDifference >= 24) {
    const refund = Math.round(validPrice * 0.5);
    const fee = validPrice - refund;
    return {
      hoursDifference,
      daysDifference,
      tier: 'half_fee',
      feePercentage: 50,
      refundPercentage: 50,
      feeAmount: fee,
      refundAmount: refund,
      label: '7 dní až 24 hodin před začátkem',
      description: 'Storno poplatek 50 %. Bude vám vrácena polovina (50 %) zaplacené částky.'
    };
  }

  // 3. Méně než 24 hodin (< 24 h): storno poplatek 100 %
  return {
    hoursDifference,
    daysDifference,
    tier: 'full_fee',
    feePercentage: 100,
    refundPercentage: 0,
    feeAmount: validPrice,
    refundAmount: 0,
    label: 'Méně než 24 hodin před začátkem',
    description: 'Storno poplatek 100 %. Zaplacená částka se nevrací.'
  };
}
