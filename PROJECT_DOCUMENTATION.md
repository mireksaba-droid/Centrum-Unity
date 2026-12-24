# Dokumentace projektu Centrum Unity

> Aktualizováno tak, aby odpovídalo skutečnému stavu kódu (SMTP e-maily přes webkitty.eu, platební okna 15 min / 24 h, stavy rezervací, GoPay). Sekce označené jako **Známé omezení** popisují rozdíl mezi zamýšleným a aktuálním stavem.

## 1. Přehled projektu
**Název:** Centrum Unity (Coworking Space pro wellness)
**Adresa studia:** Šmilovského 10, Vinohrady, Praha 2, 120 00
**Provozovatel:** Eva Kadlecová - Centrum Unity (IČO: 73750565)
**Autor a vývojář softwaru:** Miroslav Sába (© 2026 Miroslav Sába)
**Popis:** Platforma pro správu coworkingového wellness centra. Lektoři (terapeuti, kouči, maséři) si rezervují místnosti, správce (Eva) spravuje kalendář, profily, skupinové události a platby. Součástí jsou online platby přes GoPay a e-mailové notifikace.

## 2. Technologický Stack
- **Frontend:** React 19, TypeScript, Vite 6
- **Backend:** Express 5 (Node.js) integrovaný s Vite (middleware mód pro vývoj), samostatný `server.ts`
- **Build:** `vite build` pro frontend + `esbuild` pro sbalení serveru do `dist/server.cjs`
- **State Management:** Zustand (s `persist` do localStorage)
- **Styling:** Tailwind CSS v4 (palety `sage`, `stone`; pozadí `#f1e9dc`)
- **Routing:** React Router Dom v7 (Hash router v preview/iframe, Browser router jinak)
- **Databáze:** Firebase Firestore
- **Platby:** GoPay REST API (sandbox i produkce)
- **E-maily:** SMTP přes `nodemailer` (poštovní server na doméně, webkitty.eu)
- **AI:** Google Gemini (`gemini-1.5-flash`) přes serverový proxy endpoint
- **Grafy:** Recharts · **Ikony:** Lucide React · **Monitoring:** Sentry (`@sentry/react`)

## 3. Adresářová Struktura (skutečná)
```
/
├── components/           # UI komponenty (Button, Footer, PractitionerCard,
│                         #   RescheduleModal, ExtendBookingModal, ShortenBookingModal,
│                         #   Toast, MiniCalendar)
├── contexts/
│   └── ToastContext.tsx  # Správa toast zpráv
├── pages/                # Login, StudioSchedule, AdminDashboard,
│                         #   PractitionerDashboard, PaymentPage, PublicEventPage,
│                         #   TermsPage, PrivacyPage, About, Team, Services, CalendarView, Dashboard
├── scripts/
│   └── test_cancellation_and_reschedule.ts # Automatická testovací sada (npm test)
├── services/
│   ├── firebase.ts       # Klientský přístup k Firestore + wrapper na /api/send-email
│   ├── geminiService.ts  # Volání AI přes /api/ai/chat
│   ├── monitoring.ts     # Analytika / logování
│   └── notifications.ts  # Skládání a odesílání notifikací
├── store/
│   └── useStore.ts       # Zustand store (uživatel, rezervace, lektoři, události)
├── utils/
│   ├── scheduler.ts      # Kolize rezervací, buffery na úklid, výpočet ceny
│   ├── cancellationPolicy.ts # 3-pásmová storno politika (od 1. 11. 2026) a výpočet refundace
│   ├── dateUtils.ts      # Práce s lokálním datem/časem
│   ├── emailTemplates.ts # HTML šablony e-mailů (potvrzení, výzva, storno, doklady)
│   ├── receipts.ts       # Generátor účetních dokladů (CU-/OD-) a formátování pro EET/účetnictví
│   └── vocative.ts       # Skloňování jmen do 5. pádu (oslovení)
├── server.ts             # Express backend (API, cron, cleanup job)
├── server-firebase.ts    # Inicializace Firestore pro server
├── firestore.rules       # Bezpečnostní pravidla Firestore
├── constants.ts          # Konstanty a seed data (PRACTITIONERS, ceny, časy)
├── types.ts              # TypeScript modely (Booking, Practitioner, GroupEvent…)
└── firebase-applet-config.json  # Konfigurace Firebase projektu
```

## 4. Logická Mapa Aplikace

### A. Autentizace
Uživatel vybere profil a zadá PIN. Po ověření (dnes na klientovi) zavolá `/api/login`, který vydá JWT. Podle role se přesměruje: `ADMIN` → `/admin`, ostatní → `/schedule`.

### B. Rezervace, kolize, storno podmínky a 1× bezplatný přesun
1. Lektor/admin vybere volný slot v kalendáři (`StudioSchedule`).
2. Vyplní údaje (klient, vybavení, doba trvání).
3. **Kontrola kolizí & Pravidlo přednosti prvního (`utils/scheduler.ts` → `checkBookingCollision` + backend transakce `server.ts`):**
   - **Přednostní právo:** Kdo první vytvoří rezervaci (nebo zahájí platbu), má absolutní přednostní právo. Jakýkoliv následující pokus o překryv je odmítnut s chybou HTTP 409 (Conflict).
   - **Serverová validace celého časového intervalu:** Server i klient netestují pouze počáteční čas, ale celý časový úsek (od začátku do konce trvání) a vynucují povinné hygienické pauzy (30 min pro stejného lektora, 60 min při střídání různých lektorů).
   - **Ochrana při přesunu (Reschedule):** Při změně termínu administrátorem či lektorem (`RescheduleModal.tsx`) se živě vyhodnocují kolize s existujícími rezervacemi. Kolidující termín nelze potvrdit.
   - **Měkké varování (Paralelní rezervace):** Lektor může ve výjimečných situacích zarezervovat obě místnosti (M1 i M2) na stejný čas. V takovém případě kontrola kolizí nevyhodnotí stav jako nekompatibilní kolizi (`hasCollision = false`), nýbrž vrátí textové varování (`warning`).
   - **State-driven potvrzení v UI:** Místo systémového dialogu prohlížeče (`window.confirm`), který bývá v sandboxovaných iframech blokován, se přímo v modálním okně rezervace zobrazí designový varovný box s checkboxem *„Beru na vědomí a chci přesto pokračovat“*. Dokud není políčko zaškrtnuto, je potvrzovací tlačítko deaktivováno.
