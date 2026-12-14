import React, { useState, useEffect, useMemo } from 'react';
import { Practitioner, Booking, Service, Role } from '../types';
import { BUFFER_SAME_USER, BUFFER_DIFF_USER, GENERATED_TIMES } from '../constants';
import { calculateRentalPrice } from '../utils/scheduler';
import { formatLocalDate, parseLocalDate } from '../utils/dateUtils';
import Button from '../components/Button';
import { MiniCalendar } from '../components/MiniCalendar';
import { Calendar, Check, Clock, Save, User, Settings, AlertCircle, Users, CreditCard, Wallet, Edit2, Plus, Trash2, LayoutList, Image as ImageIcon, Lock, Download, BoxSelect, ChevronLeft, ChevronRight, MapPin, X, FileText, QrCode, Apple, Loader2, ArrowRight, Bed, Layers, Sparkles, BarChart2, TrendingUp, PieChart as PieChartIcon, Activity, Phone, Mail, StickyNote } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useToast } from '../contexts/ToastContext';
import { useStore } from '../store/useStore';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell, AreaChart, Area, PieChart, Pie, Legend } from 'recharts';
import ExtendBookingModal from '../components/ExtendBookingModal';
import RescheduleModal from '../components/RescheduleModal';
import { calculateCancellationPolicy, isSelfServiceGroupEventLocked } from '../utils/cancellationPolicy';

interface PractitionerDashboardProps {
  practitioners: Practitioner[];
  updatePractitioner: (updated: Practitioner) => void;
  allBookings: Booking[];
  currentUser: Practitioner | null;
  onCancelBooking: (id: string) => Promise<void>;
  onInternalBook: (booking: Partial<Booking>) => Promise<void>;
}

const DAYS_MAP = ['Ne', 'Po', 'Út', 'St', 'Čt', 'Pá', 'So']; 

// Definice možností pronájmu pro interní rezervace
const RENTAL_OPTIONS = [60, 90, 120, 150, 180, 210, 240, 270, 300, 720];

// Helper to convert time string to minutes
const timeToMinutes = (time: string): number => {
    const [h, m] = time.split(':').map(Number);
    return h * 60 + m;
};

