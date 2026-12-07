
export enum Role {
  CLIENT = 'CLIENT', // Prepared for Phase 2 client portal
  PRACTITIONER = 'PRACTITIONER',
  ADMIN = 'ADMIN'
}

export interface Service {
  id: string;
  name: string;
  durationMinutes: number;
  price: number;
  type: '1-1' | 'group' | 'rental'; 
  targetRoom?: 1 | 2; 
  maxCapacity?: number;
}

export interface Practitioner {
  id: string;
  name: string;
  title: string;
  category: string;
  imageUrl: string;
  rating: number;
  reviewCount: number;
  description: string;
  specialties: string[];
  availability?: string[]; // Phase 1.5: Pracovní doba (0 = Ne, 1 = Po...)
  services: Service[];
  role?: Role;
  isActive?: boolean;
  pin?: string; // New: Simple auth for coworking model
  email?: string; // E-mail lektora - sem chodí potvrzení o rezervaci/platbě a storno
  colorCode?: string; // Phase 1.5: Barevné kódování v kalendáři (např. '#10b981' nebo 'bg-emerald-500')
  calendarSyncToken?: string; // Phase 1.5: Bezpečnostní token pro iCal/ICS feed (export do telefonu)
}

export type BookingStatus = 'created' | 'awaiting_payment' | 'deferred_payment' | 'paid' | 'cancelled' | 'completed' | 'refunded' | 'payment_review';

export interface Booking {
  id: string;
  bookedByUserId: string; // ID lektora, který si místnost pronajal
  bookedByName: string;   // Jméno lektora
  
  // Expanded fields for dashboard compatibility and CRM
  bookingType?: 'individual' | 'group_event';
  serviceName?: string;
  equipment?: 'table' | 'futon' | 'none';
  
  date: string; // ISO date string "YYYY-MM-DD"
  time: string; // "HH:MM"
  durationMinutes: number;
  
  status: BookingStatus;
  price: number; // Cena pronájmu, kterou lektor dluží studiu
  paymentMethod: 'invoice' | 'qr' | 'online';
  
  room: 1 | 2; // 1 = Malá, 2 = Velká
  
  // Optional Client Data (CRM for the practitioner)
  clientName?: string;
  clientEmail?: string;
  clientPhone?: string;
  note?: string; 
  
  cancelledAt?: string; // ISO date string
  cancellationReason?: string; // Proč byla rezervace zrušena (payment_expired, payment_cancelled, cancelled_by_guest, cancelled_by_admin_full_refund, ...)
  cancelledBy?: 'admin' | 'practitioner' | 'guest'; // Kdo storno provedl
  cancelledByName?: string; // Jméno osoby, která storno provedla (např. 'Eva (Administrátor)')
  adminCancellationOverride?: boolean; // True, pokud admin vrátil plnou částku (100 %) i v době platnosti storno poplatků
  refundAmount?: number; // Vrácená částka v Kč přes GoPay (např. 100 % nebo 50 %)
  cancellationFee?: number; // Storno poplatek v Kč (např. 0 %, 50 % nebo 100 %)
  
  rescheduledAt?: string; // Kdy byla rezervace přesunuta
  originalDate?: string;  // Původní datum před přesunem
  originalTime?: string;  // Původní čas před přesunem
  rescheduleReason?: string; // Důvod přesunu termínu
  rescheduleCount?: number; // Počet přesunů (lektor má povolen max. 1 bezplatný přesun)
  rescheduledBy?: 'admin' | 'practitioner'; // Kdo přesun provedl

  paymentId?: string; // Pro refundace testovacích nebo skutečných plateb před uplynutím termínu
  receiptNumber?: string; // Číslo účetního/platebního dokladu (např. CU-2026-3245678901)
  extensionReceiptNumber?: string; // Číslo dokladu za prodloužení rezervace
  manualRefundRequired?: boolean; // Nastaveno na true, pokud automatická refundace přes GoPay selhala (např. kód 330) a je nutné vrátit peníze ručně z banky
  manualRefundSettled?: boolean;  // Nastaveno administrátorem, jakmile byly peníze odeslány z bankovního účtu
  manualRefundSettledAt?: string; // Datum vyrovnání manuální refundace
  gopayRefundError?: string;      // Detail chyby z GoPay pro technickou diagnostiku