4. **Ceník pronájmu (`calculateRentalPrice` podle data vytvoření objednávky `createdAt`):**
   - **Objednávky vytvořené do 31. 12. 2026 (23:59:59 CET):** `350 Kč/h` (M1 i M2), celý den (≥ 720 min) = `1 700 Kč` — tento tarif se zachovává i při pozdější úhradě, prodloužení nebo zkrácení dané objednávky v roce 2027.
   - **Objednávky vytvořené od 1. 1. 2027 (00:00 CET, `NEW_PRICING_EFFECTIVE_AT`):** jednotná sazba **`400 Kč/h`** pro M1 i M2 (individuální 1-on-1 pronájmy i samoobslužné skupinové akce), celý den (≥ 720 min) = **`1 800 Kč`**.
   - Administrátor (`admin` / Eva) má pronájem stále **0 Kč zdarma**.
5. Uložení: lokální store + Firestore (`saveBookingToFirestore`, transakce a kolizní zámek proti dvojité rezervaci).
6. Platba podle scénáře (viz sekce 6).
7. **Prodloužení již zaplacené rezervace (Extension):**
   - Lektor má možnost si v `PractitionerDashboard` i `StudioSchedule` prodloužit již zaplacenou rezervaci.
   - **Pravidlo ochranného pásma (24 h před akcí a během akce):**
     - Pokud lektor prodlužuje rezervaci v ochranném pásmu (méně než 24 hodin před začátkem nebo přímo v průběhu lekce), je **minimální doba prodloužení 1 hodina (60 min)** a poté lze prodlužovat po **půlhodinách** (+60 min, +90 min, +120 min, +150 min, +180 min). Možnost +30 min je v tomto pásmu zakázána na klientovi i na backendovém API.
     - Pokud je do začátku rezervace více než 24 hodin, lze prodlužovat standardně od +30 min výše (+30, +60, +90, +120 min...).
   - Systém živě ověřuje kolize nového prodlouženého intervalu (včetně hygienických pauz 30/60 min a navazujících akcí) přes `checkBookingCollision`.
   - Vypočítá se rozdíl v ceně (`calculateRentalPrice`), vytvoří se nová platba v GoPay na doplatek (`/api/create-extension-payment`), otevře se platební brána a po zaplacení se v databázi upraví `durationMinutes`, `price`, `extendedAt` a odešle se potvrzovací e-mail `generateExtensionConfirmationEmail`.
8. **Storno podmínky a refundace (platné od 1. listopadu 2026):**
   - Logika je centralizována v `utils/cancellationPolicy.ts` (`calculateCancellationPolicy`) a striktně se aplikuje v klientském store (`cancelBooking`), v backendových endpointech (`/api/refund`, `/api/guest-cancel`), v e-mailech i ve všech dashboaradech:
     - **Více než 7 dní (> 168 h) před začátkem:** vrácení 100 % zaplacené částky (storno poplatek 0 %).
     - **7 dní až 24 hodin (24 h – 168 h) před začátkem:** storno poplatek 50 %, vrácení 50 % částky zpět na platební kartu klienta / lektora.
     - **Méně než 24 hodin (< 24 h) před začátkem:** storno poplatek 100 % (termín se uvolní pro ostatní, zaplacená částka propadá).
   - **Přechodné pravidlo před 1. 11. 2026:** Pro rezervace konané před 1. listopadem 2026 platí původní pravidlo (> 24 h = 100 % refund, < 24 h = 0 % refund).
   - **Výjimka pro storno administrátorkou (Eva / zrušení ze strany studia):**
     - Pokud rezervaci lektora zruší administrátorka Eva (např. havárie, sanitární den, provozní uzavření sálu, organizace studia), lektor za toto zrušení nenese vinu.
     - **Garance 100% vrácení peněz:** Bez ohledu na čas (i kdyby to bylo 2 hodiny či 10 minut před začátkem) se lektorovi **vždy vrací 100 % zaplacené částky** zpět na platební kartu přes GoPay s nulovým storno poplatkem (`cancellationFee = 0 Kč`, `refundAmount = booking.price`).
     - **Kompletní auditní stopa:** Každé zrušení administrátorkou je transparentně zaznamenáno v databázi (`cancelledBy: 'admin'`, `cancelledByName: 'Eva (Administrátor)'`, `adminCancellationOverride: true`, `cancellationReason: 'cancelled_by_admin_full_refund'`).
     - **Transparentní komunikace:** Lektorovi je odeslán storno e-mail uvádějící, že lekci zrušila administrátorka studia a celá částka (100 %) byla vrácena na platební kartu bez jakéhokoliv storno poplatku.
     - **Audit v AdminDashboard:** V modulu auditu je toto storno zřetelně označeno zeleným štítkem `🛡️ ZRUŠENO SPRÁVCEM (100 %)` a je vyloučeno z podezřelých manipulací.