const PractitionerDashboard: React.FC<PractitionerDashboardProps> = ({ 
  practitioners, 
  updatePractitioner,
  allBookings,
  currentUser,
  onCancelBooking,
  onInternalBook
}) => {
  const { token, groupEvents, updateBookingEquipment, adminRescheduleBooking } = useStore();
  const { addToast } = useToast();
  const [activeTab, setActiveTab] = useState<'calendar'>('calendar');
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [currentWeekStart, setCurrentWeekStart] = useState(new Date());
  const [showCalendarPicker, setShowCalendarPicker] = useState(false);
  const [bookingToCancel, setBookingToCancel] = useState<Booking | null>(null);
  const [bookingToExtend, setBookingToExtend] = useState<Booking | null>(null);
  const [reschedulingBooking, setReschedulingBooking] = useState<Booking | null>(null);
  const [updatingEquipmentId, setUpdatingEquipmentId] = useState<string | null>(null);

  const handleUpdateEquipment = async (bookingId: string, newEq: 'table' | 'futon' | 'none') => {
    setUpdatingEquipmentId(bookingId);
    try {
      await updateBookingEquipment(bookingId, newEq);
      const eqLabel = newEq === 'futon' ? 'Futon' : newEq === 'table' ? 'Lehátko' : 'Bez vybavení';
      addToast('success', 'Vybavení upraveno', `Vybavení rezervace bylo změněno na ${eqLabel}.`);
    } catch (err: any) {
      addToast('error', 'Chyba', err.message || 'Nepodařilo se změnit vybavení.');
    } finally {
      setUpdatingEquipmentId(null);
    }
  };
  
  // Temporary state for editing entire practitioner object
  const [tempPractitioner, setTempPractitioner] = useState<Practitioner | null>(currentUser);

  // Internal Booking Modal State
  const [showBookingModal, setShowBookingModal] = useState(false);
  const [bookingSlot, setBookingSlot] = useState<{date: string, time: string, room: 1 | 2} | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  
  // Místo výběru ze služeb lektora nyní vybíráme z RENTAL_OPTIONS
  const [selectedRentalMinutes, setSelectedRentalMinutes] = useState<number>(60);
  
  // CRM FIELDS
  const [internalClientName, setInternalClientName] = useState('');
  const [internalClientEmail, setInternalClientEmail] = useState('');
  const [internalClientPhone, setInternalClientPhone] = useState('');
  const [internalNote, setInternalNote] = useState('');
  
  const [internalPaymentMethod, setInternalPaymentMethod] = useState<'apple_pay' | 'qr'>('apple_pay');
  const [selectedEquipment, setSelectedEquipment] = useState<'table' | 'futon'>('table');
  
  // Computed price for display
  const currentPrice = bookingSlot ? calculateRentalPrice(currentUser?.id || '', selectedRentalMinutes, bookingSlot.room) : 0;

  useEffect(() => {
    if (currentUser) {
        setTempPractitioner(JSON.parse(JSON.stringify(currentUser)));
    } else {
        setTempPractitioner(null);
    }
    setHasUnsavedChanges(false);
  }, [currentUser]);

  // --- ANALYTICS CALCULATION ---
  const stats = useMemo(() => {
    if (!currentUser) return null;
    const myBookings = allBookings.filter(b => b.bookedByUserId === currentUser.id && ['awaiting_payment', 'deferred_payment', 'paid', 'completed'].includes(b.status));
    
    // 1. Revenue
    const totalRevenue = myBookings.reduce((sum, b) => sum + b.price, 0);
    const thisMonth = new Date().getMonth();
    const monthlyRevenue = myBookings
        .filter(b => parseLocalDate(b.date).getMonth() === thisMonth)
        .reduce((sum, b) => sum + b.price, 0);

    // 2. Booking Count & Hours
    const totalBookings = myBookings.length;
    const totalMinutes = myBookings.reduce((sum, b) => sum + b.durationMinutes, 0);
    const totalHours = Math.round(totalMinutes / 60);

    // 3. Peak Hours Heatmap
    const hoursMap: Record<string, number> = {};
    myBookings.forEach(b => {
        const hour = b.time.split(':')[0]; // "09", "10"
        hoursMap[hour] = (hoursMap[hour] || 0) + 1;
    });
    const peakHoursData = Object.keys(hoursMap)
        .sort()
        .map(h => ({ name: `${h}:00`, count: hoursMap[h] }));

    // 4. Room Utilization
    const room1Count = myBookings.filter(b => b.room === 1).length;
    const room2Count = myBookings.filter(b => b.room === 2).length;
    const roomData = [
        { name: 'Malá (R1)', value: room1Count, color: '#ba8a5b' }, // Sage 600
        { name: 'Velká (R2)', value: room2Count, color: '#7a573d' }, // Sage 800
    ];

    // 5. Equipment Preference
    const tableCount = myBookings.filter(b => b.equipment === 'table').length;
    const futonCount = myBookings.filter(b => b.equipment === 'futon').length;
    const equipmentData = [
        { name: 'Lehátko', value: tableCount, color: '#57534e' }, // Stone 600
        { name: 'Futon', value: futonCount, color: '#a8a29a' }, // Stone 400
    ];

    // 6. Revenue Trend (Mocking last 6 months based on random distribution of existing bookings + mock logic)
    const revenueTrendData = [
        { name: 'Září', revenue: Math.round(monthlyRevenue * 0.8) },
        { name: 'Říjen', revenue: Math.round(monthlyRevenue * 0.9) },
        { name: 'Listopad', revenue: Math.round(monthlyRevenue * 1.1) },
        { name: 'Prosinec', revenue: Math.round(monthlyRevenue * 1.2) },
        { name: 'Leden', revenue: Math.round(monthlyRevenue * 0.95) },
        { name: 'Únor', revenue: monthlyRevenue },
    ];

    return {
        totalRevenue,
        monthlyRevenue,
        totalBookings,
        totalHours,
        peakHoursData,
        roomData,
        equipmentData,
        revenueTrendData
    };
  }, [allBookings, currentUser]);


  if (!currentUser || !tempPractitioner) {
      return (
          <div className="flex flex-col items-center justify-center py-20 animate-in fade-in">
              <div className="w-16 h-16 bg-stone-200 rounded-full flex items-center justify-center mb-6">
                  <Lock className="w-8 h-8 text-stone-500" />
              </div>
              <h2 className="text-2xl font-bold text-stone-900 mb-2">Přístup odepřen</h2>
              <p className="text-stone-600 mb-8 text-center max-w-md">
                  Pro přístup do lektorské zóny a správu vašeho profilu se musíte přihlásit.
              </p>
              <Link to="/login">
                  <Button>Přejít na přihlášení</Button>
              </Link>
          </div>
      );
  }

  const myBookings = allBookings.filter(b => b.bookedByUserId === currentUser.id);

  // --- CALENDAR HELPERS ---
  const changeWeek = (offset: number) => {
    const newDate = new Date(currentWeekStart);
    newDate.setDate(newDate.getDate() + (offset * 7));
    setCurrentWeekStart(newDate);
  };

  const weekDays = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(currentWeekStart);
    // Adjust to Monday of current week if today isn't Monday
    const day = d.getDay();
    const diff = d.getDate() - day + (day === 0 ? -6 : 1);
    d.setDate(diff + i);
    return d;
  });

  const formatDate = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

  const isTemplateAvailable = (dayIndex: number, time: string) => {
      const dayName = ['Po', 'Út', 'St', 'Čt', 'Pá', 'So', 'Ne'][dayIndex];
      const avail = tempPractitioner.availability || [];
      return avail.includes(`${dayName}-${time}`);
  };

  // Get Room Status for a specific real date & time WITH DYNAMIC BUFFER LOGIC
  const getRoomStatus = (date: Date, time: string) => {
      const dateStr = formatDate(date);
      const slotStart = timeToMinutes(time);
      const slotEnd = slotStart + 30; // 30 minute granularity

      const getStatusForRoom = (roomNum: 1 | 2) => {
          // Find booking that occupies this slot directly
          const booking = allBookings.find(b => {
              if (b.date !== dateStr || !['awaiting_payment', 'deferred_payment', 'paid', 'completed'].includes(b.status) || b.room !== roomNum) return false;
              const bStart = timeToMinutes(b.time);
              const bEnd = bStart + b.durationMinutes;
              return (bStart < slotEnd && bEnd > slotStart);
          });

          if (booking) return { type: 'booked' as const, booking };

          // If no direct booking, check if it's in the CLEANING BUFFER of a previous booking
          const cleaningBooking = allBookings.find(b => {
             if (b.date !== dateStr || !['awaiting_payment', 'deferred_payment', 'paid', 'completed'].includes(b.status) || b.room !== roomNum) return false;
             const bStart = timeToMinutes(b.time);
             const bEnd = bStart + b.durationMinutes;
             
             // Dynamic Buffer check:
             // If I see this, I want to know if *I* can book.
             // If the booking is mine -> 30 mins buffer.
             // If the booking is others -> 60 mins buffer.
             const bufferDuration = (b.bookedByUserId === currentUser.id) ? BUFFER_SAME_USER : BUFFER_DIFF_USER;
             const bufferEnd = bEnd + bufferDuration;

             return (bEnd < slotEnd && bufferEnd > slotStart);
          });

          if (cleaningBooking) return { type: 'cleaning' as const, booking: cleaningBooking };

          return null;
      };

      return {
          r1: getStatusForRoom(1),
          r2: getStatusForRoom(2),
          // Helper to see if *I* am booked anywhere at this time (regardless of room)
          myBooking: allBookings.find(b => {
              if (b.date !== dateStr || !['awaiting_payment', 'deferred_payment', 'paid', 'completed'].includes(b.status) || b.bookedByUserId !== currentUser.id) return false;
               const bStart = timeToMinutes(b.time);
               const bEnd = bStart + b.durationMinutes;
               return (bStart < slotEnd && bEnd > slotStart);
          })
      };
  };

  // --- HANDLERS ---
  const handleSave = () => {
    if (tempPractitioner) {
        updatePractitioner(tempPractitioner);
        setHasUnsavedChanges(false);
        alert('Změny byly úspěšně uloženy.');
    }
  };

  const toggleSlot = (dayName: string, time: string) => {
    const slotId = `${dayName}-${time}`;
    setTempPractitioner(prev => {
      if (!prev) return null;
      const avail = prev.availability || [];
      const newAvailability = avail.includes(slotId)
        ? avail.filter(id => id !== slotId)
        : [...avail, slotId];
      return { ...prev, availability: newAvailability };
    });
    setHasUnsavedChanges(true);
  };

  // Internal Booking Logic
  const openInternalBooking = (date: string, time: string, room: 1 | 2) => {
      setBookingSlot({ date, time, room });
      setSelectedRentalMinutes(60); // Default to 60 mins
      setInternalClientName('');
      setInternalClientEmail('');
      setInternalClientPhone('');
      setInternalNote('');
      setInternalPaymentMethod('apple_pay'); // Default
      setSelectedEquipment('table'); // Default
      setIsProcessing(false);
      setShowBookingModal(true);
  };

  const submitInternalBooking = () => {
      if (!bookingSlot) return;

      const rentalMinutes = selectedRentalMinutes;
      if (!rentalMinutes) return;

      // 1. COLLISION DETECTION WITH DYNAMIC BUFFER
      const newStart = timeToMinutes(bookingSlot.time);
      const newEnd = newStart + rentalMinutes;

      // --- USER DOUBLE BOOKING CHECK ---
      const isUserDoubleBooked = allBookings.some(b => {
            if (b.bookedByUserId !== currentUser.id) return false; 
            if (b.date !== bookingSlot.date || !['awaiting_payment', 'deferred_payment', 'paid', 'completed'].includes(b.status)) return false;
            
            const bStart = timeToMinutes(b.time);
            const bEnd = bStart + b.durationMinutes;

            return (newStart < bEnd && newEnd > bStart);
      });

      if (isUserDoubleBooked) {
            alert("Nelze vytvořit rezervaci: V tomto čase již máte rezervaci v jiné místnosti.");
            return;
      }
      // --------------------------------

      const hasCollision = allBookings.some(b => {
          if (b.date !== bookingSlot.date) return false;
          if (!['awaiting_payment', 'deferred_payment', 'paid', 'completed'].includes(b.status)) return false;
          if (b.room !== bookingSlot.room) return false; 

          const bStart = timeToMinutes(b.time);
          const bEnd = bStart + b.durationMinutes;

          // LOGIC A: Overlap with booking
          if (newStart < bEnd && newEnd > bStart) return true;

          // LOGIC B: Overlap with THEIR buffer (They block me)
          const bufferAfterThem = (b.bookedByUserId === currentUser.id) ? BUFFER_SAME_USER : BUFFER_DIFF_USER;
          const bBufferEnd = bEnd + bufferAfterThem;
          if (newStart < bBufferEnd && newStart >= bEnd) return true;

          // LOGIC C: Overlap with MY buffer (I block them)
          const bufferAfterMe = (b.bookedByUserId === currentUser.id) ? BUFFER_SAME_USER : BUFFER_DIFF_USER;
          const myBufferEnd = newEnd + bufferAfterMe;
          if (newEnd <= bStart && myBufferEnd > bStart) return true;

          return false;
      });

      if (hasCollision) {
          alert(`Nelze vytvořit rezervaci: Kolize s jinou rezervací nebo povinnou pauzou na úklid (30/60 min).`);
          return;
      }

      setIsProcessing(true);

      const delay = internalPaymentMethod === 'apple_pay' ? 1500 : 500;

      // Simulate Processing
      setTimeout(async () => {
        try {
            const finalPrice = calculateRentalPrice(currentUser?.id || '', rentalMinutes, bookingSlot.room);
            await onInternalBook({
                date: bookingSlot.date,
                time: bookingSlot.time,
                durationMinutes: rentalMinutes,
                room: bookingSlot.room,
                price: finalPrice,
                bookedByUserId: currentUser?.id,
                bookedByName: currentUser?.name || 'Lektor',
                clientName: internalClientName || currentUser?.name,
                clientEmail: internalClientEmail,
                clientPhone: internalClientPhone,
                paymentMethod: internalPaymentMethod as any,
                status: internalPaymentMethod === 'apple_pay' ? 'paid' : 'deferred_payment',
                equipment: selectedEquipment,
                note: internalNote
            });
            setShowBookingModal(false);
            setInternalClientName('');
            setInternalClientEmail('');
            setInternalClientPhone('');
            setSelectedEquipment('table');
            setInternalNote('');
            setSelectedRentalMinutes(60);
        } catch (e: any) {
            alert(e.message || "Nepodařilo se vytvořit rezervaci.");
        } finally {
            setIsProcessing(false);
        }
      }, delay);
  };


  const handleConfirmCancel = async () => {
        if (!bookingToCancel) return;
        const isAdminUser = currentUser?.role === Role.ADMIN;
        if (isSelfServiceGroupEventLocked(bookingToCancel, isAdminUser)) {
            addToast('error', 'Skupinovou akci nelze zrušit', 'Rezervaci skupinové akce nelze samostatně zrušit. Kontaktujte prosím administrátorku Evu.');
            return;
        }
        setIsProcessing(true);
        const policy = calculateCancellationPolicy(bookingToCancel.date, bookingToCancel.time, bookingToCancel.price, new Date(), isAdminUser, bookingToCancel.bookingType);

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
                        amount: policy.refundAmount * 100 // v haléřích
                    })
                });
                const data = await res.json();
                if (!res.ok) throw new Error(data.error || 'Refund failed');
                
                if (data.manualRefundRequired) {
                    addToast('info', 'Rezervace zrušena – manuální refundace', data.message || 'Termín byl uvolněn. Refundace proběhne administrátorem z bankovního účtu.');
                } else if (policy.refundAmount > 0) {
                    addToast('success', 'Platba refundována', `Na kartu bylo vráceno ${policy.refundAmount} Kč (storno poplatek ${policy.feePercentage} %).`);
                } else {
                    addToast('info', 'Rezervace stornována', `Storno poplatek činí 100 % (${policy.feeAmount} Kč). Termín byl uvolněn.`);
                }
                await onCancelBooking(bookingToCancel.id);
            } catch (err: any) {
                const isCode330 = typeof err.message === 'string' && (err.message.includes('330') || err.message.includes('PAYMENT_REFUND_FAILED'));
                const friendlyMsg = isCode330
                    ? 'Platební brána GoPay nemohla provést automatickou refundaci (chyba 330: nedostatek zůstatku po převodu do banky). Obraťte se na administrátora pro vyplacení z účtu.'
                    : (err.message || 'Nastala chyba při vracení platby přes GoPay. Obraťte se prosím na podporu.');
                addToast('error', 'Chyba storna', friendlyMsg);
            }
        } else {
            await onCancelBooking(bookingToCancel.id);
            addToast('success', 'Rezervace zrušena', 'Termín byl uvolněn.');
        }
        setIsProcessing(false);
        setBookingToCancel(null);
  };

  // Google/osobní kalendář - odběr přes ICS odkaz
  const [calUrl, setCalUrl] = useState<string | null>(null);
  const [calLoading, setCalLoading] = useState(false);
  const handleGetCalendarUrl = async () => {
    setCalLoading(true);
    try {
      const res = await fetch('/api/my-calendar-url', { headers: { 'Authorization': `Bearer ${token}` } });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Nepodařilo se získat odkaz.');
      setCalUrl(data.url);
    } catch (e: any) {
      alert(e.message || 'Nepodařilo se získat odkaz do kalendáře.');
    } finally {
      setCalLoading(false);
    }
  };

  // .ICS Export Logic
  const downloadCalendar = () => {
    if (myBookings.length === 0) {
        alert("Nemáte žádné rezervace k exportu.");
        return;
    }
    let icsContent = "BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Centrum Unity//Wellness App//CZ\nCALSCALE:GREGORIAN\nMETHOD:PUBLISH\n";
    myBookings.forEach(booking => {
        if (!['awaiting_payment', 'deferred_payment', 'paid', 'completed'].includes(booking.status)) return;
        const [year, month, day] = booking.date.split('-').map(Number);
        const [hour, minute] = booking.time.split(':').map(Number);
        const startDate = new Date(year, month - 1, day, hour, minute);
        const endDate = new Date(startDate.getTime() + booking.durationMinutes * 60000);
        const formatICSDate = (date: Date) => date.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
        icsContent += "BEGIN:VEVENT\n";
        icsContent += `UID:${booking.id}@centrumunity.cz\n`;
        icsContent += `DTSTAMP:${formatICSDate(new Date())}\n`;
        icsContent += `DTSTART:${formatICSDate(startDate)}\n`;
        icsContent += `DTEND:${formatICSDate(endDate)}\n`;
        icsContent += `SUMMARY:${booking.serviceName}\n`;
        icsContent += "END:VEVENT\n";
    });
    icsContent += "END:VCALENDAR";
    const blob = new Blob([icsContent], { type: 'text/calendar;charset=utf-8' });
    const link = document.createElement('a');
    link.href = window.URL.createObjectURL(blob);
    link.setAttribute('download', 'rezervace.ics');
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleServiceChange = (index: number, field: keyof Service, value: any) => {
    if (!tempPractitioner) return;
    const newServices = [...tempPractitioner.services];
    newServices[index] = { ...newServices[index], [field]: value };
    if (field === 'type') {
        if (value === '1-1') newServices[index].targetRoom = 1;
        if (value === 'group') newServices[index].targetRoom = 2;
        if (value === 'rental') newServices[index].targetRoom = 1;
    }
    setTempPractitioner(prev => (prev ? { ...prev, services: newServices } : null));
    setHasUnsavedChanges(true);
  };
  const addService = () => {
    const newService: Service = { id: crypto.randomUUID(), name: 'Nová Služba', durationMinutes: 60, price: 1000, type: '1-1', targetRoom: 1 };
    setTempPractitioner(prev => (prev ? { ...prev, services: [...prev.services, newService] } : null));
    setHasUnsavedChanges(true);
  };
  const removeService = (index: number) => {
    if (window.confirm('Opravdu chcete smazat tuto službu?') && tempPractitioner) {
        const newServices = tempPractitioner.services.filter((_, i) => i !== index);
        setTempPractitioner(prev => (prev ? { ...prev, services: newServices } : null));
        setHasUnsavedChanges(true);
    }
  };
  const handleProfileChange = (field: keyof Practitioner, value: any) => {
    setTempPractitioner(prev => (prev ? { ...prev, [field]: value } : null));
    setHasUnsavedChanges(true);
  };

  // Sort bookings: Today first, then ascending
  const sortedBookings = useMemo(() => {
      // Nejaktuálnější (nejbližší) nahoře, nejstarší úplně dole = sestupně dle data a času
      return [...myBookings].sort((a, b) =>
          parseLocalDate(b.date, b.time).getTime() - parseLocalDate(a.date, a.time).getTime()
      );
  }, [myBookings]);

  return (
    <div className="animate-in fade-in duration-500 pb-12 space-y-8 relative">
      
      {/* Top Bar */}
      <div className="bg-white p-4 rounded-xl border border-stone-200 shadow-sm flex flex-col md:flex-row justify-between items-center gap-4 relative">
        <div className="flex flex-wrap items-center gap-3">
          <Link to="/schedule" className="p-2 hover:bg-stone-100 text-stone-500 rounded-lg transition-colors group" title="Zpět do kalendáře">
             <ChevronLeft className="w-5 h-5 group-hover:-translate-x-1 transition-transform" />
          </Link>
          <div className="bg-sage-100 p-2 rounded-full">
            <User className="w-6 h-6 text-sage-700" />
          </div>
          <div>
             <span className="text-xs font-bold text-stone-400 uppercase tracking-wider">Lektorská zóna</span>
             <h2 className="font-heading font-bold text-lg text-stone-900">{tempPractitioner.name}</h2>
          </div>
        </div>
        
      </div>

      {/* === CALENDAR TAB === */}
      {activeTab === 'calendar' && (
          <div className="max-w-4xl mx-auto space-y-8 animate-in slide-in-from-bottom-2 fade-in">
              <div className="bg-white rounded-xl border border-stone-200 shadow-sm p-6 flex flex-col md:flex-row gap-8">
                  {/* Calendar view */}
                  <div className="flex-1 flex justify-center border-r border-stone-100 pr-0 md:pr-8">
                      <div>
                          <h3 className="font-bold text-stone-900 mb-4 font-heading">Přehled dnů</h3>
                          <MiniCalendar 
                              selectedDate={currentWeekStart} 
                              onSelectDate={(d) => setCurrentWeekStart(d)} 
                          />
                      </div>
                  </div>

                  {/* My Bookings List */}
                  <div className="flex-[2]">
                    <div className="flex items-center justify-between mb-4 flex-wrap gap-2">
                        <h2 className="text-xl font-bold font-heading text-stone-900">Moje rezervace</h2>
                        <div className="flex items-center gap-2">
                            <button
                                onClick={handleGetCalendarUrl}
                                disabled={calLoading}
                                className="text-indigo-700 hover:text-indigo-900 hover:bg-indigo-50 px-3 py-1.5 rounded-lg transition-colors flex items-center gap-2 text-sm font-bold border border-indigo-200 disabled:opacity-50"
                            >
                                {calLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Calendar className="w-4 h-4" />} Přidat do kalendáře
                            </button>
                            <button
                                onClick={downloadCalendar}
                                className="text-sage-700 hover:text-sage-900 hover:bg-sage-50 px-3 py-1.5 rounded-lg transition-colors flex items-center gap-2 text-sm font-bold border border-sage-200"
                            >
                                <Download className="w-4 h-4" /> Export (.ics)
                            </button>
                        </div>
                    </div>

                    {calUrl && (
                        <div className="mb-4 bg-indigo-50 border border-indigo-200 rounded-xl p-4 text-sm">
                            <p className="font-bold text-indigo-900 mb-1 flex items-center gap-2"><Calendar className="w-4 h-4" /> Napojení na kalendář (Google / Apple)</p>
                            <p className="text-indigo-800 mb-2 text-xs leading-relaxed">
                                <strong>Google:</strong> „+" → Přidat kalendář → Z adresy URL → vlož odkaz.<br/>
                                <strong>Apple (Mac):</strong> Kalendář → Soubor → Nový odběr kalendáře → vlož odkaz.<br/>
                                <strong>iPhone:</strong> klepni na tlačítko „Přidat do Apple kalendáře" níže.<br/>
                                Rezervace se pak aktualizují samy (kalendáře je obnovují po několika hodinách).
                            </p>
                            <div className="flex items-center gap-2">
                                <input
                                    readOnly
                                    value={calUrl}
                                    onClick={(e) => (e.target as HTMLInputElement).select()}
                                    className="flex-1 p-2 border border-indigo-200 rounded-lg text-xs bg-white font-mono"
                                />
                                <button
                                    onClick={() => { navigator.clipboard?.writeText(calUrl); addToast('success', 'Zkopírováno', 'Odkaz je ve schránce.'); }}
                                    className="bg-indigo-600 text-white px-3 py-2 rounded-lg text-xs font-bold hover:bg-indigo-700 shrink-0"
                                >
                                    Kopírovat
                                </button>
                            </div>
                            <a
                                href={calUrl.replace(/^https?:\/\//, 'webcal://')}
                                className="mt-2 inline-flex items-center gap-2 bg-stone-900 text-white px-3 py-2 rounded-lg text-xs font-bold hover:bg-stone-800"
                            >
                                <Apple className="w-4 h-4" /> Přidat do Apple kalendáře
                            </a>
                            <p className="text-[10px] text-indigo-500 mt-2">Odkaz je osobní — nesdílej ho, kdokoli s ním uvidí tvé rezervace.</p>
                        </div>
                    )}

                    <div className="space-y-4 max-h-[600px] overflow-y-auto pr-2">
                        {sortedBookings.length === 0 ? (
                            <div className="bg-stone-50 p-8 rounded-xl text-center border border-stone-100 mt-4">
                               <p className="text-stone-500 font-medium">Zatím nemáte žádné rezervace.</p>
                            </div>
                        ) : (
                            sortedBookings.map(booking => {
                                const isToday = booking.date === new Date().toLocaleDateString('en-CA');
                                const isCancelled = booking.status === 'cancelled' || booking.status === 'refunded';
                                return (
                                <div key={booking.id} className={`flex flex-col gap-3 p-5 rounded-xl border relative transition-all ${isCancelled ? 'opacity-60 ' : ''}${isToday ? 'bg-indigo-50 border-indigo-200' : 'bg-white border-stone-200 shadow-sm hover:shadow-md'}`}>
                                    {isToday && (
                                        <div className="absolute -top-3 -left-2 bg-indigo-600 text-white text-[10px] font-bold px-3 py-1 rounded-full shadow-sm z-10 uppercase tracking-widest">
                                            Dnes
                                        </div>
                                    )}

                                    <div className="flex items-start gap-4">
                                        <div className={`p-3 rounded-full border ${isToday ? 'bg-white border-indigo-100 text-indigo-600' : 'bg-stone-50 border-stone-200 text-sage-600'}`}>
                                            <Calendar className="w-5 h-5" />
                                        </div>
                                        <div className="flex-1">
                                            <div className="flex flex-col sm:flex-row justify-between items-start gap-2">
                                                <div>
                                                    <div className="flex flex-wrap items-center gap-2">
                                                        <h4 className="font-bold text-stone-900 text-lg leading-tight">
                                                            {booking.serviceName || (booking.bookingType === 'group_event' ? 'Skupinová akce' : `Pronájem ${booking.room === 1 ? 'M1 (Malá)' : 'M2 (Velká)'}`)}
                                                        </h4>
                                                        {booking.bookingType === 'group_event' && (
                                                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-indigo-100 text-indigo-800 border border-indigo-200">
                                                                Skupinová akce
                                                            </span>
                                                        )}
                                                    </div>
                                                    <div className="text-xs text-stone-400 font-medium mt-0.5">#{booking.id.slice(-6).toUpperCase()}</div>
                                                </div>
                                                <div className={`flex items-center gap-2 text-xs font-bold px-2.5 py-1.5 rounded-full w-fit ${
                                                    isCancelled
                                                    ? 'bg-stone-200 text-stone-500'
                                                    : booking.status === 'paid'
                                                    ? 'bg-green-100 text-green-800'
                                                    : 'bg-yellow-100 text-yellow-800'
                                                }`}>
                                                    {isCancelled ? <X className="w-3.5 h-3.5" /> : booking.status === 'paid' ? <CreditCard className="w-3.5 h-3.5" /> : <Wallet className="w-3.5 h-3.5" />}
                                                    {isCancelled ? (booking.status === 'refunded' ? 'Refundováno' : 'Zrušeno') : booking.status === 'paid' ? 'Zaplaceno' : `${booking.price} Kč`}
                                                </div>
                                            </div>

                                            <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-2 text-sm text-stone-600">
                                                <div className="flex items-center gap-2 font-medium text-sage-800">
                                                    <Clock className="w-4 h-4" />
                                                    {formatLocalDate(booking.date)} v {booking.time}
                                                </div>
                                                <div className="flex items-center gap-2 font-medium">
                                                    <BoxSelect className="w-4 h-4" />
                                                    {booking.room === 1 ? 'Malá (R1)' : 'Velká (R2)'}
                                                </div>
                                            </div>

                                            {/* Vybavení sálu - možnost změny Lehátko / Futon */}
                                            {!isCancelled && (
                                                <div className="mt-3 pt-3 border-t border-stone-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-stone-50/80 p-2.5 rounded-xl border border-stone-200/70">
                                                    <div className="flex items-center gap-2 text-xs font-bold text-stone-700">
                                                        <span>Vybavení sálu:</span>
                                                        <span className="text-[11px] font-semibold text-stone-500">
                                                            {(booking.equipment || 'table') === 'futon' ? 'Futon' : (booking.equipment || 'table') === 'table' ? 'Lehátko' : 'Bez'}
                                                        </span>
                                                    </div>
                                                    <div className="inline-flex items-center p-1 bg-stone-200/60 rounded-lg gap-1 self-start sm:self-auto">
                                                        <button
                                                            type="button"
                                                            disabled={updatingEquipmentId === booking.id}
                                                            onClick={() => handleUpdateEquipment(booking.id, 'table')}
                                                            className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-md transition-all ${
                                                                (booking.equipment || 'table') === 'table'
                                                                    ? 'bg-white text-stone-900 shadow-sm ring-1 ring-stone-300'
                                                                    : 'text-stone-600 hover:text-stone-900 hover:bg-white/50'
                                                            }`}
                                                        >
                                                            <Bed className="w-3.5 h-3.5 text-sage-600" />
                                                            <span>Lehátko</span>
                                                        </button>
                                                        <button
                                                            type="button"
                                                            disabled={updatingEquipmentId === booking.id}
                                                            onClick={() => handleUpdateEquipment(booking.id, 'futon')}
                                                            className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-md transition-all ${
                                                                booking.equipment === 'futon'
                                                                    ? 'bg-white text-stone-900 shadow-sm ring-1 ring-stone-300'
                                                                    : 'text-stone-600 hover:text-stone-900 hover:bg-white/50'
                                                            }`}
                                                        >
                                                            <Layers className="w-3.5 h-3.5 text-stone-600" />
                                                            <span>Futon</span>
                                                        </button>
                                                        <button
                                                            type="button"
                                                            disabled={updatingEquipmentId === booking.id}
                                                            onClick={() => handleUpdateEquipment(booking.id, 'none')}
                                                            className={`flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md transition-all ${
                                                                booking.equipment === 'none'
                                                                    ? 'bg-white text-stone-900 shadow-sm ring-1 ring-stone-300'
                                                                    : 'text-stone-500 hover:text-stone-900 hover:bg-white/50'
                                                            }`}
                                                            title="Bez vybavení"
                                                        >
                                                            <X className="w-3.5 h-3.5 text-stone-400" />
                                                            <span>Bez</span>
                                                        </button>
                                                    </div>
                                                </div>
                                            )}
                                            
                                            {/* CRM Info Display */}
                                            {(booking.clientName || booking.clientEmail || booking.clientPhone || booking.note) && (
                                                <div className="mt-4 pt-3 border-t border-stone-100 space-y-2 text-sm">
                                                    {booking.clientName && (
                                                        <div className="flex items-center gap-2 text-stone-800 font-semibold">
                                                            <User className="w-4 h-4 text-stone-400" /> {booking.clientName}
                                                        </div>
                                                    )}
                                                    {booking.clientPhone && (
                                                        <div className="flex items-center gap-2 text-stone-600">
                                                            <Phone className="w-4 h-4 text-stone-400" /> {booking.clientPhone}
                                                        </div>
                                                    )}
                                                    {booking.clientEmail && (
                                                        <div className="flex items-center gap-2 text-stone-600">
                                                            <Mail className="w-4 h-4 text-stone-400" /> {booking.clientEmail}
                                                        </div>
                                                    )}
                                                    {booking.note && (
                                                        <div className="flex items-start gap-2 text-stone-600 italic bg-stone-50 p-2 rounded-lg mt-2">
                                                            <StickyNote className="w-4 h-4 mt-0.5 text-stone-400" /> "{booking.note}"
                                                        </div>
                                                    )}
                                                </div>
                                            )}

                                {/* Action Buttons */}
                                {!isCancelled && (() => {
                                    const isGroupEventLocked = isSelfServiceGroupEventLocked(booking, currentUser?.role === Role.ADMIN);
                                    return (
                                    <div className="mt-4 pt-3 border-t border-stone-100 space-y-2">
                                        <div className="flex gap-2 flex-wrap">
                                            <Button 
                                                variant="outline" 
                                                size="sm" 
                                                className="flex-1 min-w-[100px] border-emerald-300 text-emerald-800 hover:bg-emerald-50 hover:border-emerald-400 font-semibold"
                                                onClick={() => setBookingToExtend(booking)}
                                                id={`extend-booking-btn-${booking.id}`}
                                            >
                                                <Clock className="w-3.5 h-3.5 mr-1 text-emerald-600" />
                                                Prodloužit
                                            </Button>
                                            {!isGroupEventLocked && (
                                                <>
                                                    {(booking.rescheduleCount || 0) >= 1 ? (
                                                        <Button 
                                                            variant="outline" 
                                                            size="sm" 
                                                            disabled
                                                            className="flex-1 min-w-[100px] border-stone-200 text-stone-400 bg-stone-50 cursor-not-allowed font-medium"
                                                            title="Tato rezervace již byla 1× bezplatně přesunuta (limit byl vyčerpán)."
                                                        >
                                                            <Clock className="w-3.5 h-3.5 mr-1 text-stone-400" />
                                                            Přesunuto (1/1)
                                                        </Button>
                                                    ) : (
                                                        <Button 
                                                            variant="outline" 
                                                            size="sm" 
                                                            className="flex-1 min-w-[100px] border-indigo-200 text-indigo-700 hover:bg-indigo-50 hover:border-indigo-300 font-semibold"
                                                            onClick={() => setReschedulingBooking(booking)}
                                                            title="1× bezplatný přesun termínu při onemocnění klienta"
                                                        >
                                                            <Clock className="w-3.5 h-3.5 mr-1 text-indigo-600" />
                                                            Přesunout (1×)
                                                        </Button>
                                                    )}
                                                    <Button 
                                                        variant="outline" 
                                                        size="sm" 
                                                        className="flex-1 min-w-[80px] border-red-200 text-red-600 hover:bg-red-50 hover:border-red-300"
                                                        onClick={() => setBookingToCancel(booking)}
                                                    >
                                                        Storno
                                                    </Button>
                                                </>
                                            )}
                                        </div>
                                        {isGroupEventLocked && (
                                            <div className="flex items-center gap-1.5 text-[11px] font-medium text-indigo-900 bg-indigo-50 border border-indigo-200 rounded-lg px-2.5 py-1.5">
                                                <Lock className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                                                <span>Skupinovou akci nelze samostatně zrušit ani přesunout – pro úpravu kontaktujte administrátorku Evu.</span>
                                            </div>
                                        )}
                                    </div>
                                    );
                                })()}
                                        </div>
                                    </div>
                                </div>
                                );
                            })
                        )}
                    </div>
                  </div>
              </div>
          </div>
      )}

      {/* Internal Booking Modal */}
      {showBookingModal && bookingSlot && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm animate-in fade-in">
              <div className="bg-white rounded-xl shadow-2xl w-full max-w-md overflow-hidden flex flex-col max-h-[90vh]">
                  <div className="bg-sage-600 p-4 flex justify-between items-center text-white flex-shrink-0">
                      <h3 className="font-bold text-lg flex items-center gap-2">
                          <Plus className="w-5 h-5" /> Nová rezervace
                      </h3>
                      <button onClick={() => setShowBookingModal(false)} className="hover:bg-white/20 p-1 rounded-full"><X className="w-5 h-5" /></button>
                  </div>
                  <div className="p-6 space-y-4 overflow-y-auto">
                      {/* DateTime Summary */}
                      <div className="flex gap-4 text-sm border-b border-stone-100 pb-4">
                          <div className="flex-1">
                              <span className="block text-stone-500 text-xs uppercase font-bold">Datum</span>
                              <span className="font-bold text-stone-800">{formatLocalDate(bookingSlot.date)}</span>
                          </div>
                          <div className="flex-1">
                              <span className="block text-stone-500 text-xs uppercase font-bold">Čas</span>
                              <span className="font-bold text-stone-800">{bookingSlot.time}</span>
                          </div>
                          <div className="flex-1">
                              <span className="block text-stone-500 text-xs uppercase font-bold">Místnost</span>
                              <span className="font-bold text-stone-800">{bookingSlot.room === 1 ? 'Malá (R1)' : 'Velká (R2)'}</span>
                          </div>
                      </div>

                      <div className="bg-yellow-50 p-3 rounded-lg flex gap-2 items-start border border-yellow-100">
                           <Sparkles className="w-4 h-4 text-yellow-600 flex-shrink-0 mt-0.5" />
                           <p className="text-xs text-yellow-800">
                               <strong>Pozor:</strong> K této rezervaci bude automaticky připočtena pauza na úklid a větrání (30 min pokud navazujete na sebe, 60 min po jiném lektorovi).
                           </p>
                      </div>

                      {/* Inputs */}
                      <div>
                          <label className="block text-sm font-bold text-stone-700 mb-1">Délka rezervace (Pronájem)</label>
                          <select 
                            className="w-full p-2 border border-stone-300 rounded-lg bg-white text-stone-900"
                            onChange={(e) => setSelectedRentalMinutes(parseInt(e.target.value))}
                            value={selectedRentalMinutes}
                          >
                              {RENTAL_OPTIONS.map(opt => (
                                  <option key={opt} value={opt}>
                                      {opt === 720 ? 'Celý den' : `${opt} min`} – {calculateRentalPrice(currentUser?.id || '', opt, bookingSlot.room)} Kč
                                  </option>
                              ))}
                          </select>
                      </div>
                      
                      {/* Client CRM Details */}
                      <div className="space-y-2 pt-2 border-t border-stone-100">
                          <h4 className="text-xs font-bold text-stone-400 uppercase">Údaje o Klientovi (CRM)</h4>
                          <div>
                              <input 
                                type="text" 
                                className="w-full p-2 border border-stone-300 rounded-lg text-sm bg-white text-stone-900 placeholder-stone-400"
                                placeholder="Jméno a Příjmení"
                                value={internalClientName}
                                onChange={(e) => setInternalClientName(e.target.value)}
                              />
                          </div>
                          <div className="grid grid-cols-2 gap-2">
                              <div className="relative">
                                  <Mail className="w-4 h-4 text-stone-400 absolute left-2.5 top-2.5" />
                                  <input 
                                    type="email" 
                                    className="w-full pl-9 p-2 border border-stone-300 rounded-lg text-sm bg-white text-stone-900 placeholder-stone-400"
                                    placeholder="Email"
                                    value={internalClientEmail}
                                    onChange={(e) => setInternalClientEmail(e.target.value)}
                                  />
                              </div>
                              <div className="relative">
                                  <Phone className="w-4 h-4 text-stone-400 absolute left-2.5 top-2.5" />
                                  <input 
                                    type="tel" 
                                    className="w-full pl-9 p-2 border border-stone-300 rounded-lg text-sm bg-white text-stone-900 placeholder-stone-400"
                                    placeholder="Telefon"
                                    value={internalClientPhone}
                                    onChange={(e) => setInternalClientPhone(e.target.value)}
                                  />
                              </div>
                          </div>
                          <div>
                              <textarea 
                                className="w-full p-2 border border-stone-300 rounded-lg text-sm bg-white text-stone-900 placeholder-stone-400"
                                placeholder="Poznámka (např. zdravotní omezení)"
                                rows={2}
                                value={internalNote}
                                onChange={(e) => setInternalNote(e.target.value)}
                              />
                          </div>
                      </div>
                      
                      {/* Equipment Selector */}
                      <div>
                          <label className="block text-sm font-bold text-stone-700 mb-2">Vybavení místnosti</label>
                          <div className="grid grid-cols-2 gap-3">
                              <button
                                  type="button"
                                  onClick={() => setSelectedEquipment('table')}
                                  className={`p-3 rounded-lg border-2 flex flex-col items-center justify-center gap-1 transition-all ${
                                      selectedEquipment === 'table' 
                                      ? 'border-sage-600 bg-sage-50 text-sage-800' 
                                      : 'border-stone-200 text-stone-500 hover:border-sage-300'
                                  }`}
                              >
                                  <Bed className="w-6 h-6" />
                                  <span className="text-xs font-bold mt-1">Lehátko</span>
                              </button>

                              <button
                                  type="button"
                                  onClick={() => setSelectedEquipment('futon')}
                                  className={`p-3 rounded-lg border-2 flex flex-col items-center justify-center gap-1 transition-all ${
                                      selectedEquipment === 'futon' 
                                      ? 'border-sage-600 bg-sage-50 text-sage-800' 
                                      : 'border-stone-200 text-stone-500 hover:border-sage-300'
                                  }`}
                              >
                                  <Layers className="w-6 h-6" />
                                  <span className="text-xs font-bold mt-1">Futon</span>
                              </button>
                          </div>
                      </div>

                      {/* Payment Method Selector */}
                      <div>
                          <label className="block text-sm font-bold text-stone-700 mb-2">Způsob úhrady pronájmu</label>
                          <div className="grid grid-cols-2 gap-3">
                              <button
                                  type="button"
                                  onClick={() => setInternalPaymentMethod('apple_pay')}
                                  className={`p-3 rounded-lg border-2 flex flex-col items-center justify-center gap-1 transition-all ${
                                      internalPaymentMethod === 'apple_pay' 
                                      ? 'border-black bg-stone-900 text-white' 
                                      : 'border-stone-200 text-stone-500 hover:border-stone-400'
                                  }`}
                              >
                                  <Apple className="w-6 h-6" />
                                  <span className="text-xs font-bold mt-1">Apple Pay</span>
                              </button>

                              <button
                                  type="button"
                                  onClick={() => setInternalPaymentMethod('qr')}
                                  className={`p-3 rounded-lg border-2 flex flex-col items-center justify-center gap-1 transition-all ${
                                      internalPaymentMethod === 'qr' 
                                      ? 'border-sage-600 bg-sage-50 text-sage-800' 
                                      : 'border-stone-200 text-stone-500 hover:border-sage-300'
                                  }`}
                              >
                                  <QrCode className="w-6 h-6" />
                                  <span className="text-xs font-bold mt-1">QR Platba</span>
                              </button>
                          </div>
                      </div>

                      {/* Price Summary */}
                      <div className="bg-stone-50 p-4 rounded-lg flex justify-between items-center border border-stone-200">
                          <span className="text-sm font-bold text-stone-600">Celková cena:</span>
                          <span className="text-xl font-bold text-stone-900">{currentPrice} Kč</span>
                      </div>

                      <div className="pt-2 flex flex-col gap-3">
                          <Button 
                            onClick={submitInternalBooking} 
                            disabled={isProcessing}
                            className={`w-full text-white flex items-center justify-center gap-2 py-3 relative overflow-hidden transition-colors ${
                                internalPaymentMethod === 'apple_pay' 
                                ? 'bg-black hover:bg-stone-800' 
                                : 'bg-sage-600 hover:bg-sage-700'
                            }`}
                          >
                            {isProcessing ? (
                                <>
                                    <Loader2 className="w-5 h-5 animate-spin" />
                                    Zpracovávám...
                                </>
                            ) : (
                                <>
                                    {internalPaymentMethod === 'apple_pay' ? <Apple className="w-5 h-5" /> : <QrCode className="w-5 h-5" />}
                                    {internalPaymentMethod === 'apple_pay' ? 'Zaplatit přes Apple Pay' : 'Potvrdit a generovat QR'}
                                </>
                            )}
                          </Button>
                          <Button variant="ghost" onClick={() => setShowBookingModal(false)} className="w-full" disabled={isProcessing}>Zrušit</Button>
                      </div>
                  </div>
              </div>
          </div>
      )}
      
      {/* Cancellation Modal */}
      {bookingToCancel && (() => {
          const isAdminUser = currentUser?.role === Role.ADMIN;
          const isGroupEventLocked = isSelfServiceGroupEventLocked(bookingToCancel, isAdminUser);
          const policy = calculateCancellationPolicy(bookingToCancel.date, bookingToCancel.time, bookingToCancel.price, new Date(), isAdminUser, bookingToCancel.bookingType);
          const hasFreeReschedule = !isGroupEventLocked && (bookingToCancel.rescheduleCount || 0) < 1;

          return (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in">
              <div className="bg-white max-w-md w-full rounded-2xl shadow-2xl overflow-hidden animate-in zoom-in-95 border border-stone-200">
                  <div className="p-6 text-center">
                      <div className={`w-12 h-12 rounded-full flex items-center justify-center mx-auto mb-4 ${isGroupEventLocked ? 'bg-indigo-100 text-indigo-600' : 'bg-red-100 text-red-600'}`}>
                          {isGroupEventLocked ? <Lock className="w-6 h-6" /> : <X className="w-6 h-6" />}
                      </div>
                      <h3 className="text-xl font-bold font-heading mb-1 text-stone-900">
                          {isGroupEventLocked ? 'Skupinovou akci nelze zrušit' : 'Zrušit rezervaci'}
                      </h3>
                      <p className="text-xs text-stone-500 mb-4">
                          {formatLocalDate(bookingToCancel.date)} v {bookingToCancel.time} • Místnost {bookingToCancel.room} • {bookingToCancel.price} Kč
                      </p>

                      {isGroupEventLocked ? (
                          <div className="bg-indigo-50 border border-indigo-200 rounded-xl p-4 text-left mb-5 text-xs text-indigo-900 leading-relaxed">
                              Rezervaci skupinové akce není možné samostatně zrušit ani bezplatně přesunout. Pro případnou úpravu nebo storno kontaktujte prosím administrátorku Evu.
                          </div>
                      ) : (
                      <>
                      {/* Storno pásmo & výpočet */}
                      <div className="bg-stone-50 border border-stone-200 rounded-xl p-4 text-left mb-4 space-y-2.5">
                          <div className="flex items-center justify-between">
                              <span className="text-xs font-bold uppercase tracking-wider text-stone-500">Pásmo storna:</span>
                              <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${
                                  policy.tier === 'full_refund' ? 'bg-emerald-100 text-emerald-800' :
                                  policy.tier === 'half_fee' ? 'bg-amber-100 text-amber-800' :
                                  'bg-red-100 text-red-800'
                              }`}>
                                  {policy.label}
                              </span>
                          </div>

                          <div className="grid grid-cols-2 gap-2 pt-2 border-t border-stone-200">
                              <div className="bg-white p-2.5 rounded-lg border border-stone-200">
                                  <div className="text-[11px] text-stone-500 font-medium">Storno poplatek</div>
                                  <div className="text-base font-bold text-red-600">{policy.feeAmount} Kč <span className="text-xs font-normal">({policy.feePercentage} %)</span></div>
                              </div>
                              <div className="bg-white p-2.5 rounded-lg border border-stone-200">
                                  <div className="text-[11px] text-stone-500 font-medium">Vrátí se na kartu</div>
                                  <div className="text-base font-bold text-emerald-600">{policy.refundAmount} Kč <span className="text-xs font-normal">({policy.refundPercentage} %)</span></div>
                              </div>
                          </div>

                          <p className="text-xs text-stone-600 leading-relaxed pt-1">
                              {policy.description}
                          </p>
                      </div>

                      {/* Garance 1× bezplatného přesunu (nabídka místo storna) */}
                      {hasFreeReschedule && (
                          <div className="bg-indigo-50 border border-indigo-200 rounded-xl p-3.5 text-left mb-5">
                              <div className="flex items-center gap-2 text-indigo-900 font-bold text-xs mb-1">
                                  <Clock className="w-4 h-4 text-indigo-600 shrink-0" />
                                  <span>Onemocněl vám klient? Využijte přesun</span>
                              </div>
                              <p className="text-xs text-indigo-800 leading-relaxed mb-2.5">
                                  Nemusíte platit storno poplatek. Rezervaci můžete <strong>1× bezplatně přesunout</strong> na jiný volný termín v kalendáři a rezervace vám nepropadne.
                              </p>
                              <button
                                  type="button"
                                  onClick={() => {
                                      const toReschedule = bookingToCancel;
                                      setBookingToCancel(null);
                                      setReschedulingBooking(toReschedule);
                                  }}
                                  className="text-xs font-bold text-indigo-700 bg-white hover:bg-indigo-100 border border-indigo-300 px-3 py-2 rounded-lg transition-colors w-full flex items-center justify-center gap-1.5 shadow-sm"
                              >
                                  <span>Přesunout termín místo storna (zbývá 1×)</span>
                                  <ArrowRight className="w-3.5 h-3.5" />
                              </button>
                          </div>
                      )}
                      </>
                      )}

                      <div className="flex gap-2.5">
                          <Button 
                              variant="outline" 
                              className="flex-1" 
                              onClick={() => setBookingToCancel(null)}
                              disabled={isProcessing}
                          >
                              Zpět
                          </Button>
                          {!isGroupEventLocked && (
                              <Button 
                                  className="flex-1 text-white bg-red-600 hover:bg-red-700 font-bold"
                                  onClick={handleConfirmCancel}
                                  disabled={isProcessing}
                              >
                                  {isProcessing ? <Loader2 className="w-5 h-5 animate-spin mx-auto" /> : (
                                      policy.refundAmount > 0 ? `Zrušit (vrátit ${policy.refundAmount} Kč)` : 'Potvrdit storno'
                                  )}
                              </Button>
                          )}
                      </div>
                  </div>
              </div>
          </div>
          );
      })()}

      {/* 1-Time Free Reschedule Modal for Practitioners */}
      {reschedulingBooking && (
        <RescheduleModal
          booking={reschedulingBooking}
          allBookings={allBookings}
          isPractitionerSelfService={true}
          onClose={() => setReschedulingBooking(null)}
          onConfirm={async (newDate, newTime, reason, newRoom, newEquipment) => {
            try {
              await adminRescheduleBooking(reschedulingBooking.id, newDate, newTime, reason, newRoom, newEquipment, true);
              addToast('success', 'Termín úspěšně přesunut', `Rezervace byla přeobjednána na ${formatLocalDate(newDate)} v ${newTime}.`);
              setReschedulingBooking(null);
            } catch (err: any) {
              addToast('error', 'Chyba při přesunu', err.message || 'Nepodařilo se přesunout termín.');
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

    </div>
  );
};

export default PractitionerDashboard;