  createdAt: string;
  paidAt?: string; // Kdy byla rezervace reálně zaplacena (pro finanční přehled a shodu s GoPay)
  paymentRequestedAt?: string; // Kdy byla odeslána výzva k platbě (od tohoto času se počítá okno na platbu)
  reminderSentAt?: string; // Kdy byla odeslána připomínka platby (aby se poslala jen jednou)
  extendedAt?: string; // Kdy byla rezervace prodloužena
  extensionPaymentId?: string; // ID platby doplatku v GoPay
  extensionAmount?: number; // Výše uhrazeného doplatku za prodloužení v Kč
  shortenedAt?: string; // Kdy byla rezervace zkrácena administrátorkou (Eva)
  shortenedBy?: 'admin'; // Kdo zkrácení provedl
  shortenedByName?: string; // Jméno osoby, která zkrácení provedla ('Eva (Administrátor)')
  originalDurationMinutes?: number; // Původní délka před zkrácením v minutách
  originalPrice?: number; // Původní cena pronájmu před zkrácením v Kč
  shortenRefundAmount?: number; // Částka vrácená lektorovi za uvolněný čas na platební kartu v Kč
  shortenReason?: string; // Zaznamenaný důvod zkrácení termínu
  pendingExtension?: {
    extraMinutes: number;
    newTotalMinutes: number;
    newTotalPrice: number;
    paymentId: string;
    requestedAt: string;
  };
  recurringGroupId?: string; // Phase 1.5: ID pro spojení opakujících se rezervací
}

// Phase 1.5: Čekací listina
export interface WaitlistEntry {
  id: string;
  room: 1 | 2;
  date: string;
  time: string;
  clientName: string;
  clientEmail?: string;
  clientPhone?: string;
  createdAt: string;
}

// Nové modely pro Skupinové akce (Workshopy/Lekce)
export interface TicketType {
  id: string;
  name: string;
  price: number;
  spots: number; // Kolik míst v kapacitě tato vstupenka zabírá
}

export interface GroupEvent {
  id: string;
  title: string;
  description?: string;
  practitionerId: string; // Kdo akci vede
  practitionerName?: string; // Jméno lektora
  date: string; // YYYY-MM-DD
  startTime: string; // HH:MM
  endTime: string; // HH:MM
  capacity: number; // Maximální počet účastníků
  price: number; // Cena za osobu (výchozí základní cena)
  ticketTypes?: TicketType[]; // Novinka: Více variant vstupenek
  room: 2; // Zatím natvrdo uzamčeno na Velkou místnost (2)
  equipment?: 'none' | 'table' | 'futon'; // Příprava sálu / vybavení (výchozí 'none' = volný sál bez lehátka i futonu)
  createdAt: string;
  currentRegistrations?: number;
}

export interface EventRegistration {
  id: string;
  eventId: string; // Vazba na GroupEvent
  clientName: string;
  clientEmail: string;
  clientPhone?: string;
  paymentStatus: 'paid' | 'unpaid' | 'awaiting_payment' | 'cancelled';
  registeredAt: string;
  paidAt?: string;
  manualPayment?: boolean;
  paymentId?: string;
  receiptNumber?: string;
  paymentUrl?: string;
  ticketTypeId?: string; // ID vybrané varianty vstupenky
  ticketTypeName?: string; // Název vybrané varianty vstupenky
  ticketTypePrice?: number; // Cena v době nákupu
  ticketTypeSpots?: number; // Kolik míst tato varianta zabrala
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
  timestamp: number;
}

export interface ReferralLog {
  id: string;
  source: string;
  referrer: string;
  path: string;
  timestamp: string;
  date: string;
}

export interface ReferralStats {
  total: number;
  today: number;
  last7Days: number;
  lastReferralAt?: string;
  recent: ReferralLog[];
}

export interface PractitionerBIMetrics {
  practitionerId: string;
  name: string;
  avatarUrl?: string;
  role?: string;
  colorCode?: string;
  isCustomPhoto?: boolean;
  realizedRevenue: number;
  pendingRevenue: number;
  totalRevenue: number;
  revenueSharePercent: number;
  durationMinutes: number;
  reservedHours: number;
  hoursSharePercent: number;
  absoluteStudioOccupancyPercent: number;
  bookingCount: number;
  averagePricePerHour: number;
  averageDurationMinutes: number;
  room1Hours: number;
  room2Hours: number;
  bookings: Booking[];
}

export interface MonthlyBIReport {
  key: string;
  label: string;
  year: number;
  month: number;
  isCurrent: boolean;
  daysInMonth: number;
  totalTheoreticalCapacityHours: number;
  totalRealizedRevenue: number;
  totalPendingRevenue: number;
  totalRevenue: number;
  totalReservedHours: number;
  totalBookingCount: number;
  overallStudioOccupancyPercent: number;
  averagePricePerHour: number;
  activePractitionersCount: number;
  practitioners: PractitionerBIMetrics[];
}