9. **Garance 1× bezplatného přeobjednání (přesunu termínu):**
   - Pokud lektorovi náhle onemocní klient, má u každé aktivní rezervace garantovanou možnost **1× bezplatně přesunout** rezervaci na jiný volný termín v systému, aniž by mu propadly peníze.
   - Rezervace eviduje pole `rescheduleCount` (po prvním přesunu lektorem se zvýší na `1`), `rescheduledBy` (`'practitioner' | 'admin'`), `rescheduledAt`, `originalDate`, `originalTime` a `rescheduleReason`.
   - Po vyčerpání 1 samoobslužného přesunu se tlačítko v `PractitionerDashboard` uzamkne (`Přesunuto (1/1)`).
   - **Výjimka pro samoobslužné skupinové akce (`bookingType: 'group_event'`):** Pro tyto rezervace je samoobslužné storno i 1× bezplatný přesun vypnutý (`isSelfServiceGroupEventLocked` na klientovi i kontrola na serveru v `/api/refund`, `/api/guest-cancel`, `PUT/DELETE /api/bookings/:id`) – upravit nebo zrušit je může pouze administrátorka Eva.
   - Administrátor (Eva) má neomezené právo přesouvat rezervace kdykoliv bez uzamčení.
   - **Časový horizont přesunu:** Výběr nového data v modálu přesunu nabízí termíny na následujících **60 dní (cca 2 měsíce)** dopředu ode dneška.
   - Při přesunu se vždy striktně ověřuje dostupnost nového slotu včetně povinných hygienických pauz na úklid (30 min stejný lektor / 60 min střídání).
10. **Zkracování rezervací správcem (Eva) a vrácení rozdílu ceny:**
    - Administrátorka Eva může v rozvrhu (`StudioSchedule.tsx`) i v tabulce rezervací (`AdminDashboard.tsx`) zkrátit rezervaci lektora (minimální délka 30 min, po půlhodinách).
    - **Vrácení ceny lektorovi:** Systém automaticky spočítá rozdíl ceny pronájmu (`refundAmount = oldPrice - newPrice`) a vrátí jej lektorovi na platební kartu přes platební bránu GoPay s nulovým storno poplatkem.
    - **Auditní záznam:** Zkrácení eviduje pole `shortenedAt`, `shortenedBy: 'admin'`, `shortenedByName: 'Eva (Administrátor)'`, `originalDurationMinutes`, `originalPrice`, `shortenRefundAmount` a `shortenReason`.
    - **Notifikace:** Lektorovi je odeslán e-mail `generateShortenEmail` s informací o zkrácení o X minut a částce vrácené na kartu. Uvolněný čas je ihned k dispozici pro ostatní rezervace.

### C. Skupinové akce a události
1. **Samoobslužná rezervace skupinové akce lektory v kalendáři (`bookingType: 'group_event'`):**
   - Při rezervaci **Velkého sálu (Místnost 2)** v `StudioSchedule.tsx` může lektor či externista zvolit typ rezervace **„Skupinová akce“** (místo individuálního sezení 1-on-1), volitelně doplnit název akce (`serviceName`) a zvolit přípravu sálu (*Volný sál*, *Lehátko*, *Futon*).
   - Platí stejná jednotná hodinová sazba jako pro individuální pronájmy (`350 Kč/h` do 31. 12. 2026, `400 Kč/h` pro objednávky od 1. 1. 2027).
   - V kalendáři ostatních lektorů i v ICS feedech se termín jasně zobrazuje jako **„Skupinová akce“** včetně požadované přípravy sálu, aby lektoři věděli, jak sál připravit/uklidit.
   - **Závaznost bez možnosti samostatného storna a přesunu:** Lektor ani host nemůže samoobslužnou skupinovou akci sám zrušit ani bezplatně přesunout (blokováno v UI `StudioSchedule.tsx`, `PractitionerDashboard.tsx`, `RescheduleModal.tsx`, ve store `useStore.ts` i na serveru). Stornovat nebo přesunout ji může pouze administrátorka Eva; prodloužení a změna přípravy sálu zůstávají lektorovi dostupné. V UI, potvrzovacím e-mailu i obchodních podmínkách je sjednocený text: *„Rezervaci skupinové akce nelze rušit ani upravovat, pouze po dohodě s provozovatelem.“*
   - Po potvrzení/zaplacení akce automaticky odejde upozornění správkyni Evě (`generateAdminSelfServiceGroupEventEmail`), aby o akci věděla a mohla pomoci s propagací na Instagramu.
2. **Veřejné skupinové události s prodejem vstupenek (`GroupEvent`):**
   - Admin vytvoří `GroupEvent` pro Velkou místnost s kapacitou, cenou a volbou přípravy sálu (`equipment`). Vygeneruje se veřejná URL `/event/:eventId`. Klient se registruje; Firestore **transakce** hlídá, že se nepřekročí kapacita.
   - **Pravidlo počítání kapacity:** Do celkové obsazenosti akce se započítávají pouze aktivní registrace (ve stavu `paid`, `awaiting_payment` atd.). Stornované registrace (`cancelled`) automaticky uvolňují kapacitu zpět.
   - **Notifikace pro správce (Eva):** Při nových registracích (`free` / `awaiting_payment`) a stornech registrací na skupinovou akci je automaticky odesílán e-mail na adresu správkyně `kadlecova-eva@seznam.cz` (nebo dle env `ADMIN_NOTIFICATION_EMAIL` / profilu `admin`); e-maily o přijatých platbách a kopie dokladů se Evě neposílají — stahuje si je v Adminu, viz sekce 6.

### D. Administrátorský tok
Dashboard s metrikami (příjmy, vytíženost), master kalendář se jmény lektorů, správa profilů, rezervací a událostí. Při kolizi skupinové události s rezervací lektora se otevře modál pro přesun (Reschedule).

### E. Business Intelligence, Analytika a Audit Přesunů
Administrátorský dashboard obsahuje dedikované analytické a kontrolní moduly:
- **Audit a monitoring přesunů (Záložka „Audit přesunů“):**
  - Dedikovaný modul pro sledování využití garance 1× bezplatného přeobjednání.
  - **Detekce podezřelých storen:** Automaticky detekuje a červeným štítkem `🚨 ZRUŠENO PO PŘESUNU` označuje rezervace, které byly lektorem přesunuty do budoucna a následně stornovány (prevence obcházení storno poplatků).
  - **Sledování časového předstihu:** Kategorizuje přesuny na pozdní (< 24 h), rizikové v 6denním okně (24 h – 7 dní) a včasné (> 7 dní).
  - **Přehled per lektor:** Sleduje četnost přesunů u jednotlivých lektorů při zachování striktního řazení lektorů dle `sortPractitioners`.
  - **Kompletní auditní záznam:** Zobrazuje původní termín ➔ nový termín, posun v čase (+X dní), kdo a kdy změnu provedl, důvod přesunu a finanční vyčíslení.
