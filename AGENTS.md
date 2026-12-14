# Centrum Unity - AI Agent Guidelines

## Důležitá pravidla pro vývoj

1. **Řazení lektorů (Practitioners):** Ve všech UI výběrech, seznamech a dashboardech musí být lektoři striktně seřazeni podle tohoto klíče:
   - 1. místo: Eva (Administrátor, `admin`)
   - 2. místo: Host / Externista (`guest`)
   - 3. místo: Filip (`filip`)
   - 4. místo: Ostatní lektoři, kteří mají nahranou vlastní fotografii v `/public` (seřazeni abecedně).
   - 5. místo: Ostatní lektoři s výchozím placeholder obrázkem z Unsplash (seřazeni abecedně).
   Kód pro toto řazení se nachází v `constants.ts` ve funkci `sortPractitioners`. Na toto pravidlo myslete při jakémkoliv vykreslování seznamu uživatelů.

2. **Synchronizace Firebase a Lokálních dat:** Změny stavu (aktivace/deaktivace profilu, změna rezervací) v administrátorském panelu se musí okamžitě:
   - Propagovat do globálního stavu (`useStore` → `practitionersList`) a vždy se po updatu **znovu seřadit**.
   - Propagovat do Firebase (`updatePractitionerInFirestore`).

3. **Autentizace:** Přihlášení probíhá výběrem profilu + zadáním PINu. PIN se dnes ověřuje na klientovi (`pages/Login.tsx`) proti datům z Firestore a server (`/api/login`) na jeho základě vydá JWT. **Známé omezení:** server PIN neověřuje, viz sekce „Bezpečnost" v `PROJECT_DOCUMENTATION.md`. Vždy se ujistěte, že je inicializovaný Firebase `db`.

4. **GoPay Integrace:**
   - V AI Studio (a obecně v iframech) nefunguje inline GoPay brána kvůli `X-Frame-Options`. Platba musí být otevírána do nového okna `window.open(url, '_blank')` nebo natvrdo přes `window.location.href`.
   - **Povinný `target` v payloadu platby:** Každé volání `POST /payments/payment` (včetně doplatků za prodloužení `/api/create-extension-payment`) **musí** obsahovat objekt `target: { type: "ACCOUNT", goid: process.env.GOPAY_GOID }`. Bez něj GoPay vytvoření platby odmítne (`field: target mandatory`).
   - **Přísný limit `additional_params` (max 4 položky):** GoPay REST API povoluje v poli `additional_params` **maximálně 4 položky** (klíč–hodnota). Při odeslání 5 a více položek GoPay platbu zamítne (`field: additional_params`). Další metadata pro webhook/rekonciliaci ukládejte do Firestore (např. `pendingExtension`).
   - **Povolené platební nástroje a `returnUrl`:** Všude sjednoceně posílat `allowed_payment_instruments: ["PAYMENT_CARD", "GPAY", "APPLE_PAY"]` a `returnUrl: window.location.origin + window.location.pathname`.
   - Backendové API pro GoPay refundace (`/api/refund`) i klientské volání (`/api/create-extension-payment`) musí parsovat odpovědi obezřetně (`res.text()` a v bloku `try/catch` zkusit `JSON.parse`), protože brána či proxy mohou při chybě vrátit `text/plain` nebo HTML.
   - GoPay očekává částky v **haléřích** (`amount * 100`).
   - **Manuální refundace při chybě brány (kód 330):** Pokud automatická refundace přes GoPay selže (typicky chyba 330 – nedostatečný zůstatek na peněžence GoPay po denním převodu na účet), termín v sále se přesto uvolní a na rezervaci se nastaví `manualRefundRequired: true`, `manualRefundSettled: false`, aby administrátorka mohla částku vyplatit z bankovního účtu v `AdminDashboard.tsx`.
   - **Přednost stavu PAID (zpracování webhooku):** Pokud z GoPay dorazí notifikace se stavem `PAID` (úspěšná úhrada), má absolutní přednost a rezervaci vždy aktivuje do stavu `paid` (smaže případné `cancelledAt`/`cancellationReason` a zapíše `paidAt`), i kdyby byl předchozí pokus o platbu stornován či vypršel.
   - **Bankovní zúčtování vratek:** Jakmile GoPay hlásí stav `REFUNDED`, peníze už z brány odešly; jejich připsání na kartu klienta trvá standardně 3–5 pracovních dnů a v bankovnictví se často zobrazí se zpětným datem původní platby.

