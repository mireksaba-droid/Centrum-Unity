import React, { useState, useMemo, useEffect } from 'react';
import { Booking, Practitioner, Service, Role, GroupEvent, EventRegistration, ReferralStats, PractitionerBIMetrics, MonthlyBIReport } from '../types';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, LineChart, Line, AreaChart, Area, PieChart, Pie, Cell, Legend } from 'recharts';
import { Users, Calendar, DollarSign, TrendingUp, Search, MoreHorizontal, Settings, ShieldAlert, Edit, Trash2, CheckCircle, XCircle, Clock, Filter, Eye, EyeOff, Activity, Layers, Bed, BoxSelect, AlertTriangle, Trophy, LogOut, Plus, X, Save, Lock, Megaphone, Link, ChevronDown, ChevronUp, ChevronRight, RefreshCw, Loader2, Smartphone, BarChart3, Globe, ArrowRight, ShieldCheck, Check, Scissors, Download, FileSpreadsheet, ArrowUpDown, Percent, Calculator, CreditCard, FileText, Printer } from 'lucide-react';
import Button from '../components/Button';
import StudioSchedule from './StudioSchedule';
import RescheduleModal from '../components/RescheduleModal';
import ShortenBookingModal from '../components/ShortenBookingModal';
import { useToast } from '../contexts/ToastContext';
import { checkBookingCollision, timeToMinutes, calculateRentalPrice } from '../utils/scheduler';
import { BUFFER_SAME_USER, BUFFER_DIFF_USER, sortGroupEvents, sortPractitioners, isCustomPractitionerImage } from '../constants';
import { formatLocalDate, parseLocalDate } from '../utils/dateUtils';
import { useStore } from '../store/useStore';
import { isDemoMode } from '../services/firebase';
import { generatePaymentRequestEmail } from '../utils/emailTemplates';
import { isPreviewEnvironment } from '../utils/env';
import { calculateCancellationPolicy } from '../utils/cancellationPolicy';
import { SUPPLIER_INFO, AccountingReceiptEntry, buildAccountingReceiptLedger, formatCzechMonthLabel, getCzechMonthKey } from '../utils/receipts';

// Testovací / ignorovaná jména – nezobrazují se ve statistikách, aktivitě ani seznamu objednávek.
// Normalizace = malá písmena + odstranění diakritiky + sjednocení mezer, ať to chytne i "MIREK SABA", "Mírek  Sába" apod.
const normalizeName = (s?: string) =>
  (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const IGNORED_NAMES = ['Mirek Saba'].map(normalizeName);
const isIgnoredName = (name?: string) => IGNORED_NAMES.includes(normalizeName(name));

// Mapování jména lektora pro BI a přehledy (např. "mirek", "host", "externista" -> "Host / Externista")
const resolvePractitionerDisplayName = (b: { bookedByName?: string; bookedByUserId?: string }, practitionersList?: Practitioner[]): string => {
  const rawName = (b.bookedByName || '').trim();
  const normalized = normalizeName(rawName);

  if (normalized === 'mirek' || b.bookedByUserId === 'guest' || normalized === 'host' || normalized === 'externista' || normalized === 'host / externista') {
    return 'Host / Externista';
  }

  if (b.bookedByUserId) {
    const found = practitionersList?.find(p => p.id === b.bookedByUserId);
    if (found) return found.name;
  }

  return rawName || 'Neznámý';
};

interface AdminDashboardProps {
  allBookings: Booking[];
  practitioners: Practitioner[];
  groupEvents: GroupEvent[];
  eventRegistrations: EventRegistration[];
  updatePractitioner: (p: Practitioner) => void;
  onAddPractitioner: (p: Practitioner) => void;
  onAdminReschedule: (bookingId: string, newDate: string, newTime: string, reason?: string, newRoom?: 1 | 2, newEquipment?: 'table' | 'futon' | 'none') => Promise<void>;
  onCreateGroupEvent: (event: GroupEvent) => void;
  onUpdateGroupEvent: (event: GroupEvent) => void;
  onDeleteGroupEvent: (eventId: string) => void;
  onBook: (bookingData: Partial<Booking>) => Promise<void>;
  onCancel: (bookingId: string) => Promise<void>;
  onLogout: () => void;
}

const AdminDashboard: React.FC<AdminDashboardProps> = ({ 
    allBookings, 
    practitioners, 
    groupEvents,
    eventRegistrations,
    updatePractitioner,
    onAddPractitioner,
    onAdminReschedule,
    onCreateGroupEvent,
    onUpdateGroupEvent,
    onDeleteGroupEvent,
    onBook,
    onCancel,
    onLogout
}) => {
    const { addToast } = useToast();
    const [activeTab, setActiveTab] = useState<'calendar' | 'analytics' | 'reschedules' | 'cancellations' | 'receipts' | 'schedule' | 'team' | 'events'>('calendar');
    const [searchQuery, setSearchQuery] = useState('');
    const [scheduleFilter, setScheduleFilter] = useState<'all' | 'today' | 'upcoming'>('all');
    const [masterCalUrl, setMasterCalUrl] = useState<string>('');
    const [masterCalLoading, setMasterCalLoading] = useState(false);
    const handleGetMasterCalendarUrl = async () => {
        setMasterCalLoading(true);
        try {
            const res = await fetch('/api/master-calendar-url', { headers: { 'Authorization': `Bearer ${useStore.getState().token}` } });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Nepodařilo se získat odkaz.');
            setMasterCalUrl(data.url);
        } catch (e: any) {
            addToast('error', 'Chyba', e.message || 'Nepodařilo se získat odkaz na kalendář.');
        } finally {
            setMasterCalLoading(false);
        }
    };
    const [expandedActivity, setExpandedActivity] = useState<Record<string, boolean>>({});
    const [expandedActivityRow, setExpandedActivityRow] = useState<Record<string, boolean>>({});
    
    // Reschedule & Shorten Modal State
    const [reschedulingBooking, setReschedulingBooking] = useState<Booking | null>(null);
    const [bookingToShorten, setBookingToShorten] = useState<Booking | null>(null);
    const [show6DayWindowDetails, setShow6DayWindowDetails] = useState(false);

    // Referral Stats State (Příchody z centrumunity.cz)
    const [referralStats, setReferralStats] = useState<ReferralStats | null>(null);
    const [loadingReferrals, setLoadingReferrals] = useState(false);
    const [showReferralHistory, setShowReferralHistory] = useState(false);

    // Storno po měsících a lektorech
    const [stornoSelectedMonth, setStornoSelectedMonth] = useState<string>('current');
    const [expandedStornoLecturer, setExpandedStornoLecturer] = useState<string | null>(null);

    // === MĚSÍČNÍ BI PŘEHLED LEKTORŮ ===
    const [biSelectedMonth, setBiSelectedMonth] = useState<string>('current');
    const [biExpandedLecturer, setBiExpandedLecturer] = useState<string | null>(null);
    const [biFilterOnlyActive, setBiFilterOnlyActive] = useState<boolean>(true);
    const [biSortBy, setBiSortBy] = useState<'revenue' | 'hours' | 'occupancy' | 'bookings' | 'default'>('revenue');
    const [biChartMetric, setBiChartMetric] = useState<'hours' | 'bookings'>('hours');

    // === SIMULÁTOR NÁKLADŮ GOPAY & POČTU TRANSAKCÍ ===
    const [gopaySimSourceMonth, setGopaySimSourceMonth] = useState<string>('');
    const [gopaySimTxCount, setGopaySimTxCount] = useState<number>(126);
    const [gopaySimAvgPrice, setGopaySimAvgPrice] = useState<number>(681);
    const [gopaySimPreset, setGopaySimPreset] = useState<'promo' | 'start' | 'standard' | 'custom'>('standard');
    const [gopaySimPercentFee, setGopaySimPercentFee] = useState<number>(2.2);
    const [gopaySimFixedFee, setGopaySimFixedFee] = useState<number>(3);
    const [gopaySimMonthlyBaseFee, setGopaySimMonthlyBaseFee] = useState<number>(190);
    const [gopaySimFreeLimit, setGopaySimFreeLimit] = useState<number>(0);
    const [gopaySimInitialized, setGopaySimInitialized] = useState<boolean>(false);

    // === AUDIT A MONITORING PŘESUNŮ (RESCHEDULE AUDIT) ===
    const [rescheduleFilterType, setRescheduleFilterType] = useState<'all' | 'suspicious' | 'late' | 'sixDay' | 'safe' | 'active'>('all');
    const [reschedulePractitionerFilter, setReschedulePractitionerFilter] = useState<string>('all');
    const [rescheduleSearch, setRescheduleSearch] = useState<string>('');
    const [expandedRescheduleRows, setExpandedRescheduleRows] = useState<Record<string, boolean>>({});

    const toggleRescheduleRow = (id: string) => {
        setExpandedRescheduleRows(prev => ({ ...prev, [id]: !prev[id] }));
    };

    // === AUDIT STORNA & POPLATKŮ (0 % / 50 % / 100 %) ===
    const [stornoAuditMonth, setStornoAuditMonth] = useState<string>('current');
    const [stornoAuditFilterType, setStornoAuditFilterType] = useState<'all' | 'zero' | 'half' | 'full' | 'admin' | 'review'>('all');
    const [stornoAuditPractitionerFilter, setStornoAuditPractitionerFilter] = useState<string>('all');
    const [stornoAuditSearch, setStornoAuditSearch] = useState<string>('');
    const [stornoAuditIncludeExpired, setStornoAuditIncludeExpired] = useState<boolean>(false);
    const [expandedStornoAuditRows, setExpandedStornoAuditRows] = useState<Record<string, boolean>>({});

    const toggleStornoAuditRow = (id: string) => {
        setExpandedStornoAuditRows(prev => ({ ...prev, [id]: !prev[id] }));
    };

    // Účetní doklady (EET / měsíční export pro účetní)
    const [receiptMonth, setReceiptMonth] = useState<string>('current');
    const [receiptCategoryFilter, setReceiptCategoryFilter] = useState<'all' | 'income' | 'booking' | 'extension' | 'event' | 'refunds'>('all');
    const [receiptMethodFilter, setReceiptMethodFilter] = useState<'all' | 'gopay' | 'other'>('all');
    const [receiptSearch, setReceiptSearch] = useState<string>('');
    const [previewReceipt, setPreviewReceipt] = useState<AccountingReceiptEntry | null>(null);

    const loadReferrals = async () => {
        setLoadingReferrals(true);
        try {
            const res = await fetch('/api/analytics/referrals');
            if (res.ok) {
                const data = await res.json();
                setReferralStats(data);
            }
        } catch (e) {
            console.warn('Chyba načítání referral statistik:', e);
        } finally {
            setLoadingReferrals(false);
        }
    };

    useEffect(() => {
        loadReferrals();
    }, [activeTab]);

    // Practitioner Modal State (Add/Edit)
    const [isPractitionerModalOpen, setIsPractitionerModalOpen] = useState(false);
    const [editingPractitionerId, setEditingPractitionerId] = useState<string | null>(null);
    
    // Form State
    const [practitionerForm, setPractitionerForm] = useState<{name: string, title: string, pin: string, email: string, role: Role, category: string, imageUrl: string}>({
        name: '',
        title: '',
        pin: '',
        email: '',
        role: Role.PRACTITIONER,
        category: 'Terapie 1-1',
        imageUrl: ''
    });

    // Nahrání fotky lektora: zmenšíme na čtvercový náhled 256px a uložíme jako base64 (přímo k lektorovi)
    const handlePhotoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        if (!file.type.startsWith('image/')) {
            addToast('error', 'Chyba', 'Vyberte prosím obrázek (JPG/PNG).');
            return;
        }
        const reader = new FileReader();
        reader.onload = (ev) => {
            const img = new Image();
            img.onload = () => {
                const size = 256;
                const canvas = document.createElement('canvas');
                canvas.width = size; canvas.height = size;
                const ctx = canvas.getContext('2d');
                if (!ctx) return;
                const scale = Math.max(size / img.width, size / img.height);
                const w = img.width * scale, h = img.height * scale;
                ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
                const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
                setPractitionerForm(f => ({ ...f, imageUrl: dataUrl }));
            };
            img.src = ev.target?.result as string;
        };
        reader.readAsDataURL(file);
    };

    // Event Modal State
    const [isEventModalOpen, setIsEventModalOpen] = useState(false);
    const [editingEventId, setEditingEventId] = useState<string | null>(null);
    const [selectedParticipantsEventId, setSelectedParticipantsEventId] = useState<string | null>(null);
    const [isActionPending, setIsActionPending] = useState(false);
    const [confirmEventParallel, setConfirmEventParallel] = useState(false);
    const [eventForm, setEventForm] = useState<Partial<GroupEvent>>({
        title: '',
        description: '',
        date: '',
        startTime: '',
        endTime: '',
        capacity: 10,
        price: 350,
        practitionerId: '',
        equipment: 'none',
        ticketTypes: []
    });

    const eventCollisionInfo = useMemo(() => {
        if (!eventForm.date || !eventForm.startTime || !eventForm.endTime || !eventForm.practitionerId) return null;
        const duration = timeToMinutes(eventForm.endTime) - timeToMinutes(eventForm.startTime);
        if (isNaN(duration) || duration <= 0) return null;

        const combined = [
            ...allBookings,
            ...groupEvents
                .filter(ev => ev.id !== editingEventId)
                .map(ev => ({
                    id: `event-${ev.id}`,
                    bookedByUserId: ev.practitionerId,
                    bookedByName: 'Skupinová Událost',
                    date: ev.date,
                    time: ev.startTime,
                    durationMinutes: timeToMinutes(ev.endTime) - timeToMinutes(ev.startTime),
                    room: 2 as const,
                    price: 0,
                    status: 'paid' as const,
                    paymentMethod: 'invoice' as const,
                    createdAt: ev.createdAt || new Date().toISOString()
                }))
        ];

        return checkBookingCollision({
            newDate: eventForm.date,
            newTime: eventForm.startTime,
            durationMinutes: duration,
            room: 2,
            userId: eventForm.practitionerId,
            allBookings: combined
        });
    }, [eventForm.date, eventForm.startTime, eventForm.endTime, eventForm.practitionerId, allBookings, groupEvents, editingEventId]);

    const handleOpenEventModal = (eventToEdit?: GroupEvent) => {
        setConfirmEventParallel(false);
        if (eventToEdit) {
            setEditingEventId(eventToEdit.id);
            setEventForm({ 
                ...eventToEdit,
                practitionerName: eventToEdit.practitionerName || '',
                equipment: eventToEdit.equipment || 'none',
                ticketTypes: eventToEdit.ticketTypes || []
            });
        } else {
            setEditingEventId(null);
            setEventForm({
                title: '',
                description: '',
                date: '',
                startTime: '',
                endTime: '',
                capacity: 10,
                price: 350,
                practitionerId: 'guest',
                practitionerName: '',
                equipment: 'none',
                ticketTypes: []
            });
        }
        setIsEventModalOpen(true);
    };

    const handleDeleteEvent = (eventId: string) => {
        if (window.confirm('Opravdu chcete smazat tuto událost?')) {
            onDeleteGroupEvent(eventId);
            addToast('success', 'Smazáno', 'Událost byla úspěšně smazána.');
        }
    };

    const handleEventSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        if (!eventForm.title || !eventForm.date || !eventForm.startTime || !eventForm.endTime || !eventForm.practitionerId) {
            addToast('error', 'Chyba', 'Vyplňte všechna povinná pole.');
            return;
        }

        const duration = timeToMinutes(eventForm.endTime!) - timeToMinutes(eventForm.startTime!);
        if (duration <= 0) {
            addToast('error', 'Neplatný čas', 'Čas konce musí být po čase začátku.');
            return;
        }

        // Kontrola kolizí s existujícími rezervacemi a událostmi (kromě té editované)
        const combinedBookings = [
            ...allBookings,
            ...groupEvents
                .filter(ev => ev.id !== editingEventId)
                .map(ev => ({
                    id: `event-${ev.id}`,
                    bookedByUserId: ev.practitionerId,
                    bookedByName: 'Skupinová Událost',
                    date: ev.date,
                    time: ev.startTime,
                    durationMinutes: timeToMinutes(ev.endTime) - timeToMinutes(ev.startTime),
                    room: 2 as const,
                    price: 0,
                    status: 'paid' as const,
                    paymentMethod: 'invoice' as const,
                    createdAt: ev.createdAt || new Date().toISOString()
                }))
        ];

        const { hasCollision, reason, warning, conflictingBooking } = checkBookingCollision({
            newDate: eventForm.date!,
            newTime: eventForm.startTime!,
            durationMinutes: duration,
            room: 2, // Události jsou vždy ve Velké místnosti
            userId: eventForm.practitionerId!,
            allBookings: combinedBookings
        });

        if (hasCollision) {
            if (conflictingBooking && !conflictingBooking.id.startsWith('event-')) {
                addToast('error', 'Kolize v kalendáři', `Velká místnost je obsazena. Přesměrovávám na přesun rezervace (${conflictingBooking.bookedByName}).`);
                setReschedulingBooking(conflictingBooking);
            } else {
                addToast('error', 'Kolize v kalendáři', `Nelze uložit událost. Velká místnost je obsazena: ${reason}`);
            }
            return;
        }
        // Měkké varování: lektor má ve stejný čas rezervaci v Malé místnosti
        if (warning && !confirmEventParallel) {
            addToast('error', 'Potvrďte souběžnou rezervaci', 'Pro pokračování zaškrtněte políčko beroucí na vědomí souběžnou rezervaci lektora.');
            return;
        }

        const selectedPractitioner = practitioners.find(p => p.id === eventForm.practitionerId);
        let practitionerName = eventForm.practitionerName?.trim();
        if (!practitionerName) {
            if (eventForm.practitionerId === 'guest') {
                practitionerName = 'Externí lektor';
            } else if (selectedPractitioner) {
                practitionerName = selectedPractitioner.name;
            } else if (eventForm.practitionerId === 'admin') {
                practitionerName = 'Eva';
            } else {
                practitionerName = 'Externí lektor';
            }
        }

        if (editingEventId) {
            const updatedEvent: GroupEvent = {
                ...(eventForm as GroupEvent),
                id: editingEventId,
                capacity: Number(eventForm.capacity) || 10,
                price: Number(eventForm.price) || 0,
                equipment: eventForm.equipment || 'none',
                ticketTypes: eventForm.ticketTypes || [],
                practitionerName: practitionerName
            };
            onUpdateGroupEvent(updatedEvent);
            addToast('success', 'Událost upravena', 'Skupinová událost byla úspěšně upravena.');
        } else {
            const newEvent: GroupEvent = {
                id: crypto.randomUUID(),
                title: eventForm.title!,
                description: eventForm.description,
                date: eventForm.date!,
                startTime: eventForm.startTime!,
                endTime: eventForm.endTime!,
                capacity: Number(eventForm.capacity) || 10,
                price: Number(eventForm.price) || 0,
                equipment: eventForm.equipment || 'none',
                ticketTypes: eventForm.ticketTypes || [],
                practitionerId: eventForm.practitionerId!,
                practitionerName: practitionerName,
                room: 2,
                createdAt: new Date().toISOString()
            };
            onCreateGroupEvent(newEvent);
            addToast('success', 'Událost vytvořena', 'Skupinová událost byla úspěšně vytvořena.');
        }
        
        setIsEventModalOpen(false);
    };

    // --- ANALYTICS DATA ---
    const stats = useMemo(() => {
        // Vynecháme testovací/ignorovaná jména (např. "Mirek Saba"), ať nešpiní statistiky ani storna.
        const src = allBookings.filter(b => !isIgnoredName(b.bookedByName));
        const confirmedBookings = src.filter(b => ['awaiting_payment', 'deferred_payment', 'paid', 'completed'].includes(b.status));
        const cancelledBookings = src.filter(b => b.status === 'cancelled');

        // --- FINANČNÍ KBELÍKY (aby seděly s GoPay) ---
        const paidBookings = src.filter(b => ['paid', 'completed'].includes(b.status));        // reálně zaplaceno
        const pendingBookings = src.filter(b => ['awaiting_payment', 'deferred_payment'].includes(b.status)); // čeká na platbu
        const refundedBookings = src.filter(b => b.status === 'refunded');                     // vrácené peníze

        const realRevenue = paidBookings.reduce((sum, b) => sum + b.price, 0);       // peníze reálně v GoPay
        const pendingRevenue = pendingBookings.reduce((sum, b) => sum + b.price, 0); // ještě nezaplaceno (pipeline)
        const refundedRevenue = refundedBookings.reduce((sum, b) => sum + b.price, 0); // vráceno

        const totalRevenue = realRevenue; // hlavní číslo = reálná tržba
        const totalBookings = confirmedBookings.length;
        
        // 1. Revenue by Day (Basic)
        const revenueByDay = confirmedBookings.reduce((acc, curr) => {
            const day = formatLocalDate(curr.date, { weekday: 'short' });
            acc[day] = (acc[day] || 0) + curr.price;
            return acc;
        }, {} as Record<string, number>);
        const chartData = Object.keys(revenueByDay).map(day => ({ name: day, value: revenueByDay[day] }));

        // 2. Peak Hours Heatmap Logic (Smart Occupancy)
        const hoursOccupancy = new Array(24).fill(0);

        confirmedBookings.forEach(b => {
            const [h, m] = b.time.split(':').map(Number);
            const startHour = h;
            const durationHours = Math.ceil(b.durationMinutes / 60);
            
            for (let i = 0; i < durationHours; i++) {
                const currentHour = startHour + i;
                if (currentHour < 24) {
                    hoursOccupancy[currentHour]++;
                }
            }
        });

        const peakHoursData = hoursOccupancy
            .map((count, hour) => ({ name: `${hour}:00`, count }))
            .filter((_, index) => index >= 7 && index <= 21);

        // 3. Equipment Utilization
        const tableCount = confirmedBookings.filter(b => b.equipment === 'table').length;
        const futonCount = confirmedBookings.filter(b => b.equipment === 'futon').length;
        const equipmentData = [
            { name: 'Lehátko', value: tableCount, color: '#4f46e5' }, // Indigo
            { name: 'Futon', value: futonCount, color: '#9ca3af' },   // Gray
        ];

        // 4. Room Utilization
        const room1Count = confirmedBookings.filter(b => b.room === 1).length;
        const room2Count = confirmedBookings.filter(b => b.room === 2).length;
        const roomData = [
            { name: 'Malá (R1)', value: room1Count, color: '#ba8a5b' }, // Gold/Sage
            { name: 'Velká (R2)', value: room2Count, color: '#7a573d' }, // Brown
        ];

        // 5. Vývoj a výhled tržeb (od června 2026 po nejvzdálenější rezervaci v čase) – DVĚ křivky:
        //    'received'  = reálně přijaté peníze podle data platby (paidAt, fallback createdAt) MÍNUS vrácené (dle cancelledAt)
        //    'scheduled' = zaplacené/naplánované lekce podle data konání lekce (b.date)
        const today = new Date();
        
        // Dynamické určení časového horizontu:
        // Start: červen 2026 (zahájení provozu) nebo nejstarší rezervace
        // Konec: nejvzdálenější rezervace v systému, minimálně však 2 měsíce dopředu od dneška (srpen -> září, říjen...)
        let minBookingDate = new Date(2026, 5, 1); // 1. červen 2026
        let maxBookingDate = new Date(today.getFullYear(), today.getMonth() + 2, 1); // min. 2 měsíce dopředu (říjen 2026)

        allBookings.forEach(b => {
            if (b.date) {
                const bDate = parseLocalDate(b.date);
                if (bDate < minBookingDate && bDate.getFullYear() >= 2026) {
                    minBookingDate = new Date(bDate.getFullYear(), bDate.getMonth(), 1);
                }
                if (bDate > maxBookingDate) {
                    maxBookingDate = new Date(bDate.getFullYear(), bDate.getMonth(), 1);
                }
            }
        });

        const startMonth = new Date(minBookingDate.getFullYear(), minBookingDate.getMonth(), 1);
        const endMonth = new Date(maxBookingDate.getFullYear(), maxBookingDate.getMonth(), 1);

        const trendMonths: Date[] = [];
        const iterMonth = new Date(startMonth);
        while (iterMonth <= endMonth) {
            trendMonths.push(new Date(iterMonth));
            iterMonth.setMonth(iterMonth.getMonth() + 1);
        }
        while (trendMonths.length < 5) {
            const last = trendMonths[trendMonths.length - 1];
            trendMonths.push(new Date(last.getFullYear(), last.getMonth() + 1, 1));
        }

        const inMonth = (d: Date | null, m: number, y: number) => !!d && d.getMonth() === m && d.getFullYear() === y;

        const revenueTrendData = trendMonths.map((monthDate) => {
            const m = monthDate.getMonth();
            const y = monthDate.getFullYear();

            // Přijaté peníze podle data platby
            const receivedIn = paidBookings.reduce((sum, b) => {
                const when = b.paidAt ? new Date(b.paidAt) : (b.createdAt ? new Date(b.createdAt) : null);
                return inMonth(when, m, y) ? sum + b.price : sum;
            }, 0);
            // Vrácené peníze podle data storna
            const refundedIn = refundedBookings.reduce((sum, b) => {
                const when = b.cancelledAt ? new Date(b.cancelledAt) : null;
                return inMonth(when, m, y) ? sum + b.price : sum;
            }, 0);
            // Naplánované lekce (zaplacené) podle data konání
            const scheduledIn = paidBookings.reduce((sum, b) => {
                return inMonth(parseLocalDate(b.date), m, y) ? sum + b.price : sum;
            }, 0);

            const name = monthDate.toLocaleDateString('cs-CZ', { month: 'long' });
            const capitalizedName = name.charAt(0).toUpperCase() + name.slice(1);

            return {
                name: capitalizedName,
                received: receivedIn - refundedIn, // čistý příjem měsíce (po odečtení vrácených)
                scheduled: scheduledIn,
            };
        });

        // 6. KDO GENERUJE TRŽBY – jen reálně zaplacené
        const revenueByPractitioner: Record<string, number> = {};
        paidBookings.forEach(b => {
            const name = resolvePractitionerDisplayName(b, practitioners);
            revenueByPractitioner[name] = (revenueByPractitioner[name] || 0) + b.price;
        });
        const topPerformersData = Object.entries(revenueByPractitioner)
            .map(([name, value]) => ({ name, value }))
            .sort((a, b) => b.value - a.value);

        // 7. MÍRA STORNA – jen REÁLNÁ storna: rezervace, které BYLY zaplacené a pak zrušené/refundované.
        // Nedokončené / vypršelé platby (které se nikdy nepotvrdily) NEJSOU storno – jinak by se míra uměle nafoukla.
        const wasPaidThenCancelled = (b: Booking) =>
            b.status === 'refunded' ||
            (b.status === 'cancelled' && (
                !!b.paidAt ||
                ['cancelled_by_admin_paid', 'cancelled_by_guest_refunded', 'cancelled_by_practitioner', 'cancelled_by_admin'].includes(b.cancellationReason || '')
            ));
        const stornoBookings = src.filter(wasPaidThenCancelled);
        const totalCancelled = stornoBookings.length;                       // reálně stornované (zaplacené) rezervace
        const paidEverCount = paidBookings.length + stornoBookings.length;  // vše, co bylo někdy zaplaceno
        const cancellationRate = paidEverCount > 0 ? ((totalCancelled / paidEverCount) * 100).toFixed(1) : "0";

        // Lead time distribuce storen a přesunů termínů:
        // 1. < 24h (Krizové: méně než 24h před akcí, bez nároku na online refundaci)
        // 2. 24h – 7 dní / 168h (Rizikové 6denní okno: bezplatné storno/přesun, ale sál se na poslední chvíli obtížně zaplní)
        // 3. > 7 dní (Bezpečné: dostatečný předstih pro re-obsazení sálu)
        const leadTimes = { critical: 0, sixDayWindow: 0, safe: 0 };
        const leadTimeValues = { critical: 0, sixDayWindow: 0, safe: 0 };

        interface SixDayWindowItem {
            id: string;
            practitionerName: string;
            date: string;
            time: string;
            room: 1 | 2;
            price: number;
            type: 'cancellation' | 'reschedule';
            diffHours: number;
            daysAhead: number;
            reason?: string;
        }
        const sixDayWindowItems: SixDayWindowItem[] = [];

        stornoBookings.forEach(b => {
            if (!b.cancelledAt) return;
            const bookingDate = parseLocalDate(b.date, b.time);
            const cancelDate = new Date(b.cancelledAt);
            const diffHours = (bookingDate.getTime() - cancelDate.getTime()) / (1000 * 60 * 60);
            const price = b.price || 0;

            if (diffHours < 24) {
                leadTimes.critical++;
                leadTimeValues.critical += price;
            } else if (diffHours < 168) {
                leadTimes.sixDayWindow++;
                leadTimeValues.sixDayWindow += price;
                sixDayWindowItems.push({
                    id: b.id,
                    practitionerName: resolvePractitionerDisplayName(b, practitioners),
                    date: b.date,
                    time: b.time,
                    room: b.room,
                    price,
                    type: 'cancellation',
                    diffHours,
                    daysAhead: Math.round((diffHours / 24) * 10) / 10,
                    reason: b.cancellationReason
                });
            } else {
                leadTimes.safe++;
                leadTimeValues.safe += price;
            }
        });

        // Sledování přesunů termínů (Reschedules) v jednotlivých oknech
        const rescheduleLeadTimes = { critical: 0, sixDayWindow: 0, safe: 0 };
        const rescheduleLeadValues = { critical: 0, sixDayWindow: 0, safe: 0 };

        src.forEach(b => {
            const isRescheduled = !!b.rescheduledAt || (b.note && b.note.includes('ADMIN RESCHEDULE'));
            if (!isRescheduled) return;

            const originalDateStr = b.originalDate || b.date;
            const originalTimeStr = b.originalTime || b.time;
            const originalDateTime = parseLocalDate(originalDateStr, originalTimeStr);
            const rescheduleTimestamp = b.rescheduledAt 
                ? new Date(b.rescheduledAt) 
                : (b as any).updatedAt 
                    ? new Date((b as any).updatedAt) 
                    : null;
            if (!rescheduleTimestamp) return;

            const diffHours = (originalDateTime.getTime() - rescheduleTimestamp.getTime()) / (1000 * 60 * 60);
            const price = b.price || 0;

            if (diffHours < 24) {
                rescheduleLeadTimes.critical++;
                rescheduleLeadValues.critical += price;
            } else if (diffHours < 168) {
                rescheduleLeadTimes.sixDayWindow++;
                rescheduleLeadValues.sixDayWindow += price;
                sixDayWindowItems.push({
                    id: b.id,
                    practitionerName: resolvePractitionerDisplayName(b, practitioners),
                    date: originalDateStr,
                    time: originalTimeStr,
                    room: b.room,
                    price,
                    type: 'reschedule',
                    diffHours,
                    daysAhead: Math.round((diffHours / 24) * 10) / 10,
                    reason: b.rescheduleReason || (b.note ? b.note.replace(/^.*ADMIN RESCHEDULE:\s*/s, '') : undefined)
                });
            } else {
                rescheduleLeadTimes.safe++;
                rescheduleLeadValues.safe += price;
            }
        });

        // Seřadíme události v 6denním okně chronologicky podle předstihu (od nejkritičtějších)
        sixDayWindowItems.sort((a, b) => a.diffHours - b.diffHours);

        const cancellationLeadTimeData = [
            { name: '< 24h (Krizové)', value: leadTimes.critical, price: leadTimeValues.critical, color: '#ef4444' },
            { name: '24h–7d (Rizikové 6denní okno)', value: leadTimes.sixDayWindow, price: leadTimeValues.sixDayWindow, color: '#f59e0b' },
            { name: '> 7 dní (Bezpečné)', value: leadTimes.safe, price: leadTimeValues.safe, color: '#10b981' },
        ];

        const sixDayWindowMetrics = {
            cancellationsCount: leadTimes.sixDayWindow,
            cancellationsValue: leadTimeValues.sixDayWindow,
            reschedulesCount: rescheduleLeadTimes.sixDayWindow,
            reschedulesValue: rescheduleLeadValues.sixDayWindow,
            totalChangesCount: leadTimes.sixDayWindow + rescheduleLeadTimes.sixDayWindow,
            totalChangesValue: leadTimeValues.sixDayWindow + rescheduleLeadValues.sixDayWindow,
            items: sixDayWindowItems
        };

        // 8. NAPLNĚNOST MÍSTNOSTÍ (% využití) po měsících (od června po budoucí měsíce).
        // Jmenovatel = provozní doba (08:00–24:00 = 16 h) × počet dní v měsíci.
        // Celková obsazenost započítává čisté hodiny rezervací + povinné sanitární pauzy na úklid/střídání.
        const OPERATING_HOURS_PER_DAY = 16;
        const daysInMonth = (yy: number, mm: number) => new Date(yy, mm + 1, 0).getDate();

        const calculateRoomHoursInMonth = (room: 1 | 2, mm: number, yy: number) => {
            const roomBookings = confirmedBookings.filter(b => {
                if (b.room !== room) return false;
                return inMonth(parseLocalDate(b.date), mm, yy);
            });

            let pureMinutes = 0;
            let cleaningMinutes = 0;

            const byDate: Record<string, Booking[]> = {};
            roomBookings.forEach(b => {
                (byDate[b.date] ||= []).push(b);
            });

            Object.values(byDate).forEach(dayBookings => {
                dayBookings.sort((a, b) => timeToMinutes(a.time) - timeToMinutes(b.time));
                dayBookings.forEach((b, idx) => {
                    pureMinutes += (b.durationMinutes || 60);

                    const nextBooking = dayBookings[idx + 1];
                    if (nextBooking) {
                        const isSameUser = (nextBooking.bookedByUserId && b.bookedByUserId && nextBooking.bookedByUserId === b.bookedByUserId);
                        cleaningMinutes += isSameUser ? BUFFER_SAME_USER : BUFFER_DIFF_USER;
                    } else {
                        cleaningMinutes += BUFFER_DIFF_USER;
                    }
                });
            });

            return {
                pureHours: pureMinutes / 60,
                cleaningHours: cleaningMinutes / 60,
                totalHours: (pureMinutes + cleaningMinutes) / 60,
            };
        };

        const occupancyTrend = trendMonths.map((monthDate) => {
            const mm = monthDate.getMonth();
            const yy = monthDate.getFullYear();
            const avail = OPERATING_HOURS_PER_DAY * daysInMonth(yy, mm);
            const nm = monthDate.toLocaleDateString('cs-CZ', { month: 'short' });
            const isCurrent = monthDate.getMonth() === today.getMonth() && monthDate.getFullYear() === today.getFullYear();

            const m1Data = calculateRoomHoursInMonth(1, mm, yy);
            const m2Data = calculateRoomHoursInMonth(2, mm, yy);

            const m1Total = avail > 0 ? Math.round((m1Data.totalHours / avail) * 100) : 0;
            const m1Pure = avail > 0 ? Math.round((m1Data.pureHours / avail) * 100) : 0;
            const m1Clean = Math.max(0, m1Total - m1Pure);

            const m2Total = avail > 0 ? Math.round((m2Data.totalHours / avail) * 100) : 0;
            const m2Pure = avail > 0 ? Math.round((m2Data.pureHours / avail) * 100) : 0;
            const m2Clean = Math.max(0, m2Total - m2Pure);

            return {
                name: nm.charAt(0).toUpperCase() + nm.slice(1),
                M1: m1Total,
                M2: m2Total,
                M1_pure: m1Pure,
                M1_clean: m1Clean,
                M2_pure: m2Pure,
                M2_clean: m2Clean,
                isCurrent,
            };
        });
        const currentOccupancy = occupancyTrend.find(o => o.isCurrent) || occupancyTrend[occupancyTrend.length - 1] || { 
            M1: 0, M2: 0, M1_pure: 0, M1_clean: 0, M2_pure: 0, M2_clean: 0, name: '' 
        };

        // --- ZREALIZOVANÉ / PROBĚHLÉ REZERVACE ---
        const now = new Date();
        const pastPaidBookings = paidBookings.filter(b => {
            try {
                const bookingDateTime = parseLocalDate(b.date, b.time);
                return bookingDateTime <= now;
            } catch (e) {
                return parseLocalDate(b.date) <= now;
            }
        });

        // Pomocná funkce pro identifikaci rezervací Evy (admin)
        const isEvaBooking = (b: Booking) => {
            const uid = (b.bookedByUserId || '').toLowerCase();
            const name = (b.bookedByName || '').trim().toLowerCase();
            return uid === 'admin' || uid === 'eva' || name === 'eva' || name.startsWith('eva ') || name === 'eva guryčová';
        };

        const realizedBookingsCount = pastPaidBookings.length;
        const realizedBookingsValue = pastPaidBookings.reduce((sum, b) => {
            const isEva = isEvaBooking(b);
            return sum + (isEva ? 0 : (b.price || 0));
        }, 0);

        // Hodnota pronajatých místností pro Evu vypočtená dle standardního ceníku
        const evaPastBookings = pastPaidBookings.filter(isEvaBooking);
        const evaSavedCount = evaPastBookings.length;
        const evaSavedValue = evaPastBookings.reduce((sum, b) => {
            const standardPrice = calculateRentalPrice('guest', b.durationMinutes || 60, (b.room || 1) as 1 | 2, b.createdAt);
            return sum + standardPrice;
        }, 0);

        // Celková hodnota všech potvrzených rezervací Evy (včetně budoucích)
        const evaAllConfirmedBookings = confirmedBookings.filter(isEvaBooking);
        const evaAllSavedValue = evaAllConfirmedBookings.reduce((sum, b) => {
            const standardPrice = calculateRentalPrice('guest', b.durationMinutes || 60, (b.room || 1) as 1 | 2, b.createdAt);
            return sum + standardPrice;
        }, 0);

        // 9. KDO DĚLÁ NEJVÍC STOREN – rozpad dle měsíců i celkově, s počtem a FINANČNÍ HODNOTOU v Kč.
        interface StornoPractitionerDetail {
            name: string;
            stornoCount: number;
            stornoValue: number;
            paidCount: number;
            paidValue: number;
            totalCount: number;
            rate: number;
            bookings: Array<{
                id: string;
                date: string;
                time: string;
                room: 1 | 2;
                price: number;
                reason?: string;
                cancelledAt?: string;
            }>;
        }

        interface MonthlyStornoReport {
            key: string;
            label: string;
            isCurrent: boolean;
            totalStornoCount: number;
            totalStornoValue: number;
            practitioners: StornoPractitionerDetail[];
        }

        const computeStornoReportForFilter = (key: string, label: string, isCurrent: boolean, filterFn: (b: Booking) => boolean): MonthlyStornoReport => {
            const pMap: Record<string, {
                paidCount: number;
                paidValue: number;
                stornoCount: number;
                stornoValue: number;
                bookings: any[];
            }> = {};

            paidBookings.filter(filterFn).forEach(b => {
                const n = resolvePractitionerDisplayName(b, practitioners);
                const rec = (pMap[n] ||= { paidCount: 0, paidValue: 0, stornoCount: 0, stornoValue: 0, bookings: [] });
                rec.paidCount++;
                rec.paidValue += (b.price || 0);
            });

            stornoBookings.filter(filterFn).forEach(b => {
                const n = resolvePractitionerDisplayName(b, practitioners);
                const rec = (pMap[n] ||= { paidCount: 0, paidValue: 0, stornoCount: 0, stornoValue: 0, bookings: [] });
                rec.stornoCount++;
                rec.stornoValue += (b.price || 0);
                rec.bookings.push({
                    id: b.id,
                    date: b.date,
                    time: b.time,
                    room: b.room,
                    price: b.price || 0,
                    reason: b.cancellationReason,
                    cancelledAt: b.cancelledAt
                });
            });

            let totalStornoCount = 0;
            let totalStornoValue = 0;

            const practitionersList: StornoPractitionerDetail[] = Object.entries(pMap)
                .map(([name, v]) => {
                    totalStornoCount += v.stornoCount;
                    totalStornoValue += v.stornoValue;
                    const total = v.paidCount + v.stornoCount;
                    const rate = total > 0 ? Math.round((v.stornoCount / total) * 100) : 0;
                    v.bookings.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
                    return {
                        name,
                        stornoCount: v.stornoCount,
                        stornoValue: v.stornoValue,
                        paidCount: v.paidCount,
                        paidValue: v.paidValue,
                        totalCount: total,
                        rate,
                        bookings: v.bookings
                    };
                })
                .filter(x => x.stornoCount > 0)
                .sort((a, b) => (b.stornoValue - a.stornoValue) || (b.stornoCount - a.stornoCount) || (b.rate - a.rate));

            return {
                key,
                label,
                isCurrent,
                totalStornoCount,
                totalStornoValue,
                practitioners: practitionersList
            };
        };

        const monthlyStornoReports: MonthlyStornoReport[] = [];

        // Jednotlivé měsíce
        const sortedTrendMonths = [...trendMonths].sort((a, b) => b.getTime() - a.getTime());
        sortedTrendMonths.forEach(mDate => {
            const mm = mDate.getMonth();
            const yy = mDate.getFullYear();
            const isCurrent = mm === today.getMonth() && yy === today.getFullYear();
            const nm = mDate.toLocaleDateString('cs-CZ', { month: 'long', year: 'numeric' });
            const capName = nm.charAt(0).toUpperCase() + nm.slice(1);
            const key = `${yy}-${String(mm + 1).padStart(2, '0')}`;
            monthlyStornoReports.push(
                computeStornoReportForFilter(key, isCurrent ? `${capName} (Tento měsíc)` : capName, isCurrent, b => inMonth(parseLocalDate(b.date), mm, yy))
            );
        });

        // Celé období
        const allTimeStornoReport = computeStornoReportForFilter('all', 'Celé období (Vše)', false, () => true);
        monthlyStornoReports.unshift(allTimeStornoReport);

        const cancellationsByPractitioner = allTimeStornoReport.practitioners.map(p => ({
            name: p.name,
            storno: p.stornoCount,
            stornoValue: p.stornoValue,
            total: p.totalCount,
            rate: p.rate
        }));

        // 10. MĚSÍČNÍ PŘEHLED: REZERVACE V HODNOTĚ XYZ VS. ZREALIZOVÁNO XYZ
        // Pro každý měsíc spočítáme:
        // - totalValue: celková hodnota rezervací v daném měsíci (potvrzené/zaplacené rezervace)
        // - realizedValue: hodnota zrealizovaných (již proběhlých a zaplacených/dokončených) lekcí v daném měsíci
        // - pendingValue: zbývající hodnota lekcí k realizaci (budoucí lekce v daném měsíci)
        const monthlyRealizationData = trendMonths.map((monthDate) => {
            const mm = monthDate.getMonth();
            const yy = monthDate.getFullYear();

            const bookingsInMonth = confirmedBookings.filter(b => inMonth(parseLocalDate(b.date), mm, yy));
            const totalValue = bookingsInMonth.reduce((sum, b) => sum + (b.price || 0), 0);
            const totalCount = bookingsInMonth.length;

            const realizedInMonth = bookingsInMonth.filter(b => {
                if (!['paid', 'completed'].includes(b.status)) return false;
                try {
                    const bDateTime = parseLocalDate(b.date, b.time);
                    return bDateTime <= now;
                } catch {
                    return parseLocalDate(b.date) <= now;
                }
            });

            const realizedValue = realizedInMonth.reduce((sum, b) => sum + (b.price || 0), 0);
            const realizedCount = realizedInMonth.length;
            const pendingValue = Math.max(0, totalValue - realizedValue);
            const pendingCount = Math.max(0, totalCount - realizedCount);

            const monthName = monthDate.toLocaleDateString('cs-CZ', { month: 'long' });
            const capitalizedName = monthName.charAt(0).toUpperCase() + monthName.slice(1);
            const isCurrent = mm === today.getMonth() && yy === today.getFullYear();

            return {
                name: capitalizedName,
                monthKey: `${yy}-${String(mm + 1).padStart(2, '0')}`,
                isCurrent,
                totalValue,              // Rezervace v hodnotě (Kč)
                realizedValue,           // Zrealizováno (Kč)
                pendingValue,            // Zbývá zrealizovat (Kč)
                totalCount,              // Počet rezervací celkem
                realizedCount,           // Počet zrealizovaných
                pendingCount,            // Počet zbývajících
                realizationRate: totalValue > 0 ? Math.round((realizedValue / totalValue) * 100) : 0
            };
        });

        const currentMonthRealization = monthlyRealizationData.find(m => m.isCurrent) || monthlyRealizationData[0] || {
            name: 'Aktuální měsíc',
            totalValue: 0,
            realizedValue: 0,
            pendingValue: 0,
            totalCount: 0,
            realizedCount: 0,
            realizationRate: 0
        };

        // 11. MĚSÍČNÍ BI ANALÝZA LEKTORŮ (TRŽBY, HODINY A PODÍL NA OBSAZENOSTI)
        const sortedBIMonths = [...trendMonths].sort((a, b) => b.getTime() - a.getTime());
        const sortedPractitionersList = sortPractitioners(practitioners);

        const computeBIReportForFilter = (
            key: string,
            label: string,
            isCurrent: boolean,
            year: number,
            month: number,
            daysCount: number,
            filterFn: (b: Booking) => boolean
        ): MonthlyBIReport => {
            const monthBookings = confirmedBookings.filter(filterFn);
            
            // Provozní doba studia: 08:00 - 24:00 = 16 hodin denně per místnost. 2 místnosti (M1 a M2) = 32 hodin denně celkem.
            const totalTheoreticalCapacityHours = Math.max(1, daysCount * 32);

            // Zpracujeme jednotlivé lektory dle striktního pořadí (sortPractitioners)
            const practitionerMetricsList: PractitionerBIMetrics[] = sortedPractitionersList.map(p => {
                const pBookings = monthBookings.filter(b => {
                    if (p.id === 'guest') {
                        return b.bookedByUserId === 'guest' ||
                               normalizeName(b.bookedByName) === 'mirek' ||
                               normalizeName(b.bookedByName) === 'host' ||
                               normalizeName(b.bookedByName) === 'externista' ||
                               resolvePractitionerDisplayName(b, practitioners) === 'Host / Externista';
                    }
                    if (b.bookedByUserId) {
                        return b.bookedByUserId === p.id;
                    }
                    return resolvePractitionerDisplayName(b, practitioners) === p.name;
                });

                const realizedRevenue = pBookings
                    .filter(b => ['paid', 'completed'].includes(b.status))
                    .reduce((sum, b) => sum + (b.price || 0), 0);
                    
                const pendingRevenue = pBookings
                    .filter(b => ['awaiting_payment', 'deferred_payment'].includes(b.status))
                    .reduce((sum, b) => sum + (b.price || 0), 0);

                const totalRevenue = pBookings.reduce((sum, b) => sum + (b.price || 0), 0);

                const durationMinutes = pBookings.reduce((sum, b) => sum + (b.durationMinutes || 60), 0);
                const reservedHours = Number((durationMinutes / 60).toFixed(1));

                const room1Minutes = pBookings.filter(b => (b.room || 1) === 1).reduce((sum, b) => sum + (b.durationMinutes || 60), 0);
                const room2Minutes = pBookings.filter(b => b.room === 2).reduce((sum, b) => sum + (b.durationMinutes || 60), 0);
                const room1Hours = Number((room1Minutes / 60).toFixed(1));
                const room2Hours = Number((room2Minutes / 60).toFixed(1));

                const bookingCount = pBookings.length;
                const averagePricePerHour = reservedHours > 0 ? Math.round(totalRevenue / (durationMinutes / 60)) : 0;
                const averageDurationMinutes = bookingCount > 0 ? Math.round(durationMinutes / bookingCount) : 0;

                return {
                    practitionerId: p.id,
                    name: p.name,
                    avatarUrl: p.imageUrl,
                    role: p.title || (p.role === Role.ADMIN ? 'Administrátor' : 'Lektor'),
                    colorCode: p.colorCode,
                    isCustomPhoto: isCustomPractitionerImage(p.imageUrl),
                    realizedRevenue,
                    pendingRevenue,
                    totalRevenue,
                    revenueSharePercent: 0,
                    durationMinutes,
                    reservedHours,
                    hoursSharePercent: 0,
                    absoluteStudioOccupancyPercent: Number(((reservedHours / totalTheoreticalCapacityHours) * 100).toFixed(1)),
                    bookingCount,
                    averagePricePerHour,
                    averageDurationMinutes,
                    room1Hours,
                    room2Hours,
                    bookings: [...pBookings].sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time))
                };
            });

            // Sečteme celkové hodnoty studia za vybrané období
            const totalRealizedRevenue = practitionerMetricsList.reduce((sum, p) => sum + p.realizedRevenue, 0);
            const totalPendingRevenue = practitionerMetricsList.reduce((sum, p) => sum + p.pendingRevenue, 0);
            const totalRevenue = practitionerMetricsList.reduce((sum, p) => sum + p.totalRevenue, 0);
            const totalReservedHours = Number(practitionerMetricsList.reduce((sum, p) => sum + p.reservedHours, 0).toFixed(1));
            const totalBookingCount = practitionerMetricsList.reduce((sum, p) => sum + p.bookingCount, 0);
            const activePractitionersCount = practitionerMetricsList.filter(p => p.bookingCount > 0 || p.reservedHours > 0).length;

            const averagePricePerHour = totalReservedHours > 0 ? Math.round(totalRevenue / totalReservedHours) : 0;
            const overallStudioOccupancyPercent = Number(((totalReservedHours / totalTheoreticalCapacityHours) * 100).toFixed(1));

            // Doplníme procentuální podíly na tržbách a odpracovaných hodinách
            practitionerMetricsList.forEach(p => {
                p.revenueSharePercent = totalRevenue > 0 ? Number(((p.totalRevenue / totalRevenue) * 100).toFixed(1)) : 0;
                p.hoursSharePercent = totalReservedHours > 0 ? Number(((p.reservedHours / totalReservedHours) * 100).toFixed(1)) : 0;
            });

            return {
                key,
                label,
                year,
                month,
                isCurrent,
                daysInMonth: daysCount,
                totalTheoreticalCapacityHours,
                totalRealizedRevenue,
                totalPendingRevenue,
                totalRevenue,
                totalReservedHours,
                totalBookingCount,
                overallStudioOccupancyPercent,
                averagePricePerHour,
                activePractitionersCount,
                practitioners: practitionerMetricsList
            };
        };

        const monthlyBIReports: MonthlyBIReport[] = [];

        sortedBIMonths.forEach(mDate => {
            const mm = mDate.getMonth();
            const yy = mDate.getFullYear();
            const isCurrent = mm === today.getMonth() && yy === today.getFullYear();
            const nm = mDate.toLocaleDateString('cs-CZ', { month: 'long', year: 'numeric' });
            const capName = nm.charAt(0).toUpperCase() + nm.slice(1);
            const key = `${yy}-${String(mm + 1).padStart(2, '0')}`;
            const daysInMonth = new Date(yy, mm + 1, 0).getDate();

            monthlyBIReports.push(
                computeBIReportForFilter(
                    key,
                    isCurrent ? `${capName} (Tento měsíc)` : capName,
                    isCurrent,
                    yy,
                    mm,
                    daysInMonth,
                    b => inMonth(parseLocalDate(b.date), mm, yy)
                )
            );
        });

        // Celé období (All-time report)
        const totalAllDays = sortedBIMonths.reduce((sum, m) => sum + new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate(), 0) || 30;
        const allTimeBIReport = computeBIReportForFilter(
            'all',
            'Celé období (Vše)',
            false,
            today.getFullYear(),
            -1,
            totalAllDays,
            () => true
        );
        monthlyBIReports.unshift(allTimeBIReport);

        return {
            totalRevenue,
            realRevenue,
            pendingRevenue,
            refundedRevenue,
            totalBookings,
            chartData,
            peakHoursData,
            equipmentData,
            roomData,
            revenueTrendData,
            topPerformersData,
            cancellationLeadTimeData,
            sixDayWindowMetrics,
            cancellationRate,
            totalCancelled,
            paidEverCount,
            occupancyTrend,
            currentOccupancy,
            cancellationsByPractitioner,
            realizedBookingsCount,
            realizedBookingsValue,
            evaSavedValue,
            evaSavedCount,
            evaAllSavedValue,
            evaAllConfirmedCount: evaAllConfirmedBookings.length,
            monthlyRealizationData,
            currentMonthRealization,
            monthlyStornoReports,
            monthlyBIReports
        };
    }, [allBookings, practitioners]);

    const selectedStornoReport = useMemo(() => {
        if (!stats.monthlyStornoReports || stats.monthlyStornoReports.length === 0) return null;
        if (stornoSelectedMonth === 'current') {
            return stats.monthlyStornoReports.find(r => r.isCurrent) || stats.monthlyStornoReports[0];
        }
        return stats.monthlyStornoReports.find(r => r.key === stornoSelectedMonth) || stats.monthlyStornoReports[0];
    }, [stats.monthlyStornoReports, stornoSelectedMonth]);

    const selectedBIReport = useMemo(() => {
        if (!stats.monthlyBIReports || stats.monthlyBIReports.length === 0) return null;
        if (biSelectedMonth === 'current') {
            return stats.monthlyBIReports.find(r => r.isCurrent) || stats.monthlyBIReports[0];
        }
        return stats.monthlyBIReports.find(r => r.key === biSelectedMonth) || stats.monthlyBIReports[0];
    }, [stats.monthlyBIReports, biSelectedMonth]);

    const displayBIPractitioners = useMemo(() => {
        if (!selectedBIReport) return [];
        let list = [...selectedBIReport.practitioners];
        if (biFilterOnlyActive) {
            list = list.filter(p => p.bookingCount > 0 || p.reservedHours > 0 || p.totalRevenue > 0);
        }
        if (biSortBy === 'revenue') {
            list.sort((a, b) => {
                if (b.totalRevenue !== a.totalRevenue) return b.totalRevenue - a.totalRevenue;
                if (b.reservedHours !== a.reservedHours) return b.reservedHours - a.reservedHours;
                return a.name.localeCompare(b.name);
            });
        } else if (biSortBy === 'hours') {
            list.sort((a, b) => {
                if (b.reservedHours !== a.reservedHours) return b.reservedHours - a.reservedHours;
                if (b.totalRevenue !== a.totalRevenue) return b.totalRevenue - a.totalRevenue;
                return a.name.localeCompare(b.name);
            });
        } else if (biSortBy === 'occupancy') {
            list.sort((a, b) => {
                if (b.hoursSharePercent !== a.hoursSharePercent) return b.hoursSharePercent - a.hoursSharePercent;
                return b.totalRevenue - a.totalRevenue;
            });
        } else if (biSortBy === 'bookings') {
            list.sort((a, b) => {
                if (b.bookingCount !== a.bookingCount) return b.bookingCount - a.bookingCount;
                if (b.totalRevenue !== a.totalRevenue) return b.totalRevenue - a.totalRevenue;
                return a.name.localeCompare(b.name);
            });
        }
        return list;
    }, [selectedBIReport, biFilterOnlyActive, biSortBy]);

    // Měsíční přehled reálných online plateb přes GoPay (počet transakcí vs. obrat)
    const gopayMonthlyStats = useMemo(() => {
        const map = new Map<string, {
            key: string;
            label: string;
            txCount: number;
            grossVolume: number;
            refundCount: number;
            refundVolume: number;
            totalHours: number;
            avgPrice: number;
            excessOver50k: number;
        }>();

        const ensureMonth = (key: string) => {
            if (!map.has(key)) {
                const [yy, mm] = key.split('-').map(Number);
                const d = new Date(yy, (mm || 1) - 1, 1);
                const rawLabel = d.toLocaleDateString('cs-CZ', { month: 'long', year: 'numeric' });
                const label = rawLabel.charAt(0).toUpperCase() + rawLabel.slice(1);
                map.set(key, {
                    key,
                    label,
                    txCount: 0,
                    grossVolume: 0,
                    refundCount: 0,
                    refundVolume: 0,
                    totalHours: 0,
                    avgPrice: 0,
                    excessOver50k: 0
                });
            }
            return map.get(key)!;
        };

        allBookings.forEach(b => {
            if (isIgnoredName(b.bookedByName)) return;
            const price = Math.max(0, Number(b.price) || 0);
            if (b.paidAt && b.paymentId && price > 0) {
                const paidMonth = b.paidAt.slice(0, 7);
                if (/^\d{4}-\d{2}$/.test(paidMonth)) {
                    const rec = ensureMonth(paidMonth);
                    const baseAmt = (b.extendedAt && !b.extendedAt.startsWith(paidMonth) && b.originalPrice)
                        ? Number(b.originalPrice)
                        : price;
                    rec.txCount += 1;
                    rec.grossVolume += baseAmt;
                    rec.totalHours += (Number(b.durationMinutes) || 60) / 60;
                }
            }
            // Doplatky za prodloužení přes GoPay
            if (b.extendedAt && b.extensionPaymentId && b.originalPrice && price > Number(b.originalPrice)) {
                const extMonth = b.extendedAt.slice(0, 7);
                if (/^\d{4}-\d{2}$/.test(extMonth)) {
                    const rec = ensureMonth(extMonth);
                    rec.txCount += 1;
                    rec.grossVolume += (price - Number(b.originalPrice));
                }
            }
            // Refundace v daném měsíci
            if (b.cancelledAt && Number(b.refundAmount) > 0 && b.paymentId) {
                const refMonth = b.cancelledAt.slice(0, 7);
                if (/^\d{4}-\d{2}$/.test(refMonth)) {
                    const rec = ensureMonth(refMonth);
                    rec.refundCount += 1;
                    rec.refundVolume += Number(b.refundAmount);
                }
            }
        });

        // Placené skupinové události přes GoPay
        eventRegistrations.forEach(reg => {
            if (reg.paymentStatus === 'paid' && reg.paymentId && reg.registeredAt) {
                const ev = groupEvents.find(e => e.id === reg.eventId);
                const amt = Number(reg.ticketTypePrice ?? ev?.price ?? 0);
                if (amt > 0) {
                    const mKey = reg.registeredAt.slice(0, 7);
                    if (/^\d{4}-\d{2}$/.test(mKey)) {
                        const rec = ensureMonth(mKey);
                        rec.txCount += 1;
                        rec.grossVolume += amt;
                    }
                }
            }
        });

        const months = Array.from(map.values())
            .filter(m => m.txCount > 0)
            .map(m => ({
                ...m,
                totalHours: Number(m.totalHours.toFixed(1)),
                avgPrice: m.txCount > 0 ? Math.round(m.grossVolume / m.txCount) : 0,
                excessOver50k: Math.max(0, m.grossVolume - 50000)
            }))
            .sort((a, b) => b.key.localeCompare(a.key));

        return { months };
    }, [allBookings, eventRegistrations, groupEvents]);

    useEffect(() => {
        if (!gopaySimInitialized && gopayMonthlyStats.months.length > 0) {
            // Výchozí předvyplnění: preferujeme poslední celý měsíc (nebo nejnovější dostupný)
            const now = new Date();
            const currentKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
            const preferred = gopayMonthlyStats.months.find(m => m.key !== currentKey) || gopayMonthlyStats.months[0];
            if (preferred) {
                setGopaySimSourceMonth(preferred.key);
                setGopaySimTxCount(preferred.txCount);
                setGopaySimAvgPrice(preferred.avgPrice || 700);
                setGopaySimInitialized(true);
            }
        }
    }, [gopayMonthlyStats.months, gopaySimInitialized]);

    const applyGopayMonthToSimulator = (monthKey: string) => {
        setGopaySimSourceMonth(monthKey);
        const found = gopayMonthlyStats.months.find(m => m.key === monthKey);
        if (found) {
            setGopaySimTxCount(found.txCount);
            setGopaySimAvgPrice(found.avgPrice || 700);
        }
    };

    const applyGopayPreset = (preset: 'promo' | 'start' | 'standard') => {
        setGopaySimPreset(preset);
        if (preset === 'promo') {
            setGopaySimFreeLimit(50000);
            setGopaySimPercentFee(1.0);
            setGopaySimFixedFee(0);
            setGopaySimMonthlyBaseFee(0);
        } else if (preset === 'start') {
            setGopaySimFreeLimit(0);
            setGopaySimPercentFee(0.95);
            setGopaySimFixedFee(0);
            setGopaySimMonthlyBaseFee(80);
        } else {
            setGopaySimFreeLimit(0);
            setGopaySimPercentFee(2.2);
            setGopaySimFixedFee(3);
            setGopaySimMonthlyBaseFee(190);
        }
    };

    const gopaySimResult = useMemo(() => {
        const txCount = Math.max(0, Math.round(gopaySimTxCount || 0));
        const avgPrice = Math.max(0, Math.round(gopaySimAvgPrice || 0));
        const totalTurnover = txCount * avgPrice;
        const freeLimit = Math.max(0, gopaySimFreeLimit || 0);
        const billableTurnover = Math.max(0, totalTurnover - freeLimit);
        const billableRatio = totalTurnover > 0 ? billableTurnover / totalTurnover : 0;
        const billableTxCount = freeLimit > 0 ? Math.round(txCount * billableRatio) : txCount;

        const fixedCost = Math.round(billableTxCount * (gopaySimFixedFee || 0));
        const percentCost = Math.round(billableTurnover * ((gopaySimPercentFee || 0) / 100));
        // Pravidlo GoPay: poplatek za vedení (190 Kč / 80 Kč) se platí JEN při obratu pod 50 000 Kč
        const managementCost = totalTurnover >= 50000 || freeLimit > 0 ? 0 : Math.round(gopaySimMonthlyBaseFee || 0);
        const totalMonthlyCost = fixedCost + percentCost + managementCost;
        const effectiveRatePercent = totalTurnover > 0 ? Number(((totalMonthlyCost / totalTurnover) * 100).toFixed(2)) : 0;
        const costPerBooking = txCount > 0 ? Math.round((totalMonthlyCost / txCount) * 10) / 10 : 0;

        // Pro rychlé srovnání ukážeme i běžný tarif Start/Růst (0,95 % + 0 Kč) pro stejný objem
        const startRateCost = Math.round(totalTurnover * 0.0095) + (totalTurnover >= 50000 ? 0 : 80);
        const monthlySavingsWithBetterRate = Math.max(0, totalMonthlyCost - startRateCost);

        return {
            txCount,
            avgPrice,
            totalTurnover,
            freeLimit,
            billableTurnover,
            billableTxCount,
            fixedCost,
            percentCost,
            managementCost,
            totalMonthlyCost,
            totalYearlyCost: totalMonthlyCost * 12,
            effectiveRatePercent,
            costPerBooking,
            startRateCost,
            monthlySavingsWithBetterRate
        };
    }, [
        gopaySimTxCount,
        gopaySimAvgPrice,
        gopaySimPercentFee,
        gopaySimFixedFee,
        gopaySimMonthlyBaseFee,
        gopaySimFreeLimit
    ]);

    const handleExportBICSV = () => {
        if (!selectedBIReport) return;
        const report = selectedBIReport;
        const delimiter = ";";
        const headers = [
            "Měsíc",
            "Lektor",
            "Role",
            "Celková tržba (Kč)",
            "Zaplacená tržba (Kč)",
            "Čekající tržba (Kč)",
            "Podíl na tržbách (%)",
            "Rezervované hodiny (h)",
            "Podíl na vytížení studia (%)",
            "Podíl na celkové kapacitě (%)",
            "Počet rezervací",
            "Průměrná cena za hodinu (Kč/h)",
            "Hodiny v M1 Malá (h)",
            "Hodiny v M2 Velká (h)"
        ];
        
        const practitionersToExport = displayBIPractitioners.length > 0 ? displayBIPractitioners : report.practitioners;
        const rows = practitionersToExport.map(p => [
            `"${report.label}"`,
            `"${p.name.replace(/"/g, '""')}"`,
            `"${(p.role || '').replace(/"/g, '""')}"`,
            p.totalRevenue,
            p.realizedRevenue,
            p.pendingRevenue,
            p.revenueSharePercent.toString().replace('.', ','),
            p.reservedHours.toString().replace('.', ','),
            p.hoursSharePercent.toString().replace('.', ','),
            p.absoluteStudioOccupancyPercent.toString().replace('.', ','),
            p.bookingCount,
            p.averagePricePerHour,
            p.room1Hours.toString().replace('.', ','),
            p.room2Hours.toString().replace('.', ',')
        ]);

        // Souhrnný řádek CELKEM STUDIO
        rows.push([
            `"${report.label} - CELKEM"`,
            `"CELKEM STUDIO"`,
            `"Centrum Unity"`,
            report.totalRevenue,
            report.totalRealizedRevenue,
            report.totalPendingRevenue,
            "100,0",
            report.totalReservedHours.toString().replace('.', ','),
            "100,0",
            report.overallStudioOccupancyPercent.toString().replace('.', ','),
            report.totalBookingCount,
            report.averagePricePerHour,
            "",
            ""
        ]);

        const csvContent = "\uFEFF" + [headers.join(delimiter), ...rows.map(r => r.join(delimiter))].join("\r\n");
        const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.setAttribute("download", `unity-bi-lektori-${report.key}.csv`);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
        addToast('success', 'Export hotov', `Data pro ${report.label} byla stažena ve formátu CSV.`);
    };

    const sortedPractitionersForFilter = useMemo(() => {
        return sortPractitioners(practitioners);
    }, [practitioners]);

    const formatCzechDate = (dateStr?: string) => {
        if (!dateStr) return '—';
        const parts = dateStr.split('-');
        if (parts.length === 3) return `${parseInt(parts[2], 10)}. ${parseInt(parts[1], 10)}. ${parts[0]}`;
        return dateStr;
    };

    const formatCzechDateTime = (isoStr?: string) => {
        if (!isoStr) return '—';
        try {
            const d = new Date(isoStr);
            if (isNaN(d.getTime())) return isoStr;
            return d.toLocaleDateString('cs-CZ', { day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
        } catch {
            return isoStr;
        }
    };

    const rescheduleAuditData = useMemo(() => {
        const rawRescheduled = allBookings.filter(b => {
            if (isIgnoredName(b.bookedByName)) return false;
            return !!b.rescheduledAt || 
                (b.rescheduleCount && b.rescheduleCount > 0) || 
                (b.note && (b.note.includes('RESCHEDULE') || b.note.includes('PŘESUN')));
        });

        const items = rawRescheduled.map(b => {
            const originalDateStr = b.originalDate || b.date;
            const originalTimeStr = b.originalTime || b.time;
            const originalDateTime = parseLocalDate(originalDateStr, originalTimeStr);
            const newDateTime = parseLocalDate(b.date, b.time);

            const rescheduleTimestamp = b.rescheduledAt 
                ? new Date(b.rescheduledAt) 
                : (b as any).updatedAt 
                    ? new Date((b as any).updatedAt) 
                    : null;

            // Předstih v hodinách mezi okamžikem provedení přesunu a původním začátkem
            const leadHours = rescheduleTimestamp 
                ? (originalDateTime.getTime() - rescheduleTimestamp.getTime()) / (1000 * 60 * 60)
                : null;

            // O kolik dní byl termín posunut (kladné = do budoucna)
            const daysShifted = Math.round((newDateTime.getTime() - originalDateTime.getTime()) / (1000 * 60 * 60 * 24));

            // Zda byla rezervace následně po přesunu stornována / refundována
            const isCancelled = b.status === 'cancelled' || b.status === 'refunded';

            const isLate = leadHours !== null && leadHours < 24 && leadHours >= 0;
            const isRetroactive = leadHours !== null && leadHours < 0;
            const isSixDay = leadHours !== null && leadHours >= 24 && leadHours < 168;
            const isSafe = leadHours !== null && leadHours >= 168;

            const isSuspicious = isCancelled && !(b.cancellationReason === 'cancelled_by_admin_full_refund' || b.adminCancellationOverride);

            const practitionerDisplayName = resolvePractitionerDisplayName(b, practitioners);

            return {
                booking: b,
                id: b.id,
                practitionerName: practitionerDisplayName,
                practitionerId: b.bookedByUserId,
                originalDateStr,
                originalTimeStr,
                originalDateTime,
                newDateStr: b.date,
                newTimeStr: b.time,
                newDateTime,
                room: b.room,
                price: b.price || 0,
                status: b.status,
                rescheduledAt: b.rescheduledAt,
                rescheduleTimestamp,
                rescheduledBy: b.rescheduledBy || (b.note?.includes('LEKTOR') ? 'practitioner' : 'admin'),
                rescheduleCount: b.rescheduleCount || 1,
                rescheduleReason: b.rescheduleReason || (b.note?.match(/RESCHEDULE: (.*)/)?.[1]),
                leadHours,
                daysShifted,
                isCancelled,
                isLate,
                isRetroactive,
                isSixDay,
                isSafe,
                isSuspicious,
                cancelledAt: b.cancelledAt,
                cancellationReason: b.cancellationReason,
                refundAmount: b.refundAmount,
                cancellationFee: b.cancellationFee,
            };
        }).sort((a, b) => {
            const tA = a.rescheduleTimestamp ? a.rescheduleTimestamp.getTime() : 0;
            const tB = b.rescheduleTimestamp ? b.rescheduleTimestamp.getTime() : 0;
            return tB - tA;
        });

        const totalCount = items.length;
        const totalValue = items.reduce((sum, it) => sum + it.price, 0);
        const suspiciousCount = items.filter(it => it.isSuspicious).length;
        const suspiciousValue = items.filter(it => it.isSuspicious).reduce((sum, it) => sum + it.price, 0);
        const lateCount = items.filter(it => it.isLate || it.isRetroactive).length;
        const sixDayCount = items.filter(it => it.isSixDay).length;
        const safeCount = items.filter(it => it.isSafe).length;
        const activeCount = items.filter(it => !it.isCancelled).length;

        // Souhrn per lektor
        const practitionerStatsMap = new Map<string, {
            name: string;
            total: number;
            late: number;
            suspicious: number;
            totalValue: number;
        }>();

        items.forEach(it => {
            const key = it.practitionerName;
            if (!practitionerStatsMap.has(key)) {
                practitionerStatsMap.set(key, {
                    name: key,
                    total: 0,
                    late: 0,
                    suspicious: 0,
                    totalValue: 0
                });
            }
            const s = practitionerStatsMap.get(key)!;
            s.total += 1;
            if (it.isLate || it.isRetroactive) s.late += 1;
            if (it.isSuspicious) s.suspicious += 1;
            s.totalValue += it.price;
        });

        const practitionerSummary = Array.from(practitionerStatsMap.values()).sort((a, b) => b.total - a.total);

        return {
            items,
            totalCount,
            totalValue,
            suspiciousCount,
            suspiciousValue,
            lateCount,
            sixDayCount,
            safeCount,
            activeCount,
            practitionerSummary
        };
    }, [allBookings, practitioners]);

    const filteredRescheduleItems = useMemo(() => {
        let list = rescheduleAuditData.items;

        if (rescheduleFilterType === 'suspicious') {
            list = list.filter(it => it.isSuspicious);
        } else if (rescheduleFilterType === 'late') {
            list = list.filter(it => it.isLate || it.isRetroactive);
        } else if (rescheduleFilterType === 'sixDay') {
            list = list.filter(it => it.isSixDay);
        } else if (rescheduleFilterType === 'safe') {
            list = list.filter(it => it.isSafe);
        } else if (rescheduleFilterType === 'active') {
            list = list.filter(it => !it.isCancelled);
        }

        if (reschedulePractitionerFilter !== 'all') {
            list = list.filter(it => it.practitionerName === reschedulePractitionerFilter || it.practitionerId === reschedulePractitionerFilter);
        }

        if (rescheduleSearch.trim()) {
            const q = normalizeName(rescheduleSearch);
            list = list.filter(it => {
                return normalizeName(it.practitionerName).includes(q) ||
                    normalizeName(it.originalDateStr).includes(q) ||
                    normalizeName(it.newDateStr).includes(q) ||
                    normalizeName(it.rescheduleReason).includes(q) ||
                    normalizeName(it.booking.clientName).includes(q);
            });
        }

        return list;
    }, [rescheduleAuditData, rescheduleFilterType, reschedulePractitionerFilter, rescheduleSearch]);

    const stornoAuditData = useMemo(() => {
        const now = new Date();
        const currentMonthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

        // Pořadí lektorů striktně dle AGENTS.md (sortPractitioners)
        const sortedPracts = sortPractitioners(practitioners);
        const practitionerRankMap = new Map<string, number>();
        sortedPracts.forEach((p, idx) => {
            practitionerRankMap.set(p.name, idx);
            if (p.id === 'guest') {
                practitionerRankMap.set('Host / Externista', idx);
            }
        });

        const rawCancelled = allBookings.filter(b => {
            if (isIgnoredName(b.bookedByName)) return false;
            return b.status === 'cancelled' || b.status === 'refunded';
        });

        type StornoTierCategory = 'zero' | 'half' | 'full' | 'admin' | 'review' | 'expired';

        const allItems = rawCancelled.map(b => {
            const price = Math.max(0, Number(b.price) || 0);
            const isAdminCancel = !!(
                b.adminCancellationOverride ||
                b.cancellationReason === 'cancelled_by_admin_full_refund' ||
                b.cancelledBy === 'admin'
            );
            const isUnpaidExpired = (
                ((b.cancellationReason === 'payment_expired' || b.cancellationReason === 'payment_cancelled') && !b.paidAt) ||
                (b.paymentMethod === 'online' && !b.paidAt && !b.paymentId && b.refundAmount === undefined && b.cancellationFee === undefined && b.status === 'cancelled' && !isAdminCancel)
            );

            const cancelledAtIso = b.cancelledAt || (b as any).updatedAt || b.createdAt || (b.date ? `${b.date}T00:00:00` : undefined);
            const cancelledDateObj = cancelledAtIso ? new Date(cancelledAtIso) : null;
            const validCancelledDate = cancelledDateObj && !isNaN(cancelledDateObj.getTime()) ? cancelledDateObj : null;

            const lessonStart = parseLocalDate(b.date, b.time);
            const leadHours = validCancelledDate
                ? (lessonStart.getTime() - validCancelledDate.getTime()) / (1000 * 60 * 60)
                : null;

            const monthKey = validCancelledDate
                ? `${validCancelledDate.getFullYear()}-${String(validCancelledDate.getMonth() + 1).padStart(2, '0')}`
                : (b.date ? b.date.slice(0, 7) : currentMonthKey);

            let feeAmount = 0;
            let refundAmount = 0;
            let feePercent = 0;
            let tierCategory: StornoTierCategory = 'zero';
            let isAnomaly = false;
            let isRetroactiveEstimate = false;

            if (isUnpaidExpired) {
                tierCategory = 'expired';
                feeAmount = 0;
                refundAmount = 0;
                feePercent = 0;
            } else if (isAdminCancel) {
                tierCategory = 'admin';
                feeAmount = b.cancellationFee !== undefined ? Math.max(0, Number(b.cancellationFee) || 0) : 0;
                refundAmount = b.refundAmount !== undefined ? Math.max(0, Number(b.refundAmount) || 0) : price;
                feePercent = 0;
            } else if (b.cancellationFee !== undefined || b.refundAmount !== undefined) {
                feeAmount = Math.max(0, Number(b.cancellationFee ?? 0));
                refundAmount = b.refundAmount !== undefined
                    ? Math.max(0, Number(b.refundAmount) || 0)
                    : Math.max(0, price - feeAmount);

                if (price > 0 && feeAmount === 0 && refundAmount === 0) {
                    tierCategory = 'review';
                    isAnomaly = true;
                    feePercent = 0;
                } else if (feeAmount === 0) {
                    tierCategory = 'zero';
                    feePercent = 0;
                } else if (refundAmount > 0 && feeAmount < price) {
                    tierCategory = 'half';
                    feePercent = price > 0 ? Math.round((feeAmount / price) * 100) : 50;
                } else {
                    tierCategory = 'full';
                    feePercent = 100;
                }
            } else if (b.status === 'refunded' || b.cancellationReason === 'cancelled_by_guest_refunded') {
                tierCategory = 'zero';
                feeAmount = 0;
                refundAmount = price;
                feePercent = 0;
            } else if (price === 0) {
                tierCategory = 'zero';
                feeAmount = 0;
                refundAmount = 0;
                feePercent = 0;
            } else {
                isRetroactiveEstimate = true;
                const policy = calculateCancellationPolicy(
                    b.date,
                    b.time,
                    price,
                    validCancelledDate || new Date(),
                    false
                );
                feeAmount = policy.feeAmount;
                refundAmount = policy.refundAmount;
                feePercent = policy.feePercentage;
                tierCategory = policy.tier === 'full_refund' ? 'zero' : policy.tier === 'half_fee' ? 'half' : 'full';
            }

            const isManualPending = !!(b.manualRefundRequired && !b.manualRefundSettled);
            const practitionerName = resolvePractitionerDisplayName(b, practitioners);

            return {
                booking: b,
                id: b.id,
                practitionerName,
                practitionerId: b.bookedByUserId,
                monthKey,
                cancelledAtIso,
                cancelledTimestamp: validCancelledDate ? validCancelledDate.getTime() : 0,
                leadHours,
                price,
                feeAmount,
                refundAmount,
                feePercent,
                tierCategory,
                isUnpaidExpired,
                isAdminCancel,
                isManualPending,
                isAnomaly,
                isRetroactiveEstimate,
                needsReview: isAnomaly || isManualPending,
                wasRescheduledBeforeCancel: !!(b.rescheduledAt || (b.rescheduleCount && b.rescheduleCount > 0))
            };
        }).sort((a, b) => b.cancelledTimestamp - a.cancelledTimestamp);

        // Dostupné měsíce pro výběr (od nejnovějšího)
        const monthKeysSet = new Set<string>([currentMonthKey]);
        allItems.forEach(it => {
            if (it.monthKey && /^\d{4}-\d{2}$/.test(it.monthKey)) {
                monthKeysSet.add(it.monthKey);
            }
        });

        const monthOptions = Array.from(monthKeysSet)
            .sort((a, b) => b.localeCompare(a))
            .map(key => {
                const [yy, mm] = key.split('-').map(Number);
                const d = new Date(yy, (mm || 1) - 1, 1);
                const rawLabel = d.toLocaleDateString('cs-CZ', { month: 'long', year: 'numeric' });
                const cap = rawLabel.charAt(0).toUpperCase() + rawLabel.slice(1);
                return {
                    key,
                    label: key === currentMonthKey ? `${cap} (Tento měsíc)` : cap,
                    isCurrent: key === currentMonthKey
                };
            });

        const resolvedMonthKey = stornoAuditMonth === 'current' ? currentMonthKey : stornoAuditMonth;
        const selectedMonthLabel = resolvedMonthKey === 'all'
            ? 'Celé období (Vše)'
            : (monthOptions.find(m => m.key === resolvedMonthKey)?.label || resolvedMonthKey);

        const monthItems = resolvedMonthKey === 'all'
            ? allItems
            : allItems.filter(it => it.monthKey === resolvedMonthKey);

        const paidMonthItems = monthItems.filter(it => !it.isUnpaidExpired);
        const expiredMonthItems = monthItems.filter(it => it.isUnpaidExpired);

        const zeroItems = paidMonthItems.filter(it => it.tierCategory === 'zero');
        const halfItems = paidMonthItems.filter(it => it.tierCategory === 'half');
        const fullItems = paidMonthItems.filter(it => it.tierCategory === 'full');
        const adminItems = paidMonthItems.filter(it => it.tierCategory === 'admin');
        const reviewItems = paidMonthItems.filter(it => it.needsReview);

        const zeroCount = zeroItems.length;
        const zeroRefundTotal = zeroItems.reduce((s, it) => s + it.refundAmount, 0);
        const halfCount = halfItems.length;
        const halfFeeTotal = halfItems.reduce((s, it) => s + it.feeAmount, 0);
        const halfRefundTotal = halfItems.reduce((s, it) => s + it.refundAmount, 0);
        const fullCount = fullItems.length;
        const fullFeeTotal = fullItems.reduce((s, it) => s + it.feeAmount, 0);
        const adminCount = adminItems.length;
        const adminRefundTotal = adminItems.reduce((s, it) => s + it.refundAmount, 0);
        const reviewCount = reviewItems.length;
        const expiredCount = expiredMonthItems.length;

        const totalPaidCount = paidMonthItems.length;
        const totalOriginalValue = paidMonthItems.reduce((s, it) => s + it.price, 0);
        const totalStudioKept = paidMonthItems.reduce((s, it) => s + it.feeAmount, 0);
        const totalRefunded = paidMonthItems.reduce((s, it) => s + it.refundAmount, 0);

        // Rozpad per lektor (striktně řazený dle sortPractitioners)
        const pMap = new Map<string, {
            name: string;
            total: number;
            zero: number;
            half: number;
            full: number;
            admin: number;
            review: number;
            totalFee: number;
            totalRefunded: number;
        }>();

        paidMonthItems.forEach(it => {
            if (!pMap.has(it.practitionerName)) {
                pMap.set(it.practitionerName, {
                    name: it.practitionerName,
                    total: 0,
                    zero: 0,
                    half: 0,
                    full: 0,
                    admin: 0,
                    review: 0,
                    totalFee: 0,
                    totalRefunded: 0
                });
            }
            const rec = pMap.get(it.practitionerName)!;
            rec.total += 1;
            if (it.tierCategory === 'zero') rec.zero += 1;
            if (it.tierCategory === 'half') rec.half += 1;
            if (it.tierCategory === 'full') rec.full += 1;
            if (it.tierCategory === 'admin') rec.admin += 1;
            if (it.needsReview) rec.review += 1;
            rec.totalFee += it.feeAmount;
            rec.totalRefunded += it.refundAmount;
        });

        const practitionerSummary = Array.from(pMap.values()).sort((a, b) => {
            const rankA = practitionerRankMap.has(a.name) ? practitionerRankMap.get(a.name)! : 9999;
            const rankB = practitionerRankMap.has(b.name) ? practitionerRankMap.get(b.name)! : 9999;
            if (rankA !== rankB) return rankA - rankB;
            return a.name.localeCompare(b.name, 'cs');
        });

        return {
            monthOptions,
            resolvedMonthKey,
            selectedMonthLabel,
            monthItems,
            zeroCount,
            zeroRefundTotal,
            halfCount,
            halfFeeTotal,
            halfRefundTotal,
            fullCount,
            fullFeeTotal,
            adminCount,
            adminRefundTotal,
            reviewCount,
            expiredCount,
            totalPaidCount,
            totalOriginalValue,
            totalStudioKept,
            totalRefunded,
            practitionerSummary
        };
    }, [allBookings, practitioners, stornoAuditMonth]);

    const filteredStornoAuditItems = useMemo(() => {
        let list = stornoAuditIncludeExpired
            ? stornoAuditData.monthItems
            : stornoAuditData.monthItems.filter(it => !it.isUnpaidExpired);

        if (stornoAuditFilterType === 'zero') {
            list = list.filter(it => it.tierCategory === 'zero');
        } else if (stornoAuditFilterType === 'half') {
            list = list.filter(it => it.tierCategory === 'half');
        } else if (stornoAuditFilterType === 'full') {
            list = list.filter(it => it.tierCategory === 'full');
        } else if (stornoAuditFilterType === 'admin') {
            list = list.filter(it => it.tierCategory === 'admin');
        } else if (stornoAuditFilterType === 'review') {
            list = list.filter(it => it.needsReview);
        }

        if (stornoAuditPractitionerFilter !== 'all') {
            list = list.filter(it =>
                it.practitionerName === stornoAuditPractitionerFilter ||
                it.practitionerId === stornoAuditPractitionerFilter
            );
        }

        if (stornoAuditSearch.trim()) {
            const q = normalizeName(stornoAuditSearch);
            list = list.filter(it =>
                normalizeName(it.practitionerName).includes(q) ||
                normalizeName(it.booking.date).includes(q) ||
                normalizeName(it.booking.clientName).includes(q) ||
                normalizeName(it.booking.cancellationReason).includes(q) ||
                normalizeName(it.id).includes(q)
            );
        }

        return list;
    }, [
        stornoAuditData,
        stornoAuditIncludeExpired,
        stornoAuditFilterType,
        stornoAuditPractitionerFilter,
        stornoAuditSearch
    ]);

    const handleExportStornoAuditCSV = () => {
        const delimiter = ';';
        const headers = [
            'Lektor',
            'Datum lekce',
            'Čas',
            'Místnost',
            'Kdy zrušeno',
            'Předstih (h)',
            'Pásmo storna',
            'Poplatek (%)',
            'Původní cena (Kč)',
            'Poplatek studia (Kč)',
            'Vráceno lektorovi (Kč)',
            'Důvod / Poznámka',
            'ID rezervace'
        ];
        const tierLabels: Record<string, string> = {
            zero: '0 % poplatek (100 % vráceno)',
            half: '50 % poplatek (24h–7 dní)',
            full: '100 % poplatek (< 24h)',
            admin: 'Zrušeno správcem (0 % poplatek)',
            review: 'Ke kontrole (0 Kč poplatek i vratka)',
            expired: 'Nedokončená platba (vypršela)'
        };
        const rows = filteredStornoAuditItems.map(it => [
            `"${(it.practitionerName || '').replace(/"/g, '""')}"`,
            it.booking.date,
            it.booking.time,
            it.booking.room === 1 ? 'M1 (Malá)' : 'M2 (Velká)',
            `"${formatCzechDateTime(it.cancelledAtIso)}"`,
            it.leadHours !== null ? Math.round(it.leadHours * 10) / 10 : '',
            `"${tierLabels[it.tierCategory] || it.tierCategory}"`,
            it.feePercent,
            it.price,
            it.feeAmount,
            it.refundAmount,
            `"${(it.booking.cancellationReason || it.booking.note || '').replace(/"/g, '""')}"`,
            it.id
        ]);
        const csvContent = "\uFEFF" + [headers.join(delimiter), ...rows.map(r => r.join(delimiter))].join("\r\n");
        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.setAttribute('download', `unity-audit-storna-${stornoAuditData.resolvedMonthKey}.csv`);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
        addToast('success', 'Export hotov', `Audit storna (${stornoAuditData.selectedMonthLabel}) byl stažen do CSV.`);
    };

    // === ÚČETNÍ DOKLADY PRO ÚČETNÍ (CU-... / OD-...) ===
    const allAccountingEntries = useMemo(() => {
        return buildAccountingReceiptLedger({
            bookings: allBookings,
            eventRegistrations,
            groupEvents,
            isIgnoredName,
        });
    }, [allBookings, eventRegistrations, groupEvents]);

    const accountingLedgerData = useMemo(() => {
        const currentMonthKey = getCzechMonthKey(new Date().toISOString());
        const monthSet = new Set<string>();
        allAccountingEntries.forEach(entry => {
            if (/^\d{4}-\d{2}$/.test(entry.monthKey)) {
                monthSet.add(entry.monthKey);
            }
        });
        monthSet.add(currentMonthKey);

        const sortedMonths = Array.from(monthSet).sort((a, b) => b.localeCompare(a));
        const monthOptions = sortedMonths.map(key => ({
            key,
            label: formatCzechMonthLabel(key),
            isCurrent: key === currentMonthKey,
        }));

        let resolvedMonthKey = receiptMonth;
        if (receiptMonth === 'current') {
            const currentHasEntries = allAccountingEntries.some(e => e.monthKey === currentMonthKey);
            if (currentHasEntries) {
                resolvedMonthKey = currentMonthKey;
            } else {
                const latestWithEntries = sortedMonths.find(m => allAccountingEntries.some(e => e.monthKey === m));
                resolvedMonthKey = latestWithEntries || currentMonthKey;
            }
        }

        const selectedMonthLabel = resolvedMonthKey === 'all'
            ? 'Celé období (Vše)'
            : formatCzechMonthLabel(resolvedMonthKey);

        const monthEntries = resolvedMonthKey === 'all'
            ? allAccountingEntries
            : allAccountingEntries.filter(e => e.monthKey === resolvedMonthKey);

        let filtered = monthEntries;
        if (receiptCategoryFilter === 'income') {
            filtered = filtered.filter(e => !e.isRefund);
        } else if (receiptCategoryFilter === 'booking') {
            filtered = filtered.filter(e => e.category === 'booking');
        } else if (receiptCategoryFilter === 'extension') {
            filtered = filtered.filter(e => e.category === 'extension');
        } else if (receiptCategoryFilter === 'event') {
            filtered = filtered.filter(e => e.category === 'event');
        } else if (receiptCategoryFilter === 'refunds') {
            filtered = filtered.filter(e => e.isRefund);
        }

        if (receiptMethodFilter === 'gopay') {
            filtered = filtered.filter(e => e.paymentMethodLabel.includes('GoPay') || !!e.paymentId);
        } else if (receiptMethodFilter === 'other') {
            filtered = filtered.filter(e => !e.paymentMethodLabel.includes('GoPay') && !e.paymentId);
        }

        if (receiptSearch.trim()) {
            const q = normalizeName(receiptSearch);
            filtered = filtered.filter(e =>
                normalizeName(e.receiptNumber).includes(q) ||
                normalizeName(e.payerName).includes(q) ||
                normalizeName(e.payerEmail).includes(q) ||
                normalizeName(e.subjectDescription).includes(q) ||
                normalizeName(e.paymentId).includes(q) ||
                normalizeName(e.issuedDateTimeCz).includes(q) ||
                normalizeName(e.serviceDateCz).includes(q)
            );
        }

        let incomeCount = 0;
        let incomeTotal = 0;
        let refundCount = 0;
        let refundTotal = 0;
        let gopayNetTotal = 0;
        let otherNetTotal = 0;
        let bookingCount = 0;
        let extensionCount = 0;
        let eventCount = 0;

        monthEntries.forEach(e => {
            if (e.isRefund) {
                refundCount += 1;
                refundTotal += Math.abs(e.amountCzk);
            } else {
                incomeCount += 1;
                incomeTotal += e.amountCzk;
            }
            if (e.category === 'booking') bookingCount += 1;
            if (e.category === 'extension') extensionCount += 1;
            if (e.category === 'event') eventCount += 1;

            if (e.paymentMethodLabel.includes('GoPay') || !!e.paymentId) {
                gopayNetTotal += e.amountCzk;
            } else {
                otherNetTotal += e.amountCzk;
            }
        });

        const netTotal = incomeTotal - refundTotal;
        const filteredIncomeTotal = filtered.filter(e => !e.isRefund).reduce((acc, e) => acc + e.amountCzk, 0);
        const filteredRefundTotal = filtered.filter(e => e.isRefund).reduce((acc, e) => acc + Math.abs(e.amountCzk), 0);
        const filteredNetTotal = filteredIncomeTotal - filteredRefundTotal;

        return {
            monthOptions,
            resolvedMonthKey,
            selectedMonthLabel,
            monthEntries,
            filteredEntries: filtered,
            incomeCount,
            incomeTotal,
            refundCount,
            refundTotal,
            netTotal,
            gopayNetTotal,
            otherNetTotal,
            bookingCount,
            extensionCount,
            eventCount,
            filteredIncomeTotal,
            filteredRefundTotal,
            filteredNetTotal,
        };
    }, [allAccountingEntries, receiptMonth, receiptCategoryFilter, receiptMethodFilter, receiptSearch]);

    const handleExportReceiptsCSV = () => {
        const list = accountingLedgerData.filteredEntries;
        if (list.length === 0) {
            addToast('info', 'Žádné doklady', 'Pro zvolený filtr nejsou k dispozici žádné účetní doklady k exportu.');
            return;
        }
        const delimiter = ';';
        const esc = (v: string | number | undefined) => `"${String(v ?? '').replace(/"/g, '""')}"`;

        const headers = [
            'Číslo dokladu',
            'Typ dokladu',
            'Kategorie',
            'Datum a čas úhrady / vystavení',
            'Datum lekce / akce',
            'Odběratel (plátce)',
            'E-mail plátce',
            'Předmět plnění',
            'Způsob úhrady',
            'ID transakce (GoPay)',
            'Částka (Kč)',
            'Daňový režim',
            'Poznámka',
            'Interní ID',
        ];

        const rows = list.map(e => [
            esc(e.receiptNumber),
            esc(e.docTypeLabel),
            esc(e.categoryLabel),
            esc(e.issuedDateTimeCz),
            esc(e.serviceDateCz),
            esc(e.payerName),
            esc(e.payerEmail),
            esc(e.subjectDescription),
            esc(e.paymentMethodLabel),
            esc(e.paymentId),
            e.amountCzk,
            esc('Neplátce DPH'),
            esc(e.note || ''),
            esc(e.sourceId),
        ]);

        rows.push([]);
        rows.push([
            esc('SOUHRN ZA OBDOBÍ'),
            esc(accountingLedgerData.selectedMonthLabel),
            esc(`${SUPPLIER_INFO.name} (IČO ${SUPPLIER_INFO.ico})`),
            esc('Neplátce DPH'),
            esc(''),
            esc('Příjmy celkem'),
            esc(''),
            esc(''),
            esc(''),
            esc(''),
            accountingLedgerData.filteredIncomeTotal,
            esc('Kč'),
            esc(''),
            esc(''),
        ]);
        rows.push([
            esc('VRATKY / DOBROPISY CELKEM'),
            esc(accountingLedgerData.selectedMonthLabel),
            esc(''),
            esc(''),
            esc(''),
            esc(''),
            esc(''),
            esc(''),
            esc(''),
            esc(''),
            -accountingLedgerData.filteredRefundTotal,
            esc('Kč'),
            esc(''),
            esc(''),
        ]);
        rows.push([
            esc('ČISTÝ OBRAT CELKEM'),
            esc(accountingLedgerData.selectedMonthLabel),
            esc(''),
            esc(''),
            esc(''),
            esc(''),
            esc(''),
            esc(''),
            esc(''),
            esc(''),
            accountingLedgerData.filteredNetTotal,
            esc('Kč'),
            esc(''),
            esc(''),
        ]);

        const csvContent = '\uFEFF' + [headers.join(delimiter), ...rows.map(r => r.join(delimiter))].join('\r\n');
        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.setAttribute('download', `unity-doklady-ucetni-${accountingLedgerData.resolvedMonthKey}.csv`);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
        addToast('success', 'CSV pro účetní staženo', `Export dokladů za ${accountingLedgerData.selectedMonthLabel} (${list.length} položek) byl uložen.`);
    };

    // Feed poslední aktivity: nové rezervace (dle createdAt) a zrušení (dle cancelledAt)
    // Poslední aktivita seskupená podle lektora – jeden řádek na rezervaci (ne na akci),
    // aby se admin vyznal, i když 20 lektorů nadělá spoustu rezervací a zrušení.
    const lastActivityAt = (b: Booking) => Math.max(
        b.createdAt ? new Date(b.createdAt).getTime() : 0,
        b.paymentRequestedAt ? new Date(b.paymentRequestedAt).getTime() : 0,
        b.reminderSentAt ? new Date(b.reminderSentAt).getTime() : 0,
        b.cancelledAt ? new Date(b.cancelledAt).getTime() : 0,
    );
    const activityByPractitioner = useMemo(() => {
        const groups: Record<string, { name: string; bookings: Booking[]; lastAt: number }> = {};
        allBookings.forEach(b => {
            if (isIgnoredName(b.bookedByName)) return; // skryjeme testovací jména
            if (!b.createdAt && !b.cancelledAt) return;
            const displayName = resolvePractitionerDisplayName(b, practitioners);
            const key = b.bookedByUserId === 'guest' || normalizeName(b.bookedByName) === 'mirek' ? 'guest' : (b.bookedByUserId || displayName || 'unknown');
            if (!groups[key]) groups[key] = { name: displayName, bookings: [], lastAt: 0 };
            groups[key].bookings.push(b);
            const t = lastActivityAt(b);
            if (t > groups[key].lastAt) groups[key].lastAt = t;
        });
        return Object.entries(groups).map(([key, g]) => ({
            key,
            name: g.name,
            lastAt: g.lastAt,
            bookings: g.bookings.sort((a, b) => lastActivityAt(b) - lastActivityAt(a)).slice(0, 25),
            counts: {
                total: g.bookings.length,
                cancelled: g.bookings.filter(x => x.status === 'cancelled' || x.status === 'refunded').length,
                awaiting: g.bookings.filter(x => x.status === 'awaiting_payment' || x.status === 'deferred_payment').length,
                paid: g.bookings.filter(x => x.status === 'paid').length,
            },
        })).sort((a, b) => b.lastAt - a.lastAt);
    }, [allBookings, practitioners]);

    const statusBadge = (status?: string): [string, string] => {
        const map: Record<string, [string, string]> = {
            paid: ['Zaplaceno', 'bg-emerald-100 text-emerald-700'],
            awaiting_payment: ['Čeká na platbu', 'bg-amber-100 text-amber-700'],
            deferred_payment: ['Čeká na platbu', 'bg-amber-100 text-amber-700'],
            payment_review: ['Ke kontrole', 'bg-red-100 text-red-700'],
            refunded: ['Refundováno', 'bg-sky-100 text-sky-700'],
            cancelled: ['Zrušeno', 'bg-stone-200 text-stone-500'],
            completed: ['Dokončeno', 'bg-stone-100 text-stone-600'],
            created: ['Nová', 'bg-stone-100 text-stone-600'],
        };
        return map[status as string] || [status || '', 'bg-stone-100 text-stone-500'];
    };
    const fmtDateTime = (iso?: string) => iso ? new Date(iso).toLocaleString('cs-CZ', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
    
    // Chronologicky seřazené skupinové události od nejbližších (prvních) po nejzazší (poslední)
    const sortedGroupEvents = useMemo(() => sortGroupEvents(groupEvents), [groupEvents]);

    // Čitelný důvod zrušení – aby admin poznal, PROČ termín padl (nezaplaceno vs. zrušeno člověkem vs. refundace)
    const cancelReasonInfo = (b: Booking): [string, string] | null => {
        if (b.status !== 'cancelled' && b.status !== 'refunded') return null;
        const map: Record<string, [string, string]> = {
            payment_expired: ['nezaplaceno včas', 'bg-amber-100 text-amber-700'],
            payment_cancelled: ['platba zrušena v bráně', 'bg-orange-100 text-orange-700'],
            payment_failed: ['platba selhala', 'bg-red-100 text-red-700'],
            cancelled_by_guest: ['zrušil klient', 'bg-stone-200 text-stone-600'],
            cancelled_by_guest_refunded: ['zrušil klient · vráceno', 'bg-sky-100 text-sky-700'],
            cancelled_by_practitioner: ['zrušil lektor', 'bg-stone-200 text-stone-600'],
            cancelled_by_admin: ['zrušil admin', 'bg-violet-100 text-violet-700'],
            cancelled_by_admin_paid: ['zrušil admin (vráceno)', 'bg-violet-100 text-violet-700'],
            cancelled_by_admin_full_refund: ['zrušil admin · vráceno 100 %', 'bg-indigo-100 text-indigo-800 font-bold border border-indigo-200'],
            cancelled_by_admin_manual_refund: ['zrušil admin · k vrácení z banky 100 %', 'bg-amber-100 text-amber-900 font-bold border border-amber-300'],
            refunded: ['refundováno', 'bg-sky-100 text-sky-700'],
        };
        if (b.cancellationReason && map[b.cancellationReason]) return map[b.cancellationReason];
        if (b.status === 'refunded') return map.refunded;
        // Bez uloženého důvodu (starší rezervace) – odhad podle toho, zda byla platba
        return b.paymentId ? ['zrušeno (bylo zaplaceno)', 'bg-stone-200 text-stone-600'] : ['důvod neznámý', 'bg-stone-100 text-stone-400'];
    };
    const buildTimeline = (b: Booking): { label: string; at?: string; color: string }[] => {
        const ev: { label: string; at?: string; color: string }[] = [];
        if (b.createdAt) ev.push({ label: 'Vytvořeno', at: b.createdAt, color: 'bg-emerald-500' });
        if (b.paymentRequestedAt) ev.push({ label: 'Výzva k platbě', at: b.paymentRequestedAt, color: 'bg-indigo-500' });
        if (b.reminderSentAt) ev.push({ label: 'Připomínka', at: b.reminderSentAt, color: 'bg-amber-500' });
        if (b.status === 'paid' || b.status === 'completed') ev.push({ label: 'Zaplaceno', color: 'bg-emerald-600' });
        if (b.cancelledAt) {
            const isFullAdmin = b.cancellationReason === 'cancelled_by_admin_full_refund' || b.adminCancellationOverride;
            ev.push({ 
                label: isFullAdmin ? 'Zrušeno správcem (vráceno 100 %)' : (b.status === 'refunded' ? 'Zrušeno + refundace' : 'Zrušeno'), 
                at: b.cancelledAt, 
                color: isFullAdmin ? 'bg-indigo-600' : 'bg-red-500' 
            });
        }
        return ev;
    };

    // --- TEAM MANAGEMENT HANDLERS ---
    const handleToggleActive = (practitioner: Practitioner) => {
        if (window.confirm(`Opravdu chcete ${practitioner.isActive ? 'deaktivovat' : 'aktivovat'} profil lektora ${practitioner.name}?`)) {
            updatePractitioner({
                ...practitioner,
                isActive: !practitioner.isActive
            });
            addToast('success', 'Status změněn', `Profil ${practitioner.name} byl ${practitioner.isActive ? 'deaktivován' : 'aktivován'}.`);
        }
    };

    const handleOpenAddModal = () => {
        setEditingPractitionerId(null);
        setPractitionerForm({
            name: '',
            title: '',
            pin: '',
            email: '',
            role: Role.PRACTITIONER,
            category: 'Terapie 1-1',
            imageUrl: ''
        });
        setIsPractitionerModalOpen(true);
    };

    const handleDeletePractitioner = async (p: Practitioner) => {
        if (p.id === 'admin' || p.id === 'guest') {
            addToast('error', 'Chyba', 'Profil administrátora a hosta nelze smazat.');
            return;
        }
        if (!window.confirm(`Opravdu trvale smazat lektora ${p.name}? Profil bude odstraněn z databáze i všech seznamů a akci nelze vzít zpět.`)) return;
        try {
            await useStore.getState().deletePractitioner(p.id);
            addToast('success', 'Smazáno', `Lektor ${p.name} byl trvale odstraněn.`);
        } catch (e: any) {
            addToast('error', 'Chyba', e.message || 'Smazání se nezdařilo.');
        }
    };

    const handleOpenEditModal = (p: Practitioner) => {
        setEditingPractitionerId(p.id);
        setPractitionerForm({
            name: p.name,
            title: p.title,
            pin: p.pin || '',
            email: p.email || '',
            role: p.role || Role.PRACTITIONER,
            category: p.category,
            imageUrl: p.imageUrl || ''
        });
        setIsPractitionerModalOpen(true);
    };

    const handlePractitionerSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        
        if (!practitionerForm.name || !practitionerForm.pin) {
            addToast('error', 'Chyba', 'Jméno a PIN jsou povinné údaje.');
            return;
        }

        if (editingPractitionerId) {
            // EDIT EXISTING
            const existing = practitioners.find(p => p.id === editingPractitionerId);
            if (existing) {
                const updated: Practitioner = {
                    ...existing,
                    name: practitionerForm.name,
                    title: practitionerForm.title,
                    pin: practitionerForm.pin,
                    email: practitionerForm.email.trim(),
                    category: practitionerForm.category,
                    role: practitionerForm.role,
                    specialties: [practitionerForm.category],
                    imageUrl: practitionerForm.imageUrl || existing.imageUrl
                };
                updatePractitioner(updated);
                addToast('success', 'Uloženo', `Profil ${updated.name} byl upraven.`);
            }
        } else {
            // ADD NEW
            const id = practitionerForm.name.toLowerCase().replace(/ /g, '-').normalize("NFD").replace(/[\u0300-\u036f]/g, "");
            const imageUrl = practitionerForm.imageUrl || `https://images.unsplash.com/photo-${Math.random() > 0.5 ? '1544005313-94ddf0286df2' : '1500648767791-00dcc994a43e'}?auto=format&fit=crop&q=80&w=400`;

            const newP: Practitioner = {
                id,
                name: practitionerForm.name,
                title: practitionerForm.title,
                category: practitionerForm.category,
                imageUrl,
                description: 'Nový člen týmu Centra Unity.',
                rating: 5.0,
                reviewCount: 0,
                specialties: [practitionerForm.category],
                availability: [],
                services: [],
                role: practitionerForm.role,
                isActive: true,
                pin: practitionerForm.pin,
                email: practitionerForm.email.trim()
            };

            onAddPractitioner(newP);
            addToast('success', 'Lektor přidán', `Profil ${newP.name} byl úspěšně vytvořen.`);
        }

        setIsPractitionerModalOpen(false);
    };

    // --- SCHEDULE FILTERING ---
    const filteredBookings = allBookings.filter(b => {
        if (isIgnoredName(b.bookedByName)) return false; // skryjeme testovací jména
        const pName = resolvePractitionerDisplayName(b, practitioners);
        const sName = b.serviceName || '';
        const matchesSearch = pName.toLowerCase().includes(searchQuery.toLowerCase()) || 
                              (b.bookedByName || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
                              sName.toLowerCase().includes(searchQuery.toLowerCase());
        
        if (!matchesSearch) return false;

        const bookingDate = parseLocalDate(b.date);
        const today = new Date();
        today.setHours(0,0,0,0);

        if (scheduleFilter === 'today') {
            return bookingDate.getTime() === today.getTime();
        }
        if (scheduleFilter === 'upcoming') {
            return bookingDate >= today;
        }
        return true;
    }).sort((a,b) => parseLocalDate(a.date).getTime() - parseLocalDate(b.date).getTime());

    // --- FUTURE PAYMENTS LOGIC ---
    const { updateBookingStatus, token } = useStore();
    const [isProcessingPayments, setIsProcessingPayments] = useState(false);

    const dueFutureBookings = useMemo(() => {
        const today = new Date();
        return allBookings.filter(b => {
            if (b.status !== 'deferred_payment') return false;
            const bDate = parseLocalDate(b.date);
            const daysToReservation = (bDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24);
            return daysToReservation <= 120;
        });
    }, [allBookings]);

    const handleProcessFuturePayments = async () => {
        setIsProcessingPayments(true);
        let count = 0;

        for (const booking of dueFutureBookings) {
            // Výzva k platbě jde klientovi; když nemá e-mail, alespoň lektorovi, který rezervoval
            const practitionerEmail = practitioners.find(p => p.id === booking.bookedByUserId)?.email;
            const targetEmail = booking.clientEmail || practitionerEmail;
            if (!targetEmail) continue; // nemáme kam poslat - přeskočíme

            // Note: Since we use HashRouter, the URL looks like /#/pay/ID
            const emailHtml = generatePaymentRequestEmail(booking, window.location.origin);

            try {
                await fetch('/api/send-email', {
                    method: 'POST',
                    headers: { 
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${token}`
                    },
                    body: JSON.stringify({
                        to: targetEmail,
                        subject: 'Výzva k platbě rezervace - Centrum Unity',
                        html: emailHtml
                    })
                });

                await updateBookingStatus(booking.id, 'awaiting_payment'); // update status so it doesn't get processed again
                count++;
            } catch (error) {
                console.error("Failed to send payment email for booking", booking.id, error);
            }
        }

        setIsProcessingPayments(false);
        addToast('success', 'Výzvy odeslány', `Úspěšně odesláno ${count} výzev k platbě.`);
    };

    // --- MANUÁLNÍ REFUNDACE (GOPAY KÓD 330 / SELHÁNÍ AUTOMATICKÉHO VRÁCENÍ) ---
    const pendingManualRefunds = useMemo(() => {
        return allBookings.filter(b => b.manualRefundRequired && !b.manualRefundSettled);
    }, [allBookings]);

    const [settlingRefundId, setSettlingRefundId] = useState<string | null>(null);
    const handleSettleRefund = async (bookingId: string) => {
        setSettlingRefundId(bookingId);
        try {
            const res = await fetch('/api/admin/settle-refund', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify({ bookingId })
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Nepodařilo se potvrdit refundaci.');
            addToast('success', 'Refundace vyřízena', 'Manuální refundace byla úspěšně označena jako vyplacená.');
            useStore.setState((state) => ({
                bookings: state.bookings.map(b => b.id === bookingId ? { ...b, manualRefundSettled: true, manualRefundSettledAt: new Date().toISOString() } : b)
            }));
        } catch (err: any) {
            addToast('error', 'Chyba', err.message || 'Chyba při potvrzení refundace.');
        } finally {
            setSettlingRefundId(null);
        }
    };

    return (
        <div className="space-y-8 animate-in fade-in duration-500 pb-12">

            {/* Varování: aplikace neukládá data do databáze (demo/mock režim) */}
            {isDemoMode() && (
                <div className="bg-red-600 text-white p-4 rounded-xl shadow-lg flex items-start gap-3">
                    <AlertTriangle className="w-6 h-6 shrink-0 mt-0.5" />
                    <div>
                        <div className="font-bold">Pozor: data se neukládají do databáze!</div>
                        <div className="text-sm text-red-100 mt-1">
                            Aplikace běží v <strong>demo režimu</strong> – připojení k databázi (Firebase) selhalo.
                            Rezervace vytvořené teď zůstanou jen v tomto prohlížeči a po zavření nebo na jiném zařízení
                            zmizí. Zkontrolujte konfiguraci Firebase, než začnete zadávat reálné rezervace.
                        </div>
                    </div>
                </div>
            )}

            {/* Admin Header */}
            <div className="bg-indigo-900 border-b-4 border-indigo-500 text-white p-8 rounded-2xl shadow-xl flex flex-col md:flex-row justify-between items-center gap-6 relative overflow-hidden">
                <div className="absolute right-0 top-0 opacity-10 pointer-events-none translate-x-1/4 -translate-y-1/4">
                     <img src="/logo.png?v=2" alt="Background Logo" className="w-96 h-96 object-contain invert mix-blend-screen" />
                </div>
                <div className="relative z-10 flex items-center gap-6 w-full md:w-auto">
                    <div className="hidden md:flex w-20 h-20 bg-white rounded-2xl items-center justify-center shadow-md p-3 overflow-hidden">
                        <img 
                            src="/logo.png?v=2" 
                            alt="Centrum Unity Logo" 
                            className="w-full h-full object-contain" 
                        />
                        <div className="hidden w-10 h-10 border-4 border-white rounded-full"></div>
                    </div>
                    <div>
                        <div className="flex items-center gap-2 mb-2">
                            <div className="bg-indigo-700 p-1.5 rounded text-xs font-bold uppercase tracking-wider">Admin Zóna</div>
                            <span className="text-indigo-200 text-sm">v2.1 Intelligence</span>
                        </div>
                        <h1 className="text-3xl font-bold font-heading">Manažerský Panel</h1>
                        <p className="text-indigo-200 mt-1">Správa studia, týmu a business intelligence.</p>
                    </div>
                </div>
                <div className="relative z-10 flex flex-col items-end gap-4 w-full md:w-auto">
                     <button 
                        onClick={onLogout}
                        className="flex items-center gap-2 bg-indigo-800 hover:bg-indigo-700 px-4 py-2 rounded-lg text-sm font-medium transition-colors border border-indigo-700"
                    >
                        <LogOut className="w-4 h-4" /> Odhlásit se
                    </button>
                    
                    <div className="flex gap-4">
                        <div className="text-right hidden md:block">
                            <div className="text-2xl font-bold">{stats.realRevenue.toLocaleString()} Kč</div>
                            <div className="text-indigo-300 text-sm">Reálná tržba (GoPay)</div>
                        </div>
                        <div className="h-12 w-px bg-indigo-700 hidden md:block"></div>
                        <div className="text-right hidden md:block">
                            <div className="text-2xl font-bold">{stats.totalBookings}</div>
                            <div className="text-indigo-300 text-sm">Rezervací (Total: {allBookings.length})</div>
                        </div>
                    </div>
                </div>
            </div>

            {/* Navigation Tabs */}
            <div className="flex flex-wrap gap-1.5 sm:gap-2 border-b border-stone-200 pb-2">
                <button 
                    onClick={() => setActiveTab('calendar')}
                    className={`px-3.5 sm:px-5 py-2.5 font-medium text-xs sm:text-sm flex items-center gap-1.5 sm:gap-2 rounded-lg transition-colors whitespace-nowrap ${activeTab === 'calendar' ? 'bg-white text-indigo-700 border-b-2 border-indigo-600 shadow-sm' : 'text-stone-500 hover:text-stone-800 hover:bg-white/60'}`}
                >
                    <Calendar className="w-4 h-4 shrink-0" /> Master Kalendář
                </button>
                <button 
                    onClick={() => setActiveTab('analytics')}
                    className={`px-3.5 sm:px-5 py-2.5 font-medium text-xs sm:text-sm flex items-center gap-1.5 sm:gap-2 rounded-lg transition-colors whitespace-nowrap ${activeTab === 'analytics' ? 'bg-white text-indigo-700 border-b-2 border-indigo-600 shadow-sm' : 'text-stone-500 hover:text-stone-800 hover:bg-white/60'}`}
                >
                    <TrendingUp className="w-4 h-4 shrink-0" /> BI & Statistiky
                </button>
                <button 
                    onClick={() => setActiveTab('reschedules')}
                    className={`px-3.5 sm:px-5 py-2.5 font-medium text-xs sm:text-sm flex items-center gap-1.5 sm:gap-2 rounded-lg transition-colors whitespace-nowrap ${activeTab === 'reschedules' ? 'bg-white text-indigo-700 border-b-2 border-indigo-600 shadow-sm' : 'text-stone-500 hover:text-stone-800 hover:bg-white/60'}`}
                >
                    <RefreshCw className="w-4 h-4 shrink-0" /> Audit přesunů
                    {pendingManualRefunds.length > 0 ? (
                        <span className="px-1.5 py-0.5 text-xs font-bold bg-amber-500 text-white rounded-full flex items-center gap-0.5 animate-pulse">
                            ⚠️ {pendingManualRefunds.length} k vrácení
                        </span>
                    ) : rescheduleAuditData.suspiciousCount > 0 ? (
                        <span className="px-1.5 py-0.5 text-xs font-bold bg-red-100 text-red-700 rounded-full border border-red-200 flex items-center gap-0.5 animate-pulse">
                            🚨 {rescheduleAuditData.suspiciousCount}
                        </span>
                    ) : rescheduleAuditData.totalCount > 0 ? (
                        <span className="px-1.5 py-0.5 text-xs font-semibold bg-stone-100 text-stone-600 rounded-full">
                            {rescheduleAuditData.totalCount}
                        </span>
                    ) : null}
                </button>
                <button 
                    onClick={() => setActiveTab('cancellations')}
                    className={`px-3.5 sm:px-5 py-2.5 font-medium text-xs sm:text-sm flex items-center gap-1.5 sm:gap-2 rounded-lg transition-colors whitespace-nowrap ${activeTab === 'cancellations' ? 'bg-white text-indigo-700 border-b-2 border-indigo-600 shadow-sm' : 'text-stone-500 hover:text-stone-800 hover:bg-white/60'}`}
                >
                    <Percent className="w-4 h-4 shrink-0" /> Audit storna
                    {stornoAuditData.reviewCount > 0 ? (
                        <span className="px-1.5 py-0.5 text-xs font-bold bg-amber-100 text-amber-800 rounded-full border border-amber-300 flex items-center gap-0.5">
                            ⚠️ {stornoAuditData.reviewCount}
                        </span>
                    ) : stornoAuditData.totalPaidCount > 0 ? (
                        <span className="px-1.5 py-0.5 text-xs font-semibold bg-stone-100 text-stone-600 rounded-full">
                            {stornoAuditData.totalPaidCount}
                        </span>
                    ) : null}
                </button>
                <button 
                    onClick={() => setActiveTab('receipts')}
                    className={`px-3.5 sm:px-5 py-2.5 font-medium text-xs sm:text-sm flex items-center gap-1.5 sm:gap-2 rounded-lg transition-colors whitespace-nowrap ${activeTab === 'receipts' ? 'bg-white text-indigo-700 border-b-2 border-indigo-600 shadow-sm' : 'text-stone-500 hover:text-stone-800 hover:bg-white/60'}`}
                >
                    <FileText className="w-4 h-4 shrink-0" /> Doklady (Účetnictví)
                    {accountingLedgerData.monthEntries.length > 0 && (
                        <span className="px-1.5 py-0.5 text-xs font-semibold bg-emerald-100 text-emerald-800 rounded-full">
                            {accountingLedgerData.monthEntries.length}
                        </span>
                    )}
                </button>
                <button 
                    onClick={() => setActiveTab('schedule')}
                    className={`px-3.5 sm:px-5 py-2.5 font-medium text-xs sm:text-sm flex items-center gap-1.5 sm:gap-2 rounded-lg transition-colors whitespace-nowrap ${activeTab === 'schedule' ? 'bg-white text-indigo-700 border-b-2 border-indigo-600 shadow-sm' : 'text-stone-500 hover:text-stone-800 hover:bg-white/60'}`}
                >
                    <Calendar className="w-4 h-4 shrink-0" /> Master Schedule
                </button>
                <button 
                    onClick={() => setActiveTab('team')}
                    className={`px-3.5 sm:px-5 py-2.5 font-medium text-xs sm:text-sm flex items-center gap-1.5 sm:gap-2 rounded-lg transition-colors whitespace-nowrap ${activeTab === 'team' ? 'bg-white text-indigo-700 border-b-2 border-indigo-600 shadow-sm' : 'text-stone-500 hover:text-stone-800 hover:bg-white/60'}`}
                >
                    <Users className="w-4 h-4 shrink-0" /> Správa Týmu
                </button>
                <button 
                    onClick={() => setActiveTab('events')}
                    className={`px-3.5 sm:px-5 py-2.5 font-medium text-xs sm:text-sm flex items-center gap-1.5 sm:gap-2 rounded-lg transition-colors whitespace-nowrap ${activeTab === 'events' ? 'bg-white text-indigo-700 border-b-2 border-indigo-600 shadow-sm' : 'text-stone-500 hover:text-stone-800 hover:bg-white/60'}`}
                >
                    <Megaphone className="w-4 h-4 shrink-0" /> Skupinové Události
                </button>
            </div>

            {/* Upozornění na manuální refundace (GoPay kód 330) */}
            {pendingManualRefunds.length > 0 && (
                <div className="bg-amber-50 border-2 border-amber-400 rounded-2xl p-5 shadow-sm space-y-3 animate-in fade-in">
                    <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-3">
                            <span className="p-2.5 bg-amber-500 text-white rounded-xl shadow-xs shrink-0">
                                <AlertTriangle className="w-5 h-5" />
                            </span>
                            <div>
                                <h3 className="text-base font-bold text-amber-950 font-heading">
                                    {pendingManualRefunds.length === 1 ? '1 rezervace vyžaduje manuální refundaci z banky' : `${pendingManualRefunds.length} rezervace vyžadují manuální refundaci z banky`}
                                </h3>
                                <p className="text-xs text-amber-900 mt-0.5">
                                    Automatické vrácení peněz na platební kartu přes GoPay selhalo (kód 330: nedostatek zůstatku na GoPay peněžence po denním bankovním převodu). Termín v sále byl uvolněn a lektorovi je třeba zaslat částku manuálně z bankovního účtu.
                                </p>
                            </div>
                        </div>
                    </div>

                    <div className="divide-y divide-amber-200 bg-white rounded-xl border border-amber-200 overflow-hidden">
                        {pendingManualRefunds.map(b => (
                            <div key={b.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                                <div>
                                    <div className="font-bold text-stone-900 text-sm flex items-center gap-2">
                                        <span>{resolvePractitionerDisplayName(b, practitioners)}</span>
                                        <span className="text-xs font-normal text-stone-500">#{b.id.slice(-6).toUpperCase()}</span>
                                    </div>
                                    <div className="text-stone-600 mt-0.5">
                                        Termín: <strong>{formatLocalDate(b.date)} v {b.time}</strong> (Místnost {b.room === 1 ? '1 - Malá' : '2 - Velká'})
                                    </div>
                                    <div className="text-amber-900 font-medium mt-1">
                                        Částka k vyplacení z banky: <strong className="text-sm font-extrabold text-red-600">{b.refundAmount ?? (b.price / 2)} Kč</strong>
                                        {b.cancellationFee ? ` · storno poplatek studia: ${b.cancellationFee} Kč` : ''}
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    disabled={settlingRefundId === b.id}
                                    onClick={() => handleSettleRefund(b.id)}
                                    className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-lg transition-colors flex items-center justify-center gap-1.5 shadow-xs disabled:opacity-50 self-start sm:self-center shrink-0"
                                >
                                    {settlingRefundId === b.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                                    Označit jako vráceno z banky
                                </button>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            
            {/* === ANALYTICS TAB === */}
            {activeTab === 'analytics' && (
                <div className="space-y-8 animate-in slide-in-from-bottom-2 fade-in">
                    
                    {allBookings.length === 0 ? (
                        <div className="bg-white p-12 rounded-xl border border-stone-200 shadow-sm flex flex-col items-center justify-center text-center">
                            <div className="w-20 h-20 bg-stone-100 rounded-full flex items-center justify-center mb-6">
                                <Activity className="w-10 h-10 text-stone-400" />
                            </div>
                            <h3 className="text-2xl font-bold text-stone-900 mb-2">Zatím nejsou k dispozici žádná data</h3>
                            <p className="text-stone-500 max-w-md">Statistiky a grafy se začnou zobrazovat automaticky, jakmile přijdou první reálné rezervace od vašich klientů.</p>
                        </div>
                    ) : (
                        <>
                            {/* SECTION 0: POSLEDNÍ AKTIVITA – seskupeno podle lektora */}
                            <div className="bg-white p-6 rounded-xl border border-stone-200 shadow-sm">
                                <h3 className="text-lg font-bold text-stone-900 mb-1 flex items-center gap-2">
                                    <Activity className="w-5 h-5 text-indigo-600" /> Poslední aktivita
                                </h3>
                                <p className="text-xs text-stone-400 mb-4">Seskupeno podle lektora. Klikni na lektora pro rozbalení, na rezervaci pro časovou osu.</p>
                                {activityByPractitioner.length === 0 ? (
                                    <p className="text-sm text-stone-500">Zatím žádná aktivita.</p>
                                ) : (
                                    <div className="space-y-2">
                                        {activityByPractitioner.map((grp) => {
                                            const open = !!expandedActivity[grp.key];
                                            return (
                                                <div key={grp.key} className="border border-stone-200 rounded-lg overflow-hidden">
                                                    {/* Hlavička lektora */}
                                                    <button
                                                        onClick={() => setExpandedActivity(s => ({ ...s, [grp.key]: !s[grp.key] }))}
                                                        className="w-full flex items-center gap-3 px-4 py-3 hover:bg-stone-50 transition-colors text-left"
                                                    >
                                                        {open ? <ChevronDown className="w-4 h-4 text-stone-400 shrink-0" /> : <ChevronRight className="w-4 h-4 text-stone-400 shrink-0" />}
                                                        <span className="font-semibold text-stone-800 flex-1 min-w-0 truncate">{grp.name}</span>
                                                        <div className="flex items-center gap-1.5 shrink-0">
                                                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-stone-100 text-stone-600">{grp.counts.total} rezervací</span>
                                                            {grp.counts.awaiting > 0 && <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-700">{grp.counts.awaiting} čeká</span>}
                                                            {grp.counts.cancelled > 0 && <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-red-100 text-red-600">{grp.counts.cancelled} zrušených</span>}
                                                        </div>
                                                        <span className="text-xs text-stone-400 shrink-0 hidden sm:inline">{fmtDateTime(new Date(grp.lastAt).toISOString())}</span>
                                                    </button>
                                                    {/* Rezervace lektora */}
                                                    {open && (
                                                        <div className="divide-y divide-stone-100 border-t border-stone-200 bg-stone-50/50">
                                                            {grp.bookings.map((b) => {
                                                                const rowKey = grp.key + '_' + b.id;
                                                                const rowOpen = !!expandedActivityRow[rowKey];
                                                                const dateParts = (b.date || '').split('-');
                                                                const resDate = dateParts.length === 3 ? `${dateParts[2]}.${dateParts[1]}.` : b.date;
                                                                const [label, cls] = statusBadge(b.status);
                                                                const timeline = buildTimeline(b);
                                                                const reason = cancelReasonInfo(b);
                                                                return (
                                                                    <div key={rowKey}>
                                                                        <button
                                                                            onClick={() => setExpandedActivityRow(s => ({ ...s, [rowKey]: !s[rowKey] }))}
                                                                            className="w-full flex items-center gap-3 px-4 py-2.5 hover:bg-white transition-colors text-left"
                                                                        >
                                                                            <Clock className="w-3.5 h-3.5 text-stone-300 shrink-0" />
                                                                            <span className="text-sm text-stone-700 flex-1 min-w-0 truncate">
                                                                                {b.room === 1 ? 'M1' : 'M2'} · {resDate} {b.time}
                                                                                {b.clientName ? <span className="text-stone-500"> / {b.clientName}</span> : ''}
                                                                            </span>
                                                                            {reason && <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full shrink-0 ${reason[1]}`}>{reason[0]}</span>}
                                                                            <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full shrink-0 ${cls}`}>{label}</span>
                                                                        </button>
                                                                        {/* Malá časová osa životního cyklu */}
                                                                        {rowOpen && (
                                                                            <div className="px-4 pb-3 pt-1 pl-11 space-y-1.5">
                                                                                <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
                                                                                    {timeline.map((ev, i) => (
                                                                                        <React.Fragment key={i}>
                                                                                            {i > 0 && <span className="text-stone-300">→</span>}
                                                                                            <span className="inline-flex items-center gap-1.5">
                                                                                                <span className={`w-2 h-2 rounded-full ${ev.color}`}></span>
                                                                                                <span className="text-xs text-stone-600">{ev.label}</span>
                                                                                                {ev.at && <span className="text-[10px] text-stone-400">{fmtDateTime(ev.at)}</span>}
                                                                                            </span>
                                                                                        </React.Fragment>
                                                                                    ))}
                                                                                </div>
                                                                                {reason && (
                                                                                    <div className="text-xs text-stone-500">
                                                                                        Důvod zrušení: <span className="font-semibold text-stone-700">{reason[0]}</span>
                                                                                    </div>
                                                                                )}
                                                                                {b.note && (
                                                                                    <div className="text-xs text-stone-500 whitespace-pre-line">
                                                                                        Poznámka: <span className="text-stone-700">{b.note}</span>
                                                                                    </div>
                                                                                )}
                                                                            </div>
                                                                        )}
                                                                    </div>
                                                                );
                                                            })}
                                                        </div>
                                                    )}
                                                </div>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>

                            {/* SECTION 0.5: FINANČNÍ KBELÍKY (shoda s GoPay) */}
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                                <div className="bg-white p-5 rounded-xl border border-emerald-200 shadow-sm">
                                    <div className="flex items-center gap-2 text-emerald-700 text-sm font-semibold mb-1">
                                        <CheckCircle className="w-4 h-4" /> Reálná tržba
                                    </div>
                                    <div className="text-2xl font-bold text-stone-900">{stats.realRevenue.toLocaleString()} Kč</div>
                                    <div className="text-xs text-stone-400 mt-1">Zaplaceno − vráceno. Odpovídá penězům v GoPay.</div>
                                </div>
                                <div className="bg-white p-5 rounded-xl border border-amber-200 shadow-sm">
                                    <div className="flex items-center gap-2 text-amber-700 text-sm font-semibold mb-1">
                                        <Clock className="w-4 h-4" /> Čeká na platbu
                                    </div>
                                    <div className="text-2xl font-bold text-stone-900">{stats.pendingRevenue.toLocaleString()} Kč</div>
                                    <div className="text-xs text-stone-400 mt-1">Rezervace bez zaplacení (ještě ne cash).</div>
                                </div>
                                <div className="bg-white p-5 rounded-xl border border-sky-200 shadow-sm">
                                    <div className="flex items-center gap-2 text-sky-700 text-sm font-semibold mb-1">
                                        <XCircle className="w-4 h-4" /> Vráceno
                                    </div>
                                    <div className="text-2xl font-bold text-stone-900">{stats.refundedRevenue.toLocaleString()} Kč</div>
                                    <div className="text-xs text-stone-400 mt-1">Storna s refundací přes GoPay.</div>
                                </div>
                            </div>

                            {/* SECTION 0.5: PŘÍCHODY LEKTORŮ Z WEBU CENTRUMUNITY.CZ */}
                            <div className="bg-gradient-to-r from-blue-50/70 via-indigo-50/40 to-white p-6 rounded-xl border border-indigo-200/80 shadow-sm space-y-4">
                                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                                    <div className="flex items-center gap-2.5">
                                        <div className="p-2.5 bg-indigo-600 text-white rounded-xl shadow-xs">
                                            <Globe className="w-5 h-5" />
                                        </div>
                                        <div>
                                            <h3 className="text-lg font-bold text-stone-900 flex items-center gap-2">
                                                Příchody lektorů z webu centrumunity.cz
                                            </h3>
                                            <p className="text-xs text-stone-500">
                                                Automaticky detekuje a počítá návštěvníky a lektory, kteří přišli z odkazu v patičce a menu na hlavní prezentaci.
                                            </p>
                                        </div>
                                    </div>

                                    <div className="flex items-center gap-2">
                                        <button
                                            type="button"
                                            onClick={loadReferrals}
                                            disabled={loadingReferrals}
                                            className="p-1.5 text-stone-500 hover:text-indigo-600 hover:bg-white rounded-lg border border-stone-200 transition-colors"
                                            title="Aktualizovat statistiky"
                                        >
                                            <RefreshCw className={`w-4 h-4 ${loadingReferrals ? 'animate-spin' : ''}`} />
                                        </button>
                                        <span className="text-[11px] font-bold px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200">
                                            Aktivní sledování příchodů
                                        </span>
                                    </div>
                                </div>

                                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
                                    <div className="bg-white p-4 rounded-xl border border-indigo-100 shadow-xs">
                                        <div className="text-[11px] font-semibold text-stone-400 uppercase tracking-wide">Celkem příchodů</div>
                                        <div className="text-2xl font-bold text-indigo-950 mt-1">
                                            {referralStats ? referralStats.total : 0}
                                        </div>
                                        <div className="text-[10px] text-stone-400 mt-0.5">z webu centrumunity.cz</div>
                                    </div>

                                    <div className="bg-white p-4 rounded-xl border border-stone-200 shadow-xs">
                                        <div className="text-[11px] font-semibold text-stone-400 uppercase tracking-wide">Dnes</div>
                                        <div className="text-2xl font-bold text-emerald-600 mt-1">
                                            {referralStats ? referralStats.today : 0}
                                        </div>
                                        <div className="text-[10px] text-stone-400 mt-0.5">příchodů za dnešek</div>
                                    </div>

                                    <div className="bg-white p-4 rounded-xl border border-stone-200 shadow-xs">
                                        <div className="text-[11px] font-semibold text-stone-400 uppercase tracking-wide">Posledních 7 dní</div>
                                        <div className="text-2xl font-bold text-stone-900 mt-1">
                                            {referralStats ? referralStats.last7Days : 0}
                                        </div>
                                        <div className="text-[10px] text-stone-400 mt-0.5">za uplynulý týden</div>
                                    </div>

                                    <div className="bg-white p-4 rounded-xl border border-stone-200 shadow-xs">
                                        <div className="text-[11px] font-semibold text-stone-400 uppercase tracking-wide">Poslední příchod</div>
                                        <div className="text-sm font-bold text-stone-800 mt-2 truncate">
                                            {referralStats?.lastReferralAt 
                                                ? new Date(referralStats.lastReferralAt).toLocaleString('cs-CZ', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' })
                                                : 'Zatím žádný'}
                                        </div>
                                        <div className="text-[10px] text-stone-400 mt-0.5">datum a čas návštěvy</div>
                                    </div>
                                </div>

                                {referralStats && referralStats.recent && referralStats.recent.length > 0 && (
                                    <div className="pt-2">
                                        <button
                                            type="button"
                                            onClick={() => setShowReferralHistory(!showReferralHistory)}
                                            className="flex items-center gap-1.5 text-xs font-semibold text-indigo-700 hover:text-indigo-900 transition-colors"
                                        >
                                            {showReferralHistory ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                                            <span>
                                                {showReferralHistory ? 'Skrýt historii příchodů' : `Zobrazit historii posledních příchodů (${referralStats.recent.length})`}
                                            </span>
                                        </button>

                                        {showReferralHistory && (
                                            <div className="mt-3 bg-white rounded-xl border border-stone-200 overflow-hidden">
                                                <table className="w-full text-left text-xs">
                                                    <thead className="bg-stone-50 text-stone-500 font-bold border-b border-stone-200">
                                                        <tr>
                                                            <th className="py-2 px-3">Datum a čas</th>
                                                            <th className="py-2 px-3">Zdroj</th>
                                                            <th className="py-2 px-3">Cílová stránka</th>
                                                            <th className="py-2 px-3">Původní odkaz (Referrer)</th>
                                                        </tr>
                                                    </thead>
                                                    <tbody className="divide-y divide-stone-100">
                                                        {referralStats.recent.map((log) => (
                                                            <tr key={log.id} className="hover:bg-stone-50">
                                                                <td className="py-2 px-3 font-semibold text-stone-800">
                                                                    {new Date(log.timestamp).toLocaleString('cs-CZ')}
                                                                </td>
                                                                <td className="py-2 px-3 text-indigo-600 font-bold">
                                                                    {log.source}
                                                                </td>
                                                                <td className="py-2 px-3 text-stone-600 font-mono text-[11px]">
                                                                    {log.path}
                                                                </td>
                                                                <td className="py-2 px-3 text-stone-400 text-[11px] truncate max-w-xs">
                                                                    {log.referrer || 'Přímý proklik'}
                                                                </td>
                                                            </tr>
                                                        ))}
                                                    </tbody>
                                                </table>
                                            </div>
                                        )}
                                    </div>
                                )}
                            </div>

                            {/* SECTION 0.6: ZREALIZOVANÉ A PROBĚHLÉ REZERVACE */}
                            <div className="bg-stone-50 p-6 rounded-xl border border-stone-200 shadow-sm space-y-4">
                                <h3 className="text-lg font-bold text-stone-900 flex items-center gap-2">
                                    <Layers className="w-5 h-5 text-indigo-600" /> Zrealizované & Proběhlé Rezervace
                                </h3>
                                <p className="text-xs text-stone-500">
                                    Statistiky zkonzumovaných (proběhlých) a zaplacených rezervací v minulosti. Nezahrnuje budoucí neproběhlé rezervace ani stornované termíny.
                                </p>
                                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                                    <div className="bg-white p-5 rounded-xl border border-stone-200 shadow-sm">
                                        <div className="flex items-center gap-2 text-stone-700 text-sm font-semibold mb-1">
                                            <Calendar className="w-4 h-4 text-indigo-600" /> Počet zrealizovaných lekcí
                                        </div>
                                        <div className="text-2xl font-bold text-stone-900">{stats.realizedBookingsCount}</div>
                                        <div className="text-xs text-stone-400 mt-1">Uskutečněné zaplacené nebo dokončené rezervace v minulosti.</div>
                                    </div>
                                    <div className="bg-white p-5 rounded-xl border border-stone-200 shadow-sm">
                                        <div className="flex items-center gap-2 text-stone-700 text-sm font-semibold mb-1">
                                            <DollarSign className="w-4 h-4 text-emerald-600" /> Hodnota zrealizovaných lekcí
                                        </div>
                                        <div className="text-2xl font-bold text-emerald-700">{stats.realizedBookingsValue.toLocaleString()} Kč</div>
                                        <div className="text-xs text-stone-400 mt-1">Celková hodnota proběhlých rezervací (lekce lektorky Eva započteny za 0 Kč).</div>
                                    </div>
                                    <div className="bg-white p-5 rounded-xl border border-indigo-100 shadow-sm">
                                        <div className="flex items-center gap-2 text-indigo-700 text-sm font-semibold mb-1">
                                            <Trophy className="w-4 h-4 text-amber-500" /> Úspora lektorky (Eva zdarma)
                                        </div>
                                        <div className="text-2xl font-bold text-indigo-700">{stats.evaSavedValue.toLocaleString()} Kč</div>
                                        <div className="text-xs text-stone-500 mt-1">
                                            Hodnota pronájmů pro Evu ({stats.evaSavedCount} proběhlých lekcí). Celkem vč. budoucích: <strong className="text-indigo-900 font-semibold">{stats.evaAllSavedValue.toLocaleString()} Kč</strong>.
                                        </div>
                                    </div>
                                </div>
                            </div>

                            {/* SECTION 0.7: MĚSÍČNÍ OBJEM REZERVACÍ VS. ZREALIZOVÁNO */}
                            <div className="bg-white p-6 rounded-xl border border-stone-200 shadow-sm space-y-6">
                                <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                                    <div>
                                        <h3 className="text-lg font-bold text-stone-900 flex items-center gap-2">
                                            <BarChart3 className="w-5 h-5 text-indigo-600" /> Rezervace vs. Zrealizováno dle měsíců
                                        </h3>
                                        <p className="text-xs text-stone-500 mt-0.5">
                                            Porovnání celkové hodnoty rezervací na daný měsíc a hodnoty lekcí, které v daném měsíci již proběhly (zrealizováno).
                                        </p>
                                    </div>

                                    {stats.currentMonthRealization && (
                                        <div className="flex flex-wrap items-center gap-2 bg-indigo-50 border border-indigo-100 px-3.5 py-2 rounded-xl text-xs">
                                            <span className="font-bold text-indigo-900 uppercase tracking-wide">
                                                {stats.currentMonthRealization.name} {new Date().getFullYear()}:
                                            </span>
                                            <span className="text-stone-600">
                                                Rezervace <strong className="text-indigo-950 font-bold">{stats.currentMonthRealization.totalValue.toLocaleString()} Kč</strong>
                                            </span>
                                            <span className="text-stone-300">•</span>
                                            <span className="text-emerald-700">
                                                Zrealizováno <strong className="font-bold">{stats.currentMonthRealization.realizedValue.toLocaleString()} Kč</strong> ({stats.currentMonthRealization.realizationRate}%)
                                            </span>
                                        </div>
                                    )}
                                </div>

                                {/* Měsíční přehledové kartičky */}
                                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                                    {stats.monthlyRealizationData.map((m) => (
                                        <div 
                                            key={m.monthKey} 
                                            className={`p-3.5 rounded-xl border transition-all ${
                                                m.isCurrent 
                                                    ? 'bg-gradient-to-b from-indigo-50/70 to-white border-indigo-300 shadow-sm ring-2 ring-indigo-500/20' 
                                                    : 'bg-stone-50/60 border-stone-200 hover:bg-white'
                                            }`}
                                        >
                                            <div className="flex items-center justify-between mb-1.5">
                                                <span className="text-xs font-bold text-stone-800">{m.name}</span>
                                                {m.isCurrent && (
                                                    <span className="text-[10px] font-bold uppercase tracking-wider bg-indigo-600 text-white px-1.5 py-0.5 rounded">
                                                        Nyní
                                                    </span>
                                                )}
                                            </div>
                                            
                                            <div className="space-y-1">
                                                <div>
                                                    <div className="text-[10px] text-stone-400 font-medium">Rezervace celkem</div>
                                                    <div className="text-sm font-bold text-indigo-950">{m.totalValue.toLocaleString()} Kč</div>
                                                </div>
                                                <div>
                                                    <div className="text-[10px] text-stone-400 font-medium">Zrealizováno</div>
                                                    <div className="text-sm font-bold text-emerald-600">{m.realizedValue.toLocaleString()} Kč</div>
                                                </div>
                                            </div>

                                            {/* Progress bar míry realizace */}
                                            <div className="mt-2.5 pt-2 border-t border-stone-200/60">
                                                <div className="flex justify-between text-[10px] text-stone-500 mb-1">
                                                    <span>Realizováno</span>
                                                    <span className="font-bold text-stone-700">{m.realizationRate}%</span>
                                                </div>
                                                <div className="w-full h-1.5 bg-stone-200 rounded-full overflow-hidden">
                                                    <div 
                                                        className="h-full bg-emerald-500 rounded-full transition-all duration-500" 
                                                        style={{ width: `${Math.min(100, m.realizationRate)}%` }}
                                                    />
                                                </div>
                                            </div>
                                        </div>
                                    ))}
                                </div>

                                {/* Graf: Rezervace vs. Zrealizováno */}
                                <div className="h-72 w-full pt-2">
                                    <ResponsiveContainer width="100%" height="100%">
                                        <BarChart 
                                            data={stats.monthlyRealizationData} 
                                            margin={{ top: 10, right: 10, left: 10, bottom: 5 }}
                                        >
                                            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                                            <XAxis 
                                                dataKey="name" 
                                                axisLine={false} 
                                                tickLine={false} 
                                                tick={{ fontSize: 12, fill: '#64748b', fontWeight: 600 }} 
                                            />
                                            <YAxis 
                                                axisLine={false} 
                                                tickLine={false} 
                                                tick={{ fontSize: 12, fill: '#64748b' }}
                                                tickFormatter={(val) => `${val.toLocaleString()} Kč`}
                                            />
                                            <Tooltip
                                                contentStyle={{ 
                                                    borderRadius: '12px', 
                                                    border: '1px solid #e2e8f0', 
                                                    boxShadow: '0 10px 15px -3px rgb(0 0 0 / 0.1), 0 4px 6px -4px rgb(0 0 0 / 0.1)',
                                                    padding: '12px 16px',
                                                    backgroundColor: '#ffffff'
                                                }}
                                                formatter={(value: any, name: any, item: any) => {
                                                    const isTotal = name === 'totalValue';
                                                    const count = isTotal ? item.payload.totalCount : item.payload.realizedCount;
                                                    const label = isTotal ? 'Rezervace v hodnotě' : 'Zrealizováno';
                                                    return [`${Number(value).toLocaleString()} Kč (${count} ${count === 1 ? 'lekce' : count >= 2 && count <= 4 ? 'lekce' : 'lekcí'})`, label];
                                                }}
                                                labelFormatter={(label: any) => `Měsíc: ${label}`}
                                            />
                                            <Legend 
                                                verticalAlign="top" 
                                                align="right" 
                                                wrapperStyle={{ paddingBottom: '12px' }}
                                                formatter={(value) => value === 'totalValue' ? 'Rezervace v hodnotě (Kč)' : 'Zrealizováno (Kč)'} 
                                            />
                                            <Bar 
                                                dataKey="totalValue" 
                                                name="totalValue" 
                                                fill="#4f46e5" 
                                                radius={[4, 4, 0, 0]} 
                                                maxBarSize={44}
                                            />
                                            <Bar 
                                                dataKey="realizedValue" 
                                                name="realizedValue" 
                                                fill="#10b981" 
                                                radius={[4, 4, 0, 0]} 
                                                maxBarSize={44}
                                            />
                                        </BarChart>
                                    </ResponsiveContainer>
                                </div>
                            </div>

                            {/* SECTION 1: FINANCIAL PERFORMANCE */}
                            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                                {/* Revenue Trend */}
                                <div className="bg-white p-6 rounded-xl border border-stone-200 shadow-sm">
                                    <h3 className="text-lg font-bold text-stone-900 mb-1 flex items-center gap-2">
                                        <TrendingUp className="w-5 h-5 text-indigo-600" /> Vývoj a výhled tržeb
                                    </h3>
                                    <p className="text-xs text-stone-500 mb-6">Přijaté peníze (dle data platby, po odečtu storen) vs. naplánované lekce (dle data konání, i budoucí rezervace).</p>
                                    <div className="h-64">
                                        <ResponsiveContainer width="100%" height="100%">
                                            <LineChart data={stats.revenueTrendData}>
                                                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                                                <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{fontSize: 12}} />
                                                <YAxis axisLine={false} tickLine={false} tick={{fontSize: 12}} />
                                                <Tooltip
                                                    contentStyle={{borderRadius: '8px', border: 'none', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)'}}
                                                    formatter={(value: any, name: any) => [`${Number(value).toLocaleString()} Kč`, name === 'received' ? 'Přijaté peníze' : 'Naplánované lekce']}
                                                />
                                                <Legend formatter={(value: any) => value === 'received' ? 'Přijaté peníze' : 'Naplánované lekce'} />
                                                <Line type="monotone" dataKey="received" stroke="#10b981" strokeWidth={3} dot={{ r: 3 }} />
                                                <Line type="monotone" dataKey="scheduled" stroke="#4f46e5" strokeWidth={2} strokeDasharray="5 4" dot={{ r: 3 }} />
                                            </LineChart>
                                        </ResponsiveContainer>
                                    </div>
                                </div>

                                {/* Revenue Attribution (Top Performers) */}
                                <div className="bg-white p-6 rounded-xl border border-stone-200 shadow-sm">
                                    <h3 className="text-lg font-bold text-stone-900 mb-2 flex items-center gap-2">
                                        <Trophy className="w-5 h-5 text-amber-500" /> Kdo generuje tržby
                                    </h3>
                                    <p className="text-xs text-stone-500 mb-6">Kteří lektoři přinesli nejvyšší reálně zaplacenou tržbu.</p>
                                    <div className="h-64">
                                        <ResponsiveContainer width="100%" height="100%">
                                            <BarChart data={stats.topPerformersData} layout="vertical" margin={{ left: 20 }}>
                                                <CartesianGrid strokeDasharray="3 3" horizontal={false} />
                                                <XAxis type="number" hide />
                                                <YAxis dataKey="name" type="category" width={100} tick={{fontSize: 11, fontWeight: 'bold'}} />
                                                <Tooltip cursor={{fill: '#f1f5f9'}} contentStyle={{borderRadius: '8px', border: 'none', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)'}} />
                                                <Bar dataKey="value" fill="#10b981" radius={[0, 4, 4, 0]} barSize={20}>
                                                    {stats.topPerformersData.map((entry, index) => (
                                                        <Cell key={`cell-${index}`} fill={index === 0 ? '#f59e0b' : '#10b981'} />
                                                    ))}
                                                </Bar>
                                            </BarChart>
                                        </ResponsiveContainer>
                                    </div>
                                </div>
                            </div>

                            {/* SECTION: MĚSÍČNÍ BI PŘEHLED LEKTORŮ (TRŽBY, HODINY A OBSAZENOST) */}
                            <div className="bg-white p-6 sm:p-7 rounded-2xl border border-stone-200 shadow-sm space-y-6">
                                {/* 1. Header: Titulek + Výběr měsíce + Přepínač aktivních + Export CSV */}
                                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-stone-100">
                                    <div>
                                        <div className="flex items-center gap-2.5">
                                            <div className="w-9 h-9 rounded-xl bg-indigo-100 text-indigo-700 flex items-center justify-center shrink-0">
                                                <BarChart3 className="w-5 h-5" />
                                            </div>
                                            <div>
                                                <h3 className="text-xl font-bold text-stone-900 leading-tight flex items-center gap-2">
                                                    Měsíční BI přehled lektorů
                                                    <span className="text-[11px] font-bold uppercase tracking-wider bg-indigo-50 text-indigo-700 px-2 py-0.5 rounded-full border border-indigo-200/60">
                                                        BI Studio Analytics
                                                    </span>
                                                </h3>
                                                <p className="text-xs text-stone-500 mt-0.5">
                                                    Tržby v Kč, počet rezervovaných hodin a přesný podíl na obsazenosti studia pro jednotlivé lektory.
                                                </p>
                                            </div>
                                        </div>
                                    </div>

                                    {/* Ovládací prvky */}
                                    <div className="flex flex-wrap items-center gap-2.5">
                                        {/* Výběr měsíce */}
                                        <div className="flex items-center gap-1.5 bg-stone-50 border border-stone-300 rounded-lg px-2.5 py-1.5">
                                            <Calendar className="w-3.5 h-3.5 text-stone-500 shrink-0" />
                                            <select
                                                value={biSelectedMonth}
                                                onChange={(e) => {
                                                    setBiSelectedMonth(e.target.value);
                                                    setBiExpandedLecturer(null);
                                                }}
                                                className="bg-transparent text-stone-800 text-xs font-bold focus:outline-none cursor-pointer"
                                            >
                                                {(stats.monthlyBIReports || []).map(rep => (
                                                    <option key={rep.key} value={rep.key}>
                                                        {rep.label}
                                                    </option>
                                                ))}
                                            </select>
                                        </div>

                                        {/* Filtr: Jen aktivní / Všichni */}
                                        <button
                                            type="button"
                                            onClick={() => setBiFilterOnlyActive(prev => !prev)}
                                            className={`text-xs font-semibold px-3 py-1.5 rounded-lg border transition-all flex items-center gap-1.5 ${
                                                biFilterOnlyActive
                                                    ? 'bg-indigo-50 border-indigo-200 text-indigo-800'
                                                    : 'bg-white border-stone-300 text-stone-600 hover:bg-stone-50'
                                            }`}
                                            title="Přepnout zobrazení lektorů"
                                        >
                                            <Filter className="w-3.5 h-3.5" />
                                            <span>{biFilterOnlyActive ? 'Jen aktivní' : 'Všichni lektoři'}</span>
                                        </button>

                                        {/* Řazení */}
                                        <div className="flex items-center gap-1 bg-stone-50 border border-stone-300 rounded-lg px-2.5 py-1.5">
                                            <ArrowUpDown className="w-3.5 h-3.5 text-stone-500 shrink-0" />
                                            <select
                                                value={biSortBy}
                                                onChange={(e) => setBiSortBy(e.target.value as any)}
                                                className="bg-transparent text-stone-800 text-xs font-semibold focus:outline-none cursor-pointer"
                                            >
                                                <option value="revenue">Dle tržby (od největší)</option>
                                                <option value="hours">Dle hodin (od nejvíce)</option>
                                                <option value="bookings">Dle počtu rezervací (od nejvíce)</option>
                                                <option value="occupancy">Dle obsazenosti (%)</option>
                                                <option value="default">Dle profilů studia (Pravidlo 1)</option>
                                            </select>
                                        </div>

                                        {/* Export do CSV */}
                                        <button
                                            type="button"
                                            onClick={handleExportBICSV}
                                            className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-lg transition-colors flex items-center gap-1.5 shadow-xs"
                                            title="Exportovat data do CSV pro Google Sheets nebo Excel"
                                        >
                                            <Download className="w-3.5 h-3.5" />
                                            <span>Export CSV</span>
                                        </button>
                                    </div>
                                </div>

                                {/* 2. KPI Banner za vybraný měsíc (4 karty) */}
                                {selectedBIReport && (
                                    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
                                        <div className="bg-gradient-to-br from-indigo-50/70 to-indigo-100/40 border border-indigo-200/80 rounded-xl p-3.5">
                                            <div className="flex items-center justify-between text-indigo-900 text-xs font-bold uppercase tracking-wider mb-1">
                                                <span>Tržby lektorů</span>
                                                <DollarSign className="w-4 h-4 text-indigo-600" />
                                            </div>
                                            <div className="text-2xl font-black text-indigo-950">
                                                {selectedBIReport.totalRevenue.toLocaleString()} Kč
                                            </div>
                                            <div className="text-[11px] text-indigo-800/80 mt-1 flex items-center justify-between">
                                                <span>Zaplaceno: <strong>{selectedBIReport.totalRealizedRevenue.toLocaleString()} Kč</strong></span>
                                                {selectedBIReport.totalPendingRevenue > 0 && (
                                                    <span className="text-amber-800 font-semibold">Čeká: {selectedBIReport.totalPendingRevenue.toLocaleString()} Kč</span>
                                                )}
                                            </div>
                                        </div>

                                        <div className="bg-gradient-to-br from-emerald-50/70 to-emerald-100/40 border border-emerald-200/80 rounded-xl p-3.5">
                                            <div className="flex items-center justify-between text-emerald-900 text-xs font-bold uppercase tracking-wider mb-1">
                                                <span>Rezervované hodiny</span>
                                                <Clock className="w-4 h-4 text-emerald-600" />
                                            </div>
                                            <div className="text-2xl font-black text-emerald-950">
                                                {selectedBIReport.totalReservedHours.toLocaleString('cs-CZ')} h
                                            </div>
                                            <div className="text-[11px] text-emerald-800/80 mt-1">
                                                Celkem <strong>{selectedBIReport.totalBookingCount}</strong> potvrzených lekcí v sálech
                                            </div>
                                        </div>

                                        <div className="bg-gradient-to-br from-amber-50/70 to-amber-100/40 border border-amber-200/80 rounded-xl p-3.5">
                                            <div className="flex items-center justify-between text-amber-900 text-xs font-bold uppercase tracking-wider mb-1">
                                                <span>Vytíženost studia</span>
                                                <Percent className="w-4 h-4 text-amber-600" />
                                            </div>
                                            <div className="text-2xl font-black text-amber-950">
                                                {selectedBIReport.overallStudioOccupancyPercent}%
                                            </div>
                                            <div className="text-[11px] text-amber-800/80 mt-1 truncate" title={`Z ${selectedBIReport.totalTheoreticalCapacityHours} h teoretické kapacity 2 sálů (16 h/den)`}>
                                                Z kapacity {selectedBIReport.totalTheoreticalCapacityHours} h (2 sály × 16h/den)
                                            </div>
                                        </div>

                                        <div className="bg-gradient-to-br from-stone-50 to-stone-100/60 border border-stone-200 rounded-xl p-3.5">
                                            <div className="flex items-center justify-between text-stone-700 text-xs font-bold uppercase tracking-wider mb-1">
                                                <span>Aktivní lektoři</span>
                                                <Users className="w-4 h-4 text-stone-600" />
                                            </div>
                                            <div className="text-2xl font-black text-stone-900">
                                                {selectedBIReport.activePractitionersCount} <span className="text-sm font-normal text-stone-500">/ {selectedBIReport.practitioners.length}</span>
                                            </div>
                                            <div className="text-[11px] text-stone-600 mt-1">
                                                Průměr: <strong>{selectedBIReport.averagePricePerHour} Kč / h</strong>
                                            </div>
                                        </div>
                                    </div>
                                )}

                                {/* 3. Vizuální mini grafy: Podíl na tržbách & Podíl na hodinách */}
                                {selectedBIReport && selectedBIReport.totalReservedHours > 0 && (
                                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-1">
                                        {/* Graf 1: Podíl na tržbách studia */}
                                        <div className="p-4 bg-stone-50/70 border border-stone-200 rounded-xl">
                                            <h4 className="text-xs font-bold text-stone-800 uppercase tracking-wider mb-1 flex items-center gap-1.5">
                                                <Trophy className="w-3.5 h-3.5 text-amber-500" /> Podíl na tržbách studia ({selectedBIReport.label})
                                            </h4>
                                            <p className="text-[11px] text-stone-500 mb-3">Kolik % z celkové tržby vygeneroval který lektor.</p>
                                            <div className="h-48">
                                                <ResponsiveContainer width="100%" height="100%">
                                                    <BarChart
                                                        data={[...selectedBIReport.practitioners].filter(p => p.totalRevenue > 0).sort((a, b) => b.totalRevenue - a.totalRevenue).slice(0, 8)}
                                                        layout="vertical"
                                                        margin={{ top: 0, right: 30, left: 10, bottom: 0 }}
                                                    >
                                                        <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#e2e8f0" />
                                                        <XAxis type="number" unit=" Kč" tick={{ fontSize: 10 }} />
                                                        <YAxis dataKey="name" type="category" width={95} tick={{ fontSize: 11, fontWeight: 600 }} />
                                                        <Tooltip
                                                            contentStyle={{ borderRadius: '8px', border: '1px solid #e2e8f0', fontSize: '12px' }}
                                                            formatter={(val: any, _name: any, item: any) => [
                                                                `${Number(val).toLocaleString()} Kč (${item?.payload?.revenueSharePercent} % tržeb studia)`,
                                                                'Tržba'
                                                            ]}
                                                        />
                                                        <Bar dataKey="totalRevenue" fill="#4f46e5" radius={[0, 4, 4, 0]} barSize={16}>
                                                            {[...selectedBIReport.practitioners].filter(p => p.totalRevenue > 0).sort((a, b) => b.totalRevenue - a.totalRevenue).slice(0, 8).map((_, index) => (
                                                                <Cell key={`bar-${index}`} fill={index === 0 ? '#f59e0b' : '#6366f1'} />
                                                            ))}
                                                        </Bar>
                                                    </BarChart>
                                                </ResponsiveContainer>
                                            </div>
                                        </div>

                                        {/* Graf 2: Rezervované hodiny NEBO Počet rezervací per lektor */}
                                        <div className="p-4 bg-stone-50/70 border border-stone-200 rounded-xl">
                                            <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                                                <h4 className="text-xs font-bold text-stone-800 uppercase tracking-wider flex items-center gap-1.5">
                                                    <Clock className="w-3.5 h-3.5 text-emerald-600" />
                                                    {biChartMetric === 'hours' ? 'Rezervované hodiny v sálech' : 'Počet rezervací v sálech'} ({selectedBIReport.label})
                                                </h4>
                                                <div className="inline-flex rounded-lg bg-white border border-stone-200 p-0.5 text-[10px] font-bold">
                                                    <button
                                                        type="button"
                                                        onClick={() => setBiChartMetric('hours')}
                                                        className={`px-2 py-0.5 rounded-md transition-colors ${biChartMetric === 'hours' ? 'bg-emerald-600 text-white' : 'text-stone-500 hover:text-stone-800'}`}
                                                    >
                                                        Hodiny
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => setBiChartMetric('bookings')}
                                                        className={`px-2 py-0.5 rounded-md transition-colors ${biChartMetric === 'bookings' ? 'bg-indigo-600 text-white' : 'text-stone-500 hover:text-stone-800'}`}
                                                    >
                                                        Počet rezervací
                                                    </button>
                                                </div>
                                            </div>
                                            <p className="text-[11px] text-stone-500 mb-3">
                                                {biChartMetric === 'hours'
                                                    ? 'Kolik hodin strávil lektor v sálech a podíl na vytížení.'
                                                    : 'Kolik samostatných rezervací (transakcí) jednotliví lektoři vytvořili.'}
                                            </p>
                                            <div className="h-48">
                                                <ResponsiveContainer width="100%" height="100%">
                                                    <BarChart
                                                        data={[...selectedBIReport.practitioners]
                                                            .filter(p => biChartMetric === 'hours' ? p.reservedHours > 0 : p.bookingCount > 0)
                                                            .sort((a, b) => biChartMetric === 'hours' ? b.reservedHours - a.reservedHours : b.bookingCount - a.bookingCount)
                                                            .slice(0, 8)}
                                                        layout="vertical"
                                                        margin={{ top: 0, right: 30, left: 10, bottom: 0 }}
                                                    >
                                                        <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#e2e8f0" />
                                                        <XAxis type="number" unit={biChartMetric === 'hours' ? ' h' : '×'} tick={{ fontSize: 10 }} />
                                                        <YAxis dataKey="name" type="category" width={95} tick={{ fontSize: 11, fontWeight: 600 }} />
                                                        <Tooltip
                                                            contentStyle={{ borderRadius: '8px', border: '1px solid #e2e8f0', fontSize: '12px' }}
                                                            formatter={(val: any, _name: any, item: any) => [
                                                                biChartMetric === 'hours'
                                                                    ? `${Number(val).toLocaleString('cs-CZ')} h (${item?.payload?.hoursSharePercent} % z rezervovaného času studia)`
                                                                    : `${Number(val)}× rezervací (${item?.payload?.reservedHours} h · ${item?.payload?.totalRevenue?.toLocaleString()} Kč)`,
                                                                biChartMetric === 'hours' ? 'Rezervováno' : 'Počet rezervací'
                                                            ]}
                                                        />
                                                        <Bar dataKey={biChartMetric === 'hours' ? 'reservedHours' : 'bookingCount'} fill={biChartMetric === 'hours' ? '#10b981' : '#4f46e5'} radius={[0, 4, 4, 0]} barSize={16}>
                                                            {[...selectedBIReport.practitioners]
                                                                .filter(p => biChartMetric === 'hours' ? p.reservedHours > 0 : p.bookingCount > 0)
                                                                .sort((a, b) => biChartMetric === 'hours' ? b.reservedHours - a.reservedHours : b.bookingCount - a.bookingCount)
                                                                .slice(0, 8)
                                                                .map((_, index) => (
                                                                    <Cell key={`bar-metric-${index}`} fill={biChartMetric === 'hours' ? (index === 0 ? '#10b981' : '#14b8a6') : (index === 0 ? '#4f46e5' : '#818cf8')} />
                                                                ))}
                                                        </Bar>
                                                    </BarChart>
                                                </ResponsiveContainer>
                                            </div>
                                        </div>
                                    </div>
                                )}

                                {/* 4. Tabulka lektorů */}
                                <div className="overflow-x-auto rounded-xl border border-stone-200">
                                    <table className="w-full text-left text-xs border-collapse">
                                        <thead>
                                            <tr className="bg-stone-100/80 text-stone-600 uppercase tracking-wider font-bold border-b border-stone-200 text-[11px]">
                                                <th 
                                                    onClick={() => setBiSortBy('default')}
                                                    className="py-3 px-3.5 cursor-pointer hover:text-stone-900 transition-colors select-none"
                                                    title="Seřadit dle výchozích profilů studia (Pravidlo 1)"
                                                >
                                                    <span className="inline-flex items-center gap-1">
                                                        Lektor {biSortBy === 'default' && <span className="text-indigo-600 font-extrabold text-xs">▼</span>}
                                                    </span>
                                                </th>
                                                <th 
                                                    onClick={() => setBiSortBy('revenue')}
                                                    className={`py-3 px-3.5 text-right cursor-pointer hover:text-stone-900 transition-colors select-none ${
                                                        biSortBy === 'revenue' ? 'text-indigo-950 bg-indigo-50/70 font-black' : ''
                                                    }`}
                                                    title="Kliknutím seřadit dle tržby od největší po nejmenší"
                                                >
                                                    <span className="inline-flex items-center gap-1 justify-end w-full">
                                                        Tržba studia {biSortBy === 'revenue' && <span className="text-indigo-600 font-extrabold text-xs">▼</span>}
                                                    </span>
                                                </th>
                                                <th 
                                                    onClick={() => setBiSortBy('hours')}
                                                    className={`py-3 px-3.5 text-right cursor-pointer hover:text-stone-900 transition-colors select-none ${
                                                        biSortBy === 'hours' ? 'text-emerald-950 bg-emerald-50/70 font-black' : ''
                                                    }`}
                                                    title="Kliknutím seřadit dle hodin od nejvíce po nejméně"
                                                >
                                                    <span className="inline-flex items-center gap-1 justify-end w-full">
                                                        Rezervováno hodin {biSortBy === 'hours' && <span className="text-emerald-600 font-extrabold text-xs">▼</span>}
                                                    </span>
                                                </th>
                                                <th 
                                                    onClick={() => setBiSortBy('occupancy')}
                                                    className={`py-3 px-3.5 cursor-pointer hover:text-stone-900 transition-colors select-none ${
                                                        biSortBy === 'occupancy' ? 'text-indigo-950 bg-indigo-50/70 font-black' : ''
                                                    }`}
                                                    title="Kliknutím seřadit dle podílu na obsazenosti"
                                                >
                                                    <span className="inline-flex items-center gap-1">
                                                        Podíl na vytížení studia {biSortBy === 'occupancy' && <span className="text-indigo-600 font-extrabold text-xs">▼</span>}
                                                    </span>
                                                </th>
                                                <th 
                                                    onClick={() => setBiSortBy('bookings')}
                                                    className={`py-3 px-3.5 text-right cursor-pointer hover:text-stone-900 transition-colors select-none ${
                                                        biSortBy === 'bookings' ? 'text-indigo-950 bg-indigo-50/70 font-black' : ''
                                                    }`}
                                                    title="Kliknutím seřadit dle počtu rezervací od nejvíce po nejméně"
                                                >
                                                    <span className="inline-flex items-center gap-1 justify-end w-full">
                                                        Rezervace {biSortBy === 'bookings' && <span className="text-indigo-600 font-extrabold text-xs">▼</span>}
                                                    </span>
                                                </th>
                                                <th className="py-3 px-3.5 text-right">Průměr / h</th>
                                                <th className="py-3 px-3.5 text-center">Detail</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-stone-200/70 bg-white">
                                            {displayBIPractitioners.length === 0 ? (
                                                <tr>
                                                    <td colSpan={7} className="py-8 text-center text-stone-400">
                                                        Pro vybraný měsíc a filtr nejsou evidovány žádné rezervace.
                                                    </td>
                                                </tr>
                                            ) : (
                                                displayBIPractitioners.map((p, idx) => {
                                                    const isExpanded = biExpandedLecturer === p.practitionerId;
                                                    return (
                                                        <React.Fragment key={p.practitionerId || idx}>
                                                            <tr 
                                                                onClick={() => setBiExpandedLecturer(isExpanded ? null : p.practitionerId)}
                                                                className={`hover:bg-stone-50/90 cursor-pointer transition-colors ${
                                                                    p.practitionerId === 'admin' ? 'bg-indigo-50/30' : ''
                                                                }`}
                                                            >
                                                                {/* Lektor info */}
                                                                <td className="py-3 px-3.5">
                                                                    <div className="flex items-center gap-2.5">
                                                                        <div className="relative w-8 h-8 rounded-full overflow-hidden shrink-0 border border-stone-200 bg-stone-100">
                                                                            {p.avatarUrl ? (
                                                                                <img src={p.avatarUrl} alt={p.name} className="w-full h-full object-cover" />
                                                                            ) : (
                                                                                <div className="w-full h-full flex items-center justify-center text-stone-500 font-bold text-xs">
                                                                                    {p.name.charAt(0)}
                                                                                </div>
                                                                            )}
                                                                        </div>
                                                                        <div className="min-w-0">
                                                                            <div className="flex items-center gap-1.5">
                                                                                <span className="font-bold text-stone-900 text-sm truncate">
                                                                                    {p.name}
                                                                                </span>
                                                                                {p.practitionerId === 'admin' && (
                                                                                    <span className="text-[10px] font-bold px-1.5 py-0.2 rounded bg-indigo-100 text-indigo-800">
                                                                                        Eva
                                                                                    </span>
                                                                                )}
                                                                                {p.practitionerId === 'guest' && (
                                                                                    <span className="text-[10px] font-bold px-1.5 py-0.2 rounded bg-stone-100 text-stone-700">
                                                                                        Host
                                                                                    </span>
                                                                                )}
                                                                            </div>
                                                                            <div className="text-[11px] text-stone-500 truncate">
                                                                                {p.role}
                                                                            </div>
                                                                        </div>
                                                                    </div>
                                                                </td>

                                                                {/* Tržba */}
                                                                <td className="py-3 px-3.5 text-right">
                                                                    <div className="font-bold text-stone-900 text-sm">
                                                                        {p.totalRevenue.toLocaleString()} Kč
                                                                    </div>
                                                                    <div className="text-[10px] text-stone-500">
                                                                        {p.revenueSharePercent}% tržeb studia
                                                                    </div>
                                                                </td>

                                                                {/* Hodiny */}
                                                                <td className="py-3 px-3.5 text-right">
                                                                    <div className="font-bold text-emerald-700 text-sm">
                                                                        {p.reservedHours.toLocaleString('cs-CZ')} h
                                                                    </div>
                                                                    <div className="text-[10px] text-stone-400">
                                                                        M1: {p.room1Hours}h · M2: {p.room2Hours}h
                                                                    </div>
                                                                </td>

                                                                {/* Podíl na vytížení (Progress bar) */}
                                                                <td className="py-3 px-3.5">
                                                                    <div className="w-36 sm:w-44 space-y-1">
                                                                        <div className="flex justify-between items-center text-[11px]">
                                                                            <span className="font-bold text-stone-800">
                                                                                {p.hoursSharePercent}%
                                                                            </span>
                                                                            <span className="text-[10px] text-stone-400">
                                                                                kapacita: {p.absoluteStudioOccupancyPercent}%
                                                                            </span>
                                                                        </div>
                                                                        <div className="w-full h-2 bg-stone-200 rounded-full overflow-hidden">
                                                                            <div 
                                                                                className="h-full bg-indigo-600 rounded-full transition-all duration-500"
                                                                                style={{ width: `${Math.min(100, p.hoursSharePercent)}%` }}
                                                                            />
                                                                        </div>
                                                                    </div>
                                                                </td>

                                                                {/* Počet rezervací */}
                                                                <td className="py-3 px-3.5 text-right font-medium text-stone-700">
                                                                    <span className="px-2 py-0.5 rounded-full bg-stone-100 font-bold">
                                                                        {p.bookingCount}×
                                                                    </span>
                                                                </td>

                                                                {/* Průměr Kč/h */}
                                                                <td className="py-3 px-3.5 text-right font-semibold text-stone-800">
                                                                    {p.averagePricePerHour > 0 ? `${p.averagePricePerHour} Kč/h` : '—'}
                                                                </td>

                                                                {/* Šipka pro rozbalení */}
                                                                <td className="py-3 px-3.5 text-center text-stone-400">
                                                                    {isExpanded ? (
                                                                        <ChevronUp className="w-4 h-4 mx-auto text-indigo-600" />
                                                                    ) : (
                                                                        <ChevronDown className="w-4 h-4 mx-auto text-stone-400" />
                                                                    )}
                                                                </td>
                                                            </tr>

                                                            {/* Rozbalený drill-down detail rezervací lektora */}
                                                            {isExpanded && (
                                                                <tr>
                                                                    <td colSpan={7} className="p-0 bg-stone-50 border-y border-stone-200">
                                                                        <div className="p-4 space-y-2.5">
                                                                            <div className="flex items-center justify-between">
                                                                                <span className="font-bold text-xs text-stone-800">
                                                                                    Konkrétní rezervace lektora {p.name} ({p.bookings.length} lekcí):
                                                                                </span>
                                                                                <span className="text-[11px] text-stone-500">
                                                                                    Celkový čas: <strong>{p.reservedHours} h</strong> · Tržba: <strong>{p.totalRevenue.toLocaleString()} Kč</strong>
                                                                                </span>
                                                                            </div>

                                                                            {p.bookings.length === 0 ? (
                                                                                <p className="text-stone-400 text-xs italic">V tomto měsíci žádné rezervace.</p>
                                                                            ) : (
                                                                                <div className="overflow-x-auto rounded-lg border border-stone-200 bg-white">
                                                                                    <table className="w-full text-left text-[11px]">
                                                                                        <thead>
                                                                                            <tr className="bg-stone-50 text-stone-500 border-b border-stone-200 font-semibold">
                                                                                                <th className="py-2 px-3">Datum & Čas</th>
                                                                                                <th className="py-2 px-3">Místnost</th>
                                                                                                <th className="py-2 px-3">Vybavení</th>
                                                                                                <th className="py-2 px-3">Délka</th>
                                                                                                <th className="py-2 px-3 text-right">Cena</th>
                                                                                                <th className="py-2 px-3">Stav</th>
                                                                                                <th className="py-2 px-3">Klient / Poznámka</th>
                                                                                            </tr>
                                                                                        </thead>
                                                                                        <tbody className="divide-y divide-stone-100">
                                                                                            {p.bookings.map((b) => (
                                                                                                <tr key={b.id} className="hover:bg-stone-50/50">
                                                                                                    <td className="py-2 px-3 font-medium text-stone-900">
                                                                                                        {formatLocalDate(b.date)} v {b.time}
                                                                                                    </td>
                                                                                                    <td className="py-2 px-3">
                                                                                                        <span className={`px-1.5 py-0.5 rounded font-bold text-[10px] ${
                                                                                                            b.room === 1 ? 'bg-purple-50 text-purple-700' : 'bg-blue-50 text-blue-700'
                                                                                                        }`}>
                                                                                                            {b.room === 1 ? 'M1 (Malá)' : 'M2 (Velká)'}
                                                                                                        </span>
                                                                                                    </td>
                                                                                                    <td className="py-2 px-3 text-stone-600">
                                                                                                        {b.equipment === 'futon' ? 'Futon' : b.equipment === 'none' ? 'Bez' : 'Lehátko'}
                                                                                                    </td>
                                                                                                    <td className="py-2 px-3 text-stone-700">
                                                                                                        {b.durationMinutes} min
                                                                                                    </td>
                                                                                                    <td className="py-2 px-3 text-right font-bold text-stone-900">
                                                                                                        {b.price} Kč
                                                                                                    </td>
                                                                                                    <td className="py-2 px-3">
                                                                                                        <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold ${
                                                                                                            ['paid', 'completed'].includes(b.status)
                                                                                                                ? 'bg-emerald-100 text-emerald-800'
                                                                                                                : 'bg-amber-100 text-amber-800'
                                                                                                        }`}>
                                                                                                            {b.status === 'paid' ? 'Zaplaceno' : b.status === 'completed' ? 'Dokončeno' : 'Čeká'}
                                                                                                        </span>
                                                                                                    </td>
                                                                                                    <td className="py-2 px-3 text-stone-500 truncate max-w-[180px]">
                                                                                                        {b.clientName || b.note || '—'}
                                                                                                    </td>
                                                                                                </tr>
                                                                                            ))}
                                                                                        </tbody>
                                                                                    </table>
                                                                                </div>
                                                                            )}
                                                                        </div>
                                                                    </td>
                                                                </tr>
                                                            )}
                                                        </React.Fragment>
                                                    );
                                                })
                                            )}
                                        </tbody>

                                        {/* Patička tabulky se součty (CELKEM STUDIO) */}
                                        {selectedBIReport && (
                                            <tfoot>
                                                <tr className="bg-stone-100 font-bold text-stone-900 border-t-2 border-stone-300 text-xs">
                                                    <td className="py-3 px-3.5 uppercase tracking-wide">
                                                        Celkem studio ({selectedBIReport.label})
                                                    </td>
                                                    <td className="py-3 px-3.5 text-right font-black text-sm text-indigo-950">
                                                        {selectedBIReport.totalRevenue.toLocaleString()} Kč
                                                    </td>
                                                    <td className="py-3 px-3.5 text-right font-black text-sm text-emerald-800">
                                                        {selectedBIReport.totalReservedHours.toLocaleString('cs-CZ')} h
                                                    </td>
                                                    <td className="py-3 px-3.5">
                                                        <span className="px-2 py-0.5 rounded bg-indigo-100 text-indigo-900 text-xs font-black">
                                                            100 % (obsazenost {selectedBIReport.overallStudioOccupancyPercent} %)
                                                        </span>
                                                    </td>
                                                    <td className="py-3 px-3.5 text-right font-bold">
                                                        {selectedBIReport.totalBookingCount}×
                                                    </td>
                                                    <td className="py-3 px-3.5 text-right font-bold">
                                                        {selectedBIReport.averagePricePerHour} Kč/h
                                                    </td>
                                                    <td></td>
                                                </tr>
                                            </tfoot>
                                        )}
                                    </table>
                                </div>
                            </div>

                            {/* SECTION: KALKULAČKA A VÝHLED NÁKLADŮ GOPAY (POČET REZERVACÍ & POPLATKY) */}
                            <div className="bg-white p-6 sm:p-7 rounded-2xl border border-stone-200 shadow-sm space-y-6">
                                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-stone-100">
                                    <div className="flex items-center gap-3">
                                        <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-800 flex items-center justify-center shrink-0">
                                            <Calculator className="w-5 h-5" />
                                        </div>
                                        <div>
                                            <h3 className="text-lg sm:text-xl font-bold text-stone-900 flex flex-wrap items-center gap-2">
                                                Kalkulačka nákladů GoPay &amp; Počet online rezervací
                                                <span className="text-[11px] font-bold uppercase tracking-wider bg-amber-50 text-amber-800 px-2.5 py-0.5 rounded-full border border-amber-200">
                                                    Plánování 2027
                                                </span>
                                            </h3>
                                            <p className="text-xs text-stone-500 mt-0.5">
                                                Nastavte si libovolný počet online rezervací (transakcí) a cenu, nebo načtěte reálná měsíční data ze studia pro výpočet poplatků brány.
                                            </p>
                                        </div>
                                    </div>

                                    {gopayMonthlyStats.months.length > 0 && (
                                        <div className="flex flex-wrap items-center gap-2">
                                            <span className="text-xs font-semibold text-stone-500">Načíst reálný měsíc:</span>
                                            <select
                                                value={gopaySimSourceMonth}
                                                onChange={(e) => applyGopayMonthToSimulator(e.target.value)}
                                                className="bg-stone-50 border border-stone-300 text-stone-800 text-xs font-bold rounded-lg px-3 py-1.5 outline-none focus:ring-2 focus:ring-amber-500"
                                            >
                                                {gopayMonthlyStats.months.map(m => (
                                                    <option key={m.key} value={m.key}>
                                                        {m.label}: {m.txCount} rezervací ({m.grossVolume.toLocaleString()} Kč)
                                                    </option>
                                                ))}
                                            </select>
                                        </div>
                                    )}
                                </div>

                                {/* Rychlý přehled reálných online plateb po měsících */}
                                {gopayMonthlyStats.months.length > 0 && (
                                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                                        {gopayMonthlyStats.months.slice(0, 5).map(m => (
                                            <button
                                                key={m.key}
                                                type="button"
                                                onClick={() => applyGopayMonthToSimulator(m.key)}
                                                className={`text-left p-3 rounded-xl border transition-all ${
                                                    gopaySimSourceMonth === m.key
                                                        ? 'bg-amber-50/80 border-amber-400 ring-2 ring-amber-200'
                                                        : 'bg-stone-50/60 border-stone-200 hover:bg-stone-100/80'
                                                }`}
                                            >
                                                <div className="text-xs font-bold text-stone-800">{m.label}</div>
                                                <div className="text-base font-extrabold text-indigo-950 mt-1">
                                                    {m.txCount} transakcí
                                                </div>
                                                <div className="text-[11px] text-stone-600 mt-0.5">
                                                    {m.grossVolume.toLocaleString()} Kč · {m.totalHours} h
                                                </div>
                                                <div className="text-[10px] text-stone-400 mt-0.5">
                                                    Ø {m.avgPrice} Kč / rezervace
                                                </div>
                                            </button>
                                        ))}
                                    </div>
                                )}

                                {/* Interaktivní nastavení simulátoru */}
                                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                                    {/* Levý sloupec: Vstupy (počet rezervací, cena, sazby) */}
                                    <div className="lg:col-span-7 space-y-5 bg-stone-50/70 p-5 rounded-xl border border-stone-200">
                                        {/* Přepínač předvoleb tarifu */}
                                        <div>
                                            <div className="text-xs font-bold text-stone-700 uppercase tracking-wide mb-2">
                                                Vyberte scénář tarifu GoPay:
                                            </div>
                                            <div className="flex flex-wrap gap-2">
                                                <button
                                                    type="button"
                                                    onClick={() => applyGopayPreset('promo')}
                                                    className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors ${
                                                        gopaySimPreset === 'promo'
                                                            ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                                                            : 'bg-white text-stone-700 border-stone-300 hover:bg-stone-100'
                                                    }`}
                                                >
                                                    🎁 Akce zdarma do 50 tis. (~1 % nad limit)
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => applyGopayPreset('start')}
                                                    className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors ${
                                                        gopaySimPreset === 'start'
                                                            ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                                                            : 'bg-white text-stone-700 border-stone-300 hover:bg-stone-100'
                                                    }`}
                                                >
                                                    ✨ Běžná sazba po akci (0,95 % + 0 Kč)
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => applyGopayPreset('standard')}
                                                    className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors ${
                                                        gopaySimPreset === 'standard'
                                                            ? 'bg-amber-600 text-white border-amber-600 shadow-xs'
                                                            : 'bg-white text-stone-700 border-stone-300 hover:bg-stone-100'
                                                    }`}
                                                >
                                                    📋 Základní / horší ceník (2,2 % + 3 Kč)
                                                </button>
                                            </div>
                                        </div>

                                        {/* Hlavní vstupy: Počet rezervací + Průměrná cena / Celkový obrat */}
                                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                                            <div className="bg-white p-3.5 rounded-xl border border-indigo-200 shadow-2xs">
                                                <label className="block text-[11px] font-bold text-indigo-900 uppercase tracking-wide mb-1.5">
                                                    Počet rezervací / měs.
                                                </label>
                                                <input
                                                    type="number"
                                                    min={0}
                                                    max={2000}
                                                    value={gopaySimTxCount}
                                                    onChange={(e) => setGopaySimTxCount(Math.max(0, Number(e.target.value) || 0))}
                                                    className="w-full text-lg font-extrabold text-stone-900 border border-stone-300 rounded-lg px-2.5 py-1.5 focus:ring-2 focus:ring-indigo-500 outline-none"
                                                />
                                                <input
                                                    type="range"
                                                    min={10}
                                                    max={300}
                                                    step={5}
                                                    value={Math.min(300, gopaySimTxCount)}
                                                    onChange={(e) => setGopaySimTxCount(Number(e.target.value))}
                                                    className="w-full mt-2 accent-indigo-600"
                                                />
                                            </div>

                                            <div className="bg-white p-3.5 rounded-xl border border-stone-200 shadow-2xs">
                                                <label className="block text-[11px] font-bold text-stone-600 uppercase tracking-wide mb-1.5">
                                                    Průměrná cena 1 rez. (Kč)
                                                </label>
                                                <input
                                                    type="number"
                                                    min={0}
                                                    step={25}
                                                    value={gopaySimAvgPrice}
                                                    onChange={(e) => setGopaySimAvgPrice(Math.max(0, Number(e.target.value) || 0))}
                                                    className="w-full text-lg font-extrabold text-stone-900 border border-stone-300 rounded-lg px-2.5 py-1.5 focus:ring-2 focus:ring-indigo-500 outline-none"
                                                />
                                                <div className="text-[10px] text-stone-400 mt-1.5">
                                                    Typicky v Unity ~680–715 Kč
                                                </div>
                                            </div>

                                            <div className="bg-white p-3.5 rounded-xl border border-stone-200 shadow-2xs">
                                                <label className="block text-[11px] font-bold text-stone-600 uppercase tracking-wide mb-1.5">
                                                    Měsíční obrat (Kč)
                                                </label>
                                                <input
                                                    type="number"
                                                    min={0}
                                                    step={1000}
                                                    value={gopaySimResult.totalTurnover}
                                                    onChange={(e) => {
                                                        const newVol = Math.max(0, Number(e.target.value) || 0);
                                                        const count = Math.max(1, gopaySimTxCount || 1);
                                                        setGopaySimAvgPrice(Math.round(newVol / count));
                                                    }}
                                                    className="w-full text-lg font-extrabold text-emerald-800 border border-stone-300 rounded-lg px-2.5 py-1.5 focus:ring-2 focus:ring-indigo-500 outline-none"
                                                />
                                                <div className="text-[10px] text-stone-500 mt-1.5">
                                                    {gopaySimResult.totalTurnover >= 50000
                                                        ? '✅ Nad 50 tis. Kč (bez poplatku za vedení)'
                                                        : '⚠️ Pod 50 tis. Kč (účtuje se vedení)'}
                                                </div>
                                            </div>
                                        </div>

                                        {/* Detailní parametry sazebníku */}
                                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
                                            <div>
                                                <label className="block text-[10px] font-bold text-stone-500 uppercase mb-1">Sazba (%)</label>
                                                <input
                                                    type="number"
                                                    step="0.05"
                                                    min={0}
                                                    value={gopaySimPercentFee}
                                                    onChange={(e) => {
                                                        setGopaySimPreset('custom');
                                                        setGopaySimPercentFee(Math.max(0, Number(e.target.value) || 0));
                                                    }}
                                                    className="w-full bg-white border border-stone-300 rounded-lg px-2.5 py-1.5 text-xs font-bold text-stone-800 outline-none focus:ring-2 focus:ring-indigo-500"
                                                />
                                            </div>
                                            <div>
                                                <label className="block text-[10px] font-bold text-stone-500 uppercase mb-1">Za transakci (Kč)</label>
                                                <input
                                                    type="number"
                                                    step="0.5"
                                                    min={0}
                                                    value={gopaySimFixedFee}
                                                    onChange={(e) => {
                                                        setGopaySimPreset('custom');
                                                        setGopaySimFixedFee(Math.max(0, Number(e.target.value) || 0));
                                                    }}
                                                    className="w-full bg-white border border-stone-300 rounded-lg px-2.5 py-1.5 text-xs font-bold text-stone-800 outline-none focus:ring-2 focus:ring-indigo-500"
                                                />
                                            </div>
                                            <div>
                                                <label className="block text-[10px] font-bold text-stone-500 uppercase mb-1">Vedení &lt; 50 tis. (Kč)</label>
                                                <input
                                                    type="number"
                                                    step="10"
                                                    min={0}
                                                    value={gopaySimMonthlyBaseFee}
                                                    onChange={(e) => {
                                                        setGopaySimPreset('custom');
                                                        setGopaySimMonthlyBaseFee(Math.max(0, Number(e.target.value) || 0));
                                                    }}
                                                    className="w-full bg-white border border-stone-300 rounded-lg px-2.5 py-1.5 text-xs font-bold text-stone-800 outline-none focus:ring-2 focus:ring-indigo-500"
                                                />
                                            </div>
                                            <div>
                                                <label className="block text-[10px] font-bold text-stone-500 uppercase mb-1">Limit zdarma (Kč)</label>
                                                <input
                                                    type="number"
                                                    step="5000"
                                                    min={0}
                                                    value={gopaySimFreeLimit}
                                                    onChange={(e) => {
                                                        setGopaySimPreset('custom');
                                                        setGopaySimFreeLimit(Math.max(0, Number(e.target.value) || 0));
                                                    }}
                                                    className="w-full bg-white border border-stone-300 rounded-lg px-2.5 py-1.5 text-xs font-bold text-stone-800 outline-none focus:ring-2 focus:ring-indigo-500"
                                                />
                                            </div>
                                        </div>
                                    </div>

                                    {/* Pravý sloupec: Výsledný rozpočet nákladů */}
                                    <div className="lg:col-span-5 flex flex-col justify-between bg-gradient-to-br from-stone-900 via-stone-900 to-indigo-950 text-white p-5 rounded-xl shadow-sm space-y-4">
                                        <div>
                                            <div className="flex items-center justify-between text-xs text-stone-300 mb-1">
                                                <span className="uppercase tracking-wider font-bold">Odhad nákladů GoPay za měsíc</span>
                                                <CreditCard className="w-4 h-4 text-amber-400" />
                                            </div>
                                            <div className="flex items-baseline gap-3">
                                                <span className="text-3xl sm:text-4xl font-black text-amber-300 font-heading">
                                                    {gopaySimResult.totalMonthlyCost.toLocaleString()} Kč
                                                </span>
                                                <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-white/10 text-amber-200">
                                                    efektivně {gopaySimResult.effectiveRatePercent} %
                                                </span>
                                            </div>
                                            <div className="text-xs text-stone-300 mt-1">
                                                Ročně cca <strong>{gopaySimResult.totalYearlyCost.toLocaleString()} Kč</strong> · Průměrně <strong>{gopaySimResult.costPerBooking} Kč</strong> na 1 rezervaci
                                            </div>
                                        </div>

                                        <div className="space-y-2 text-xs border-t border-white/10 pt-3">
                                            <div className="flex justify-between text-stone-300">
                                                <span>Zpoplatněný obrat ({gopaySimFreeLimit > 0 ? 'nad limit 50 tis.' : 'celý obrat'}):</span>
                                                <strong className="text-white">{gopaySimResult.billableTurnover.toLocaleString()} Kč</strong>
                                            </div>
                                            <div className="flex justify-between text-stone-300">
                                                <span>Procentuální poplatek ({gopaySimPercentFee} %):</span>
                                                <strong className="text-white">{gopaySimResult.percentCost.toLocaleString()} Kč</strong>
                                            </div>
                                            <div className="flex justify-between text-stone-300">
                                                <span>Fixní poplatek ({gopaySimResult.billableTxCount}× {gopaySimFixedFee} Kč):</span>
                                                <strong className="text-white">{gopaySimResult.fixedCost.toLocaleString()} Kč</strong>
                                            </div>
                                            <div className="flex justify-between text-stone-300">
                                                <span>Vedení a správa brány:</span>
                                                <strong className={gopaySimResult.managementCost === 0 ? 'text-emerald-400' : 'text-white'}>
                                                    {gopaySimResult.managementCost === 0 ? '0 Kč (nad 50 tis. zdarma)' : `${gopaySimResult.managementCost} Kč`}
                                                </strong>
                                            </div>
                                        </div>

                                        {gopaySimResult.monthlySavingsWithBetterRate > 100 && (
                                            <div className="p-3 rounded-lg bg-emerald-500/15 border border-emerald-400/30 text-[11px] text-emerald-100 leading-relaxed">
                                                <strong>💡 Tip k vyjednávání na rok 2027:</strong> Při tarifu kolem <strong>0,95 % + 0 Kč</strong> by vás stejný obrat vyšel jen na <strong>{gopaySimResult.startRateCost.toLocaleString()} Kč/měsíc</strong> — úspora <strong>{gopaySimResult.monthlySavingsWithBetterRate.toLocaleString()} Kč měsíčně</strong>!
                                            </div>
                                        )}
                                    </div>
                                </div>

                                {/* Vysvětlivka k hranici 50 000 Kč a říjnovým 365 Kč */}
                                <div className="bg-amber-50/70 border border-amber-200 rounded-xl p-4 text-xs text-amber-950 space-y-1.5 leading-relaxed">
                                    <div className="font-bold text-amber-900 flex items-center gap-1.5">
                                        <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
                                        Jak funguje hranice 50 000 Kč a proč za říjen strhli 365 Kč:
                                    </div>
                                    <p>
                                        • <strong>Překročení 50 000 Kč není žádná pokuta:</strong> Naopak — při měsíčním obratu <strong>nad 50 000 Kč</strong> GoPay <strong>odpouští poplatek za vedení a správu (190 Kč / 80 Kč → 0 Kč)</strong>.
                                    </p>
                                    <p>
                                        • <strong>Říjnových 365 Kč:</strong> V rámci bezplatné akce máte zdarma prvních <strong>50 000 Kč</strong> obratu měsíčně. V říjnu proteklo bránou <strong>126 plateb za 85 825 Kč</strong> — zpoplatnila se tedy pouze část nad limit (<strong>35 825 Kč</strong>) běžným procentem (~1 %), což přesně odpovídá zhruba <strong>365 Kč</strong>.
                                    </p>
                                </div>
                            </div>

                            {/* SECTION 2: OPERATIONAL RISKS & CANCELLATIONS */}
                            <div className="space-y-6">
                                <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                                    {/* Cancellation Rate Card */}
                                    <div className="bg-white p-6 rounded-xl border border-stone-200 shadow-sm flex flex-col items-center justify-center text-center">
                                        <div className="p-3 bg-red-50 rounded-full mb-3">
                                            <AlertTriangle className="w-6 h-6 text-red-500" />
                                        </div>
                                        <h4 className="text-3xl font-bold text-stone-900">{stats.cancellationRate}%</h4>
                                        <p className="text-sm text-stone-500 font-medium">Míra storna zaplacených</p>
                                        <p className="text-xs text-stone-400 mt-1">{stats.totalCancelled} z {stats.paidEverCount} zaplacených rezervací zrušeno</p>
                                    </div>

                                    {/* Cancellation Lead Time (Donut) */}
                                    <div className="bg-white p-6 rounded-xl border border-stone-200 shadow-sm md:col-span-2">
                                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 mb-2">
                                            <h3 className="text-lg font-bold text-stone-900 flex items-center gap-2">
                                                <Clock className="w-5 h-5 text-stone-600" /> Storno okna a předstih změn
                                            </h3>
                                            <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 w-fit">
                                                6denní okno (24h–7d) = {stats.sixDayWindowMetrics.cancellationsCount} storen
                                            </span>
                                        </div>
                                        <p className="text-xs text-stone-500 mb-3">Rozdělení storen podle předstihu před začátkem rezervace.</p>
                                        
                                        <div className="h-48 w-full flex items-center">
                                            <ResponsiveContainer width="100%" height="100%">
                                                <PieChart>
                                                    <Pie data={stats.cancellationLeadTimeData} cx="50%" cy="50%" innerRadius={48} outerRadius={78} paddingAngle={3} dataKey="value">
                                                        {stats.cancellationLeadTimeData.map((entry, index) => (
                                                            <Cell key={`cell-${index}`} fill={entry.color} />
                                                        ))}
                                                    </Pie>
                                                    <Tooltip 
                                                        formatter={(value: any, name: any, item: any) => [
                                                            `${value}× rezervací (${((item?.payload?.price || 0)).toLocaleString()} Kč)`,
                                                            name
                                                        ]}
                                                    />
                                                    <Legend verticalAlign="middle" align="right" layout="vertical" iconType="circle" />
                                                </PieChart>
                                            </ResponsiveContainer>
                                        </div>
                                    </div>
                                </div>

                                {/* DEDICATED 6-DAY WINDOW ANALYTICS (24h až 7 dní před akcí) */}
                                <div className="bg-gradient-to-br from-amber-50/60 via-white to-orange-50/40 p-6 rounded-2xl border-2 border-amber-200/80 shadow-sm">
                                    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-4 border-b border-amber-100">
                                        <div>
                                            <div className="flex items-center gap-2">
                                                <span className="p-2 rounded-xl bg-amber-500 text-white shadow-sm">
                                                    <Clock className="w-5 h-5" />
                                                </span>
                                                <h3 className="text-lg font-bold text-stone-900">
                                                    Rizikové 6denní okno změn (24h až 7 dní před akcí)
                                                </h3>
                                            </div>
                                            <p className="text-xs text-stone-600 mt-1 max-w-2xl leading-relaxed">
                                                Období 6 dnů před 24h uzávěrkou: Klient/lektor má stále nárok na bezplatné zrušení či přesun (100% refundaci), 
                                                ale uvolněný sál 2–7 dní před začátkem se již velmi obtížně znovu obsazuje.
                                            </p>
                                        </div>
                                        <div className="flex items-center gap-2">
                                            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-amber-100 text-amber-900 border border-amber-300 shadow-xs">
                                                Kritická zóna pro storno poplatky
                                            </span>
                                        </div>
                                    </div>

                                    {/* 4 KPI Cards for the 6-Day Window */}
                                    <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mt-5">
                                        <div className="bg-white p-4 rounded-xl border border-amber-200 shadow-xs">
                                            <div className="text-xs font-semibold text-stone-500 uppercase tracking-wide">Celkem změn v okně</div>
                                            <div className="text-2xl font-bold text-amber-700 mt-1">
                                                {stats.sixDayWindowMetrics.totalChangesCount}×
                                            </div>
                                            <div className="text-[11px] text-stone-400 mt-0.5">storna i přesuny dohromady</div>
                                        </div>

                                        <div className="bg-white p-4 rounded-xl border border-stone-200 shadow-xs">
                                            <div className="text-xs font-semibold text-stone-500 uppercase tracking-wide flex items-center gap-1">
                                                <XCircle className="w-3.5 h-3.5 text-red-500" /> Zrušeno v okně
                                            </div>
                                            <div className="text-2xl font-bold text-stone-900 mt-1">
                                                {stats.sixDayWindowMetrics.cancellationsCount}×
                                            </div>
                                            <div className="text-[11px] text-stone-500 font-medium mt-0.5">
                                                {stats.sixDayWindowMetrics.cancellationsValue.toLocaleString()} Kč uvolněno
                                            </div>
                                        </div>

                                        <div 
                                            className="bg-white p-4 rounded-xl border border-stone-200 shadow-xs cursor-pointer hover:border-indigo-400 hover:shadow-sm transition-all"
                                            onClick={() => setActiveTab('reschedules')}
                                            title="Klikněte pro zobrazení kompletního auditu přesunů"
                                        >
                                            <div className="text-xs font-semibold text-stone-500 uppercase tracking-wide flex items-center justify-between">
                                                <span className="flex items-center gap-1">
                                                    <RefreshCw className="w-3.5 h-3.5 text-indigo-500" /> Přesunuto v okně
                                                </span>
                                                <span className="text-[10px] text-indigo-600 font-bold hover:underline">Audit →</span>
                                            </div>
                                            <div className="text-2xl font-bold text-stone-900 mt-1">
                                                {stats.sixDayWindowMetrics.reschedulesCount}×
                                            </div>
                                            <div className="text-[11px] text-stone-500 font-medium mt-0.5">
                                                {stats.sixDayWindowMetrics.reschedulesValue.toLocaleString()} Kč v termínech
                                            </div>
                                        </div>

                                        <div className="bg-white p-4 rounded-xl border border-stone-200 shadow-xs">
                                            <div className="text-xs font-semibold text-stone-500 uppercase tracking-wide">Ohrožená tržba sálů</div>
                                            <div className="text-2xl font-bold text-red-600 mt-1">
                                                {stats.sixDayWindowMetrics.totalChangesValue.toLocaleString()} Kč
                                            </div>
                                            <div className="text-[11px] text-stone-400 mt-0.5">celková hodnota dotčených slotů</div>
                                        </div>
                                    </div>

                                    {/* Callout button to full Reschedule Audit */}
                                    <div className="mt-4 p-3 bg-white/90 rounded-xl border border-amber-200/90 flex items-center justify-between flex-wrap gap-2 text-xs">
                                        <div className="flex items-center gap-2 text-stone-700">
                                            <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0" />
                                            <span>
                                                Chcete podrobně sledovat přeobjednání a odhalit případná storna po přesunu termínu?
                                            </span>
                                        </div>
                                        <button
                                            type="button"
                                            onClick={() => setActiveTab('reschedules')}
                                            className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-bold text-xs transition-colors flex items-center gap-1.5 shadow-xs"
                                        >
                                            <RefreshCw className="w-3.5 h-3.5" />
                                            Otevřít Audit a monitoring přesunů ({rescheduleAuditData.totalCount}×)
                                        </button>
                                    </div>

                                    {/* Expandable list of specific bookings */}
                                    <div className="mt-5 pt-4 border-t border-amber-200/70">
                                        <div className="flex items-center justify-between">
                                            <button
                                                type="button"
                                                onClick={() => setShow6DayWindowDetails(!show6DayWindowDetails)}
                                                className="flex items-center gap-2 text-xs font-bold text-stone-800 hover:text-amber-700 transition-colors"
                                            >
                                                {show6DayWindowDetails ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                                                <span>
                                                    {show6DayWindowDetails ? 'Skrýt detail termínů' : `Zobrazit konkrétní termíny v 6denním okně (${stats.sixDayWindowMetrics.items.length})`}
                                                </span>
                                            </button>
                                            <span className="text-[11px] text-stone-500">
                                                Řazeno od nejkratšího předstihu (blíže k 24h uzávěrce)
                                            </span>
                                        </div>

                                        {show6DayWindowDetails && (
                                            <div className="mt-3 overflow-x-auto bg-white rounded-xl border border-stone-200">
                                                {stats.sixDayWindowMetrics.items.length === 0 ? (
                                                    <div className="p-6 text-center text-xs text-stone-500 font-medium">
                                                        V tomto 6denním rizikovém okně zatím nedošlo k žádnému zrušení ani přesunu termínu.
                                                    </div>
                                                ) : (
                                                    <table className="w-full text-left text-xs">
                                                        <thead className="bg-stone-50 text-stone-500 font-bold border-b border-stone-200">
                                                            <tr>
                                                                <th className="py-2.5 px-4">Typ změny</th>
                                                                <th className="py-2.5 px-4">Lektor</th>
                                                                <th className="py-2.5 px-4">Původní termín</th>
                                                                <th className="py-2.5 px-4">Místnost</th>
                                                                <th className="py-2.5 px-4">Předstih změny</th>
                                                                <th className="py-2.5 px-4 text-right">Hodnota</th>
                                                            </tr>
                                                        </thead>
                                                        <tbody className="divide-y divide-stone-100 font-medium">
                                                            {stats.sixDayWindowMetrics.items.map((item, idx) => (
                                                                <tr key={`${item.id}-${idx}`} className="hover:bg-amber-50/40 transition-colors">
                                                                    <td className="py-2.5 px-4">
                                                                        {item.type === 'cancellation' ? (
                                                                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold bg-red-100 text-red-700">
                                                                                <X className="w-3 h-3" /> Zrušeno
                                                                            </span>
                                                                        ) : (
                                                                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold bg-indigo-100 text-indigo-700">
                                                                                <RefreshCw className="w-3 h-3" /> Přesunuto
                                                                            </span>
                                                                        )}
                                                                    </td>
                                                                    <td className="py-2.5 px-4 font-bold text-stone-900">{item.practitionerName}</td>
                                                                    <td className="py-2.5 px-4 text-stone-700">{formatLocalDate(item.date)} v {item.time}</td>
                                                                    <td className="py-2.5 px-4">
                                                                        <span className={`inline-flex px-1.5 py-0.5 rounded text-[10px] font-bold ${item.room === 1 ? 'bg-purple-50 text-purple-700' : 'bg-blue-50 text-blue-700'}`}>
                                                                            {item.room === 1 ? 'Malá (R1)' : 'Velká (R2)'}
                                                                        </span>
                                                                    </td>
                                                                    <td className="py-2.5 px-4">
                                                                        <span className="font-bold text-amber-800">
                                                                            {item.daysAhead} dne předem
                                                                        </span>
                                                                        <span className="text-stone-400 text-[10px] ml-1">
                                                                            ({Math.round(item.diffHours)} h)
                                                                        </span>
                                                                    </td>
                                                                    <td className="py-2.5 px-4 text-right font-bold text-stone-900">
                                                                        {item.price.toLocaleString()} Kč
                                                                    </td>
                                                                </tr>
                                                            ))}
                                                        </tbody>
                                                    </table>
                                                )}
                                            </div>
                                        )}
                                    </div>
                                </div>
                            </div>

                            {/* SECTION 2.5: NAPLNĚNOST MÍSTNOSTÍ + STORNA LEKTORŮ */}
                            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                                {/* Naplněnost místností */}
                                <div className="bg-white p-6 rounded-xl border border-stone-200 shadow-sm">
                                    <div className="flex items-start justify-between mb-1">
                                        <h3 className="text-lg font-bold text-stone-900 flex items-center gap-2">
                                            <BoxSelect className="w-5 h-5 text-indigo-600" /> Naplněnost místností
                                        </h3>
                                        <span className="text-[11px] font-semibold bg-indigo-50 text-indigo-700 px-2 py-0.5 rounded-full border border-indigo-100">
                                            Včetně sanitárních pauz
                                        </span>
                                    </div>
                                    <p className="text-xs text-stone-500 mb-3">% celkového blokovaného času z provozní doby (08–24 h = 16 h/den × dny v měsíci).</p>
                                    
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-3">
                                        <div className="bg-amber-50/70 border border-amber-200 rounded-xl p-3.5">
                                            <div className="flex items-center justify-between">
                                                <span className="text-xs font-bold text-amber-900 uppercase tracking-wide">M1 (Malá)</span>
                                                <span className="text-[11px] text-stone-500">{stats.currentOccupancy.name}</span>
                                            </div>
                                            <div className="text-2xl font-black text-stone-900 mt-1">{stats.currentOccupancy.M1}%</div>
                                            <div className="mt-2 pt-2 border-t border-amber-200/60 flex flex-col gap-0.5 text-xs">
                                                <div className="flex justify-between text-stone-600">
                                                    <span>Čisté rezervace:</span>
                                                    <span className="font-bold text-stone-800">{stats.currentOccupancy.M1_pure}%</span>
                                                </div>
                                                <div className="flex justify-between text-amber-900">
                                                    <span>Sanitární pauzy:</span>
                                                    <span className="font-bold">{stats.currentOccupancy.M1_clean}%</span>
                                                </div>
                                            </div>
                                        </div>

                                        <div className="bg-stone-50 border border-stone-200 rounded-xl p-3.5">
                                            <div className="flex items-center justify-between">
                                                <span className="text-xs font-bold text-stone-800 uppercase tracking-wide">M2 (Velká)</span>
                                                <span className="text-[11px] text-stone-500">{stats.currentOccupancy.name}</span>
                                            </div>
                                            <div className="text-2xl font-black text-stone-900 mt-1">{stats.currentOccupancy.M2}%</div>
                                            <div className="mt-2 pt-2 border-t border-stone-200 flex flex-col gap-0.5 text-xs">
                                                <div className="flex justify-between text-stone-600">
                                                    <span>Čisté rezervace:</span>
                                                    <span className="font-bold text-stone-800">{stats.currentOccupancy.M2_pure}%</span>
                                                </div>
                                                <div className="flex justify-between text-stone-800">
                                                    <span>Sanitární pauzy:</span>
                                                    <span className="font-bold">{stats.currentOccupancy.M2_clean}%</span>
                                                </div>
                                            </div>
                                        </div>
                                    </div>

                                    <div className="bg-indigo-50/60 rounded-lg px-3 py-2 text-[11px] text-indigo-900 border border-indigo-100/80 mb-4 flex items-start gap-1.5">
                                        <span className="font-bold shrink-0">Poznámka:</span>
                                        <span>Sanitární pauzy (30 min stejný lektor / 60 min střídání) jsou započteny do celkové obsazenosti jako reálně blokovaný čas kapacity.</span>
                                    </div>

                                    <div className="h-52">
                                        <ResponsiveContainer width="100%" height="100%">
                                            <BarChart data={stats.occupancyTrend}>
                                                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                                                <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{fontSize: 12}} />
                                                <YAxis axisLine={false} tickLine={false} tick={{fontSize: 12}} unit="%" domain={[0, 100]} />
                                                <Tooltip 
                                                    cursor={{fill: '#f1f5f9'}} 
                                                    contentStyle={{borderRadius: '8px', border: 'none', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)'}} 
                                                    formatter={(v: any, n: any, item: any) => {
                                                        const p = item?.payload;
                                                        if (n === 'M1 (Malá)' && p) {
                                                            return [`${v}% (čisté: ${p.M1_pure}%, úklid: ${p.M1_clean}%)`, n];
                                                        }
                                                        if (n === 'M2 (Velká)' && p) {
                                                            return [`${v}% (čisté: ${p.M2_pure}%, úklid: ${p.M2_clean}%)`, n];
                                                        }
                                                        return [`${v} %`, n];
                                                    }} 
                                                />
                                                <Legend />
                                                <Bar name="M1 (Malá)" dataKey="M1" fill="#ba8a5b" radius={[4, 4, 0, 0]} />
                                                <Bar name="M2 (Velká)" dataKey="M2" fill="#7a573d" radius={[4, 4, 0, 0]} />
                                            </BarChart>
                                        </ResponsiveContainer>
                                    </div>
                                </div>

                                {/* Kdo dělá nejvíc storen – s měsíčním filtrem a hodnotou v Kč */}
                                <div className="bg-white p-6 rounded-xl border border-stone-200 shadow-sm space-y-4">
                                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                                        <div>
                                            <h3 className="text-lg font-bold text-stone-900 flex items-center gap-2">
                                                <AlertTriangle className="w-5 h-5 text-red-500" /> Storna lektorů dle měsíců
                                            </h3>
                                            <p className="text-xs text-stone-500 mt-0.5">
                                                Přehled počtu a finanční hodnoty (v Kč) zrušených rezervací pro jednotlivé lektory.
                                            </p>
                                        </div>

                                        {/* Výběr měsíce & odkaz na Audit storna */}
                                        <div className="flex flex-wrap items-center gap-2">
                                            <button
                                                onClick={() => setActiveTab('cancellations')}
                                                className="text-xs font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 px-3 py-1.5 rounded-lg transition-colors flex items-center gap-1.5"
                                            >
                                                <Percent className="w-3.5 h-3.5" /> Detailní Audit (0% / 50% / 100%)
                                            </button>
                                            <select
                                                value={stornoSelectedMonth}
                                                onChange={(e) => {
                                                    setStornoSelectedMonth(e.target.value);
                                                    setExpandedStornoLecturer(null);
                                                }}
                                                className="bg-stone-50 border border-stone-300 text-stone-800 text-xs font-semibold rounded-lg px-3 py-1.5 focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                            >
                                                {stats.monthlyStornoReports.map(rep => (
                                                    <option key={rep.key} value={rep.key}>
                                                        {rep.label}
                                                    </option>
                                                ))}
                                            </select>
                                        </div>
                                    </div>

                                    {/* Souhrnná lišta za vybraný měsíc */}
                                    {selectedStornoReport && (
                                        <div className="bg-red-50/70 border border-red-200/80 rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-3">
                                            <div className="flex items-center gap-2">
                                                <span className="text-xs font-bold text-red-900 uppercase tracking-wide">
                                                    {selectedStornoReport.label}:
                                                </span>
                                                <span className="text-xs text-red-700">
                                                    Celkem stornováno <strong className="font-bold text-red-950">{selectedStornoReport.totalStornoValue.toLocaleString()} Kč</strong>
                                                </span>
                                                <span className="text-xs text-stone-300">•</span>
                                                <span className="text-xs text-stone-600">
                                                    {selectedStornoReport.totalStornoCount} zrušených lekcí
                                                </span>
                                            </div>
                                            <div className="text-[11px] text-red-800 font-medium">
                                                {selectedStornoReport.practitioners.length} lektorů se stornem
                                            </div>
                                        </div>
                                    )}

                                    {/* Tabulka lektorů */}
                                    {!selectedStornoReport || selectedStornoReport.practitioners.length === 0 ? (
                                        <div className="text-center py-8 text-stone-400 text-sm">
                                            V tomto období nejsou evidována žádná storna. 🎉
                                        </div>
                                    ) : (
                                        <div className="space-y-2">
                                            <div className="grid grid-cols-[1fr_auto_auto_auto] gap-x-3 text-[11px] font-bold text-stone-400 uppercase tracking-wide pb-2 border-b border-stone-100">
                                                <span>Lektor</span>
                                                <span className="text-right">Hodnota storna</span>
                                                <span className="text-right">Počet</span>
                                                <span className="text-right">Míra</span>
                                            </div>

                                            <div className="divide-y divide-stone-100">
                                                {selectedStornoReport.practitioners.map((p) => {
                                                    const isExpanded = expandedStornoLecturer === p.name;
                                                    return (
                                                        <div key={p.name} className="py-2.5">
                                                            <div 
                                                                onClick={() => setExpandedStornoLecturer(isExpanded ? null : p.name)}
                                                                className="grid grid-cols-[1fr_auto_auto_auto] gap-x-3 items-center cursor-pointer hover:bg-stone-50/80 p-1.5 -mx-1.5 rounded-lg transition-colors"
                                                            >
                                                                <div className="flex items-center gap-1.5 min-w-0">
                                                                    <span className="text-stone-400 text-xs">
                                                                        {isExpanded ? '▾' : '▸'}
                                                                    </span>
                                                                    <span className="text-sm font-semibold text-stone-800 truncate">
                                                                        {p.name}
                                                                    </span>
                                                                </div>

                                                                <span className="text-sm font-bold text-red-600 text-right">
                                                                    {p.stornoValue.toLocaleString()} Kč
                                                                </span>

                                                                <span className="text-xs text-stone-600 text-right">
                                                                    {p.stornoCount}× <span className="text-stone-400">/ {p.totalCount}</span>
                                                                </span>

                                                                <span className={`text-xs font-bold px-2 py-0.5 rounded-full justify-self-end ${
                                                                    p.rate >= 30 ? 'bg-red-100 text-red-700' : p.rate >= 15 ? 'bg-amber-100 text-amber-700' : 'bg-stone-100 text-stone-600'
                                                                }`}>
                                                                    {p.rate}%
                                                                </span>
                                                            </div>

                                                            {/* Rozbalovací detail zrušených rezervací lektora */}
                                                            {isExpanded && p.bookings.length > 0 && (
                                                                <div className="mt-2 ml-5 p-3 bg-stone-50 rounded-xl border border-stone-200 space-y-1.5 text-xs">
                                                                    <div className="font-bold text-stone-700 mb-1">
                                                                        Konkrétní stornované termíny lektora ({p.bookings.length}):
                                                                    </div>
                                                                    {p.bookings.map((b: any, idx: number) => {
                                                                        const dateParts = (b.date || '').split('-');
                                                                        const dateFormatted = dateParts.length === 3 ? `${dateParts[2]}.${dateParts[1]}.${dateParts[0]}` : b.date;
                                                                        return (
                                                                            <div key={b.id || idx} className="flex items-center justify-between py-1 border-b border-stone-200/50 last:border-none">
                                                                                <span className="text-stone-700">
                                                                                    <strong>{dateFormatted}</strong> v {b.time} · {b.room === 1 ? 'M1 (Malá)' : 'M2 (Velká)'}
                                                                                </span>
                                                                                <span className="font-bold text-red-700">
                                                                                    {b.price.toLocaleString()} Kč
                                                                                </span>
                                                                            </div>
                                                                        );
                                                                    })}
                                                                </div>
                                                            )}
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        </div>
                                    )}
                                </div>
                            </div>

                    {/* SECTION 3: UTILIZATION (Heatmap & Pies) */}
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                         <div className="bg-white p-6 rounded-xl border border-stone-200 shadow-sm">
                            <h3 className="text-lg font-bold text-stone-900 mb-6 flex items-center gap-2">
                                <Clock className="w-5 h-5 text-indigo-600" /> Vytíženost v čase (Peak Hours)
                            </h3>
                            <div className="h-64">
                                <ResponsiveContainer width="100%" height="100%">
                                    <AreaChart data={stats.peakHoursData}>
                                        <defs>
                                            <linearGradient id="colorCount" x1="0" y1="0" x2="0" y2="1">
                                                <stop offset="5%" stopColor="#6366f1" stopOpacity={0.8}/>
                                                <stop offset="95%" stopColor="#6366f1" stopOpacity={0}/>
                                            </linearGradient>
                                        </defs>
                                        <CartesianGrid strokeDasharray="3 3" vertical={false} />
                                        <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{fontSize: 12}} />
                                        <YAxis axisLine={false} tickLine={false} tick={{fontSize: 12}} />
                                        <Tooltip contentStyle={{ borderRadius: '8px', border: 'none', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)' }} />
                                        <Area type="monotone" dataKey="count" stroke="#6366f1" fillOpacity={1} fill="url(#colorCount)" />
                                    </AreaChart>
                                </ResponsiveContainer>
                            </div>
                        </div>

                        <div className="bg-white p-6 rounded-xl border border-stone-200 shadow-sm flex flex-col items-center">
                            <h3 className="text-lg font-bold text-stone-900 mb-2 w-full text-left flex items-center gap-2">
                                <Layers className="w-5 h-5 text-stone-600" /> Preference Vybavení vs. Místností
                            </h3>
                            <div className="h-64 w-full flex gap-4">
                                <div className="flex-1">
                                    <p className="text-xs text-center font-bold text-stone-400 mb-2">VYBAVENÍ</p>
                                    <ResponsiveContainer width="100%" height="100%">
                                        <PieChart>
                                            <Pie data={stats.equipmentData} cx="50%" cy="50%" innerRadius={30} outerRadius={50} dataKey="value">
                                                {stats.equipmentData.map((entry, index) => <Cell key={index} fill={entry.color} />)}
                                            </Pie>
                                            <Tooltip />
                                            <Legend verticalAlign="bottom" height={36} iconType="circle" />
                                        </PieChart>
                                    </ResponsiveContainer>
                                </div>
                                <div className="flex-1">
                                    <p className="text-xs text-center font-bold text-stone-400 mb-2">MÍSTNOSTI</p>
                                    <ResponsiveContainer width="100%" height="100%">
                                        <PieChart>
                                            <Pie data={stats.roomData} cx="50%" cy="50%" innerRadius={30} outerRadius={50} dataKey="value">
                                                {stats.roomData.map((entry, index) => <Cell key={index} fill={entry.color} />)}
                                            </Pie>
                                            <Tooltip />
                                            <Legend verticalAlign="bottom" height={36} iconType="circle" />
                                        </PieChart>
                                    </ResponsiveContainer>
                                </div>
                            </div>
                        </div>
                    </div>
                </>
            )}

            <div className="bg-white p-6 rounded-xl border border-emerald-200 shadow-sm flex flex-col items-center justify-center py-10 mt-8">
                <div className="w-16 h-16 bg-emerald-50 text-emerald-600 rounded-full flex items-center justify-center mb-4">
                    <Users className="w-8 h-8" />
                </div>
                <h3 className="text-xl font-bold text-stone-900">Synchronizace lektorů</h3>
                <p className="text-stone-500 mb-6 max-w-md text-center text-sm">
                    Přepíše lektory v databázi aktuální konfigurací (PINy, e-maily, fotky, role).
                    Použij po úpravě seznamu lektorů, aby se změny projevily.
                </p>
                <button
                    onClick={async () => {
                        if (!window.confirm('Přepsat lektory v databázi aktuální konfigurací? Aktualizuje PINy, e-maily, fotky a role u všech lektorů.')) return;
                        try {
                            const res = await fetch('/api/admin/sync-practitioners', {
                                method: 'POST',
                                headers: { 'Authorization': `Bearer ${useStore.getState().token}` }
                            });
                            const data = await res.json();
                            if (!res.ok) throw new Error(data.error || 'Synchronizace selhala.');
                            addToast('success', 'Hotovo', `Synchronizováno ${data.count} lektorů. Obnovuji stránku…`);
                            setTimeout(() => window.location.reload(), 1200);
                        } catch (e: any) {
                            addToast('error', 'Chyba', e.message || 'Synchronizace selhala.');
                        }
                    }}
                    className="bg-emerald-600 text-white px-6 py-3 rounded-lg hover:bg-emerald-700 transition-colors font-medium flex items-center gap-2"
                >
                    <Users className="w-4 h-4" /> Synchronizovat lektory z konfigurace
                </button>
            </div>

            <div className="bg-white p-6 rounded-xl border border-stone-200 shadow-sm flex flex-col items-center justify-center py-12 mt-8">
                <div className="w-16 h-16 bg-red-50 text-red-600 rounded-full flex items-center justify-center mb-4">
                    <AlertTriangle className="w-8 h-8" />
                </div>
                <h3 className="text-xl font-bold text-stone-900">Správa Dat</h3>
                <p className="text-stone-500 mb-6 max-w-md text-center text-sm">Vynulováním nevratně odstraníte všechny rezervace, události a registrace z databáze.</p>
                <button
                    onClick={() => {
                        // Dvojité potvrzení + nutnost napsat přesně SMAZAT, aby nešlo omylem
                        if (!window.confirm('Opravdu chcete NEVRATNĚ smazat všechny rezervace, události a registrace? Tuto akci nelze vzít zpět.')) return;
                        const typed = window.prompt('Pro potvrzení napište velkými písmeny: SMAZAT');
                        if (typed === null) return;
                        if (typed.trim() !== 'SMAZAT') {
                            addToast('info', 'Zrušeno', 'Text nesouhlasí, data nebyla smazána.');
                            return;
                        }
                        useStore.getState().resetData();
                    }}
                    className="bg-red-600 text-white px-6 py-3 rounded-lg hover:bg-red-700 transition-colors font-medium"
                >
                    Vynulovat Všechna Data
                </button>
            </div>
            </div>
            )}

            {/* === RESCHEDULE AUDIT & MONITORING TAB === */}
            {activeTab === 'reschedules' && (
                <div className="space-y-6 animate-in slide-in-from-bottom-2 fade-in">
                    {/* Header info banner */}
                    <div className="bg-gradient-to-r from-indigo-900 via-indigo-800 to-indigo-950 text-white p-6 rounded-2xl shadow-md border border-indigo-700/50 flex flex-col md:flex-row md:items-center justify-between gap-4">
                        <div>
                            <div className="flex items-center gap-2 mb-2">
                                <span className="bg-amber-400 text-stone-900 text-[11px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full shadow-xs">
                                    Monitoring & Ochrana studia
                                </span>
                                <span className="text-indigo-200 text-xs">
                                    Reálné sledování chování po zavedení 1× bezplatného přeobjednání
                                </span>
                            </div>
                            <h2 className="text-2xl font-bold font-heading flex items-center gap-2.5">
                                <RefreshCw className="w-6 h-6 text-amber-400" />
                                Audit a monitoring přesunů termínů
                            </h2>
                            <p className="text-indigo-200 text-xs mt-1.5 max-w-2xl leading-relaxed">
                                Kompletní přehled o všech přeobjednaných rezervacích, předstihu před původním termínem a automatická detekce 
                                podezřelých storen (např. posun do budoucna a následné storno pro získání 100% refundace).
                            </p>
                        </div>
                        <div className="flex md:flex-col items-center md:items-end justify-between gap-2 border-t md:border-t-0 md:border-l border-indigo-700/60 pt-3 md:pt-0 md:pl-6">
                            <div className="text-left md:text-right">
                                <div className="text-3xl font-extrabold text-amber-400 font-heading">
                                    {rescheduleAuditData.totalCount}×
                                </div>
                                <div className="text-xs text-indigo-200">
                                    Celkem přesunů v historii ({rescheduleAuditData.totalValue.toLocaleString()} Kč)
                                </div>
                            </div>
                            {rescheduleAuditData.suspiciousCount > 0 && (
                                <div className="inline-flex items-center gap-1.5 px-3 py-1 bg-red-500/20 text-red-200 border border-red-500/40 rounded-full text-xs font-bold animate-pulse">
                                    <AlertTriangle className="w-3.5 h-3.5 text-red-400" />
                                    {rescheduleAuditData.suspiciousCount} {rescheduleAuditData.suspiciousCount === 1 ? 'storno' : 'storna'} po přesunu!
                                </div>
                            )}
                        </div>
                    </div>

                    {/* 5 KPI Metric Cards */}
                    <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
                        <div className="bg-white p-4 rounded-xl border border-stone-200 shadow-xs">
                            <div className="text-xs font-semibold text-stone-500 uppercase tracking-wide flex items-center gap-1.5">
                                <RefreshCw className="w-3.5 h-3.5 text-indigo-600" /> Celkem přesunů
                            </div>
                            <div className="text-2xl font-bold text-stone-900 mt-1">
                                {rescheduleAuditData.totalCount}×
                            </div>
                            <div className="text-[11px] text-stone-500 font-medium mt-0.5">
                                {rescheduleAuditData.totalValue.toLocaleString()} Kč hodnota
                            </div>
                        </div>

                        <div className={`p-4 rounded-xl border shadow-xs ${rescheduleAuditData.suspiciousCount > 0 ? 'bg-red-50/70 border-red-300 ring-1 ring-red-300' : 'bg-white border-stone-200'}`}>
                            <div className="text-xs font-semibold uppercase tracking-wide flex items-center gap-1.5 text-red-700">
                                <AlertTriangle className="w-3.5 h-3.5 text-red-600" /> Zrušeno po přesunu
                            </div>
                            <div className="text-2xl font-bold text-red-700 mt-1">
                                {rescheduleAuditData.suspiciousCount}×
                            </div>
                            <div className="text-[11px] text-red-600 font-medium mt-0.5">
                                {rescheduleAuditData.suspiciousCount > 0 ? `${rescheduleAuditData.suspiciousValue.toLocaleString()} Kč podezřelých storen` : 'Žádné podezřelé storno'}
                            </div>
                        </div>

                        <div className="bg-white p-4 rounded-xl border border-stone-200 shadow-xs">
                            <div className="text-xs font-semibold text-stone-500 uppercase tracking-wide flex items-center gap-1.5">
                                <Clock className="w-3.5 h-3.5 text-red-500" /> Pozdní přesun (&lt; 24h)
                            </div>
                            <div className="text-2xl font-bold text-red-600 mt-1">
                                {rescheduleAuditData.lateCount}×
                            </div>
                            <div className="text-[11px] text-stone-400 mt-0.5">
                                termín uvolněn na poslední chvíli
                            </div>
                        </div>

                        <div className="bg-white p-4 rounded-xl border border-stone-200 shadow-xs">
                            <div className="text-xs font-semibold text-stone-500 uppercase tracking-wide flex items-center gap-1.5">
                                <Clock className="w-3.5 h-3.5 text-amber-500" /> Okno 24h – 7 dní
                            </div>
                            <div className="text-2xl font-bold text-amber-700 mt-1">
                                {rescheduleAuditData.sixDayCount}×
                            </div>
                            <div className="text-[11px] text-stone-400 mt-0.5">
                                rizikovější na re-obsazení sálu
                            </div>
                        </div>

                        <div className="bg-white p-4 rounded-xl border border-stone-200 shadow-xs col-span-2 lg:col-span-1">
                            <div className="text-xs font-semibold text-stone-500 uppercase tracking-wide flex items-center gap-1.5">
                                <CheckCircle className="w-3.5 h-3.5 text-emerald-600" /> Včasné (&gt; 7 dní)
                            </div>
                            <div className="text-2xl font-bold text-emerald-700 mt-1">
                                {rescheduleAuditData.safeCount}×
                            </div>
                            <div className="text-[11px] text-stone-400 mt-0.5">
                                bezpečný předstih pro studio
                            </div>
                        </div>
                    </div>

                    {/* Educational / Explanatory card for Eva */}
                    <div className="bg-amber-50/70 border border-amber-200 p-4 rounded-xl text-xs text-amber-950 space-y-2">
                        <div className="font-bold flex items-center gap-1.5 text-amber-900 text-sm">
                            <ShieldAlert className="w-4 h-4 text-amber-700" />
                            Jak tento monitoring chrání Centrum Unity před zneužitím:
                        </div>
                        <p className="leading-relaxed">
                            <strong>Garance 1× bezplatného přesunu</strong> slouží lektorům pro případ, že klient náhle onemocní, aby rezervace nepropadla. 
                            <strong>Riziko zneužití:</strong> Kdyby lektor zjistil, že klient nemůže přijít a do začátku zbývá méně než 24 h (kdy by storno stálo 100 %), mohl by termín přesunout o měsíc dopředu a z nového termínu ho ihned zrušit se 100% vrácením peněz.
                        </p>
                        <p className="leading-relaxed">
                            <strong>Strategie:</strong> Nyní tento audit v reálném čase monitoruje každý přesun a označuje podezřelá storna červeným štítkem <strong>🚨 ZRUŠENO PO PŘESUNU</strong>. Na základě reálných dat vyhodnotíme, zda je nutné zavést automatické uzamčení storno poplatku k původnímu termínu.
                        </p>
                    </div>

                    {/* Practitioner Summary Table */}
                    {rescheduleAuditData.practitionerSummary.length > 0 && (
                        <div className="bg-white p-5 rounded-xl border border-stone-200 shadow-xs space-y-3">
                            <h3 className="text-sm font-bold text-stone-900 flex items-center gap-2">
                                <Users className="w-4 h-4 text-indigo-600" />
                                Přehled využití přesunů podle lektorů
                            </h3>
                            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
                                {rescheduleAuditData.practitionerSummary.map(ps => (
                                    <div 
                                        key={ps.name}
                                        onClick={() => {
                                            setReschedulePractitionerFilter(reschedulePractitionerFilter === ps.name ? 'all' : ps.name);
                                        }}
                                        className={`p-3 rounded-xl border transition-all cursor-pointer ${
                                            reschedulePractitionerFilter === ps.name 
                                                ? 'bg-indigo-50/70 border-indigo-400 ring-2 ring-indigo-200' 
                                                : 'bg-stone-50/60 border-stone-200 hover:bg-stone-100/70'
                                        }`}
                                    >
                                        <div className="flex items-center justify-between">
                                            <span className="font-bold text-stone-900 text-xs truncate max-w-[150px]">
                                                {ps.name}
                                            </span>
                                            <span className="text-xs font-extrabold px-2 py-0.5 bg-white rounded-md border border-stone-200 text-indigo-700">
                                                {ps.total}×
                                            </span>
                                        </div>
                                        <div className="flex items-center gap-3 mt-2 text-[11px] text-stone-600">
                                            <span>Pozdní: <strong className={ps.late > 0 ? 'text-red-600' : 'text-stone-700'}>{ps.late}</strong></span>
                                            <span>Storna: <strong className={ps.suspicious > 0 ? 'text-red-700 bg-red-100 px-1 rounded' : 'text-stone-700'}>{ps.suspicious}</strong></span>
                                            <span className="ml-auto text-stone-500 font-medium">{ps.totalValue.toLocaleString()} Kč</span>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Filter toolbar & Search */}
                    <div className="bg-white p-4 rounded-xl border border-stone-200 shadow-xs flex flex-col md:flex-row gap-3 items-stretch md:items-center justify-between">
                        <div className="flex flex-wrap items-center gap-1.5">
                            <button
                                onClick={() => setRescheduleFilterType('all')}
                                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                                    rescheduleFilterType === 'all' 
                                        ? 'bg-indigo-600 text-white shadow-xs' 
                                        : 'bg-stone-100 text-stone-600 hover:bg-stone-200'
                                }`}
                            >
                                Všechny ({rescheduleAuditData.totalCount})
                            </button>
                            <button
                                onClick={() => setRescheduleFilterType('suspicious')}
                                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors flex items-center gap-1 ${
                                    rescheduleFilterType === 'suspicious' 
                                        ? 'bg-red-600 text-white shadow-xs' 
                                        : rescheduleAuditData.suspiciousCount > 0 
                                            ? 'bg-red-100 text-red-700 hover:bg-red-200 border border-red-200' 
                                            : 'bg-stone-100 text-stone-600 hover:bg-stone-200'
                                }`}
                            >
                                🚨 Zrušeno po přesunu ({rescheduleAuditData.suspiciousCount})
                            </button>
                            <button
                                onClick={() => setRescheduleFilterType('late')}
                                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                                    rescheduleFilterType === 'late' 
                                        ? 'bg-red-600 text-white shadow-xs' 
                                        : 'bg-stone-100 text-stone-600 hover:bg-stone-200'
                                }`}
                            >
                                🔴 Pozdní &lt; 24h ({rescheduleAuditData.lateCount})
                            </button>
                            <button
                                onClick={() => setRescheduleFilterType('sixDay')}
                                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                                    rescheduleFilterType === 'sixDay' 
                                        ? 'bg-amber-600 text-white shadow-xs' 
                                        : 'bg-stone-100 text-stone-600 hover:bg-stone-200'
                                }`}
                            >
                                🟡 24h – 7 dní ({rescheduleAuditData.sixDayCount})
                            </button>
                            <button
                                onClick={() => setRescheduleFilterType('safe')}
                                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                                    rescheduleFilterType === 'safe' 
                                        ? 'bg-emerald-600 text-white shadow-xs' 
                                        : 'bg-stone-100 text-stone-600 hover:bg-stone-200'
                                }`}
                            >
                                🟢 &gt; 7 dní ({rescheduleAuditData.safeCount})
                            </button>
                            <button
                                onClick={() => setRescheduleFilterType('active')}
                                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                                    rescheduleFilterType === 'active' 
                                        ? 'bg-stone-800 text-white shadow-xs' 
                                        : 'bg-stone-100 text-stone-600 hover:bg-stone-200'
                                }`}
                            >
                                Jen aktivní ({rescheduleAuditData.activeCount})
                            </button>
                        </div>

                        <div className="flex items-center gap-2">
                            {/* Practitioner dropdown */}
                            <select
                                value={reschedulePractitionerFilter}
                                onChange={(e) => setReschedulePractitionerFilter(e.target.value)}
                                className="px-3 py-1.5 border border-stone-300 rounded-lg text-xs bg-white text-stone-700 outline-none focus:ring-2 focus:ring-indigo-500"
                            >
                                <option value="all">Všichni lektoři</option>
                                {sortedPractitionersForFilter.map(p => (
                                    <option key={p.id} value={p.name}>{p.name}</option>
                                ))}
                            </select>

                            {/* Search box */}
                            <div className="relative">
                                <Search className="w-3.5 h-3.5 text-stone-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                                <input
                                    type="text"
                                    value={rescheduleSearch}
                                    onChange={(e) => setRescheduleSearch(e.target.value)}
                                    placeholder="Hledat termín, lektora..."
                                    className="pl-8 pr-3 py-1.5 border border-stone-300 rounded-lg text-xs outline-none focus:ring-2 focus:ring-indigo-500 w-44 sm:w-56"
                                />
                            </div>
                        </div>
                    </div>

                    {/* Detailed Reschedule Audit Log Table */}
                    <div className="bg-white rounded-xl border border-stone-200 shadow-xs overflow-hidden">
                        {filteredRescheduleItems.length === 0 ? (
                            <div className="p-12 text-center">
                                <div className="w-12 h-12 bg-stone-100 rounded-full flex items-center justify-center mx-auto mb-3 text-stone-400">
                                    <RefreshCw className="w-6 h-6" />
                                </div>
                                <h4 className="text-base font-bold text-stone-800 mb-1">
                                    {rescheduleAuditData.totalCount === 0 ? 'Zatím neproběhl žádný přesun termínu' : 'Žádné záznamy neodpovídají zadanému filtru'}
                                </h4>
                                <p className="text-xs text-stone-500 max-w-md mx-auto">
                                    {rescheduleAuditData.totalCount === 0 
                                        ? 'Jakmile některý z lektorů nebo administrátor využije možnost přeobjednání na jiný termín, záznam a detailní audit se zobrazí zde.'
                                        : 'Zkuste změnit nastavení filtrů nebo vyhledávání.'}
                                </p>
                            </div>
                        ) : (
                            <div className="overflow-x-auto">
                                <table className="w-full text-left text-xs">
                                    <thead className="bg-stone-50 text-stone-600 font-bold border-b border-stone-200">
                                        <tr>
                                            <th className="py-3 px-4">Lektor</th>
                                            <th className="py-3 px-4">Původní termín ➔ Nový termín</th>
                                            <th className="py-3 px-4">Kdy & Kdo přesunul</th>
                                            <th className="py-3 px-4">Předstih v době přesunu</th>
                                            <th className="py-3 px-4">Stav po přesunu</th>
                                            <th className="py-3 px-4 text-right">Hodnota</th>
                                            <th className="py-3 px-4 text-center">Detail</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-stone-100">
                                        {filteredRescheduleItems.map((item) => {
                                            const isExpanded = !!expandedRescheduleRows[item.id];
                                            return (
                                                <React.Fragment key={item.id}>
                                                    <tr className={`hover:bg-stone-50/70 transition-colors ${item.isSuspicious ? 'bg-red-50/30' : ''}`}>
                                                        <td className="py-3 px-4">
                                                            <div className="font-bold text-stone-900">{item.practitionerName}</div>
                                                            <div className="text-[11px] text-stone-400">
                                                                Místnost {item.room === 1 ? 'M1 (Malá)' : 'M2 (Velká)'}
                                                            </div>
                                                        </td>

                                                        <td className="py-3 px-4">
                                                            <div className="flex items-center gap-2 flex-wrap">
                                                                <span className="line-through text-stone-400 font-mono">
                                                                    {formatCzechDate(item.originalDateStr)} {item.originalTimeStr}
                                                                </span>
                                                                <span className="text-stone-400 font-bold">➔</span>
                                                                <span className="font-bold text-indigo-900 font-mono">
                                                                    {formatCzechDate(item.newDateStr)} {item.newTimeStr}
                                                                </span>
                                                            </div>
                                                            <div className="text-[11px] text-stone-500 mt-0.5">
                                                                {item.daysShifted === 0 ? 'Přesunuto v rámci stejného dne' : item.daysShifted > 0 ? `Posun o +${item.daysShifted} ${item.daysShifted === 1 ? 'den' : item.daysShifted < 5 ? 'dny' : 'dní'} dopředu` : `Posun o ${item.daysShifted} dní zpět`}
                                                            </div>
                                                        </td>

                                                        <td className="py-3 px-4">
                                                            <div className="font-medium text-stone-800">
                                                                {formatCzechDateTime(item.rescheduledAt)}
                                                            </div>
                                                            <span className={`inline-block px-1.5 py-0.5 text-[10px] font-bold rounded mt-0.5 ${
                                                                item.rescheduledBy === 'practitioner' 
                                                                    ? 'bg-purple-100 text-purple-700 border border-purple-200' 
                                                                    : 'bg-sky-100 text-sky-700 border border-sky-200'
                                                            }`}>
                                                                {item.rescheduledBy === 'practitioner' ? 'Lektorem (1×)' : 'Administrátorem'}
                                                            </span>
                                                        </td>

                                                        <td className="py-3 px-4">
                                                            {item.leadHours === null ? (
                                                                <span className="text-stone-400">—</span>
                                                            ) : item.isRetroactive ? (
                                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-stone-200 text-stone-700">
                                                                    Zpětně po začátku
                                                                </span>
                                                            ) : item.isLate ? (
                                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-red-100 text-red-700 border border-red-200">
                                                                    🔴 {Math.round(item.leadHours)} h předem (&lt; 24h)
                                                                </span>
                                                            ) : item.isSixDay ? (
                                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                                                                    🟡 {Math.round(item.leadHours / 24 * 10) / 10} dne předem
                                                                </span>
                                                            ) : (
                                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                                                                    🟢 {Math.round(item.leadHours / 24)} dní předem
                                                                </span>
                                                            )}
                                                        </td>

                                                        <td className="py-3 px-4">
                                                            {item.isCancelled ? (
                                                                (item.booking.cancellationReason === 'cancelled_by_admin_full_refund' || item.booking.adminCancellationOverride) ? (
                                                                    <div>
                                                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-indigo-100 text-indigo-800 border border-indigo-200 shadow-xs">
                                                                            🛡️ ZRUŠENO SPRÁVCEM (100 %)
                                                                        </span>
                                                                        <div className="text-[10px] text-indigo-700 mt-1 font-medium">
                                                                            Stornováno {formatCzechDateTime(item.cancelledAt)} · Vráceno {item.refundAmount ?? item.price} Kč
                                                                        </div>
                                                                    </div>
                                                                ) : (
                                                                    <div>
                                                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-red-600 text-white shadow-xs">
                                                                            🚨 ZRUŠENO PO PŘESUNU
                                                                        </span>
                                                                        <div className="text-[10px] text-red-600 mt-1 font-medium">
                                                                            Stornováno {formatCzechDateTime(item.cancelledAt)}
                                                                            {item.refundAmount !== undefined && ` · Vráceno ${item.refundAmount} Kč`}
                                                                        </div>
                                                                    </div>
                                                                )
                                                            ) : item.status === 'paid' ? (
                                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800">
                                                                    <CheckCircle className="w-3 h-3" /> Zaplaceno / Aktivní
                                                                </span>
                                                            ) : item.status === 'completed' ? (
                                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-stone-100 text-stone-700">
                                                                    Proběhlo
                                                                </span>
                                                            ) : (
                                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-sky-100 text-sky-800">
                                                                    {item.status}
                                                                </span>
                                                            )}
                                                        </td>

                                                        <td className="py-3 px-4 text-right font-bold text-stone-900">
                                                            {item.price.toLocaleString()} Kč
                                                        </td>

                                                        <td className="py-3 px-4 text-center">
                                                            <button
                                                                onClick={() => toggleRescheduleRow(item.id)}
                                                                className="p-1 rounded hover:bg-stone-200 text-stone-500 hover:text-stone-800 transition-colors"
                                                                title="Rozbalit detail"
                                                            >
                                                                {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                                                            </button>
                                                        </td>
                                                    </tr>

                                                    {/* Expanded detail row */}
                                                    {isExpanded && (
                                                        <tr className="bg-stone-50/80">
                                                            <td colSpan={7} className="p-4 border-b border-stone-200 text-xs">
                                                                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                                                                    <div className="space-y-1">
                                                                        <div className="font-bold text-stone-700">Informace o rezervaci:</div>
                                                                        <div className="text-stone-600">ID: <code className="text-[11px] bg-white px-1 rounded border border-stone-200">{item.id}</code></div>
                                                                        <div className="text-stone-600">Služba: {item.booking.serviceName || 'Pronájem prostor'}</div>
                                                                        {item.booking.clientName && (
                                                                            <div className="text-stone-600">Klient: <strong>{item.booking.clientName}</strong> ({item.booking.clientEmail || 'bez e-mailu'})</div>
                                                                        )}
                                                                        <div className="text-stone-600">Platební metoda: {item.booking.paymentMethod || 'GoPay online'}</div>
                                                                        {item.booking.shortenedAt && (
                                                                            <div className="mt-1.5 p-1.5 bg-amber-50 border border-amber-200 rounded text-amber-900 text-[11px] leading-relaxed">
                                                                                <strong>✂️ Zkráceno administrátorkou:</strong> z {item.booking.originalDurationMinutes} min na {item.booking.durationMinutes} min. Vráceno lektorovi: <strong>{item.booking.shortenRefundAmount || 0} Kč</strong> na kartu.
                                                                                {item.booking.shortenReason && <div className="mt-0.5 text-stone-600">Důvod: {item.booking.shortenReason}</div>}
                                                                            </div>
                                                                        )}
                                                                    </div>

                                                                    <div className="space-y-1">
                                                                        <div className="font-bold text-stone-700">Důvod a poznámky k přesunu:</div>
                                                                        <div className="p-2 bg-white rounded border border-stone-200 text-stone-700 whitespace-pre-wrap text-[11px]">
                                                                            {item.rescheduleReason || item.booking.note || 'Nebyl uveden žádný specifický důvod.'}
                                                                        </div>
                                                                    </div>

                                                                    <div className="space-y-1">
                                                                        <div className="font-bold text-stone-700">Auditní vyhodnocení:</div>
                                                                        {item.isSuspicious ? (
                                                                            <div className="p-2 bg-red-100/70 border border-red-200 rounded text-red-900 text-[11px] leading-relaxed">
                                                                                <strong>🚨 Varování:</strong> Tato rezervace byla po předchozím přesunu stornována.
                                                                                {item.cancellationReason && <div>Důvod storna: {item.cancellationReason}</div>}
                                                                                {item.cancellationFee !== undefined && <div>Uplatněný storno poplatek: {item.cancellationFee} Kč</div>}
                                                                            </div>
                                                                        ) : item.isLate ? (
                                                                            <div className="p-2 bg-amber-50 border border-amber-200 rounded text-amber-900 text-[11px] leading-relaxed">
                                                                                <strong>⚠️ Pozdní přesun:</strong> Termín byl uvolněn méně než 24 h před začátkem. V původním termínu sál zůstal volný na poslední chvíli.
                                                                            </div>
                                                                        ) : (
                                                                            <div className="p-2 bg-emerald-50 border border-emerald-200 rounded text-emerald-900 text-[11px] leading-relaxed">
                                                                                <strong>✅ Standardní přesun:</strong> Přeobjednáno s dostatečným předstihem, bez následných storen.
                                                                            </div>
                                                                        )}
                                                                    </div>
                                                                </div>
                                                            </td>
                                                        </tr>
                                                    )}
                                                </React.Fragment>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* === CANCELLATION AUDIT & FEE BREAKDOWN TAB (0% / 50% / 100%) === */}
            {activeTab === 'cancellations' && (
                <div className="space-y-6 animate-in slide-in-from-bottom-2 fade-in">
                    {/* Header Banner */}
                    <div className="bg-gradient-to-r from-stone-900 via-rose-950 to-stone-900 text-white p-6 rounded-2xl shadow-md border border-rose-800/40 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                        <div>
                            <div className="flex flex-wrap items-center gap-2 mb-2">
                                <span className="bg-rose-400 text-stone-950 text-[11px] font-black uppercase tracking-wider px-2.5 py-0.5 rounded-full shadow-xs">
                                    Finanční přehled storen
                                </span>
                                <span className="text-rose-200 text-xs">
                                    Rozpad dle 3-pásmových storno pravidel od 1. 11. 2026 (dle data provedení storna)
                                </span>
                            </div>
                            <h2 className="text-2xl font-bold font-heading flex items-center gap-2.5">
                                <Percent className="w-6 h-6 text-rose-400" />
                                Audit storna a storno poplatků (0 % / 50 % / 100 %)
                            </h2>
                            <p className="text-stone-300 text-xs mt-1.5 max-w-2xl leading-relaxed">
                                Přesný přehled, kolik zaplacených rezervací bylo zrušeno zdarma (0 % poplatek, vráceno 100 %), s polovičním stornem (50 % poplatek studiu / 50 % vráceno) nebo na poslední chvíli (100 % poplatek), odděleně od nedokončených plateb.
                            </p>
                        </div>

                        <div className="flex flex-wrap sm:flex-nowrap items-center gap-3 border-t lg:border-t-0 lg:border-l border-rose-800/50 pt-4 lg:pt-0 lg:pl-6">
                            <div>
                                <div className="text-[10px] uppercase tracking-wider text-rose-200/80 font-bold mb-1">Období (měsíc storna)</div>
                                <select
                                    value={stornoAuditMonth}
                                    onChange={(e) => setStornoAuditMonth(e.target.value)}
                                    className="bg-white/10 hover:bg-white/15 border border-white/20 text-white text-xs font-bold rounded-lg px-3 py-2 outline-none focus:ring-2 focus:ring-rose-400 [&>option]:text-stone-900"
                                >
                                    <option value="all">Celé období (Vše)</option>
                                    {stornoAuditData.monthOptions.map(m => (
                                        <option key={m.key} value={m.isCurrent && stornoAuditMonth === 'current' ? 'current' : m.key}>
                                            {m.label}
                                        </option>
                                    ))}
                                </select>
                            </div>

                            <div className="text-left sm:text-right px-3">
                                <div className="text-2xl font-extrabold text-amber-300 font-heading">
                                    +{stornoAuditData.totalStudioKept.toLocaleString()} Kč
                                </div>
                                <div className="text-[11px] text-rose-200">
                                    Příjem ze storno poplatků ({stornoAuditData.totalPaidCount}× storno)
                                </div>
                            </div>

                            <button
                                onClick={handleExportStornoAuditCSV}
                                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white text-stone-900 hover:bg-rose-50 rounded-lg text-xs font-bold shadow-xs transition-colors shrink-0"
                            >
                                <Download className="w-3.5 h-3.5" /> Export CSV
                            </button>
                        </div>
                    </div>

                    {/* 4 KPI Cards: 0% / 50% / 100% / Admin & Review */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                        {/* 0% poplatek */}
                        <div
                            onClick={() => setStornoAuditFilterType(stornoAuditFilterType === 'zero' ? 'all' : 'zero')}
                            className={`p-4 rounded-xl border shadow-xs cursor-pointer transition-all ${
                                stornoAuditFilterType === 'zero'
                                    ? 'bg-emerald-50 border-emerald-400 ring-2 ring-emerald-200'
                                    : 'bg-white border-stone-200 hover:border-emerald-300'
                            }`}
                        >
                            <div className="flex items-center justify-between">
                                <span className="text-xs font-bold text-emerald-700 uppercase tracking-wide flex items-center gap-1.5">
                                    <CheckCircle className="w-3.5 h-3.5" /> 0 % poplatek (&gt; 7 dní)
                                </span>
                                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
                                    100 % vráceno
                                </span>
                            </div>
                            <div className="text-3xl font-extrabold text-stone-900 mt-2 font-heading">
                                {stornoAuditData.zeroCount}×
                            </div>
                            <div className="text-xs text-emerald-700 font-semibold mt-1">
                                Vráceno lektorům: {stornoAuditData.zeroRefundTotal.toLocaleString()} Kč
                            </div>
                        </div>

                        {/* 50% poplatek */}
                        <div
                            onClick={() => setStornoAuditFilterType(stornoAuditFilterType === 'half' ? 'all' : 'half')}
                            className={`p-4 rounded-xl border shadow-xs cursor-pointer transition-all ${
                                stornoAuditFilterType === 'half'
                                    ? 'bg-amber-50 border-amber-400 ring-2 ring-amber-200'
                                    : 'bg-white border-stone-200 hover:border-amber-300'
                            }`}
                        >
                            <div className="flex items-center justify-between">
                                <span className="text-xs font-bold text-amber-800 uppercase tracking-wide flex items-center gap-1.5">
                                    <Clock className="w-3.5 h-3.5" /> 50 % poplatek (24h–7d)
                                </span>
                                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">
                                    Napůl 50 / 50
                                </span>
                            </div>
                            <div className="text-3xl font-extrabold text-stone-900 mt-2 font-heading">
                                {stornoAuditData.halfCount}×
                            </div>
                            <div className="text-xs text-amber-900 font-semibold mt-1 flex items-center justify-between gap-2">
                                <span>Studium: <strong>{stornoAuditData.halfFeeTotal.toLocaleString()} Kč</strong></span>
                                <span className="text-stone-500">Vráceno: {stornoAuditData.halfRefundTotal.toLocaleString()} Kč</span>
                            </div>
                        </div>

                        {/* 100% poplatek */}
                        <div
                            onClick={() => setStornoAuditFilterType(stornoAuditFilterType === 'full' ? 'all' : 'full')}
                            className={`p-4 rounded-xl border shadow-xs cursor-pointer transition-all ${
                                stornoAuditFilterType === 'full'
                                    ? 'bg-red-50 border-red-400 ring-2 ring-red-200'
                                    : 'bg-white border-stone-200 hover:border-red-300'
                            }`}
                        >
                            <div className="flex items-center justify-between">
                                <span className="text-xs font-bold text-red-700 uppercase tracking-wide flex items-center gap-1.5">
                                    <XCircle className="w-3.5 h-3.5" /> 100 % poplatek (&lt; 24h)
                                </span>
                                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-red-100 text-red-800">
                                    Propadá studiu
                                </span>
                            </div>
                            <div className="text-3xl font-extrabold text-stone-900 mt-2 font-heading">
                                {stornoAuditData.fullCount}×
                            </div>
                            <div className="text-xs text-red-700 font-semibold mt-1">
                                Poplatek studia: {stornoAuditData.fullFeeTotal.toLocaleString()} Kč
                            </div>
                        </div>

                        {/* Admin & Ke kontrole + Celková bilance */}
                        <div
                            onClick={() => setStornoAuditFilterType(stornoAuditFilterType === 'review' ? 'all' : (stornoAuditData.reviewCount > 0 ? 'review' : 'admin'))}
                            className={`p-4 rounded-xl border shadow-xs cursor-pointer transition-all ${
                                stornoAuditData.reviewCount > 0
                                    ? 'bg-amber-50/70 border-amber-300 ring-1 ring-amber-300'
                                    : 'bg-white border-stone-200 hover:border-indigo-300'
                            }`}
                        >
                            <div className="flex items-center justify-between">
                                <span className="text-xs font-bold text-indigo-800 uppercase tracking-wide flex items-center gap-1.5">
                                    <ShieldCheck className="w-3.5 h-3.5" /> Správcem &amp; Kontrola
                                </span>
                                {stornoAuditData.reviewCount > 0 && (
                                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-500 text-white">
                                        ⚠️ {stornoAuditData.reviewCount} ke kontrole
                                    </span>
                                )}
                            </div>
                            <div className="flex items-baseline gap-3 mt-2">
                                <span className="text-2xl font-extrabold text-indigo-900 font-heading">
                                    {stornoAuditData.adminCount}×
                                </span>
                                <span className="text-xs text-stone-600">
                                    správcem (vráceno {stornoAuditData.adminRefundTotal.toLocaleString()} Kč)
                                </span>
                            </div>
                            <div className="text-[11px] text-stone-600 mt-1.5 pt-1.5 border-t border-stone-200/70 flex items-center justify-between">
                                <span>Celkem vráceno: <strong>{stornoAuditData.totalRefunded.toLocaleString()} Kč</strong></span>
                                <span className="text-stone-400">z {stornoAuditData.totalOriginalValue.toLocaleString()} Kč</span>
                            </div>
                        </div>
                    </div>

                    {/* Practitioner Summary Grid (strictly sorted via sortPractitioners) */}
                    {stornoAuditData.practitionerSummary.length > 0 && (
                        <div className="bg-white p-5 rounded-xl border border-stone-200 shadow-xs space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <h3 className="text-sm font-bold text-stone-900 flex items-center gap-2">
                                    <Users className="w-4 h-4 text-rose-600" />
                                    Rozpad storen podle lektorů ({stornoAuditData.selectedMonthLabel})
                                </h3>
                                {stornoAuditPractitionerFilter !== 'all' && (
                                    <button
                                        onClick={() => setStornoAuditPractitionerFilter('all')}
                                        className="text-xs font-semibold text-indigo-600 hover:text-indigo-800"
                                    >
                                        Zobrazit všechny lektory
                                    </button>
                                )}
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
                                {stornoAuditData.practitionerSummary.map(ps => (
                                    <div
                                        key={ps.name}
                                        onClick={() => setStornoAuditPractitionerFilter(stornoAuditPractitionerFilter === ps.name ? 'all' : ps.name)}
                                        className={`p-3 rounded-xl border transition-all cursor-pointer ${
                                            stornoAuditPractitionerFilter === ps.name
                                                ? 'bg-rose-50/70 border-rose-400 ring-2 ring-rose-200'
                                                : 'bg-stone-50/60 border-stone-200 hover:bg-stone-100/70'
                                        }`}
                                    >
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="font-bold text-stone-900 text-xs truncate">
                                                {ps.name}
                                            </span>
                                            <span className="text-xs font-extrabold px-2 py-0.5 bg-white rounded-md border border-stone-200 text-rose-700 shrink-0">
                                                {ps.total}×
                                            </span>
                                        </div>
                                        <div className="flex flex-wrap items-center gap-1.5 mt-2 text-[11px]">
                                            <span className="px-1.5 py-0.5 rounded bg-emerald-100/80 text-emerald-800 font-semibold">0%: {ps.zero}</span>
                                            <span className="px-1.5 py-0.5 rounded bg-amber-100/80 text-amber-800 font-semibold">50%: {ps.half}</span>
                                            <span className="px-1.5 py-0.5 rounded bg-red-100/80 text-red-800 font-semibold">100%: {ps.full}</span>
                                            {ps.admin > 0 && (
                                                <span className="px-1.5 py-0.5 rounded bg-indigo-100/80 text-indigo-800 font-semibold">🛡️ {ps.admin}</span>
                                            )}
                                            {ps.review > 0 && (
                                                <span className="px-1.5 py-0.5 rounded bg-amber-500 text-white font-bold">⚠️ {ps.review}</span>
                                            )}
                                        </div>
                                        <div className="flex items-center justify-between mt-2 pt-1.5 border-t border-stone-200/60 text-[11px] text-stone-600">
                                            <span>Poplatek: <strong className="text-stone-900">{ps.totalFee.toLocaleString()} Kč</strong></span>
                                            <span className="text-emerald-700">Vráceno: {ps.totalRefunded.toLocaleString()} Kč</span>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Filter Toolbar */}
                    <div className="bg-white p-4 rounded-xl border border-stone-200 shadow-xs flex flex-col xl:flex-row gap-3 items-stretch xl:items-center justify-between">
                        <div className="flex flex-wrap items-center gap-1.5">
                            <button
                                onClick={() => setStornoAuditFilterType('all')}
                                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                                    stornoAuditFilterType === 'all'
                                        ? 'bg-stone-900 text-white shadow-xs'
                                        : 'bg-stone-100 text-stone-600 hover:bg-stone-200'
                                }`}
                            >
                                Všechna ({stornoAuditData.totalPaidCount})
                            </button>
                            <button
                                onClick={() => setStornoAuditFilterType('zero')}
                                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                                    stornoAuditFilterType === 'zero'
                                        ? 'bg-emerald-600 text-white shadow-xs'
                                        : 'bg-stone-100 text-stone-600 hover:bg-stone-200'
                                }`}
                            >
                                🟢 0 % poplatek ({stornoAuditData.zeroCount})
                            </button>
                            <button
                                onClick={() => setStornoAuditFilterType('half')}
                                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                                    stornoAuditFilterType === 'half'
                                        ? 'bg-amber-600 text-white shadow-xs'
                                        : 'bg-stone-100 text-stone-600 hover:bg-stone-200'
                                }`}
                            >
                                🟡 50 % poplatek ({stornoAuditData.halfCount})
                            </button>
                            <button
                                onClick={() => setStornoAuditFilterType('full')}
                                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                                    stornoAuditFilterType === 'full'
                                        ? 'bg-red-600 text-white shadow-xs'
                                        : 'bg-stone-100 text-stone-600 hover:bg-stone-200'
                                }`}
                            >
                                🔴 100 % poplatek ({stornoAuditData.fullCount})
                            </button>
                            <button
                                onClick={() => setStornoAuditFilterType('admin')}
                                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                                    stornoAuditFilterType === 'admin'
                                        ? 'bg-indigo-600 text-white shadow-xs'
                                        : 'bg-stone-100 text-stone-600 hover:bg-stone-200'
                                }`}
                            >
                                🛡️ Správcem ({stornoAuditData.adminCount})
                            </button>
                            <button
                                onClick={() => setStornoAuditFilterType('review')}
                                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                                    stornoAuditFilterType === 'review'
                                        ? 'bg-amber-600 text-white shadow-xs'
                                        : stornoAuditData.reviewCount > 0
                                            ? 'bg-amber-100 text-amber-900 border border-amber-300 hover:bg-amber-200'
                                            : 'bg-stone-100 text-stone-600 hover:bg-stone-200'
                                }`}
                            >
                                ⚠️ Ke kontrole ({stornoAuditData.reviewCount})
                            </button>
                        </div>

                        <div className="flex flex-wrap items-center gap-2.5">
                            <label className="flex items-center gap-1.5 text-xs text-stone-600 cursor-pointer select-none bg-stone-50 px-2.5 py-1.5 rounded-lg border border-stone-200">
                                <input
                                    type="checkbox"
                                    checked={stornoAuditIncludeExpired}
                                    onChange={(e) => setStornoAuditIncludeExpired(e.target.checked)}
                                    className="rounded border-stone-300 text-indigo-600 focus:ring-indigo-500"
                                />
                                <span>Včetně nedokončených plateb ({stornoAuditData.expiredCount})</span>
                            </label>

                            <select
                                value={stornoAuditPractitionerFilter}
                                onChange={(e) => setStornoAuditPractitionerFilter(e.target.value)}
                                className="px-3 py-1.5 border border-stone-300 rounded-lg text-xs bg-white text-stone-700 outline-none focus:ring-2 focus:ring-indigo-500"
                            >
                                <option value="all">Všichni lektoři</option>
                                {sortedPractitionersForFilter.map(p => (
                                    <option key={p.id} value={p.name}>{p.name}</option>
                                ))}
                            </select>

                            <div className="relative">
                                <Search className="w-3.5 h-3.5 text-stone-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                                <input
                                    type="text"
                                    value={stornoAuditSearch}
                                    onChange={(e) => setStornoAuditSearch(e.target.value)}
                                    placeholder="Hledat lektora, datum..."
                                    className="pl-8 pr-3 py-1.5 border border-stone-300 rounded-lg text-xs outline-none focus:ring-2 focus:ring-indigo-500 w-44 sm:w-52"
                                />
                            </div>
                        </div>
                    </div>

                    {/* Audit Storna Table */}
                    <div className="bg-white rounded-xl border border-stone-200 shadow-xs overflow-hidden">
                        {filteredStornoAuditItems.length === 0 ? (
                            <div className="p-12 text-center">
                                <div className="w-12 h-12 bg-stone-100 rounded-full flex items-center justify-center mx-auto mb-3 text-stone-400">
                                    <Percent className="w-6 h-6" />
                                </div>
                                <h4 className="text-base font-bold text-stone-800 mb-1">
                                    Žádná storna neodpovídají vybranému období nebo filtru
                                </h4>
                                <p className="text-xs text-stone-500 max-w-md mx-auto">
                                    Zkuste změnit měsíc v horní liště, zrušit filtr pásma nebo zapnout zobrazení nedokončených plateb.
                                </p>
                            </div>
                        ) : (
                            <div className="overflow-x-auto">
                                <table className="w-full text-left text-xs">
                                    <thead className="bg-stone-50 text-stone-600 font-bold border-b border-stone-200">
                                        <tr>
                                            <th className="py-3 px-4">Lektor</th>
                                            <th className="py-3 px-4">Termín lekce</th>
                                            <th className="py-3 px-4">Kdy zrušeno &amp; Předstih</th>
                                            <th className="py-3 px-4">Pásmo / Typ storna</th>
                                            <th className="py-3 px-4 text-right">Cena</th>
                                            <th className="py-3 px-4 text-right">Poplatek studia</th>
                                            <th className="py-3 px-4 text-right">Vráceno</th>
                                            <th className="py-3 px-4 text-center">Detail</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-stone-100">
                                        {filteredStornoAuditItems.map(item => {
                                            const isExpanded = !!expandedStornoAuditRows[item.id];
                                            return (
                                                <React.Fragment key={item.id}>
                                                    <tr className={`hover:bg-stone-50/70 transition-colors ${
                                                        item.needsReview ? 'bg-amber-50/40' : item.isUnpaidExpired ? 'opacity-70 bg-stone-50/40' : ''
                                                    }`}>
                                                        <td className="py-3 px-4">
                                                            <div className="font-bold text-stone-900">{item.practitionerName}</div>
                                                            <div className="text-[11px] text-stone-400">
                                                                {item.booking.room === 1 ? 'M1 (Malá)' : 'M2 (Velká)'} · {item.booking.durationMinutes} min
                                                            </div>
                                                        </td>

                                                        <td className="py-3 px-4 font-mono text-stone-800 font-semibold">
                                                            {formatCzechDate(item.booking.date)} {item.booking.time}
                                                            {item.wasRescheduledBeforeCancel && (
                                                                <div className="font-sans text-[10px] font-bold text-red-600 mt-0.5">
                                                                    🚨 Po předchozím přesunu
                                                                </div>
                                                            )}
                                                        </td>

                                                        <td className="py-3 px-4">
                                                            <div className="text-stone-800 font-medium">
                                                                {formatCzechDateTime(item.cancelledAtIso)}
                                                            </div>
                                                            <div className="text-[11px] text-stone-500 mt-0.5">
                                                                {item.leadHours === null ? '—' : item.leadHours < 0
                                                                    ? 'Po začátku lekce'
                                                                    : item.leadHours >= 48
                                                                        ? `${Math.round((item.leadHours / 24) * 10) / 10} dní předem`
                                                                        : `${Math.round(item.leadHours * 10) / 10} h předem`}
                                                            </div>
                                                        </td>

                                                        <td className="py-3 px-4">
                                                            {item.tierCategory === 'expired' && (
                                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-stone-200 text-stone-700">
                                                                    ⌛ Nedokončená platba
                                                                </span>
                                                            )}
                                                            {item.tierCategory === 'zero' && (
                                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                                                                    🟢 0 % poplatek (100 % zpět)
                                                                </span>
                                                            )}
                                                            {item.tierCategory === 'half' && (
                                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-900 border border-amber-200">
                                                                    🟡 50 % poplatek (24h–7d)
                                                                </span>
                                                            )}
                                                            {item.tierCategory === 'full' && (
                                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-red-100 text-red-800 border border-red-200">
                                                                    🔴 100 % poplatek (&lt; 24h)
                                                                </span>
                                                            )}
                                                            {item.tierCategory === 'admin' && (
                                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-indigo-100 text-indigo-800 border border-indigo-200">
                                                                    🛡️ Správcem (0 % poplatek)
                                                                </span>
                                                            )}
                                                            {item.tierCategory === 'review' && (
                                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-500 text-white">
                                                                    ⚠️ Ke kontrole (0 Kč vratka i poplatek)
                                                                </span>
                                                            )}
                                                            {item.isManualPending && (
                                                                <div className="text-[10px] font-bold text-amber-800 mt-1">
                                                                    ⚠️ Čeká na ruční vyplacení z banky
                                                                </div>
                                                            )}
                                                            {item.isRetroactiveEstimate && (
                                                                <div className="text-[10px] text-stone-400 mt-0.5">
                                                                    Dopočteno dle data storna
                                                                </div>
                                                            )}
                                                        </td>

                                                        <td className="py-3 px-4 text-right font-semibold text-stone-700">
                                                            {item.price.toLocaleString()} Kč
                                                        </td>

                                                        <td className="py-3 px-4 text-right font-bold text-stone-900">
                                                            {item.feeAmount > 0 ? (
                                                                <span className="text-amber-800">+{item.feeAmount.toLocaleString()} Kč</span>
                                                            ) : (
                                                                <span className="text-stone-400">0 Kč</span>
                                                            )}
                                                        </td>

                                                        <td className="py-3 px-4 text-right font-bold">
                                                            {item.refundAmount > 0 ? (
                                                                <span className="text-emerald-700">{item.refundAmount.toLocaleString()} Kč</span>
                                                            ) : (
                                                                <span className="text-stone-400">0 Kč</span>
                                                            )}
                                                        </td>

                                                        <td className="py-3 px-4 text-center">
                                                            <button
                                                                onClick={() => toggleStornoAuditRow(item.id)}
                                                                className="p-1 rounded hover:bg-stone-200 text-stone-500 hover:text-stone-800 transition-colors"
                                                                title="Rozbalit detail"
                                                            >
                                                                {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                                                            </button>
                                                        </td>
                                                    </tr>

                                                    {isExpanded && (
                                                        <tr className="bg-stone-50/80">
                                                            <td colSpan={8} className="p-4 border-b border-stone-200 text-xs">
                                                                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                                                                    <div className="space-y-1">
                                                                        <div className="font-bold text-stone-700">Identifikace &amp; platba:</div>
                                                                        <div className="text-stone-600">
                                                                            ID: <code className="text-[11px] bg-white px-1 rounded border border-stone-200">{item.id}</code>
                                                                        </div>
                                                                        <div className="text-stone-600">
                                                                            GoPay ID: <code className="text-[11px] bg-white px-1 rounded border border-stone-200">{item.booking.paymentId || '—'}</code>
                                                                        </div>
                                                                        <div className="text-stone-600">
                                                                            Stav v DB: <strong>{item.booking.status}</strong> · Metoda: {item.booking.paymentMethod}
                                                                        </div>
                                                                        {item.booking.paidAt && (
                                                                            <div className="text-stone-600">Uhrazeno: {formatCzechDateTime(item.booking.paidAt)}</div>
                                                                        )}
                                                                    </div>

                                                                    <div className="space-y-1">
                                                                        <div className="font-bold text-stone-700">Důvod storna &amp; klient:</div>
                                                                        <div className="text-stone-600">
                                                                            Kód důvodu: <code className="text-[11px] bg-white px-1 rounded border border-stone-200">{item.booking.cancellationReason || '—'}</code>
                                                                        </div>
                                                                        {item.booking.cancelledByName && (
                                                                            <div className="text-stone-600">Provedl(a): <strong>{item.booking.cancelledByName}</strong></div>
                                                                        )}
                                                                        {item.booking.clientName && (
                                                                            <div className="text-stone-600">Klient: <strong>{item.booking.clientName}</strong> ({item.booking.clientEmail || 'bez e-mailu'})</div>
                                                                        )}
                                                                        {item.booking.note && (
                                                                            <div className="mt-1 p-2 bg-white rounded border border-stone-200 text-stone-700 text-[11px] whitespace-pre-wrap">
                                                                                {item.booking.note}
                                                                            </div>
                                                                        )}
                                                                    </div>

                                                                    <div className="space-y-2">
                                                                        <div className="font-bold text-stone-700">Finanční kontrola:</div>
                                                                        {item.isManualPending ? (
                                                                            <div className="p-2.5 bg-amber-100/80 border border-amber-300 rounded-lg text-amber-950 space-y-2">
                                                                                <div className="text-[11px] leading-relaxed">
                                                                                    <strong>⚠️ Vyžaduje ruční bankovní vratku:</strong> Automatická GoPay refundace selhala{item.booking.gopayRefundError ? ` (${item.booking.gopayRefundError})` : ''}. Částka k odeslání: <strong>{item.refundAmount.toLocaleString()} Kč</strong>.
                                                                                </div>
                                                                                <button
                                                                                    onClick={() => handleSettleRefund(item.id)}
                                                                                    disabled={settlingRefundId === item.id}
                                                                                    className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-md text-[11px] font-bold transition-colors disabled:opacity-50"
                                                                                >
                                                                                    {settlingRefundId === item.id ? 'Ukládám…' : 'Označit jako vyplacené z banky'}
                                                                                </button>
                                                                            </div>
                                                                        ) : item.isAnomaly ? (
                                                                            <div className="p-2.5 bg-amber-50 border border-amber-300 rounded-lg text-amber-950 text-[11px] leading-relaxed">
                                                                                <strong>⚠️ Pozor ke kontrole:</strong> Rezervace má cenu {item.price.toLocaleString()} Kč, ale eviduje storno poplatek 0 Kč i vrácenou částku 0 Kč. Doporučujeme ověřit stav v GoPay administraci.
                                                                            </div>
                                                                        ) : (
                                                                            <div className="p-2.5 bg-white border border-stone-200 rounded-lg text-stone-700 text-[11px] leading-relaxed">
                                                                                Poplatek studia: <strong>{item.feeAmount.toLocaleString()} Kč ({item.feePercent} %)</strong> · Vráceno: <strong>{item.refundAmount.toLocaleString()} Kč</strong>.
                                                                                {item.booking.manualRefundSettled && (
                                                                                    <div className="text-emerald-700 font-semibold mt-1">
                                                                                        ✅ Vyplaceno ručně z banky ({formatCzechDateTime(item.booking.manualRefundSettledAt)})
                                                                                    </div>
                                                                                )}
                                                                            </div>
                                                                        )}
                                                                    </div>
                                                                </div>
                                                            </td>
                                                        </tr>
                                                    )}
                                                </React.Fragment>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* === ACCOUNTING RECEIPTS & CSV EXPORT TAB === */}
            {activeTab === 'receipts' && (
                <div className="space-y-6 animate-in slide-in-from-bottom-2 fade-in">
                    {/* Header Banner */}
                    <div className="bg-gradient-to-r from-stone-900 via-emerald-950 to-stone-900 text-white p-6 rounded-2xl shadow-md border border-emerald-800/40 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                        <div>
                            <div className="flex flex-wrap items-center gap-2 mb-2">
                                <span className="bg-emerald-400 text-stone-950 text-[11px] font-black uppercase tracking-wider px-2.5 py-0.5 rounded-full shadow-xs">
                                    Evidence tržeb &amp; účetnictví
                                </span>
                                <span className="text-emerald-200 text-xs">
                                    {SUPPLIER_INFO.name} · IČO: {SUPPLIER_INFO.ico} · Neplátce DPH
                                </span>
                            </div>
                            <h2 className="text-2xl font-bold font-heading flex items-center gap-2.5">
                                <FileText className="w-6 h-6 text-emerald-400" />
                                Měsíční přehled dokladů pro účetní
                            </h2>
                            <p className="text-stone-300 text-xs mt-1.5 max-w-2xl leading-relaxed">
                                Kompletní přehled vydaných dokladů o úhradě (<span className="font-mono text-emerald-300">CU-…</span>) a opravných dokladů při vratkách (<span className="font-mono text-rose-300">OD-…</span>) za pronájmy sálu, prodloužení, skupinové akce i storna. Bezplatné interní rezervace správce (0 Kč) se do účetnictví nezahrnují.
                            </p>
                        </div>

                        <div className="flex flex-wrap sm:flex-nowrap items-center gap-3 border-t lg:border-t-0 lg:border-l border-emerald-800/50 pt-4 lg:pt-0 lg:pl-6">
                            <div>
                                <div className="text-[10px] uppercase tracking-wider text-emerald-200/80 font-bold mb-1">Účetní období (měsíc úhrady)</div>
                                <select
                                    value={receiptMonth}
                                    onChange={(e) => setReceiptMonth(e.target.value)}
                                    className="bg-white/10 hover:bg-white/15 border border-white/20 text-white text-xs font-bold rounded-lg px-3 py-2 outline-none focus:ring-2 focus:ring-emerald-400 [&>option]:text-stone-900"
                                >
                                    <option value="all">Celé období (Vše)</option>
                                    {accountingLedgerData.monthOptions.map(m => (
                                        <option key={m.key} value={m.isCurrent && receiptMonth === 'current' ? 'current' : m.key}>
                                            {m.label}
                                        </option>
                                    ))}
                                </select>
                            </div>

                            <div className="text-left sm:text-right px-3">
                                <div className="text-2xl font-extrabold text-emerald-300 font-heading">
                                    {accountingLedgerData.netTotal >= 0 ? '' : '−'}{Math.abs(accountingLedgerData.netTotal).toLocaleString('cs-CZ')} Kč
                                </div>
                                <div className="text-[11px] text-emerald-200">
                                    Čistý obrat ({accountingLedgerData.monthEntries.length} dokladů)
                                </div>
                            </div>

                            <button
                                onClick={handleExportReceiptsCSV}
                                className="inline-flex items-center gap-1.5 px-4 py-2.5 bg-emerald-400 hover:bg-emerald-300 text-stone-950 rounded-lg text-xs font-extrabold shadow-xs transition-colors shrink-0"
                            >
                                <Download className="w-4 h-4" /> Stáhnout CSV pro účetní
                            </button>
                        </div>
                    </div>

                    {/* 4 KPI Cards */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                        <div
                            onClick={() => setReceiptCategoryFilter(receiptCategoryFilter === 'income' ? 'all' : 'income')}
                            className={`p-4 rounded-xl border shadow-xs cursor-pointer transition-all ${
                                receiptCategoryFilter === 'income'
                                    ? 'bg-emerald-50 border-emerald-400 ring-2 ring-emerald-200'
                                    : 'bg-white border-stone-200 hover:border-emerald-300'
                            }`}
                        >
                            <div className="flex items-center justify-between">
                                <span className="text-xs font-bold text-emerald-700 uppercase tracking-wide flex items-center gap-1.5">
                                    <CheckCircle className="w-3.5 h-3.5" /> Příjmy (Doklady CU)
                                </span>
                                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
                                    {accountingLedgerData.incomeCount}×
                                </span>
                            </div>
                            <div className="text-3xl font-extrabold text-stone-900 mt-2 font-heading">
                                +{accountingLedgerData.incomeTotal.toLocaleString('cs-CZ')} Kč
                            </div>
                            <div className="text-[11px] text-stone-500 mt-1">
                                Pronájmy ({accountingLedgerData.bookingCount}) · Prodl. ({accountingLedgerData.extensionCount}) · Akce ({accountingLedgerData.eventCount})
                            </div>
                        </div>

                        <div
                            onClick={() => setReceiptCategoryFilter(receiptCategoryFilter === 'refunds' ? 'all' : 'refunds')}
                            className={`p-4 rounded-xl border shadow-xs cursor-pointer transition-all ${
                                receiptCategoryFilter === 'refunds'
                                    ? 'bg-rose-50 border-rose-400 ring-2 ring-rose-200'
                                    : 'bg-white border-stone-200 hover:border-rose-300'
                            }`}
                        >
                            <div className="flex items-center justify-between">
                                <span className="text-xs font-bold text-rose-700 uppercase tracking-wide flex items-center gap-1.5">
                                    <RefreshCw className="w-3.5 h-3.5" /> Vratky (Doklady OD)
                                </span>
                                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-rose-100 text-rose-800">
                                    {accountingLedgerData.refundCount}×
                                </span>
                            </div>
                            <div className="text-3xl font-extrabold text-rose-700 mt-2 font-heading">
                                {accountingLedgerData.refundTotal > 0 ? `−${accountingLedgerData.refundTotal.toLocaleString('cs-CZ')} Kč` : '0 Kč'}
                            </div>
                            <div className="text-[11px] text-stone-500 mt-1">
                                Opravné doklady ze storen a zkrácení
                            </div>
                        </div>

                        <div className="p-4 rounded-xl border border-stone-200 bg-white shadow-xs">
                            <div className="flex items-center justify-between">
                                <span className="text-xs font-bold text-stone-700 uppercase tracking-wide flex items-center gap-1.5">
                                    <DollarSign className="w-3.5 h-3.5 text-emerald-600" /> Čistý obrat za období
                                </span>
                                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-stone-100 text-stone-700">
                                    Neplátce DPH
                                </span>
                            </div>
                            <div className="text-3xl font-extrabold text-stone-900 mt-2 font-heading">
                                {accountingLedgerData.netTotal.toLocaleString('cs-CZ')} Kč
                            </div>
                            <div className="text-[11px] text-stone-500 mt-1">
                                Příjmy mínus vrácené částky ({accountingLedgerData.selectedMonthLabel})
                            </div>
                        </div>

                        <div className="p-4 rounded-xl border border-stone-200 bg-white shadow-xs">
                            <div className="flex items-center justify-between">
                                <span className="text-xs font-bold text-indigo-700 uppercase tracking-wide flex items-center gap-1.5">
                                    <CreditCard className="w-3.5 h-3.5" /> Rozpad dle úhrady
                                </span>
                            </div>
                            <div className="mt-2 space-y-1">
                                <div className="flex items-center justify-between text-xs">
                                    <span className="text-stone-500">GoPay (karty / Apple / GPay):</span>
                                    <span className="font-bold text-stone-900">{accountingLedgerData.gopayNetTotal.toLocaleString('cs-CZ')} Kč</span>
                                </div>
                                <div className="flex items-center justify-between text-xs">
                                    <span className="text-stone-500">Faktura / Hotově / Převod:</span>
                                    <span className="font-bold text-stone-900">{accountingLedgerData.otherNetTotal.toLocaleString('cs-CZ')} Kč</span>
                                </div>
                            </div>
                            <div className="text-[11px] text-stone-400 mt-2">
                                Odpovídá podkladům z brány a pokladny
                            </div>
                        </div>
                    </div>

                    {/* Filters & Search */}
                    <div className="bg-white rounded-xl border border-stone-200 p-4 shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                            {([
                                { id: 'all', label: `Vše (${accountingLedgerData.monthEntries.length})` },
                                { id: 'income', label: `Příjmy (${accountingLedgerData.incomeCount})` },
                                { id: 'booking', label: `Pronájmy (${accountingLedgerData.bookingCount})` },
                                { id: 'extension', label: `Prodloužení (${accountingLedgerData.extensionCount})` },
                                { id: 'event', label: `Skupinové akce (${accountingLedgerData.eventCount})` },
                                { id: 'refunds', label: `Opravné doklady (${accountingLedgerData.refundCount})` },
                            ] as const).map(f => (
                                <button
                                    key={f.id}
                                    onClick={() => setReceiptCategoryFilter(f.id)}
                                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                                        receiptCategoryFilter === f.id
                                            ? 'bg-stone-900 text-white'
                                            : 'bg-stone-100 text-stone-600 hover:bg-stone-200'
                                    }`}
                                >
                                    {f.label}
                                </button>
                            ))}
                        </div>

                        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                            <select
                                value={receiptMethodFilter}
                                onChange={(e) => setReceiptMethodFilter(e.target.value as 'all' | 'gopay' | 'other')}
                                className="px-3 py-2 border border-stone-300 rounded-lg text-xs font-medium bg-white text-stone-700 outline-none focus:ring-2 focus:ring-emerald-500"
                            >
                                <option value="all">Všechny způsoby úhrady</option>
                                <option value="gopay">Pouze online GoPay</option>
                                <option value="other">Faktura / Hotově / Banka</option>
                            </select>
                            <div className="relative flex-1 sm:w-64">
                                <Search className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2" />
                                <input
                                    type="text"
                                    value={receiptSearch}
                                    onChange={(e) => setReceiptSearch(e.target.value)}
                                    placeholder="Č. dokladu, plátce, GoPay ID..."
                                    className="w-full pl-9 pr-3 py-2 border border-stone-300 rounded-lg text-xs outline-none focus:ring-2 focus:ring-emerald-500"
                                />
                            </div>
                        </div>
                    </div>

                    {/* Ledger Table */}
                    <div className="bg-white rounded-xl border border-stone-200 shadow-xs overflow-hidden">
                        {accountingLedgerData.filteredEntries.length === 0 ? (
                            <div className="p-12 text-center text-stone-400">
                                <FileText className="w-10 h-10 mx-auto mb-3 opacity-40" />
                                <p className="text-sm font-medium text-stone-600">Pro zvolené období a filtr nebyly nalezeny žádné doklady.</p>
                                <p className="text-xs mt-1">Zkuste vybrat jiný měsíc nebo přepnout na „Celé období (Vše)“.</p>
                            </div>
                        ) : (
                            <div className="overflow-x-auto">
                                <table className="w-full text-left border-collapse">
                                    <thead>
                                        <tr className="bg-stone-50 border-b border-stone-200 text-[11px] uppercase tracking-wider text-stone-500 font-bold">
                                            <th className="py-3 px-4">Číslo dokladu</th>
                                            <th className="py-3 px-4">Datum úhrady</th>
                                            <th className="py-3 px-4">Kategorie</th>
                                            <th className="py-3 px-4">Plátce (Odběratel)</th>
                                            <th className="py-3 px-4">Předmět plnění</th>
                                            <th className="py-3 px-4">Úhrada &amp; GoPay ID</th>
                                            <th className="py-3 px-4 text-right">Částka</th>
                                            <th className="py-3 px-4 text-right">Náhled</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-stone-100 text-xs">
                                        {accountingLedgerData.filteredEntries.map(entry => (
                                            <tr key={entry.id} className="hover:bg-stone-50/80 transition-colors">
                                                <td className="py-3 px-4 whitespace-nowrap">
                                                    <span className={`font-mono font-bold px-2 py-0.5 rounded border text-[11px] ${
                                                        entry.isRefund
                                                            ? 'bg-rose-50 text-rose-800 border-rose-200'
                                                            : 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                                    }`}>
                                                        {entry.receiptNumber}
                                                    </span>
                                                </td>
                                                <td className="py-3 px-4 whitespace-nowrap text-stone-700 font-medium">
                                                    {entry.issuedDateTimeCz}
                                                </td>
                                                <td className="py-3 px-4 whitespace-nowrap">
                                                    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold ${
                                                        entry.isRefund
                                                            ? 'bg-rose-100 text-rose-800'
                                                            : entry.category === 'event'
                                                                ? 'bg-purple-100 text-purple-800'
                                                                : entry.category === 'extension'
                                                                    ? 'bg-indigo-100 text-indigo-800'
                                                                    : 'bg-stone-100 text-stone-800'
                                                    }`}>
                                                        {entry.categoryLabel}
                                                    </span>
                                                </td>
                                                <td className="py-3 px-4">
                                                    <div className="font-bold text-stone-900">{entry.payerName}</div>
                                                    {entry.payerEmail && <div className="text-[11px] text-stone-400">{entry.payerEmail}</div>}
                                                </td>
                                                <td className="py-3 px-4 max-w-xs">
                                                    <div className="text-stone-800">{entry.subjectDescription}</div>
                                                    {entry.note && <div className="text-[11px] text-stone-500 mt-0.5">{entry.note}</div>}
                                                </td>
                                                <td className="py-3 px-4 whitespace-nowrap">
                                                    <div className="text-stone-700">{entry.paymentMethodLabel}</div>
                                                    {entry.paymentId && (
                                                        <div className="text-[11px] font-mono text-stone-400">ID: {entry.paymentId}</div>
                                                    )}
                                                </td>
                                                <td className={`py-3 px-4 whitespace-nowrap text-right font-extrabold text-sm ${
                                                    entry.isRefund ? 'text-rose-700' : 'text-emerald-700'
                                                }`}>
                                                    {entry.amountCzk >= 0 ? `+${entry.amountCzk.toLocaleString('cs-CZ')}` : `−${Math.abs(entry.amountCzk).toLocaleString('cs-CZ')}`} Kč
                                                </td>
                                                <td className="py-3 px-4 whitespace-nowrap text-right">
                                                    <button
                                                        onClick={() => setPreviewReceipt(entry)}
                                                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-stone-100 hover:bg-stone-200 text-stone-700 text-[11px] font-bold transition-colors"
                                                        title="Zobrazit detail dokladu"
                                                    >
                                                        <Eye className="w-3.5 h-3.5" /> Doklad
                                                    </button>
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                    <tfoot>
                                        <tr className="bg-stone-900 text-white text-xs font-bold">
                                            <td colSpan={6} className="py-3.5 px-4">
                                                Souhrn zobrazených položek ({accountingLedgerData.filteredEntries.length}×) · Příjmy: +{accountingLedgerData.filteredIncomeTotal.toLocaleString('cs-CZ')} Kč · Vratky: −{accountingLedgerData.filteredRefundTotal.toLocaleString('cs-CZ')} Kč
                                            </td>
                                            <td className="py-3.5 px-4 text-right text-sm font-extrabold text-emerald-300 whitespace-nowrap">
                                                {accountingLedgerData.filteredNetTotal.toLocaleString('cs-CZ')} Kč
                                            </td>
                                            <td className="py-3.5 px-4"></td>
                                        </tr>
                                    </tfoot>
                                </table>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* === SCHEDULE TAB === */}
            {activeTab === 'schedule' && (
                <div className="bg-white rounded-xl shadow-sm border border-stone-200 overflow-hidden animate-in slide-in-from-bottom-2 fade-in">
                    <div className="p-4 border-b border-stone-200 flex flex-col md:flex-row gap-4 justify-between items-center bg-stone-50">
                        <div className="flex items-center gap-2">
                            <div className="relative">
                                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-stone-400" />
                                <input 
                                    type="text" 
                                    placeholder="Hledat lektora nebo službu..." 
                                    className="pl-9 pr-4 py-2 border border-stone-300 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 outline-none w-64"
                                    value={searchQuery}
                                    onChange={(e) => setSearchQuery(e.target.value)}
                                />
                            </div>
                            <div className="flex bg-white rounded-lg border border-stone-300 p-1">
                                <button onClick={() => setScheduleFilter('all')} className={`px-3 py-1 rounded text-xs font-bold ${scheduleFilter === 'all' ? 'bg-indigo-100 text-indigo-700' : 'text-stone-500 hover:bg-stone-50'}`}>Vše</button>
                                <button onClick={() => setScheduleFilter('today')} className={`px-3 py-1 rounded text-xs font-bold ${scheduleFilter === 'today' ? 'bg-indigo-100 text-indigo-700' : 'text-stone-500 hover:bg-stone-50'}`}>Dnes</button>
                                <button onClick={() => setScheduleFilter('upcoming')} className={`px-3 py-1 rounded text-xs font-bold ${scheduleFilter === 'upcoming' ? 'bg-indigo-100 text-indigo-700' : 'text-stone-500 hover:bg-stone-50'}`}>Budoucí</button>
                            </div>
                        </div>
                        <div className="flex items-center gap-4">
                            {dueFutureBookings.length > 0 && (
                                <Button 
                                    onClick={handleProcessFuturePayments}
                                    disabled={isProcessingPayments}
                                    className="bg-indigo-600 hover:bg-indigo-700 text-white text-xs"
                                >
                                    {isProcessingPayments ? 'Zpracovávám...' : `Odeslat výzvy k platbě (${dueFutureBookings.length})`}
                                </Button>
                            )}
                            <div className="text-xs font-medium text-stone-500">
                                Zobrazeno {filteredBookings.length} rezervací
                            </div>
                        </div>
                    </div>

                    <div className="overflow-x-auto">
                        <table className="w-full text-sm text-left">
                            <thead className="bg-stone-100 text-stone-500 uppercase text-xs font-bold">
                                <tr>
                                    <th className="px-6 py-4">ID</th>
                                    <th className="px-6 py-4">Termín</th>
                                    <th className="px-6 py-4">Lektor & Služba</th>
                                    <th className="px-6 py-4">Místnost</th>
                                    <th className="px-6 py-4">Status</th>
                                    <th className="px-6 py-4 text-right">Akce</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-stone-100">
                                {filteredBookings.map(booking => {
                                    const isPast = parseLocalDate(booking.date) < new Date(new Date().setHours(0,0,0,0));
                                    const isCancelled = booking.status === 'cancelled';
                                    
                                    return (
                                        <tr key={booking.id} className={`hover:bg-stone-50 transition-colors ${isPast || isCancelled ? 'opacity-60 bg-stone-50' : ''}`}>
                                            <td className="px-6 py-4 font-mono text-xs text-stone-400">#{booking.id.slice(-4)}</td>
                                            <td className="px-6 py-4">
                                                <div className="font-bold text-stone-900">{formatLocalDate(booking.date)}</div>
                                                <div className="text-stone-500">{booking.time} ({booking.durationMinutes} min)</div>
                                                {booking.shortenedAt && (
                                                    <div className="mt-1">
                                                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200" title={`Zkráceno administrátorkou z ${booking.originalDurationMinutes} min. Vráceno ${booking.shortenRefundAmount || 0} Kč na kartu.`}>
                                                            <Scissors className="w-2.5 h-2.5 text-amber-700" /> Zkráceno ({booking.originalDurationMinutes} ➔ {booking.durationMinutes} min)
                                                        </span>
                                                    </div>
                                                )}
                                            </td>
                                            <td className="px-6 py-4">
                                                <div className="font-bold text-stone-900">{resolvePractitionerDisplayName(booking, practitioners)}</div>
                                                {booking.bookingType === 'group_event' && (
                                                    <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-indigo-100 text-indigo-800 border border-indigo-200 mr-1.5 mt-0.5">
                                                        Skupinová akce
                                                    </span>
                                                )}
                                                {booking.serviceName && (
                                                    <div className="text-xs text-indigo-600 font-medium">{booking.serviceName}</div>
                                                )}
                                            </td>
                                            <td className="px-6 py-4">
                                                <div className="flex flex-col gap-1">
                                                    <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-bold w-fit ${booking.room === 1 ? 'bg-purple-50 text-purple-700' : 'bg-blue-50 text-blue-700'}`}>
                                                        {booking.room === 1 ? 'Malá (R1)' : 'Velká (R2)'}
                                                    </span>
                                                    <span className="inline-flex items-center gap-1 text-[11px] text-stone-600 font-medium">
                                                        {booking.equipment === 'futon' ? (
                                                            <><Layers className="w-3 h-3 text-stone-500" /> Futon</>
                                                        ) : booking.equipment === 'none' ? (
                                                            <><X className="w-3 h-3 text-stone-400" /> Bez</>
                                                        ) : (
                                                            <><Bed className="w-3 h-3 text-indigo-500" /> Lehátko</>
                                                        )}
                                                    </span>
                                                </div>
                                            </td>
                                            <td className="px-6 py-4">
                                                {!['cancelled', 'refunded'].includes(booking.status) ? (
                                                    <span className="text-green-600 flex items-center gap-1 text-xs font-bold"><CheckCircle className="w-3 h-3" /> Potvrzeno</span>
                                                ) : (
                                                    <span className="text-red-400 flex items-center gap-1 text-xs font-bold"><XCircle className="w-3 h-3" /> Zrušeno</span>
                                                )}
                                            </td>
                                            <td className="px-6 py-4 text-right">
                                                {!isPast && !isCancelled && (
                                                    <div className="flex items-center justify-end gap-2">
                                                        {booking.durationMinutes > 30 && (
                                                            <Button 
                                                                size="sm" 
                                                                variant="outline" 
                                                                className="text-xs border-amber-300 text-amber-800 bg-amber-50/50 hover:bg-amber-100 hover:border-amber-400 font-semibold"
                                                                onClick={() => setBookingToShorten(booking)}
                                                                title="Zkrátit lekci lektora a vrátit rozdíl ceny na kartu"
                                                            >
                                                                <Scissors className="w-3 h-3 mr-1 text-amber-700" /> Zkrátit
                                                            </Button>
                                                        )}
                                                        <Button 
                                                            size="sm" 
                                                            variant="outline" 
                                                            className="text-xs border-indigo-200 text-indigo-700 hover:bg-indigo-50"
                                                            onClick={() => setReschedulingBooking(booking)}
                                                        >
                                                            <Clock className="w-3 h-3 mr-1" /> Přesunout
                                                        </Button>
                                                        <Button 
                                                            size="sm" 
                                                            variant="outline" 
                                                            className="text-xs border-red-200 text-red-600 hover:bg-red-50 hover:border-red-300"
                                                            onClick={async () => {
                                                                const isSelf = booking.bookedByUserId === 'admin';
                                                                const practitionerName = resolvePractitionerDisplayName(booking, practitioners);
                                                                const isPaid = (booking.status === 'paid' || booking.status === 'completed') && (booking.price > 0);
                                                                const confirmMsg = isSelf 
                                                                    ? `Opravdu chcete zrušit Vaši rezervaci z ${formatLocalDate(booking.date)} v ${booking.time}?` 
                                                                    : isPaid
                                                                        ? `Opravdu chcete zrušit rezervaci lektora (${practitionerName}) z ${formatLocalDate(booking.date)} v ${booking.time}?\n\nJde o zrušení ze strany studia (Eva): lektorovi bude vrácena celá částka 100 % (${booking.price} Kč) bez uplatnění storno poplatku.`
                                                                        : `Opravdu chcete zrušit rezervaci lektora (${practitionerName}) z ${formatLocalDate(booking.date)} v ${booking.time}?`;
                                                                if (!window.confirm(confirmMsg)) return;

                                                                try {
                                                                    if (booking.paymentId) {
                                                                        const res = await fetch('/api/refund', {
                                                                            method: 'POST',
                                                                            headers: {
                                                                                'Content-Type': 'application/json',
                                                                                'Authorization': `Bearer ${token}`
                                                                            },
                                                                            body: JSON.stringify({
                                                                                paymentId: booking.paymentId,
                                                                                amount: booking.price * 100
                                                                            })
                                                                        });
                                                                        const data = await res.json().catch(() => ({}));
                                                                        if (!res.ok) throw new Error(data.error || 'Refundace platby selhala');
                                                                        if (data.manualRefundRequired) {
                                                                            addToast('info', 'Zrušeno – manuální refundace', `Plná částka ${booking.price} Kč byla zařazena k manuálnímu vyplacení z bankovního účtu.`);
                                                                        } else {
                                                                            addToast('success', 'Rezervace zrušena a refundována', `Lektorovi byla vrácena plná částka 100 % (${booking.price} Kč) bez storno poplatku.`);
                                                                        }
                                                                    } else {
                                                                        addToast('success', 'Rezervace zrušena', 'Termín byl okamžitě uvolněn.');
                                                                    }
                                                                    await onCancel(booking.id);
                                                                } catch (err: any) {
                                                                    addToast('error', 'Chyba', err.message || 'Nepodařilo se zrušit rezervaci.');
                                                                }
                                                            }}
                                                        >
                                                            <X className="w-3 h-3 mr-1" /> Zrušit
                                                        </Button>
                                                    </div>
                                                )}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            {/* === TEAM TAB === */}
            {activeTab === 'team' && (
                <div className="bg-white rounded-xl shadow-sm border border-stone-200 overflow-hidden animate-in slide-in-from-bottom-2 fade-in">
                    <div className="p-6 border-b border-stone-200 flex justify-between items-center">
                        <div>
                            <h2 className="text-lg font-bold text-stone-900">Správa Lektorů</h2>
                            <p className="text-stone-500 text-sm">Aktivace/deaktivace profilů a správa údajů.</p>
                        </div>
                        <Button onClick={handleOpenAddModal} className="flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-white">
                            <Plus className="w-4 h-4" /> Přidat člena
                        </Button>
                    </div>
                    <div className="divide-y divide-stone-100">
                        {practitioners.filter(p => p.role !== Role.ADMIN).map(p => (
                            <div key={p.id} className={`p-6 flex items-center justify-between ${!p.isActive ? 'bg-stone-50 opacity-75' : ''}`}>
                                <div className="flex items-center gap-4">
                                    <div className="w-12 h-12 rounded-full overflow-hidden border border-stone-200">
                                        <img src={p.imageUrl} alt={p.name} className={`w-full h-full object-cover ${!p.isActive ? 'grayscale' : ''}`} />
                                    </div>
                                    <div>
                                        <h3 className="font-bold text-stone-900 flex items-center gap-2">
                                            {p.name}
                                            {!p.isActive && <span className="text-[10px] bg-stone-200 text-stone-600 px-1.5 py-0.5 rounded uppercase tracking-wide">Neaktivní</span>}
                                        </h3>
                                        <p className="text-sm text-stone-500">{p.title}</p>
                                    </div>
                                </div>
                                <div className="flex items-center gap-3">
                                    <div className="text-right text-xs text-stone-400 mr-4 hidden md:block">
                                        <div>{p.role}</div>
                                        <div>ID: {p.id}</div>
                                    </div>
                                    <Button 
                                        variant="outline" 
                                        size="sm"
                                        onClick={() => handleToggleActive(p)}
                                        className={p.isActive ? "hover:bg-red-50 hover:text-red-600 hover:border-red-200" : "hover:bg-green-50 hover:text-green-600 hover:border-green-200"}
                                    >
                                        {p.isActive ? <EyeOff className="w-4 h-4 mr-1" /> : <Eye className="w-4 h-4 mr-1" />}
                                        {p.isActive ? 'Skrýt profil' : 'Aktivovat'}
                                    </Button>
                                    <Button size="sm" variant="secondary" onClick={() => handleOpenEditModal(p)}>
                                        <Edit className="w-4 h-4 mr-1" /> Upravit
                                    </Button>
                                    {p.id !== 'admin' && p.id !== 'guest' && (
                                        <Button
                                            size="sm"
                                            variant="outline"
                                            onClick={() => handleDeletePractitioner(p)}
                                            className="hover:bg-red-50 hover:text-red-600 hover:border-red-200"
                                        >
                                            <Trash2 className="w-4 h-4 mr-1" /> Smazat
                                        </Button>
                                    )}
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* === EVENTS TAB === */}
            {activeTab === 'events' && (
                <div className="space-y-6 animate-in slide-in-from-bottom-2 fade-in">
                    <div className="flex justify-between items-center">
                        <h2 className="text-2xl font-bold text-stone-900 font-heading">Skupinové Události a Workshopy</h2>
                        <Button onClick={() => handleOpenEventModal()} className="flex items-center gap-2">
                            <Plus className="w-4 h-4" /> Nová Událost
                        </Button>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                        {sortedGroupEvents.map(event => {
                            const registeredCount = eventRegistrations.filter(r => r.eventId === event.id && r.paymentStatus !== 'cancelled').reduce((acc, curr) => acc + (curr.ticketTypeSpots || 1), 0);
                            const isFull = registeredCount >= event.capacity;
                            const practitioner = practitioners.find(p => p.id === event.practitionerId);
                            const practitionerDisplayName = event.practitionerName || (event.practitionerId === 'guest' ? 'Externí lektor' : (practitioner?.name || 'Nezadáno'));
                            const isPreview = isPreviewEnvironment();
                            const eventUrl = isPreview 
                                ? `${window.location.origin}/#/event/${event.id}` 
                                : `${window.location.origin}/event/${event.id}`;

                            return (
                                <div key={event.id} className="bg-white rounded-xl border border-stone-200 shadow-sm overflow-hidden flex flex-col">
                                    <div className="bg-indigo-50 p-4 border-b border-indigo-100 flex justify-between items-start">
                                        <div>
                                            <h3 className="font-bold text-lg text-indigo-900">{event.title}</h3>
                                            <p className="text-sm text-indigo-700 font-medium">{practitionerDisplayName}</p>
                                        </div>
                                        <div className={`px-2 py-1 rounded text-xs font-bold ${isFull ? 'bg-red-100 text-red-700' : 'bg-green-100 text-green-700'}`}>
                                            {registeredCount} / {event.capacity}
                                        </div>
                                    </div>
                                    <div className="p-4 flex-grow space-y-3">
                                        <div className="flex items-center gap-2 text-sm text-stone-600">
                                            <Calendar className="w-4 h-4" /> {formatLocalDate(event.date)}
                                        </div>
                                        <div className="flex items-center gap-2 text-sm text-stone-600">
                                            <Clock className="w-4 h-4" /> {event.startTime} - {event.endTime}
                                        </div>
                                        <div className="flex items-center gap-2 text-sm text-stone-600">
                                            <DollarSign className="w-4 h-4" /> {event.price} Kč
                                        </div>
                                        <div className="flex items-center gap-2 text-xs font-semibold text-indigo-700 bg-indigo-50/70 border border-indigo-100 rounded-lg px-2.5 py-1 w-fit">
                                            {event.equipment === 'table' ? (
                                                <><Bed className="w-3.5 h-3.5" /> Příprava: Lehátko</>
                                            ) : event.equipment === 'futon' ? (
                                                <><Layers className="w-3.5 h-3.5" /> Příprava: Futon</>
                                            ) : (
                                                <><span>Příprava: Volný sál (bez lehátka i futonu)</span></>
                                            )}
                                        </div>
                                        <p className="text-sm text-stone-500 line-clamp-2 mt-2">{event.description}</p>
                                    </div>
                                    <div className="p-4 border-t border-stone-100 bg-stone-50 flex justify-between items-center">
                                        <button 
                                            onClick={() => {
                                                navigator.clipboard.writeText(eventUrl);
                                                addToast('success', 'Zkopírováno', 'Odkaz na událost byl zkopírován do schránky.');
                                            }}
                                            className="text-indigo-600 hover:text-indigo-800 text-sm font-medium flex items-center gap-1"
                                        >
                                            <Link className="w-4 h-4" /> Kopírovat odkaz
                                        </button>
                                        <div className="flex gap-2">
                                            <Button 
                                                variant="outline" 
                                                size="sm" 
                                                className="text-indigo-600 border-indigo-200 hover:bg-indigo-50" 
                                                onClick={() => setSelectedParticipantsEventId(event.id)}
                                                title="Zobrazit přihlášené účastníky"
                                            >
                                                <Users className="w-4 h-4" /> <span className="hidden sm:inline ml-1 text-xs">Účastníci</span>
                                            </Button>
                                            <Button variant="outline" size="sm" onClick={() => handleOpenEventModal(event)}>
                                                <Edit className="w-4 h-4" />
                                            </Button>
                                            <Button variant="outline" size="sm" className="text-red-600 hover:bg-red-50 hover:border-red-200" onClick={() => handleDeleteEvent(event.id)}>
                                                <Trash2 className="w-4 h-4" />
                                            </Button>
                                            <Button variant="outline" size="sm" onClick={() => window.open(eventUrl, '_blank')}>
                                                Zobrazit
                                            </Button>
                                        </div>
                                    </div>
                                </div>
                            );
                        })}
                        {sortedGroupEvents.length === 0 && (
                            <div className="col-span-full text-center py-12 bg-white rounded-xl border border-stone-200 border-dashed">
                                <Megaphone className="w-12 h-12 text-stone-300 mx-auto mb-3" />
                                <h3 className="text-lg font-medium text-stone-900">Zatím žádné události</h3>
                                <p className="text-stone-500 mt-1 mb-4">Vytvořte první skupinovou událost nebo workshop.</p>
                                <Button onClick={() => handleOpenEventModal()}>Vytvořit událost</Button>
                            </div>
                        )}
                    </div>
                </div>
            )}
            
            {/* === CALENDAR TAB === */}
            {activeTab === 'calendar' && (
                <div className="animate-in slide-in-from-bottom-2 fade-in">
                    {/* Master kalendář do telefonu (Apple / Google) */}
                    <div className="mb-4 bg-white border border-stone-200 rounded-xl p-4">
                        <div className="flex items-center justify-between gap-3 flex-wrap">
                            <div className="flex items-center gap-2 text-sm text-stone-600">
                                <Smartphone className="w-4 h-4 text-indigo-600" />
                                <span>Chceš mít <strong>celý kalendář studia</strong> (obě místnosti, všichni lektoři) v telefonu?</span>
                            </div>
                            <button
                                onClick={handleGetMasterCalendarUrl}
                                disabled={masterCalLoading}
                                className="text-indigo-700 hover:text-indigo-900 hover:bg-indigo-50 px-3 py-1.5 rounded-lg transition-colors flex items-center gap-2 text-sm font-bold border border-indigo-200 disabled:opacity-50"
                            >
                                {masterCalLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Calendar className="w-4 h-4" />} Přidat do telefonu
                            </button>
                        </div>
                        {masterCalUrl && (
                            <div className="mt-3 bg-indigo-50 border border-indigo-200 rounded-xl p-4 text-sm">
                                <p className="font-bold text-indigo-900 mb-1 flex items-center gap-2"><Calendar className="w-4 h-4" /> Napojení na kalendář (Google / Apple)</p>
                                <p className="text-indigo-800 mb-2 text-xs leading-relaxed">
                                    <strong>iPhone:</strong> klepni na „Přidat do Apple kalendáře" níže → potvrď odběr.<br/>
                                    <strong>Google:</strong> „+" → Přidat kalendář → Z adresy URL → vlož odkaz.<br/>
                                    <strong>Apple (Mac):</strong> Kalendář → Soubor → Nový odběr kalendáře → vlož odkaz.<br/>
                                    Všechny rezervace (M1 i M2) včetně skupinových akcí a workshopů se v kalendáři automaticky synchronizují.
                                </p>
                                <div className="flex items-center gap-2 flex-wrap">
                                    <input
                                        readOnly
                                        value={masterCalUrl}
                                        onClick={(e) => (e.target as HTMLInputElement).select()}
                                        className="flex-1 min-w-[200px] p-2 border border-indigo-200 rounded-lg text-xs bg-white font-mono"
                                    />
                                    <a
                                        href={masterCalUrl.replace(/^https?:\/\//, 'webcal://')}
                                        className="bg-indigo-600 hover:bg-indigo-700 text-white px-3 py-2 rounded-lg text-xs font-bold whitespace-nowrap"
                                    >
                                        Přidat do Apple kalendáře
                                    </a>
                                </div>
                                <p className="text-[11px] text-indigo-500 mt-2">Odkaz je tajný — kdo ho má, vidí obsazenost studia. Neposílej ho dál.</p>
                            </div>
                        )}
                    </div>
                    <StudioSchedule
                        currentUser={practitioners.find(p => p.role === Role.ADMIN) || practitioners[0]}
                        allBookings={allBookings}
                        groupEvents={groupEvents}
                        onBook={onBook}
                        onCancel={onCancel}
                        onLogout={onLogout}
                    />
                </div>
            )}

            {/* Event Modal */}
            {isEventModalOpen && (
                <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
                    <div className="bg-white rounded-2xl shadow-xl w-full max-w-2xl max-h-[90vh] overflow-y-auto animate-in zoom-in-95">
                        <div className="flex justify-between items-center p-6 border-b border-stone-100 sticky top-0 bg-white z-10">
                            <h2 className="text-2xl font-bold font-heading text-stone-900">{editingEventId ? 'Upravit Událost' : 'Nová Skupinová Událost'}</h2>
                            <button onClick={() => setIsEventModalOpen(false)} className="text-stone-400 hover:text-stone-600 p-2">
                                <X className="w-6 h-6" />
                            </button>
                        </div>
                        
                        <form onSubmit={handleEventSubmit} className="p-6 space-y-6">
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                                <div className="md:col-span-2">
                                    <label className="block text-sm font-bold text-stone-700 mb-1">Název události *</label>
                                    <input 
                                        type="text" 
                                        required
                                        value={eventForm.title}
                                        onChange={e => setEventForm({...eventForm, title: e.target.value})}
                                        className="w-full p-3 border border-stone-300 rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none"
                                        placeholder="Např. Večerní meditace"
                                    />
                                </div>

                                <div className="md:col-span-2">
                                    <label className="block text-sm font-bold text-stone-700 mb-1">Popis</label>
                                    <textarea 
                                        value={eventForm.description}
                                        onChange={e => setEventForm({...eventForm, description: e.target.value})}
                                        className="w-full p-3 border border-stone-300 rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none min-h-[100px]"
                                        placeholder="Popis události pro klienty..."
                                    />
                                </div>

                                <div>
                                    <label className="block text-sm font-bold text-stone-700 mb-1">Datum *</label>
                                    <input 
                                        type="date" 
                                        required
                                        value={eventForm.date}
                                        onChange={e => setEventForm({...eventForm, date: e.target.value})}
                                        className="w-full p-3 border border-stone-300 rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none"
                                    />
                                </div>

                                <div className="grid grid-cols-2 gap-4">
                                    <div>
                                        <label className="block text-sm font-bold text-stone-700 mb-1">Od *</label>
                                        <input 
                                            type="time" 
                                            required
                                            value={eventForm.startTime}
                                            onChange={e => setEventForm({...eventForm, startTime: e.target.value})}
                                            className="w-full p-3 border border-stone-300 rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-sm font-bold text-stone-700 mb-1">Do *</label>
                                        <input 
                                            type="time" 
                                            required
                                            value={eventForm.endTime}
                                            onChange={e => setEventForm({...eventForm, endTime: e.target.value})}
                                            className="w-full p-3 border border-stone-300 rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none"
                                        />
                                    </div>
                                </div>

                                <div>
                                    <label className="block text-sm font-bold text-stone-700 mb-1">Kapacita (počet osob) *</label>
                                    <input 
                                        type="number" 
                                        required
                                        min="1"
                                        value={eventForm.capacity}
                                        onChange={e => setEventForm({...eventForm, capacity: parseInt(e.target.value)})}
                                        className="w-full p-3 border border-stone-300 rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none"
                                    />
                                </div>

                                <div>
                                    <label className="block text-sm font-bold text-stone-700 mb-1">Cena (Kč) *</label>
                                    <input 
                                        type="number" 
                                        required
                                        min="0"
                                        value={eventForm.price}
                                        onChange={e => setEventForm({...eventForm, price: parseInt(e.target.value)})}
                                        className="w-full p-3 border border-stone-300 rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none"
                                    />
                                </div>

                                <div className="md:col-span-2">
                                    <label className="block text-sm font-bold text-stone-700 mb-1">Lektor *</label>
                                    <select 
                                        required
                                        value={eventForm.practitionerId}
                                        onChange={e => {
                                            const val = e.target.value;
                                            const p = practitioners.find(item => item.id === val);
                                            setEventForm({
                                                ...eventForm,
                                                practitionerId: val,
                                                practitionerName: val === 'guest' ? (eventForm.practitionerName || 'Externí lektor') : (p?.name || '')
                                            });
                                        }}
                                        className="w-full p-3 border border-stone-300 rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none"
                                    >
                                        <option value="">Vyberte lektora</option>
                                        <option value="guest">✨ Externí lektor</option>
                                        {practitioners.filter(p => p.isActive && p.id !== 'guest').map(p => (
                                            <option key={p.id} value={p.id}>{p.name}</option>
                                        ))}
                                    </select>

                                    {eventForm.practitionerId === 'guest' && (
                                        <div className="mt-3 bg-indigo-50/60 p-3.5 rounded-xl border border-indigo-100 animate-in fade-in slide-in-from-top-1">
                                            <label className="block text-xs font-bold text-indigo-950 mb-1">
                                                Jméno externího lektora (volitelné)
                                            </label>
                                            <input 
                                                type="text" 
                                                placeholder="např. Katka, Jan Novák (pokud necháte prázdné, zobrazí se 'Externí lektor')"
                                                value={eventForm.practitionerName === 'Externí lektor' ? '' : (eventForm.practitionerName || '')}
                                                onChange={e => setEventForm({ ...eventForm, practitionerName: e.target.value })}
                                                className="w-full p-2.5 bg-white border border-indigo-200 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 outline-none text-stone-800"
                                            />
                                            <p className="text-[11px] text-indigo-700/80 mt-1">
                                                Zadané jméno se zobrazí v přehledu události na webu i v potvrzovacích e-mailech účastníkům.
                                            </p>
                                        </div>
                                    )}
                                </div>

                                <div className="md:col-span-2">
                                    <label className="block text-sm font-bold text-stone-700 mb-1.5">Příprava sálu / Vybavení (Velká místnost M2)</label>
                                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                                        <button
                                            type="button"
                                            onClick={() => setEventForm({ ...eventForm, equipment: 'none' })}
                                            className={`p-3 rounded-xl border text-left transition-all flex items-center gap-2.5 ${
                                                (eventForm.equipment || 'none') === 'none'
                                                    ? 'border-indigo-600 bg-indigo-50 text-indigo-950 ring-1 ring-indigo-300 shadow-xs'
                                                    : 'border-stone-200 bg-white text-stone-600 hover:border-stone-300'
                                            }`}
                                        >
                                            <X className="w-4 h-4 text-indigo-600 shrink-0" />
                                            <div>
                                                <div className="text-xs font-bold">Volný sál</div>
                                                <div className="text-[11px] text-stone-500">Bez lehátka i futonu</div>
                                            </div>
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setEventForm({ ...eventForm, equipment: 'table' })}
                                            className={`p-3 rounded-xl border text-left transition-all flex items-center gap-2.5 ${
                                                eventForm.equipment === 'table'
                                                    ? 'border-indigo-600 bg-indigo-50 text-indigo-950 ring-1 ring-indigo-300 shadow-xs'
                                                    : 'border-stone-200 bg-white text-stone-600 hover:border-stone-300'
                                            }`}
                                        >
                                            <Bed className="w-4 h-4 text-indigo-600 shrink-0" />
                                            <div>
                                                <div className="text-xs font-bold">Lehátko</div>
                                                <div className="text-[11px] text-stone-500">Připravit masážní stůl</div>
                                            </div>
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setEventForm({ ...eventForm, equipment: 'futon' })}
                                            className={`p-3 rounded-xl border text-left transition-all flex items-center gap-2.5 ${
                                                eventForm.equipment === 'futon'
                                                    ? 'border-indigo-600 bg-indigo-50 text-indigo-950 ring-1 ring-indigo-300 shadow-xs'
                                                    : 'border-stone-200 bg-white text-stone-600 hover:border-stone-300'
                                            }`}
                                        >
                                            <Layers className="w-4 h-4 text-indigo-600 shrink-0" />
                                            <div>
                                                <div className="text-xs font-bold">Futon</div>
                                                <div className="text-[11px] text-stone-500">Připravit futon na zem</div>
                                            </div>
                                        </button>
                                    </div>
                                    <p className="text-[11px] text-stone-500 mt-1.5">
                                        Ostatní lektoři tuto informaci uvidí v kalendáři přímo u štítku „Skupinová akce“, aby věděli, jak sál připravit nebo sklidit.
                                    </p>
                                </div>

                                <div className="md:col-span-2 border-t border-stone-100 pt-6">
                                    <div className="flex justify-between items-center mb-4">
                                        <div>
                                            <h4 className="font-bold text-stone-900 text-sm">Varianty vstupenek (Volitelné)</h4>
                                            <p className="text-xs text-stone-500">Můžete přidat více variant cen a spotřeby míst pro tuto akci (např. Základní: 350 Kč, Rodič + dítě: 500 Kč / 2 místa).</p>
                                        </div>
                                        <Button 
                                            type="button" 
                                            variant="outline" 
                                            size="sm"
                                            className="text-xs"
                                            onClick={() => {
                                                const currentTypes = eventForm.ticketTypes || [];
                                                setEventForm({
                                                    ...eventForm,
                                                    ticketTypes: [
                                                        ...currentTypes,
                                                        { id: crypto.randomUUID(), name: '', price: 0, spots: 1 }
                                                    ]
                                                });
                                            }}
                                        >
                                            + Přidat variantu
                                        </Button>
                                    </div>

                                    {(eventForm.ticketTypes && eventForm.ticketTypes.length > 0) ? (
                                        <div className="space-y-3">
                                            {eventForm.ticketTypes.map((ticket, index) => (
                                                <div key={ticket.id} className="flex flex-col sm:flex-row items-stretch sm:items-end gap-3 p-3 bg-stone-50 rounded-xl border border-stone-200">
                                                    <div className="flex-grow">
                                                        <label className="block text-[10px] uppercase tracking-wider font-bold text-stone-500 mb-0.5">Název varianty *</label>
                                                        <input 
                                                            type="text"
                                                            required
                                                            placeholder="Např. Rodič + dítě"
                                                            value={ticket.name}
                                                            onChange={e => {
                                                                const copy = [...(eventForm.ticketTypes || [])];
                                                                copy[index].name = e.target.value;
                                                                setEventForm({ ...eventForm, ticketTypes: copy });
                                                            }}
                                                            className="w-full p-2 bg-white border border-stone-300 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 outline-none"
                                                        />
                                                    </div>
                                                    <div className="w-full sm:w-28">
                                                        <label className="block text-[10px] uppercase tracking-wider font-bold text-stone-500 mb-0.5">Cena (Kč) *</label>
                                                        <input 
                                                            type="number"
                                                            required
                                                            min="0"
                                                            placeholder="500"
                                                            value={ticket.price}
                                                            onChange={e => {
                                                                const copy = [...(eventForm.ticketTypes || [])];
                                                                copy[index].price = parseInt(e.target.value) || 0;
                                                                setEventForm({ ...eventForm, ticketTypes: copy });
                                                            }}
                                                            className="w-full p-2 bg-white border border-stone-300 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 outline-none"
                                                        />
                                                    </div>
                                                    <div className="w-full sm:w-28">
                                                        <label className="block text-[10px] uppercase tracking-wider font-bold text-stone-500 mb-0.5">Zabere míst *</label>
                                                        <input 
                                                            type="number"
                                                            required
                                                            min="1"
                                                            placeholder="1"
                                                            value={ticket.spots}
                                                            onChange={e => {
                                                                const copy = [...(eventForm.ticketTypes || [])];
                                                                copy[index].spots = parseInt(e.target.value) || 1;
                                                                setEventForm({ ...eventForm, ticketTypes: copy });
                                                            }}
                                                            className="w-full p-2 bg-white border border-stone-300 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 outline-none"
                                                        />
                                                    </div>
                                                    <div className="flex justify-end">
                                                        <button 
                                                            type="button"
                                                            onClick={() => {
                                                                const copy = (eventForm.ticketTypes || []).filter(t => t.id !== ticket.id);
                                                                setEventForm({ ...eventForm, ticketTypes: copy });
                                                            }}
                                                            className="text-red-500 hover:text-red-700 p-2 hover:bg-red-50 rounded-lg transition-colors"
                                                            title="Smazat variantu"
                                                        >
                                                            <Trash2 className="w-4 h-4" />
                                                        </button>
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    ) : (
                                        <div className="text-center p-4 bg-stone-50 rounded-xl border border-dashed border-stone-200 text-stone-500 text-xs">
                                            Nejsou definovány žádné specifické varianty. Použije se výchozí základní cena.
                                        </div>
                                    )}
                                </div>
                            </div>
                            
                            {/* LIVE COLLISION & WARNING */}
                            {eventCollisionInfo && (() => {
                                if (eventCollisionInfo.hasCollision) {
                                    return (
                                        <div className="p-4 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 space-y-1">
                                            <div className="font-bold flex items-center gap-1">
                                                <AlertTriangle className="w-4 h-4 text-red-500" />
                                                Nelze uložit — Kolize ve Velké místnosti
                                            </div>
                                            <p>{eventCollisionInfo.reason}</p>
                                        </div>
                                    );
                                }

                                if (eventCollisionInfo.warning) {
                                    return (
                                        <div className="p-4 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-800 space-y-2">
                                            <div className="font-bold flex items-center gap-1 text-amber-900">
                                                <AlertTriangle className="w-4 h-4 text-amber-600" />
                                                Upozornění: Souběžná rezervace lektora
                                            </div>
                                            <p className="leading-normal">{eventCollisionInfo.warning}</p>
                                            <label className="flex items-start gap-2 pt-1 font-semibold cursor-pointer">
                                                <input
                                                    type="checkbox"
                                                    checked={confirmEventParallel}
                                                    onChange={e => setConfirmEventParallel(e.target.checked)}
                                                    className="mt-0.5 rounded border-amber-300 text-amber-600 focus:ring-amber-500"
                                                />
                                                <span>Beru na vědomí a chci přesto pokračovat</span>
                                            </label>
                                        </div>
                                    );
                                }

                                return null;
                            })()}

                            <div className="pt-6 border-t border-stone-100 flex justify-end gap-3">
                                <Button type="button" variant="outline" onClick={() => setIsEventModalOpen(false)}>Zrušit</Button>
                                <Button 
                                    type="submit" 
                                    disabled={!!eventCollisionInfo?.hasCollision || (!!eventCollisionInfo?.warning && !confirmEventParallel)}
                                    className="flex items-center gap-2"
                                >
                                    <Save className="w-4 h-4" /> {editingEventId ? 'Uložit změny' : 'Vytvořit Událost'}
                                </Button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            {/* Event Participants Modal */}
            {selectedParticipantsEventId && (() => {
                const event = groupEvents.find(e => e.id === selectedParticipantsEventId);
                const regs = eventRegistrations.filter(r => r.eventId === selectedParticipantsEventId);
                
                return (
                    <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
                        <div className="bg-white rounded-2xl shadow-xl w-full max-w-4xl max-h-[85vh] overflow-hidden flex flex-col animate-in zoom-in-95">
                            <div className="flex justify-between items-center p-6 border-b border-stone-100 sticky top-0 bg-white z-10">
                                <div>
                                    <h2 className="text-xl font-bold font-heading text-stone-900">Seznam účastníků: {event?.title}</h2>
                                    <p className="text-sm text-stone-500 mt-1">
                                        Termín: {event ? formatLocalDate(event.date) : ''} v {event?.startTime} - {event?.endTime} • Obsazenost: {regs.filter(r => r.paymentStatus !== 'cancelled').reduce((acc, curr) => acc + (curr.ticketTypeSpots || 1), 0)} / {event?.capacity} míst
                                    </p>
                                </div>
                                <button onClick={() => setSelectedParticipantsEventId(null)} className="text-stone-400 hover:text-stone-600 p-2">
                                    <X className="w-6 h-6" />
                                </button>
                            </div>

                            <div className="flex-grow overflow-y-auto p-6">
                                {regs.length === 0 ? (
                                    <div className="text-center py-16">
                                        <Users className="w-12 h-12 text-stone-300 mx-auto mb-3" />
                                        <p className="text-stone-500">Zatím se na tuto akci nikdo nepřihlásil.</p>
                                    </div>
                                ) : (
                                    <div className="overflow-x-auto">
                                        <table className="w-full text-left border-collapse">
                                            <thead>
                                                <tr className="border-b border-stone-100 text-stone-400 text-xs uppercase tracking-wider">
                                                    <th className="pb-3 font-semibold">Jméno klienta</th>
                                                    <th className="pb-3 font-semibold">Varianta / Vstupné</th>
                                                    <th className="pb-3 font-semibold">E-mail</th>
                                                    <th className="pb-3 font-semibold">Telefon</th>
                                                    <th className="pb-3 font-semibold">Datum přihlášení</th>
                                                    <th className="pb-3 font-semibold">Stav platby / GoPay ID</th>
                                                    <th className="pb-3 font-semibold text-right">Akce</th>
                                                </tr>
                                            </thead>
                                            <tbody className="divide-y divide-stone-100 text-stone-700 text-sm">
                                                {regs.map(reg => {
                                                    const date = new Date(reg.registeredAt);
                                                    const formattedRegDate = !isNaN(date.getTime()) 
                                                        ? `${date.getDate()}. ${date.getMonth() + 1}. ${date.getFullYear()} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
                                                        : reg.registeredAt;

                                                    return (
                                                        <tr key={reg.id} className="hover:bg-stone-50/50">
                                                            <td className="py-4 font-medium text-stone-900">{reg.clientName}</td>
                                                            <td className="py-4">
                                                                <div className="font-semibold text-stone-800">{reg.ticketTypeName || 'Základní'}</div>
                                                                <div className="text-xs text-stone-500">
                                                                    {reg.ticketTypePrice ?? event?.price} Kč ({reg.ticketTypeSpots || 1} {reg.ticketTypeSpots === 1 ? 'místo' : 'místa'})
                                                                </div>
                                                            </td>
                                                            <td className="py-4">
                                                                <a href={`mailto:${reg.clientEmail}`} className="text-indigo-600 hover:underline">{reg.clientEmail}</a>
                                                            </td>
                                                            <td className="py-4 text-stone-500">{reg.clientPhone || '—'}</td>
                                                            <td className="py-4 text-stone-500">{formattedRegDate}</td>
                                                            <td className="py-4">
                                                                <div className="flex flex-col gap-1 items-start">
                                                                    {reg.paymentStatus === 'paid' && (
                                                                        <span className="inline-flex items-center gap-1 bg-green-50 text-green-700 px-2.5 py-1 rounded-full text-xs font-bold">
                                                                            <CheckCircle className="w-3.5 h-3.5" /> Zaplaceno
                                                                        </span>
                                                                    )}
                                                                    {reg.paymentStatus === 'awaiting_payment' && (
                                                                        <span className="inline-flex items-center gap-1 bg-yellow-50 text-yellow-700 px-2.5 py-1 rounded-full text-xs font-bold">
                                                                            <Clock className="w-3.5 h-3.5" /> Čeká na platbu
                                                                        </span>
                                                                    )}
                                                                    {reg.paymentStatus === 'cancelled' && (
                                                                        <span className="inline-flex items-center gap-1 bg-red-50 text-red-700 px-2.5 py-1 rounded-full text-xs font-bold">
                                                                            <XCircle className="w-3.5 h-3.5" /> Stornováno
                                                                        </span>
                                                                    )}
                                                                    {reg.paymentStatus === 'unpaid' && (
                                                                        <span className="inline-flex items-center gap-1 bg-stone-100 text-stone-700 px-2.5 py-1 rounded-full text-xs font-bold">
                                                                            Nezaplaceno
                                                                        </span>
                                                                    )}
                                                                    
                                                                    {reg.paymentId && (
                                                                        <span className="text-[10px] text-stone-400 font-mono">
                                                                            GoPay ID: {reg.paymentId}
                                                                        </span>
                                                                    )}
                                                                </div>
                                                            </td>
                                                            <td className="py-4 text-right">
                                                                <div className="flex gap-2 justify-end">
                                                                    {reg.paymentStatus !== 'paid' && reg.paymentStatus !== 'cancelled' && (
                                                                        <Button 
                                                                            variant="outline" 
                                                                            size="sm" 
                                                                            className="text-green-600 hover:bg-green-50 hover:border-green-200 text-xs font-bold py-1 px-2"
                                                                            disabled={isActionPending}
                                                                            onClick={async () => {
                                                                                if (!confirm(`Opravdu chcete označit registraci pro "${reg.clientName}" za zaplacenou?`)) return;
                                                                                setIsActionPending(true);
                                                                                const success = await useStore.getState().adminMarkRegistrationAsPaid(reg.id);
                                                                                setIsActionPending(false);
                                                                                if (success) {
                                                                                    addToast('success', 'Zaplaceno', 'Registrace byla úspěšně označena jako zaplacená a potvrzovací e-mail byl odeslán.');
                                                                                } else {
                                                                                    addToast('error', 'Chyba', 'Nepodařilo se označit platbu.');
                                                                                }
                                                                            }}
                                                                        >
                                                                            Potvrdit platbu
                                                                        </Button>
                                                                    )}
                                                                    {reg.paymentStatus !== 'cancelled' && (
                                                                        <Button 
                                                                            variant="outline" 
                                                                            size="sm" 
                                                                            className="text-red-600 hover:bg-red-50 hover:border-red-200 text-xs font-bold py-1 px-2"
                                                                            disabled={isActionPending}
                                                                            onClick={async () => {
                                                                                if (!confirm(`Opravdu chcete stornovat registraci pro "${reg.clientName}"? Tímto uvolníte ${reg.ticketTypeSpots || 1} místa v kapacitě.`)) return;
                                                                                setIsActionPending(true);
                                                                                const success = await useStore.getState().adminCancelRegistration(reg.id);
                                                                                setIsActionPending(false);
                                                                                if (success) {
                                                                                    addToast('success', 'Stornováno', 'Registrace byla stornována, kapacita byla uvolněna a klientovi byl odeslán e-mail.');
                                                                                } else {
                                                                                    addToast('error', 'Chyba', 'Nepodařilo se stornovat registraci.');
                                                                                }
                                                                            }}
                                                                        >
                                                                            Storno
                                                                        </Button>
                                                                    )}
                                                                </div>
                                                            </td>
                                                        </tr>
                                                    );
                                                })}
                                            </tbody>
                                        </table>
                                    </div>
                                )}
                            </div>

                            <div className="p-6 border-t border-stone-100 bg-stone-50 flex justify-end">
                                <Button onClick={() => setSelectedParticipantsEventId(null)}>
                                    Zavřít
                                </Button>
                            </div>
                        </div>
                    </div>
                );
            })()}

            {/* Reschedule Modal */}
            {reschedulingBooking && (
                <RescheduleModal 
                    booking={reschedulingBooking} 
                    allBookings={allBookings}
                    onClose={() => setReschedulingBooking(null)} 
                    onConfirm={async (date, time, reason, newRoom, newEquipment) => {
                        try {
                            await onAdminReschedule(reschedulingBooking.id, date, time, reason, newRoom, newEquipment);
                            setReschedulingBooking(null);
                            const roomName = (newRoom || reschedulingBooking.room) === 1 ? 'Místnost 1 (Malá)' : 'Místnost 2 (Velká)';
                            const eqLabel = newEquipment === 'futon' ? 'Futon' : newEquipment === 'table' ? 'Lehátko' : 'Bez';
                            addToast('success', 'Rezervace upravena', `Rezervace byla úspěšně uložena na ${formatLocalDate(date)} v ${time} v ${roomName} (${eqLabel}).`);
                        } catch (err: any) {
                            addToast('error', 'Chyba přesunu', err.message || 'Nepodařilo se přesunout rezervaci.');
                        }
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
                            addToast('success', 'Rezervace zkrácena', `Rezervace byla zkrácena na ${newDur} minut a částka ${refundAmt} Kč byla vrácena lektorovi na kartu.`);
                        } else {
                            addToast('success', 'Rezervace zkrácena', `Rezervace byla úspěšně zkrácena na ${newDur} minut.`);
                        }
                        setBookingToShorten(null);
                    }}
                />
            )}

            {/* Add/Edit Practitioner Modal */}
            {isPractitionerModalOpen && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-in fade-in">
                    <div className="bg-white rounded-xl shadow-2xl w-full max-w-md overflow-hidden">
                        <div className="bg-indigo-600 p-4 flex justify-between items-center text-white">
                            <h3 className="font-bold text-lg flex items-center gap-2">
                                {editingPractitionerId ? <Edit className="w-5 h-5" /> : <Plus className="w-5 h-5" />}
                                {editingPractitionerId ? 'Upravit člena týmu' : 'Přidat člena týmu'}
                            </h3>
                            <button onClick={() => setIsPractitionerModalOpen(false)} className="hover:bg-white/20 p-1 rounded-full"><X className="w-5 h-5" /></button>
                        </div>
                        
                        <form onSubmit={handlePractitionerSubmit} className="p-6 space-y-4">
                            <div className="flex items-center gap-4">
                                <div className="w-20 h-20 rounded-full overflow-hidden border-2 border-stone-200 bg-stone-100 flex items-center justify-center shrink-0">
                                    {practitionerForm.imageUrl
                                        ? <img src={practitionerForm.imageUrl} alt="Náhled" className="w-full h-full object-cover" />
                                        : <Users className="w-8 h-8 text-stone-300" />}
                                </div>
                                <div>
                                    <label className="block text-sm font-bold text-stone-700 mb-1">Fotka lektora</label>
                                    <input
                                        type="file"
                                        accept="image/*"
                                        onChange={handlePhotoUpload}
                                        className="block w-full text-xs text-stone-600 file:mr-2 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:bg-indigo-50 file:text-indigo-700 file:font-medium hover:file:bg-indigo-100 cursor-pointer"
                                    />
                                    <p className="text-[10px] text-stone-500 mt-1">Fotka se automaticky zmenší a uloží k profilu. Nepovinné.</p>
                                </div>
                            </div>

                            <div>
                                <label className="block text-sm font-bold text-stone-700 mb-1">Jméno a Příjmení</label>
                                <input 
                                    type="text" 
                                    value={practitionerForm.name}
                                    onChange={e => setPractitionerForm({...practitionerForm, name: e.target.value})}
                                    className="w-full p-2 border border-stone-300 rounded-lg text-sm bg-white"
                                    placeholder="Např. Jana Novotná"
                                    required
                                />
                            </div>
                            
                            <div className="grid grid-cols-2 gap-4">
                                <div>
                                    <label className="block text-sm font-bold text-stone-700 mb-1">Titul / Role</label>
                                    <input 
                                        type="text" 
                                        value={practitionerForm.title}
                                        onChange={e => setPractitionerForm({...practitionerForm, title: e.target.value})}
                                        className="w-full p-2 border border-stone-300 rounded-lg text-sm bg-white"
                                        placeholder="Masérka"
                                    />
                                </div>
                                <div>
                                    <label className="block text-sm font-bold text-stone-700 mb-1">Kategorie</label>
                                    <select 
                                        value={practitionerForm.category}
                                        onChange={e => setPractitionerForm({...practitionerForm, category: e.target.value})}
                                        className="w-full p-2 border border-stone-300 rounded-lg text-sm bg-white"
                                    >
                                        <option value="Terapie 1-1">Terapie</option>
                                        <option value="Masáže">Masáže</option>
                                        <option value="Koučink">Koučink</option>
                                        <option value="Fyzio">Fyzio</option>
                                        <option value="Semináře">Jóga / Semináře</option>
                                        <option value="Pronájem prostor">Externista</option>
                                    </select>
                                </div>
                            </div>

                            <div>
                                <label className="block text-sm font-bold text-stone-700 mb-1">E-mail lektora</label>
                                <input
                                    type="email"
                                    value={practitionerForm.email}
                                    onChange={e => setPractitionerForm({...practitionerForm, email: e.target.value})}
                                    className="w-full p-2 border border-stone-300 rounded-lg text-sm bg-white"
                                    placeholder="lektor@centrumunity.cz"
                                />
                                <p className="text-[10px] text-stone-500 mt-1">
                                    Sem chodí potvrzení o rezervaci, platbě a storno. Nepovinné.
                                </p>
                            </div>

                            <div className="bg-indigo-50 p-4 rounded-lg border border-indigo-100">
                                <label className="block text-xs font-bold text-indigo-800 mb-1 flex items-center gap-1">
                                    <Lock className="w-3 h-3" /> PIN pro přihlášení
                                </label>
                                <input
                                    type="text"
                                    value={practitionerForm.pin}
                                    onChange={e => setPractitionerForm({...practitionerForm, pin: e.target.value})}
                                    className="w-full p-2 border border-indigo-200 rounded-lg text-sm bg-white font-mono text-center tracking-widest font-bold text-lg"
                                    placeholder="1234"
                                    maxLength={4}
                                    required
                                />
                                <p className="text-[10px] text-indigo-600 mt-2">
                                    * Tento PIN bude lektor používat pro vstup do svého profilu.
                                </p>
                            </div>

                            <div className="flex gap-3 pt-4">
                                <Button type="button" variant="ghost" onClick={() => setIsPractitionerModalOpen(false)} className="flex-1">Zrušit</Button>
                                <Button type="submit" className="flex-1 bg-indigo-600 hover:bg-indigo-700 text-white flex justify-center items-center gap-2">
                                    <Save className="w-4 h-4" /> {editingPractitionerId ? 'Uložit změny' : 'Vytvořit profil'}
                                </Button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            {/* Modal Náhledu účetního dokladu */}
            {previewReceipt && (
                <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4 backdrop-blur-sm animate-in fade-in">
                    <div className="bg-white rounded-2xl max-w-lg w-full shadow-2xl overflow-hidden border border-stone-200">
                        <div className={`px-6 py-4 border-b flex items-center justify-between ${
                            previewReceipt.isRefund ? 'bg-rose-50 border-rose-200' : 'bg-stone-50 border-stone-200'
                        }`}>
                            <div>
                                <div className="text-[11px] font-bold uppercase tracking-wider text-stone-500">
                                    {previewReceipt.docTypeLabel}
                                </div>
                                <div className={`text-base font-extrabold font-mono ${
                                    previewReceipt.isRefund ? 'text-rose-800' : 'text-emerald-800'
                                }`}>
                                    Č. dokladu: {previewReceipt.receiptNumber}
                                </div>
                            </div>
                            <button
                                onClick={() => setPreviewReceipt(null)}
                                className="p-1.5 text-stone-400 hover:text-stone-700 rounded-lg hover:bg-white/80"
                            >
                                <X className="w-5 h-5" />
                            </button>
                        </div>

                        <div className="p-6 space-y-3 text-sm">
                            <div className="flex justify-between gap-4 py-2 border-b border-stone-100">
                                <span className="text-stone-500">Dodavatel</span>
                                <div className="text-right">
                                    <div className="font-bold text-stone-900">{SUPPLIER_INFO.name}</div>
                                    <div className="text-xs text-stone-500">IČO: {SUPPLIER_INFO.ico} · Neplátce DPH</div>
                                    <div className="text-xs text-stone-500">{SUPPLIER_INFO.address}</div>
                                </div>
                            </div>

                            <div className="flex justify-between gap-4 py-2 border-b border-stone-100">
                                <span className="text-stone-500">Odběratel (plátce)</span>
                                <div className="text-right">
                                    <div className="font-bold text-stone-900">{previewReceipt.payerName}</div>
                                    {previewReceipt.payerEmail && <div className="text-xs text-stone-500">{previewReceipt.payerEmail}</div>}
                                </div>
                            </div>

                            <div className="flex justify-between gap-4 py-2 border-b border-stone-100">
                                <span className="text-stone-500">Datum a čas úhrady</span>
                                <span className="font-semibold text-stone-900">{previewReceipt.issuedDateTimeCz}</span>
                            </div>

                            <div className="flex justify-between gap-4 py-2 border-b border-stone-100">
                                <span className="text-stone-500">Předmět plnění</span>
                                <span className="font-semibold text-stone-900 text-right max-w-xs">{previewReceipt.subjectDescription}</span>
                            </div>

                            <div className="flex justify-between gap-4 py-2 border-b border-stone-100">
                                <span className="text-stone-500">Způsob úhrady</span>
                                <span className="font-semibold text-stone-900 text-right">{previewReceipt.paymentMethodLabel}</span>
                            </div>

                            {previewReceipt.paymentId && (
                                <div className="flex justify-between gap-4 py-2 border-b border-stone-100">
                                    <span className="text-stone-500">ID transakce (GoPay)</span>
                                    <span className="font-mono font-semibold text-stone-900">{previewReceipt.paymentId}</span>
                                </div>
                            )}

                            <div className="flex justify-between items-center pt-2">
                                <span className="text-base font-extrabold text-stone-900">
                                    {previewReceipt.isRefund ? 'Celkem vráceno' : 'Celkem uhrazeno'}
                                </span>
                                <span className={`text-2xl font-extrabold ${
                                    previewReceipt.isRefund ? 'text-rose-700' : 'text-emerald-700'
                                }`}>
                                    {previewReceipt.amountCzk >= 0 ? `${previewReceipt.amountCzk.toLocaleString('cs-CZ')}` : `−${Math.abs(previewReceipt.amountCzk).toLocaleString('cs-CZ')}`} Kč
                                </span>
                            </div>

                            <div className="pt-3 border-t border-dashed border-stone-200 text-[11px] text-stone-500 leading-relaxed">
                                Doklad byl automaticky vygenerován rezervačním systémem Centrum Unity ({SUPPLIER_INFO.web}). Nejsem plátce DPH, uvedená částka je konečná.
                            </div>
                        </div>

                        <div className="px-6 py-4 bg-stone-50 border-t border-stone-200 flex justify-end gap-2">
                            <Button
                                type="button"
                                variant="ghost"
                                onClick={() => window.print()}
                                className="inline-flex items-center gap-1.5 text-xs"
                            >
                                <Printer className="w-3.5 h-3.5" /> Tisknout / PDF
                            </Button>
                            <Button
                                type="button"
                                onClick={() => setPreviewReceipt(null)}
                                className="bg-stone-900 hover:bg-stone-800 text-white text-xs"
                            >
                                Zavřít
                            </Button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default AdminDashboard;