- **Audit storna a storno poplatků (Záložka „Audit storna“):**
  - Přehled zrušených a refundovaných rezervací rozpadnutý podle 3-pásmových storno pravidel od 1. 11. 2026: **0 % poplatek** (> 7 dní předem, 100 % vráceno), **50 % poplatek** (24 h – 7 dní, půl na půl) a **100 % poplatek** (< 24 h, propadá studiu), včetně samostatného vyčlenění storen **správcem Evou (`🛡️ 0 %`)**.
  - **Oddělení od nedokončených plateb:** Expirované či opuštěné pokusy o online platbu (`payment_expired` / `payment_cancelled` bez `paidAt`) jsou automaticky odfiltrovány ze základních finančních statistik (lze zobrazit volitelným přepínačem).
  - **Detekce anomálií a ručních vratek (`⚠️ Ke kontrole`):** Automaticky zvýrazňuje stornované placené rezervace bez zaznamenané vratky/poplatku (`price > 0`, `fee = 0`, `refund = 0`) i čekající ruční bankovní vratky (GoPay kód 330) s možností potvrzení vyplacení přímo v detailu řádku.
  - **Měsíční přepínání, rozpad per lektor a CSV export:** Filtrování po měsících provedení storna či za celé období, rozpad per lektor řazený dle `sortPractitioners` a export do CSV (`UTF-8 BOM`, `;`).
- **Měsíční BI přehled lektorů (Tržby, Hodiny a Podíl na obsazenosti):**
  - **Měsíční rozpad per lektor:** Umožňuje přepínat mezi jednotlivými měsíci (např. Listopad 2026, Říjen 2026...) i sledovat „Celé období“.
  - **Sledované metriky:**
    1. *Přinesené peníze:* Celková tržba z pronájmu sálu v Kč + podíl lektora na celkových tržbách studia (%).
    2. *Rezervované hodiny:* Součet odpracovaných hodin v sálech (s rozpadem na M1 Malá a M2 Velká).
    3. *Podíl na obsazenosti:* Podíl lektora na celkově rezervovaném čase studia (%) a absolutní využití teoretické kapacity studia (2 sály × 16 h/den × počet dní).
    4. *Počet rezervací a průměrná cena:* Počet odučených lekcí a průměrný výnos za 1 hodinu (Kč/h).
  - **Interaktivní řazení, přepínání metrik a filtry:** Výchozí řazení v Měsíčním BI přehledu lektorů je vždy **sestupně od největší tržby po nejmenší**, s možností přepnout řazení dle **počtu rezervací**, odpracovaných hodin, obsazenosti či výchozího pořadí `sortPractitioners`, klikatelnými záhlavími sloupců a přepínáním mezi „Jen aktivní lektoři“ a „Všichni“. Druhý sloupcový graf umožňuje přepínat mezi metrikami **Hodiny** a **Počet rezervací**.
  - **Kalkulačka nákladů GoPay & Počet online rezervací:** Interaktivní modul v sekci BI & Statistiky, který načítá reálné měsíční počty a objemy online GoPay transakcí (rezervace, prodloužení, registrace na skupinové akce, vratky) a umožňuje modelovat budoucí náklady brány při změně **počtu rezervací**, průměrné ceny lekce, měsíčního obratu a sazebníku GoPay (akce zdarma do 50 000 Kč, běžná sazba 0,95 % + 0 Kč, ceník 2,2 % + 3 Kč, pravidlo odpuštění poplatku za vedení nad 50 000 Kč/měs. i roční projekce pro rok 2027).
  - **Drill-down detail:** Rozkliknutí řádku lektora zobrazí konkrétní lekce v daném měsíci (datum, čas, sál, délka, cena, stav a klient).
  - **Export do BI (CSV):** Jedním kliknutím stáhne formátované CSV (s UTF-8 BOM a oddělovačem `;`), připravené pro Google Sheets, PowerBI nebo Excel.
- **Sjednocení jmen lektorů a hostů:** Všechny rezervace vytvořené pod profilem `guest` nebo se jménem `mirek` / `host` / `externista` jsou v BI grafech automaticky sjednoceny a prezentovány pod jednotným označením **„Host / Externista“**.
- **Naplněnost místností (% využití kapacity):** Počítá celkové procento blokovaného času místností (M1 a M2) z celkové provozní kapacity (08:00–24:00 = 16 h/den × počet dní v měsíci). Do celkového procenta jsou započteny **jak čisté hodiny rezervací, tak povinné sanitární pauzy** na úklid a větrání (30 min stejný lektor / 60 min střídání).
- **Zrealizované & Proběhlé Rezervace:** Speciální podsekce počítá a vizualizuje počet a celkovou finanční hodnotu všech úspěšně proběhlých rezervací (stavy `paid` nebo `completed` s datem v minulosti).
- **Zohlednění administrátora (Eva):** Jelikož má Eva (ID `admin`) pronájem místností zcela zdarma (0 Kč), systém v BI statistikách počítá její rezervace s nulovým obratem.
- **Vizualizace ušetřené částky pro Evu:** BI modul počítá a zobrazuje metriku „Ušetřeno za vlastní rezervace Evy“ (vypočítáno ze standardních hodinových sazeb za M1 a M2).

## 5. Klíčové datové modely (`types.ts`)

### Role
`ADMIN` (plný přístup) · `PRACTITIONER` (kalendář a vlastní rezervace) · `CLIENT` (připraveno pro Fázi 2, zatím nevyužito k přihlášení).