5. **Odesílání e-mailů (SMTP přes webkitty.eu):**
   - E-maily se posílají přes SMTP pomocí `nodemailer` z backendu (`server.ts`, endpoint `/api/send-email` a pozadí). Konfigurace přes proměnné `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `FROM_EMAIL` (viz `.env.example`).
   - Pokud SMTP proměnné chybí, odeslání se pouze zaloguje (mock), aby vývoj nespadl.
   - Šablony e-mailů jsou v `utils/emailTemplates.ts` (potvrzení, výzva k platbě, storno). Všechny sdílejí značkovou hlavičku s logem (`LOGO_URL`) a patičku.
   - Oslovení se skloňuje do 5. pádu funkcí `toVocative()` z `utils/vocative.ts` (např. „Eva" → „Evo").

6. **Kdy se posílá potvrzení:**
   - E-mail s potvrzením rezervace se **neposílá** při vytvoření nezaplacené rezervace.
   - Při platbě fakturou/hotově (cena 0 nebo `invoice`) se potvrzení posílá rovnou.
   - Při online platbě přes GoPay se potvrzení odesílá **až po úspěšném zaplacení** (stav `PAID`).

7. **Rezervace více než 120 dní do budoucna (odložená platba):**
   - Pokud je rezervace na termín **dál než 120 dní** a platba je „online", brána se hned nespouští (GoPay odkazy mají omezenou platnost). Rezervace dostane stav **`deferred_payment`**.
   - Jakmile se termín přiblíží (**≤ 120 dní**), odešle se výzva k platbě e-mailem — buď automaticky přes cron endpoint `/api/cron/check-future-payments` (chráněný `CRON_SECRET`), nebo ručně tlačítkem v `AdminDashboard.tsx`. Rezervace přejde na **`awaiting_payment`** a nastaví se `paymentRequestedAt`.
   - E-mail nasměruje klienta na `/#/pay/:bookingId` (`PaymentPage.tsx`), kde se přes `/api/public-payment` vygeneruje nový platný GoPay odkaz. Po zaplacení přejde rezervace na **`paid`** a odešle se finální potvrzení.

8. **Automatické storno nezaplacených rezervací (dvě okna):** Úloha na serveru běží každou minutu (`setInterval` v `server.ts`) a ruší rezervace ve stavu `awaiting_payment`:
   - **Okamžitá online platba** (na bráně, jen `createdAt`, bez `paymentRequestedAt`): okno **15 minut**.
   - **E-mailová výzva k platbě** (`paymentRequestedAt` nastaveno): okno **24 hodin**. Po vypršení se rezervace zruší a klientovi (má-li `clientEmail`) se odešle **storno e-mail** (`generateCancellationEmail`).
   - Okno se u výzvy počítá od `paymentRequestedAt`, ne od `createdAt` — jinak by se odložené rezervace zrušily hned po odeslání výzvy.

9. **Ochrana proti kolizím a přednostní právo prvního:**
   - **Pravidlo přednosti:** Kdo první vytvoří rezervaci (či zahájí platbu), má absolutní přednostní právo. Server (`server.ts`) i klient (`services/firebase.ts`) validují celý časový interval včetně pauz na úklid (30 min stejný lektor / 60 min střídání). Každý pokus o kolizní rezervaci či přesun je odmítnut.
   - **Google Kalendář synchronizace (zpoždění 4–24 h):** Externí Google Kalendář aktualizuje odebíraný iCal feed ve vlastních cyklech a má zpoždění. Pro ověření dostupnosti termínů je vždy závazná webová aplikace napojená na živou databázi.

