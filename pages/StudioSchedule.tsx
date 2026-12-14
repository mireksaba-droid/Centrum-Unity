import React, { useState, useMemo, useEffect } from 'react';
import { Booking, BookingStatus, Practitioner, GroupEvent, Role } from '../types';
import { GENERATED_TIMES, BUFFER_SAME_USER, BUFFER_DIFF_USER, RENTAL_PRICING_2027 } from '../constants';
import Button from '../components/Button';
import { MiniCalendar } from '../components/MiniCalendar';
import { Calendar, ChevronLeft, ChevronRight, Clock, User, Users, Check, AlertCircle, AlertTriangle, Info, Lock, Zap, LogOut, Loader2, Bed, Layers, Sparkles, History, Monitor, Smartphone, Mail, Phone, X, LayoutDashboard, RefreshCw, Scissors } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useToast } from '../contexts/ToastContext';
import { useStore } from '../store/useStore';
import { checkBookingCollision, calculateRentalPrice, timeToMinutes, getRentalRates, isNewPricingActive } from '../utils/scheduler';
import { calculateCancellationPolicy, isSelfServiceGroupEventLocked } from '../utils/cancellationPolicy';
import { generateConfirmationEmail } from '../utils/emailTemplates';
import { capitalizeName } from '../utils/vocative';
import { formatLocalDate, parseLocalDate } from '../utils/dateUtils';
import RescheduleModal from '../components/RescheduleModal';
import ExtendBookingModal from '../components/ExtendBookingModal';
import ShortenBookingModal from '../components/ShortenBookingModal';

declare global {
  interface Window {
    _gopay?: any;
    gopay?: any;
  }
}

interface StudioScheduleProps {
  currentUser: Practitioner;
  allBookings: Booking[];
  groupEvents?: GroupEvent[];
  onBook: (bookingData: Partial<Booking>) => Promise<void>;
  onCancel: (bookingId: string) => Promise<void>;
  onLogout: () => void;
}

const DAYS_MAP = ['Ne', 'Po', 'Út', 'St', 'Čt', 'Pá', 'So'];