### Booking (Rezervace) — skutečná pole
- `id` — deterministické `"{room}_{date}_{time}"`.
- `bookedByUserId`, `bookedByName` — kdo si místnost pronajal.
- `room`: `1` (Malá) | `2` (Velká).
- `date` (`YYYY-MM-DD`), `time` (`HH:MM`), `durationMinutes`.
- `status`: `created` | `awaiting_payment` | `deferred_payment` | `paid` | `cancelled` | `completed` | `refunded`.
- `paymentMethod`: `invoice` | `qr` | `online`.
- `price` — cena pronájmu v Kč.
- `bookingType` — `'individual' | 'group_event'` (rozlišení individuální lekce vs. samoobslužné skupinové akce v M2).
- `serviceName` — volitelný název skupinové akce nebo služby.
- `equipment`: `table` (Lehátko) | `futon` | `none` (Volný sál) — volitelné vybavení / příprava místnosti.
- `clientName` / `clientEmail` / `clientPhone` — kontakt na klienta (CRM).
- `paymentId` — ID platby v GoPay (párování, refundace).
- `receiptNumber`, `extensionReceiptNumber` — automaticky vystavená čísla účetních dokladů (`CU-YYYY-<paymentId>`) při zaplacení rezervace / doplatku prodloužení.
- `extendedAt`, `extensionPaymentId`, `pendingExtension` — evidence a stav prodloužení rezervace a doplatku.
- `rescheduleCount` — počet provedených přesunů (max 1 pro samoobslužný přesun lektorem).
- `rescheduledBy` — `'practitioner' | 'admin'` (kdo změnu termínu autorizoval).
- `rescheduledAt` — časové razítko provedení přesunu.
- `originalDate`, `originalTime` — původní rezervovaný termín před změnou.
- `rescheduleReason` — zaznamenaný důvod přesunu (např. nemoc klienta).
- `refundAmount`, `cancellationFee` — přesně vyčíslená vrácená částka a storno poplatek v Kč dle storno politiky.
- `createdAt` — čas vytvoření.
- `paymentRequestedAt` — čas odeslání výzvy k platbě (od něj běží 24h okno).
- `note`, `cancelledAt`, `cancelledBy`, `cancelledByName`, `adminCancellationOverride`, `recurringGroupId` — volitelné (audit a metadata).

### Practitioner (Lektor)
`id`, `name`, `title`, `category`, `role`, `pin`, `imageUrl`, `services`, `colorCode`, `isActive`.
- **Řazení v UI:** viz `AGENTS.md` / `sortPractitioners`.
- **Správa a mazání lektorů:** Všichni lektoři (výchozí i nově vytvoření) jsou uloženi v databázi Firestore (`practitioners`). Smazáním v administraci se lektor trvale odstraní z Firestore i všech seznamů a nabídek (odstraněn fallback, který dříve výchozí lektory automaticky obnovoval). Chráněny proti smazání jsou pouze systémové profily `admin` (Eva) a `guest` (Host / Externista).

## 6. E-maily a platební logika

### Odesílání e-mailů (SMTP / Resend)
E-maily posílá backend přes `nodemailer` / `Resend` (`sendEmail()` v `server.ts`). Endpoint `/api/send-email` (chráněný JWT) a interní volání v cronu/cleanupu a při registraci na události. Když e-mailové proměnné chybí, odeslání se jen zaloguje (mock). Šablony jsou v `utils/emailTemplates.ts`:
- `generateConfirmationEmail(booking, isPaid)` — potvrzení rezervace místnosti (řádek s vybavením, stav Zaplaceno/Faktura, oslovení ve 5. pádu, u individuálních rezervací detailní přehled storno podmínek i garance 1× bezplatného přesunu, u skupinových akcí upozornění na zákaz samostatného storna a přesunu).
- `generateExtensionConfirmationEmail(booking, extraMinutes, diffPrice)` — potvrzení úspěšného prodloužení rezervace s novou délkou a uhrazeným doplatkem.
- `generatePaymentRequestEmail(booking, baseUrl)` — výzva k platbě s odkazem na `/#/pay/:id`.
- `generatePaymentReminderEmail(booking, hoursLeft, baseUrl)` — připomínka platby před vypršením 24h lhůty.
- `generateCancellationEmail(booking, reason, refundAmount, cancellationFee)` — storno rezervace s detailním rozpisem: původní termín, cena pronájmu, uplatněný storno poplatek a částka vrácená zpět na platební kartu.
- `generateEventRegistrationConfirmationEmail(registration, event, isPaid)` — potvrzení registrace na skupinovou akci pro klienta (včetně instrukcí, platebního stavu a storno podmínek).
- `generateEventRegistrationCancellationEmail(registration, event, reason)` — storno registrace na akci pro klienta (např. při vypršení platebního limitu).
- `generateAdminEventRegistrationNotificationEmail(registration, event, paymentState, baseUrl)` — okamžitá notifikace pro administrátorku Evu o nové registraci či platbě na skupinovou akci.
- `generateAdminEventCancellationNotificationEmail(registration, event, reason, baseUrl)` — notifikace pro správce o stornu registrace na skupinovou akci a uvolnění kapacity.
- `generateAdminPaymentReceiptEmail(params)` — šablona kopie dokladu (`CU-...` / `OD-...`) v `utils/emailTemplates.ts` (automatické zasílání Evě je vypnuto; Eva doklady stahuje v Adminu).
- `generateAdminSelfServiceGroupEventEmail(booking, statusLabel)` — upozornění pro Evu při samoobslužné rezervaci skupinové akce v M2 lektorem/hostem.
- `generateAdminDailySummaryEmail(newBookings, cancelledBookings, periodLabel)` — denní souhrn vytvořených a zrušených rezervací.

Všechny e-maily mají jednotnou značkovou hlavičku s logem (`LOGO_URL = https://rezervace.centrumunity.cz/logo.png`), přehledný tabulkový detail a patičku s kontaktem.