10. **Storno podmínky a 1× bezplatný přesun termínu:**
    - **Storno pásma a refundace přes GoPay:**
      - **Účinnost od 1. 11. 2026:** Nová 3-pásmová pravidla se spouští dne 1. listopadu 2026 (`CANCELLATION_POLICY_EFFECTIVE_DATE = '2026-11-01'`). Do 31. 10. 2026 23:59:59 platí původní pravidlo (> 24 h = 100 % vrácení) pro všechna storna prováděná v říjnu, i kdyby šlo o termín v listopadu.
      - **Pravidla platná od 1. 11. 2026:**
        - Více než 7 dní (> 168 h) před začátkem rezervace: vrácení 100 % zaplacené částky (storno poplatek 0 %).
        - 7 dní až 24 hodin (24 h – 168 h) před začátkem: storno poplatek 50 % (vrácení 50 % částky zpět na platební kartu).
        - Méně než 24 hodin (< 24 h) před začátkem: storno poplatek 100 % (termín se uvolní pro ostatní, zaplacená částka propadá).
      - Logika výpočtu je centralizována v `utils/cancellationPolicy.ts` a uplatňuje se na backendu (`/api/refund`, `/api/guest-cancel`), v e-mailech i v lektorském dashboardu.
      - **Výjimka pro zrušení správcem (Eva / admin override):** Pokud rezervaci lektora zruší administrátorka Eva (ze strany studia, např. havárie, údržba, provozní důvody), lektor za to nenese vinu. Bez ohledu na čas (i kdyby to bylo 2 hodiny či 10 minut před začátkem) se lektorovi **vždy vrací 100 % zaplacené částky** (storno poplatek 0 Kč). Vše se striktně audituje: `cancelledBy: 'admin'`, `cancelledByName: 'Eva (Administrátor)'`, `adminCancellationOverride: true`, `cancellationReason: 'cancelled_by_admin_full_refund'`, a lektorovi odejde vysvětlující e-mail o zrušení ze strany studia s nulovým storno poplatkem.
    - **Garance 1× bezplatného přesunu (přeobjednání při nemoci klienta):**
      - Lektor má u každé aktivní individuální rezervace možnost **1× bezplatně přesunout** rezervaci na jiný volný termín v systému (`rescheduleCount`).
      - Po prvním přesunu se počítadlo zvedne na `1` a další samoobslužný přesun je uzamčen. Další nestandardní úpravy může provést pouze správce (Eva).
    - **Samoobslužné skupinové akce (`bookingType: 'group_event'`) nelze rušit ani přesouvat:**
      - Pro rezervace typu `group_event` v M2 je samoobslužné storno i 1× bezplatný přesun pro lektory a hosty vypnutý (`isSelfServiceGroupEventLocked` v `utils/cancellationPolicy.ts`, blokace v UI, `useStore.ts` a na serveru v `/api/refund`, `/api/guest-cancel`, `PUT/DELETE /api/bookings/:id`). Zrušit nebo upravit je může pouze administrátorka Eva; prodloužení a změna vybavení sálu zůstávají povoleny.
    - **Audit a monitoring přesunů v reálném čase:**
      - V `AdminDashboard.tsx` je dedikovaná záložka „Audit přesunů“ s přehledem KPI, časovým předstihem a automatickou detekcí podezřelých storen (`🚨 ZRUŠENO PO PŘESUNU`). Zrušení správcem jsou označena zeleným odznakem `🛡️ ZRUŠENO SPRÁVCEM (100 %)` a nepovažují se za podezřelá.
    - **Automatické testy:**
      - Běh testovací sady: `npm test` (`scripts/test_cancellation_and_reschedule.ts` – 35 testů pokrývajících storno pásma, spuštění od 1. 11., admin výjimky pro 100% refund, přesuny, zkrácení termínů s refundací rozdílu, ceník 2027, doklady, skupinové akce a zákaz jejich samostatného storna/přesunu).

11. **Zkracování rezervací správcem (Eva) a vrácení rozdílu ceny:**
    - Administrátorka Eva má v kalendáři (`StudioSchedule.tsx`) i v tabulce rezervací (`AdminDashboard.tsx`) možnost zkrátit lekci lektora (minimální délka 30 min, po 30 min krocích).
    - **Vrácení rozdílu ceny:** Systém přepočítá cenu pronájmu dle sazebníku (`calculateRentalPrice`) a rozdíl (`refundAmount = oldPrice - newPrice`) automaticky vrátí lektorovi na platební kartu přes platební bránu GoPay (částečná refundace).
    - **Plná auditní stopa:** Na rezervaci se zaznamená `shortenedAt`, `shortenedBy: 'admin'`, `shortenedByName: 'Eva (Administrátor)'`, `originalDurationMinutes`, `originalPrice`, `shortenRefundAmount` a `shortenReason`.
    - **Transparentní komunikace:** Lektorovi se odešle e-mail (`generateShortenEmail`) s přehledem zkráceného času (o X minut), novou délkou, vrácenou částkou a nulovým storno poplatkem. Uvolněný čas v sále je ihned k dispozici pro ostatní.

## Stavy rezervace (`BookingStatus` v `types.ts`)
`created` · `awaiting_payment` · `deferred_payment` · `paid` · `cancelled` · `completed` · `refunded`