const StudioSchedule: React.FC<StudioScheduleProps> = ({ 
    currentUser, 
    allBookings, 
    groupEvents = [],
    onBook, 
    onCancel,
    onLogout
}) => {
    // Hooks
    const { token, practitionersList, updateBookingStatus, updateBookingEquipment, attachPaymentId, removeBooking, adminRescheduleBooking } = useStore();
    const { addToast } = useToast();
    const [isUpdatingEquipment, setIsUpdatingEquipment] = useState(false);

    const handleUpdateEquipment = async (bookingId: string, newEq: 'table' | 'futon' | 'none') => {
        setIsUpdatingEquipment(true);
        try {
            await updateBookingEquipment(bookingId, newEq);
            setBookingToCancel(prev => prev ? { ...prev, equipment: newEq } : null);
            const eqLabel = newEq === 'futon' ? 'Futon' : newEq === 'table' ? 'Lehátko' : 'Bez vybavení';
            addToast('success', 'Vybavení upraveno', `Vybavení sálu bylo změněno na ${eqLabel}.`);
        } catch (err: any) {
            addToast('error', 'Chyba', err.message || 'Nepodařilo se změnit vybavení.');
        } finally {
            setIsUpdatingEquipment(false);
        }
    };

    const sendConfirmationEmail = async (booking: Booking, isPaid: boolean = false) => {
        // Příjemci: klient (pokud vyplněn) + lektor, který rezervaci vytvořil.
        const practitioner = practitionersList.find(p => p.id === booking.bookedByUserId);
        const recipientList = [booking.clientEmail, practitioner?.email]
            .map(x => (x || '').trim())
            .filter(Boolean)
            .join(', ');

        if (recipientList) {
            const emailHtml = generateConfirmationEmail(booking, isPaid);

            fetch('/api/send-email', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify({
                    to: recipientList,
                    subject: 'Potvrzení rezervace - Centrum Unity',
                    html: emailHtml
                })
            }).catch(console.error); // Do not block UI
        }
    };

    // Handle Return from GoPay Redirect
    useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        const paymentId = params.get('id');
        if (paymentId) {
            // Find booking with this paymentId
            const booking = allBookings.find(b => b.paymentId === String(paymentId));
            if (booking && booking.status !== 'paid') {
                // Verify with backend
                fetch(`/api/gopay/status?id=${paymentId}`)
                    .then(res => res.json())
                    .then(data => {
                        if (data.state === 'PAID') {
                            updateBookingStatus(booking.id, 'paid');
                            addToast('success', 'Platba úspěšná', 'Vaše rezervace byla zaplacena.');
                            // Potvrzovací e-mail odešle server v rámci /api/gopay/status (na clientEmail),
                            // aby dorazil právě jednou a správnému příjemci - klient ho už neposílá.
                        } else if (data.state === 'CANCELED' || data.state === 'TIMEOUTED') {
                            addToast('error', 'Platba neúspěšná', 'Platba byla zrušena nebo vypršela, termín se uvolnil. Můžete to zkusit znovu.');
                            // Server rezervaci zrušil i poslal e-mail v rámci /api/gopay/status.
                            // Klient jen promítne stav lokálně (bez dalšího e-mailu). Důvod dle stavu z brány.
                            updateBookingStatus(booking.id, 'cancelled', data.state === 'TIMEOUTED' ? 'payment_expired' : 'payment_cancelled');
                        } else {
                            addToast('info', 'Zpracováváme platbu', 'Čekáme na potvrzení platby od banky.');
                        }
                    })
                    .catch(err => console.error("Error checking gopay status:", err));
            }
            
            // Clean up URL
            const newUrl = window.location.pathname;
            window.history.replaceState({}, document.title, newUrl);
        }
    }, [allBookings, updateBookingStatus, addToast]);

    // View State
    const [viewMode, setViewMode] = useState<'day' | 'week'>('week');
    const [currentDate, setCurrentDate] = useState(new Date()); 
    const [showCalendarPicker, setShowCalendarPicker] = useState(false);
    
    // Check screen size on mount and resize
    useEffect(() => {
        const handleResize = () => {
            if (window.innerWidth < 768) {
                setViewMode('day');
            } else {
                setViewMode('week');
            }
        };
        handleResize();
        window.addEventListener('resize', handleResize);
        return () => window.removeEventListener('resize', handleResize);
    }, []);

    const [selectedSlot, setSelectedSlot] = useState<{date: string, time: string, room: 1 | 2} | null>(null);
    const [bookingToCancel, setBookingToCancel] = useState<Booking | null>(null);
    const [reschedulingBooking, setReschedulingBooking] = useState<Booking | null>(null);
    
    // Booking Form State
    const [duration, setDuration] = useState<number>(60);
    const [clientName, setClientName] = useState(''); 
    const [equipment, setEquipment] = useState<'table' | 'futon' | 'none'>('table');
    const [bookingType, setBookingType] = useState<'individual' | 'group_event'>('individual');
    const [groupEventTitle, setGroupEventTitle] = useState('');
    const [isProcessing, setIsProcessing] = useState(false);

    const [paymentIntentIdState, setPaymentIntentIdState] = useState<string | null>(null);

    const [paymentUrl, setPaymentUrl] = useState<string | null>(null);
    const [confirmParallel, setConfirmParallel] = useState(false);

    // GUEST SPECIFIC STATE
    const [guestName, setGuestName] = useState('');
    const [guestEmail, setGuestEmail] = useState('');
    const [guestPhone, setGuestPhone] = useState('');
    const [isTestPayment, setIsTestPayment] = useState(false);
    const [paymentMethod, setPaymentMethod] = useState<'invoice' | 'online'>('online');

    const isGuest = currentUser.id === 'guest';
    const isAdmin = currentUser.role === Role.ADMIN;

    // Admin: rezervace "za lektora" s výzvou k platbě (id vybraného lektora, '' = běžná rezervace)
    const [adminForPractitioner, setAdminForPractitioner] = useState<string>('');

    // Host: e-mail pro ověření při rušení vlastní rezervace
    const [guestCancelEmail, setGuestCancelEmail] = useState('');

    // Prodloužení rezervace
    const [bookingToExtend, setBookingToExtend] = useState<Booking | null>(null);
    // Zkrácení rezervace (Eva / Admin)
    const [bookingToShorten, setBookingToShorten] = useState<Booking | null>(null);

    // Reset fields when modal opens/closes
    useEffect(() => {
        if (selectedSlot) {
            setDuration(60);
            setClientName('');
            setEquipment('table');
            setBookingType('individual');
            setGroupEventTitle('');
            setGuestName('');
            setGuestEmail('');
            setGuestPhone('');
            setIsTestPayment(false);
            setPaymentMethod('online');
            setAdminForPractitioner('');
            setConfirmParallel(false);
        }
    }, [selectedSlot, isGuest]);

    // --- CALENDAR LOGIC ---
    
    const handleNavigate = (offset: number) => {
        const newDate = new Date(currentDate);
        if (viewMode === 'day') {
            newDate.setDate(newDate.getDate() + offset);
        } else {
            newDate.setDate(newDate.getDate() + (offset * 7));
        }
        setCurrentDate(newDate);
    };

    const visibleDays = useMemo(() => {
        if (viewMode === 'day') {
            return [new Date(currentDate)];
        } else {
            return Array.from({ length: 7 }, (_, i) => {
                const d = new Date(currentDate);
                const day = d.getDay();
                const diff = d.getDate() - day + (day === 0 ? -6 : 1);
                d.setDate(diff + i);
                return d;
            });
        }
    }, [currentDate, viewMode]);

    // Datum jako klíč "YYYY-MM-DD" z LOKÁLNÍCH složek (ne přes toISOString/UTC – to posouvalo datum o den).
    const formatDate = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

    const combinedBookings = useMemo(() => {
        const mappedEvents: Booking[] = groupEvents.map(event => {
            const duration = timeToMinutes(event.endTime) - timeToMinutes(event.startTime);
            const practitioner = practitionersList.find(p => p.id === event.practitionerId);
            const leaderName = event.practitionerName || (event.practitionerId === 'guest' ? 'Externí lektor' : practitioner?.name) || 'Lektor';
            return {
                id: `event-${event.id}`,
                bookedByUserId: event.practitionerId,
                bookedByName: leaderName,
                serviceName: event.title,
                equipment: event.equipment || 'none',
                date: event.date,
                time: event.startTime,
                durationMinutes: duration > 0 ? duration : 60,
                room: 2, // Group events are in room 2
                price: 0,
                status: 'paid',
                paymentMethod: 'invoice',
                createdAt: event.createdAt || new Date().toISOString(),
                note: `Skupinová akce: ${event.title}`
            } as Booking;
        });
        return [...allBookings, ...mappedEvents];
    }, [allBookings, groupEvents, practitionersList]);

    // Note: getSlotStatus remains here as it's purely view logic (rendering the grid)
    const getSlotStatus = (date: Date, time: string, room: 1 | 2) => {
        const dateStr = formatDate(date);
        const slotStart = timeToMinutes(time);
        const slotEnd = slotStart + 30; 

        const now = new Date();
        const slotDateTime = parseLocalDate(dateStr, time);
        
        // Past check logic...

        const overlap = combinedBookings.find(b => {
            if (b.date !== dateStr || !['awaiting_payment', 'deferred_payment', 'paid', 'completed'].includes(b.status) || b.room !== room) return false;
            
            const bStart = timeToMinutes(b.time);
            const bEnd = bStart + b.durationMinutes;
            
            const bufferDuration = (b.bookedByUserId === currentUser.id) ? BUFFER_SAME_USER : BUFFER_DIFF_USER;
            const bBufferEnd = bEnd + bufferDuration;

            const isBooking = (slotStart < bEnd && slotEnd > bStart);
            const isBuffer = (slotStart < bBufferEnd && slotEnd > bEnd);

            return isBooking || isBuffer;
        });

        if (!overlap) {
            if (slotDateTime < now) return { status: 'past' as const };
            return { status: 'free' as const };
        }

        const bStart = timeToMinutes(overlap.time);
        const bEnd = bStart + overlap.durationMinutes;
        const isBuffer = slotStart >= bEnd; 
        const isMine = overlap.bookedByUserId === currentUser.id || currentUser.role === Role.ADMIN;

        return {
            status: isBuffer ? 'cleaning' as const : (isMine ? 'mine' as const : 'occupied' as const),
            booking: overlap,
            bufferUsed: (overlap.bookedByUserId === currentUser.id) ? BUFFER_SAME_USER : BUFFER_DIFF_USER
        };
    };

    // --- HANDLERS ---

    const handleSlotClick = async (date: Date, time: string, room: 1 | 2, statusData: ReturnType<typeof getSlotStatus>) => {
        if (statusData.status === 'past') {
            addToast('info', 'Minulost', 'Nelze rezervovat termíny v minulosti.');
            return;
        }
        
        const getEquipmentLabel = (eq?: 'table' | 'futon' | 'none') =>
            eq === 'futon' ? 'Futon' : eq === 'table' ? 'Lehátko' : 'Volný sál (bez lehátka i futonu)';

        if (statusData.status === 'free') {
            setSelectedSlot({
                date: formatDate(date),
                time,
                room
            });
        } else if (statusData.status === 'mine' && statusData.booking) {
            if (statusData.booking.id.startsWith('event-')) {
                const eqLabel = getEquipmentLabel(statusData.booking.equipment);
                addToast(
                    'info',
                    'Skupinová akce',
                    `${statusData.booking.serviceName || 'Skupinová akce'} (${statusData.booking.bookedByName}) · Příprava: ${eqLabel}. Úpravy lze provést v Admin panelu.`
                );
                return;
            }

            setBookingToCancel(statusData.booking);
        } else if (statusData.status === 'occupied') {
            if (statusData.booking?.id.startsWith('event-') || statusData.booking?.bookingType === 'group_event') {
                const eqLabel = getEquipmentLabel(statusData.booking.equipment);
                addToast(
                    'info',
                    'Skupinová akce',
                    `${statusData.booking.serviceName || 'Skupinová akce'} (${statusData.booking.bookedByName}) · Příprava sálu: ${eqLabel}.`
                );
            } else {
                const eqLabel = getEquipmentLabel(statusData.booking?.equipment || 'table');
                addToast(
                    'info',
                    'Obsazeno',
                    `Termín má rezervovaný ${statusData.booking?.bookedByName || 'jiný lektor'} · Vybavení: ${eqLabel}.`
                );
            }
        } else if (statusData.status === 'cleaning') {
            if (currentUser.role === Role.ADMIN) {
                // Admin smí vstoupit do úklidové pauzy: pro STEJNÉHO lektora stačí 30 min.
                // Zda je pauza dostatečná, rozhodne kontrola kolizí až po výběru lektora v okně
                // (stejný lektor → 30 min povolí, jiný lektor → 60 min a nepovolí).
                addToast('info', 'Úklidová pauza', 'Rezervujete v čase určeném na úklid. Vyberte v okně lektora — pro stejného lektora stačí 30 min a systém rezervaci povolí.');
                setSelectedSlot({ date: formatDate(date), time, room });
            } else {
                addToast('info', 'Technická pauza', 'Čas na úklid a větrání po předchozí rezervaci.');
            }
        }
    };

    const handleConfirmCancel = async () => {
        if (!bookingToCancel) return;
        const isAdminCancelling = currentUser.role === Role.ADMIN || currentUser.id === 'admin';
        if (isSelfServiceGroupEventLocked(bookingToCancel, isAdminCancelling)) {
            addToast('error', 'Skupinovou akci nelze zrušit', 'Rezervaci skupinové akce nelze samostatně zrušit. Kontaktujte prosím administrátorku Evu.');
            return;
        }

        // HOST ruší svoji rezervaci → ověření e-mailu na serveru (aby nemohl zrušit cizí hostovskou rezervaci)
        if (isGuest && bookingToCancel.bookedByUserId === 'guest') {
            if (!guestCancelEmail.trim()) {
                addToast('error', 'Zadejte e-mail', 'Zadejte e-mail, na který byla rezervace vytvořena.');
                return;
            }
            setIsProcessing(true);
            try {
                const res = await fetch('/api/guest-cancel', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ bookingId: bookingToCancel.id, email: guestCancelEmail.trim() })
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok) throw new Error(data.error || 'Zrušení se nezdařilo.');
                // Promítneme do lokálního stavu (server už rezervaci zrušil i případně refundoval)
                updateBookingStatus(bookingToCancel.id, 'cancelled', bookingToCancel.paymentId ? 'cancelled_by_guest_refunded' : 'cancelled_by_guest');
                addToast('success', 'Rezervace zrušena', data.message || 'Termín byl uvolněn.');
            } catch (err: any) {
                addToast('error', 'Chyba storna', err.message || 'Nepodařilo se zrušit rezervaci.');
            } finally {
                setIsProcessing(false);
                setBookingToCancel(null);
                setGuestCancelEmail('');
            }
            return;
        }

        setIsProcessing(true);
        if (bookingToCancel.paymentId) {
            try {
                const res = await fetch('/api/refund', {
                    method: 'POST',
                    headers: { 
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${token}`
                    },
                    body: JSON.stringify({ 
                        paymentId: bookingToCancel.paymentId,
                        amount: bookingToCancel.price * 100 // send amount in halers
                    })
                });
                
                let data;
                const textResponse = await res.text();
                try {
                    data = JSON.parse(textResponse);
                } catch (e) {
                    console.error("Non-JSON response from /api/refund:", textResponse);
                    throw new Error(`Server vrátil neplatnou odpověď (kód ${res.status}). Zkuste to prosím znovu.`);
                }
                
                if (!res.ok) {
                    throw new Error(data.error || 'Refund failed');
                }
                
                if (data.manualRefundRequired) {
                    addToast('info', 'Rezervace zrušena – manuální refundace', data.message || 'Termín byl uvolněn. Refundace proběhne administrátorem z bankovního účtu.');
                } else if (data.message) {
                    addToast('success', 'Rezervace zrušena', data.message);
                } else {
                    addToast('success', 'Refundace zadána', 'Platba byla úspěšně zrušena přes GoPay.');
                }
                await onCancel(bookingToCancel.id);
            } catch (err: any) {
                const isCode330 = typeof err.message === 'string' && (err.message.includes('330') || err.message.includes('PAYMENT_REFUND_FAILED'));
                const friendlyMsg = isCode330
                    ? 'Platební brána GoPay nemohla provést automatickou refundaci (chyba 330: nedostatek zůstatku po převodu do banky). Obraťte se na administrátora pro vyplacení z účtu.'
                    : (err.message || 'Nastala chyba při vracení platby přes GoPay. Obraťte se prosím na podporu.');
                addToast('error', 'Chyba storna', friendlyMsg);
            }
        } else {
            try {
                await onCancel(bookingToCancel.id);
                addToast('success', 'Rezervace zrušena', 'Termín byl uvolněn.');
            } catch (err: any) {
                addToast('error', 'Chyba storna', err.message || 'Nepodařilo se zrušit rezervaci.');
            }
        }
        
        setIsProcessing(false);
        setBookingToCancel(null);
    };

    // Admin: uvolní termín BEZ pokusu o refundaci přes aplikaci.
    // Použije se, když admin vrátil peníze přímo v GoPay a chce jen odstranit rezervaci z kalendáře.
    const handleForceCancelNoRefund = async () => {
        if (!bookingToCancel) return;
        if (!window.confirm('Uvolnit termín bez vrácení peněz přes aplikaci? Použij jen když refundace už proběhla přímo v GoPay.')) return;
        setIsProcessing(true);
        try {
            await onCancel(bookingToCancel.id);
            addToast('success', 'Termín uvolněn', 'Rezervace byla odstraněna z kalendáře (bez refundace přes aplikaci).');
        } catch (e: any) {
            addToast('error', 'Chyba', e.message || 'Nepodařilo se uvolnit termín.');
        } finally {
            setIsProcessing(false);
            setBookingToCancel(null);
        }
    };

    const handleConfirmBooking = async () => {
        if (!selectedSlot) return;

        // Validation for Guest
        if (isGuest) {
            if (!guestName.trim() || !guestEmail.trim() || !guestPhone.trim()) {
                addToast('error', 'Chybí údaje', 'Jako host musíte vyplnit jméno, email a telefon.');
                return;
            }
        }

        // --- NEW UTILITY USAGE FOR COLLISION CHECK ---
        const { hasCollision, reason, warning } = checkBookingCollision({
            newDate: selectedSlot.date,
            newTime: selectedSlot.time,
            durationMinutes: duration,
            room: selectedSlot.room,
            userId: currentUser.id,
            allBookings: combinedBookings
        });

        if (hasCollision) {
            addToast('error', 'Nelze rezervovat', reason);
            return;
        }
        // Měkké varování (paralelní rezervace v druhé místnosti) – povoleno po potvrzení checkboxem v modal
        if (warning && !confirmParallel) {
            addToast('error', 'Potvrďte souběžnou rezervaci', 'Pro pokračování zaškrtněte políčko beroucí na vědomí souběžnou rezervaci.');
            return;
        }

        setIsProcessing(true);
        const finalPrice = calculateRentalPrice(currentUser.id, duration, selectedSlot.room);

        // Zjištění zda je rezervace za více než 120 dní
        const selectedDateObj = parseLocalDate(selectedSlot.date, selectedSlot.time);
        const daysToReservation = (selectedDateObj.getTime() - new Date().getTime()) / (1000 * 60 * 60 * 24);

        if (finalPrice === 0) {
            await finalizeBooking('paid');
            return;
        }

        if (paymentMethod === 'online') {
            if (daysToReservation > 120) {
               addToast('info', 'Platba bude vyžadována později', 'Vaše rezervace je dále než 120 dní. Výzva k platbě vám přijde e-mailem, až se termín přiblíží.');
               await finalizeBooking('deferred_payment'); 
               return;
            }

            // ID rezervace (deterministické) - definujeme před try, ať je dostupné i pro rollback.
            const bookingId = `${selectedSlot.room}_${selectedSlot.date}_${selectedSlot.time}`;
            let bookingCreated = false;
            try {
                // 1. Nejdřív založíme rezervaci (awaiting_payment), aby ji server mohl ocenit a spárovat.
                await finalizeBooking('awaiting_payment', undefined, false); // neuzavřít okno ještě
                bookingCreated = true;
                setIsProcessing(true);

                // 2. Platbu vytvoříme odkazem na bookingId - cenu i párování řeší server z DB.
                const response = await fetch('/api/create-payment', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${token}`
                    },
                    body: JSON.stringify({
                        bookingId: bookingId,
                        returnUrl: window.location.origin + window.location.pathname
                    })
                });
                const text = await response.text();
                let data;
                try {
                    data = JSON.parse(text);
                } catch (e) {
                    throw new Error(`Odpověď ze serveru není validní JSON: ${text.substring(0, 100)}`);
                }
                if (data.error) throw new Error(data.error);

                // 2b. Rezervace zdarma (server vrátí paid) - žádná brána.
                if (data.paid) {
                    updateBookingStatus(bookingId, 'paid');
                    addToast('success', 'Rezervace potvrzena', 'Rezervace nevyžaduje platbu.');
                    setSelectedSlot(null);
                    setIsProcessing(false);
                    return;
                }

                // Bez adresy brány nemá smysl pokračovat - vyvoláme rollback.
                if (!data.gwUrl) {
                    throw new Error("Platební brána nevrátila adresu pro platbu.");
                }

                // 3. paymentId zapsal server do DB; promítneme ho i do lokálního stavu.
                setPaymentIntentIdState(data.paymentId);
                attachPaymentId(bookingId, data.paymentId);

                setPaymentUrl(data.gwUrl);

                // Pokus o otevření GoPay okna.
                // Jelikož appka může běžet v iframe (např. AI Studio preview),
                // GoPay zablokuje zobrazení kvůli X-Frame-Options. Otevřeme proto v novém panelu.
                try {
                    const newWindow = window.open(data.gwUrl, '_blank');
                    if (!newWindow || newWindow.closed || typeof newWindow.closed === 'undefined') {
                        // Popup was blocked, user will have to click the button
                        addToast('info', 'Vyskakovací okno zablokováno', 'Prosím, klikněte na tlačítko "Pokračovat na platební bránu" pro dokončení platby.');
                    }
                } catch (e) {
                    console.error('Nepodařilo se otevřít okno platební brány:', e);
                }
                setIsProcessing(false);
            } catch (err: any) {
                // Rollback: když se platba nepodařila inicializovat, uvolníme právě založený slot,
                // ať nezůstane viset rezervace "čeká na platbu" bez platby.
                if (bookingCreated) {
                    await removeBooking(bookingId);
                }
                addToast('error', 'Platbu se nepodařilo spustit', (err.message || 'Nepodařilo se inicializovat platbu GoPay.') + ' Termín zůstává volný, zkuste to prosím znovu.');
                setIsProcessing(false);
            }
            return;
        }

        // For invoice payments, book immediately
        await finalizeBooking('deferred_payment');
    };

    const finalizeBooking = async (status: BookingStatus = 'awaiting_payment', paymentId?: string, closeModal: boolean = true) => {
        if (!selectedSlot) return;
        setIsProcessing(true);
        
        const finalPrice = calculateRentalPrice(currentUser.id, duration, selectedSlot.room);

        const effectiveBookingType: 'individual' | 'group_event' =
            selectedSlot.room === 2 && bookingType === 'group_event' ? 'group_event' : 'individual';
        const effectiveServiceName = effectiveBookingType === 'group_event'
            ? (groupEventTitle.trim() || 'Skupinová akce')
            : undefined;

        try {
            await onBook({
                bookedByUserId: currentUser.id,
                bookedByName: isGuest ? capitalizeName(guestName) : currentUser.name,
                date: selectedSlot.date,
                time: selectedSlot.time,
                durationMinutes: duration,
                room: selectedSlot.room,
                price: finalPrice,
                status: status,
                paymentMethod: paymentMethod,
                bookingType: effectiveBookingType,
                serviceName: effectiveServiceName,
                clientName: capitalizeName(clientName),
                clientEmail: isGuest ? guestEmail : undefined,
                clientPhone: isGuest ? guestPhone : undefined,
                equipment: equipment,
                paymentId: paymentId || (status === 'paid' ? paymentIntentIdState || undefined : undefined)
            });

            // --- Send Confirmation Email ---
            if (status !== 'awaiting_payment') {
                sendConfirmationEmail({
                    id: 'temp', // Not strictly needed for email
                    bookedByUserId: currentUser.id,
                    bookedByName: isGuest ? capitalizeName(guestName) : currentUser.name,
                    date: selectedSlot.date,
                    time: selectedSlot.time,
                    durationMinutes: duration,
                    room: selectedSlot.room,
                    price: finalPrice,
                    status: status,
                    paymentMethod: paymentMethod,
                    bookingType: effectiveBookingType,
                    serviceName: effectiveServiceName,
                    clientName: capitalizeName(clientName),
                    clientEmail: isGuest ? guestEmail : undefined,
                    clientPhone: isGuest ? guestPhone : undefined,
                    equipment: equipment,
                    paymentId: paymentId || undefined
                } as Booking, status === 'paid');
            }
            // -------------------------------

            addToast('success', 'Rezervace potvrzena', status === 'paid' ? 'Platba byla úspěšná.' : `Částka k úhradě: ${finalPrice.toFixed(0)} Kč`);
            if (closeModal) {
                setSelectedSlot(null);
            }
        } catch (e: any) {
            addToast('error', 'Rezervace se nezdařila', e.message || 'Nepodařilo se uložit rezervaci.');
        }

        setIsProcessing(false);
    };

    // Admin: vytvoří rezervaci ZA vybraného lektora a pošle mu výzvu k platbě (24h okno).
    const handleAdminPaymentBooking = async () => {
        if (!selectedSlot) return;
        const practitioner = practitionersList.find(p => p.id === adminForPractitioner);
        if (!practitioner) {
            addToast('error', 'Vyberte lektora', 'Zvolte prosím lektora, za kterého rezervaci vytváříte.');
            return;
        }
        if (!practitioner.email || !practitioner.email.trim()) {
            addToast('error', 'Chybí e-mail', `Lektor ${practitioner.name} nemá vyplněný e-mail — nelze poslat výzvu k platbě.`);
            return;
        }

        const { hasCollision, reason, warning } = checkBookingCollision({
            newDate: selectedSlot.date,
            newTime: selectedSlot.time,
            durationMinutes: duration,
            room: selectedSlot.room,
            userId: practitioner.id,
            allBookings: combinedBookings
        });
        if (hasCollision) {
            addToast('error', 'Nelze rezervovat', reason);
            return;
        }
        if (warning && !confirmParallel) {
            addToast('error', 'Potvrďte souběžnou rezervaci', 'Pro pokračování zaškrtněte políčko beroucí na vědomí souběžnou rezervaci.');
            return;
        }

        setIsProcessing(true);
        const bookingId = `${selectedSlot.room}_${selectedSlot.date}_${selectedSlot.time}`;
        const price = calculateRentalPrice(practitioner.id, duration, selectedSlot.room);
        const effectiveBookingType: 'individual' | 'group_event' =
            selectedSlot.room === 2 && bookingType === 'group_event' ? 'group_event' : 'individual';
        const effectiveServiceName = effectiveBookingType === 'group_event'
            ? (groupEventTitle.trim() || 'Skupinová akce')
            : undefined;
        try {
            // 1. Založíme rezervaci za lektora ve stavu "čeká na platbu"
            await onBook({
                bookedByUserId: practitioner.id,
                bookedByName: practitioner.name,
                date: selectedSlot.date,
                time: selectedSlot.time,
                durationMinutes: duration,
                room: selectedSlot.room,
                price,
                status: 'awaiting_payment',
                paymentMethod: 'online',
                bookingType: effectiveBookingType,
                serviceName: effectiveServiceName,
                clientName: capitalizeName(clientName),
                equipment
            });

            // 2. Server pošle lektorovi výzvu k platbě a spustí 24h okno
            const res = await fetch('/api/admin/request-payment', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify({ bookingId })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'Nepodařilo se odeslat výzvu k platbě.');

            addToast('success', 'Výzva odeslána', `Lektorovi ${practitioner.name} byla odeslána výzva k platbě. Termín se uvolní, pokud nezaplatí do 24 hodin.`);
            setSelectedSlot(null);
        } catch (e: any) {
            addToast('error', 'Chyba', e.message || 'Rezervaci se nepodařilo vytvořit.');
        } finally {
            setIsProcessing(false);
        }
    };

    return (
        <div className="min-h-screen bg-stone-50 pb-20">
            {/* Header / Navbar */}
            <div className="bg-white border-b border-stone-200 relative z-30 shadow-sm">
                <div className="max-w-7xl mx-auto px-4 min-h-[4rem] py-2 flex flex-wrap lg:flex-nowrap items-center justify-between relative gap-2">
                    <div className="flex items-center gap-3">
                         <div className={`w-10 h-10 rounded-full overflow-hidden border ${isGuest ? 'border-amber-400' : 'border-stone-200'}`}>
                             <img src={currentUser.imageUrl} alt="Profile" className="w-full h-full object-cover" />
                         </div>
                         <div>
                             <h1 className="font-bold text-stone-900 leading-tight truncate max-w-[120px] md:max-w-none">{currentUser.name}</h1>
                             <div className="text-xs text-stone-500 font-medium">
                                 {isGuest ? 'Externí přístup' : 'Lektor'}
                             </div>
                         </div>
                    </div>

                    {/* Centered Logo */}
                    <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 hidden md:flex items-center">
                        <img 
                            src="/logo.png?v=2" 
                            alt="Centrum Unity Logo" 
                            className="h-10 w-auto" 
                        />
                        <span className="text-xl font-bold font-logo text-stone-800 hidden md:block ml-3 mt-1">Centrum Unity</span>
                    </div>

                    <div className="flex items-center gap-4">
                        {!isGuest && (
                            <Link to="/dashboard" className="p-2 hover:bg-stone-100 text-stone-500 hover:text-stone-900 rounded-lg transition-colors" title="Můj přehled">
                                <LayoutDashboard className="w-5 h-5" />
                            </Link>
                        )}
                        <button onClick={onLogout} className="p-2 hover:bg-red-50 text-stone-400 hover:text-red-600 rounded-lg transition-colors">
                            <LogOut className="w-5 h-5" />
                        </button>
                    </div>
                </div>
            </div>

            <div className="max-w-7xl mx-auto px-2 md:px-4 py-6">
                
                {/* Controls */}
                <div className="flex flex-col md:flex-row justify-between items-center mb-6 gap-4">
                     <div className="flex items-center justify-between w-full md:w-auto gap-4">
                        <h2 className="text-2xl font-bold font-heading text-stone-800">Rozvrh</h2>
                        {/* View Toggle */}
                        <div className="flex bg-stone-200 rounded-lg p-1 md:hidden">
                            <button 
                                onClick={() => setViewMode('day')} 
                                className={`p-1.5 rounded-md transition-all ${viewMode === 'day' ? 'bg-white shadow-sm text-stone-900' : 'text-stone-500'}`}
                            >
                                <Smartphone className="w-4 h-4" />
                            </button>
                            <button 
                                onClick={() => setViewMode('week')} 
                                className={`p-1.5 rounded-md transition-all ${viewMode === 'week' ? 'bg-white shadow-sm text-stone-900' : 'text-stone-500'}`}
                            >
                                <Monitor className="w-4 h-4" />
                            </button>
                        </div>
                     </div>
                     
                     <div className="flex items-center gap-2 md:gap-4 bg-white p-1.5 rounded-xl shadow-sm border border-stone-200 w-full md:w-auto justify-between md:justify-start">
                        <button onClick={() => handleNavigate(-1)} className="p-3 md:p-2 hover:bg-stone-100 rounded-lg text-stone-600 active:scale-95 transition-transform"><ChevronLeft className="w-5 h-5" /></button>
                        <div className="relative flex items-center gap-2 px-2 font-medium text-stone-800 hover:text-sage-700 transition-colors cursor-pointer" title="Vybrat datum">
                            <button onClick={() => setShowCalendarPicker(!showCalendarPicker)} className="flex items-center gap-2 focus:outline-none">
                                <Calendar className="w-4 h-4 text-sage-600 hidden md:block" />
                                {viewMode === 'day' ? (
                                    <span className="text-sm font-bold capitalize">
                                        {visibleDays[0].toLocaleDateString('cs-CZ', { weekday: 'long', day: 'numeric', month: 'long' })}
                                    </span>
                                ) : (
                                    <span className="text-sm">
                                        {visibleDays[0].getDate()}.{visibleDays[0].getMonth()+1}. – {visibleDays[6].getDate()}.{visibleDays[6].getMonth()+1}.
                                    </span>
                                )}
                            </button>
                            {showCalendarPicker && (
                                <>
                                    <div className="fixed inset-0 z-40" onClick={() => setShowCalendarPicker(false)} />
                                    <div className="absolute top-12 left-1/2 -translate-x-1/2 md:translate-x-0 md:left-0 z-50 origin-top animate-in fade-in zoom-in-95 duration-200">
                                        <MiniCalendar 
                                            selectedDate={currentDate} 
                                            onSelectDate={(d) => { setCurrentDate(d); setShowCalendarPicker(false); }} 
                                        />
                                    </div>
                                </>
                            )}
                        </div>
                        <button onClick={() => handleNavigate(1)} className="p-3 md:p-2 hover:bg-stone-100 rounded-lg text-stone-600 active:scale-95 transition-transform"><ChevronRight className="w-5 h-5" /></button>
                     </div>
                </div>

                {/* --- THE CALENDAR GRID --- */}
                <div className="bg-white rounded-2xl shadow-sm border border-stone-200 overflow-hidden">
                    <div className="overflow-x-auto scrollbar-hide">
                        <div className={viewMode === 'week' ? 'min-w-[800px]' : ''}>
                            {/* Header Row */}
                            <div 
                                className="grid border-b border-stone-200"
                                style={{ gridTemplateColumns: viewMode === 'day' ? '60px 1fr' : '60px repeat(7, 1fr)' }}
                            >
                                 <div className="p-4 bg-stone-50/50 border-r border-stone-100"></div> 
                                 {visibleDays.map(d => (
                                     <div key={d.toISOString()} className="text-center border-r border-stone-100 last:border-0 flex flex-col h-full animate-in fade-in">
                                         <div className="p-2 border-b border-stone-100/50 bg-white">
                                             <div className="text-xs uppercase font-bold text-stone-400 mb-0.5">{DAYS_MAP[d.getDay()]}</div>
                                             <div className={`font-bold text-lg ${d.toDateString() === new Date().toDateString() ? 'text-sage-700' : 'text-stone-800'}`}>
                                                 {d.getDate()}
                                             </div>
                                         </div>
                                         <div className="flex flex-1 text-[10px] font-bold uppercase tracking-wider text-stone-500">
                                             <div className="flex-1 py-1 bg-stone-50 border-r border-stone-100 flex items-center justify-center gap-1">
                                                 <span className="w-2 h-2 rounded-full bg-stone-300"></span> M1 <span className={`${viewMode === 'week' ? 'hidden xl:inline' : ''}`}>(Malá)</span>
                                             </div>
                                             <div className="flex-1 py-1 bg-indigo-50/30 flex items-center justify-center gap-1">
                                                 <span className="w-2 h-2 rounded-full bg-indigo-200"></span> M2 <span className={`${viewMode === 'week' ? 'hidden xl:inline' : ''}`}>(Velká)</span>
                                             </div>
                                         </div>
                                     </div>
                                 ))}
                            </div>

                            {/* Time Rows */}
                            <div className="relative">
                                {GENERATED_TIMES.map((time, tIdx) => (
                                    <div 
                                        key={time} 
                                        className="grid min-h-[50px] border-b border-stone-100 last:border-0 group"
                                        style={{ gridTemplateColumns: viewMode === 'day' ? '60px 1fr' : '60px repeat(7, 1fr)' }}
                                    >
                                <div className="py-2 px-1 text-center text-xs font-medium text-stone-400 border-r border-stone-100 flex items-start justify-center pt-3 bg-stone-50/30">
                                    {time}
                                </div>
                                {visibleDays.map((date, dIdx) => {
                                    const r1 = getSlotStatus(date, time, 1);
                                    const r2 = getSlotStatus(date, time, 2);
                                    
                                    const renderSubSlot = (roomNum: 1|2, data: typeof r1) => {
                                        let bgClass = roomNum === 1 ? "bg-white hover:bg-stone-50" : "bg-indigo-50/10 hover:bg-indigo-50";
                                        let content = null;
                                        let cellTitle = '';

                                        const getEqShort = (eq?: 'table' | 'futon' | 'none') =>
                                            eq === 'futon' ? 'Futon' : eq === 'table' ? 'Lehátko' : 'Volný sál (bez lehátka i futonu)';
                                        
                                        const isGroupBooking = !!(data.booking?.id.startsWith('event-') || data.booking?.bookingType === 'group_event');
                                        const isAdminGroupEvent = !!data.booking?.id.startsWith('event-');

                                        if (data.status === 'past') {
                                            bgClass = "bg-stone-100/60 cursor-not-allowed";
                                        } else if (data.status === 'mine') {
                                            if (isGroupBooking) {
                                                const isPending = data.booking?.status === 'awaiting_payment';
                                                const eq = data.booking?.equipment || 'none';
                                                const eqText = eq === 'table' ? 'Lehátko' : eq === 'futon' ? 'Futon' : 'Volný sál';
                                                bgClass = `bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm flex flex-col items-center justify-center py-0.5 leading-tight ${isPending ? 'opacity-70 ring-2 ring-amber-300 ring-inset' : ''}`;
                                                const ownerHint = (currentUser.role === Role.ADMIN && !isAdminGroupEvent && data.booking?.bookedByUserId !== currentUser.id)
                                                    ? ` · ${data.booking?.bookedByName || ''}`
                                                    : '';
                                                cellTitle = `Skupinová akce: ${data.booking?.serviceName || 'Skupinová akce'} (${data.booking?.bookedByName || ''}) · Příprava: ${getEqShort(eq)}`;
                                                content = (
                                                    <>
                                                        <span className="text-[9px] font-bold truncate px-1 uppercase max-w-full">Skupinová akce</span>
                                                        {isPending ? (
                                                            <span className="flex items-center gap-0.5 text-[8px] font-bold text-amber-100 uppercase mt-0.5">
                                                                <Clock className="w-2.5 h-2.5" /> platba
                                                            </span>
                                                        ) : (
                                                            <span className="flex items-center gap-0.5 text-[8px] font-medium text-indigo-100 truncate px-1 mt-0.5 max-w-full">
                                                                {eq === 'table' && <Bed className="w-2.5 h-2.5 shrink-0" />}
                                                                {eq === 'futon' && <Layers className="w-2.5 h-2.5 shrink-0" />}
                                                                <span>{eqText}{ownerHint}</span>
                                                            </span>
                                                        )}
                                                    </>
                                                );
                                            } else {
                                                const practitioner = practitionersList.find(p => p.id === data.booking?.bookedByUserId);
                                                const isPending = data.booking?.status === 'awaiting_payment';
                                                const eq = data.booking?.equipment || 'table';
                                                const colorClass = practitioner?.colorCode ? `${practitioner.colorCode} hover:opacity-90` : 'bg-emerald-500 hover:bg-emerald-600';
                                                bgClass = `${colorClass} text-white shadow-sm flex flex-col items-center justify-center py-1 leading-tight ${isPending ? 'opacity-70 ring-2 ring-amber-300 ring-inset' : ''}`;

                                                const displayName = (currentUser.role === Role.ADMIN && data.booking?.bookedByUserId !== currentUser.id)
                                                    ? (data.booking?.bookedByName || 'Obsazeno')
                                                    : 'MOJE';
                                                cellTitle = `${data.booking?.bookedByName || displayName} · Vybavení: ${getEqShort(eq)}`;

                                                content = (
                                                    <>
                                                        <span className="text-[9px] font-bold truncate px-1 text-center uppercase">{displayName}</span>
                                                        {isPending ? (
                                                            <span className="flex items-center gap-0.5 text-[8px] font-bold text-amber-100 uppercase mt-0.5">
                                                                <Clock className="w-2.5 h-2.5" /> platba
                                                            </span>
                                                        ) : (
                                                            <div className="flex items-center gap-1 mt-0.5">
                                                                {eq === 'table' && <Bed className="w-3 h-3 text-white/90" />}
                                                                {eq === 'futon' && <Layers className="w-3 h-3 text-white/90" />}
                                                                {eq === 'none' && <span className="text-[8px] text-white/80 font-medium">Bez</span>}
                                                            </div>
                                                        )}
                                                    </>
                                                );
                                            }
                                        } else if (data.status === 'occupied') {
                                            if (isGroupBooking) {
                                                const isPending = data.booking?.status === 'awaiting_payment';
                                                const eq = data.booking?.equipment || 'none';
                                                const eqText = eq === 'table' ? 'Lehátko' : eq === 'futon' ? 'Futon' : 'Volný sál';
                                                bgClass = `bg-indigo-100 hover:bg-indigo-200/70 cursor-pointer border border-indigo-200 flex flex-col items-center justify-center py-0.5 leading-tight ${isPending ? 'opacity-75 ring-2 ring-amber-300 ring-inset' : ''}`;
                                                cellTitle = `Skupinová akce: ${data.booking?.serviceName || 'Skupinová akce'} (${data.booking?.bookedByName || ''}) · Příprava: ${getEqShort(eq)}`;
                                                content = (
                                                    <>
                                                        <span className="text-[9px] font-bold text-indigo-800 truncate px-1 max-w-full">Skupinová akce</span>
                                                        {isPending ? (
                                                            <span className="flex items-center gap-0.5 text-[8px] font-bold text-amber-700 uppercase mt-0.5">
                                                                <Clock className="w-2.5 h-2.5" /> platba
                                                            </span>
                                                        ) : (
                                                            <span className="flex items-center gap-0.5 text-[8px] font-semibold text-indigo-600 truncate px-1 mt-0.5 max-w-full">
                                                                {eq === 'table' && <Bed className="w-2.5 h-2.5 shrink-0" />}
                                                                {eq === 'futon' && <Layers className="w-2.5 h-2.5 shrink-0" />}
                                                                <span>{eqText}</span>
                                                            </span>
                                                        )}
                                                    </>
                                                );
                                            } else {
                                                const practitioner = practitionersList.find(p => p.id === data.booking?.bookedByUserId);
                                                const isPending = data.booking?.status === 'awaiting_payment';
                                                const eq = data.booking?.equipment || 'table';
                                                const colorClass = practitioner?.colorCode || 'bg-stone-200';
                                                bgClass = `${colorClass} cursor-pointer text-white shadow-sm flex flex-col items-center justify-center py-1 leading-tight ${isPending ? 'opacity-70 ring-2 ring-amber-300 ring-inset' : ''}`;
                                                cellTitle = `${data.booking?.bookedByName || 'Obsazeno'} · Vybavení: ${getEqShort(eq)}`;
                                                content = (
                                                    <>
                                                        <span className="text-[9px] font-bold truncate px-1 text-center">{data.booking?.bookedByName}</span>
                                                        {isPending ? (
                                                            <span className="flex items-center gap-0.5 text-[8px] font-bold text-amber-100 uppercase mt-0.5">
                                                                <Clock className="w-2.5 h-2.5" /> platba
                                                            </span>
                                                        ) : (
                                                            <div className="flex items-center gap-1 mt-0.5">
                                                                {eq === 'table' && <Bed className="w-3 h-3 text-white/90" />}
                                                                {eq === 'futon' && <Layers className="w-3 h-3 text-white/90" />}
                                                                {eq === 'none' && <span className="text-[8px] text-white/80 font-medium">Bez</span>}
                                                            </div>
                                                        )}
                                                    </>
                                                );
                                            }
                                        } else if (data.status === 'cleaning') {
                                            bgClass = currentUser.role === Role.ADMIN
                                                ? "bg-amber-100 cursor-pointer repeating-linear-gradient-45 hover:bg-amber-200"
                                                : "bg-amber-100 cursor-not-allowed repeating-linear-gradient-45";
                                        }

                                        return (
                                            <div 
                                                onClick={() => handleSlotClick(date, time, roomNum, data)}
                                                title={cellTitle || undefined}
                                                className={`flex-1 flex items-center justify-center transition-all cursor-pointer relative ${bgClass} ${roomNum === 1 ? 'border-r border-stone-200' : ''}`}
                                            >
                                                {content}
                                                {data.status === 'free' && (
                                                    <div className="opacity-0 hover:opacity-100 absolute inset-0 flex items-center justify-center bg-sage-100/50 text-sage-700 font-bold text-xs">
                                                        +
                                                    </div>
                                                )}
                                            </div>
                                        );
                                    };

                                    return (
                                        <div key={`${date}-${time}`} className="border-r border-stone-100 last:border-0 flex">
                                            {renderSubSlot(1, r1)}
                                            {renderSubSlot(2, r2)}
                                        </div>
                                    );
                                })}
                            </div>
                        ))}
                    </div>
                  </div>
                </div>
                </div>

                <div className="mt-6 flex flex-col md:flex-row flex-wrap gap-2 md:gap-4 text-xs text-stone-400 justify-center items-center text-center">
                    <div className="flex flex-wrap justify-center gap-3 md:gap-4">
                        <span className="flex items-center gap-2"><span className="w-3 h-3 bg-stone-50 border border-stone-200"></span> M1 (Malá)</span>
                        <span className="text-stone-300">|</span>
                        <span className="flex items-center gap-2"><span className="w-3 h-3 bg-indigo-50 border border-indigo-100"></span> M2 (Velká)</span>
                        <span className="text-stone-300">|</span>
                        <span className="flex items-center gap-1.5 text-indigo-700 font-medium"><span className="w-3 h-3 bg-indigo-100 border border-indigo-200 rounded-xs"></span> Skupinová akce</span>
                        <span className="text-stone-300">|</span>
                        <span className="flex items-center gap-1 text-stone-500"><Bed className="w-3.5 h-3.5" /> Lehátko</span>
                        <span className="flex items-center gap-1 text-stone-500"><Layers className="w-3.5 h-3.5" /> Futon</span>
                    </div>
                    <div className="flex flex-col md:flex-row gap-1 md:gap-4 md:ml-4">
                        <span className="text-amber-600 font-bold">* Úklid: 30 min (stejný lektor) / 60 min (výměna)</span>
                        <span className="text-red-400 font-bold">* Storno: min. 24h předem</span>
                    </div>
                </div>

            </div>

            {/* Booking Modal */}
            {selectedSlot && (
                <div className="fixed inset-0 z-50 flex items-end md:items-center justify-center p-0 md:p-4 bg-black/50 backdrop-blur-sm animate-in fade-in">
                    <div className="bg-white w-full md:max-w-md rounded-t-2xl md:rounded-2xl shadow-2xl overflow-hidden animate-in slide-in-from-bottom-10 md:zoom-in-95 flex flex-col max-h-[90vh]">
                        <div className={`text-white p-6 relative flex-shrink-0 ${isGuest ? 'bg-amber-600' : 'bg-stone-900'}`}>
                            <h3 className="text-xl font-bold font-heading">
                                {isGuest ? 'Jednorázová Rezervace' : 'Nová Rezervace'}
                            </h3>
                            <div className={`flex items-center gap-4 text-sm mt-2 ${isGuest ? 'text-amber-100' : 'text-stone-400'}`}>
                                <span className="flex items-center gap-1"><Calendar className="w-3 h-3" /> {formatLocalDate(selectedSlot.date)}</span>
                                <span className="flex items-center gap-1"><Clock className="w-3 h-3" /> {selectedSlot.time}</span>
                            </div>
                            <button onClick={() => { setSelectedSlot(null); setPaymentUrl(null); }} className="absolute top-4 right-4 p-2 bg-white/10 rounded-full hover:bg-white/20"><X className="w-4 h-4" /></button>
                        </div>
                        
                        <div className={`p-6 space-y-6 overflow-y-auto`}>
                            {/* Room Info */}
                            {(() => {
                                const currentRates = getRentalRates();
                                const show2027Hint = !isNewPricingActive();
                                return (
                                    <div className="flex gap-4">
                                        <div className={`flex-1 p-3 rounded-xl border-2 text-center ${selectedSlot.room === 1 ? 'border-sage-500 bg-sage-50 text-sage-800' : 'border-stone-100 text-stone-400 bg-stone-50 opacity-50'}`}>
                                            <div className="text-xs font-bold uppercase mb-1">Místnost 1</div>
                                            <div className="font-bold text-sm md:text-base">Malá Terapeutovna</div>
                                            <div className="text-xs mt-1 font-semibold">{currentRates.room1} Kč/h</div>
                                            {show2027Hint && (
                                                <div className="text-[10px] text-stone-500 mt-0.5">od 1. 1. 2027: {RENTAL_PRICING_2027.room1} Kč/h</div>
                                            )}
                                        </div>
                                        <div className={`flex-1 p-3 rounded-xl border-2 text-center ${selectedSlot.room === 2 ? 'border-sage-500 bg-sage-50 text-sage-800' : 'border-stone-100 text-stone-400 bg-stone-50 opacity-50'}`}>
                                            <div className="text-xs font-bold uppercase mb-1">Místnost 2</div>
                                            <div className="font-bold text-sm md:text-base">Velký Sál</div>
                                            <div className="text-xs mt-1 font-semibold">{currentRates.room2} Kč/h</div>
                                            {show2027Hint && (
                                                <div className="text-[10px] text-stone-500 mt-0.5">od 1. 1. 2027: {RENTAL_PRICING_2027.room2} Kč/h</div>
                                            )}
                                        </div>
                                    </div>
                                );
                            })()}

                            {/* Booking Type Selection (Individual vs Self-Service Group Event in Room 2) */}
                            {selectedSlot.room === 2 ? (
                                <div className="space-y-3">
                                    <label className="block text-sm font-bold text-stone-700">Typ rezervace</label>
                                    <div className="grid grid-cols-2 gap-3">
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setBookingType('individual');
                                                if (equipment === 'none') setEquipment('table');
                                            }}
                                            className={`p-3 rounded-xl border-2 flex items-center justify-center gap-2 text-sm font-bold transition-all ${
                                                bookingType === 'individual'
                                                    ? 'border-sage-600 bg-sage-50 text-sage-900 shadow-xs'
                                                    : 'border-stone-200 text-stone-600 hover:border-sage-200 hover:bg-stone-50'
                                            }`}
                                        >
                                            <User className="w-4 h-4 shrink-0" />
                                            <span>Individuální (1-on-1)</span>
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setBookingType('group_event');
                                                if (equipment === 'table') setEquipment('none');
                                            }}
                                            className={`p-3 rounded-xl border-2 flex items-center justify-center gap-2 text-sm font-bold transition-all ${
                                                bookingType === 'group_event'
                                                    ? 'border-indigo-600 bg-indigo-50 text-indigo-950 shadow-xs'
                                                    : 'border-stone-200 text-stone-600 hover:border-indigo-200 hover:bg-indigo-50/40'
                                            }`}
                                        >
                                            <Users className="w-4 h-4 shrink-0" />
                                            <span>Skupinová akce</span>
                                        </button>
                                    </div>

                                    {bookingType === 'group_event' && (
                                        <div className="bg-indigo-50/80 border border-indigo-200 rounded-xl p-4 space-y-2.5 animate-in fade-in">
                                            <div>
                                                <label className="block text-xs font-bold text-indigo-950 mb-1">
                                                    Název skupinové akce (Volitelné)
                                                </label>
                                                <input
                                                    type="text"
                                                    value={groupEventTitle}
                                                    onChange={e => setGroupEventTitle(e.target.value)}
                                                    placeholder="Např. Kakaová ceremonie, Sound healing, Workshop..."
                                                    className="w-full p-2.5 bg-white border border-indigo-200 rounded-lg text-sm text-stone-900 placeholder-stone-400 focus:ring-2 focus:ring-indigo-500 outline-none"
                                                />
                                            </div>
                                            <p className="text-xs text-indigo-900 leading-relaxed">
                                                Termín se v kalendáři ostatním zobrazí jako <strong>Skupinová akce</strong> včetně požadované přípravy sálu (Volný sál / Futon / Lehátko). Eva obdrží automatické upozornění e-mailem (ráda pomůže s propagací a sdílením na Instagramu).
                                            </p>
                                            <div className="flex items-start gap-2 bg-amber-50 border border-amber-200 rounded-lg p-2.5 text-xs text-amber-950">
                                                <Lock className="w-3.5 h-3.5 text-amber-700 shrink-0 mt-0.5" />
                                                <span>
                                                    <strong>Závazná rezervace:</strong> Skupinovou akci nelze v systému samostatně zrušit ani bezplatně přesunout. Pro úpravu nebo storno kontaktujte administrátorku Evu.
                                                </span>
                                            </div>
                                        </div>
                                    )}
                                </div>
                            ) : (
                                <p className="text-[11px] text-stone-500 -mt-3 text-center">
                                    Pro skupinové akce vyberte v rozvrhu Místnost 2 (Velký sál).
                                </p>
                            )}

                            {/* Equipment Selection */}
                            <div>
                                <label className="block text-sm font-bold text-stone-700 mb-2">
                                    {selectedSlot.room === 2 && bookingType === 'group_event'
                                        ? 'Příprava sálu pro skupinovou akci:'
                                        : 'Jaké vybavení potřebujete?'}
                                </label>
                                <div className="grid grid-cols-3 gap-3">
                                    <button
                                        onClick={() => setEquipment('table')}
                                        className={`p-4 rounded-xl border-2 flex flex-col items-center justify-center gap-2 transition-all ${
                                            equipment === 'table'
                                            ? 'border-sage-600 bg-sage-50 text-sage-900 shadow-sm'
                                            : 'border-stone-200 text-stone-500 hover:border-sage-200 hover:bg-stone-50'
                                        }`}
                                    >
                                        <Bed className="w-6 h-6" />
                                        <span className="font-bold text-sm">Lehátko (Stůl)</span>
                                    </button>
                                    <button
                                        onClick={() => setEquipment('futon')}
                                        className={`p-4 rounded-xl border-2 flex flex-col items-center justify-center gap-2 transition-all ${
                                            equipment === 'futon'
                                            ? 'border-sage-600 bg-sage-50 text-sage-900 shadow-sm'
                                            : 'border-stone-200 text-stone-500 hover:border-sage-200 hover:bg-stone-50'
                                        }`}
                                    >
                                        <Layers className="w-6 h-6" />
                                        <span className="font-bold text-sm">Futon (Země)</span>
                                    </button>
                                    <button
                                        onClick={() => setEquipment('none')}
                                        className={`p-4 rounded-xl border-2 flex flex-col items-center justify-center gap-2 transition-all ${
                                            equipment === 'none'
                                            ? 'border-sage-600 bg-sage-50 text-sage-900 shadow-sm'
                                            : 'border-stone-200 text-stone-500 hover:border-sage-200 hover:bg-stone-50'
                                        }`}
                                    >
                                        <X className="w-6 h-6" />
                                        <span className="font-bold text-sm">
                                            {selectedSlot.room === 2 && bookingType === 'group_event' ? 'Volný sál (bez)' : 'Bez vybavení'}
                                        </span>
                                    </button>
                                </div>
                            </div>

                            {/* Duration Slider/Select */}
                            <div>
                                <label className="block text-sm font-bold text-stone-700 mb-2">Délka rezervace</label>
                                <div className="grid grid-cols-3 gap-2">
                                    {[60, 90, 120, 150, 180, 210, 240, 270, 300, 720].map(m => (
                                        <button
                                            key={m}
                                            onClick={() => setDuration(m)}
                                            className={`py-2 rounded-lg text-sm font-bold transition-all ${duration === m ? 'bg-stone-800 text-white' : 'bg-stone-100 text-stone-600 hover:bg-stone-200'}`}
                                        >
                                            {m === 720 ? 'Celý den' : `${m} min`}
                                        </button>
                                    ))}
                                </div>
                            </div>

                            {/* GUEST SPECIFIC FIELDS */}
                            {isGuest ? (
                                <div className="space-y-4 pt-4 border-t border-amber-100 bg-amber-50 p-4 rounded-xl border">
                                    <h4 className="font-bold text-amber-800 text-sm flex items-center gap-2">
                                        <User className="w-4 h-4" /> Údaje o Hostovi (Povinné)
                                    </h4>
                                    
                                    <div>
                                        <label className="block text-xs font-bold text-stone-600 mb-1">Vaše Jméno a Příjmení</label>
                                        <input 
                                            type="text" 
                                            className="w-full p-2 border border-stone-300 rounded-lg text-sm"
                                            placeholder="Jan Novák"
                                            value={guestName}
                                            onChange={e => setGuestName(e.target.value)}
                                        />
                                    </div>
                                    
                                    <div className="grid grid-cols-2 gap-2">
                                        <div>
                                            <label className="block text-xs font-bold text-stone-600 mb-1">Email (pro fakturu)</label>
                                            <div className="relative">
                                                <Mail className="absolute left-2.5 top-2.5 w-4 h-4 text-stone-400" />
                                                <input 
                                                    type="email" 
                                                    className="w-full pl-9 p-2 border border-stone-300 rounded-lg text-sm"
                                                    placeholder="@"
                                                    value={guestEmail}
                                                    onChange={e => setGuestEmail(e.target.value)}
                                                />
                                            </div>
                                        </div>
                                        <div>
                                            <label className="block text-xs font-bold text-stone-600 mb-1">Telefon</label>
                                            <div className="relative">
                                                <Phone className="absolute left-2.5 top-2.5 w-4 h-4 text-stone-400" />
                                                <input 
                                                    type="tel" 
                                                    className="w-full pl-9 p-2 border border-stone-300 rounded-lg text-sm"
                                                    placeholder="+420"
                                                    value={guestPhone}
                                                    onChange={e => setGuestPhone(e.target.value)}
                                                />
                                            </div>
                                        </div>
                                    </div>
                                        {isGuest && (
                                            <p className="text-[10px] text-amber-700 leading-tight">
                                                * Na zadaný email vám po potvrzení dorazí informace.
                                            </p>
                                        )}
                                    </div>
                                ) : (
                                /* Regular Client Note */
                                <div className="mt-4">
                                    <label className="block text-sm font-bold text-stone-700 mb-1">Klient / Poznámka (Volitelné)</label>
                                    <input 
                                        type="text" 
                                        className="w-full p-3 bg-white border border-stone-200 rounded-xl text-stone-900 placeholder-stone-400 focus:ring-2 focus:ring-sage-500 outline-none"
                                        placeholder="Jméno klienta pro vaši orientaci..."
                                        value={clientName}
                                        onChange={e => setClientName(e.target.value)}
                                    />
                                </div>
                                )}

                            {/* ADMIN: rezervace za lektora s výzvou k platbě */}
                            {isAdmin && !isGuest && (
                                <div className="mt-4 border border-amber-200 bg-amber-50 p-4 rounded-xl">
                                    <label className="block text-sm font-bold text-amber-800 mb-1 flex items-center gap-2">
                                        <User className="w-4 h-4" /> Rezervace za lektora (výzva k platbě)
                                    </label>
                                    <select
                                        value={adminForPractitioner}
                                        onChange={e => setAdminForPractitioner(e.target.value)}
                                        className="w-full p-2 border border-amber-200 rounded-lg text-sm bg-white"
                                    >
                                        <option value="">— běžná rezervace (za mě) —</option>
                                        {practitionersList
                                            .filter(p => p.id !== 'admin' && p.id !== 'guest' && p.isActive !== false)
                                            .map(p => (
                                                <option key={p.id} value={p.id}>
                                                    {p.name}{p.email ? '' : ' (chybí e-mail)'}
                                                </option>
                                            ))}
                                    </select>
                                    {adminForPractitioner && (
                                        <p className="text-[11px] text-amber-700 leading-tight mt-2">
                                            Lektorovi přijde e-mail s výzvou k platbě. Když nezaplatí do 24 hodin, rezervace se automaticky zruší a termín se uvolní.
                                        </p>
                                    )}
                                </div>
                            )}

                            {/* Payment Method Selection */}
                            <div className="mt-4 border-t border-stone-200 pt-4">
                                <label className="block text-sm font-bold text-stone-700 mb-2">Způsob úhrady</label>
                                <div className="grid grid-cols-1 gap-2 mb-2">
                                    <div className="p-3 bg-indigo-50 border border-indigo-200 rounded-xl text-sm font-bold text-indigo-700 text-center">
                                        Online Platba
                                    </div>
                                </div>
                                <p className="text-xs text-indigo-700 leading-tight mt-2 text-center">
                                    Budete přesměrováni na bezpečnou platební bránu (Apple Pay, Google Pay, nebo platba kartou).
                                </p>
                            </div>

                            {/* LIVE COLLISION & WARNING */}
                            {(() => {
                                const collisionInfo = checkBookingCollision({
                                    newDate: selectedSlot.date,
                                    newTime: selectedSlot.time,
                                    durationMinutes: duration,
                                    room: selectedSlot.room,
                                    userId: adminForPractitioner || currentUser.id,
                                    allBookings: combinedBookings
                                });

                                if (collisionInfo.hasCollision) {
                                    return (
                                        <div className="p-4 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 space-y-1">
                                            <div className="font-bold flex items-center gap-1">
                                                <AlertTriangle className="w-4 h-4 text-red-500" />
                                                Nelze rezervovat — Kolize v kalendáři
                                            </div>
                                            <p>{collisionInfo.reason}</p>
                                        </div>
                                    );
                                }

                                if (collisionInfo.warning) {
                                    return (
                                        <div className="p-4 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-800 space-y-2">
                                            <div className="font-bold flex items-center gap-1 text-amber-900">
                                                <AlertTriangle className="w-4 h-4 text-amber-600" />
                                                Výjimečná situace — Souběžná rezervace
                                            </div>
                                            <p className="leading-normal">{collisionInfo.warning}</p>
                                            <label className="flex items-start gap-2 pt-1 font-semibold cursor-pointer">
                                                <input
                                                    type="checkbox"
                                                    checked={confirmParallel}
                                                    onChange={e => setConfirmParallel(e.target.checked)}
                                                    className="mt-0.5 rounded border-amber-300 text-amber-600 focus:ring-amber-500"
                                                />
                                                <span>Beru na vědomí a chci přesto pokračovat</span>
                                            </label>
                                        </div>
                                    );
                                }

                                return null;
                            })()}

                            {/* Summary & Action */}
                            <div className="bg-stone-50 p-4 rounded-xl flex flex-col md:flex-row gap-4 md:justify-between md:items-center border border-stone-100 mt-auto">
                                <div>
                                    <div className="text-xs font-bold text-stone-500 uppercase">Cena celkem</div>
                                    <div className="text-xl font-bold text-stone-900">
                                        {calculateRentalPrice(adminForPractitioner || currentUser.id, duration, selectedSlot.room)} Kč
                                    </div>
                                </div>
                                {paymentUrl ? (
                                    <div className="flex flex-col items-center md:items-end gap-1.5 w-full md:w-auto">
                                        <a
                                            href={paymentUrl}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="text-white px-6 w-full md:w-auto bg-emerald-600 hover:bg-emerald-700 py-2 rounded-xl font-medium text-center shadow-sm"
                                        >
                                            Pokračovat na platební bránu
                                        </a>
                                        <div className="text-[11px] text-stone-500 text-center md:text-right">
                                            Platbou souhlasíte se{' '}
                                            <Link to="/obchodni-podminky" target="_blank" rel="noopener noreferrer" className="underline hover:text-stone-800 font-medium">
                                                storno podmínkami
                                            </Link>
                                        </div>
                                    </div>
                                ) : (() => {
                                    const colInfo = checkBookingCollision({
                                        newDate: selectedSlot.date,
                                        newTime: selectedSlot.time,
                                        durationMinutes: duration,
                                        room: selectedSlot.room,
                                        userId: adminForPractitioner || currentUser.id,
                                        allBookings: combinedBookings
                                    });
                                    const isBtnDisabled = isProcessing || colInfo.hasCollision || (!!colInfo.warning && !confirmParallel);

                                    return (
                                        <div className="flex flex-col items-center md:items-end gap-1.5 w-full md:w-auto">
                                            <Button
                                                onClick={adminForPractitioner ? handleAdminPaymentBooking : handleConfirmBooking}
                                                disabled={isBtnDisabled}
                                                className={`text-white px-6 w-full md:w-auto ${isBtnDisabled ? 'bg-stone-300 text-stone-500 cursor-not-allowed hover:bg-stone-300' : 'bg-indigo-600 hover:bg-indigo-700'}`}
                                            >
                                                {isProcessing ? <Loader2 className="w-5 h-5 animate-spin" /> : (adminForPractitioner ? 'Odeslat výzvu k platbě' : 'Zaplatit online')}
                                            </Button>
                                            <div className="text-[11px] text-stone-500 text-center md:text-right">
                                                Odesláním souhlasíte se{' '}
                                                <Link to="/obchodni-podminky" target="_blank" rel="noopener noreferrer" className="underline hover:text-stone-800 font-medium">
                                                    storno podmínkami
                                                </Link>
                                            </div>
                                        </div>
                                    );
                                })()}
                            </div>
                        </div>

                    </div>
                </div>
            )}

        {/* Cancellation / Management Modal */}
            {bookingToCancel && (() => {
                const isAdmin = currentUser.role === Role.ADMIN || bookingToCancel.bookedByUserId === 'admin' || currentUser.id === 'admin';
                const isOwner = bookingToCancel.bookedByUserId === currentUser.id;
                const isGroupEventLocked = isSelfServiceGroupEventLocked(bookingToCancel, isAdmin);
                const canReschedule = (isAdmin || isOwner) && !isGroupEventLocked && (isAdmin || (bookingToCancel.rescheduleCount || 0) < 1) && !['cancelled', 'refunded'].includes(bookingToCancel.status);
                const canShorten = isAdmin && bookingToCancel.durationMinutes > 30 && ['paid', 'awaiting_payment', 'deferred_payment'].includes(bookingToCancel.status);
                const canExtend = bookingToCancel.status === 'paid';
                const policy = calculateCancellationPolicy(bookingToCancel.date, bookingToCancel.time, bookingToCancel.price, new Date(), isAdmin, bookingToCancel.bookingType);
                const isTooLate = !isAdmin && (isGroupEventLocked || policy.tier === 'full_fee');

                return (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/60 backdrop-blur-xs animate-in fade-in">
                    <div className="bg-white max-w-lg w-full rounded-2xl shadow-2xl border border-stone-200 overflow-hidden flex flex-col max-h-[92vh] animate-in zoom-in-95">
                        
                        {/* 1. Modal Header (Fixed) */}
                        <div className="p-4 sm:p-5 border-b border-stone-100 flex items-center justify-between bg-stone-50/80 shrink-0">
                            <div className="flex items-center gap-3">
                                <div className={`w-10 h-10 rounded-xl flex items-center justify-center shadow-xs shrink-0 ${
                                    isAdmin ? 'bg-indigo-100 text-indigo-700' : 'bg-red-100 text-red-600'
                                }`}>
                                    {isAdmin ? <LayoutDashboard className="w-5 h-5" /> : <Clock className="w-5 h-5" />}
                                </div>
                                <div className="text-left">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <h3 className="text-base font-bold text-stone-900 leading-tight">
                                            {isAdmin ? 'Správa rezervace lektora' : 'Detail rezervace'}
                                        </h3>
                                        {bookingToCancel.bookingType === 'group_event' && (
                                            <span className="text-[10px] font-bold uppercase tracking-wider bg-indigo-600 text-white px-2 py-0.5 rounded-full">
                                                Skupinová akce
                                            </span>
                                        )}
                                        {isAdmin && (
                                            <span className="text-[10px] font-bold uppercase tracking-wider bg-indigo-100 text-indigo-800 px-2 py-0.5 rounded-full">
                                                Eva (Správce)
                                            </span>
                                        )}
                                    </div>
                                    <p className="text-xs text-stone-500 mt-0.5 font-medium truncate max-w-[240px] sm:max-w-none">
                                        {bookingToCancel.bookedByName} · Místnost {bookingToCancel.room === 1 ? '1 (Malá)' : '2 (Velká)'}
                                    </p>
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={() => setBookingToCancel(null)}
                                disabled={isProcessing}
                                className="p-1.5 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-stone-200/60 transition-colors"
                                title="Zavřít okno"
                            >
                                <X className="w-5 h-5" />
                            </button>
                        </div>

                        {/* 2. Scrollable Modal Body */}
                        <div className="p-4 sm:p-5 overflow-y-auto space-y-4 text-left text-sm text-stone-800">
                            
                            {/* Summary Card */}
                            <div className="bg-stone-50 border border-stone-200 rounded-xl p-3.5 space-y-2">
                                <div className="flex items-center justify-between">
                                    <div className="flex items-center gap-2 font-bold text-stone-900">
                                        <Calendar className="w-4 h-4 text-stone-500 shrink-0" />
                                        <span>{formatLocalDate(bookingToCancel.date)} v {bookingToCancel.time}</span>
                                    </div>
                                    <span className="text-xs font-bold text-stone-600 bg-white px-2 py-0.5 rounded border border-stone-200">
                                        {bookingToCancel.durationMinutes} min
                                    </span>
                                </div>

                                <div className="flex items-center justify-between text-xs text-stone-600 pt-1.5 border-t border-stone-200/60">
                                    <span>Cena pronájmu: <strong className="text-stone-900 font-bold">{bookingToCancel.price} Kč</strong></span>
                                    <span className={`px-2 py-0.5 rounded-full font-bold text-[10px] ${
                                        bookingToCancel.status === 'paid' ? 'bg-emerald-100 text-emerald-800' :
                                        bookingToCancel.status === 'awaiting_payment' ? 'bg-amber-100 text-amber-800' :
                                        'bg-stone-200 text-stone-700'
                                    }`}>
                                        {bookingToCancel.status === 'paid' ? '✓ Zaplaceno' :
                                         bookingToCancel.status === 'awaiting_payment' ? 'Čeká na platbu' :
                                         bookingToCancel.status}
                                    </span>
                                </div>

                                {(bookingToCancel.serviceName || bookingToCancel.clientName || bookingToCancel.note) && (
                                    <div className="pt-2 border-t border-stone-200/60 space-y-1 text-xs">
                                        {bookingToCancel.serviceName && bookingToCancel.bookingType === 'group_event' && (
                                            <div className="flex items-center gap-1.5 text-indigo-800">
                                                <Users className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                                                <span>Skupinová akce: <strong>{bookingToCancel.serviceName}</strong></span>
                                            </div>
                                        )}
                                        {bookingToCancel.clientName && (
                                            <div className="flex items-center gap-1.5 text-stone-700">
                                                <User className="w-3.5 h-3.5 text-stone-400 shrink-0" />
                                                <span>Klient: <strong>{bookingToCancel.clientName}</strong></span>
                                            </div>
                                        )}
                                        {bookingToCancel.note && (
                                            <div className="flex items-start gap-1.5 text-stone-500 italic">
                                                <Info className="w-3.5 h-3.5 text-stone-400 shrink-0 mt-0.5" />
                                                <span>„{bookingToCancel.note}“</span>
                                            </div>
                                        )}
                                    </div>
                                )}
                            </div>

                            {/* Změna vybavení (Lehátko / Futon / Bez) */}
                            {(isAdmin || bookingToCancel.bookedByUserId === currentUser.id) && !['cancelled', 'refunded'].includes(bookingToCancel.status) && (
                                <div className="bg-white border border-stone-200 rounded-xl p-3">
                                    <div className="flex items-center justify-between mb-2">
                                        <span className="text-xs font-bold text-stone-700 uppercase tracking-wider">Vybavení sálu</span>
                                        <span className="text-[11px] font-semibold text-stone-500">
                                            {(bookingToCancel.equipment || 'table') === 'futon' ? 'Aktuálně: Futon' : (bookingToCancel.equipment || 'table') === 'table' ? 'Aktuálně: Lehátko' : 'Aktuálně: Bez'}
                                        </span>
                                    </div>
                                    <div className="grid grid-cols-3 gap-2">
                                        <button
                                            type="button"
                                            disabled={isUpdatingEquipment}
                                            onClick={() => handleUpdateEquipment(bookingToCancel.id, 'table')}
                                            className={`py-2 px-2 rounded-lg border flex flex-col items-center justify-center gap-1 text-xs font-bold transition-all ${
                                                (bookingToCancel.equipment || 'table') === 'table'
                                                    ? 'border-indigo-600 bg-indigo-50 text-indigo-900 shadow-sm ring-1 ring-indigo-200'
                                                    : 'border-stone-200 bg-white text-stone-600 hover:border-stone-300'
                                            }`}
                                        >
                                            <Bed className="w-4 h-4 text-indigo-600" />
                                            <span>Lehátko</span>
                                        </button>
                                        <button
                                            type="button"
                                            disabled={isUpdatingEquipment}
                                            onClick={() => handleUpdateEquipment(bookingToCancel.id, 'futon')}
                                            className={`py-2 px-2 rounded-lg border flex flex-col items-center justify-center gap-1 text-xs font-bold transition-all ${
                                                bookingToCancel.equipment === 'futon'
                                                    ? 'border-indigo-600 bg-indigo-50 text-indigo-900 shadow-sm ring-1 ring-indigo-200'
                                                    : 'border-stone-200 bg-white text-stone-600 hover:border-stone-300'
                                            }`}
                                        >
                                            <Layers className="w-4 h-4 text-indigo-600" />
                                            <span>Futon</span>
                                        </button>
                                        <button
                                            type="button"
                                            disabled={isUpdatingEquipment}
                                            onClick={() => handleUpdateEquipment(bookingToCancel.id, 'none')}
                                            className={`py-2 px-2 rounded-lg border flex flex-col items-center justify-center gap-1 text-xs font-bold transition-all ${
                                                bookingToCancel.equipment === 'none'
                                                    ? 'border-indigo-600 bg-indigo-50 text-indigo-900 shadow-sm ring-1 ring-indigo-200'
                                                    : 'border-stone-200 bg-white text-stone-600 hover:border-stone-300'
                                            }`}
                                        >
                                            <X className="w-4 h-4 text-stone-400" />
                                            <span>Bez</span>
                                        </button>
                                    </div>
                                </div>
                            )}

                            {/* Možnosti úpravy termínu a délky (Grid akcí) */}
                            {(canReschedule || canShorten || canExtend) && (
                                <div className="space-y-2">
                                    <div className="text-xs font-bold text-stone-600 uppercase tracking-wider">
                                        {isAdmin ? 'Možnosti úpravy lekce:' : 'Správa termínu:'}
                                    </div>
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                        {/* Přesunout termín */}
                                        {canReschedule && (
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    const target = bookingToCancel;
                                                    setBookingToCancel(null);
                                                    setReschedulingBooking(target);
                                                }}
                                                className="p-3 rounded-xl border border-indigo-200 bg-indigo-50/50 hover:bg-indigo-100/70 text-indigo-950 text-left transition-all flex items-center gap-2.5 shadow-xs"
                                            >
                                                <div className="w-8 h-8 rounded-lg bg-indigo-100 text-indigo-700 flex items-center justify-center shrink-0">
                                                    <RefreshCw className="w-4 h-4" />
                                                </div>
                                                <div>
                                                    <div className="text-xs font-bold">Přesunout termín</div>
                                                    <div className="text-[10px] text-indigo-700">{isAdmin ? 'Datum, čas nebo sál' : '1× bezplatný přesun'}</div>
                                                </div>
                                            </button>
                                        )}

                                        {/* Zkrátit lekci (Eva / Admin) */}
                                        {canShorten && (
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    const target = bookingToCancel;
                                                    setBookingToCancel(null);
                                                    setBookingToShorten(target);
                                                }}
                                                className="p-3 rounded-xl border border-amber-300 bg-amber-50/60 hover:bg-amber-100 text-amber-950 text-left transition-all flex items-center gap-2.5 shadow-xs"
                                                id="schedule-shorten-booking-btn"
                                            >
                                                <div className="w-8 h-8 rounded-lg bg-amber-100 text-amber-800 flex items-center justify-center shrink-0">
                                                    <Scissors className="w-4 h-4" />
                                                </div>
                                                <div>
                                                    <div className="text-xs font-bold">Zkrátit lekci</div>
                                                    <div className="text-[10px] text-amber-800">Uvolnit čas a vrátit rozdíl</div>
                                                </div>
                                            </button>
                                        )}

                                        {/* Prodloužit rezervaci */}
                                        {canExtend && (
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    const target = bookingToCancel;
                                                    setBookingToCancel(null);
                                                    setBookingToExtend(target);
                                                }}
                                                className={`p-3 rounded-xl border border-emerald-300 bg-emerald-50/60 hover:bg-emerald-100 text-emerald-950 text-left transition-all flex items-center gap-2.5 shadow-xs ${
                                                    canReschedule && canShorten ? 'sm:col-span-2' : ''
                                                }`}
                                                id="schedule-extend-booking-btn"
                                            >
                                                <div className="w-8 h-8 rounded-lg bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
                                                    <Clock className="w-4 h-4" />
                                                </div>
                                                <div>
                                                    <div className="text-xs font-bold">Prodloužit rezervaci (+30 / +60 min)</div>
                                                    <div className="text-[10px] text-emerald-700">Přidat čas na navazující lekci</div>
                                                </div>
                                            </button>
                                        )}
                                    </div>
                                </div>
                            )}

                            {/* Informace o stornu a refundaci */}
                            {isGroupEventLocked ? (
                                <div className="p-3.5 bg-indigo-50 border border-indigo-200 rounded-xl text-xs space-y-1.5">
                                    <div className="font-bold text-indigo-950 flex items-center gap-2">
                                        <Lock className="w-4 h-4 text-indigo-600 shrink-0" />
                                        <span>Skupinovou akci nelze samostatně zrušit ani přesunout</span>
                                    </div>
                                    <p className="text-indigo-900 text-[11px] leading-relaxed">
                                        Rezervace skupinové akce jsou pevné a v systému je není možné samostatně zrušit ani bezplatně přesunout. Pokud potřebujete termín výjimečně upravit nebo stornovat, kontaktujte prosím administrátorku Evu.
                                    </p>
                                </div>
                            ) : bookingToCancel.paymentId ? (
                                isAdmin ? (
                                    <div className="p-3 bg-blue-50/80 border border-blue-200 rounded-xl text-xs space-y-1">
                                        <div className="font-bold text-blue-900 flex items-center justify-between">
                                            <span>🛡️ Zrušení správcem (Eva):</span>
                                            <span className="px-2 py-0.5 rounded text-[10px] font-extrabold bg-blue-100 text-blue-800">
                                                100 % vrácení lektorovi
                                            </span>
                                        </div>
                                        <p className="text-blue-800 text-[11px] leading-relaxed">
                                            Jde o zrušení ze strany studia: lektorovi bude vráceno celých <strong>{bookingToCancel.price} Kč (100 %)</strong> zpět na platební kartu (storno poplatek 0 Kč), i kdyby do začátku zbývaly jen 2 hodiny.
                                        </p>
                                    </div>
                                ) : (
                                    <div className="p-3 bg-stone-50 border border-stone-200 rounded-xl text-xs space-y-1">
                                        <div className="font-bold text-stone-800 flex items-center justify-between">
                                            <span>Storno podmínky:</span>
                                            <span className={`px-2 py-0.5 rounded text-[10px] font-extrabold ${
                                                policy.tier === 'full_refund' ? 'bg-green-100 text-green-800' :
                                                policy.tier === 'half_fee' ? 'bg-amber-100 text-amber-900' :
                                                'bg-red-100 text-red-800'
                                            }`}>
                                                {policy.tier === 'full_refund' ? '100 % vrácení' : policy.tier === 'half_fee' ? '50 % storno poplatek' : '100 % storno poplatek'}
                                            </span>
                                        </div>
                                        <div className="text-stone-600 text-[11px] leading-relaxed">
                                            {policy.tier === 'full_refund' && `Více než 7 dní předem: Na platební kartu bude vráceno celých ${policy.refundAmount} Kč (storno poplatek 0 Kč).`}
                                            {policy.tier === 'half_fee' && `24 h až 7 dní předem: Storno poplatek činí 50 % (${policy.feeAmount} Kč). Na kartu bude vráceno ${policy.refundAmount} Kč.`}
                                            {policy.tier === 'full_fee' && `Méně než 24 h předem: 100 % storno poplatek (${policy.feeAmount} Kč). Termín je příliš blízko, zaplacená částka propadá.`}
                                        </div>
                                    </div>
                                )
                            ) : null}

                            {/* TIP pro lektora: 1x Bezplatný přesun termínu místo storna s poplatkem */}
                            {!isAdmin && canReschedule && policy.tier !== 'full_refund' && (
                                <div className="p-3 bg-gradient-to-br from-amber-50 to-amber-100/70 border border-amber-300 rounded-xl text-left shadow-xs">
                                    <div className="flex items-center gap-1.5 font-bold text-xs text-amber-950 mb-1">
                                        <Sparkles className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                                        <span>Tip: Nemusíte platit storno! Využijte 1× bezplatný přesun</span>
                                    </div>
                                    <p className="text-[11px] text-amber-900 leading-relaxed mb-2">
                                        Při stornu propadá {policy.feePercentage} % ceny ({policy.feeAmount} Kč). Máte nárok na <strong>1× bezplatný přesun termínu</strong> na jiný volný den bez ztráty peněz!
                                    </p>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            const target = bookingToCancel;
                                            setBookingToCancel(null);
                                            setReschedulingBooking(target);
                                        }}
                                        className="w-full py-2 px-3 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-bold text-xs flex items-center justify-center gap-1.5 transition-colors shadow-xs"
                                    >
                                        <RefreshCw className="w-3.5 h-3.5" />
                                        Přeobjednat termín zdarma (ušetříte {policy.feeAmount} Kč)
                                    </button>
                                </div>
                            )}

                            {/* Host musí ověřit vlastnictví zadáním e-mailu z rezervace */}
                            {isGuest && bookingToCancel.bookedByUserId === 'guest' && !isGroupEventLocked && (
                                <div className="space-y-1">
                                    <label className="block text-xs font-bold text-stone-600">Pro zrušení zadejte e-mail z rezervace</label>
                                    <input 
                                        type="email"
                                        value={guestCancelEmail}
                                        onChange={e => setGuestCancelEmail(e.target.value)}
                                        className="w-full p-2 border border-stone-300 rounded-lg text-sm"
                                        placeholder="vas@email.cz"
                                    />
                                    <p className="text-[10px] text-stone-500">Ověříme, že rušíte skutečně svoji rezervaci.</p>
                                </div>
                            )}

                        </div>

                        {/* 3. Modal Footer (Fixed at bottom - always visible) */}
                        <div className="p-4 bg-stone-50 border-t border-stone-200 shrink-0 space-y-2">
                            <div className="flex items-center gap-2.5">
                                <Button 
                                    variant="outline" 
                                    className="flex-1 text-stone-600 hover:bg-stone-100" 
                                    onClick={() => setBookingToCancel(null)}
                                    disabled={isProcessing}
                                >
                                    Zavřít
                                </Button>
                                {!isGroupEventLocked && (
                                    <Button
                                        className={`flex-1 text-white font-bold shadow-xs ${
                                            isTooLate ? 'bg-stone-300 hover:bg-stone-300 cursor-not-allowed opacity-50' : 'bg-red-600 hover:bg-red-700'
                                        }`}
                                        onClick={handleConfirmCancel}
                                        disabled={isProcessing || isTooLate}
                                    >
                                        {isProcessing ? (
                                            <Loader2 className="w-4 h-4 animate-spin mx-auto" />
                                        ) : (
                                            isAdmin && bookingToCancel.paymentId ? 'Zrušit a vrátit 100 %' : 'Zrušit termín'
                                        )}
                                    </Button>
                                )}
                            </div>

                            {currentUser.role === Role.ADMIN && (
                                <div className="text-center pt-1">
                                    <button
                                        type="button"
                                        onClick={handleForceCancelNoRefund}
                                        disabled={isProcessing}
                                        className="text-[11px] text-stone-400 hover:text-red-600 font-medium underline transition-colors disabled:opacity-50"
                                    >
                                        Uvolnit termín bez refundace (peníze už vráceny přímo v GoPay)
                                    </button>
                                </div>
                            )}
                        </div>

                    </div>
                </div>
                );
            })()}

            {/* Reschedule Modal (Admin can move time & room) */}
            {reschedulingBooking && (
                <RescheduleModal
                    booking={reschedulingBooking}
                    allBookings={allBookings}
                    onClose={() => setReschedulingBooking(null)}
                    onConfirm={async (date, time, reason, newRoom, newEquipment) => {
                        try {
                            const isPractitioner = currentUser.role !== Role.ADMIN;
                            await adminRescheduleBooking(reschedulingBooking.id, date, time, reason, newRoom, newEquipment, isPractitioner);
                            setReschedulingBooking(null);
                            const roomName = (newRoom || reschedulingBooking.room) === 1 ? 'Místnost 1 (Malá)' : 'Místnost 2 (Velká)';
                            addToast('success', 'Rezervace přesunuta', `Rezervace byla úspěšně přesunuta na ${formatLocalDate(date)} v ${time} do ${roomName}.`);
                        } catch (err: any) {
                            addToast('error', 'Chyba přesunu', err.message || 'Nepodařilo se přesunout rezervaci.');
                        }
                    }}
                />
            )}

            {/* Extend Booking Modal */}
            {bookingToExtend && (
                <ExtendBookingModal
                    booking={bookingToExtend}
                    allBookings={allBookings}
                    groupEvents={groupEvents}
                    onClose={() => setBookingToExtend(null)}
                    onSuccess={(newDur, newPrice) => {
                        addToast('success', 'Rezervace prodloužena', `Rezervace byla úspěšně prodloužena na ${newDur} minut.`);
                        setBookingToExtend(null);
                    }}
                />
            )}

            {/* Shorten Booking Modal (Eva / Admin) */}
            {bookingToShorten && (
                <ShortenBookingModal
                    booking={bookingToShorten}
                    onClose={() => setBookingToShorten(null)}
                    onSuccess={(newDur, refundAmt) => {
                        if (refundAmt > 0) {
                            addToast('success', 'Rezervace zkrácena', `Rezervace byla úspěšně zkrácena na ${newDur} minut a částka ${refundAmt} Kč byla vrácena na platební kartu.`);
                        } else {
                            addToast('success', 'Rezervace zkrácena', `Rezervace byla úspěšně zkrácena na ${newDur} minut.`);
                        }
                        setBookingToShorten(null);
                    }}
                />
            )}
            
        </div>
    );
};

export default StudioSchedule;