### Účetní doklady do e-mailu (EET / účetnictví, `utils/receipts.ts`)
- Každá uhrazená položka s cenou **> 0 Kč** (rezervace sálu, prodloužení rezervace, registrace na skupinovou akci online i ručně označená jako zaplacená) automaticky vkládá do potvrzovacího e-mailu **plátci (lektorovi / klientovi)** blok **Doklad o úhradě (účetní doklad)** s číslem `CU-YYYY-<paymentId>`, údaji dodavatele (*Eva Kadlecová – Centrum Unity, IČO: 73750565, Neplátce DPH*), odběratelem, českým časem úhrady (`Europe/Prague`), ID transakce GoPay a konečnou částkou.
- Bezplatné interní rezervace správkyně (`0 Kč`) doklad negenerují.
- Administrátorce Evě se **e-maily o platbách ani kopie dokladů / opravných dokladů neposílají** — veškeré doklady má přehledně ke stažení přímo v systému.
- **Měsíční přehled a export pro účetní v Administraci (Záložka „Doklady (Účetnictví)“):** V `AdminDashboard.tsx` je dostupný měsíční registr všech vydaných dokladů (`CU-...`) a opravných dokladů (`OD-...`) s výběrem měsíce, rozpisem příjmů, vratek a čistého obratu (GoPay vs. faktura/hotově), náhledem/tiskem jednotlivého dokladu a tlačítkem **„Stáhnout CSV pro účetní“** (`UTF-8 BOM`, `;`).

### Notifikace pro administrátorku Evu (`kadlecova-eva@seznam.cz`)
Na e-mail administrátorky (určeno prioritou: `ADMIN_NOTIFICATION_EMAIL` z `.env` → e-mail v profilu `admin` z Firestore → výchozí `kadlecova-eva@seznam.cz`) chodí pouze provozní upozornění na akce (nikoliv e-maily o platbách a kopie dokladů):
1. **Nová bezplatná registrace:** Odesílá se ihned při vytvoření registrace na bezplatnou akci (stav `free`).
2. **Nová objednávka místa (placená akce):** Odesílá se ihned při vytvoření objednávky, když klient vstoupí na platební bránu (stav `awaiting_payment`).
3. **Samoobslužná skupinová akce v M2:** Upozornění při rezervaci Velkého sálu pro skupinovou akci lektorem/hostem (kvůli přehledu a propagaci).
4. **Storno registrace na akci:** Odesílá se při vypršení nebo stornu registrace na skupinovou akci.

### Testovací endpoint
`POST /api/test-email` (jen admin) odešle ukázkový potvrzovací e-mail pro ověření SMTP. Tělo: `{ "to": "adresa" }` (nepovinné, jinak na `FROM_EMAIL`).

### Platební scénáře
- **Cena 0 (admin, faktura zdarma):** rezervace rovnou `paid`, potvrzení hned.
- **Online platba, termín ≤ 120 dní:** rezervace `awaiting_payment` + přesměrování na GoPay. Po zaplacení (webhook `PAID`) → `paid` + potvrzení.
- **Online platba, termín > 120 dní:** rezervace `deferred_payment` (brána se nespouští). Výzva k platbě se pošle, až je termín ≤ 120 dní (cron nebo admin) → `awaiting_payment` + `paymentRequestedAt`.

### Automatické storno (dvě okna)
Úloha v `server.ts` běží každou minutu a ruší `awaiting_payment`:
- **15 minut** pro okamžitou online platbu (jen `createdAt`).
- **24 hodin** pro e-mailovou výzvu (`paymentRequestedAt`). Po vypršení → `cancelled` + storno e-mail klientovi.

## 7. Externí služby a integrace

### Firebase / Firestore
Konfigurace je v `firebase-applet-config.json`. Klient i server používají webové Firebase SDK (`firebase/firestore`).
**Známé omezení:** server nepoužívá `firebase-admin` (byť je v závislostech) a přistupuje k DB jako klient — proto jsou dnes Firestore pravidla otevřená. Viz sekce 9.

### Kalendářové iCal / ICS feedy (Google Kalendář synchronizace)
- Systém poskytuje personalizované ICS feedy pro lektory (`/api/calendar/:id/:token`) i celkový master kalendář pro studio (`/api/master-calendar/:token`).
- **Synchronizace a zpoždění Google Kalendáře:** Náš server generuje data z Firestore okamžitě a bez mezipaměti (`no-cache`). Nicméně externí platformy jako **Google Kalendář provádí automatickou aktualizaci odebíraných kalendářů ve vlastních cyklech (obvykle jednou za 4 až 24 hodin)**. Toto zpoždění je dáno architekturou Google Kalendáře a nelze jej zvenčí zrychlit.
- **Doporučení pro lektory:** Pro okamžité ověření volné kapacity a objednávání je vždy závazná webová aplikace Centrum Unity napojená na živou databázi.

### GoPay (platby a refundace)
- Vytváření plateb: `/api/create-payment` (auth), `/api/public-payment` (veřejné, rate-limit) a `/api/create-extension-payment` (auth, doplatky za prodloužení rezervace).
- **Technická omezení GoPay REST API (kritické):**
  - Každý požadavek na vytvoření platby **musí** obsahovat objekt `target: { type: "ACCOUNT", goid: process.env.GOPAY_GOID }`.
  - Pole `additional_params` smí obsahovat **maximálně 4 položky** (např. u prodloužení pouze `bookingId`, `isExtension`, `extraMinutes`, `newTotalPrice`; další data jako `newTotalMinutes` se ukládají do objektu `pendingExtension` ve Firestore). Odeslání ≥ 5 položek GoPay zamítne chybou validace.
  - Povolené platební metody jednotně: `["PAYMENT_CARD", "GPAY", "APPLE_PAY"]`.
- Webhook: `/api/gopay/notify` asynchronně aktualizuje stav rezervace (`PAID` → `paid`, `CANCELED`/`TIMEOUTED` → `cancelled`, `REFUNDED` → `refunded`).
- **Priorita úspěšné platby (`PAID`):** Pokud klient provedl opakovaný pokus a z brány dorazí stav `PAID`, systém tento stav bezpodmínečně aplikuje (i kdyby předchozí pokus byl stornován či vypršel), odstraní případné `cancelledAt`/`cancellationReason` a zapíše `paidAt`.
- Ověření stavu po návratu: `/api/gopay/status`.
- **Automatické storno a refundace (`/api/refund` a `/api/guest-cancel`):**
  - Refundace se řídí 3-pásmovou storno politikou (`utils/cancellationPolicy.ts`).
  - Více než 7 dní předem: 100% částky vráceno na kartu přes GoPay REST API.
  - 7 dní až 24 h předem: 50% částky vráceno na kartu (50 % storno poplatek centru).
  - Méně než 24 h předem: storno poplatek 100 %, GoPay refundace neprobíhá (0 Kč), termín se pouze uvolní.
  - Při selhání automatické GoPay refundace (chyba 330 – nedostatečný zůstatek po denním převodu na účet) systém uvolní termín a označí rezervaci `manualRefundRequired: true` pro vyplacení z banky v `AdminDashboard.tsx`.
  - Všechny částky pro GoPay API se striktně převádějí na haléře (`amount * 100`).

### Obchodní podmínky, souhlas před platbou a autorská práva
- **Stránka podmínek (`/obchodni-podminky`, `TermsPage.tsx`):** Obsahuje 3-pásmová storno pravidla od 1. 11. 2026, garanci 1× bezplatného přesunu až 60 dní dopředu (u individuálních rezervací), zákaz samostatného storna a přesunu u samoobslužných skupinových akcí, ochranu lektora (100% vrácení při zrušení správcem), údaj o tom, že provozovatel není plátcem DPH, i ustanovení o autorských právech k softwaru.
- **Souhlas při platbě:** Přímé prokliky na storno podmínky jsou zobrazeny přímo před tlačítkem platby v `StudioSchedule.tsx` i na stránce `PaymentPage.tsx`.
- **Autorská práva (Copyright):** Označení autora **Miroslav Sába (© 2026)** je uvedeno v patičce (`Footer.tsx`), na přihlašovací obrazovce (`Login.tsx`), v obchodních podmínkách (`TermsPage.tsx`), v HTML meta hlavičce (`index.html`) i v této dokumentaci.

### SMTP (webkitty.eu)
Viz sekce 6. Doporučeno založit samostatnou schránku pro odesílání; `FROM_EMAIL` musí být na vlastní doméně.

### Gemini AI
`/api/ai/chat` proxuje požadavky na Gemini (`gemini-1.5-flash`). Frontend volá přes `services/geminiService.ts`.
**Známé omezení:** endpoint nemá auth ani rate-limit.

## 8. Konfigurace a nasazení

### Environment Variables (`.env`)
```
# GoPay
GOPAY_GOID=
GOPAY_CLIENT_ID=
GOPAY_CLIENT_SECRET=

# SMTP e-maily (webkitty.eu / centrumunity.cz)
SMTP_HOST=smtp.centrumunity.cz
SMTP_PORT=465                    # 465 = SSL, nebo 587 = STARTTLS
SMTP_USER=info@centrumunity.cz
SMTP_PASS=
FROM_EMAIL=info@centrumunity.cz

# Tajné klíče
JWT_SECRET=                      # podpis přihlašovacích tokenů
CRON_SECRET=                     # ochrana cron endpointu výzev k platbě
GEMINI_API_KEY=                  # AI chat
```
Firebase konfigurace je v `firebase-applet-config.json`, ne v env proměnných.

### Deployment
Cílem je kontejnerové prostředí (např. Google Cloud Run):
1. `npm run build` (Vite frontend → `dist/`, poté `esbuild` server → `dist/server.cjs`).
2. Server čte `process.env.PORT` a naslouchá na `0.0.0.0`.
3. Statické assety servíruje Express.
4. Env proměnné se nastaví v administraci hostingu.
5. Cron endpoint `/api/cron/check-future-payments` volat pravidelně (např. Cloud Scheduler denně) s hlavičkou `Authorization: Bearer <CRON_SECRET>`.

## 9. Bezpečnost (Security)

> Tato sekce popisuje **aktuální stav**. Body označené jako **Známé omezení** je nutné vyřešit před ostrým provozem — detailně v code review.

### Firestore Security Rules
**Známé omezení:** aktuální `firestore.rules` mají u kolekcí `practitioners`, `bookings`, `groupEvents`, `eventRegistrations` `allow read, write: if true` (dokořán). Zamýšlený stav je RBAC (admin plný přístup, lektor jen své rezervace, veřejnost pouze čtení veřejných dat). Souvisí s tím, že server běží na klientském SDK — cílem je přejít na `firebase-admin` a pravidla zamknout.

### Autentizace a autorizace
- Přihlášení: PIN + JWT (`/api/login`). **Známé omezení:** server PIN neověřuje, ověření je pouze na klientovi; PINy jsou v `constants.ts`. Doporučeno ověřovat PIN na serveru proti hashi.
- Serverové role: většina admin endpointů kontroluje `req.user?.role === "ADMIN"`. **Známé omezení:** u `/api/admin/reset-data` a `/api/refund` je porovnání proti `'admin'` (malými) nekonzistentní.
- `JWT_SECRET` má fallback `default_dev_secret_key` — v produkci nastavit vlastní.

### Bezpečnost na úrovni Store (Zustand)
- `cancelBooking`: zrušit lze jen vlastní rezervaci nebo jako admin.
- `resetData` → `/api/admin/reset-data`: hard reset dat jen pro admina přes chráněný endpoint.
- Akce měnící data (storno, přesun) se okamžitě synchronizují do Firestore.

### Závislosti a bezpečnostní aktualizace (`package.json` / `package-lock.json`)
- Poslední kontrola `npm audit`: **0 vulnerabilities** (vyřešeny všechny dosavadní Dependabot alerty včetně `react-router` / `react-router-dom` `^7.18.7` a tranzitivních závislostí přes `overrides`).
- Poslední dávka oprav (prosinec 2026): `vite` `^6.4.6` (override i `devDependencies`), `es-toolkit` `^1.54.0`, `domutils` `^4.1.2` + kompatibilní `htmlparser2` `^12.0.0`, `semver` `^6.3.2` (pro spotřebitele větve 6.x) a scoped override `semver` `^7.8.6` pro `jsonwebtoken` a `@typescript-eslint/typescript-estree` (spolu s `minimatch` `^11.0.11`).

## 10. Architektura a výkon
- **UUID:** registrace používají `crypto.randomUUID()`; rezervace mají deterministické `id` (slot), což slouží i jako ochrana proti dvojité rezervaci v transakci.
- **Zustand:** centralizovaný stav, žádný prop-drilling; `persist` do localStorage s migracemi.
- **Error Boundary:** `index.tsx` zachytává pády React stromu (v produkci skrýt stack trace).
- **404 guard:** Express má catch-all `/api` 404 před SPA fallbackem, aby se nevracelo HTML místo JSON.

## 11. Testování (QA a automatické testy)
- **Automatická testovací sada (`npm test`):**
  - Implementováno v `scripts/test_cancellation_and_reschedule.ts`.
  - Spouští se příkazem `npm test`.
  - Obsahuje **35 automatických unit a integračních testů**:
    1. *Storno pásma, přechodné pravidlo a admin výjimka:* Testování chování před 1. 11. 2026 (> 24 h = 100 % refund), od 1. 11. 2026 (> 7 dní = 100 % refund / 0 % poplatek, 24 h – 7 dní = 50 % refund / 50 % poplatek, < 24 h = 0 % refund / 100 % poplatek) i 100% vrácení při zrušení administrátorkou Evou bez ohledu na čas.
    2. *Garance 1× bezplatného přesunu:* Povolení 1. přesunu lektorem (`rescheduleCount = 0`), uzamčení dalších samoobslužných přesunů (`rescheduleCount = 1`) a neomezené právo administrátorky Evy.
    3. *Kolizní ochrana při přesunu:* Detekce kolizí s obsazeným slotem, dodržení 60minutové hygienické pauzy při střídání lektorů a povolení přesunu na bezpečný slot.
    4. *E-mailové šablony:* Ověření textu nových storno podmínek i garance přesunu v potvrzovacím e-mailu a přesného finančního rozpisu v e-mailu o stornu i admin výjimce.
    5. *Zkracování rezervací s refundací rozdílu:* Přepočet rozdílu ceny po zkrácení délky lekce správcem a ověření e-mailu o vrácení rozdílu.
    6. *Účetní doklady a opravné doklady:* Deterministické číslování `CU-YYYY-paymentId` / `OD-YYYY-paymentId`, přítomnost údajů dodavatele (IČO `73750565`, Neplátce DPH), vynechání dokladu u `0 Kč` rezervací správce, doplatky prodloužení, skupinové akce i opravné doklady při vratkách.
    7. *Ceník 2027 dle data objednávky a samoobslužné skupinové akce:* Ověření přepnutí sazeb (`350 Kč/h` / `1 700 Kč` do `31. 12. 2026` vs. `400 Kč/h` / `1 800 Kč` od `1. 1. 2027`), zachování původního tarifu u prosincových objednávek, zobrazení skupinových akcí v e-mailech a účetní knize i zákaz jejich samostatného storna a přesunu pro lektory/hosty (povoleno jen pro Evu / admina).
- **Manuální checklist:** přihlášení (platný/neplatný PIN), vytvoření rezervace (blokace slotu), skloňované oslovení v potvrzení, vybavení v e-mailu, test SMTP přes `/api/test-email`, storno po vypršení 24 h, audit přesunů a detekce podezřelých storen, admin rezervace zdarma, reset dat.

## 12. Analytika a oddělení Google Analytics (GA4)
- **Odebrání měřicího kódu hlavního webu:** V `index.html` byl dříve vložen měřicí kód Google Tag `GT-TWR86R5H` patřící hlavnímu prezentačnímu webu `centrumunity.cz`. Tím docházelo ke zkreslování marketingových statistik webu interním provozem terapeutů (přihlašování, rezervace, správa kalendáře).
- **Stav po nápravě:** Měřicí kód hlavního webu byl kompletně z aplikace odstraněn. Aplikace již do GA4 webu neposílá žádné hity ani události.
- **Volitelné dedikované měření:** Pokud bude studio v budoucnu chtít měřit rezervační systém samostatně, založí v Google Analytics samostatnou službu / datový stream (např. *Centrum Unity - Rezervace*) a její ID vloží do proměnné prostředí `VITE_GA4_MEASUREMENT_ID` v `.env`. Třída `Monitoring` v `services/monitoring.ts` tento kód načte dynamicky pouze tehdy, je-li proměnná nastavena.

## 13. Ochrana soukromí: Zákaz indexace (noindex) a blokace AI botů
Jelikož přihlašovací obrazovka zobrazuje jména a fotografie terapeutů a aplikace slouží výhradně jako interní rezervační systém pro terapeuty studia:
- **Meta tagy (`index.html`):** Nastaveny direktivy `noindex, nofollow, noarchive, nosnippet, noimageindex` pro všechny roboty i specificky pro Googlebot, Bingbot, SeznamBot. Zahrnuty i explicitní direktivy pro AI roboty (`GPTBot`, `ChatGPT-User`, `Google-Extended`, `ClaudeBot`, `anthropic-ai`, `PerplexityBot`, `CCBot`, `Bytespider`, `FacebookBot`).
- **HTTP Header (`server.ts`):** Každá odpověď serveru Express obsahuje hlavičku `X-Robots-Tag: noindex, nofollow, noarchive, nosnippet, noimageindex`, která vyhledávačům a AI modelům brání v indexaci jak HTML stránek, tak i statických souborů a obrázků.
- **Robots.txt (`public/robots.txt`):** Nastaven v souladu s doporučením Google Search Central: pro vyhledávače je nastaveno `Allow: /`, aby mohl Googlebot a SeznamBot stránku navštívit, přečíst značku `noindex` / `noimageindex` v HTML a hlavičce `X-Robots-Tag` a spolehlivě ji vyřadit ze svých indexů (jinak by kvůli odkazu „R“ v patičce mohl URL ponechat jako „stránku bez popisu“). Naopak pro veškeré AI crawly a LLM scrapery (`GPTBot`, `ClaudeBot`, `PerplexityBot`, `Google-Extended` atd.) platí okamžitý zákaz vstupu (`Disallow: /`).

